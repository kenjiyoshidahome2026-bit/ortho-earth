import { spawnWorker } from "../workerFactory.ts";
import { builtinWorker } from "../builtinWorkers.ts";
import { index_alos, encodeName, decodeName, inBbox, setApiUrl, load } from "./loader.ts";   // load＝worker が立たない時のその場読み（静的に＝動的 import は入口の top-level await と待ち合う・2026-09-25）
import { Cache } from "native-bucket";
import type { CacheFn } from "native-bucket";
import type { ElevGrid } from "../elevation.ts";
import type { ElevTile } from "./worldatlas.ts";
import type { HeightRequest, HeightResponse } from "../worker-msg.ts";

/** 地域の申告＝どの域のどの段を裸地（DTM）へ焼き直したか */
export interface DtmDecl { bbox: number[]; range: number; brand: string; rebaked?: Record<string, string> }
export interface TileLoaderOptions { dtm?: DtmDecl | null; apiUrl?: string }
/** (lng0, lat0, range) → タイル｜null。byName＝名前直指定（WORLD_ATLAS 等） */
export type TileLoader = ((lng0: number, lat0: number, range: number, /** R01 を JAXA（AW3D30 の 5° zip）まで取りに行かない＝端末の控えと bucket（申告域）だけ */ noRemote?: boolean) => Promise<ElevTile | null>) & { byName: (name: string) => Promise<ElevTile | null> };
export interface GetHeightOptions { /** この 1° セルの R01 を JAXA まで取りに行かない（外来の標高タイルが覆っている等）＝R10 の値で答える。申告域（dtm）の bucket は引く */ noRemote?: (lng0: number, lat0: number) => boolean; dtm?: DtmDecl | null; apiUrl?: string; level1?: number; level2?: number; onstart?: (name: string) => void; onend?: (name: string) => void }
export type GetHeight = ((lng: number, lat: number, zoom?: number, o?: { wait?: boolean }) => Promise<number>) & { terminate: () => void };
type Res = (obj: ElevTile | null) => void;
interface Lane { w: Worker | null; queue: { name: string; res: Res; bakedOnly?: boolean }[]; busy: boolean; abort?: (() => void) | null }

/** 申告域（dtm）が R01 を bucket に焼いてあるセルか＝AW3D30 一覧（JAXA）に依らず bucket を引いてよい */
export const dtmBaked = (dtm: DtmDecl | null | undefined, lng0: number, lat0: number, range: number): boolean => !!dtm && range === dtm.range && inBbox(dtm.bbox, lng0, lat0);

// 焼き直し前の古い表層(DSM)キャッシュを失効させる判定。**どの域のどの段を裸地(DTM)へ焼き直したかは
// 呼び出し側の申告（opts.dtm）**＝このパッケージは地域を知らない（2026-09-17 に日本の bbox を撤去）。
//   dtm = { bbox:[西,南,東,北], range, brand } ／ 未申告(null)＝失効させない＝素の全球データのまま。
// 判定は「brand 銘のあるタイルだけ信用」の向き：source フィールド導入前に焼かれた旧タイルは
// source=undefined＝旧判定（"ALOS"で始まる時だけ失効）をすり抜けて DSM が永久に生き残っていた
//（東新橋の屋上斜面＝PLATEAU 接地リフトが旧 DSM を食った実測。札幌は初取得が bucket 側で無症状）。
// 1 枚のタイルの中の標高（x,y＝タイルの中の位置 0〜1・y は南から）。値は画素の中心にある（row0＝北・焼き＝bake-dem10b の lat0+1−(r+½)/H）＝
//   描く側（elevation.js downsampleFlipped・renderer の resampleCell＝gx = u·w − ½）と同じ規約で一次補間する。
//   旧＝画素の角に値があるとして読んでいた（行 = h − ⌊y·h⌋・y||1）＝半画素ずれ（R01 で東へ・南へ 0.5 秒＝熱海で東西 13 m・南北 15 m の所の値）。
//   点群の地面と地理院 DEM5A で確かめた（点群計画 段 4・2026-10-15）。データが無い時は 0（呼び手が粗い段へ落とす）
export function sampleCell(v: ElevGrid | null | undefined, x: number, y: number): number {
	if (!v || !v.data) return 0;
	const a = v.data, w = v.width, h = v.height;
	const X = Math.min(Math.max(x * w - 0.5, 0), w - 1), Y = Math.min(Math.max((1 - y) * h - 0.5, 0), h - 1);   // Y＝北から
	const x0 = X | 0, y0 = Y | 0, x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1), fx = X - x0, fy = Y - y0;
	const top = a[y0 * w + x0] + (a[y0 * w + x1] - a[y0 * w + x0]) * fx, bot = a[y1 * w + x0] + (a[y1 * w + x1] - a[y1 * w + x0]) * fx;
	return top + (bot - top) * fy;
}

export const staleDSM = (name: string, obj: { source?: unknown } | null | undefined, dtm: DtmDecl | null | undefined): boolean => {
	if (!obj || !dtm) return false;
	// 個別に焼き直したタイル（dtm.rebaked＝名前 → 新しい焼きの source が含む印）：印の無い IDB の写しは焼き直し前＝失効（2026-10-23・孀婦岩の 1° が陸だった件）。
	// IDB はタイル名を鍵に永久に勝つ＝bucket を差し替えただけでは一度見た人に届かない
	const mark = dtm.rebaked?.[name];
	if (mark && !String(obj.source || "").includes(mark)) return true;
	if (String(obj.source || "").startsWith(dtm.brand)) return false;   // 焼き直し済み＝信用
	const [lng, lat, range] = decodeName(name);
	// 粗い段（R10）も申告域の中は「brand の銘を含む」物だけ信用（2026-10-02）：日本の R10 は GEBCO ベースに DEM10B を転写して焼き直した
	// （源の銘＝"GEBCO 2026 + GSI DEM10B(JP)"）。転写前の GEBCO だけの R10 は 10° タイルの境（東北 140°E）に段差＝縦の継ぎ目を持つ＝
	// IDB に残る旧タイルは失効させて bucket を見直す（海だけのセルも同じ銘で焼いてある＝毎セッション取り直しにはならない）。
	if (range === 10 && inBbox(dtm.bbox, lng, lat)) return !String(obj.source || "").includes(dtm.brand);
	if (range !== dtm.range || !inBbox(dtm.bbox, lng, lat)) return false;
	// noBake（bucket未収録の印）は申告域の「外」概念だが、域内の収録外の土地（韓国・台湾等）にも付く。
	// 域内では noBake を信用しない＝毎セッション bucket を確認（load_gepco の decode 事故で日本セルに
	// noBake が毒入りした実害の自己修復。本当に未収録の外国陸地は再取得のコスト＝レアケースとして許容）。
	return true;   // brand 銘なし（旧 DSM 明記・無記名・noBake とも）＝失効 → bucket を再確認
};

// AW3D30 一覧（index_alos）の取得＝JAXA が落ちていても標高系を止めない。IDB 命中はそれを使い、取れなければ空の一覧で続行
//（日本域は bucket の DEM10B、海外は R90/R10 のまま・R01 だけ一覧到着まで無し）し、裏で指数バックオフ再取得＝届いたら差し替え。
// IDB には成功した一覧だけ保存。旧＝一覧の 503 が createTileLoader/createGetHeight ごと reject＝terrain は 8 回再試行の末に打ち切り、
// profile 等は未捕捉例外＝JAXA 停止中（2026-09-16 実測 503）は日本の山まで平らになっていた。
async function loadAlosIndex(cache: CacheFn | null, onUpdate: (idx: Record<string, string>) => void): Promise<Record<string, string>> {
	const cached = cache ? await Promise.resolve(cache("index_alos")).catch(() => null) as Record<string, string> | null : null;
	if (cached) return cached;
	const fetchAndStore = async (): Promise<Record<string, string>> => { const idx = await index_alos(); if (cache) Promise.resolve(cache("index_alos", idx)).catch(() => {}); return idx; };
	try { return await fetchAndStore(); }
	catch (e) {
		console.warn(`[altpbf] AW3D30 index unavailable (${(e as Error)?.message ?? e}) = continuing without index, refetching in background`);
		let wait = 30000, tries = 0;
		const again = (): ReturnType<typeof setTimeout> => setTimeout(async () => {
			try { onUpdate(await fetchAndStore()); }
			catch { if (++tries < 8) { wait = Math.min(wait * 2, 600000); again(); } }
		}, wait);
		again();
		return {};
	}
}

// ラスタタイルを返すローダー（点サンプラでなく生タイル）。ortho-japan の GPU アトラス用。
// R90/R10=bucket・R01=JAXA（ALOS）を worker で読み、IDB キャッシュ。R01 は ALOS 未整備域では null。
export async function createTileLoader(opts: TileLoaderOptions = {}): Promise<TileLoader> {
	const dtm = opts.dtm || null;   // 地域の申告（packages/jp/src/dtm.ts 等）。未指定＝失効判定なし
	if (opts.apiUrl) setApiUrl(opts.apiUrl);   // メイン側の bucket/JAXA fetch（index_alos 等）に必要
	// IDB 不可（プライベートブラウズ/破損）は「キャッシュ無しで続行」へ縮退＝標高システムを一発死させない
	//（旧・素の await は reject が createTileLoader ごと落とし、山が永久に平らになる＝iPhone私的モード実症状）。
	// worker 側（altpbf.js load）は元から getCache().catch(()=>null) で同じ縮退＝これで経路が揃う。
	const cache = await Cache("GIS/alt").catch((e: unknown) => { console.warn("[tileLoader] IDB disabled (continuing without cache)", (e as Error)?.message ?? e); return null; });
	// AW3D30 一覧で起動を待たせない（2026-11-05・本人報告「モバイルの立ち上がりが遅い＝⛰ 標高ローダー 初期化中…が長い」）：一覧は proxy の
	// check＋本体 360KB の 2 往復＝モバイル回線では数秒で、その間ローダ全体が未成立＝R10/R90 まで止まり地形が平ら・トーストが出続けた。
	// ここでは一覧を待たずにローダを成立させ（R10・R90・byName は即）、**R01 の有無の判定だけ**が一覧の到着を待つ（従来と同じ答え＝
	// 一覧に無いセルは null・取得失敗＝空の一覧＝R01 無し）。初版（#958）は未着の間「不明＝通す」にしたが、海のセル（一覧に無い）が
	// JAXA の 5° zip の取り寄せ（応答まで数十秒）へ流れ、その間 getCell が待ち続け、外来 DEM（quantized-mesh）の焼き込みまで遅れた
	// ＝検定 t-qmesh の renderedLand が落ちた（配布の門で退行として停止・2026-11-05）
	let index: Record<string, string> | null = null;   // null＝一覧がまだ無い（到着まで R01 の判定は indexReady を待つ）
	const tIdx = performance.now();
	const indexReady = loadAlosIndex(cache, i => { index = i; }).then(i => { index = i; console.log(`[tileLoader] AW3D30 index ${Object.keys(i).length ? "ready" : "unavailable (R01 off until refetched)"} in ${(performance.now() - tIdx) | 0} ms`); });
	const existAlos = async (lng: number, lat: number): Promise<boolean> => { if (!index) await indexReady; return !!index![encodeName(lng, lat)]; };
	// worker プール：1本直列だと初訪問時に視野分のセル（R10で最大64枚）が1枚ずつ順番待ちになり
	// 地形の立ち上がりが数倍遅い。各workerは従来通り1件ずつ直列（応答FIFO＝取りこぼさない）で、
	// プール間はラウンドロビン＝並列。IDBキャッシュ後は経路無関係に即答。
	const NW = Math.min(3, Math.max(1, (navigator.hardwareConcurrency || 4) - 2));   // 低コア端末(タブレット)ではプールを絞る＝worker乱立でメインが飢えない
	// 入れ子 worker が無い環境への退避（2026-09-21）：このローダは ortho-japan では render worker の中で動く＝worker から
	// worker を立てる。入れ子 worker を持たない実行環境（Claude デスクトップの内蔵ブラウザ＝Electron・iOS Safari 15.5 未満 等）
	// では 1 本も立たず、毎回 opaque な error を吐いて地形が出なかった。worker.ts の中身は load(name) 一発＝同じ load を
	// この場で呼べば結果は同じ。最初の 1 本がメッセージを返す前に落ちたら（＝環境として立たない）その場実行へ切り替える。
	// 一度でも動いた worker の後の死は従来どおり「作り直し」（実環境の一過性の死と区別する）。
	let inline = typeof Worker === "undefined";   // worker 内に Worker コンストラクタが無い環境（古い Safari）
	let everOk = false;                            // どれかの worker が一度でも返事をした
	const inlineLoad = async (name: string, bakedOnly = false): Promise<ElevTile | null> => {
		try { return await load(name, { bakedOnly }); } catch { return null; }   // worker.ts と同じ＝失敗は null
	};
	const goInline = (why: string): void => {
		if (inline) return;
		inline = true;
		console.info(`[tileLoader] workers unavailable in this context (${why}) -> decoding in-thread`);
		for (const s of pool) { try { s.w?.terminate(); } catch { /* 立っていない */ } s.w = null; }
		for (const s of pool) s.abort?.();   // 止めた worker に預けていた要求＝その場実行でやり直す（terminate は error を出さない）
	};
	const mkWorker = (): Worker | null => {
		if (inline) return null;
		let w: Worker | null;
		try { w = spawnWorker("ortho:height", () => builtinWorker("ortho:height")); if (!w) throw new Error("no worker"); }
		catch (e) { goInline(String((e as Error)?.message || e)); return null; }
		// 起動の失敗は要求より先に起きる（要求ごとの error 受け口が間に合わない＝45 秒のタイムアウト待ちになる）＝ここで即座に退避へ
		w.onerror = e => {
			if (!everOk) return goInline("nested worker failed to start");
			console.error("[tileLoader] worker error:", e.message || "(opaque)", "@", e.filename || "?", "L" + (e.lineno ?? "?"), e.error || "");
		};
		return w;
	};
	const pool: Lane[] = Array.from({ length: NW }, () => ({ w: null, queue: [], busy: false }));
	for (const s of pool) s.w = mkWorker();
	const inflight = new Map<string, Promise<ElevTile | null>>();
	// 応答の看視：worker.ts は失敗でも必ず null を返す作りだが、worker「自体」が死ぬと（devサーバ断・
	// モジュール取得404・GPU/メモリ起因のkill等）message も error も返らず、レーンが busy のまま永久に詰まる
	// ＝呼び出し側の pending カウンタが固着（実測:「地形読込中×1」が消えない）。要求ごとにタイムアウトを張り、
	// 発火時は worker を作り直して null で返す＝詰まりを残さない（R01初回=JAXAで数秒かかるため余裕を持つ）。
	const REQ_TIMEOUT = 45000;
	function pump(s: Lane): void {
		if (s.busy || !s.queue.length) return;
		s.busy = true;
		const { name, res, bakedOnly } = s.queue.shift()!;
		const settle = (obj: ElevTile | null): void => { if (obj && cache) cache(name, obj).catch(() => {}); s.busy = false; res(obj); pump(s); };   // 書き込みの失敗（容量超過等）は握る＝描画は続ける
		if (inline || !s.w) { inlineLoad(name, bakedOnly).then(settle); return; }
		const w = s.w;
		let done = false, tm: ReturnType<typeof setTimeout> | 0 = 0;
		const detach = (): void => { clearTimeout(tm); w.removeEventListener("message", onmsg); w.removeEventListener("error", onerr); if (s.abort === onerr) s.abort = null; };
		const onmsg = (e: MessageEvent<HeightResponse>): void => { if (done) return; done = true; everOk = true; detach(); settle(e.data); };
		const onerr = (): void => {
			if (done) return; done = true; detach();
			if (!everOk) { goInline("nested worker failed to start"); inlineLoad(name, bakedOnly).then(settle); return; }   // 環境として立たない＝この要求からその場実行
			// worker死＝作り直し（次の要求は新workerで正常化）。この要求は null＝欠けは次の窓替えで再挑戦
			console.warn("[tileLoader] worker unresponsive -> recreating:", name);
			try { w.terminate(); } catch { /* 既に死んでいる */ }
			s.w = mkWorker();
			s.busy = false; res(null); pump(s);
		};
		tm = setTimeout(onerr, REQ_TIMEOUT);
		s.abort = onerr;   // goInline がこのレーンの預け物を回収する口
		w.addEventListener("message", onmsg);
		w.addEventListener("error", onerr);
		w.postMessage({ name, apiUrl: opts.apiUrl, ...(bakedOnly ? { bakedOnly } : {}) } satisfies HeightRequest);
	}
	let rr = 0;
	const loadName = (name: string, bakedOnly = false): Promise<ElevTile | null> => {   // 同名の並行要求は 1 本に併合（loadTile / byName 共通）
		const key = bakedOnly ? name + "|b" : name;   // bucket だけの要求は JAXA まで行く要求と別の札（答えが違い得る）
		if (inflight.has(key)) return inflight.get(key)!;
		const p = new Promise<ElevTile | null>(res => { const s = pool[rr++ % NW]; s.queue.push({ name, res, bakedOnly }); pump(s); }).then(t => { inflight.delete(key); return t; });
		inflight.set(key, p); return p;
	};
	// (lng0, lat0, range) 原点は range 刻み。tile obj | null（R01 は ALOS 無い海等で null）。
	const loadTile = async (lng0: number, lat0: number, range: number, noRemote = false): Promise<ElevTile | null> => {
		// R01 は ALOS 未整備（海等）＝一覧の到着を待って判定（R10/R90 は待たない）。ただし申告域（dtm＝日本の DEM10B を bucket に焼いた R01）は
		// 一覧に依らず bucket を引く＝JAXA の一覧が落ちている間（2026-11-25 実測：一覧 404＝日本の山まで z13 から細かい標高が無く、gint の点・線が
		// 海面に描かれて当たり（地形の高さ）と数百 px ずれた＝川場・草津で傾けると施設の点を押せない）も裸地の R01 が届く。一覧に無いセルは bucket だけ（JAXA へ行かない）
		const baked = range === 1 && dtmBaked(dtm, lng0, lat0, range);
		// noRemote（外来の標高タイルが覆うセル）＝JAXA の 5° zip へ行かない：申告域の外は端末の控えだけ・中は bucket だけ。
		// 旧＝外来の DEM に無効な画素が 1 つでもあるセルは JAXA へ取りに行き、Range が通らず zip を丸ごとメモリに読んでから失敗した（本人 2026-11-30・ヨーロッパの unmap-equaltiles「ZIP Error: EOCD Signature missing」）
		if (range === 1 && noRemote && !baked) { const c = cache ? await Promise.resolve(cache(encodeName(lng0, lat0, range))).catch(() => null) as ElevTile | null : null; return c && c.data && c.width ? c : null; }
		if (range === 1 && !baked && !(await existAlos(lng0, lat0))) return null;
		const bakedOnly = baked && (noRemote || !index?.[encodeName(lng0, lat0)]);   // 一覧が載せるセル（＝従来の経路）は bucket に無ければ JAXA まで
		const name = encodeName(lng0, lat0, range);
		// 形の検札（2026-08-04夜）：同じIDBキーに worker側=圧縮Blob（load_gepco）と外側=デコード済みobj（下のonmsg）の
		// 二者が非awaitで書く＝別コネクションでコミット順不定＝Blobが最後に勝ったセルが生まれ得る。それを素通しすると
		// downsampleFlipped が blob.data=undefined を踏み描画ループごと毎フレーム例外（Mac実機実測・マシン/セル依存の地雷）。
		// data/width を持つ「デコード済みタイル」だけ信用＝Blob なら worker 経路へ（worker はキャッシュBlobをデコードして返す＝自己修復）。
		const cached = cache ? await cache(name) as ElevTile | null : null; if (cached && cached.data && cached.width && !staleDSM(name, cached, dtm)) return cached;
		return loadName(name, bakedOnly);
	};
	// 名前直指定（WORLD_ATLAS 等＝段の規約外のオブジェクト）：同じ worker プール・IDB・inflight 併合。失効判定（staleDSM）は掛けない。
	loadTile.byName = async (name: string): Promise<ElevTile | null> => {
		const cached = cache ? await cache(name) as ElevTile | null : null; if (cached && cached.data && cached.width) return cached;
		return loadName(name);
	};
	return loadTile;
}

export async function createGetHeight(opts: GetHeightOptions = {}): Promise<GetHeight> {
	const dire = `GIS/alt`;
	const dtm = opts.dtm || null;   // 地域の申告（createTileLoader と同じ物を渡すこと）
	// createTileLoader と同じ縮退（IDB無し環境で標高取得ごと死なない）
	const cache = await Cache(dire).catch(() => null);
	// 一覧で起動を待たせない（createTileLoader と同じ・2026-11-05）：成立は即・R01 の有無の判定だけ一覧の到着を待つ（答えは従来どおり）
	let index: Record<string, string> | null = null;
	const indexReady = loadAlosIndex(cache, i => { index = i; }).then(i => { index = i; });
	const exist = async (lng: number, lat: number): Promise<boolean> => { if (dtmBaked(dtm, lng, lat, 1)) return true; if (!index) await indexReady; return !!index![encodeName(lng, lat)]; };   // 申告域は一覧に依らず bucket（createTileLoader と同じ）
	let isLoading: number | null = null;
	let inflight: Promise<ElevTile | null> | null = null;   // 進行中の読込（wait 呼びが順番待ちに使う）＝return より前に宣言（load は hoist されるが let は TDZ）
	const level1 = opts.level1||7, level2 = opts.level2||12;
	const {max, min, floor} = Math;
	let cname: string | null = null, current: ElevTile | null = null;
	// 読んだタイルの手元の控え（直近 MEMO_N 枚）＋IDB 読みの併合。旧＝IDB に在るタイルは cname/current に載せず
	// 毎回 IDB から読み直していた（R01 は 1 枚数十 MB の構造化複製）＝カメラ直下の標高を引くたびに main が
	// 数百 ms 止まる（Android タブレット実測 ~800ms・LoAF の犯人＝IDBRequest.onsuccess・2026-11-03）
	const MEMO_N = 3;
	const memo = new Map<string, ElevTile>();
	const remember = (name: string, t: ElevTile): void => { memo.delete(name); memo.set(name, t); while (memo.size > MEMO_N) memo.delete(memo.keys().next().value!); };
	const idbReads = new Map<string, Promise<ElevTile | null>>();
	const worker = spawnWorker("ortho:height", () => builtinWorker("ortho:height"))!;
	worker.onerror = e => console.error("Worker Exception:", e);
////---------------------------------------------------------------------------------------
	// o.wait=true＝他のタイル読込中でも（描画側の「到着まで 0」縮退でなく）順番を待って値を返す＝公開 API map.getHeight 用（2026-09-10）
	const getHeight = (lng: number, lat: number, zoom = Infinity, o: { wait?: boolean } = {}): Promise<number> => {
		const n = (zoom < level1)? 0: (zoom < level2)? 1: 2;
		lng += lng < -180? 360: lng > 180? -360: 0;
		lat = max(min(lat, 89.999),-89.999);
		return [hgt90, hgt10, hgt01][n](lng,lat, !!o.wait);
	};
	// map.destroy の後片付け（2026-09-25・従来は終わらせる口が無く worker がページに残った）
	getHeight.terminate = (): void => { try { worker?.terminate(); } catch { /* 止まっている */ } };
	return getHeight;
////---------------------------------------------------------------------------------------
	async function load(lng: number, lat: number, range: number, wait = false): Promise<ElevTile | null> {
		const name = encodeName(lng, lat, range), bakedOnly = range === 1 && dtmBaked(dtm, lng, lat, range) && !index?.[encodeName(lng, lat)];
		if (cname == name) return current;
		const hit = memo.get(name);
		if (hit) { remember(name, hit); return hit; }
		// IDB が開けない環境は cache=null（上の縮退）・読み書きの失敗も握る＝標高取得ごと死なない（2026-09-25）
		let rd = idbReads.get(name);
		if (!rd && cache) { rd = Promise.resolve(cache(name)).catch(() => null).then(o => (o as ElevTile | null) ?? null).finally(() => idbReads.delete(name)); idbReads.set(name, rd); }
		const obj = rd ? await rd : null; if (obj && obj.data && obj.width && !staleDSM(name, obj, dtm)) { remember(name, obj); return obj; }   // 形の検札＝Blob混入（loadTile側と同じ地雷）は worker 経路へ
		if (isLoading) return wait && inflight ? inflight.then(() => load(lng, lat, range, wait)) : null;   // 描画側＝落とす（到着まで0）／wait＝待って再試行
		return inflight = new Promise<ElevTile | null>(res=>{
			isLoading = performance.now();
			opts.onstart && opts.onstart(name);
			worker.postMessage({ name, apiUrl: opts.apiUrl, ...(bakedOnly ? { bakedOnly } : {}) } satisfies HeightRequest);
			worker.onmessage = async (e: MessageEvent<HeightResponse>) => { const obj = e.data;
				if (obj) {
					// 書き込みの失敗（容量超過等）で onmessage を抜けると isLoading が立ったまま＝以後の描画側は永久に null・
					// wait 呼び（map.getHeight）は永久に待つ（2026-09-25）＝失敗は握って先へ進む
					if (cache) await cache(name, obj).catch(err => console.warn(`[altpbf] cache write failed: ${name}`, err));
					console.log(`[altpbf]  📥 ${name} (${obj.width} x ${obj.height}) ${(performance.now() - isLoading!).toFixed(2) } msec`);
					cname = name; current = obj; remember(name, obj);
				}
				opts.onend && opts.onend(name);
				isLoading = null;
				res(obj);
			};
			worker.onerror = () => {
				opts.onend && opts.onend(name);
				isLoading = null;
				res(null);
			}
		});
	}
	function calcHeight(x: number, y: number, v: ElevTile | null): number { return sampleCell(v, x, y); }   // 宣言（巻き上げ）＝return より後ろに置いても hgt01 などから呼べる（const だと TDZ で getHeight が全部 0 になった）
	async function hgt90(lng: number,lat: number,wait: boolean): Promise<number>  { const range = 90;
		const lng0 = floor(lng/range)*range, lat0 = floor(lat/range)*range;
		const v = await load(lng0, lat0, range, wait);
		return calcHeight((lng-lng0)/range, (lat-lat0)/range, v);
	}
	async function hgt10(lng: number,lat: number,wait: boolean): Promise<number>  { const range = 10;
		const lng0 = floor(lng/range)*range, lat0 = floor(lat/range)*range;
		const v = await load(lng0, lat0, range, wait);
		return calcHeight((lng-lng0)/range, (lat-lat0)/range, v)||hgt90(lng,lat,wait);
	}
	async function hgt01(lng: number,lat: number,wait: boolean): Promise<number>  { const range = 1;
		const lng0 = floor(lng), lat0 = floor(lat); if (opts.noRemote?.(lng0, lat0) && !dtmBaked(dtm, lng0, lat0, 1)) return hgt10(lng,lat,wait);   // JAXA へ行かない（外来の DEM が覆う）
		if (!(await exist(lng0,lat0))) return hgt10(lng,lat,wait);   // 索引の名は整数の南西隅（N035E139）＝小数で引くと常に外れて R10 に落ちていた（2026-09-25）
		const v = await load(lng0, lat0, range, wait);
		return calcHeight((lng-lng0), (lat-lat0), v)||hgt10(lng,lat,wait);
	}
};
