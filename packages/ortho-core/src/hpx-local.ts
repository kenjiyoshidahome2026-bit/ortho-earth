// EqualTiles の束（index.json＋face{f}.pmtiles の置き場）を、端末（OPFS）に保存したセルの切り出しと重ねて読む口（2026-12-04・unmap-equaltiles の範囲の保存）。
// 印は置き場の URL の # に載せる＝「<置き場>#hpxlocal=<JSON>」。URL の文字列だけが main → tile worker・render worker・ground worker へ渡る＝配線を足さずに届く。
//   JSON＝{ i: 目録の写しの OPFS の道, f: { 面: [OPFS の道…] }, o: 0（回線を読まない） }。
//   面のアーカイブ＝端末の切り出し（並び＝優先順）を先に、オンラインの束を最後に束ねる複合（pmtiles://composite:…）。端末に無いタイルだけネットへ行く。
//   目録＝オンラインを先に取り、取れない時（機内モード）は端末の写しを読む。
// 置き場の後ろに "/" を足す呼び手（replace(/\/?$/, "/")）がいても読めるように、JSON の後ろの余りは捨てる。
import { compositePMTilesUrl, opfsPMTilesUrl } from "./pmtiles-src.ts";
import { packHpxParts } from "./hpx-parts.ts";
import { seededHpxIndex } from "./hpx-index-seed.ts";

export interface HpxLocal {
	/** 目録（index.json）の写しの OPFS の道。回線が無い時に読む */
	index?: string | null;
	/** 面ごとの端末の切り出し（OPFS の道・並び＝優先順） */
	faces: Record<number, string[]>;
	/** false＝オンラインの束を読まない（端末の物だけ） */
	online?: boolean;
}
const MARK = "#hpxlocal=";

/** 置き場の URL に端末の切り出しの印を付ける（face の空の面は省く）。端末に何も無ければ置き場をそのまま返す */
export function withHpxLocal(base: string, local: HpxLocal | null): string {
	const root = splitHpxLocal(base).base;
	if (!local) return root;
	const f: Record<string, string[]> = {};
	for (const [k, v] of Object.entries(local.faces)) if (v?.length) f[k] = v;
	if (!Object.keys(f).length && !local.index && local.online !== false) return root;
	// 末尾の "/"＝置き場の後ろに "/" を足す呼び手（globe の eqtDemSpecOf）でも同じ文字列のまま＝読み口の控え（sharedHpxDem は URL ごと）を分け合う
	return root + MARK + encodeURIComponent(JSON.stringify({ ...(local.index ? { i: local.index } : {}), f, ...(local.online === false ? { o: 0 } : {}) })) + "/";
}

// 末尾に "/" を 1 つ（正規表現を使わない＝"#" や "/" が続く長い文字列でも線形・CodeQL の多項式の正規表現）
const slash = (s: string): string => s.endsWith("/") ? s : s + "/";
/** 印を外した置き場（末尾は "/"）と、端末の切り出し（無ければ null） */
export function splitHpxLocal(url: string): { base: string; local: HpxLocal | null } {
	const at = url.indexOf(MARK);
	if (at < 0) { const h = url.indexOf("#"); return { base: slash(h < 0 ? url : url.slice(0, h)), local: null }; }
	const base = slash(url.slice(0, at));
	let s = url.slice(at + MARK.length);
	try { s = decodeURIComponent(s); } catch { return { base, local: null }; }
	const end = s.lastIndexOf("}");
	try {
		const j = JSON.parse(s.slice(0, end + 1)) as { i?: unknown; f?: Record<string, unknown>; o?: unknown };
		const faces: Record<number, string[]> = {};
		for (const [k, v] of Object.entries(j.f ?? {})) if (Array.isArray(v) && /^\d+$/.test(k) && +k < 12) faces[+k] = v.filter((p): p is string => typeof p === "string" && !!p);
		return { base, local: { index: typeof j.i === "string" ? j.i : null, faces, online: j.o !== 0 } };
	} catch { return { base, local: null }; }
}

/** 面のアーカイブの URL。online＝オンラインの束の面（pmtiles://…?v=…）。端末の切り出しがあれば先に束ねる。読む物が何も無ければ null */
export function hpxFaceUrl(online: string, face: number, local: HpxLocal | null): string | null {
	const mine = local?.faces[face] ?? [], net = local?.online === false ? [] : [online];
	const urls = [...mine.map(opfsPMTilesUrl), ...net];
	return !urls.length ? null : urls.length === 1 ? urls[0] : compositePMTilesUrl(urls);
}

async function opfsBytes(path: string): Promise<Uint8Array> {
	const parts = path.split("/").filter(Boolean);
	let d = await navigator.storage.getDirectory();
	for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p);
	return new Uint8Array(await (await (await d.getFileHandle(parts[parts.length - 1])).getFile()).arrayBuffer());
}
const gunzipMaybe = async (b: Uint8Array): Promise<Uint8Array> => b[0] === 0x1f && b[1] === 0x8b ? new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()) : b;

// 目録は 1 つのスレッドで置き場ごとに 1 回だけ取る（2026-12-17・公開の頁の実測：束ごとに 6 回＝頁 2・tile worker 4）。
//   頁の中＝同じ 5 分の窓の読みは 1 本の約束を分け合う（札の probeTiles・地図の読み口・標高の読み口）。worker＝main から渡される（hpx-index-seed.ts）
const reads = new Map<string, Promise<unknown>>();
/** 読んだ目録の控えを忘れる（試験で「新しい頁」を作る口） */
export function forgetHpxIndexReads(): void { reads.clear(); }
/** 目録（index.json）の中身。オンラインを先に（5 分ごとに変わる印 ?t= 付き・置き場の JSON は gzip のまま届く事がある＝自分で解く）、取れなければ端末の写し */
export async function readHpxIndex(base: string, local: HpxLocal | null, fetchFn: (url: string, init?: RequestInit) => Promise<Response>, label = "hpx"): Promise<unknown> {
	let err: unknown = null;
	if (local?.online !== false) {
		const sd = await seededHpxIndex(base);
		if (sd != null) return sd;
		const url = `${slash(base)}index.json?t=${Math.floor(Date.now() / 300000)}`;
		let r = reads.get(url);
		if (!r) {
			reads.set(url, r = (async () => {
				const res = await fetchFn(url, { cache: "no-cache" });
				if (!res.ok) throw new Error(`${label} index HTTP ${res.status}`);
				return packHpxParts(JSON.parse(new TextDecoder().decode(await gunzipMaybe(new Uint8Array(await res.arrayBuffer())))));
			})());
			r.catch(() => { if (reads.get(url) === r) reads.delete(url); });   // 失敗は覚えない＝次の読みで取り直す
		}
		try { return await r; } catch (e) { err = e; if (!local?.index) throw e; }
	}
	if (local?.index) return JSON.parse(new TextDecoder().decode(await gunzipMaybe(await opfsBytes(local.index))));
	throw err ?? new Error(`${label}: no index`);
}
