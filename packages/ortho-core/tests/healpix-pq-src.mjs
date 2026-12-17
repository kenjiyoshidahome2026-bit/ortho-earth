// t-healpix-pq-src: HEALPix 順の GeoParquet を EqualTiles の足しの束（HpxVtSource）として読む（healpix-pq-src.ts・2026-12-17）。
// 守るもの＝①目録（段・面・緯度の版）②タイルの行＝そのタイルの番号の範囲に代表点が入る行だけ（数が合う）③座標はタイルの刻みで、地球へ戻すと元の位置（刻みの内）
// ④輪は閉じの点つき・外周は正の面積 ⑤属性 ⑥整数の列が無い（WKB だけ）の束も同じ結果 ⑦段の違うタイル・頼まれない層は空 ⑧URL の末尾の / を許す
globalThis.ImageData ??= class ImageData { };
import http from "node:http";
import { GeoPBFBase } from "geopbf/pbf-base";
import { toGeoParquet } from "geopbf/geoparquet";
import { createHpxParquetSource, isHpxParquetUrl } from "../src/healpix-pq-src.ts";
import { hpxTilePointLonLat } from "../src/healpixvt.ts";
import { setHpxAuthalic, lonLatToNest } from "../src/healpix.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
setHpxAuthalic(true);
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const sq = (x0, y0, w) => [[x0, y0], [x0 + w, y0], [x0 + w, y0 + w], [x0, y0 + w], [x0, y0]];
const feats = [];
for (let i = 0; i < 2000; i++) { const x = 139.74 + rnd() * 0.05, y = 35.66 + rnd() * 0.04, w = 0.0001 + rnd() * 0.0002; feats.push({ type: "Feature", properties: { i, height: 3 + (i % 40) }, geometry: { type: "Polygon", coordinates: [i % 2 ? sq(x, y, w) : sq(x, y, w).reverse()] } }); }
feats.push({ type: "Feature", properties: { i: 2000, height: 50 }, geometry: { type: "Polygon", coordinates: [sq(139.75, 35.67, 0.002), sq(139.7505, 35.6705, 0.0005)] } });
const pbf = await new GeoPBFBase({ name: "pq", precision: 7, worker: false }).set(structuredClone({ type: "FeatureCollection", features: feats }));
const gi = await toGeoParquet(pbf, { gpu: false, order: "healpix", healpix: { rows: 300 }, intGeometry: true, codec: "zstd", hpxIndex: { leafGroups: 2, columns: ["hpx", "geom_int", "height", "i"] } });   // 葉 1 枚に 2 まとまり＝葉を何枚もまたぐ
const gw = await toGeoParquet(pbf, { gpu: false, order: "healpix", healpix: { rows: 300 }, codec: "zstd", hpxIndex: { columns: ["hpx", "geometry", "height", "i"] } });
const files = {
	"int.parquet": gi.buffer, "int.parquet.hpxidx": gi.hpxIdx, "idx.parquet": gi.buffer, "idx.parquet.hpxidx": gi.hpxIdx,
	"wkb.parquet": gw.buffer, "wkbidx.parquet": gw.buffer, "wkbidx.parquet.hpxidx": gw.hpxIdx,
	"str.parquet": (await toGeoParquet(pbf, { gpu: false, codec: "zstd" })).buffer,
};
const hits = {}, tails = {};
const srv = http.createServer((q, s) => {
	const name = q.url.replace(/^\/|[?#].*$/g, ""), u = files[name]; hits[name] = (hits[name] ?? 0) + 1; if (!u) { s.writeHead(404); s.end(); return; }
	const m = /bytes=(\d+)-(\d*)/.exec(q.headers.range ?? ""), a = m ? +m[1] : 0, b = m && m[2] ? Math.min(+m[2], u.length - 1) : u.length - 1;
	if (b === u.length - 1) tails[name] = (tails[name] ?? 0) + 1;
	s.writeHead(m ? 206 : 200, { "content-length": b - a + 1, "content-range": `bytes ${a}-${b}/${u.length}`, "accept-ranges": "bytes" }); s.end(Buffer.from(u.subarray(a, b + 1)));
}).listen(0);
const base = `http://127.0.0.1:${srv.address().port}/`;
ok(isHpxParquetUrl(base + "x.parquet/") && isHpxParquetUrl(base + "x.geoparquet?v=1") && !isHpxParquetUrl(base + "osm-world-buildings/"), "URL で見分ける（末尾の / を許す）");

const tilesOf = new Map();   // タイル → 期待の行（代表点＝四角の中心）
for (const f of feats) { const c = f.geometry.coordinates[0], x = (Math.min(...c.map(p => p[0])) + Math.max(...c.map(p => p[0]))) / 2, y = (Math.min(...c.map(p => p[1])) + Math.max(...c.map(p => p[1]))) / 2; const t = lonLatToNest(x, y, 12); if (!tilesOf.has(t)) tilesOf.set(t, []); tilesOf.get(t).push(f); }
const runs = {};
for (const k of ["int", "wkb", "idx", "wkbidx"]) {
	const src = createHpxParquetSource(base + k + ".parquet/", { footer: k === "int" || k === "wkb" });
	const idx = await src.index();
	ok(idx.minOrder === 12 && idx.maxOrder === 12 && idx.layers[0] === "buildings" && idx.lat === "authalic" && idx.faces.length === 1 && idx.faces[0].face === 1, `${k}: 目録（段 12・面 1・authalic）`);
	let n = 0, maxD = 0, badRing = 0, props = 0;
	const out = [];
	for (const [t, want] of tilesOf) {
		const d = await src.tile(12, t);
		const L = d.buildings; n += L?.features.length ?? 0;
		if ((L?.features.length ?? 0) !== want.length) ok(false, `${k}: タイル ${t} の行 ${L?.features.length} / ${want.length}`);
		for (const f of L?.features ?? []) {
			const c = f.geom.coords, e = f.geom.ends, src0 = feats[f.props.i].geometry.coordinates;
			if (f.props.height === 3 + (f.props.i % 40) || f.props.i === 2000) props++;
			let s = 0;
			for (let r = 0; r < e.length; r++) {
				const a0 = r ? e[r - 1] : 0, a1 = e[r];
				if (c[a0] !== c[a1 - 2] || c[a0 + 1] !== c[a1 - 1]) badRing++;
				let A = 0; for (let j = a0; j < a1 - 2; j += 2) A += c[j] * c[j + 3] - c[j + 2] * c[j + 1];
				if ((r === 0) !== (A > 0)) badRing++;
				for (let j = a0; j < a1; j += 2) { const ll = hpxTilePointLonLat(12, t, c[j], c[j + 1], 4096); let best = 1; for (const ring of src0) for (const p of ring) best = Math.min(best, Math.hypot((p[0] - ll[0]) * Math.cos(35.7 * Math.PI / 180), p[1] - ll[1])); maxD = Math.max(maxD, best); }
			}
			out.push(f.props.i + ":" + Array.from(c).join(","));
		}
	}
	runs[k] = out.sort().join("|");
	ok(n === feats.length, `${k}: 全部のタイルで行 ${n} / ${feats.length}`);
	ok(maxD * 111320 < 0.5, `${k}: 地球へ戻すと元の頂点（最大 ${(maxD * 111320).toFixed(3)} m・N12 の刻み 4096 で約 0.4 m）`);
	ok(badRing === 0, `${k}: 輪は閉じ・外周は正・穴は負`);
	ok(props === feats.length, `${k}: 属性`);
	const t0 = [...tilesOf.keys()][0];
	ok(!!(await src.tile(11, Math.floor(t0 / 4))).__empty && !!(await src.tile(12, t0, null, new Set(["roads"]))).__empty, `${k}: 段の違うタイル・頼まれない層は空`);
	const nr = await src.nearest(14, t0 * 16 + 3);
	ok(nr && nr.order === 12 && nr.npix === t0 && nr.up === 2, `${k}: nearest は段 12 の祖先`);
}
ok(runs.int === runs.wkb, "整数の列と WKB で同じ結果");
// 目録（.hpxidx）で読むと footer で読むのと同じ地物・同じ座標（属性は目録の列＝height だけ）
ok(runs.idx === runs.int && runs.wkbidx === runs.wkb, "目録で読んでも footer で読んだのと同じ地物と座標");
ok(gi.hpxIdx.length < 4096, `目録は小さい（${gi.hpxIdx.length} B）`);
ok(hits["idx.parquet.hpxidx"] === 1 && hits["wkbidx.parquet.hpxidx"] === 1, `小さな目録は 1 回の要求で全部（葉を取り直さない・${hits["idx.parquet.hpxidx"]} 回）`);
ok(hits["idx.parquet"] > 0 && !tails["idx.parquet"] && !tails["wkbidx.parquet"] && tails["int.parquet"] > 0, "目録で読む時は本体の footer（末尾）を一度も読まない");
await createHpxParquetSource(base + "str.parquet").index().then(() => ok(false, "STR 順の束は断る"), e => ok(/not a HEALPix/.test(e.message), "STR 順の束は断る（番号の目録が無い）"));
srv.close();
if (fails) { console.error(`healpix-pq-src: ${fails} failed`); process.exit(1); }
console.log("healpix-pq-src: all passed");
