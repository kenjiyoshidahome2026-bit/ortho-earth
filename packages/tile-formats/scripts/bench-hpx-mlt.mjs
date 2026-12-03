#!/usr/bin/env node
// EqualTiles（OSM・MVT の面ごとの PMTiles）を MLT にした時の大きさと時間を、実タイルで測る（読むだけ・2026-12-03）。
//   node packages/tile-formats/scripts/bench-hpx-mlt.mjs <主の束の dir> [足しの束の dir] [--at=経度,緯度] [--out=結果.json]
//   例：node packages/tile-formats/scripts/bench-hpx-mlt.mjs bake-out/hpx/world bake-out/hpx/world-plus --at=139.767,35.681
// 測る物（段ごと）：
//   大きさ  ＝MVT／MLT（@maplibre/mlt の素朴な符号化）の生と gzip
//   解読    ＝decodeMVT／decodeMLT（中間表現まで）
//   組み立て＝hpxToTileFrame＋buildHpxTilePayload（アプリの style）
//   三角形分割＝earcut だけ（塗りの層と建物の屋根）＝事前テッセレーションで消せる上限
// 本気の MLT（Rust の mlt convert＝辞書・FastPFOR・FSST・並べ替え・三角形）と比べる 2 段：
//   ① --dump=<dir>       窓のタイルを <dir>/main/{order}/{ix}/{iy}.mvt（足しは <dir>/plus/…）に書き出して終わる
//   ②（mlt convert <dir>/main <変換先>/main …  足しも同じ）
//   ③ --mlt=<変換先>      MVT の代わりに <変換先>/main・plus の .mlt を読み、大きさと解読（三角形の有無も）を測る。列 mlt・decMLT がその値になる
import { openSync, readSync, statSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { register } from "node:module";
register("@ortho-earth/tile-formats/node-hook", import.meta.url);
const { encodeTile } = await import("@maplibre/mlt");
const { PMTiles } = await import("pmtiles");
const { default: earcut } = await import("earcut");
const { decodeMVT, polygons } = await import("../../ortho-core/src/decode.ts");
const { decodeMLT } = await import("../src/mlt.ts");
const { decodeTile: decodeFeatureTables } = await import("@maplibre/mlt");
const { toMLTLayers } = await import("./mvt2mlt.mjs");
const { lonLatToNest, cellOf } = await import("../../ortho-core/src/healpix.ts");
const { hpxToTileFrame } = await import("../../ortho-core/src/tilegrid.ts");
const { buildHpxTilePayload } = await import("../../ortho-core/src/tilepayload.ts");
const { equalTilesStyle } = await import("../../../apps/unmap-equaltiles/style.ts");

const args = process.argv.slice(2), pos = args.filter(a => !a.startsWith("--")), opt = (k, d) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const [mainDir, plusDir] = pos;
if (!mainDir) { console.error("usage: bench-hpx-mlt.mjs <main dir> [plus dir] [--at=lon,lat] [--out=file.json]"); process.exit(2); }
const [LON, LAT] = opt("at", "139.767,35.681").split(",").map(Number), REPS = +opt("reps", 5), DUMP = opt("dump", null), MLTDIR = opt("mlt", null);
const { mkdirSync } = await import("node:fs");
const fileOr = p => existsSync(p) ? new Uint8Array(readFileSync(p)) : null;

function openBundle(dir) {
	if (!dir || !existsSync(join(dir, "index.json"))) return null;
	const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8")), pms = new Map();
	for (const f of index.faces) {
		const path = resolve(dir, f.file); if (!existsSync(path)) continue;
		const fd = openSync(path, "r"), size = statSync(path).size;
		pms.set(f.face, new PMTiles({ getKey: () => path, getBytes: async (offset, length) => { const b = Buffer.alloc(Math.min(length, size - offset)); readSync(fd, b, 0, b.length, offset); return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) }; } }));
	}
	return { index, get: async (order, face, ix, iy) => { if (order < index.minOrder || order > index.maxOrder) return null; const t = await pms.get(face)?.getZxy(order, ix, iy); return t?.data?.byteLength ? new Uint8Array(t.data) : null; } };
}
const main = openBundle(mainDir), plus = openBundle(plusDir);
if (!main) { console.error(`no index.json in ${mainDir}`); process.exit(1); }

const style = equalTilesStyle();
const fillLayers = new Set(style.layers.filter(l => l.type === "fill").map(l => l["source-layer"])), bldLayer = style.schema?.buildings?.layer;
const med = a => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const timeIt = fn => { const ts = []; for (let i = 0; i < REPS; i++) { const t = performance.now(); fn(); ts.push(performance.now() - t); } return med(ts); };
const RADIUS = { 12: 8, 11: 4, 10: 2 };
const rows = [];
for (let order = main.index.minOrder; order <= main.index.maxOrder; order++) {
	const c = cellOf(order, lonLatToNest(LON, LAT, order)), n = 2 ** order, r = RADIUS[order] ?? 1;
	const row = { order, tri: 0, tiles: 0, mvt: 0, mvtGz: 0, mlt: 0, mltGz: 0, decMvt: 0, decMlt: 0, build: 0, earcut: 0, tris: 0, feats: 0, verts: 0, bldTiles: 0, mltFail: 0 };
	for (let ix = Math.max(0, c.ix - r); ix <= Math.min(n - 1, c.ix + r); ix++) for (let iy = Math.max(0, c.iy - r); iy <= Math.min(n - 1, c.iy + r); iy++) {
		const bufs = [await main.get(order, c.face, ix, iy), plus ? await plus.get(order, c.face, ix, iy) : null].filter(Boolean);
		if (!bufs.length) continue;
		row.tiles++;
		const npix = lonLatNpix(order, c.face, ix, iy);
		if (DUMP) { const raw = [await main.get(order, c.face, ix, iy), plus ? await plus.get(order, c.face, ix, iy) : null]; ["main", "plus"].forEach((k, i) => { if (!raw[i]) return; const d = join(DUMP, k, String(order), String(ix)); mkdirSync(d, { recursive: true }); writeFileSync(join(d, `${iy}.mvt`), raw[i]); }); continue; }
		let mlts;
		if (MLTDIR) { mlts = ["main", "plus"].map(k => fileOr(join(MLTDIR, k, String(order), String(ix), `${iy}.mlt`))).filter(Boolean); if (!mlts.length) { row.mltFail++; mlts = null; } }
		else try { mlts = bufs.map(b => encodeTile(toMLTLayers(decodeMVT(b)))); } catch (e) { row.mltFail++; mlts = null; if (row.mltFail === 1) console.warn(`[N${order}] MLT encode failed:`, e.message); }
		if (mlts) for (const m of mlts) for (const ft of decodeFeatureTables(m)) if ("triangleOffsets" in ft.geometryVector) row.tri++;
		for (const b of bufs) { row.mvt += b.length; row.mvtGz += gzipSync(b).length; }
		if (mlts) for (const m of mlts) { row.mlt += m.length; row.mltGz += gzipSync(m).length; }
		const dec = () => Object.assign({}, ...bufs.map(b => decodeMVT(b)).reverse());
		row.decMvt += timeIt(dec);
		if (mlts) row.decMlt += timeIt(() => mlts.map(m => decodeMLT(m)));
		// 組み立て：解読は毎回やり直す（枠の合わせが中身を書き換える）＝解読の時間を引く
		const tb = timeIt(() => buildHpxTilePayload(hpxToTileFrame(dec()), { order, npix }, style));
		row.build += Math.max(0, tb - timeIt(dec));
		// earcut だけ
		const layers = dec(); const polys = [];
		for (const [name, L] of Object.entries(layers)) {
			for (const f of L.features || []) { row.feats++; row.verts += (f.geom?.coords.length || 0) / 2; if (f.type === "Polygon" && (fillLayers.has(name) || name === bldLayer)) for (const p of polygons(f.geom)) polys.push(p); }
			if (name === bldLayer && L.features?.length) row.bldTiles++;
		}
		let tris = 0;
		row.earcut += timeIt(() => { tris = 0; for (const [flat, holes] of polys) tris += earcut(flat, holes, 2).length / 3; });
		row.tris += tris;
	}
	if (row.tiles) rows.push(row);
}
function lonLatNpix(order, face, ix, iy) {   // 面の中の (ix, iy) → NESTED の番地（ビットを交互に）
	let v = 0; for (let b = 0; b < order; b++) v += (((ix >> b) & 1) * 4 ** b) + (((iy >> b) & 1) * 2 * 4 ** b);
	return face * 4 ** order + v;
}
if (DUMP) { console.log(`dumped to ${DUMP}/main and ${DUMP}/plus`); process.exit(0); }
const kb = v => (v / 1024).toFixed(0).padStart(8), ms = v => v.toFixed(1).padStart(8);
console.log(`at ${LON},${LAT}  node ${process.version}  reps ${REPS}  mlt=${MLTDIR ?? "@maplibre/mlt encodeTile"}  (KB / ms = sums over the tiles of each order; triL = MLT layers with stored triangles)`);
console.log("order tiles     mvt   mvt.gz     mlt   mlt.gz  decMVT  decMLT   build  earcut     tris    feats    verts");
for (const r of rows) console.log(`${String(r.order).padStart(5)} ${String(r.tiles).padStart(5)}${kb(r.mvt)}${kb(r.mvtGz)}${kb(r.mlt)}${kb(r.mltGz)}${ms(r.decMvt)}${ms(r.decMlt)}${ms(r.build)}${ms(r.earcut)} ${String(r.tris).padStart(8)} ${String(r.feats).padStart(8)} ${String(Math.round(r.verts)).padStart(8)}${r.tri ? `  triL ${r.tri}` : ""}${r.mltFail ? `  mltFail ${r.mltFail}` : ""}`);
if (opt("out", null)) writeFileSync(opt("out"), JSON.stringify({ at: [LON, LAT], node: process.version, rows }, null, 1));
