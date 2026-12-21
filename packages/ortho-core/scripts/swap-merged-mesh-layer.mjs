#!/usr/bin/env node
// 統合済みの建物の束（merge-lod2-buildings の出力を束ねた PMTiles・層 buildings ＋ buildings3d ＋ bridges3d・ground の列つき）の
// メッシュの層 1 つ（既定 bridges3d）だけを、別の焼き（タイルの山）の同じ層と差し替える（2026-12-14・新宿区の橋の接地の直し）。
//   ・ほかの層のブロックはバイト列のまま（ground の列も Overture の層も崩さない＝patch-mlt-layer.mjs は統合済みの束には使えない）
//   ・足す層には merge-lod2-buildings と同じ ground（標高の束・N9・メッシュの頂点の平均・0.5 m 刻み）を付ける
//   HPX_AUTHALIC=1 node swap-merged-mesh-layer.mjs --base=<束の dir（index.json・face*.pmtiles）> --face=1 --layer-src=<焼きの dir> --ground-dem=<標高の束> --out=<タイルの山> [--layer=bridges3d]
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { nestOf, hpxPath, hpxLatMismatch, cellOf } from "../src/healpix.ts";
import { hpxTilePointLonLat } from "../src/healpixvt.ts";
import { createHpxDem, checkHpxDemIndex } from "../src/elevation/hpxdem.ts";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const BASE = opt("base"), FACE = +opt("face"), SRC = opt("layer-src"), GD = opt("ground-dem"), OUT = opt("out"), LAYER = opt("layer") ?? "bridges3d";
if (!BASE || !Number.isFinite(FACE) || !SRC || !GD || !OUT) { console.error("--base= --face= --layer-src= --ground-dem= --out= が要ります"); process.exit(2); }
const bi = JSON.parse(fs.readFileSync(path.join(BASE, "index.json"), "utf8")), si = JSON.parse(fs.readFileSync(path.join(SRC, "index.json"), "utf8"));
for (const j of [bi, si]) { const m = hpxLatMismatch(j.lat, j.ellipsoid); if (m) { console.error(`[swap-layer] ${m}`); process.exit(1); } }
if (si.maxOrder !== bi.maxOrder) { console.error("[swap-layer] 段が違う"); process.exit(1); }
const t0 = Date.now(), P = bi.maxOrder;

const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
function blocks(buf) { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }, tag = varint(buf, q); let name = null; if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); } out.push({ name, bytes: buf.subarray(st, en) }); p.i = en; } return out; }
const cat = parts => { const u8 = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); parts.reduce((o, p) => (u8.set(p, o), o + p.length), 0); return u8; };

const gpm = [];
const dem = createHpxDem({ index: checkHpxDemIndex(JSON.parse(fs.readFileSync(path.join(GD, "index.json"), "utf8"))), lowMem: true,
	fetchRaw: async (o, n) => { const c = cellOf(o, n); const pm = await (gpm[c.face] ??= openPMTiles(path.join(GD, `face${c.face}.pmtiles`))); const t = await pm.get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; } });
const src = new Map(si.tiles.map(rel => [+/Npix(\d+)\./.exec(rel)[1], rel]));
async function newBlock(n) {
	const L = decodeMLT(new Uint8Array(fs.readFileSync(path.join(SRC, src.get(n)))))[LAYER]; if (!L?.features?.length) return null;
	const meshes = L.features.filter(f => f.geom.mesh).map(f => ({ xy: f.geom.coords, z: f.geom.mesh.z, tris: f.geom.mesh.tris }));
	const g = new Float64Array(meshes.length), ll = [0, 0];
	for (let i = 0; i < meshes.length; i++) { const xy = meshes[i].xy, nv = xy.length / 2; let sx = 0, sy = 0; for (let k = 0; k < nv; k++) { sx += xy[2 * k]; sy += xy[2 * k + 1]; } hpxTilePointLonLat(P, n, sx / nv, sy / nv, L.extent, ll); const h = await dem.height(ll[0], ll[1], 9); g[i] = Number.isFinite(h) ? Math.round(h * 2) / 2 : 0; }
	nFeat += meshes.length; return encodeMltMeshLayer(LAYER, L.extent, meshes, g);
}
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const list = []; let bytes = 0, nTiles = 0, nRemoved = 0, oldFeat = 0, nAdded = 0, nNew = 0, nFeat = 0;
const put = (npix, u8) => { const rel = hpxPath(P, npix, "mlt"), f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, u8); list.push(rel); bytes += u8.length; };
const f = bi.faces.find(x => x.face === FACE), pm = await openPMTiles(path.join(BASE, f.file));
for (const id of await pm.list()) {
	const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y), t = await pm.get(z, x, y); if (!t) continue; nTiles++;
	const raw = new Uint8Array(t.data), bl = blocks(raw), has = bl.some(b => b.name === LAYER), add = src.has(n) ? await newBlock(n) : null;
	src.delete(n);
	if (has || add) {
		if (has) { nRemoved++; for (const b of bl) if (b.name === LAYER) oldFeat += decodeMLT(b.bytes)[LAYER]?.features.length ?? 0; }
		const parts = bl.filter(b => b.name !== LAYER).map(b => b.bytes); if (add) { parts.push(add); nAdded++; }
		if (parts.length) put(n, cat(parts));
	} else put(n, raw);
	if (nTiles % 100000 === 0) console.log(`  ${nTiles} 枚・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
}
for (const n of src.keys()) { const b = await newBlock(n); if (b) { put(n, b); nNew++; } }
const { faces, tiles, bytes: _b, made, ...rest } = bi;
const layers = [...new Set([...(bi.layers ?? []), LAYER])];
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ ...rest, layers, made: new Date().toISOString(), source: `${bi.source ?? ""}${bi.source ? "・" : ""}層 ${LAYER} を差し替え（${si.source ?? SRC}）`, tiles: list, bytes }) + "\n");
console.log(`済み（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${nTiles} 枚・${LAYER} を外した ${nRemoved} 枚（${oldFeat} 個）・足した ${nAdded + nNew} 枚（新しいタイル ${nNew}・${nFeat} 個）・${(bytes / 1e6).toFixed(1)} MB`);
