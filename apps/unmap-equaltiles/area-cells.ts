// 範囲の保存（unmap の M3 の EqualTiles 版・2026-12-04）の決まり：セルの集め方・仕事の組み方・端末の置き場・保存の目録。DOM 不使用（node で検定＝tests/t-areas.mjs）。
// 範囲＝Norder 6（AREA_ORDER）の HEALPix セルの集まり（Kenji 2026-12-04 カード「セルを 1 つずつ選ぶ」）。等面積＝1 つ約 100 km 角（10,400 km²）。
// 切り出し＝束（OSM・緑と地名・標高）の面ごとの PMTiles から、選んだセルの祖先と子孫だけ（core hpxCellRanges＝ヒルベルトの連続区間）。
// 端末の置き場：OPFS の unmap-eqt/<束>/ に face{f}-<範囲の id>.pmtiles（範囲の切り出し）・face{f}-world.pmtiles（世界の土台）・index.json（目録の写し）。
//   保存の目録＝unmap-eqt/areas.json（範囲ごとのセル・細かさ・日付・ファイル）。読む側（main.ts）はファイルの一覧から面ごとの道を組む（hpx-local.ts の印）。
import { cellOf, nestOf, hpxNeighbors, lonLatToNest, nestToLonLat } from "@ortho-earth/core/healpix";

/** 選ぶセルの段（約 100 km 角） */
export const AREA_ORDER = 6;
/** 1 回に選べるセルの数の上限（約 100 万 km²） */
export const MAX_CELLS = 100;
/** 1 回の保存の上限（バイト）。越える時は地図の細かさを下げる */
export const AREA_CAP = 1.5e9;
/** 端末の置き場の根 */
export const ROOT_DIR = "unmap-eqt";
/** 束：地図（OSM の基図）・緑と地名・標高・建物（2026-12-05 に基図から分けた束） */
export const BUNDLES = ["osm", "plus", "dem", "bld"] as const;
export type Bundle = typeof BUNDLES[number];
export const bundleDir = (b: Bundle): string => `${ROOT_DIR}/${b}`;
export const CATALOG = `${ROOT_DIR}/areas.json`;
/** 地名の索引（範囲ごとの JSON・places.ts）＝回線なしの検索 */
export const PLACES_DIR = `${ROOT_DIR}/places`;
/** 書きかけの保存（仕事の列と範囲）＝閉じても次に開いた時に続きから */
export const PENDING = `${ROOT_DIR}/pending.json`;
/** 世界の土台（回線が無くても地球が白くならない）＝面を丸ごと、この段まで。OSM は Norder 4〜5・標高は束の最初の段〜3（段彩の絵の Norder 0 を含む） */
export const WORLD_MAX: Record<Bundle, number | null> = { osm: 5, plus: null, dem: 3, bld: null };

/** 面のファイル名 */
export const faceFile = (face: number, id: string): string => `face${face}-${id}.pmtiles`;
/** ファイル名 → [面, 範囲の id（"world"＝世界の土台）]。違えば null */
export function parseFaceFile(name: string): [number, string] | null {
	const m = /^face(\d+)-([0-9a-z]+)\.pmtiles$/.exec(name);
	return m && +m[1] < 12 ? [+m[1], m[2]] : null;
}
/** 範囲の id（保存した時刻・36 進） */
export const areaId = (t = Date.now()): string => t.toString(36);

/** 点の周り n×n（n は奇数）。面を跨ぐ所は隣のセルを辿って集める（中心から近い順に 8 近傍を広げる） */
export function cellsAround(lon: number, lat: number, n = 3): number[] {
	const c = lonLatToNest(lon, lat, AREA_ORDER), out = new Set([c]);
	let ring = [c];
	for (let r = 0; r < Math.floor(n / 2); r++) {
		const next: number[] = [];
		for (const p of ring) for (const q of hpxNeighbors(AREA_ORDER, p)) if (q >= 0 && !out.has(q)) { out.add(q); next.push(q); }
		ring = next;
	}
	return [...out].sort((a, b) => a - b);
}
/** セル（npix）を面ごとの [ix, iy] に分ける */
export function cellsByFace(cells: number[]): Map<number, [number, number][]> {
	const m = new Map<number, [number, number][]>();
	for (const n of cells) { const c = cellOf(AREA_ORDER, n); (m.get(c.face) ?? m.set(c.face, []).get(c.face)!).push([c.ix, c.iy]); }
	return m;
}
/** セルの集まりの中心（経緯度の平均・日付変更線は最初のセルの経度から続ける） */
export function cellsCenter(cells: number[]): [number, number] {
	if (!cells.length) return [0, 0];
	let lon0 = 0, sx = 0, sy = 0;
	cells.forEach((n, i) => { const ll = nestToLonLat(AREA_ORDER, n); let x = ll[0]; if (i === 0) lon0 = x; else x = lon0 + ((x - lon0 + 540) % 360 - 180); sx += x; sy += ll[1]; });
	const lon = sx / cells.length;
	return [((lon + 540) % 360) - 180, sy / cells.length];
}
/** 面積（km²）＝セルの数 × 地球の表面積 / 12·4^6 */
export const cellsKm2 = (n: number): number => n * 510.07e6 / (12 * 4 ** AREA_ORDER);

/** 1 本の仕事（worker へ渡す・覚えの JSON にもそのまま入る） */
export interface SaveJob {
	/** 書く先（OPFS のフォルダ）・名前（拡張子込み） */
	dir: string; name: string;
	/** 元：face の PMTiles（https）か、目録（kind "index"） */
	url: string; kind: "face" | "index";
	/** 面の中のセル（AREA_ORDER の [ix, iy]）。null＝面を丸ごと（世界の土台） */
	cells: [number, number][] | null;
	minZoom: number; maxZoom: number;
	/** metadata に足す印 */
	tag: Record<string, unknown>;
}
/** 束の目録のうち要る分 */
export interface BundleIndex { minOrder: number; maxOrder: number; made?: string; faces: { face: number; file: string; bytes: number }[] }
/** 束の面の URL（読み口と同じ版の印 ?v=＝エッジの控えに載る） */
export const faceUrl = (base: string, idx: BundleIndex, face: number): string | null => {
	const f = idx.faces.find(x => x.face === face);
	return f ? `${base}${f.file}?v=${encodeURIComponent(`${idx.made ?? ""}-${f.bytes ?? 0}`)}` : null;
};

export interface AreaChoice { cells: number[]; maxOrder: Partial<Record<Bundle, number | null>>; world: boolean }
/** 仕事の列：目録の写し → 世界の土台（端末に無い時だけ）→ 範囲（束ごと・面ごと） */
export function jobsFor(c: AreaChoice, src: Partial<Record<Bundle, { base: string; index: BundleIndex }>>, id: string, savedAt = new Date().toISOString()): SaveJob[] {
	const jobs: SaveJob[] = [], byFace = cellsByFace(c.cells), tag = { area: id, order: AREA_ORDER, savedAt };
	for (const b of BUNDLES) {
		const s = src[b], max = c.maxOrder[b];
		if (!s || max == null) continue;
		jobs.push({ dir: bundleDir(b), name: "index.json", url: `${s.base}index.json`, kind: "index", cells: null, minZoom: 0, maxZoom: 0, tag: {} });
		const wmax = WORLD_MAX[b];
		if (c.world && wmax != null) for (const f of s.index.faces) {
			const u = faceUrl(s.base, s.index, f.face)!;
			jobs.push({ dir: bundleDir(b), name: faceFile(f.face, "world"), url: u, kind: "face", cells: null, minZoom: s.index.minOrder, maxZoom: Math.min(wmax, s.index.maxOrder), tag: { world: true, savedAt } });
		}
		for (const [face, cells] of [...byFace].sort((a, b) => a[0] - b[0])) {
			const u = faceUrl(s.base, s.index, face); if (!u) continue;
			jobs.push({ dir: bundleDir(b), name: faceFile(face, id), url: u, kind: "face", cells, minZoom: s.index.minOrder, maxZoom: Math.max(s.index.minOrder, Math.min(max, s.index.maxOrder)), tag });
		}
	}
	return jobs;
}

/** 保存の目録の 1 行（範囲） */
export interface SavedArea { id: string; order: number; cells: number[]; savedAt: string; maxOrder: Partial<Record<Bundle, number | null>>; bytes: number; /** 元の版（目録の made）＝版の確かめ（M5）に */ made?: Partial<Record<Bundle, string | null>> }
/** 目録の形を確かめる（壊れた行は捨てる） */
export function checkCatalog(j: unknown): SavedArea[] {
	if (!Array.isArray(j)) return [];
	return j.filter((a): a is SavedArea => !!a && typeof a.id === "string" && /^[0-9a-z]+$/.test(a.id) && Array.isArray(a.cells) && a.cells.every((n: unknown) => Number.isInteger(n)));
}
/** 端末に既にあるセル（全部の範囲の和） */
export const savedCells = (areas: SavedArea[]): Set<number> => new Set(areas.flatMap(a => a.order === AREA_ORDER ? a.cells : []));

/** 端末のファイルの一覧（束ごとの名前）→ 面ごとの読む道（範囲の切り出しを新しい順に先・世界の土台は最後） */
export function localFaces(names: string[], dir: string): Record<number, string[]> {
	const out: Record<number, string[]> = {}, rows = names.map(n => ({ n, p: parseFaceFile(n) })).filter(r => r.p) as { n: string; p: [number, string] }[];
	const rank = (id: string) => id === "world" ? -1 : parseInt(id, 36);
	rows.sort((a, b) => a.p[0] - b.p[0] || rank(b.p[1]) - rank(a.p[1]));
	for (const r of rows) (out[r.p[0]] ??= []).push(`${dir}/${r.n}`);
	return out;
}

/** 計画（束ごとの和）を上限 cap に収める OSM の細かさ（Norder）。bytesAt(order)＝その細かさの時のバイト */
export function fitOrder(bytesAt: (order: number) => number, want: number, cap: number, min: number): [number, number] {
	for (let o = want; o >= min; o--) { const b = bytesAt(o); if (b <= cap || o === min) return [o, b]; }
	return [min, bytesAt(min)];
}
const MB = 1e6;
/** バイトを人の読む形に */
export const human = (n: number | null | undefined): string => n == null ? "?" : n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 10 * MB ? Math.round(n / MB) + " MB" : (n / MB).toFixed(1) + " MB";
/** セルの番地（面 f・ix・iy）→ npix */
export const npixOf = (face: number, ix: number, iy: number): number => nestOf(AREA_ORDER, face, ix, iy);
