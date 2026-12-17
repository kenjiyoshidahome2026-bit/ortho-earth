// sources/geoparquet.js ── GeoParquet → 列チャンク（#90・作り方その 1）。row group＝チャンク。
// 読みは geopbf/parquet（自前の Parquet 読み・footer → 統計での絞り込み → 列チャンクだけ Range）。旧 gadgets/parquet-worker.js の
// 「WKB → GeoPBF 断片の組み立て → main で gint」を「WKB → フラットな幾何」に替えた＝GeoPBF の組み立ても gint の符号化も消えた。
// 点だけのファイルは bbox 覆域列（＝点の座標）から直に（WKB を解かない）。zstd の列は fzstd を当たった時だけ注入。
import { openParquet, setZstdDecoder } from "geopbf/parquet";
import { flatBuilder, addWkb } from "../flat.ts";
import { hpxCoverBbox, hpxRanges, hpxLevelDeg, HPX_META_KEY } from "geopbf/hpx";
import type { HpxParquetMeta } from "geopbf/hpx";
import { decodeIntGeom } from "geopbf/geomint";
import { shareStats } from "../share.ts";
import type { Flat } from "../flat.ts";
import type { Bbox } from "../../../globe.d.ts";
import type { ColumnarColumns, ColumnarMeta, ColumnarReader, ColumnarSourceDef } from "./registry.ts";

/** GeoParquet の crs（PROJJSON の読む分） */
type Crs = { id?: { authority: string; code: string | number }; name?: string };
type ParquetInput = Parameters<typeof openParquet>[0];
type ParquetColumnInfo = Awaited<ReturnType<typeof openParquet>>["columns"][number];

setZstdDecoder(async u8 => (await import("fzstd")).decompress(u8));

const numeric = (c: ParquetColumnInfo) => !c.unsupported && (c.type === 1 || c.type === 2 || c.type === 4 || c.type === 5) && !(c.logical && (c.logical as { kind?: string }).kind === "TIMESTAMP") && c.logical !== "DATE";
const PAR1 = (h: Uint8Array) => h.length >= 4 && h[0] === 0x50 && h[1] === 0x41 && h[2] === 0x52 && h[3] === 0x31;

export const GEOPARQUET_SOURCE: ColumnarSourceDef = {
	name: "geoparquet",
	test: ({ name, head }) => /\.(geo)?parquet$/i.test(name || "") || PAR1(head),
	async open(src, { name = "" } = {}) {
		const pq = await openParquet(src as ParquetInput);
		const g = pq.geometry;
		if (!g) throw new Error("Not a GeoParquet file (no geo metadata)");
		if (g.encoding !== "WKB") throw new Error(`Only WKB geometry is supported (${g.encoding})`);
		const crs = g.crs === undefined ? "CRS84(default)" : g.crs === null ? "CRS84" : ((g.crs as Crs).id ? `${(g.crs as Crs).id!.authority}:${(g.crs as Crs).id!.code}` : (g.crs as Crs).name || "?");
		if (!/CRS84|4326/.test(crs)) throw new Error(`GeoParquet: CRS is not lon/lat (${crs})`);
		const cov = g.covering, covNames = new Set(cov ? Object.values(cov) : []);
		const columns = pq.columns.map(c => ({ name: c.name, type: c.type, logical: c.logical, unsupported: c.unsupported, numeric: numeric(c) && c.name !== g.name && !covNames.has(c.name) }));
		const range: Record<string, [number, number]> = {};
		for (const c of columns) if (c.numeric) { let lo = Infinity, hi = -Infinity; for (const rg of pq.rowGroups) { const s = rg.stats[c.name]; if (!s) continue; if (typeof s.min === "number" && s.min < lo) lo = s.min; if (typeof s.max === "number" && s.max > hi) hi = s.max; } if (lo <= hi) range[c.name] = [lo, hi]; }
		// 試し読み＝最初の row group の描くのに要る列 1 本（読めない＝圧縮が解けない等を理由つきで断る・旧 parquet-worker と同じ）
		if (pq.rowGroups.length) {
			const probeCol = cov?.xmin || g.name;
			const pm = await pq.readRowGroup(0, { columns: [probeCol] });
			if (pm.get(probeCol) == null) { const why = pq.columns.find(c => c.name === probeCol)?.unsupported || "unreadable"; throw new Error(/zstd/i.test(why) ? `zstd: ${why}` : `column "${probeCol}" ${why}`); }
		}
		const chunks = pq.rowGroups.map(rg => {
			const s = rg.stats, ok = cov && s[cov.xmin] && s[cov.ymin] && s[cov.xmax] && s[cov.ymax] && [s[cov.xmin].min, s[cov.ymin].min, s[cov.xmax].max, s[cov.ymax].max].every(v => typeof v === "number");
			return { bbox: ok ? [s[cov!.xmin].min, s[cov!.ymin].min, s[cov!.xmax].max, s[cov!.ymax].max] as Bbox : null, rows: rg.numRows, bytes: rg.bytes };
		});
		const pointOnly = g.types.length > 0 && g.types.every(x => x === "Point"), multiPt = g.types.some(x => x !== "Point");
		const meta: ColumnarMeta = { name: pq.keyValue["geopbf:name"] ?? name, rows: pq.numRows, chunks, columns: columns.map(c => ({ name: c.name, numeric: c.numeric })), range, bbox: g.bbox && g.bbox.length === 4 ? g.bbox as Bbox : null, types: g.types, crs, precision: pq.keyValue["geopbf:precision"] ? +pq.keyValue["geopbf:precision"]! : null, size: pq.source.size, etag: pq.source.etag, wholeFile: pq.source.wholeFile, kind: "geoparquet", share: null };
		const attrsCache = new Map<number, Record<string, unknown[]>>();
		// 描く用の整数の幾何（geopbf の toGeoParquet intGeometry・2026-12-17）＝あれば WKB の代わりに読む（読む量は WKB の 3 割前後）
		let intG: { column: string; precision: number } | null = null;
		try { const v = pq.keyValue["geopbf:geom_int"]; if (v) { const j = JSON.parse(v); if (j?.version === 1 && pq.columns.some(c => c.name === j.column && !c.unsupported)) intG = { column: j.column, precision: +j.precision }; } } catch { /* 目録が壊れている＝WKB で読む */ }
		// HEALPix の番号順（toGeoParquet order "healpix"）＝行のまとまりを番号の列の統計で選ぶ（段ごとに視野をその段のセル幅だけ広げる）
		let hpx: HpxParquetMeta | null = null;
		try { const v = pq.keyValue[HPX_META_KEY]; if (v) { const j = JSON.parse(v) as HpxParquetMeta; if (j?.version === 1 && Array.isArray(j.levels)) hpx = j; } } catch { /* 無視＝bbox の統計で選ぶ */ }
		meta.kind = hpx ? "geoparquet-hpx" : "geoparquet";
		const D2R = Math.PI / 180;
		const selectHpx = (bbox: readonly number[], H: HpxParquetMeta): number[] | null => {
			const [w, s0, e, n] = bbox;
			if (!(e > w) || e - w > 90 || n - s0 > 90) return null;   // 経度 ±180 またぎ・広すぎ＝bbox の統計へ
			const cl = Math.cos(Math.min(85, Math.max(Math.abs(s0), Math.abs(n))) * D2R), out: number[] = [];
			for (const L of H.levels) {
				const m = hpxLevelDeg(L.level), mx = m / cl, eb = [w - mx, s0 - m, e + mx, n + m];
				const co = Math.max(0, Math.min(L.level, Math.floor(Math.log2(hpxLevelDeg(0) / ((eb[3] - eb[1]) / 16)))));
				let ranges: [number, number][];
				try { ranges = hpxRanges(hpxCoverBbox(eb, co, H.lat), co); } catch { ranges = [[0, Number.MAX_SAFE_INTEGER]]; }
				for (let gi = L.rowGroups[0]; gi < L.rowGroups[1]; gi++) {
					const st = pq.rowGroups[gi]?.stats[H.key]; const lo = st?.min, hi = st?.max;
					if (typeof lo !== "number" || typeof hi !== "number") { out.push(gi); continue; }
					let a = 0, b = ranges.length;   // 二分探索＝hi 以下で始まる最後の範囲
					while (a < b) { const mid = (a + b) >> 1; if (ranges[mid][0] <= hi) a = mid + 1; else b = mid; }
					if (a > 0 && ranges[a - 1][1] >= lo) out.push(gi);
				}
			}
			return out;
		};
		let flat0: Flat | null = null;
		const reader: ColumnarReader & { readGeometry(gi: number): Promise<Flat> } = {
			meta,
			select(bbox) { return (hpx && bbox ? selectHpx(bbox, hpx) : null) ?? pq.select({ bbox }).groups; },
			async readGeometry(gi) {
				if (gi === 0 && flat0) { const f = flat0; flat0 = null; return f; }
				const fb = flatBuilder(4096);
				if (pointOnly && cov && !multiPt) {   // 点の bbox＝座標そのもの＝WKB を解かない
					const m = await pq.readRowGroup(gi, { columns: [cov.xmin, cov.ymin] }), x = m.get(cov.xmin), y = m.get(cov.ymin);
					if (!x || !y) throw new Error(`row group ${gi}: bbox columns unreadable`);
					for (let i = 0; i < x.length; i++) { if (typeof x[i] !== "number" || typeof y[i] !== "number") continue; fb.beginFeature(i, 0); fb.point(x[i] as number, y[i] as number); fb.endFeature(); }
					return fb.finish();
				}
				if (intG) {
					const m = await pq.readRowGroup(gi, { columns: [intG.column] }), iv = m.get(intG.column);
					if (!iv) throw new Error(`row group ${gi}: ${intG.column} unreadable`);
					const sc = 10 ** -intG.precision;
					for (let i = 0; i < iv.length; i++) if (iv[i]) decodeIntGeom(iv[i] as Uint8Array, i, sc, fb);
					return fb.finish();
				}
				const m = await pq.readRowGroup(gi, { columns: [g.name] }), wk = m.get(g.name);
				if (!wk) throw new Error(`row group ${gi}: geometry column unreadable`);
				for (let i = 0; i < wk.length; i++) if (wk[i]) addWkb(fb, i, wk[i] as Uint8Array);
				return fb.finish();
			},
			async readColumns(gi, names, rows) {   // rows＝チャンク順 → row group 内の行（幾何なしの行は飛んでいる）＝戻りはチャンク順に揃える
				const want = names.filter(nm => columns.some(c => c.name === nm && !c.unsupported));
				const out: ColumnarColumns = {};
				if (!want.length) return out;
				const m = await pq.readRowGroup(gi, { columns: want });
				for (const nm of want) { const v = m.get(nm); if (!v) continue; if (!rows) { out[nm] = v; continue; } const a = new Array(rows.length); for (let j = 0; j < rows.length; j++) a[j] = v[rows[j]]; out[nm] = a; }
				return out;
			},
			async readProps(gi, row) {   // row＝row group 内の行（flat.rows[f]）
				let a = attrsCache.get(gi);
				if (!a) {
					const names = columns.filter(c => c.name !== g.name && c.name !== intG?.column && c.name !== hpx?.key && c.name !== hpx?.level && !c.unsupported && !covNames.has(c.name)).map(c => c.name);
					const m = await pq.readRowGroup(gi, { columns: names });
					a = {} as Record<string, unknown[]>; for (const nm of names) { const v = m.get(nm); if (v) a[nm] = v; }
					attrsCache.set(gi, a);
				}
				const o: Record<string, unknown> = {}; for (const k of Object.keys(a)) { const v = a[k][row]; if (v !== null && v !== undefined) o[k] = v; }
				return o;
			},
			range: nm => range[nm] ?? null,
			metrics: () => pq.source.metrics ?? null,
			close() { attrsCache.clear(); },
		};
		if (chunks.length && !pointOnly) { flat0 = await reader.readGeometry(0); meta.share = shareStats(flat0); }   // 共有の物差し（振り分けの規則が見る）＝row group 0 を標本に（読んだ分は最初の readGeometry(0) で使う）
		return reader;
	},
};
