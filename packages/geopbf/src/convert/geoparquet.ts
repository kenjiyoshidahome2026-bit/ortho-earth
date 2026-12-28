// convert/geoparquet.js ── GeoPBF → GeoParquet 1.1（WKB・bbox 覆域列・geo メタデータ）。
//
// 幾何は GeoPBF のワイヤ整数（10^precision 単位・デルタ復号のみ）を GPU で IEEE754 double の bit に変換する
// （kernels.js ③＝長除算で仮数を立てて最近偶数丸め＝JS の `i / 10^p` と bit 一致）。gint（1e-7・L2 は 8 単位丸め）
// を経由しないので GeoParquet の座標は GeoPBF の値そのもの。bbox は kernels.js ④（feature 毎の整数 min/max）。
// 属性は GeoPBF の型付き値から列型を推定（BOOLEAN / INT64 / DOUBLE / TIMESTAMP / UTF8・入れ子は "a.b" に平坦化）。
import { GeoPBFBase } from "../pbf-base.ts";
import type { Geometry } from "../pbf-base.ts";
import { getDevice } from "./gpu.ts";
import type { GPUInfo } from "./gpu.ts";
import { createEngine, cpuEngine } from "./engine.ts";
import { writeParquet, PT, REP } from "./parquet.ts";
import type { CodecName, ParquetColumn, ParquetValue, SchemaElement, LogicalName, WriteParquetOptions } from "./parquet.ts";
import { spatialOrder } from "./spatial-order.ts";
import { hpxNest, hpxToFace, hpxLevelOf, hpxRowGroups, accumulateRep, HPX_KEY_ORDER, HPX_META_KEY } from "./hpx.ts";
import type { HpxLat, HpxParquetMeta } from "./hpx.ts";
import { encodeIntGeom } from "./geomint.ts";
import { buildHpxIdx } from "./hpxidx.ts";
import type { SpatialOrderKind } from "./spatial-order.ts";
import { attrFilter } from "./attrs.ts";
import type { AttrOptions, KeepFn, GeomCtx } from "./types.ts";
import { hasZstd } from "./gzip.ts";
import { openParquet } from "./parquet-read.ts";
import type { GeoMeta, GeoColumnMeta, ParquetColumnInfo, ParquetInput } from "./parquet-read.ts";
import { parseWkb } from "./wkb.ts";

import { now } from "../modules/now.ts";
const { TAGS } = GeoPBFBase;
const GTYPES = ["Point", "MultiPoint", "LineString", "MultiLineString", "Polygon", "MultiPolygon", "GeometryCollection"];

/** ワイヤ整数のまま読んだ幾何（デルタ復号済み・閉じ点なし） */
export interface GeomInt { type: number; lens: number[]; xy: number[] }
/** WKB 組立の 1 要素（xy は大域 Int32Array へ写した後 null） */
export interface PlanItem { type: number; lens: number[]; n: number; off: number; xy: number[] | null }
/** 1 feature の WKB 組立の計画 */
export interface FeaturePlan { start: number; count: number; gc: boolean; items: PlanItem[] }

// GeoPBF の幾何をワイヤ整数のまま読む → { type, lens, xy: number[]（デルタ復号済み・閉じ点なし）}
function readGeomInt(pbf: GeoPBFBase, pos: number, type: number): GeomInt {
	const P = pbf.pbf;
	P.pos = pos;
	const lens: number[] = [], xy: number[] = [];
	let end = 0;
	P.readMessage((tag: number) => {
		if (tag === TAGS.LENGTH) P.readPackedVarint(lens);
		else if (tag === TAGS.COORDS) {
			end = P.readVarint() + P.pos;
			const run = (n: number): void => { let x = 0, y = 0; for (let i = 0; i < n; i++) { x += P.readSVarint(); y += P.readSVarint(); xy.push(x, y); } };
			if (type === 0) run(1);
			else if (type === 1 || type === 2) { let x = 0, y = 0; while (P.pos < end) { x += P.readSVarint(); y += P.readSVarint(); xy.push(x, y); } }
			else if (type === 3 || type === 4) for (const n of lens) run(n);
			else if (type === 5) { let p = 0; const np = lens[p++]; for (let i = 0; i < np; i++) { const nr = lens[p++]; for (let j = 0; j < nr; j++) run(lens[p++]); } }
		}
	}, {});
	return { type, lens, xy };
}

// 1 feature の幾何（GeometryCollection は要素配列）→ WKB 組立の計画。頂点は後でまとめて大域 Int32Array へ写す
function planFeature(pbf: GeoPBFBase, i: number, vpos: { v: number }): FeaturePlan {
	const map = pbf.fmap[i];
	if (map[2] === undefined) return { start: vpos.v, count: 0, gc: false, items: [] };   // 幾何なし
	const geoms = map[2] === 6
		? (map[3] as unknown as number[]).map((p, j) => readGeomInt(pbf, p, (map[4] as unknown as number[])[j]))   // GC＝[3]・[4] は配列（fmap の行は number[] で宣言）
		: [readGeomInt(pbf, map[1], map[2])];
	const plan: FeaturePlan = { start: vpos.v, count: 0, gc: map[2] === 6, items: [] };
	for (const g of geoms) {
		const n = g.xy.length >> 1;
		plan.items.push({ type: g.type, lens: g.lens, n, off: vpos.v, xy: g.xy });
		vpos.v += n;
	}
	plan.count = vpos.v - plan.start;
	return plan;
}

// WKB バイト数
function wkbSize(item: PlanItem): number {
	const { type, lens, n } = item;
	switch (type) {
		case 0: return n ? 21 : 0;
		case 1: return 9 + n * 21;
		case 2: return 9 + n * 16;
		case 3: return 9 + lens.reduce((s, l) => s + 9 + l * 16, 0);
		case 4: return 9 + lens.reduce((s, l) => s + 4 + (l + 1) * 16, 0);
		case 5: { let s = 9, p = 0; const np = lens[p++]; for (let i = 0; i < np; i++) { const nr = lens[p++]; s += 9; for (let j = 0; j < nr; j++) s += 4 + (lens[p++] + 1) * 16; } return s; }
	}
	return 0;
}
// dbl: Uint8Array（頂点 v の座標 double が [v*16, v*16+16)）。out へ WKB を書き、次位置を返す
function writeWkb(out: Uint8Array, dv: DataView, p: number, item: PlanItem, dbl: Uint8Array): number {
	const { type, lens } = item;
	let v = item.off;
	const hdr = (t: number): void => { out[p] = 1; dv.setUint32(p + 1, t, true); p += 5; };
	const cnt = (c: number): void => { dv.setUint32(p, c, true); p += 4; };
	const pts = (n: number): void => { out.set(dbl.subarray(v * 16, (v + n) * 16), p); p += n * 16; v += n; };
	const ring = (n: number): void => { cnt(n + 1); const s = v; pts(n); out.set(dbl.subarray(s * 16, s * 16 + 16), p); p += 16; };
	switch (type) {
		case 0: hdr(1); pts(1); break;
		case 1: hdr(4); cnt(item.n); for (let i = 0; i < item.n; i++) { hdr(1); pts(1); } break;
		case 2: hdr(2); cnt(item.n); pts(item.n); break;
		case 3: hdr(5); cnt(lens.length); for (const l of lens) { hdr(2); cnt(l); pts(l); } break;
		case 4: hdr(3); cnt(lens.length); for (const l of lens) ring(l); break;
		case 5: { hdr(6); let q = 0; const np = lens[q++]; cnt(np); for (let i = 0; i < np; i++) { const nr = lens[q++]; hdr(3); cnt(nr); for (let j = 0; j < nr; j++) ring(lens[q++]); } break; }
	}
	return p;
}

const CRS84 = { "$schema": "https://proj.org/schemas/v0.7/projjson.schema.json", type: "GeographicCRS", name: "WGS 84 (CRS84)",
	datum_ensemble: { name: "World Geodetic System 1984 ensemble", members: [
		{ name: "World Geodetic System 1984 (Transit)", id: { authority: "EPSG", code: 1166 } }, { name: "World Geodetic System 1984 (G730)", id: { authority: "EPSG", code: 1152 } },
		{ name: "World Geodetic System 1984 (G873)", id: { authority: "EPSG", code: 1153 } }, { name: "World Geodetic System 1984 (G1150)", id: { authority: "EPSG", code: 1154 } },
		{ name: "World Geodetic System 1984 (G1674)", id: { authority: "EPSG", code: 1155 } }, { name: "World Geodetic System 1984 (G1762)", id: { authority: "EPSG", code: 1156 } },
		{ name: "World Geodetic System 1984 (G2139)", id: { authority: "EPSG", code: 1309 } }],
		ellipsoid: { name: "WGS 84", semi_major_axis: 6378137, inverse_flattening: 298.257223563 }, accuracy: "2.0", id: { authority: "EPSG", code: 6326 } },
	coordinate_system: { subtype: "ellipsoidal", axis: [{ name: "Geodetic longitude", abbreviation: "Lon", direction: "east", unit: "degree" }, { name: "Geodetic latitude", abbreviation: "Lat", direction: "north", unit: "degree" }] },
	scope: "Not known.", area: "World.", bbox: { south_latitude: -90, west_longitude: -180, north_latitude: 90, east_longitude: 180 }, id: { authority: "OGC", code: "CRS84" } };

/** 推定した属性列（val(row) は Parquet の値か null） */
export interface PropColumn { name: string; type: number; logical: LogicalName | null; ki: number; val: (row: unknown[] | undefined) => ParquetValue }

const isBlobLike = (v: unknown): boolean => (typeof Blob !== "undefined" && v instanceof Blob) || (typeof ImageData !== "undefined" && v instanceof ImageData);

// 属性列の推定: GeoPBF の keys（"a.b" 平坦化済み）× 全行の値の型
function inferColumns(pbf: GeoPBFBase, keep: KeepFn | null = null): PropColumn[] {
	// propertiesTable＝未復号の行を埋めてから返す。pbf.props は遅延の器（worker 経由の読み＝skipProps は全部 undefined）＝
	// 旧 `pbf.props ?? …` は空の器を掴んで属性列が空・一部だけ触った行しか書かれなかった（B4・2026-09-25）
	const rows = pbf.propertiesTable.slice(1) as (unknown[] | undefined)[], keys = pbf.keys;
	const cols: PropColumn[] = [];
	keys.forEach((key, ki) => {
		if (keep && !keep(key)) return;
		let kinds = 0, any = false;   // 1 bool / 2 int / 4 float / 8 string / 16 date / 32 other(json) / 64 skip(blob 等)
		for (const row of rows) {
			const v = row?.[ki];
			if (v === null || v === undefined) continue;
			any = true;
			const t = typeof v;
			if (t === "boolean") kinds |= 1; else if (t === "number") kinds |= Number.isInteger(v) ? 2 : 4; else if (t === "string") kinds |= 8;
			else if (v instanceof Date) kinds |= 16; else if (t === "function") kinds |= 64;
			else if (isBlobLike(v)) kinds |= 64;
			else kinds |= 32;
		}
		if (!any || kinds === 64) return;
		let type: number, logical: LogicalName | null = null, conv: (v: unknown) => ParquetValue;
		if (kinds === 1) { type = PT.BOOLEAN; conv = v => v as boolean; }
		else if (kinds === 2) { type = PT.INT64; conv = v => v as number; }
		else if ((kinds & ~6) === 0) { type = PT.DOUBLE; conv = v => v as number; }
		else if (kinds === 16) { type = PT.INT64; logical = "TIMESTAMP_MILLIS"; conv = v => +(v as Date); }
		else { type = PT.BYTE_ARRAY; logical = (kinds & ~32) === 0 ? "JSON" : "UTF8"; conv = v => typeof v === "string" ? v : v instanceof Date ? v.toISOString() : (typeof v === "object" && !(ArrayBuffer.isView(v))) ? JSON.stringify(v) : ArrayBuffer.isView(v) ? JSON.stringify(Array.from(v as unknown as ArrayLike<number>)) : String(v); }
		const skip = (v: unknown): boolean => v === null || v === undefined || typeof v === "function" || isBlobLike(v) || (typeof v === "number" && !Number.isFinite(v));
		cols.push({ name: key, type, logical, ki, val: (row) => { const v = row?.[ki]; return skip(v) ? null : conv(v); } });
	});
	return cols;
}

export { spatialOrder } from "./spatial-order.ts";   // 行の空間整列（str/hilbert/morton/none）＝列チャンク（@ortho-earth/globe の src/columnar）と共有＝別ファイル（#90）

export interface ToGeoParquetOptions extends AttrOptions {
	/** false＝CPU 固定。GPU オブジェクトを渡すとそれを使う */
	gpu?: GPU | false | null;
	/** 既定＝Node は zstd・ブラウザは gzip */
	codec?: CodecName;
	level?: number;
	pageSize?: number;
	rowGroupSize?: number;
	compress?: WriteParquetOptions["compress"];
	geometryName?: string;
	bboxColumn?: boolean | "auto";
	order?: SpatialOrderKind | "healpix";
	/** order: "healpix" の時の決まり（EqualTiles・convert/hpx.ts）：lat＝緯度の版（既定 authalic）・maxLevel＝段の上限（既定 16＝セル幅 約 100 m）・
	 *  rows＝行のまとまりの目安の行数（既定 8192・セルの境でだけ切る）・keyColumn／levelColumn＝列の名前（既定 "hpx"／"hpx_level"） */
	/** 描く用の整数の幾何の列（convert/geomint.ts）を足す。precision＝度の小数の桁（既定＝GeoPBF の精度・それより粗くすると丸める）・column＝列の名前（既定 "geom_int"）*/
	intGeometry?: boolean | { precision?: number; column?: string };
	/** 描く用の HEALPix の面座標の整数の列（試作・2026-12-17）。1 行＝varint 面の番号（代表点の面）＋geomint と同じ形（座標＝面の座標×2^bits の整数・面の外へもはみ出す）。
	 *  入力・元の値は緯度経度のまま（WKB の列）で、これは内部の描画用。bits 既定 30（面の一辺 約 4,000 km/2^30＝約 4 mm）・lat 既定 authalic・column 既定 "geom_hpx" */
	hpxGeometry?: boolean | { bits?: number; lat?: HpxLat; column?: string };
	/** order "healpix" の時、横に置く描く用の小さな目録（.hpxidx）も作る（結果の hpxIdx）。columns＝描く列（既定＝番号・整数の幾何か WKB・height） */
	hpxIndex?: boolean | { columns?: string[]; leafGroups?: number };
	healpix?: { lat?: HpxLat; maxLevel?: number; rows?: number; keyColumn?: string; levelColumn?: string };
}
export interface ToGeoParquetStats {
	engine: "gpu" | "cpu";
	gpu?: GPUInfo;
	features: number;
	vertices: number;
	order?: string;
	codec?: CodecName;
	bytes?: number;
	ms: { intGeometry?: number; hpxGeometry?: number; healpix?: number; decode?: number; kernels?: number; wkb?: number; transpose?: number; parquet?: number; total?: number };
}
export interface GeoParquetGeo { version: string; primary_column: string; columns: Record<string, GeoColumnMeta> }
export interface ToGeoParquetResult { buffer: Uint8Array; stats: ToGeoParquetStats; geo: GeoParquetGeo; /** order "healpix" と hpxIndex の時：横に置く描く用の小さな目録（.hpxidx・convert/hpxidx.ts） */ hpxIdx?: Uint8Array }

// opts: { gpu, codec: "zstd"|"gzip"|"none"（既定＝Node は zstd・ブラウザは gzip）, level（zstd・既定 9）, pageSize, rowGroupSize, compress,
//         geometryName="geometry", bboxColumn=true|"auto"|false, order="str"|"hilbert"|"morton"|"none", include/exclude/excludeAll }
export async function toGeoParquet(pbf: GeoPBFBase, opts: ToGeoParquetOptions = {}): Promise<ToGeoParquetResult> {
	const t0 = now();
	const stats: ToGeoParquetStats = { engine: "cpu", features: pbf.length, vertices: 0, ms: {} };
	const D = Math.pow(10, pbf.precision());
	// ── 幾何の計画（デルタ復号＝直列・CPU）
	const vpos = { v: 0 }, plans: FeaturePlan[] = new Array(pbf.length);
	for (let i = 0; i < pbf.length; i++) plans[i] = planFeature(pbf, i, vpos);
	const ivA = new Int32Array(vpos.v * 2);
	for (const pl of plans) for (const it of pl.items) { ivA.set(it.xy as number[], it.off * 2); it.xy = null; }
	stats.vertices = vpos.v;
	const parts = new Uint32Array(pbf.length * 2);
	for (let i = 0; i < pbf.length; i++) { parts[i * 2] = plans[i].start; parts[i * 2 + 1] = plans[i].count; }
	stats.ms.decode = now() - t0;
	// ── GPU/CPU: 整数 → double bit ・ feature bbox
	let device = null;
	if (opts.gpu !== false) device = await getDevice(typeof opts.gpu === "object" && opts.gpu ? { gpu: opts.gpu } : {});
	const eng = device ? createEngine(device) : cpuEngine();
	stats.engine = eng.kind; stats.gpu = eng.info;
	const t1 = now();
	const dblU32 = await eng.wkb(ivA, D);
	const bb = await eng.bbox(ivA, parts);
	eng.destroy();
	stats.ms.kernels = now() - t1;
	const dbl = new Uint8Array(dblU32.buffer, dblU32.byteOffset, dblU32.byteLength);
	// ── WKB 組立
	const t2 = now();
	const wkb: (Uint8Array | null)[] = new Array(pbf.length), types = new Set<string>();
	let gminx = Infinity, gminy = Infinity, gmaxx = -Infinity, gmaxy = -Infinity;
	const bbox = new Float64Array(pbf.length * 4);
	for (let i = 0; i < pbf.length; i++) {
		const pl = plans[i];
		if (!pl.count) { wkb[i] = null; continue; }
		let size = pl.gc ? 9 : 0;
		for (const it of pl.items) size += wkbSize(it);
		const out = new Uint8Array(size), dv = new DataView(out.buffer);
		let p = 0;
		if (pl.gc) { out[0] = 1; dv.setUint32(1, 7, true); dv.setUint32(5, pl.items.length, true); p = 9; types.add("GeometryCollection"); }
		for (const it of pl.items) { p = writeWkb(out, dv, p, it, dbl); if (!pl.gc) types.add(GTYPES[it.type]); }
		wkb[i] = out;
		const x0 = bb[i * 4] / D, y0 = bb[i * 4 + 1] / D, x1 = bb[i * 4 + 2] / D, y1 = bb[i * 4 + 3] / D;
		bbox[i * 4] = x0; bbox[i * 4 + 1] = y0; bbox[i * 4 + 2] = x1; bbox[i * 4 + 3] = y1;
		if (x0 < gminx) gminx = x0; if (y0 < gminy) gminy = y0; if (x1 > gmaxx) gmaxx = x1; if (y1 > gmaxy) gmaxy = y1;
	}
	stats.ms.wkb = now() - t2;
	// ── スキーマ・列
	// bbox 覆域列：既定 true（読み手の行グループ刈り込みの鍵＝空間整列とセット）。"auto"＝点だけのデータでは省く（点では
	// 座標の繰り返し＝ファイルが約 2 倍になるが刈り込みは失う）。false で常に省く。
	const gname = opts.geometryName ?? "geometry";
	const withBbox = opts.bboxColumn === "auto" ? !(types.size && [...types].every(t => t === "Point" || t === "MultiPoint")) : opts.bboxColumn === undefined ? true : !!opts.bboxColumn;
	// ── 行の空間整列
	const order: string = opts.order ?? "str";
	if (!["str", "hilbert", "morton", "none", "healpix"].includes(order)) throw new Error(`order must be str|hilbert|morton|none|healpix (got ${order})`);
	const rowGroupSize = opts.rowGroupSize ?? 65536;
	let perm: number[] | null, hpx: { key: Float64Array; level: Int32Array; groups: number[]; meta: HpxParquetMeta } | null = null;
	if (order === "healpix") {
		const th = now(), H = opts.healpix ?? {}, latMode: HpxLat = H.lat ?? "authalic", maxLevel = H.maxLevel ?? 16;
		const key = new Float64Array(pbf.length), level = new Int32Array(pbf.length), acc = new Float64Array(6);
		for (let i = 0; i < pbf.length; i++) {
			const pl = plans[i];
			if (!pl.count) { key[i] = -1; level[i] = 0; continue; }
			acc.fill(0);
			for (const it of pl.items) accumulateRep(it.type, it.lens, ivA, it.off, it.n, acc);
			const x = acc[2] > 0 ? acc[0] / acc[2] : acc[3] / acc[5], y = acc[2] > 0 ? acc[1] / acc[2] : acc[4] / acc[5];
			const lon = x / D, lat = y / D, ext = Math.max((bb[i * 4 + 2] - bb[i * 4]) / D * Math.cos(lat * Math.PI / 180), (bb[i * 4 + 3] - bb[i * 4 + 1]) / D);
			key[i] = hpxNest(lon, lat, HPX_KEY_ORDER, latMode); level[i] = hpxLevelOf(ext, maxLevel);
		}
		const idx: number[] = [], tail: number[] = [];
		for (let i = 0; i < pbf.length; i++) (wkb[i] ? idx : tail).push(i);
		idx.sort((a, b) => level[a] - level[b] || key[a] - key[b] || a - b);
		perm = idx.concat(tail);
		// 幾何なし（末尾）は段 −1 のまとまり＝読み手の範囲には入らない
		const lv = new Int32Array(perm.length), ks = new Float64Array(perm.length);
		perm.forEach((j, r) => { lv[r] = wkb[j] ? level[j] : 1 << 30; ks[r] = wkb[j] ? key[j] : 0; });
		const groups = hpxRowGroups(lv, ks, H.rows ?? 8192, maxLevel);
		const levels: HpxParquetMeta["levels"] = [];
		for (let g = 0, r = 0; g < groups.length; r += groups[g++]) {
			const L = lv[r]; if (L === 1 << 30) break;
			const last = levels[levels.length - 1];
			if (last && last.level === L) { last.rowGroups[1] = g + 1; last.rows += groups[g]; } else levels.push({ level: L, rowGroups: [g, g + 1], rows: groups[g] });
		}
		hpx = { key, level, groups, meta: { version: 1, key: H.keyColumn ?? "hpx", level: H.levelColumn ?? "hpx_level", keyOrder: HPX_KEY_ORDER, lat: latMode, levels } };
		stats.ms.healpix = now() - th;
	} else perm = spatialOrder(order, bb, (i) => !!wkb[i], pbf.length, rowGroupSize);
	const props = inferColumns(pbf, attrFilter(opts));
	// ── 列を並べ替え順に転置して連続配列へ（行→列の 1 回の走査。ライタが行毎に perm を引いて行配列を辿る間接参照を消す）
	const tt = now();
	const N = pbf.length, rows = pbf.propertiesTable.slice(1) as (unknown[] | undefined)[];   // 上の inferColumns と同じ（遅延の器を直に読まない）
	const colVals: ParquetValue[][] = props.map(() => new Array<ParquetValue>(N)), wkbS: (Uint8Array | null)[] = new Array(N);
	const bboxS: (number | null)[][] | null = withBbox ? [new Array(N), new Array(N), new Array(N), new Array(N)] : null;
	for (let i = 0; i < N; i++) {
		const j = perm ? perm[i] : i, row = rows[j], g = wkb[j];
		for (let c = 0; c < props.length; c++) colVals[c][i] = props[c].val(row);
		wkbS[i] = g;
		if (bboxS) for (let k = 0; k < 4; k++) bboxS[k][i] = g ? bbox[j * 4 + k] : null;
	}
	stats.ms.transpose = now() - tt;
	let intMeta: { version: 1; column: string; precision: number } | null = null;
	const schema: SchemaElement[] = [{ name: "schema", numChildren: props.length + 1 + (withBbox ? 1 : 0) + (hpx ? 2 : 0) + (opts.intGeometry ? 1 : 0) + (opts.hpxGeometry ? 1 : 0) }];
	const columns: ParquetColumn[] = [];
	props.forEach((c, ci) => { schema.push({ name: c.name, type: c.type, repetition: REP.OPTIONAL, logical: c.logical }); columns.push({ path: [c.name], type: c.type, values: colVals[ci] }); });
	schema.push({ name: gname, type: PT.BYTE_ARRAY, repetition: REP.OPTIONAL });
	columns.push({ path: [gname], type: PT.BYTE_ARRAY, values: wkbS, stats: false, dict: false });
	if (withBbox && bboxS) {
		schema.push({ name: "bbox", repetition: REP.OPTIONAL, numChildren: 4 });
		["xmin", "ymin", "xmax", "ymax"].forEach((n, k) => { schema.push({ name: n, type: PT.DOUBLE, repetition: REP.REQUIRED }); columns.push({ path: ["bbox", n], type: PT.DOUBLE, values: bboxS[k], dict: false }); });
	}
	if (opts.intGeometry) {
		const IG = typeof opts.intGeometry === "object" ? opts.intGeometry : {}, prec = Math.min(pbf.precision(), IG.precision ?? pbf.precision()), div = 10 ** (pbf.precision() - prec), col = IG.column ?? "geom_int";
		const ti = now(), order0 = perm ?? Array.from({ length: N }, (_, i) => i);
		const vals = order0.map(j => plans[j].count ? encodeIntGeom(plans[j].items as never, ivA, div) : null);
		schema.push({ name: col, type: PT.BYTE_ARRAY, repetition: REP.OPTIONAL });
		columns.push({ path: [col], type: PT.BYTE_ARRAY, values: vals, stats: false, dict: false });
		intMeta = { version: 1, column: col, precision: prec };
		stats.ms.intGeometry = now() - ti;
	}
	let hpxGeomMeta: object | null = null;
	if (opts.hpxGeometry) {
		const HG = typeof opts.hpxGeometry === "object" ? opts.hpxGeometry : {}, bits = HG.bits ?? 30, latMode: HpxLat = HG.lat ?? opts.healpix?.lat ?? "authalic", col = HG.column ?? "geom_hpx";
		const ti = now(), order0 = perm ?? Array.from({ length: N }, (_, i) => i), S = 2 ** bits, acc = new Float64Array(6), f2 = [0, 0];
		const vals = order0.map(j => {
			const pl = plans[j]; if (!pl.count) return null;
			acc.fill(0);
			for (const it of pl.items) accumulateRep(it.type, it.lens, ivA, it.off, it.n, acc);
			const rx = acc[2] > 0 ? acc[0] / acc[2] : acc[3] / acc[5], ry = acc[2] > 0 ? acc[1] / acc[2] : acc[4] / acc[5];
			const face = Math.floor(hpxNest(rx / D, ry / D, 0, latMode));
			let tot = 0; for (const it of pl.items) tot += it.n;
			const fxy = new Int32Array(tot * 2), items: { type: number; lens: number[]; n: number; off: number }[] = [];
			let o = 0;
			for (const it of pl.items) {
				items.push({ type: it.type, lens: it.lens, n: it.n, off: o });
				for (let v = it.off; v < it.off + it.n; v++, o++) { hpxToFace(face, ivA[v * 2] / D, ivA[v * 2 + 1] / D, latMode, f2); fxy[o * 2] = Math.round(f2[0] * S); fxy[o * 2 + 1] = Math.round(f2[1] * S); }
			}
			const body = encodeIntGeom(items as never, fxy, 1), u = new Uint8Array(body.length + 1);
			u[0] = face; u.set(body, 1); return u;
		});
		schema.push({ name: col, type: PT.BYTE_ARRAY, repetition: REP.OPTIONAL });
		columns.push({ path: [col], type: PT.BYTE_ARRAY, values: vals, stats: false, dict: false });
		hpxGeomMeta = { version: 1, column: col, bits, lat: latMode };
		stats.ms.hpxGeometry = now() - ti;
	}
	if (hpx) {
		const h = hpx, P = perm!;
		schema.push({ name: h.meta.key, type: PT.INT64, repetition: REP.OPTIONAL });
		columns.push({ path: [h.meta.key], type: PT.INT64, values: P.map(j => wkb[j] ? h.key[j] : null), dict: false });
		schema.push({ name: h.meta.level, type: PT.INT64, repetition: REP.OPTIONAL });
		columns.push({ path: [h.meta.level], type: PT.INT64, values: P.map(j => wkb[j] ? h.level[j] : null) });
	}
	const geo: GeoParquetGeo = { version: "1.1.0", primary_column: gname, columns: { [gname]: {
		encoding: "WKB", geometry_types: [...types].sort(), crs: CRS84,
		...(wkb.some(Boolean) ? { bbox: [gminx, gminy, gmaxx, gmaxy] } : {}),
		...(withBbox ? { covering: { bbox: { xmin: ["bbox", "xmin"], ymin: ["bbox", "ymin"], xmax: ["bbox", "xmax"], ymax: ["bbox", "ymax"] } } } : {}),
	} } };
	const keyValue: Record<string, string> = { geo: JSON.stringify(geo), "geopbf:order": order, "geopbf:precision": String(pbf.precision()) };
	const meta: Record<string, string | undefined> = { name: pbf.name?.(), description: pbf.description?.(), license: pbf.license?.(), attribution: pbf.attribution?.() };
	for (const k in meta) { const v = meta[k]; if (v) keyValue["geopbf:" + k] = v; }
	if (hpx) keyValue[HPX_META_KEY] = JSON.stringify(hpx.meta);
	if (intMeta) keyValue["geopbf:geom_int"] = JSON.stringify(intMeta);
	if (hpxGeomMeta) keyValue["geopbf:geom_hpx"] = JSON.stringify(hpxGeomMeta);
	const t3 = now();
	// コーデック既定: Node（zstd あり）は zstd＝WKB の double 列で gzip の半分以下・同じ時間。ブラウザは gzip
	const codec: CodecName = opts.codec ?? (await hasZstd() ? "zstd" : "gzip");
	const buffer = await writeParquet({ schema, columns, numRows: pbf.length }, { rowGroupSize, ...(hpx ? { rowGroups: hpx.groups } : {}), codec, level: opts.level, pageSize: opts.pageSize, keyValue, createdBy: "geopbf", compress: opts.compress });
	stats.order = order; stats.codec = codec;
	stats.ms.parquet = now() - t3; stats.ms.total = now() - t0; stats.bytes = buffer.length;
	const hpxIdx = hpx && opts.hpxIndex ? buildHpxIdx({ file: buffer }, typeof opts.hpxIndex === "object" ? opts.hpxIndex : {}) : undefined;
	return { buffer, stats, geo, ...(hpxIdx ? { hpxIdx } : {}) };
}


// ───────────────────────────── 逆変換 GeoParquet → GeoPBF ─────────────────────────────
// WKB（geo メタの primary_column・encoding "WKB"・CRS は CRS84/EPSG:4326 か未指定）を読み、列を属性にして GeoPBF を組む。
// geopbf が書いたファイルなら座標は精度桁で丸めるだけで元のビット列に戻る（geopbf:precision を読む・無ければ opts.precision か 6）。
// geopandas / DuckDB / pyarrow の出力（snappy・辞書・DataPage v1/v2）も同じ経路。
// opts: { precision, name, geometryColumn, ignoreCrs（CRS が経緯度でなくても続行）, include/exclude/excludeAll }
// 戻り: { pbf: GeoPBF, stats: { features（載せた数）, rows（行数）, droppedGeometries（幾何なしで落とした行）, vertices, columns: string[], skipped: [{name, reason}], crs, ms } }
export interface FromGeoParquetOptions extends AttrOptions { precision?: number; name?: string; geometryColumn?: string; ignoreCrs?: boolean }
export interface SkippedColumn { name: string; reason: string | null }
export interface FromGeoParquetStats {
	features: number; rows: number; rowGroups: number; droppedGeometries: number; vertices: number;
	columns: string[]; skipped: SkippedColumn[]; crs: string; precision: number; created: string;
	ms: { read: number; encode: number; total: number };
}
export interface FromGeoParquetResult { pbf: GeoPBFBase; stats: FromGeoParquetStats }

interface CrsLike { id?: { authority?: string; code?: string | number }; name?: string }

export async function fromGeoParquet(u8: ParquetInput, opts: FromGeoParquetOptions = {}): Promise<FromGeoParquetResult> {
	const t0 = now(), pq = await openParquet(u8), opened = now() - t0;   // 値は row group 単位で読む（全列を一度に持たない）
	const r = await createRowEncoder(pq, opts)(pq.rowGroups.map((g, i) => ({ group: i, from: 0, to: g.numRows })));
	r.stats.ms.read += opened; r.stats.ms.total += opened;
	return r;
}

/** 行のまとまり group の中の行 [from, to) */
export interface RowRun { group: number; from: number; to: number }
type OpenedParquet = Awaited<ReturnType<typeof openParquet>>;
type RowGroupValues = Awaited<ReturnType<OpenedParquet["readRowGroup"]>>;

/** 開いた GeoParquet の「行の並び → GeoPBF」。検査と列の選別は最初の 1 回だけ＝切り出し（equalparquet.ts）が何度も呼ぶ。
 *  read＝行のまとまりの読み方（控えを挟む時に渡す・columns＝要る列） */
export function createRowEncoder(pq: OpenedParquet, opts: FromGeoParquetOptions = {}, read: (group: number, columns: string[]) => Promise<RowGroupValues> = (g, columns) => pq.readRowGroup(g, { columns })): (runs: readonly RowRun[]) => Promise<FromGeoParquetResult> {
	let geo: GeoMeta | null = null; try { geo = pq.keyValue.geo ? JSON.parse(pq.keyValue.geo) as GeoMeta : null; } catch {}
	const gname = opts.geometryColumn ?? geo?.primary_column ?? "geometry";
	const gcol = pq.columns.find(c => c.name === gname);
	if (!gcol) throw new Error(`fromGeoParquet: geometry column "${gname}" not found (columns: ${pq.columns.map(c => c.name).join(", ")})`);
	if (gcol.unsupported) throw new Error(`fromGeoParquet: cannot read the geometry column (${gcol.unsupported})`);
	const gmeta = geo?.columns?.[gname];
	if (gmeta && gmeta.encoding && gmeta.encoding !== "WKB") throw new Error(`fromGeoParquet: geometry encoding ${gmeta.encoding} not supported (WKB only)`);
	const gcrs = gmeta?.crs as CrsLike | null | undefined;
	const crs = gmeta?.crs === undefined ? "CRS84(default)" : gcrs === null ? "CRS84" : (gcrs?.id ? `${gcrs.id.authority}:${gcrs.id.code}` : gcrs?.name || JSON.stringify(gcrs).slice(0, 60));
	const lonlat = /CRS84|4326/.test(crs);
	if (!lonlat && !opts.ignoreCrs) throw new Error(`fromGeoParquet: CRS is not lon/lat (${crs}); GeoPBF is lon/lat only, reproject first or pass ignoreCrs`);
	const precision = opts.precision ?? (pq.keyValue["geopbf:precision"] ? +(pq.keyValue["geopbf:precision"] as string) : 6);
	const keep = attrFilter(opts);
	// 属性列：入れ子の group の葉は "a.b" の平坦キー（GeoPBF の流儀）。bbox 覆域列は幾何から再生できるので黙って省く。list/map は読めない
	const covering = new Set(Object.values(gmeta?.covering?.bbox ?? {}).map(p => p.join(".")));
	// EqualParquet の番号・段の列と、描く用の幾何の写しは、幾何から作り直せる物＝属性にしない（目録が在る時だけ＝同名のただの属性は残す）
	const derived = new Set<string>();
	const metaOf = (k: string): Record<string, unknown> => { try { const j: unknown = JSON.parse(pq.keyValue[k] ?? "null"); return j && typeof j === "object" ? j as Record<string, unknown> : {}; } catch { return {}; } };
	const H = metaOf(HPX_META_KEY);
	for (const n of [H.key, H.level, metaOf("geopbf:geom_int").column, metaOf("geopbf:geom_hpx").column]) if (typeof n === "string") derived.add(n);
	const props: ParquetColumnInfo[] = pq.columns.filter(c => c !== gcol && !derived.has(c.name) && !c.unsupported && !covering.has(c.name) && !(geo?.columns?.[c.name]) && (!keep || keep(c.name)));
	const skipped: SkippedColumn[] = pq.columns.filter(c => c.unsupported && !covering.has(c.name)).map(c => ({ name: c.name, reason: c.unsupported }));
	// 逐次エンコード：row group ごとに列配列を復号 → 行を setFeature（旧＝全 row group を復号し全行を GeoJSON 配列に積んでから set()）。
	// keys はスキーマの属性列（旧の makeKeys＝「値のあった列」と違い、全行 null の列も KEYS に載る＝properties には現れない）
	const keys = props.map(c => c.name).sort();
	const kv = pq.keyValue, need = [gcol.name, ...props.map(c => c.name)];
	return async (runs) => {
		const t0 = now(), ctx: GeomCtx = { vertices: 0 };
		const pbf = new GeoPBFBase({ name: opts.name ?? kv["geopbf:name"] ?? "layer", precision, description: kv["geopbf:description"] ?? undefined, license: kv["geopbf:license"] ?? undefined, attribution: kv["geopbf:attribution"] ?? undefined });
		pbf.setHead(keys, []);
		let count = 0, dropped = 0;
		await pbf.setBodyAsync(async () => {
			for (const run of runs) {
				const m = await read(run.group, need);
				const gv = m.get(gcol.name);
				if (gcol.unsupported) throw new Error(`fromGeoParquet: cannot read the geometry column (${gcol.unsupported})`);
				const cols = props.map(c => [c.name, m.get(c.name)] as const).filter((e): e is readonly [string, unknown[]] => !!e[1]);   // 読めなかった列（unsupported）はこの row group から省く
				for (let i = run.from; i < run.to; i++) {
					const w = gv ? gv[i] as Uint8Array | null : null;
					const geometry: Geometry | null = w ? parseWkb(w, ctx) : null;
					if (!geometry) { dropped++; continue; }   // 幾何なしの行は GeoPBF に載せられない＝落として数える（gpkg / fgb / kmz と同じ）
					const q: Record<string, unknown> = {};
					for (const [name, v] of cols) { const x = v[i]; if (x !== null && x !== undefined) q[name] = x; }
					pbf.setFeature({ type: "Feature", properties: q, geometry }); count++;
				}
			}
		});
		const t1 = now();
		pbf.close();
		await pbf.getPosition();
		const skippedLate: SkippedColumn[] = pq.columns.filter(c => c.unsupported && !covering.has(c.name) && props.includes(c)).map(c => ({ name: c.name, reason: c.unsupported }));   // 復号中に読めなくなった列
		return { pbf, stats: { features: count, rows: runs.reduce((n, r) => n + r.to - r.from, 0), rowGroups: new Set(runs.map(r => r.group)).size, droppedGeometries: dropped, vertices: ctx.vertices, columns: props.map(c => c.name), skipped: skipped.concat(skippedLate), crs, precision, created: pq.created, ms: { read: t1 - t0, encode: now() - t1, total: now() - t0 } } };
	};
}
