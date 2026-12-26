// HEALPix のベクタタイル（bucket の GIS/hpx/osm・面ごとの PMTiles・docs/design/healpix.md §5）の読み口（2026-11-27）。
// 置き方：<dir>/index.json { minOrder, maxOrder, extent, layers, faces: [{ face, file, tiles, bytes }] } ＋ <dir>/face{f}.pmtiles。
// PMTiles の (z, x, y) ＝ (Norder, 面の中の ix, iy)＝メルカトルではない＝範囲の門（ヘッダの bbox）を通さない fetchPMTilesAt で引く。
// ここは「番地 → タイルの中身」まで。どのタイルを描くか・頂点を地球のどこへ置くか（hpxTilePointLonLat）は使う側。
import { cellOf, hpxParent, hpxLatMismatch } from "./healpix.ts";
import { fetchPMTilesAt, pmtilesParallelRanges } from "./pmtiles-src.ts";
import { checkHpxParts, hpxFileFor, type HpxParts } from "./hpx-parts.ts";
import { hpxFaceUrl, readHpxIndex, splitHpxLocal } from "./hpx-local.ts";
import { decodeTile, loadTileFormat } from "./decode.ts";
import type { TileData, DecodedLayer } from "./tileformat.ts";
import { meshFootprint, dropCoveredFeatures } from "./hpx-cover-mask.ts";
import { needsSpanEnds, resolveSpanEnds } from "./power-span.ts";
import { cutCoveredRoads, parseRoadCover, ROAD_COVERED_LAYER, ROAD_MESH_LAYER, type HpxRoadCover } from "./hpx-road-cover.ts";

/** 計器（?stoplog・2026-12-09）：解いたタイル → 取るのにかかった通信（ms）・解読（ms）・大きさ（kB・展開後）。束を重ねた時は通信＝長い方・解読＝和 */
export const hpxTileTime = new WeakMap<object, { net: number; dec: number; kb: number; wire?: number; loop?: number }>();
// 計器（2026-12-15）：「通信」（net）のうち、本当に回線にいた時間（wire＝その間に始まった .pmtiles の要求の、要求→最後のバイトの最長・Resource Timing）と、
//   この realm の手が塞がっていた時間（loop＝20 ms ごとの見張りの遅れの最大）を分ける。M1 で net 330 ms・M5 で 50 ms の差が、回線か手の塞がりかを見るため
const wireLog: { s: number; e: number }[] = [];
const loopLog: { t: number; lag: number }[] = [];
try {
	if (typeof PerformanceObserver !== "undefined") new PerformanceObserver(l => { for (const e of l.getEntries() as PerformanceResourceTiming[]) if (/\.pmtiles/.test(e.name)) { wireLog.push({ s: e.startTime, e: e.responseEnd }); if (wireLog.length > 512) wireLog.splice(0, 256); } }).observe({ type: "resource", buffered: false });
	let last = performance.now();
	const iv = setInterval(() => { const now = performance.now(), lag = now - last - 20; last = now; if (lag > 2) { loopLog.push({ t: now, lag }); if (loopLog.length > 512) loopLog.splice(0, 256); } }, 20);
	(iv as { unref?: () => void }).unref?.();   // Node（検定・焼きの台本）でこの見張りだけが残ってプロセスが終わらなかった（2026-12-16・CI の test が 20 分で打ち切り）
} catch { /* 計器が無い環境 */ }
const wireOf = (t0: number, t1: number): number => { let m = 0; for (const w of wireLog) if (w.s >= t0 - 1 && w.s <= t1) m = Math.max(m, w.e - w.s); return Math.round(m); };
const loopOf = (t0: number, t1: number): number => { let m = 0; for (const x of loopLog) if (x.t >= t0 && x.t <= t1 + 20) m = Math.max(m, x.lag); return Math.round(m); };
export const HPX_OSM_DIR = "GIS/hpx/osm";
/** 目録（index.json）のうち読む分 */
export interface HpxVtIndex {
	minOrder: number; maxOrder: number; extent: number; layers: string[]; faces: { face: number; file: string; tiles: number; bytes: number }[]; made?: string; source?: string;
	/** 面を Norder P の升ごとのファイルに分けた束（R2 だけ・2026-12-26・hpx-parts.ts） */
	parts?: HpxParts;
	/** 緯度の版（"authalic"／無し＝geodetic）。worker へ配った目録でも確かめ直せるように残す */
	lat?: string;
	/** 足しの束がタイルを持つ所では、本体のこの名前の層を捨てて足しの層を使う（2026-12-05・地理院の束＝日本の中だけ roads・water・places・boundaries を置き換える） */
	replaces?: string[];
	/** 束が中身を持つ範囲＝その段（order）のセルの番号（cells）。replaces の束はこの中では、タイルが無くても本体の層を捨てる（建物の束＝最も細かい段だけでも、日本の中は OSM の建物を出さない） */
	cover?: { order: number; cells: number[] };
	/** 足しの束（3 次元のメッシュの建物・国ごとの全国 LoD2＝オランダ 3D BAG など・2026-12-09）：タイルごとに、先に重なった束のこの名前の層から、
	 *  自分のメッシュの足元に代表点が入る地物だけを外す（棟単位の置き換え＝国境のタイルで隣の国の建物が消えない・hpx-cover-mask.ts） */
	covers?: string[];
	/** 足しの束の立体の道（橋のメッシュ）が描く道の中心線：先に重なった束の道路の線を、その下だけ切り取る（2026-12-23・hpx-road-cover.ts）。束の最も細かい段でだけ効く */
	roadCover?: HpxRoadCover;
	/** タイルの書式（省けば "mvt"）。"mlt"＝MapLibre Tile（3 次元のメッシュの建物＝PLATEAU LOD2 の束・2026-12-06）。読むには "#tile-formats" を MLT 入りへ差し替えておく */
	format?: "mvt" | "mlt";
	/** combineHpxVtSources の目録だけに付く：本体より細かい段（maxOrder）まで持つ足しの束が覆う所＝その中では maxOrder まで割ってよい（2026-12-05・日本だけ Norder 13） */
	deep?: HpxDeep;
	/** 段飛ばしの束（2026-12-10・Kenji「OSM は偶数段 N4〜N12・z の切替えは整数のみ」）：束に在るのは minOrder から step おきの段だけ。
	 *  読む側は段を z だけで決める＝floor(z) − zoomOffset 以下で最も細かい束の段（OSM は段 N を z N+1〜N+3）。遠景（画面で farPx より小さい所）は step 段粗く */
	levels?: HpxLevels;
}
export interface HpxLevels { step: number; zoomOffset: number; farPx?: number }
/** 段飛ばしの束で、z に対して選ぶ最も細かい段（束の minOrder より粗い＝-1＝出さない） */
export function hpxLevelOrder(lv: HpxLevels, minOrder: number, maxOrder: number, zoom: number): number {
	const k = Math.floor(zoom + 1e-9) - lv.zoomOffset;
	if (k < minOrder) return -1;
	return Math.min(maxOrder, minOrder + Math.floor((k - minOrder) / lv.step) * lv.step);
}
/** 段飛ばしの束で、order 以下の最も細かい束の段 */
export const hpxLevelFloor = (lv: HpxLevels | undefined, minOrder: number, order: number): number => !lv || order <= minOrder ? order : minOrder + Math.floor((order - minOrder) / lv.step) * lv.step;
/** 本体より細かい段まで読む範囲（coverOrder の段のセルの集合） */
export interface HpxDeep { maxOrder: number; coverOrder: number; cells: Set<number> }
/** そのタイルが deep の範囲の中か（coverOrder より粗いタイル＝子孫が入りうる＝true） */
export function hpxInDeep(deep: HpxDeep | null | undefined, order: number, npix: number): boolean {
	if (!deep) return false;
	return order < deep.coverOrder || deep.cells.has(Math.floor(npix / 4 ** (order - deep.coverOrder)));
}
/** 引いた 1 枚。order/npix＝実際に中身を出したタイル（up > 0 なら頼んだタイルの up 段上の祖先） */
export interface HpxVtTile { order: number; npix: number; up: number; data: TileData }
export interface HpxVtSource {
	/** 目録（1 回だけ取る。失敗は覚えない＝次の呼び出しで取り直す） */
	index(): Promise<HpxVtIndex>;
	/** 生の MVT。面が無い・段が範囲の外・索引に無い＝null */
	raw(order: number, npix: number, signal?: AbortSignal | null): Promise<Uint8Array | null>;
	/** 解読したタイル。無ければ { __empty: true }（陸の物が何も無い所＝焼いていない） */
	tile(order: number, npix: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<TileData>;
	/** 頼んだ段が最大の段より細かい時は最大の段の祖先を返す（up 段上）。そこに何も無ければ null。切り出し・引き伸ばしは使う側 */
	nearest(order: number, npix: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<HpxVtTile | null>;
	/** よそで読んだ目録を渡す（まだ読み始めていない時だけ使う）＝tile worker が main と同じ index.json を 1 本ずつ取り直さない。
	 *  which＝重ねた読み口の足しの束（"extra"＝1 本目・数＝何本目か 0 から） */
	seed?(index: HpxVtIndex, which?: "extra" | number): void;
	/** 重ねた読み口の全ての層の名（本体＋足しの束）。どれかの目録に layers が無い・読めない＝null（層で絞れない） */
	layerNames?(): Promise<string[] | null>;
}

/** ベクタの束ではない（目録に kind がある＝標高 raster-dem・画像 raster・点群の円盤 surfels など）。SPEC 7 節＝知らない kind の束は読み飛ばす。待っても直らない＝取り直さない */
export class HpxKindError extends Error {
	readonly kind: unknown;
	constructor(kind: unknown) { super(`hpx-vt: index.json kind is ${JSON.stringify(kind)} (not a vector bundle)`); this.name = "HpxKindError"; this.kind = kind; }
}
/** 目録の形を確かめる（壊れた目録・ベクタでない束で黙って空の地図にしない） */
export function checkHpxVtIndex(j: unknown): HpxVtIndex {
	const i = j as Partial<HpxVtIndex> | null;
	if (!i || !Number.isInteger(i.minOrder) || !Number.isInteger(i.maxOrder) || i.minOrder! > i.maxOrder! || !Array.isArray(i.faces)) throw new Error("hpx-vt: bad index.json");
	const kind = (i as { kind?: unknown }).kind; if (kind != null) throw new HpxKindError(kind);   // 無い＝ベクタ。format だけでは分からない（surfels の束も format は "mlt"＝解読器は知らない中身を黙って飛ばす）
	for (const f of i.faces) if (!Number.isInteger(f?.face) || f.face < 0 || f.face > 11 || !/^[\w.-]+\.pmtiles$/.test(f.file ?? "")) throw new Error("hpx-vt: bad face entry in index.json");
	const lm = hpxLatMismatch((i as { lat?: unknown }).lat, (i as { ellipsoid?: unknown }).ellipsoid); if (lm) throw new Error("hpx-vt: " + lm);   // 緯度の版（geodetic／authalic）が違う束は読まない＝最大 14 km ずれた地図を黙って出さない
	const parts = checkHpxParts((i as { parts?: unknown }).parts, "hpx-vt");
	return { minOrder: i.minOrder!, maxOrder: i.maxOrder!, extent: i.extent ?? 4096, layers: Array.isArray(i.layers) ? i.layers : [], faces: i.faces, made: i.made, source: i.source, ...(parts ? { parts } : {}), ...(typeof i.lat === "string" ? { lat: i.lat } : {}), ...(i.format === "mlt" ? { format: "mlt" as const } : {}), ...(Array.isArray(i.replaces) && i.replaces.length ? { replaces: i.replaces.filter(l => typeof l === "string") } : {}),
		...(Array.isArray(i.covers) && i.covers.length ? { covers: i.covers.filter(l => typeof l === "string") } : {}),
		...(parseRoadCover(i.roadCover) ? { roadCover: parseRoadCover(i.roadCover) } : {}),
		...(i.levels && Number.isInteger(i.levels.step) && i.levels.step >= 1 && Number.isFinite(i.levels.zoomOffset) ? { levels: { step: i.levels.step, zoomOffset: i.levels.zoomOffset, ...(Number.isFinite(i.levels.farPx) ? { farPx: i.levels.farPx } : {}) } } : {}),
		...(i.cover && Number.isInteger(i.cover.order) && Array.isArray(i.cover.cells) ? { cover: { order: i.cover.order, cells: i.cover.cells.filter(Number.isInteger) } } : {}) };
}

/** baseUrl＝目録と束の置き場を直に指す（末尾の / は有っても無くてもよい。例：別のバケットの道・Hugging Face の resolve/main）。渡せば apiUrl・dir は見ない */
export function createHpxVtSource({ apiUrl, dir = HPX_OSM_DIR, baseUrl, fetchFn = (u: string, init?: RequestInit) => fetch(u, init) }: { apiUrl?: string; dir?: string; baseUrl?: string; fetchFn?: (url: string, init?: RequestInit) => Promise<Response> }): HpxVtSource {
	if (!baseUrl && !apiUrl) throw new Error("hpx-vt: apiUrl or baseUrl is required");
	// 置き場の # に端末の切り出しの印（hpx-local.ts）があれば、面ごとに端末の物を先に読む
	const { base, local } = splitHpxLocal(baseUrl ?? `${apiUrl!.replace(/\/$/, "")}/bucket/${dir}/`);
	let idx: Promise<{ index: HpxVtIndex; fileFor: (order: number, c: { face: number; ix: number; iy: number }) => string | undefined }> | null = null;
	const ready = (index: HpxVtIndex) => {
		// 版の印を URL に付ける（?v=）＝Worker が Range を区間ごとにエッジへ載せる条件（版なしは載せない＝書き換えの後に古い区間と混ざるため）。焼いた時刻＋束の大きさ
		const ver = (f: { bytes: number }) => encodeURIComponent(`${index.made ?? ""}-${f.bytes ?? 0}`);
		const files = new Map<number, string>();
		for (const f of index.faces) {
			const net = `pmtiles://${base}${f.file}?v=${ver(f)}`, u = hpxFaceUrl(net, f.face, local);
			pmtilesParallelRanges(net);
			if (u) files.set(f.face, u);
		}   // Range を同時に引く（Chrome が同じ URL の Range を 1 本ずつにする件・pmtiles-src.ts）
		// parts（面を升ごとに分けた束）：細かい段は升のファイルから。端末の切り出しがあれば、その面の物を先に読む（hpxFaceUrl の複合）
		const fileFor = hpxFileFor(index.parts ?? null, files, (face, file, bytes) => { const net = `pmtiles://${base}${file}?v=${ver({ bytes })}`; pmtilesParallelRanges(net); return hpxFaceUrl(net, face, local); });
		return { index, fileFor };
	};
	const load = () => idx ??= (async () => {
		// 目録は 5 分ごとに変わる印（?t=）を付けて取る（2026-12-02）：束を上げ直した後も、エッジ（約 1 時間）とブラウザー（max-age 4 時間）に古い目録が残った。
		//   古い目録の made／bytes で ?v= を組むと、エッジに残った古い区間と新しい束の区間が混ざり、ETag の不一致でタイルが落ちて菱形の穴になり、建物の高さも出なかった。
		//   no-cache はブラウザーの再検証だけでエッジの控えには効かない＝URL を変えるしかない。5 分の窓の中はエッジの控えが効く（要求は増えない）
		// 置き場の JSON は gzip で置かれる（Bucket.put）＝ブラウザーが Content-Encoding を解いた後も中身がまだ gzip（頭 1f 8b）で届く＝readHpxIndex が自分で解く。回線が無ければ端末の写し
		return ready(checkHpxVtIndex(await readHpxIndex(base, local, fetchFn, "hpx-vt")));
	})().catch(e => { idx = null; throw e; });
	const cell = { face: 0, ix: 0, iy: 0 };
	const raw = async (order: number, npix: number, signal?: AbortSignal | null): Promise<Uint8Array | null> => {
		const { index, fileFor } = await load();
		if (order < index.minOrder || order > index.maxOrder) return null;
		const c = cellOf(order, npix, cell), url = fileFor(order, c), ix = c.ix, iy = c.iy;   // await の前に読み切る（cell は使い回し）
		return url ? fetchPMTilesAt(url, order, ix, iy, signal) : null;
	};
	const tile = async (order: number, npix: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<TileData> => {
		// 頼まれた層がこの束に無い（建物を別の束へ分けた後の基図に、建物だけの取り足しを頼んだ時など）＝取りに行かず、取って解いた時と同じ「層なし」を返す
		const { index } = await load(), fmt = index.format ?? "mvt";
		if (need?.size) { if (index.layers.length && ![...need].some(l => index.layers.includes(l))) return {}; }
		const t0 = performance.now(), b = await raw(order, npix, signal), t1 = performance.now();
		if (!b) { const e = { __empty: true as const }; hpxTileTime.set(e, { net: t1 - t0, dec: 0, kb: 0, wire: wireOf(t0, t1), loop: loopOf(t0, t1) }); return e; }
		await loadTileFormat(fmt);
		const d = decodeTile(b, need, fmt);
		if (d && typeof d === "object") hpxTileTime.set(d, { net: t1 - t0, dec: performance.now() - t1, kb: b.byteLength / 1024, wire: wireOf(t0, t1), loop: loopOf(t0, t1) });
		return d;
	};
	return {
		index: async () => (await load()).index, raw, tile,
		seed(index) { if (!idx) { try { idx = Promise.resolve(ready(checkHpxVtIndex(index))); } catch { /* 形が違えば自分で取る */ } } },
		async nearest(order, npix, signal, need) {
			const { index } = await load();
			if (order < index.minOrder) return null;
			let up = 0; for (; order > index.maxOrder; order--, up++) npix = hpxParent(npix);
			const data = await tile(order, npix, signal, need);
			return (data as { __empty?: true }).__empty ? null : { order, npix, up, data };
		},
	};
}

/** combineHpxVtSources のタイルに付く印：足しの束が読めず、本体の層だけになっている */
export const HPX_PARTIAL = "__partial";
/** 束を 1 つの読み口に重ねる（2026-11-30・全球の EqualTiles＝本体 osm-world＋足し osm-world-plus（緑と点の名前）。2026-12-05 から足しはいくつでも＝建物の束 osm-world-buildings）。
 *  目録・面・段の範囲は本体のもの。タイルは全部を並べて取って層を並べる（同じ名前の層は本体・先の足しを残す）。足しの範囲の外の段・束の無い面・頼まれた層の無い束は取りに行かない。
 *  足しが読めない時は本体と読めた足しだけ（足しの失敗で地図を止めない・印 HPX_PARTIAL で流れが少し後に取り直す）
 *  足しがベクタの束でない時（目録の kind・HpxKindError）は、その束を無い物とする（1 度だけ知らせる・印は付けない＝取り直さない）
 *  足しの目録に replaces があれば（地理院の束・2026-12-05）、その束がタイルを持つ所では本体と先の足しのその名前の層を捨てて、足しの層を使う＝日本の中は地理院・外は OSM */
/** 祖先のタイル（eo, anc）の点を、子の枠（order, npix）のタイル座標へ写す（枠の外の点は捨てる）。点でない地物は捨てる（地名の束は点だけ） */
export function hpxPointsToChild(d: Record<string, DecodedLayer>, eo: number, anc: number, order: number, npix: number): TileData {
	const a = cellOf(eo, anc), c = cellOf(order, npix), k = 2 ** (order - eo), out: Record<string, DecodedLayer> = {};
	for (const [name, L] of Object.entries(d)) {
		if (!L?.features) continue;
		const E = L.extent, ox = (c.ix - a.ix * k) * E, oy = (c.iy - a.iy * k) * E, fs = [];
		for (const f of L.features) {
			if (f.type !== "Point" || !f.geom) continue;
			const g = f.geom.coords, keep: number[] = [];
			for (let i = 0; i < g.length; i += 2) { const x = g[i] * k - ox, y = g[i + 1] * k - oy; if (x >= 0 && x < E && y >= 0 && y < E) keep.push(x, y); }
			if (keep.length) fs.push({ ...f, geom: { coords: Int32Array.from(keep), ends: keep.map((_, i) => i + 1).filter(i => i % 2 === 0) } });
		}
		if (fs.length) out[name] = { extent: E, features: fs };
	}
	return (Object.keys(out).length ? out : { __empty: true }) as TileData;
}
export function combineHpxVtSources(main: HpxVtSource, extraIn: HpxVtSource | HpxVtSource[], onExtraError: (e: unknown) => void = () => {}): HpxVtSource {
	const extras = Array.isArray(extraIn) ? extraIn : [extraIn];
	const FAIL = Symbol("extra failed");
	const cell = { face: 0, ix: 0, iy: 0 };
	type XIndex = { minOrder: number; maxOrder: number; faces: Set<number>; layers: Set<string> | null; replaces: string[] | null; covers: string[] | null; cover: { order: number; cells: Set<number> } | null; levels: HpxLevels | null; roadCover: HpxRoadCover | null };
	const inCover = (x: XIndex, order: number, npix: number) => !!x.cover && order >= x.cover.order && x.cover.cells.has(Math.floor(npix / 4 ** (order - x.cover.order)));
	const one = (extra: HpxVtSource) => {
		// 足しの目録：読めなかった結果は持ち続けない（1.5 秒あけて読み直す＝流れの最初の取り直し（2 秒後）で戻る。2026-11-30：配信が止まった間に開いた頁で、読み直すまで緑と地名が全域で出なかった）
		let xi: Promise<XIndex | null> | null = null, xiFail = 0, skip = false;
		const xIndex = () => {
			if (xiFail && Date.now() - xiFail > 1500) { xi = null; xiFail = 0; }
			return xi ??= extra.index().then(i => ({ minOrder: i.minOrder, maxOrder: i.maxOrder, faces: new Set(i.faces.map(f => f.face)), layers: Array.isArray(i.layers) && i.layers.length ? new Set(i.layers) : null, replaces: i.replaces?.length ? i.replaces : null, covers: i.covers?.length ? i.covers : null, roadCover: i.roadCover ?? null, cover: i.cover ? { order: i.cover.order, cells: new Set(i.cover.cells) } : null, levels: i.levels ?? null }), e => { if (e instanceof HpxKindError) skip = true; else xiFail = Date.now(); onExtraError(e); return null; });
		};
		const get = async (order: number, npix: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<{ d: TileData | null; replaces: string[] | null; covers?: string[] | null } | null | typeof FAIL> => {
			const x = await xIndex();
			if (!x) return skip ? null : FAIL;
			// 自分の段の目盛り（levels）を持つ足しの束（地名の束＝OSM より粗い段・1 枚が 4 つ分の z・2026-12-10）：本体の段 order を地図の z（本体の zoomOffset）へ戻し、足しの束の段へ下ろして祖先のタイルを読み、点をこの枠へ写す
			if (x.levels) {
				const ml = (await mainIndex())?.levels;
				const eo = hpxLevelOrder(x.levels, x.minOrder, x.maxOrder, order + (ml?.zoomOffset ?? 3));
				if (eo < 0 || !x.faces.has(cellOf(order, npix, cell).face)) return null;
				if (need && x.layers && ![...need].some(l => x.layers!.has(l))) return null;
				if (eo < order) {
					const anc = Math.floor(npix / 4 ** (order - eo));
					let p = ancCache.get(extra)!.get(eo + "/" + anc);
					if (!p) { p = extra.tile(eo, anc, null, null); const m = ancCache.get(extra)!; m.set(eo + "/" + anc, p); if (m.size > 48) m.delete(m.keys().next().value!); p.catch(() => m.delete(eo + "/" + anc)); }
					try { const d = await p; const m = (d as { __empty?: true }).__empty ? null : hpxPointsToChild(d as Record<string, DecodedLayer>, eo, anc, order, npix); return m && !(m as { __empty?: true }).__empty ? { d: m, replaces: x.replaces, covers: null } : null; }   // 写して空＝足さない（空の印を本体へ混ぜると本体ごと空になる＝アルプスの森・道と東京湾の水が消えた・2026-12-10）
					catch (e) { if (signal?.aborted) throw e; onExtraError(e); return FAIL; }
				}
			}
			// 置き換える束の範囲の中で、この束にタイルが無い（段の外・海）＝本体の置き換える層は捨てる（中身は足さない）
			const none = x.replaces && inCover(x, order, npix) ? { d: null, replaces: x.replaces } : null;
			if (order < x.minOrder || order > x.maxOrder || !x.faces.has(cellOf(order, npix, cell).face)) return none;
			if (x.roadCover) {   // 立体の道の束＝線を切ったタイルと必ず一緒に渡す別の層（ROAD_MESH_LAYER）へ付け替える
				if (need && !need.has(ROAD_MESH_LAYER)) return none;
				try {
					const t = await extra.tile(order, npix, signal, x.layers);
					if ((t as { __empty?: true }).__empty) return none;
					const d = t as Record<string, DecodedLayer>;
					const ls = Object.entries(d).filter(([k, L]) => (!x.layers || x.layers.has(k)) && !!L?.features).map(([, L]) => L);
					return ls.length ? { d: { [ROAD_MESH_LAYER]: { ...ls[0], features: ls.filter(L => L.extent === ls[0].extent).flatMap(L => L.features) } } as TileData, replaces: x.replaces, covers: x.covers } : none;
				} catch (e) { if (signal?.aborted) throw e; onExtraError(e); return FAIL; }
			}
			if (need && x.layers && ![...need].some(l => x.layers!.has(l) || !!x.covers?.includes(l))) return none;   // 頼まれた層が足しの束に無い（建物だけの取り足し）＝取りに行かない。covers の束は外す相手の層（buildings）を頼まれた時も読む
			const xneed = need && x.covers && x.layers ? new Set([...need, ...x.layers]) : need;   // 足元を作るのに自分のメッシュの層が要る
			try {
				const d = await extra.tile(order, npix, signal, xneed);
				if ((d as { __empty?: true }).__empty) return none;
				// 目録の layers に無い層は足しから捨てる（2026-12-12 Kenji「日本の地名は OSM に統一」＝地理院の束の目録から places を外すだけで、焼き直さずに本体の OSM の地名が残る）
				if (x.layers) for (const l of Object.keys(d)) if (!x.layers.has(l)) delete (d as Record<string, unknown>)[l];
				// 鉄塔と電線の 3D（power-span.ts）：径間の両端の属性は端の鉄塔から引く＝隣のタイルも同じ束から読む（読んだ隣は近い物だけ持つ）
				if (needsSpanEnds(d)) {
					const nb = nbCache.get(extra)!;
					const r = await resolveSpanEnds(d, order, npix, (o, np) => {
						let p = nb.get(o + "/" + np);
						if (!p) { p = extra.tile(o, np, null, x.layers); nb.set(o + "/" + np, p); if (nb.size > 64) nb.delete(nb.keys().next().value!); p.catch(() => nb.delete(o + "/" + np)); }
						return p;
					});
					return { d: r, replaces: x.replaces, covers: x.covers };
				}
				return { d, replaces: x.replaces, covers: x.covers };
			}
			catch (e) { if (signal?.aborted) throw e; onExtraError(e); return FAIL; }
		};
		return Object.assign(get, { xIndex });
	};
	const BASE = "@base";
	const ancCache = new Map<HpxVtSource, Map<string, Promise<TileData>>>(extras.map(e => [e, new Map()]));
	const nbCache = new Map<HpxVtSource, Map<string, Promise<TileData>>>(extras.map(e => [e, new Map()]));   // 径間の端の鉄塔を引く隣のタイル（power-span.ts）   // 足しの束の祖先のタイル（子の枠ごとに読み直さない）
	let mi: Promise<HpxVtIndex | null> | null = null;
	const mainIndex = () => mi ??= main.index().catch(() => { mi = null; return null; });
	const extraTiles = extras.map(one);
	const tile = async (order: number, npix: number, signal?: AbortSignal | null, need0?: Set<string> | null): Promise<TileData> => {
		// 「<層>@base」＝本体の束のその層（足しの束が置き換えても残る写し・2026-12-12 Kenji「日本も OSM の地名・道路名・路線名に」＝道の形は地理院・名前は本体の OSM）。頼まれたら本体の層を読む
		const need = need0 && [...need0].some(l => l.endsWith(BASE)) ? new Set([...need0].map(l => l.endsWith(BASE) ? l.slice(0, -BASE.length) : l)) : need0;
		const [a0, ...bs] = await Promise.all([main.tile(order, npix, signal, need), ...extraTiles.map(f => f(order, npix, signal, need))]);
		const a = a0;
		// 計器：束ごとの通信は並行＝長い方、解読は同じ worker で順に＝足し算
		const tms = [a0, ...bs.map(b => b && b !== FAIL ? b.d : null)].map(d => d && typeof d === "object" ? hpxTileTime.get(d) : undefined).filter(x => !!x);
		const tm = tms.length ? { net: Math.max(...tms.map(x => x.net)), dec: tms.reduce((s, x) => s + x.dec, 0), kb: tms.reduce((s, x) => s + x.kb, 0), wire: Math.max(...tms.map(x => x.wire ?? 0)), loop: Math.max(...tms.map(x => x.loop ?? 0)) } : null;
		let out: TileData = a, partial = false;
		for (const b of bs) {
			// 足しが読めなかったタイルには印（数えない鍵＝層の並びには出ない）を付ける＝流れ（healpix-vt-flow）が少し後に取り直す
			if (b === FAIL) { partial = true; continue; }
			if (!b) continue;
			if (!b.d) {   // 置き換える束の範囲の中だがタイルが無い＝本体の置き換える層を捨てるだけ
				if ((out as { __empty?: true }).__empty) continue;
				const o = { ...out } as Record<string, unknown>; for (const l of b.replaces!) delete o[l];
				out = (Object.keys(o).length ? o : { __empty: true }) as TileData; continue;
			}
			if (b.covers && !(out as { __empty?: true }).__empty) {   // 棟単位の置き換え：足しのメッシュの足元に入る先の束の地物を外す
				const hit = meshFootprint(Object.values(b.d as Record<string, DecodedLayer>).filter(L => !!L?.features));
				if (hit) {
					const o = { ...out } as Record<string, DecodedLayer | null>;
					for (const l of b.covers) { const L = o[l]; if (!L?.features) continue; const r = dropCoveredFeatures(L, hit); if (r.layer) o[l] = r.layer; else delete o[l]; }
					out = (Object.keys(o).length ? o : { __empty: true }) as TileData;
				}
			}
			if ((out as { __empty?: true }).__empty) { out = b.d; continue; }
			if (b.replaces) { const o = { ...out } as Record<string, unknown>; for (const l of b.replaces) delete o[l]; out = { ...o, ...b.d } as TileData; }   // 置き換える束：その層は足しの物だけ
			else out = { ...b.d, ...out } as TileData;
		}
		// 「<層>@base」（上の need を見よ）：足しが置き換えた層は本体の物がもう out に無い＝そのまま渡す。置き換えていない所（日本の外）は同じ物を 2 つの鍵に置くと
		// 描き手が層ごとに座標を手直しして 2 度掛かる（パリの道が長い直線に崩れた・2026-12-12）＝写しを作る
		if (a0 && !(a0 as { __empty?: true }).__empty && !(out as { __empty?: true }).__empty) for (const l of need0 ?? ["roads" + BASE, "water" + BASE]) {
			if (!l.endsWith(BASE)) continue;
			const k = l.slice(0, -BASE.length), L = (a0 as Record<string, unknown>)[k];
			if (!L) continue;
			(out as Record<string, unknown>)[l] = (out as Record<string, unknown>)[k] === L ? structuredClone(L) : L;
		}
		// 立体の道の下の線（目録の roadCover）：メッシュのタイルを頼まない読み（道・水だけ）でも効くように、目録だけを見る
		if (!(out as { __empty?: true }).__empty) for (const f of extraTiles) {
			const x = await f.xIndex(), c = x?.roadCover, k = c?.layer ?? "roads", R = c && order >= x!.maxOrder ? (out as Record<string, DecodedLayer | undefined>)[k] : null;
			if (R?.features) {
				const cv: DecodedLayer["features"] = [], q = cutCoveredRoads(R, order, npix, c!, cv); if (q === R) continue;
				const p = (out as Record<string, DecodedLayer | undefined>)[ROAD_COVERED_LAYER];   // 切り取った線は別の層に残す＝引いた視点ではメッシュの代わりにこれを描く
				out = { ...out, [k]: q, ...(cv.length ? { [ROAD_COVERED_LAYER]: { ...R, features: p ? [...p.features, ...cv] : cv } } : {}) } as TileData;
			}
		}
		if (partial) {
			if ((out as { __empty?: true }).__empty) out = { ...out };   // 空の印は読み口の間で使い回さない
			Object.defineProperty(out, HPX_PARTIAL, { value: true, enumerable: false });
		}
		if (tm && out && typeof out === "object") hpxTileTime.set(out, tm);
		return out;
	};
	// 目録：本体の物に deep（本体より細かい段まで持つ足しの束が覆う範囲）を足す。足しの目録が読めなければ deep なし（本体の段まで）。
	//   建物の守り：本体か足しのどれかが建物を持つのに、細かい段の足しに建物が無い＝その範囲の最も細かい段で建物が消える＝deep にしない
	let cidx: Promise<HpxVtIndex> | null = null;
	const index = (): Promise<HpxVtIndex> => cidx ??= (async () => {
		const m = await main.index(), xs = await Promise.all(extras.map(x => x.index().catch(() => null)));
		const deepX = xs.filter((x): x is HpxVtIndex => !!x && x.maxOrder > m.maxOrder && !!x.cover);
		if (!deepX.length) return m;
		const hasB = (i: HpxVtIndex) => i.layers.includes("buildings");
		if ((hasB(m) || xs.some(x => x && !deepX.includes(x) && hasB(x))) && !deepX.some(hasB)) return m;
		const coverOrder = Math.max(...deepX.map(x => x.cover!.order)), maxOrder = Math.min(...deepX.map(x => x.maxOrder));
		const sets = deepX.map(x => { const k = coverOrder - x.cover!.order, s = new Set<number>(); for (const c of x.cover!.cells) for (let j = 0; j < 4 ** k; j++) s.add(c * 4 ** k + j); return s; });
		const cells = new Set([...sets[0]].filter(c => sets.every(s => s.has(c))));
		return cells.size ? { ...m, deep: { maxOrder, coverOrder, cells } } : m;
	})().catch(e => { cidx = null; throw e; });
	return {
		index, raw: (o, n, s) => main.raw(o, n, s), tile,
		async layerNames() {
			const xs = await Promise.all([main.index(), ...extras.map(x => x.index())].map((p, n) => p.then(i => Array.isArray(i.layers) && i.layers.length ? (n > 0 && i.roadCover ? [ROAD_MESH_LAYER] : i.layers) : null, e => n > 0 && e instanceof HpxKindError ? [] : null)));   // 読み飛ばす束は層を足さないだけ
			return xs.every(l => !!l) ? [...new Set(xs.flat() as string[])] : null;
		},
		seed(ix, which) { if (which == null) main.seed?.(ix); else extras[which === "extra" ? 0 : which]?.seed?.(ix); },
		async nearest(order, npix, signal, need) {
			const { minOrder, maxOrder } = await main.index();
			if (order < minOrder) return null;
			let up = 0; for (; order > maxOrder; order--, up++) npix = hpxParent(npix);
			const data = await tile(order, npix, signal, need);
			return (data as { __empty?: true }).__empty ? null : { order, npix, up, data };
		},
	};
}
