// convert/equalparquet.ts ── EqualParquet：EqualTiles の番号順に並んだ GeoParquet（仕様＝equaltiles の EQUALPARQUET.md）。
//
// GeoPBF との分担（Kenji 2026-12-29「V3 でも配信は GeoPBF」）：
//   EqualParquet＝原本。貯める・集計する（DuckDB / pyarrow がそのまま読む）・切り出す
//   GeoPBF      ＝配信。ブラウザと V3 が読む。1 本のまま（fromGeoParquet）か、タイルごと（split）に作る
// 行は「大きさの段 → 番号」の順＝1 枚のタイルは段ごとに連続した行。だから切り出しは、番号と段の列だけを先に読み、要る行のまとまりだけを読む。
import type { GeoPBFBase } from "../pbf-base.ts";
import { toGeoParquet, createRowEncoder } from "./geoparquet.ts";
import type { FromGeoParquetOptions, RowRun, ToGeoParquetOptions, ToGeoParquetResult } from "./geoparquet.ts";
import { openParquet } from "./parquet-read.ts";
import type { ParquetInput } from "./parquet-read.ts";
import { hpxKeyTile, hpxNest, hpxTileKeys, hpxToFace, HPX_KEY_ORDER, HPX_META_KEY } from "./hpx.ts";
import type { Geometry } from "./types.ts";
export { Overview } from "./overview.ts";
export type { OverviewResult } from "./overview.ts";
import type { HpxParquetMeta } from "./hpx.ts";

/** 大きさの段の上限（セルの幅 約 100 m）。これより小さい地物もこの段に入る */
export const EQUAL_MAX_LEVEL = 16;

export interface ToEqualParquetOptions extends Pick<ToGeoParquetOptions, "gpu" | "codec" | "level" | "pageSize" | "compress" | "include" | "exclude" | "excludeAll"> {
	/** 行のまとまりの目安の行数（既定 8192・セルの境でだけ切る） */
	rows?: number;
	/** bbox 覆域列も書く（既定 false＝番号の列で刈り込める。bbox で刈り込む読み手に渡す時だけ） */
	bboxColumn?: boolean;
}
/** GeoPBF → EqualParquet */
export function toEqualParquet(pbf: GeoPBFBase, opts: ToEqualParquetOptions = {}): Promise<ToGeoParquetResult> {
	const { rows, bboxColumn = false, ...rest } = opts;
	return toGeoParquet(pbf, { ...rest, bboxColumn, order: "healpix", healpix: { rows, maxLevel: EQUAL_MAX_LEVEL } });
}

export type EqualTileOptions = Pick<FromGeoParquetOptions, "precision" | "name" | "include" | "exclude" | "excludeAll">;
/** 切り出した 1 枚。どの地物も切らずに丸ごと持つ */
export interface EqualTile { order: number; npix: number; features: number; pbf: GeoPBFBase }
/** タイルの中の地物が、升の外へはみ出す長さ（升の 1 辺＝1・小数 3 桁へ切り上げ・中に収まれば 0）。別の基底の面へ出る物が在れば 1。
 *  読む側は、これを見て要る隣だけを読む（どの地物も升の幅に収まる＝1 を超えない） */
export function tileReach({ order, npix, pbf }: EqualTile): number {
	const n = 2 ** order, at = nestToXy(npix % 4 ** order), face = Math.floor(npix / 4 ** order), out = [0, 0], own = 4 ** HPX_KEY_ORDER; let r = 0;
	const see = (c: unknown[] | undefined): void => {
		if (!c?.length) return;   // 点の残らなかった形
		if (typeof c[0] !== "number") { for (const q of c) see(q as unknown[]); return; }
		const lon = c[0], lat = c[1] as number; if (Math.floor(hpxNest(lon, lat, HPX_KEY_ORDER) / own) !== face) { r = 1; return; }
		hpxToFace(face, lon, lat, "authalic", out); for (let i = 0; i < 2; i++) { const v = out[i] * n - at[i]; r = Math.max(r, -v, v - 1); }
	};
	const walk = (g: Geometry | null): void => { if (!g) return; if (g.type === "GeometryCollection") g.geometries.forEach(walk); else see(g.coordinates as unknown[]); };
	for (let i = 0; i < pbf.length && r < 1; i++) walk(pbf.getFeature(i).geometry);
	return Math.min(1, Math.ceil(r * 1000 - 1e-6) / 1000);
}
const nestToXy = (n: number): [number, number] => { let x = 0, y = 0; for (let k = 1; n > 0; k *= 2, n = Math.floor(n / 4)) { x += (n & 1) * k; y += (n >> 1 & 1) * k; } return [x, y]; };

export interface EqualParquet {
	/** 開いた Parquet（列・統計・key-value） */
	parquet: Awaited<ReturnType<typeof openParquet>>;
	meta: HpxParquetMeta;
	/** タイル 1 枚：代表点がその中に在り、広がりがタイルの幅に収まる（段 ≥ order）地物。無ければ null */
	tile(order: number, npix: number, opts?: EqualTileOptions): Promise<EqualTile | null>;
	/** 全部を、段 maxOrder までのタイルに分ける。地物は自分の段（maxOrder より細かければ maxOrder）のタイル 1 枚にだけ入る＝全部足すと元の地物になる。粗い段から番号順 */
	split(maxOrder: number, opts?: EqualTileOptions): AsyncGenerator<EqualTile>;
}

const checkOrder = (o: number): void => { if (!(Number.isInteger(o) && o >= 0 && o <= EQUAL_MAX_LEVEL)) throw new Error(`EqualParquet: order must be an integer 0..${EQUAL_MAX_LEVEL} (got ${o})`); };

/** EqualParquet を開く（footer だけ読む）。src＝URL・File・Uint8Array・{ size, read } */
export async function openEqualParquet(src: ParquetInput): Promise<EqualParquet> {
	const pq = await openParquet(src);
	const raw = pq.keyValue[HPX_META_KEY];
	if (!raw) throw new Error(`EqualParquet: no "${HPX_META_KEY}" metadata (a plain GeoParquet? convert it with fromGeoParquet, then toEqualParquet)`);
	const meta = JSON.parse(raw) as HpxParquetMeta;
	if (meta?.version !== 1 || meta.keyOrder !== HPX_KEY_ORDER) throw new Error(`EqualParquet: unsupported version ${meta?.version} / keyOrder ${meta?.keyOrder}`);
	if (meta.lat !== "authalic") throw new Error(`EqualParquet: lat is "${meta.lat}", not "authalic"`);   // 混ぜると東京で約 12 km ずれる
	for (const c of [meta.key, meta.level]) if (!pq.columns.some(x => x.name === c && !x.unsupported)) throw new Error(`EqualParquet: column "${c}" is missing`);

	type Values = Awaited<ReturnType<typeof pq.readRowGroup>>;
	// 行のまとまりの控え：split は番号順に進むので、段ごとに 1 つ＋境の分が在れば読み直さない
	const memo = (cap: number) => {
		const held = new Map<number, Promise<Values>>();
		return (g: number, columns: string[]): Promise<Values> => {
			const p = held.get(g) ?? pq.readRowGroup(g, { columns });
			held.delete(g); held.set(g, p); p.catch(() => held.delete(g));
			while (held.size > cap) held.delete(held.keys().next().value!);
			return p;
		};
	};
	const keysOf = async (g: number): Promise<{ key: ArrayLike<unknown>; level: ArrayLike<unknown> }> => {
		const m = await pq.readRowGroup(g, { columns: [meta.key, meta.level] });
		const key = m.get(meta.key), level = m.get(meta.level);
		if (!key || !level) throw new Error(`EqualParquet: cannot read the key columns of row group ${g}`);
		return { key, level };
	};
	/** 統計で外せるまとまりか（統計の無いファイルは外さない） */
	const outside = (g: number, col: string, lo: number, hi: number): boolean => { const s = pq.rowGroups[g].stats[col]; return typeof s?.min === "number" && typeof s.max === "number" && (s.max < lo || s.min > hi); };

	return {
		parquet: pq, meta,
		async tile(order, npix, opts = {}) {
			checkOrder(order);
			if (!(Number.isInteger(npix) && npix >= 0 && npix < 12 * 4 ** order)) throw new Error(`EqualParquet: npix out of range (${order}/${npix})`);
			const [lo, hi] = hpxTileKeys(order, npix), runs: RowRun[] = [];
			for (let g = 0; g < pq.rowGroups.length; g++) {
				if (outside(g, meta.key, lo, hi) || outside(g, meta.level, order, Infinity)) continue;
				const { key, level } = await keysOf(g);
				for (let i = 0; i < key.length; i++) if (key[i] != null && Number(key[i]) >= lo && Number(key[i]) <= hi && Number(level[i]) >= order) push(runs, g, i);
			}
			if (!runs.length) return null;
			const { pbf } = await createRowEncoder(pq, opts)(runs);
			return pbf.length ? { order, npix, features: pbf.length, pbf } : null;
		},
		async *split(maxOrder, opts = {}) {
			checkOrder(maxOrder);
			const tiles = new Map<number, { order: number; npix: number; runs: RowRun[] }>();
			for (let g = 0; g < pq.rowGroups.length; g++) {
				const { key, level } = await keysOf(g);
				for (let i = 0; i < key.length; i++) {
					if (key[i] == null) continue;   // 幾何の無い行
					const order = Math.min(maxOrder, Number(level[i])), npix = hpxKeyTile(Number(key[i]), order), id = 4 * 4 ** order + npix;   // HEALPix UNIQ
					let t = tiles.get(id); if (!t) tiles.set(id, t = { order, npix, runs: [] });
					push(t.runs, g, i);
				}
			}
			const encode = createRowEncoder(pq, opts, memo(EQUAL_MAX_LEVEL + 4));
			for (const id of [...tiles.keys()].sort((a, b) => a - b)) {
				const { order, npix, runs } = tiles.get(id)!;
				const { pbf } = await encode(runs);
				if (pbf.length) yield { order, npix, features: pbf.length, pbf };   // 丸めて形が無くなった地物は、書かれも数えもしない
			}
		},
	};
}
// 行 i を並びに足す（続きなら伸ばす）
function push(runs: RowRun[], group: number, i: number): void {
	const last = runs[runs.length - 1];
	if (last && last.group === group && last.to === i) last.to = i + 1; else runs.push({ group, from: i, to: i + 1 });
}
