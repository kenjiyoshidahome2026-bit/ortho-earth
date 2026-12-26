// PMTiles ソース：tileUrl が "pmtiles://<archive-url>" を返した時のタイル取得口。
// PMTiles＝MVTタイル群＋索引を1ファイルに固めたコンテナ（HTTP Range 直読み＝鯖無しの流儀そのまま）。
// z/x/y→byte range の解決・内部圧縮(gzip)の解除は pmtiles.js（MIT）に任せ、返る生MVTを既存 decodeMVT へ
// 流すだけ＝下流（build/merge/描画）は bvmap と完全同型。アーカイブごとに1インスタンス＝ヘッダ/
// ディレクトリのキャッシュを worker 内で使い回す（タイル毎の索引再取得はしない）。
// pmtiles 本体は動的 import＝pmtiles:// を実際に使う構成（?world=1 等）でだけチャンクが落ちる。
// タイルの形式はアーカイブのヘッダ（tileType＝1 mvt／6 mlt）が決める＝登録簿（tileformat.js）の pmtilesType から名前を引き、decodeTile へ渡す（#88）
// アーカイブの置き場は 3 通り（UNMAP オフライン版 M2・2026-11-14）：
//   pmtiles://https://…/x.pmtiles          … HTTP（Range 直読み・従来）
//   pmtiles://opfs:<道>                     … 端末の OPFS（navigator.storage.getDirectory() からの道・getFile().slice() で読む＝回線なし）
//   pmtiles://composite:<m1>,<m2>,…        … 複合＝複数のアーカイブを 1 つに束ねる（各 m は上の 2 つの pmtiles:// を除いた形を encodeURIComponent）。
//                                             タイルごとに先頭から「範囲とズーム域に入り、索引に在る」最初のアーカイブを使う＝並びが優先順。
//                                             読めない構成員（回線なしの HTTP・消えたファイル）は飛ばす＝端末の矩形＋オンラインの planet を束ねても、機内モードで矩形だけ描ける
import { decodeTile, loadTileFormat } from "./decode.ts";
import { tileFormatOfPmtilesType, carryDecodeCost } from "./tileformat.ts";
import { tileOutsideCoverage } from "./tile.ts";
import { vectorLayersOf } from "./mlstyle.ts";
import { overzoomTile } from "./overzoom.ts";
import type { PMTiles, Source } from "pmtiles";
import { getScheduler, originKey, type Scheduler } from "geopbf/cog/sched";
import type { TileData } from "./tileformat.ts";
import type { VectorLayerInfo } from "./mlstyle.ts";

/** アーカイブの自己申告（pmtilesInfo の戻り） */
export interface PMTilesInfo { bbox: number[] | null; minZoom: number; maxZoom: number; layers: string[]; vectorLayers: VectorLayerInfo[] | null; attribution: string | null; name: string | null; tileType: string }
/** PMTiles の metadata（読む分だけ） */
interface PMMetadata { vector_layers?: unknown; attribution?: string | null; name?: string | null }

const PREFIX = "pmtiles://";
const archives = new Map<string, Promise<PMTiles>>();   // archive url → Promise<PMTiles>
const infos = new Map<string, Promise<PMTilesInfo>>();      // archive url → Promise<info>（ヘッダ/metadata の自己申告）

export const isPMTiles = (url: string): boolean => url.startsWith(PREFIX);
const srcOf = (url: string): string => url.startsWith(PREFIX) ? url.slice(PREFIX.length) : url;
const OPFS = "opfs:", COMPOSITE = "composite:", FINAL = "final:";
/** 複合の構成員に付ける印＝「この範囲はこれで決まり」。その構成員の範囲（ヘッダの bbox・最小ズーム以上）に入るタイルは、
 *  それが持っていなくても後ろの構成員（ネットの planet）へ行かない＝無い（最大ズームより上＝祖先を引き伸ばす・標高は親の段）。
 *  保存した範囲が回線の有無で同じ速さ・同じ絵になる（UNMAP 2026-11-15：回線ありだと保存範囲の中でも z11–12 の標高と z15 の地図をネットへ取りに行っていた。タブレットの東京 z12＝落ち着くまで 2.8 秒・切ると 4.8 秒） */
export const finalMember = (url: string): string => PREFIX + FINAL + srcOf(url);
/** OPFS の道（"rects/a.pmtiles"）→ pmtiles://opfs:… */
export const opfsPMTilesUrl = (path: string): string => PREFIX + OPFS + path.replace(/^\/+/, "");
/** 複数のアーカイブ（pmtiles:// 付きでも無しでも）→ 複合の pmtiles://composite:…（並び＝優先順） */
export const compositePMTilesUrl = (urls: string[]): string => PREFIX + COMPOSITE + urls.map(u => encodeURIComponent(srcOf(u))).join(",");
const isFinal = (m: string): boolean => m.startsWith(FINAL);
const bare = (m: string): string => isFinal(m) ? m.slice(FINAL.length) : m;
/** 複合の構成員（pmtiles:// を除いた形）。複合でなければ null */
export const compositeMembers = (url: string): string[] | null => { const s = srcOf(url); return s.startsWith(COMPOSITE) ? s.slice(COMPOSITE.length).split(",").filter(Boolean).map(decodeURIComponent) : null; };
// 失敗は覚えっぱなしにしない（2026-09-25）：一時的な失敗（オフライン・5xx）でその archive がセッション中ずっと死んでいた。
// pmtiles.js も失敗したヘッダの Promise を自分のキャッシュに抱える＝インスタンスごと捨てて作り直す。
// 失敗直後の要求はしばらく同じ失敗を返す（RETRY_MS）＝タイル毎に再取得の嵐を起こさない。
const RETRY_MS = 5000;
const forgetLater = <T>(map: Map<string, Promise<T>>, key: string, p: Promise<T>, also?: () => void): Promise<unknown> => p.catch(() => setTimeout(() => {
	if (map.get(key) !== p) return;
	map.delete(key); also?.();
}, RETRY_MS));
const archiveOf = (src: string): Promise<PMTiles> => { let pm = archives.get(src); if (!pm) { pm = openArchive(src); archives.set(src, pm); forgetLater(archives, src, pm); } return pm; };

// Range 対応の自動判別：1バイトのレンジプローブが 206 ならレンジ直読（従来）、200＝全量返し
// （Cloudflare Workers Assets が Range を無視する実測 2026-09-01）ならその応答の全量を丸呑みして
// メモリ Source 化＝Range 非対応の静的ホストでも動く（public 同梱の world-z3.pmtiles=2.4MB は許容）。
// 将来 R2 等の 206 ホストへ移してもコードはこのまま＝プローブが勝手にレンジ直読へ寄る。
// OPFS のファイルを読む Source（pmtiles.js の Source IF）。File は読み出しの写し＝書き換え後の読みは失敗する（NotReadableError）＝取り直して 1 回だけやり直す。
// worker でも main でも動く（navigator.storage.getDirectory は両方にある）。
async function opfsFile(path: string): Promise<File> {
	const parts = path.split("/").filter(Boolean);
	if (!parts.length) throw new Error("opfs: empty path");
	let dir = await navigator.storage.getDirectory();
	for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
	return (await dir.getFileHandle(parts[parts.length - 1])).getFile();
}
export function opfsSource(path: string, open: (path: string) => Promise<Blob> = opfsFile): Source {
	let file: Promise<Blob> | null = null;
	const read = async (offset: number, length: number, retry: boolean): Promise<ArrayBuffer> => {
		file ??= open(path);
		try { return await (await file).slice(offset, offset + length).arrayBuffer(); }
		catch (e) { file = null; if (retry) return read(offset, length, false); throw e; }
	};
	return { getKey: () => OPFS + path, getBytes: async (offset, length) => ({ data: await read(offset, length, true) }) };
}

// Range の端末キャッシュ（2026-11-16・既定で入・`?tilecache=0` で切）：HTTP のアーカイブから読んだ範囲（索引の枝・タイル本体）を Cache API に残し、
// 同じ範囲の 2 回目は回線へ行かない。遠い置き場の大きなアーカイブ（UNMAP の planet＝1 枚の取得が数秒）で、一度見た場所が次から即出る
// （4 GB タブレットの実測：取得 4262→105 ms・必要→画面 8264→261 ms）。
// 鍵＝アーカイブの URL＋範囲。版の印＝先頭（ヘッダ＋根の索引）の中身のハッシュ＋ETag＝残した時の印が今の印と違えば使わない（アーカイブが差し替わった）。
// ETag を当てにしない＝別オリジンの置き場は ETag を JS に見せないことがある。
// 先頭＝残した分があればそれですぐ開き、裏で回線の先頭と見比べる（同じなら何もしない）。残していない範囲を回線へ取りに行くのは見比べが済んでから
// ＝差し替わっていたら pmtiles.js の「版が合わない」（EtagMismatch）を投げて、新しい先頭で開き直させる（古い索引で新しいファイルを読まない）。
// 数は RC_MAX で頭打ち（古い順に捨てる）
import { rangeCacheFlag, rangeMergeFlag } from "./rangecache-flag.ts";
export const setRangeCache = (on: boolean): void => { rangeCacheFlag.on = on; };
const RC_NAME = "oj-range-v1", RC_MAX = 1500, RC_TRIM_EVERY = 100;
/** 残す先（Cache API の要る分だけ）。試験は偽物を渡す */
export interface RangeStore { match(key: string): Promise<Response | undefined>; put(key: string, res: Response): Promise<void>; keys(): Promise<readonly Request[] | readonly string[]>; delete(key: string | Request): Promise<boolean> }
const openRangeStore = async (): Promise<RangeStore | null> => { try { return typeof caches === "undefined" ? null : await caches.open(RC_NAME) as unknown as RangeStore; } catch { return null; } };
const fnv = (buf: ArrayBuffer): string => { const u = new Uint8Array(buf); let h = 0x811c9dc5; for (let i = 0; i < u.length; i++) h = Math.imul(h ^ u[i], 0x01000193); return (h >>> 0).toString(16); };
const rcKey = (src: string, tail: string): string => `https://range-cache.invalid/${encodeURIComponent(src)}/${tail}`;
type RangeBytes = { data: ArrayBuffer; etag?: string };
// 同じ範囲を別々の realm（main・タイルの worker たち・描画の worker）が同時に欲しがる時の順番待ち（2026-11-28）。
//   アーカイブは realm ごとに開く＝開いた直後は全員が同じ先頭（16 KB）と同じ葉の索引を回線へ取りに行っていた（本番の /unmap/：planet の先頭 5 回・葉の索引 5 回）。
//   Web Locks（worker でも使える・同じオリジンの realm で共有）で範囲ごとに 1 人だけ回線へ出し、残りは待って Cache API に載った分を読む。
//   待つのは「同じ範囲」だけ＝別々のタイルは今までどおり同時に出る。Web Locks の無い環境はそのまま（重複するだけ）。
/** 範囲ごとの順番待ち（Web Locks の要る分だけ）。試験は偽物を渡す */
export type RangeLock = <T>(name: string, fn: () => Promise<T>) => Promise<T>;
const webLock: RangeLock = (name, fn) => { const l = (globalThis as { navigator?: { locks?: { request?: <T>(n: string, f: () => Promise<T>) => Promise<T> } } }).navigator?.locks; return l?.request ? l.request(name, fn) : fn(); };
const CHECK_FRESH_MS = 10000;   // 先頭の見比べを他の realm が済ませていたら、この間はそれを信じる
/** mismatch＝「版が合わない」の誤り（pmtiles.js の EtagMismatch）を作る口＝投げると pmtiles.js が先頭を読み直す */
export function cachingSource(src: string, inner: Source, open: () => Promise<RangeStore | null> = openRangeStore, mismatch: () => Error = () => new Error("pmtiles: archive changed"), lock: RangeLock = webLock): Source {
	let store: Promise<RangeStore | null> | null = null, puts = 0, ver = "";   // ver＝今の版の印（先頭を読むたびに決まる）
	let checking: Promise<boolean> | null = null, fresh: RangeBytes | null = null;   // checking＝裏の見比べ（true＝差し替わっていた）・fresh＝その時に回線から来た先頭
	const stamp = (r: RangeBytes): string => `${fnv(r.data)}:${r.etag || ""}`;
	const keep = (c: RangeStore | null, k: string, r: RangeBytes): Promise<void> => {
		if (!c || !ver) return Promise.resolve();
		const done = c.put(k, new Response(r.data.slice(0), { headers: { "x-ver": ver, ...(r.etag ? { "x-etag": r.etag } : {}) } })).catch(() => {});
		if (++puts % RC_TRIM_EVERY === 0) (async () => { const ks = await c.keys(); for (let i = 0; i < ks.length - RC_MAX; i++) await c.delete(ks[i]); })().catch(() => {});
		return done;
	};
	const checkedKey = rcKey(src, "checked");
	/** 残した範囲を読む（want＝版の印が合う物だけ。先頭は印を問わない） */
	const hit = async (c: RangeStore | null, k: string, want?: string): Promise<{ r: RangeBytes; ver: string } | null> => {
		const h = c ? await c.match(k).catch(() => undefined) : undefined;
		if (!h || (want !== undefined && h.headers.get("x-ver") !== want)) return null;
		return { r: { data: await h.arrayBuffer(), etag: h.headers.get("x-etag") || undefined }, ver: h.headers.get("x-ver") || "" };
	};
	/** 回線へ出るのは範囲ごとに 1 人。順番が来たらまず残した分を見直す（先に出た realm が載せている）。結果は載せ終わりを待たずに返し、順番は載せ終わるまで持つ */
	const fetchOnce = (c: RangeStore | null, k: string, recheck: () => Promise<RangeBytes | null>, load: () => Promise<RangeBytes>, after: (r: RangeBytes) => Promise<void>): Promise<RangeBytes> =>
		!c ? load().then(async r => { await after(r); return r; }) : new Promise<RangeBytes>((res, rej) => {
			lock(`oj-range:${k}`, async () => {
				const h = await recheck().catch(() => null);
				if (h) { res(h); return; }
				const r = await load();
				const put = after(r);
				res(r); await put;
			}).catch(rej);
		});
	return {
		getKey: () => src,
		getBytes: async (offset, length, signal, etag) => {
			const c = await (store ??= open()), k = rcKey(src, `${offset}-${length}`);
			if (offset === 0) {
				if (fresh) { const r = fresh; fresh = null; return r; }   // 差し替わりに気づいた直後の読み直し＝もう手元にある
				const h = await hit(c, k);
				if (h) {   // 残した先頭ですぐ開く・裏で見比べる
					const old = h.r;
					ver = stamp(old);
					// 見比べも 1 人だけ＝他の realm がさっき済ませていたら、その結果（checked の印）を使う
					checking = lock(`oj-range:${checkedKey}`, async () => {
						const m = c ? await c.match(checkedKey).catch(() => undefined) : undefined;
						if (m && Date.now() - +(m.headers.get("x-at") || 0) < CHECK_FRESH_MS) {
							if (m.headers.get("x-ver") === ver) return false;
							const now = await hit(c, k);   // 差し替わっていた＝先に気づいた realm が新しい先頭を載せている
							if (now && stamp(now.r) === m.headers.get("x-ver")) { ver = stamp(now.r); fresh = now.r; return true; }
						}
						const r = await inner.getBytes(offset, length);
						const changed = stamp(r) !== ver;
						if (changed) { ver = stamp(r); fresh = r; await keep(c, k, r); }
						await c?.put(checkedKey, new Response("1", { headers: { "x-ver": ver, "x-at": String(Date.now()) } })).catch(() => {});
						return changed;
					}).catch(() => false);   // 回線なし＝残した分で続ける
					return old;
				}
				// 初めて＝先頭を回線から。同時に開いた他の realm が載せた直後なら、それを使う（見比べは要らない＝今読まれたばかり）
				return fetchOnce(c, k, async () => { const now = await hit(c, k); if (now) ver = stamp(now.r); return now ? now.r : null; },
					() => inner.getBytes(offset, length, signal, etag),
					async r => { ver = stamp(r); await keep(c, k, r); await c?.put(checkedKey, new Response("1", { headers: { "x-ver": ver, "x-at": String(Date.now()) } })).catch(() => {}); });
			}
			const cached = async (): Promise<RangeBytes | null> => { const h = c && ver ? await hit(c, k, ver) : null; return h ? { data: h.r.data, etag } : null; };
			const h = await cached();
			if (h) return h;
			if (checking && await checking) { checking = null; throw mismatch(); }   // 古い索引のまま新しいファイルを読まない
			return fetchOnce(c, k, cached, () => inner.getBytes(offset, length, signal, etag), r => keep(c, k, r));
		},
	};
}

// 回線の取り順（COG×点群の共通化 段 4 を PMTiles へ・2026-11-25）：HTTP のアーカイブの範囲読みは geopbf/cog/sched の列を通る
//   ＝この realm の COG のタイル・COPC の節と同じ規則（オリジンごとの同時数・優先度の高い順・中断は回線に出る前に列から外す）。
//   優先度＝先頭（ヘッダ＋根の索引）が一番先・それ以外は新しく頼まれた読みほど先（今の画面）。画面を外れたタイルは呼び手の signal（raster-src の abort）で列から外れる。
//   端末キャッシュ（cachingSource・Cache API）はこの外側＝当たった範囲は列に並ばない。OPFS・丸呑み（Range 非対応）は回線に出ないので通さない。
//   同時数（2026-11-28）：PMTiles の読みは 1 本が小さい（タイル 1 枚＝数十 KB）ので、COG・COPC の 6 本とは別の枠（オリジン＋"|pmtiles"）にして PM_CONC 本まで出す。
//   本番の /unmap/ の実測：動かした時の 66〜70 本が 6 本ずつ（× 読む realm の数）で 2.4〜2.6 秒。source.coop は 16 本同時でも 0.8〜1.1 秒で返す。
//   相手の置き場なので上げすぎない＝realm ごとに 12。setPMTilesConcurrency で変えられる（これから開くアーカイブに効く）。
let pmConc = 12;
export const setPMTilesConcurrency = (n: number): void => { pmConc = Math.max(1, n | 0); };
let ticket = 0;
export function scheduledSource(inner: Source, src: string, sched: Scheduler = getScheduler(), key: string = originKey(src)): Source {
	return {
		getKey: () => inner.getKey(),
		getBytes: (offset, length, signal, etag) => sched.run(js => inner.getBytes(offset, length, js, etag), { key, priority: offset === 0 ? Number.MAX_SAFE_INTEGER : ++ticket, signal }),
	};
}

// 「同時に引ける」アーカイブの印（2026-11-28・HEALPix の OSM の束）。Chrome は同じ URL への Range を、HTTP キャッシュの鍵が同じなので 1 本ずつしか送らない
//   （本番の実測：64 KB の Range 16 本が 3.8 秒＝約 230 ms ずつの階段。cache: "no-store" なら 0.3〜0.4 秒で全部同時）。
//   pmtiles.js も Windows の Chrome にだけ同じ手当て（no-store）を持つ＝その旗を立てて全部の環境で効かせる。
//   no-store は全部の HTTP のアーカイブに効かせる（下の noStoreSource）。印を付けたアーカイブはさらに、(2) 共通の取り順（オリジンごと 6 本）を通さない＝同時数は呼び手が決める
//   (3) 探りの 1 往復（0-0）を省く＝Range で読める置き場だと呼び手が知っている。端末キャッシュ（Cache API）は今までどおり外側に付く。
/** Range を fetch の cache: "no-store" で引く FetchSource。pmtiles.js が Windows の Chrome にだけ立てる旗（chromeWindowsNoCache）を全部の環境で立てる。
 *  既定のままだと、同じ URL への Range は HTTP キャッシュの鍵が同じなので 1 本ずつ順に送られる（同時に頼んでも直列）。206 はもともと端末の Cache API（cachingSource）で持つ＝HTTP キャッシュに頼っていない */
const noStoreSource = (m: typeof import("pmtiles"), src: string): Source => { const fs = new m.FetchSource(src); (fs as unknown as { chromeWindowsNoCache: boolean }).chromeWindowsNoCache = true; return fs; };
const parallel = new Set<string>();
/** まとめ読みの設定（2026-12-15・M1＝LAX につながる端末で 1 枚 200〜500 ms の往復が支配）：同じアーカイブへの読みを短い間（windowMs）だけ溜め、
 *  BLOCK 境界に揃えた区間で、隣り合う（間が gap 以下）読みを 1 本の Range にまとめる。区間を境界に揃える＝同じ所を見る人どうしでエッジの置き場（?v= の区間）が当たる。
 *  off＝?hpxmerge=0 相当の戻し口（setPMTilesMerge(false)） */
const MERGE = { on: true, windowMs: 6, gap: 64 * 1024, block: 32 * 1024, max: 2 * 1024 * 1024 };
export const setPMTilesMerge = (o: Partial<typeof MERGE>): void => { Object.assign(MERGE, o); };
type Want = { offset: number; length: number; signal?: AbortSignal; etag?: string; res: (r: { data: ArrayBuffer; etag?: string; cacheControl?: string; expires?: string }) => void; rej: (e: unknown) => void };
/** inner への getBytes を溜めてまとめる Source（先頭 16 KB＝ヘッダと根の索引はまとめない＝最初の 1 本を待たせない） */
export function mergingSource(inner: Source): Source {
	let q: Want[] = [], t: ReturnType<typeof setTimeout> | null = null;
	const flush = (): void => {
		t = null; const ws = q.filter(w => !w.signal?.aborted); for (const w of q) if (w.signal?.aborted) w.rej(new DOMException("aborted", "AbortError")); q = [];
		ws.sort((a, b) => a.offset - b.offset);
		const B = MERGE.block;
		let g: Want[] = [], a = 0, b = 0;
		const go = (g: Want[], a: number, b: number): void => {
			if (g.length === 1) { const w = g[0]; inner.getBytes(w.offset, w.length, w.signal, w.etag).then(w.res, w.rej); return; }
			const ac = new AbortController(); let live = g.length;
			for (const w of g) w.signal?.addEventListener("abort", () => { w.rej(new DOMException("aborted", "AbortError")); if (--live <= 0) ac.abort(); }, { once: true });
			inner.getBytes(a, b - a, ac.signal, g[0].etag).then(r => {
				for (const w of g) if (!w.signal?.aborted) w.res({ ...r, data: r.data.slice(w.offset - a, w.offset - a + w.length) });
			}, e => { for (const w of g) w.rej(e); });
		};
		for (const w of ws) {
			const wa = Math.floor(w.offset / B) * B, wb = Math.ceil((w.offset + w.length) / B) * B;
			if (g.length && wa <= b + MERGE.gap && Math.max(b, wb) - a <= MERGE.max) { g.push(w); b = Math.max(b, wb); continue; }
			if (g.length) go(g, a, b);
			g = [w]; a = wa; b = wb;
		}
		if (g.length) go(g, a, b);
	};
	return {
		getKey: () => inner.getKey(),
		getBytes: (offset, length, signal, etag) => {
			if (!MERGE.on || !rangeMergeFlag.on || offset < 16384) return inner.getBytes(offset, length, signal, etag);
			return new Promise((res, rej) => { q.push({ offset, length, signal, etag, res, rej }); t ??= setTimeout(flush, MERGE.windowMs); });
		},
	};
}

// 回数に上限のある置き場のまとめ読み（2026-12-26・本人「標高も」）：huggingface.co は 1 つの IP から 5 分 3,000 回まで。
//   /japan/pointcloud は 1 画面で標高 788 回・オルソ 128 回を 1 タイル 1 回で読み、2〜3 回開き直すと 429 に当たった。
//   mergingSource は同じ数 ms に頼まれた分だけまとめる。こちらは同時に出す数を絞り、枠が空くのを待つ間に溜まった読みのうち、ファイルの上で隣り合う物を 1 本にする
//   （PMTiles は Hilbert 順＝近くのタイルは続き）。新しく頼まれた読みほど先（今の画面）。429 はこのアーカイブの読みを止めて、待ってから続ける。
const QUOTA_HOST = /^https:\/\/(?:[\w-]+\.)*(?:huggingface\.co|hf\.co)\//i;
export const isQuotaHost = (src: string): boolean => QUOTA_HOST.test(src);
export interface QuotaOptions { /** 同時に出す数 */ parallel?: number; /** 間がこれ以下なら捨て読みしてつなぐ（B） */ gap?: number; /** 1 回の上限（B） */ max?: number; windowMs?: number; /** 429 をやり直す回数 */ retries?: number; sleep?: (ms: number) => Promise<void> }
export function quotaSource(inner: Source, { parallel = 4, gap = 256 * 1024, max = 8 * 1024 * 1024, windowMs = 6, retries = 5, sleep = ms => new Promise(r => setTimeout(r, ms)) }: QuotaOptions = {}): Source {
	type Q = Want & { off: () => void };
	let q: Q[] = [], live = 0, t: ReturnType<typeof setTimeout> | null = null, pause: Promise<void> | null = null;
	const aborted = (): DOMException => new DOMException("aborted", "AbortError");
	const take = (): Q[] => {   // 一番新しい要求と、その前後に続く要求
		const first = q[q.length - 1], a = [...q].sort((x, y) => x.offset - y.offset), end = (w: Q): number => w.offset + w.length;
		let i = a.indexOf(first), j = i, lo = first.offset, hi = end(first);
		for (let grew = true; grew;) {
			grew = false;
			const n = a[j + 1]; if (n && n.offset - hi <= gap && Math.max(hi, end(n)) - lo <= max) { hi = Math.max(hi, end(n)); j++; grew = true; }
			const p = a[i - 1]; if (p && lo - end(p) <= gap && Math.max(hi, end(p)) - p.offset <= max) { lo = p.offset; hi = Math.max(hi, end(p)); i--; grew = true; }
		}
		const g = a.slice(i, j + 1), s = new Set(g); q = q.filter(w => !s.has(w)); return g;
	};
	const run = async (g: Q[]): Promise<void> => {
		const lo = g[0].offset, hi = g.reduce((m, w) => Math.max(m, w.offset + w.length), 0), ac = new AbortController();
		const gone = (): void => { if (g.every(w => w.signal?.aborted)) ac.abort(); };   // 全員が要らなくなった時だけ回線を切る
		for (const w of g) w.signal?.addEventListener("abort", gone, { once: true });
		try {
			for (let k = 0; ; k++) {
				while (pause) await pause;
				if (g.every(w => w.signal?.aborted)) return;
				try {
					const r = await inner.getBytes(lo, hi - lo, ac.signal, g[0].etag);
					for (const w of g) w.res({ ...r, data: g.length === 1 ? r.data : r.data.slice(w.offset - lo, w.offset - lo + w.length) });
					return;
				} catch (e) {
					if (k >= retries || !/\b429\b/.test(String((e as Error)?.message))) throw e;
					pause ??= sleep(Math.min(60, 5 * 2 ** k) * 1000).then(() => { pause = null; });
				}
			}
		} catch (e) { for (const w of g) w.rej(e); }
		finally { for (const w of g) { w.off(); w.signal?.removeEventListener("abort", gone); } }
	};
	const pump = (): void => { t = null; while (live < parallel && q.length) { live++; run(take()).finally(() => { live--; pump(); }); } };
	return {
		getKey: () => inner.getKey(),
		getBytes: (offset, length, signal, etag) => {
			if (offset < 16384) return inner.getBytes(offset, length, signal, etag);   // 先頭（ヘッダと根の索引）は待たせない
			if (signal?.aborted) return Promise.reject(aborted());
			return new Promise((res, rej) => {
				const cut = (): void => { q = q.filter(x => x !== w); rej(aborted()); }, w: Q = { offset, length, signal, etag, res, rej, off: () => signal?.removeEventListener("abort", cut) };
				signal?.addEventListener("abort", cut, { once: true });
				q.push(w); t ??= setTimeout(pump, windowMs);
			});
		},
	};
}
export const pmtilesParallelRanges = (url: string): void => { parallel.add(srcOf(url)); };

// Range で読めない置き場の見分け（2026-11-28・探りの 1 往復をやめた）：以前は開く前に `bytes=0-0` を 1 本送って 206 か 200 かを見ていた＝初めて開く時に 1 往復余分。
//   今は先頭（ヘッダ＋根の索引）の読みそのものを探りにする＝pmtiles.js の FetchSource は、Range を無視して全量（200）が返ると「Byte Serving」の誤りを投げる。
//   その時だけ全量を取り直して丸呑みし、以後はメモリから返す（Cloudflare Workers Assets＝public 同梱の小さなアーカイブ）。Range で読める置き場は余分な往復なし。
const NO_RANGE = /Byte Serving/i;
export function probingSource(src: string, inner: Source, slurp: (src: string) => Promise<ArrayBuffer> = async s => { const r = await fetch(s); if (!r.ok) throw new Error(`Bad response code: ${r.status}`); return r.arrayBuffer(); }): Source {
	let mem: Promise<ArrayBuffer> | null = null;
	const cut = async (offset: number, length: number): Promise<RangeBytes> => ({ data: (await mem!).slice(offset, offset + length) });
	return {
		getKey: () => src,
		getBytes: async (offset, length, signal, etag) => {
			if (mem) return cut(offset, length);
			try { return await inner.getBytes(offset, length, signal, etag); }
			catch (e) {
				if (offset !== 0 || !NO_RANGE.test(String((e as Error)?.message))) throw e;
				mem ??= slurp(src); mem.catch(() => { mem = null; });
				return cut(offset, length);
			}
		},
	};
}

/** pmtiles.js の索引の置き場（SharedPromiseCache）を、失敗を覚えっぱなしにしない物にする（2026-11-30）。
 *  元の getDirectory は、読みに失敗した索引の枝の Promise を消さずに持ち続ける＝その枝の下のタイルは、回線が戻っても頁を読み直すまで全部同じ失敗を返した
 *  （落とした要求 28 件に対して失敗 185 件・緑が大きな区画ごと戻らなかった）。失敗した枝は捨てる＝次の要求で読み直す */
export function forgetfulDirCache(m: typeof import("pmtiles")): InstanceType<typeof import("pmtiles").SharedPromiseCache> {
	class Cache extends m.SharedPromiseCache {
		override async getDirectory(source: Source, offset: number, length: number, header: Parameters<InstanceType<typeof m.SharedPromiseCache>["getDirectory"]>[3], signal?: AbortSignal) {
			const k = `${source.getKey()}|${header.etag || ""}|${offset}|${length}`, pr = super.getDirectory(source, offset, length, header, signal), v = this.cache.get(k);
			try { return await pr; }
			catch (e) { if (v && this.cache.get(k) === v) { this.cache.delete(k); (this as unknown as { pendingFetches?: Map<string, unknown> }).pendingFetches?.delete(k); } throw e; }
		}
		// ヘッダも同じ（タイルだけ読む道＝fetchPMTilesAt は pmtilesInfo の作り直しを通らない＝開いた直後の失敗がその束ごと残った）
		override async getHeader(source: Source) {
			const k = source.getKey(), pr = super.getHeader(source), v = this.cache.get(k);
			try { return await pr; }
			catch (e) { if (v && this.cache.get(k) === v) this.cache.delete(k); throw e; }
		}
	}
	return new Cache();
}
async function openArchive(src: string): Promise<PMTiles> {
	const m = await import("pmtiles");
	const dirs = forgetfulDirCache(m);
	if (src.startsWith(OPFS)) return new m.PMTiles(opfsSource(src.slice(OPFS.length)), dirs);
	if (parallel.has(src)) {
		const fs = mergingSource(noStoreSource(m, src));   // まとめ読み（隣のタイルの Range を 1 本に）
		const st = rangeCacheFlag.on ? await openRangeStore() : null;
		return new m.PMTiles(st ? cachingSource(src, fs, async () => st, () => new m.EtagMismatch("archive changed")) : fs, dirs);
	}
	const store = rangeCacheFlag.on ? await openRangeStore() : null;
	const sched = getScheduler(), key = `${originKey(src)}|pmtiles`;
	sched.setConcurrency(pmConc, key);
	const one = scheduledSource(noStoreSource(m, src), src, sched, key), net = isQuotaHost(src) ? quotaSource(one) : one;   // 回線＝共通の取り順を通す。Range は no-store で引く（基図の PMTiles も・2026-11-28）＝取り順の枠が本当に同時に出る
	return new m.PMTiles(probingSource(src, store ? cachingSource(src, net, async () => store, () => new m.EtagMismatch("archive changed")) : net), dirs);
}

// アーカイブの自己申告（ヘッダの bbox とズーム域・metadata の層名/出典）。**範囲制御の正本はここ**＝
// 呼び出し側に bbox を手で持たせない（GSI の JP_COVERAGE は配信元が黙って 404 を返す HTTP タイル用の
// 外付け知識だが、PMTiles は「どこを・どのズームで持っているか」を自分で宣言している＝データが先）。
// 一度読んだヘッダは archive ごとにキャッシュ＝タイル毎の再取得はしない。
export function pmtilesInfo(url: string): Promise<PMTilesInfo> {
	const src = srcOf(url);
	let info = infos.get(src);
	if (!info) {
		const members = compositeMembers(src);
		info = members ? compositeInfo(members) : (async (): Promise<PMTilesInfo> => {
			const pm = await archiveOf(src);
			const h = await pm.getHeader();
			const md = await pm.getMetadata().catch(() => null) as PMMetadata | null;   // metadata 欠落は致命ではない（層名が要らない用途もある）
			// 全球（±180）は bbox 判定を掛けない＝縁のタイルを丸め誤差で落とさないため。
			// 範囲を書いていないヘッダ（幅か高さが 0＝全部 0 の GEL の標高アーカイブなど）も範囲なしとして読む＝大きさ 0 の範囲だと全部のタイルが「外」になり 1 枚も取りに行かない
			//（2026-11-30：unmap・unmap-equaltiles の陰影が 1 枚も出ていなかった）
			const full = (h.minLon <= -180 && h.maxLon >= 180) || !(h.maxLon > h.minLon && h.maxLat > h.minLat);
			return {
				bbox: full ? null : [h.minLon, h.minLat, h.maxLon, h.maxLat],
				minZoom: h.minZoom, maxZoom: h.maxZoom,
				layers: Array.isArray(md?.vector_layers) ? md.vector_layers.map(l => l.id).filter(Boolean) : [],
				vectorLayers: vectorLayersOf(md),   // 層の一覧（id・fields・minzoom・maxzoom＝TileJSON と同じ形・検査表示 #174）
				attribution: md?.attribution || null,
				name: md?.name || null,
				// タイルの種別＝ヘッダの自己申告（pmtiles.js TileType）。ベクタ（mvt／mlt）は登録簿の名前・ラスタ（png/jpeg/webp/avif）＝画像タイル層の領分。
				// ベクタ配管（fetchPMTiles）はラスタのアーカイブを解読器に流さず空タイルで返す（下の門）。
				tileType: tileTypeName(h.tileType),
			};
		})();
		infos.set(src, info);
		forgetLater(infos, src, info, () => archives.delete(src));   // ヘッダの失敗は archive ごと作り直す
	}
	return info;
}

// 複合の申告＝読めた構成員の和（bbox の和・ズーム域の和・層名の和・出典を並べる）。形式は先頭の構成員。どれも読めなければ失敗（＝少し後にやり直す）
async function compositeInfo(members: string[]): Promise<PMTilesInfo> {
	const got = (await Promise.allSettled(members.map(m => pmtilesInfo(PREFIX + bare(m))))).flatMap(r => r.status === "fulfilled" ? [r.value] : []);
	if (!got.length) throw new Error("pmtiles composite: no member could be read");
	const bbox = got.some(i => !i.bbox) ? null : [Math.min(...got.map(i => i.bbox![0])), Math.min(...got.map(i => i.bbox![1])), Math.max(...got.map(i => i.bbox![2])), Math.max(...got.map(i => i.bbox![3]))];
	const vl = new Map<string, VectorLayerInfo>(); for (const i of got) for (const l of i.vectorLayers || []) if (!vl.has(l.id)) vl.set(l.id, l);
	return {
		bbox, minZoom: Math.min(...got.map(i => i.minZoom)), maxZoom: Math.max(...got.map(i => i.maxZoom)),
		layers: [...new Set(got.flatMap(i => i.layers))], vectorLayers: vl.size ? [...vl.values()] : null,
		attribution: [...new Set(got.map(i => i.attribution).filter(Boolean))].join(" · ") || null,
		name: got[0].name, tileType: got[0].tileType,
	};
}
// 1 枚の生タイル（範囲の門つき）＋そのアーカイブの申告。複合＝先頭から順に、門を通り索引に在る最初の構成員（読めない構成員は飛ばす）
async function rawTile(src: string, z: number, x: number, y: number, signal?: AbortSignal | null): Promise<{ data: Uint8Array; info: PMTilesInfo } | null> {
	const members = compositeMembers(src);
	if (members) {
		for (const m of members) {
			const r = await rawTile(bare(m), z, x, y, signal).catch(e => { if ((e as Error)?.name === "AbortError") throw e; return null; });
			if (r) return r;
			if (isFinal(m)) {   // 「決まり」の構成員の範囲の中＝後ろ（ネット）へ行かない
				const i = await pmtilesInfo(PREFIX + bare(m)).catch(() => null);
				// 全球のアーカイブ（bbox なし）は「決まり」にしない（全部を塞ぐ）。縁はヘッダの丸め（1e-7°）で隣のタイルに掛かって見えるので少し内側で見る
				const b = i?.bbox, e = 1e-5;
				if (i && b && z >= i.minZoom && !tileOutsideCoverage(x, y, z, [b[0] + e, b[1] + e, b[2] - e, b[3] - e])) return null;
			}
		}
		return null;
	}
	// 範囲の門＝アーカイブ自身のヘッダ。索引を歩く前に落とす（ズーム域外・bbox 外は「そこに無い」が正しい答え）。
	// 索引ミスでも致命ではないが、日本域アーカイブを全球ビューで開くと毎フレーム無駄な走査が出るため門で止める。
	const info = await pmtilesInfo(src);
	if (z < info.minZoom || z > info.maxZoom) return null;
	if (tileOutsideCoverage(x, y, z, info.bbox)) return null;
	const t = await (await archiveOf(src)).getZxy(z, x, y, signal as AbortSignal | undefined);
	// 索引に無い＝正当な「そこにタイルが無い」（HTTP 404 と同じ扱い）
	if (!t || !t.data || !t.data.byteLength) return null;
	return { data: new Uint8Array(t.data), info };
}

export async function fetchPMTiles(url: string, z: number, x: number, y: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<TileData> {
	const src = srcOf(url);
	const info = await pmtilesInfo(url);
	if (isRasterTileType(info.tileType)) return { __empty: true };   // ラスタのアーカイブ＝ベクタ配管の領分でない（画像タイル層 raster.js が読む）＝解読器に画像を流さない
	let t = await rawTile(src, z, x, y, signal), d = 0;
	// 複合でどの構成員にも無い＝一番近い祖先を引き伸ばす（過拡大・overzoom.ts）。端末の範囲の外＝世界の土台・範囲の上限ズームより上＝範囲の最後のズーム
	if (!t && compositeMembers(src)) for (d = 1; d <= z && !t; d++) t = await rawTile(src, z - d, x >> d, y >> d, signal);
	if (t && d > 0) d--;   // 抜けた時に 1 つ進んでいる
	if (!t || isRasterTileType(t.info.tileType)) return { __empty: true };   // 無い＝空タイルとして ready
	// 形式＝そのタイルを出したアーカイブのヘッダの申告。tileType 0（unknown）は従来どおり MVT として読む（種別を書かない古いアーカイブ）。未登録の形式（mlt のプラグイン無し）＝decodeTile が一度だけ警告して空
	const enc = t.info.tileType === "unknown" ? "mvt" : t.info.tileType;
	await loadTileFormat(enc);
	const tile = decodeTile(t.data, need, enc);
	if (!(d > 0) || (tile as { __empty?: true }).__empty) return tile;
	const oz = overzoomTile(tile as import("./tileformat.ts").DecodedTile, d, x & ((1 << d) - 1), y & ((1 << d) - 1));
	carryDecodeCost(tile, oz);
	return oz;
}

// ラスタ PMTiles の生タイル（画像のバイト列＝png/jpeg/webp/avif そのまま・pmtiles.js がタイル圧縮を解く）。
// 範囲の門は fetchPMTiles と同じ（アーカイブの自己申告）。null＝正当な「そこに無い」（索引外・域外）＝呼び手は空扱い。
// 画像タイル層（raster.js）のプロバイダ "pmtiles" が使う＝XYZ の HTTP 404 と同じ意味論に揃える。
export async function fetchPMTilesRaw(url: string, z: number, x: number, y: number, signal?: AbortSignal | null): Promise<Uint8Array | null> {
	return (await rawTile(srcOf(url), z, x, y, signal))?.data ?? null;
}

// 範囲の門を通さない生タイル（HEALPix の面の PMTiles＝z/x/y がメルカトルの番地でない＝ヘッダの bbox・tileOutsideCoverage と比べられない・healpix-vt-src.ts）。
// 複合（pmtiles://composite:…）は構成員を順に引く（EqualTiles の面＝端末の切り出し＋オンラインの束・hpx-local.ts）。索引に無い＝null。取り口（Range・取り順・端末のキャッシュ）は他と同じ archiveOf
export async function fetchPMTilesAt(url: string, z: number, x: number, y: number, signal?: AbortSignal | null): Promise<Uint8Array | null> {
	// 複合（EqualTiles の面＝端末の切り出し＋オンラインの束・hpx-local.ts）：先頭から、そのタイルを持つ最初の構成員。範囲の門は通さない（番地がメルカトルではない）。
	//   読めない構成員（回線なし・消えたファイル）は飛ばす。どれも持たず、どこかが読めなかった時だけ投げる＝取り直しは呼び手に任せる（無いと決めて控えない）
	const members = compositeMembers(url);
	if (members) {
		let err: unknown = null;
		for (const m of members) {
			try { const b = await fetchPMTilesAt(PREFIX + bare(m), z, x, y, signal); if (b) return b; }
			catch (e) { if ((e as Error)?.name === "AbortError" || signal?.aborted) throw e; err = e; }
		}
		if (err) throw err;
		return null;
	}
	const t = await (await archiveOf(srcOf(url))).getZxy(z, x, y, signal as AbortSignal | undefined);
	return t?.data?.byteLength ? new Uint8Array(t.data) : null;
}

// pmtiles.js TileType（ヘッダ 1 バイト）→ 名前。0=unknown 1=mvt 2=png 3=jpeg 4=webp 5=avif 6=mlt。
// ベクタの名前は登録簿（pmtilesType）から引く＝プラグインが増えれば表を触らずに増える。既知だが未登録（mlt のプラグイン無し）でも名前は返す
// ＝decodeTile の「未登録」の警告が形式名で言える。
const RASTER_TYPE: Record<number, string> = { 2: "png", 3: "jpeg", 4: "webp", 5: "avif" }, KNOWN_VECTOR_TYPE: Record<number, string> = { 1: "mvt", 6: "mlt" };
const tileTypeName = (code: number): string => tileFormatOfPmtilesType(code) ?? RASTER_TYPE[code] ?? KNOWN_VECTOR_TYPE[code] ?? "unknown";
export const RASTER_MIME: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp", avif: "image/avif" };
export const isRasterTileType = (t: unknown): boolean => t === "png" || t === "jpeg" || t === "webp" || t === "avif";
