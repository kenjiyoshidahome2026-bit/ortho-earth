#!/usr/bin/env node
// t-parquet-hpx: toGeoParquet の order:"healpix"（HEALPix 番号の列・大きさの段・セル境の行のまとまり）と描く用の整数の列（geom_int・geom_hpx）。
//   外部の読み手 hyparquet で読み戻す・geom_int を解いて元の座標と一致・hpx 列が番号順・目録の段と行のまとまりが合う。
globalThis.ImageData ??= class ImageData { };
import zlib from "node:zlib";
import { parquetMetadata, parquetReadObjects } from "hyparquet";
import { GeoPBFBase } from "../src/pbf-base.ts";
import { toGeoParquet } from "../src/convert/geoparquet.ts";
import { decodeIntGeom } from "../src/convert/geomint.ts";
import { hpxNest, hpxToFace, hpxKeyTile, hpxCoverBbox, hpxRanges, HPX_META_KEY } from "../src/convert/hpx.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
const ab = (u8) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
const compressors = { ZSTD: (i) => new Uint8Array(zlib.zstdDecompressSync(i)), GZIP: (i) => new Uint8Array(zlib.gunzipSync(i)) };

// 東京あたりに小さな四角を 3000 個（決まった乱数）＋大きな面 1 つ＋線・点・穴あき・空
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const sq = (x0, y0, w) => [[x0, y0], [x0 + w, y0], [x0 + w, y0 + w], [x0, y0 + w], [x0, y0]];
const feats = [];
for (let i = 0; i < 3000; i++) feats.push({ type: "Feature", properties: { i }, geometry: { type: "Polygon", coordinates: [sq(139.5 + rnd() * 0.4, 35.5 + rnd() * 0.3, 0.0001 + rnd() * 0.0003)] } });
feats.push({ type: "Feature", properties: { i: 3000 }, geometry: { type: "Polygon", coordinates: [sq(139, 35, 1), sq(139.2, 35.2, 0.1)] } });
feats.push({ type: "Feature", properties: { i: 3001 }, geometry: { type: "LineString", coordinates: [[139.6, 35.6], [139.61, 35.62], [139.63, 35.6]] } });
feats.push({ type: "Feature", properties: { i: 3002 }, geometry: { type: "Point", coordinates: [139.767125, 35.681236] } });
feats.push({ type: "Feature", properties: { i: 3003 }, geometry: { type: "MultiPolygon", coordinates: [[sq(-0.001, 51.5, 0.002)], [sq(0.01, 51.5, 0.001)]] } });
const pbf = await new GeoPBFBase({ name: "hpx", precision: 7, worker: false }).set(structuredClone({ type: "FeatureCollection", features: feats }));
const P = pbf.precision(), D = 10 ** P;

const r = await toGeoParquet(pbf, { gpu: false, order: "healpix", healpix: { rows: 500 }, intGeometry: true, hpxGeometry: { bits: 29 }, codec: "zstd" });
const u8 = r.buffer, md = parquetMetadata(ab(u8));
const kv = Object.fromEntries((md.key_value_metadata ?? []).map(e => [e.key, e.value]));
const meta = JSON.parse(kv[HPX_META_KEY]);
ok(meta.version === 1 && meta.key === "hpx" && meta.level === "hpx_level" && meta.keyOrder === 24 && meta.lat === "authalic", "目録 equaltiles:hpx");
ok(JSON.parse(kv["geopbf:geom_int"]).precision === P, "geopbf:geom_int の精度＝GeoPBF の精度");
ok(JSON.parse(kv["geopbf:geom_hpx"]).bits === 29, "geopbf:geom_hpx の bits");
const rows = (await parquetReadObjects({ file: ab(u8), compressors, columns: ["i", "hpx", "hpx_level", "geom_int", "geom_hpx"], utf8: false })).map(x => ({ ...x, i: Number(x.i) }));
ok(rows.length === feats.length, `行数 ${rows.length}`);
// 段の順→番号の順
let sorted = true;
for (let k = 1; k < rows.length; k++) { const a = rows[k - 1], b = rows[k]; if (Number(a.hpx_level) > Number(b.hpx_level) || (a.hpx_level === b.hpx_level && Number(a.hpx) > Number(b.hpx))) sorted = false; }
ok(sorted, "行は大きさの段→HEALPix 番号の順");
ok(Number(rows.find(x => x.i === 3000).hpx_level) < Number(rows.find(x => x.i === 0).hpx_level), "大きな面は粗い段");
// 行のまとまりは目録の段の範囲に収まる・セルの境でだけ切る
let rg0 = 0, rowAt = 0, okLv = true;
for (const L of meta.levels) { if (L.rowGroups[0] !== rg0) okLv = false; let n = 0; for (let g = L.rowGroups[0]; g < L.rowGroups[1]; g++) n += Number(md.row_groups[g].num_rows); if (n !== L.rows) okLv = false; rg0 = L.rowGroups[1]; rowAt += n; }
ok(okLv && rg0 === md.row_groups.length && rowAt === rows.length, "目録の段と行のまとまりが合う");
ok(md.row_groups.length > 2, `行のまとまり ${md.row_groups.length}`);
// 代表点の番号（四角＝中心）
const c0 = feats[rows[5].i].geometry.coordinates[0];
const cx = (c0[0][0] + c0[1][0]) / 2, cy = (c0[0][1] + c0[2][1]) / 2;
ok(Math.abs(Number(rows[5].hpx) - hpxNest(cx, cy, 24)) < 4 ** 6, "hpx＝代表点の番号（Norder 24）");
// geom_int を解いて元と一致
const collect = (u, sc, face) => { const pts = []; const s = { beginFeature() {}, endFeature() {}, beginPart() {}, endPart() {}, point(x, y) { pts.push([x * sc, y * sc]); }, vertex(x, y) { pts.push([x * sc, y * sc]); } }; decodeIntGeom(u, 0, sc, { ...s, point(x, y) { pts.push([x, y]); }, vertex(x, y) { pts.push([x, y]); } }); return pts; };
let maxE = 0, maxH = 0, nv = 0;
for (const row of rows) {
	const g = feats[row.i].geometry, src = (g.type === "Point" ? [[g.coordinates]] : g.type === "LineString" ? [g.coordinates] : g.type === "Polygon" ? g.coordinates.map(r => r.slice(0, -1)) : g.coordinates.flatMap(p => p.map(r => r.slice(0, -1)))).flat();
	const a = collect(row.geom_int, 1 / D);
	if (a.length !== src.length) { ok(false, `頂点数 ${row.i}`); continue; }
	const face = row.geom_hpx[0], h = collect(row.geom_hpx.subarray(1), 2 ** -29);
	// 環の向きは GeoPBF が揃える（頂点の順が元と違うことがある）＝並べ替えて比べる
	const so = (q) => q.slice().sort((u, v) => u[0] - v[0] || u[1] - v[1]);
	src.splice(0, src.length, ...so(src)); a.splice(0, a.length, ...so(a));
	const hs = h.map((q, k) => [q, k]);
	const idx = so(collect(row.geom_int, 1 / D).map((q, k) => [q[0], q[1], k])).map(q => q[2]);   // a と同じ並べ替え
	h.splice(0, h.length, ...idx.map(k => hs[k][0]));
	for (let k = 0; k < src.length; k++) {
		maxE = Math.max(maxE, Math.abs(a[k][0] - src[k][0]), Math.abs(a[k][1] - src[k][1]));
		const f = hpxToFace(face, src[k][0], src[k][1]);
		maxH = Math.max(maxH, Math.abs(h[k][0] - f[0]), Math.abs(h[k][1] - f[1])); nv++;
	}
}
ok(maxE <= 0.5 / D + 1e-12, `geom_int は元の座標と一致（最大差 ${maxE.toExponential(2)}°・頂点 ${nv}）`);
ok(maxH <= 2 ** -30 + 0.5 / D / 20, `geom_hpx は面の座標の丸め（＋緯度経度の刻み）以内（${maxH.toExponential(2)}）`);
ok(rows.find(x => x.i === 3003).geom_hpx[0] === Math.floor(hpxNest(0.0005, 51.501, 0)), "経度 0 をまたぐ面も代表点の面に丸ごと");
// 選ぶ：被覆の範囲に当たる番号
const cells = hpxCoverBbox([139.7, 35.6, 139.8, 35.7], 10), ranges = hpxRanges(cells, 10);
ok(ranges.some(([a, b]) => hpxNest(139.75, 35.65, 24) >= a && hpxNest(139.75, 35.65, 24) <= b), "hpxCoverBbox＋hpxRanges が中の点の番号を含む");
ok(hpxKeyTile(hpxNest(139.75, 35.65, 24), 10) === hpxNest(139.75, 35.65, 10), "番号の上位ビット＝そのタイル");
// 既定（order 無し）は今まで通り：hpx 列も目録も無い
const r0 = await toGeoParquet(pbf, { gpu: false, codec: "zstd" });
const kv0 = Object.fromEntries((parquetMetadata(ab(r0.buffer)).key_value_metadata ?? []).map(e => [e.key, e.value]));
ok(!kv0[HPX_META_KEY] && !kv0["geopbf:geom_int"] && kv0["geopbf:order"] === "str", "既定は STR・HEALPix の列も整数の列も無し");

if (fails) { console.error(`parquet-hpx: ${fails} failed`); process.exit(1); }
console.log("parquet-hpx: all passed");
