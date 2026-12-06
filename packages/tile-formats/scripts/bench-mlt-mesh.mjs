#!/usr/bin/env node
// メッシュの建物（mlt-mesh）の「解読 → 組み立て」の速さを測る（2026-12-06）。
//   node packages/tile-formats/scripts/bench-mlt-mesh.mjs [<タイルの山（Norder13/…/Npix*.mlt）の置き場>] [--runs=5]
// 置き場を省くと合成の街（新宿区の試し焼きと同じ密度＝46 枚・1 枚 1,600 棟・1 棟 約 23 三角形）で測る。
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
register("../src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../src/mlt.ts");
const { encodeMltMeshLayer } = await import("../src/mlt-mesh.ts");
const { hpxToTileFrame, hpxTileProj } = await import("../../ortho-core/src/tilegrid.ts");
const { buildBuildings } = await import("../../ortho-core/src/buildings.ts");
const { lonLatToNest, nestToLonLat } = await import("../../ortho-core/src/healpix.ts");

const DIR = process.argv.slice(2).find(a => !a.startsWith("--")), RUNS = +(process.argv.find(a => a.startsWith("--runs="))?.slice(7) ?? 5), ORDER = 13, EXT = 16384;
const tiles = [];   // { npix, bytes }
if (DIR) {
	const walk = d => { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else { const m = /^Npix(\d+)\.mlt$/.exec(n); if (m) tiles.push({ npix: +m[1], bytes: new Uint8Array(fs.readFileSync(f)) }); } } };
	walk(DIR);
} else {
	let seed = 1; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
	const n0 = lonLatToNest(139.70, 35.69, ORDER);
	for (let t = 0; t < 46; t++) {
		const meshes = [];
		for (let b = 0; b < 1600; b++) {   // 箱（壁 8 三角形＋屋根 2）＋屋上の小箱（同じ）＋切妻の屋根 4 枚ぶん＝約 23 三角形・16 頂点
			const x0 = Math.floor(rnd() * (EXT - 400)), y0 = Math.floor(rnd() * (EXT - 400)), w = 100 + Math.floor(rnd() * 200), d = 100 + Math.floor(rnd() * 200), h = 600 + Math.floor(rnd() * 4000);
			const xy = [], z = [], tris = [];
			const box = (x, y, w, d, z0, z1) => { const o = z.length; for (const zz of [z0, z1]) { xy.push(x, y, x + w, y, x + w, y + d, x, y + d); z.push(zz, zz, zz, zz); }
				for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; tris.push(o + i, o + j, o + 4 + j, o + i, o + 4 + j, o + 4 + i); } tris.push(o + 4, o + 5, o + 6, o + 4, o + 6, o + 7); };
			box(x0, y0, w, d, 0, h); box(x0 + 20, y0 + 20, 40, 40, h, h + 300); tris.push(4, 5, 12, 5, 6, 13, 6, 7, 14);
			meshes.push({ xy: Int32Array.from(xy), z: Int32Array.from(z), tris: Uint32Array.from(tris) });
		}
		tiles.push({ npix: n0 + t, bytes: encodeMltMeshLayer("buildings", EXT, meshes) });
	}
}
const schema = { buildings: { layer: "buildings", heightKey: "height" } }, c = [0, 0];
let nTri = 0;
const once = () => {
	let tDec = 0, tFrame = 0, tBuild = 0; nTri = 0;
	for (const t of tiles) {
		const a = performance.now(), d = decodeMLT(t.bytes), b = performance.now(); hpxToTileFrame(d); const e = performance.now();
		nestToLonLat(ORDER, t.npix, c);
		const g = buildBuildings({ layers: d, z: 15, x: 0, y: 0, proj: hpxTileProj({ order: ORDER, npix: t.npix }) }, [c[0], c[1]], schema), f = performance.now();
		tDec += b - a; tFrame += e - b; tBuild += f - e; if (g) nTri += g.shade.length / 3;
	}
	return [tDec, tFrame, tBuild];
};
once();
const runs = Array.from({ length: RUNS }, once), med = k => runs.map(r => r[k]).sort((a, b) => a - b)[RUNS >> 1];
const bytes = tiles.reduce((s, t) => s + t.bytes.length, 0);
console.log(`${DIR ?? "合成"}：${tiles.length} 枚・${(bytes / 1e6).toFixed(2)} MB・三角形 ${nTri}`);
console.log(`  decodeMLT ${med(0).toFixed(1)} ms・枠 ${med(1).toFixed(1)} ms・buildBuildings ${med(2).toFixed(1)} ms・計 ${(med(0) + med(1) + med(2)).toFixed(1)} ms（${RUNS} 回の中央値・三角形 100 万枚あたり ${((med(0) + med(1) + med(2)) / nTri * 1e6).toFixed(0)} ms）`);
