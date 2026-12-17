// HEALPix の番号順の GeoParquet（geopbf の toGeoParquet order "healpix"）を、EqualTiles のベクタの束と同じ読み口（HpxVtSource）で読む（2026-12-17・Kenji「基図レイヤーに埋め込むような層は HEALPix の方がいいのでは？」）。
// 基図の流れ（healpix-vt-flow・tile worker・共有の取り出し）に「足しの束」として乗る＝タイルの選び方・取る順・捨て方・組み立て・描き方は基図と全く同じ。
// 1 枚のタイル（order, npix）＝そのタイルの番号の範囲 [a, z]（Norder 24 の鍵の連続した範囲）に代表点が入る行。大きさの段ごとに番号順なので、段ごとに 1 つの範囲を行のまとまりの統計で引く。
// 地物は切らない（建物の束と同じ「代表点のタイルに丸ごと」）。座標はそのタイルの刻み（extent）のまま、タイルの外へもはみ出す（面の座標の続き）。
// 幾何は描く用の整数の列（geopbf:geom_int）があればそれを、無ければ WKB を読む。属性は幾何と番号の列以外を全部（BigInt は数へ）。
import { openParquet, setZstdDecoder } from "geopbf/parquet";
import { hpxTileKeys, hpxToFace, HPX_META_KEY, type HpxParquetMeta } from "geopbf/hpx";
import { decodeIntGeom } from "geopbf/geomint";
import { parseWkb } from "geopbf/wkb";
import { cellOf } from "./healpix.ts";
import type { HpxVtSource, HpxVtIndex, HpxVtTile } from "./healpix-vt-src.ts";
import type { TileData, DecodedFeature, DecodedGeomType } from "./tileformat.ts";

let zstdSet = false;
const ensureZstd = () => { if (zstdSet) return; zstdSet = true; setZstdDecoder(async u8 => (await import("fzstd")).decompress(u8)); };

/** 束の置き場の URL が HEALPix 順の GeoParquet か（末尾の / は置き場の決まりで付くことがある＝見ない） */
export const isHpxParquetUrl = (u: string): boolean => /\.(geo)?parquet\/?([?#]|$)/i.test(u);

export interface HpxParquetSourceOptions {
	/** 層の名（既定 "buildings"） */
	layer?: string;
	/** タイルの段（既定 12＝基図の建物の段）。この段のタイルだけを出す */
	order?: number;
	extent?: number;
	/** 行のまとまりの控え（既定 48 まとまり）＝隣のタイルが同じまとまりを読み直さない */
	cacheGroups?: number;
}
interface RG { key: Float64Array; geom: (Uint8Array | null)[]; props: Record<string, unknown[]>; }
type ParquetFile = Awaited<ReturnType<typeof openParquet>>;
const SKIP = new Set(["bbox", "xmin", "ymin", "xmax", "ymax"]);

export function createHpxParquetSource(url0: string, o: HpxParquetSourceOptions = {}): HpxVtSource {
	const url = url0.replace(/\/(?=[?#]|$)/, "");
	const layer = o.layer ?? "buildings", order = o.order ?? 12, extent = o.extent ?? 4096, cap = o.cacheGroups ?? 48;
	let opened: Promise<{ pq: ParquetFile; meta: HpxParquetMeta; index: HpxVtIndex; geomCol: string; intPrec: number | null; propCols: string[] }> | null = null;
	const open = () => opened ??= (async () => {
		ensureZstd();
		const pq = await openParquet(url);
		const mv = pq.keyValue[HPX_META_KEY];
		if (!mv) throw new Error("hpx-parquet: not a HEALPix-ordered GeoParquet (no " + HPX_META_KEY + ")");
		const meta = JSON.parse(mv) as HpxParquetMeta;
		if (meta?.version !== 1 || !Array.isArray(meta.levels)) throw new Error("hpx-parquet: bad " + HPX_META_KEY);
		let geomCol = pq.geometry?.name ?? "geometry", intPrec: number | null = null;
		try { const v = pq.keyValue["geopbf:geom_int"]; if (v) { const j = JSON.parse(v); if (j?.version === 1 && pq.columns.some(c => c.name === j.column && !c.unsupported)) { geomCol = j.column; intPrec = +j.precision; } } } catch { /* WKB で読む */ }
		const drop = new Set([pq.geometry?.name ?? "geometry", meta.key, meta.level, "geom_int", "geom_hpx", geomCol]);
		const propCols = pq.columns.filter(c => !c.unsupported && !drop.has(c.name) && !SKIP.has(c.name) && c.path.length === 1).map(c => c.name);
		const faces = new Set<number>();
		for (const rg of pq.rowGroups) { const s = rg.stats[meta.key]; if (s && typeof s.min === "number" && typeof s.max === "number") for (let f = Math.floor(s.min / 4 ** meta.keyOrder); f <= Math.floor(s.max / 4 ** meta.keyOrder); f++) faces.add(f); }
		const index: HpxVtIndex = { minOrder: order, maxOrder: order, extent, layers: [layer], faces: [...faces].sort((a, b) => a - b).map(face => ({ face, file: "", tiles: 0, bytes: 0 })), ...(meta.lat === "authalic" ? { lat: "authalic" } : {}), source: url };
		return { pq, meta, index, geomCol, intPrec, propCols };
	})().catch(e => { opened = null; throw e; });

	const cache = new Map<number, Promise<RG>>();
	const group = (g: number): Promise<RG> => {
		let p = cache.get(g);
		if (p) { cache.delete(g); cache.set(g, p); return p; }
		p = (async () => {
			const { pq, meta, geomCol, propCols } = await open();
			const m = await pq.readRowGroup(g, { columns: [meta.key, geomCol, ...propCols] });
			const k = m.get(meta.key) ?? [], key = new Float64Array(k.length);
			for (let i = 0; i < k.length; i++) key[i] = k[i] == null ? -1 : Number(k[i]);
			const props: Record<string, unknown[]> = {};
			for (const c of propCols) { const v = m.get(c); if (v) props[c] = v as unknown[]; }
			return { key, geom: (m.get(geomCol) ?? []) as (Uint8Array | null)[], props };
		})();
		p.catch(() => cache.delete(g));
		cache.set(g, p);
		while (cache.size > cap) cache.delete(cache.keys().next().value!);
		return p;
	};

	// 1 行 → タイルの刻みの図形（y 上向き＝iy の向き・輪は閉じの点つき・外周は正の面積・穴は負）
	const cell = { face: 0, ix: 0, iy: 0 }, f2 = [0, 0];
	const toTile = (rows: { g: RG; r: number }[], tOrder: number, npix: number, intPrec: number | null, latMode: "authalic" | "geodetic"): DecodedFeature[] => {
		cellOf(tOrder, npix, cell);
		const N = 2 ** tOrder, face = cell.face, ix = cell.ix, iy = cell.iy;
		const put = (lon: number, lat: number, out: number[]) => { hpxToFace(face, lon, lat, latMode, f2); out.push(Math.round((f2[0] * N - ix) * extent), Math.round((f2[1] * N - iy) * extent)); };
		const feats: DecodedFeature[] = [];
		for (const { g, r } of rows) {
			const u = g.geom[r]; if (!u) continue;
			const coords: number[] = [], ends: number[] = [];
			let type: DecodedGeomType | undefined, part: number[] = [], kind = 0;
			const closePart = () => {
				if (!part.length) return;
				if (kind >= 2) {   // 輪：向きを揃えて閉じる
					let a = 0; const n = part.length / 2;
					for (let j = 0; j < n; j++) { const k = (j + 1) % n; a += part[2 * j] * part[2 * k + 1] - part[2 * k] * part[2 * j + 1]; }
					if (n < 3 || a === 0) { part = []; return; }
					if ((kind === 2) !== (a > 0)) { const rv: number[] = []; for (let j = n - 1; j >= 0; j--) rv.push(part[2 * j], part[2 * j + 1]); part = rv; }
					part.push(part[0], part[1]);
				}
				for (const v of part) coords.push(v);
				ends.push(coords.length); part = [];
			};
			if (intPrec != null) {
				const sc = 10 ** -intPrec;
				decodeIntGeom(u, r, 1, {
					beginFeature() {}, endFeature() {},
					point(x, y) { type ??= "Point"; put(x * sc, y * sc, part); kind = 0; closePart(); },
					beginPart(k) { kind = k; type = k >= 2 ? "Polygon" : (type ?? "LineString"); part = []; },
					vertex(x, y) { put(x * sc, y * sc, part); },
					endPart() { closePart(); },
				});
			} else {
				const gj = parseWkb(u, { vertices: 0 } as never) as unknown as { type: string; coordinates: unknown };
				const walk = (t: string, c: unknown): void => {
					if (t === "Point") { type ??= "Point"; put((c as number[])[0], (c as number[])[1], part); kind = 0; closePart(); }
					else if (t === "MultiPoint") for (const p of c as number[][]) walk("Point", p);
					else if (t === "LineString") { type = type === "Polygon" ? type : "LineString"; kind = 1; for (const p of c as number[][]) put(p[0], p[1], part); closePart(); }
					else if (t === "MultiLineString") for (const l of c as number[][][]) walk("LineString", l);
					else if (t === "Polygon") { type = "Polygon"; (c as number[][][]).forEach((ring, i) => { kind = i ? 3 : 2; const n = ring.length - (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? 1 : 0); for (let j = 0; j < n; j++) put(ring[j][0], ring[j][1], part); closePart(); }); }
					else if (t === "MultiPolygon") for (const p of c as number[][][][]) walk("Polygon", p);
					else if (t === "GeometryCollection") for (const x of (gj as unknown as { geometries: { type: string; coordinates: unknown }[] }).geometries ?? []) walk(x.type, x.coordinates);
				};
				walk(gj.type, gj.coordinates);
			}
			if (!coords.length || !type) continue;
			const props: Record<string, unknown> = {};
			for (const c in g.props) { const v = g.props[c][r]; if (v != null) props[c] = typeof v === "bigint" ? Number(v) : v; }
			feats.push({ type, props, geom: { coords: Int32Array.from(coords), ends }, id: undefined });
		}
		return feats;
	};

	const tile = async (tOrder: number, npix: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<TileData> => {
		if (tOrder !== order) return { __empty: true };
		if (need && !need.has(layer)) return { __empty: true };
		const { pq, meta, intPrec } = await open();
		const [a, z] = hpxTileKeys(tOrder, npix);
		const hits: number[] = [];
		for (const L of meta.levels) for (let g = L.rowGroups[0]; g < L.rowGroups[1]; g++) { const s = pq.rowGroups[g].stats[meta.key]; if (s && (s.min as number) <= z && (s.max as number) >= a) hits.push(g); }
		if (!hits.length) return { __empty: true };
		const groups = await Promise.all(hits.map(group));
		if (signal?.aborted) throw new DOMException("aborted", "AbortError");
		const rows: { g: RG; r: number }[] = [];
		for (const g of groups) for (let r = 0; r < g.key.length; r++) { const k = g.key[r]; if (k >= a && k <= z) rows.push({ g, r }); }
		if (!rows.length) return { __empty: true };
		const features = toTile(rows, tOrder, npix, intPrec, meta.lat === "geodetic" ? "geodetic" : "authalic");
		return features.length ? { [layer]: { extent, features } } : { __empty: true };
	};
	return {
		index: async () => (await open()).index,
		raw: async () => null,
		tile,
		nearest: async (o2: number, npix: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<HpxVtTile | null> => {
			if (o2 < order) return null;
			const up = o2 - order, anc = Math.floor(npix / 4 ** up), data = await tile(order, anc, signal, need);
			return (data as { __empty?: true }).__empty ? null : { order, npix: anc, up, data };
		},
		layerNames: async () => [layer],
	};
}
