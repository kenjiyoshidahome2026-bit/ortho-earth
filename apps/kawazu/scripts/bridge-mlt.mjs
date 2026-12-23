#!/usr/bin/env node
// ループ橋の軽い版（build-bridge.py --lite の glb）→ EqualTiles の bridges3d の束の元（Norder 12・MLT のメッシュ・PLATEAU の橋梁と同じ書式・2026-12-23）
//   python3 apps/kawazu/scripts/build-bridge.py apps/kawazu/scripts/bridge-axis.npz - <lite.glb> --lite
//   HPX_AUTHALIC=1 node apps/kawazu/scripts/bridge-mlt.mjs <lite.glb> <置き場>
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=<置き場> --out=<束>
// 見る：unmap-equaltiles の ?lod2=<束の URL>/ で重ねる。橋 1 本＝地物 1 つ。ground＝橋の一番低い点の標高（埋めた分も含む）＝z を足すと標高そのまま
import fs from "node:fs";
import path from "node:path";
import { meshToHpxTiles } from "../../../packages/ortho-core/scripts/lib/mesh-tiles.mjs";
import { hpxPath, hpxLatMode, hpxEllipsoid } from "../../../packages/ortho-core/src/healpix.ts";
import { encodeMltMeshLayer, Z_UNIT_M } from "../../../packages/tile-formats/src/mlt-mesh.ts";
const [IN, OUT] = process.argv.slice(2), ORDER = 12, EXTENT = 16384, LAYER = "bridges3d";
if (!IN || !OUT) { console.error("<lite.glb> <置き場> が要ります"); process.exit(2); }
const b = fs.readFileSync(IN), jl = b.readUInt32LE(12), J = JSON.parse(b.subarray(20, 20 + jl)), B = b.subarray(28 + jl);
const META = JSON.parse(fs.readFileSync(IN.replace(/\.glb$/, ".json"), "utf8")), [LON, LAT] = META.anchor;
// 錨の東北上（m）→ 経緯度（build-bridge.py と同じ GRS80 の曲率半径）
const D = Math.PI / 180, e2 = 0.00669438002290, w = 1 - e2 * Math.sin(LAT * D) ** 2, ME = 6378137 / Math.sqrt(w) * Math.cos(LAT * D) * D, MN = 6378137 * (1 - e2) / w ** 1.5 * D;
const lon = [], lat = [], z = [], idx = [];
for (const m of J.meshes) for (const p of m.primitives) {
	const P = J.accessors[p.attributes.POSITION], I = J.accessors[p.indices], po = (J.bufferViews[P.bufferView].byteOffset ?? 0) + (P.byteOffset ?? 0), io = (J.bufferViews[I.bufferView].byteOffset ?? 0) + (I.byteOffset ?? 0), base = lon.length;
	for (let i = 0; i < P.count; i++) { lon.push(LON + B.readFloatLE(po + i * 12) / ME); z.push(B.readFloatLE(po + i * 12 + 4)); lat.push(LAT - B.readFloatLE(po + i * 12 + 8) / MN); }
	for (let i = 0; i < I.count; i++) idx.push(base + B.readUInt32LE(io + i * 4));
}
const ground = Math.floor(z.reduce((a, v) => Math.min(a, v), Infinity) * 2) / 2;   // 0.5 m 刻み（SPEC 5 節）
const { tiles, stats } = meshToHpxTiles({ lon, lat, h: z.map(v => v - ground), idx }, ORDER, EXTENT, Z_UNIT_M, new Map(), { whole: true });
const list = []; let bytes = 0;
for (const [npix, ms] of tiles) { const u = encodeMltMeshLayer(LAYER, EXTENT, ms, ms.map(() => ground)), rel = hpxPath(ORDER, npix, "mlt"), f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, u); list.push(rel); bytes += u.length; }
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: "Kawazu-Nanadaru loop bridge, modelled from VIRTUAL SHIZUOKA 2019", attribution: "静岡県 VIRTUAL SHIZUOKA（CC BY）を加工して作成",
	format: "mlt", layers: [LAYER], minOrder: ORDER, maxOrder: ORDER, extent: EXTENT, zUnit: Z_UNIT_M, ...(META.road ? { roadCover: { r: 7, lines: [META.road] } } : {}), tiles: list, bytes }) + "\n");
console.log(`${list.join(" ")}・ground ${ground} m・${bytes} bytes`, stats);
