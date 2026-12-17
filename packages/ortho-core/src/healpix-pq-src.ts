// HEALPix の番号順の GeoParquet（geopbf の toGeoParquet order "healpix"）を、EqualTiles のベクタの束と同じ読み口（HpxVtSource）で読む（2026-12-17・Kenji「基図レイヤーに埋め込むような層は HEALPix の方がいいのでは？」）。
// 基図の流れ（healpix-vt-flow・tile worker・共有の取り出し）に「足しの束」として乗る＝タイルの選び方・取る順・捨て方・組み立て・描き方は基図と全く同じ。
// 1 枚のタイル（order, npix）＝そのタイルの番号の範囲 [a, z]（Norder 24 の鍵の連続した範囲）に代表点が入る行。大きさの段ごとに番号順なので、段ごとに 1 つの範囲を行のまとまりの統計で引く。
// 地物は切らない（建物の束と同じ「代表点のタイルに丸ごと」）。座標はそのタイルの刻み（extent）のまま、タイルの外へもはみ出す（面の座標の続き）。
// 目録：横に <url>.hpxidx（geopbf の buildHpxIdx）があればそれだけを読む（footer を読まない＝全球の束でも開くのは数 KB）。無ければ footer。
// 幾何は描く用の整数の列（geopbf:geom_int）があればそれを、無ければ WKB を読む。属性は幾何と番号の列以外を全部（BigInt は数へ）。
import { openParquet, setZstdDecoder } from "geopbf/parquet";
import { hpxTileKeys, hpxToFace, HPX_META_KEY, type HpxParquetMeta } from "geopbf/hpx";
import { decodeIntGeom } from "geopbf/geomint";
import { parseWkb } from "geopbf/wkb";
import { readHpxIdxHeader, decodeHpxIdxLeaf, decodeHpxIdxChunk, type HpxIdxGroup } from "geopbf/hpxidx";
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
	/** 横の目録（.hpxidx）を探さず footer で読む（比べる時） */
	footer?: boolean;
}
interface RG { key: Float64Array; geom: (Uint8Array | null)[]; props: Record<string, unknown[]>; }
type ParquetFile = Awaited<ReturnType<typeof openParquet>>;
const SKIP = new Set(["bbox", "xmin", "ymin", "xmax", "ymax"]);

export function createHpxParquetSource(url0: string, o: HpxParquetSourceOptions = {}): HpxVtSource {
	const url = url0.replace(/\/(?=[?#]|$)/, "");
	const layer = o.layer ?? "buildings", order = o.order ?? 12, extent = o.extent ?? 4096, cap = o.cacheGroups ?? 48;
	// 読み方は 2 通り（どちらも「番号の範囲 [a, z] に触れる行のまとまり」を返す）：
	//   ・横に描く用の小さな目録（<url>.hpxidx・geopbf の buildHpxIdx）があれば、それだけを読む＝footer を読まない（全球で footer は数十〜数百 MB）。属性は目録の列（height など）だけ
	//   ・無ければ footer を読み、行のまとまりの統計で選ぶ（東京の 1 本程度まで）
	interface Back { index: HpxVtIndex; intPrec: number | null; lat: "authalic" | "geodetic"; groups(a: number, z: number): Promise<RG[]> }
	const cache = new Map<string, Promise<RG>>();
	const remember = (k: string, make: () => Promise<RG>): Promise<RG> => {
		let p = cache.get(k);
		if (p) { cache.delete(k); cache.set(k, p); return p; }
		p = make(); p.catch(() => cache.delete(k)); cache.set(k, p);
		while (cache.size > cap) cache.delete(cache.keys().next().value!);
		return p;
	};
	const facesOf = (ranges: [number, number][], keyOrder: number) => { const f = new Set<number>(); for (const [lo, hi] of ranges) for (let x = Math.floor(lo / 4 ** keyOrder); x <= Math.floor(hi / 4 ** keyOrder); x++) f.add(x); return [...f].sort((p, q) => p - q).map(face => ({ face, file: "", tiles: 0, bytes: 0 })); };
	const indexOf = (faces: HpxVtIndex["faces"], lat: string, extra: object): HpxVtIndex => ({ minOrder: order, maxOrder: order, extent, layers: [layer], faces, ...(lat === "authalic" ? { lat: "authalic" } : {}), source: url, ...extra });
	const range = async (from: number, len: number): Promise<Uint8Array> => {
		const r = await fetch(url + "", { headers: { Range: `bytes=${from}-${from + len - 1}` } });
		if (r.status !== 206 && !(r.status === 200 && from === 0)) throw new Error(`hpx-parquet: HTTP ${r.status} for a range`);
		const u = new Uint8Array(await r.arrayBuffer());
		return r.status === 200 ? u.subarray(from, from + len) : u;
	};
	const fromIdx = async (): Promise<Back | null> => {
		let r: Response;
		try { r = await fetch(url + ".hpxidx", { headers: { Range: "bytes=0-65535" } }); } catch { return null; }
		if (r.status !== 200 && r.status !== 206) return null;
		let head = new Uint8Array(await r.arrayBuffer());
		if (head.length < 4 || String.fromCharCode(head[0], head[1], head[2], head[3]) !== "HPXI") return null;
		let h = readHpxIdxHeader(head);
		if ("need" in h) { const r2 = await fetch(url + ".hpxidx", { headers: { Range: `bytes=0-${h.need - 1}` } }); head = new Uint8Array(await r2.arrayBuffer()); h = readHpxIdxHeader(head); if ("need" in h) throw new Error("hpx-parquet: short .hpxidx"); }
		// 頭の 1 回で末尾まで来ていれば（200・または 64 KB の範囲より短い＝ファイルの終わり）葉も手元にある＝取り直さない
		const total = Number(/\/(\d+)$/.exec(r.headers.get("content-range") ?? "")?.[1] ?? NaN);
		const { header: H, bodyStart } = h, whole = r.status === 200 || head.length < 65536 || head.length >= total ? head : null;
		const leaves = new Map<number, Promise<HpxIdxGroup[]>>();
		const leaf = (i: number): Promise<HpxIdxGroup[]> => {
			let p = leaves.get(i);
			if (!p) {
				const b = H.blocks[i], at = bodyStart + b[3];
				p = (whole && whole.length >= at + b[4] ? Promise.resolve(whole.subarray(at, at + b[4])) : fetch(url + ".hpxidx", { headers: { Range: `bytes=${at}-${at + b[4] - 1}` } }).then(async x => { if (x.status !== 206 && x.status !== 200) throw new Error(`hpx-parquet: .hpxidx HTTP ${x.status}`); const u = new Uint8Array(await x.arrayBuffer()); return x.status === 200 ? u.subarray(at, at + b[4]) : u; }))
					.then(u => decodeHpxIdxLeaf(u, b, H.columns.length));
				p.catch(() => leaves.delete(i)); leaves.set(i, p);
			}
			return p;
		};
		const kCol = H.columns.findIndex(c => c.name === H.key), gCol = H.geom ? H.columns.findIndex(c => c.name === H.geom!.column) : -1;
		if (kCol < 0 || gCol < 0) throw new Error("hpx-parquet: .hpxidx lacks the key or geometry column");
		const pCols = H.columns.map((c, k) => k).filter(k => k !== kCol && k !== gCol);
		const readGroup = (g: HpxIdxGroup) => remember("i" + g.chunks[0][0], async () => {
			// 近いチャンク（間 64 KB 未満）は 1 本の要求に
			const order0 = g.chunks.map((c, k) => k).sort((p, q) => g.chunks[p][0] - g.chunks[q][0]);
			const bufs: Uint8Array[] = new Array(g.chunks.length);
			for (let i = 0; i < order0.length;) {
				let j = i, end = g.chunks[order0[i]][0] + g.chunks[order0[i]][1];
				while (j + 1 < order0.length && g.chunks[order0[j + 1]][0] - end < 65536) { j++; end = Math.max(end, g.chunks[order0[j]][0] + g.chunks[order0[j]][1]); }
				const from = g.chunks[order0[i]][0], u = await range(from, end - from);
				for (let k = i; k <= j; k++) { const c = g.chunks[order0[k]]; bufs[order0[k]] = u.subarray(c[0] - from, c[0] - from + c[1]); }
				i = j + 1;
			}
			const vals = await Promise.all(H.columns.map((c, k) => decodeHpxIdxChunk(bufs[k], c, g.chunks[k], g.rows)));
			const kv = vals[kCol], key = new Float64Array(g.rows);
			for (let i = 0; i < g.rows; i++) key[i] = kv[i] == null ? -1 : Number(kv[i]);
			const props: Record<string, unknown[]> = {}; for (const k of pCols) props[H.columns[k].name] = vals[k];
			return { key, geom: vals[gCol] as (Uint8Array | null)[], props };
		});
		return {
			index: indexOf(facesOf(H.blocks.map(b => [b[1], b[2]]), H.keyOrder), H.lat, {}),
			intPrec: H.geom!.encoding === "int" ? H.geom!.precision ?? 7 : null, lat: H.lat === "geodetic" ? "geodetic" : "authalic",
			async groups(a, z) {
				const hit: Promise<HpxIdxGroup[]>[] = [];
				H.blocks.forEach((b, i) => { if (b[1] <= z && b[2] >= a) hit.push(leaf(i)); });
				const gs = (await Promise.all(hit)).flat().filter(g => g.kmin <= z && g.kmax >= a);
				return Promise.all(gs.map(readGroup));
			},
		};
	};
	const fromFooter = async (): Promise<Back> => {
		const pq: ParquetFile = await openParquet(url);
		const mv = pq.keyValue[HPX_META_KEY];
		if (!mv) throw new Error("hpx-parquet: not a HEALPix-ordered GeoParquet (no " + HPX_META_KEY + ")");
		const meta = JSON.parse(mv) as HpxParquetMeta;
		if (meta?.version !== 1 || !Array.isArray(meta.levels)) throw new Error("hpx-parquet: bad " + HPX_META_KEY);
		let geomCol = pq.geometry?.name ?? "geometry", intPrec: number | null = null;
		try { const v = pq.keyValue["geopbf:geom_int"]; if (v) { const j = JSON.parse(v); if (j?.version === 1 && pq.columns.some(c => c.name === j.column && !c.unsupported)) { geomCol = j.column; intPrec = +j.precision; } } } catch { /* WKB で読む */ }
		const drop = new Set([pq.geometry?.name ?? "geometry", meta.key, meta.level, "geom_int", "geom_hpx", geomCol]);
		const propCols = pq.columns.filter(c => !c.unsupported && !drop.has(c.name) && !SKIP.has(c.name) && c.path.length === 1).map(c => c.name);
		const ranges: [number, number][] = [];
		for (const rg of pq.rowGroups) { const st = rg.stats[meta.key]; if (st && typeof st.min === "number" && typeof st.max === "number" && st.min >= 0) ranges.push([st.min, st.max]); }
		const readGroup = (g: number) => remember("f" + g, async () => {
			const m = await pq.readRowGroup(g, { columns: [meta.key, geomCol, ...propCols] });
			const k = m.get(meta.key) ?? [], key = new Float64Array(k.length);
			for (let i = 0; i < k.length; i++) key[i] = k[i] == null ? -1 : Number(k[i]);
			const props: Record<string, unknown[]> = {};
			for (const c of propCols) { const v = m.get(c); if (v) props[c] = v as unknown[]; }
			return { key, geom: (m.get(geomCol) ?? []) as (Uint8Array | null)[], props };
		});
		return {
			index: indexOf(facesOf(ranges, meta.keyOrder), meta.lat, {}), intPrec, lat: meta.lat === "geodetic" ? "geodetic" : "authalic",
			async groups(a, z) {
				const hits: number[] = [];
				for (const L of meta.levels) for (let g = L.rowGroups[0]; g < L.rowGroups[1]; g++) { const st = pq.rowGroups[g].stats[meta.key]; if (st && (st.min as number) <= z && (st.max as number) >= a) hits.push(g); }
				return Promise.all(hits.map(readGroup));
			},
		};
	};
	let opened: Promise<Back> | null = null;
	const open = () => opened ??= (async () => { ensureZstd(); return o.footer ? fromFooter() : (await fromIdx()) ?? fromFooter(); })().catch(e => { opened = null; throw e; });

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
		const B = await open();
		const [a, z] = hpxTileKeys(tOrder, npix);
		const groups = await B.groups(a, z);
		if (signal?.aborted) throw new DOMException("aborted", "AbortError");
		const rows: { g: RG; r: number }[] = [];
		for (const g of groups) for (let r = 0; r < g.key.length; r++) { const k = g.key[r]; if (k >= a && k <= z) rows.push({ g, r }); }
		if (!rows.length) return { __empty: true };
		const features = toTile(rows, tOrder, npix, B.intPrec, B.lat);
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
