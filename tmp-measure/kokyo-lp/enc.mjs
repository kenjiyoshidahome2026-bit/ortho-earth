// 木の円盤の元（sel.py の surf.bin：lon lat h f64・東北上の共分散 f32×6・RGB u8×3）→ EqualTiles の kind "surfels" の束（1 段だけ）
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { lonLatToXYF, hpxLatMode } from "/home/claude/ortho-earth/packages/ortho-core/src/healpix.ts";
import { writePMTiles } from "/home/claude/ortho-earth/packages/geopbf/src/convert/pmtiles.ts";
import { wrapFrame, encodeSurfels, FRAME_SURFELS, SURFEL_ENCODING } from "/home/claude/ortho-earth/sdk/splat/src/surfel-block.ts";
import { eig3, matQuat, packQuat } from "/tmp/kk/sm/surfel-math.mjs";
const [IN, OUT, ORD] = process.argv.slice(2), order = +(ORD ?? 15), K = 2 ** order;
if (hpxLatMode() !== "authalic") throw new Error("HPX_AUTHALIC=1");
const b = readFileSync(IN), REC = 51, n = b.length / REC, groups = new Map(), p = { face: 0, x: 0, y: 0 };
let W = 180, E = -180, S = 90, N = -90;
for (let i = 0; i < n; i++) {
	const o = i * REC, lon = b.readDoubleLE(o), lat = b.readDoubleLE(o + 8), h = b.readDoubleLE(o + 16), c = [0, 1, 2, 3, 4, 5].map(k => b.readFloatLE(o + 24 + 4 * k)), rgb = [b[o + 48], b[o + 49], b[o + 50]];
	W = Math.min(W, lon); E = Math.max(E, lon); S = Math.min(S, lat); N = Math.max(N, lat);
	lonLatToXYF(lon, lat, p); const ix = Math.floor(p.x * K), iy = Math.floor(p.y * K), k = `${p.face}/${ix}/${iy}`;
	let g = groups.get(k); if (!g) groups.set(k, g = { face: p.face, ix, iy, u: [], v: [], z: [], s: [], rot: [], rgb: [] });
	const { l, V } = eig3([[c[0], c[1], c[2]], [c[1], c[3], c[4]], [c[2], c[4], c[5]]]);
	if (V[0][0] * (V[1][1] * V[2][2] - V[1][2] * V[2][1]) - V[0][1] * (V[1][0] * V[2][2] - V[1][2] * V[2][0]) + V[0][2] * (V[1][0] * V[2][1] - V[1][1] * V[2][0]) < 0) for (let q = 0; q < 3; q++) V[q][2] = -V[q][2];
	const [x, y, z, w] = matQuat(V);
	g.u.push(p.x * K - ix); g.v.push(p.y * K - iy); g.z.push(h); g.rot.push(packQuat([-x, y, -z, w]));
	for (let q = 0; q < 3; q++) g.s.push(Math.max(0.05, Math.min(1.2, Math.sqrt(Math.max(0, l[q])) * 1.3)));
	const c6 = q => Math.round(rgb[q] * 63 / 255); g.rgb.push(c6(0) | (c6(1) << 6) | (c6(2) << 12));
}
const faces = new Map(); let bytes = 0;
for (const g of groups.values()) {
	const m = g.u.length, data = new Uint8Array(wrapFrame(FRAME_SURFELS, encodeSurfels({ n: m, alpha: 255, u: Float64Array.from(g.u), v: Float64Array.from(g.v), z: Float64Array.from(g.z), s: Float32Array.from(g.s), rot: Uint32Array.from(g.rot), rgb: Uint32Array.from(g.rgb) })));
	bytes += data.length; (faces.get(g.face) ?? faces.set(g.face, []).get(g.face)).push({ z: order, x: g.ix, y: g.iy, data });
}
mkdirSync(OUT, { recursive: true }); const list = [], bounds = [W, S, E, N], center = [(W + E) / 2, (S + N) / 2], ATTR = "東京都デジタルツイン 区部点群 2024（CC BY 4.0）から木を選んで作成";
for (const [face, tiles] of faces) {
	const pm = await writePMTiles(tiles, { name: `trees surfels face ${face}`, attribution: ATTR, healpix: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", tileY: "up" } }, { tileCompression: "none", internalCompression: "gzip", tileType: 6, minZoom: order, maxZoom: order, bounds, center });
	writeFileSync(`${OUT}/face${face}.pmtiles`, pm); list.push({ face, file: `face${face}.pmtiles`, tiles: tiles.length, bytes: pm.length });
}
writeFileSync(`${OUT}/index.json`, JSON.stringify({ made: new Date().toISOString(), lat: "authalic", ellipsoid: "WGS84", source: ATTR, attribution: ATTR, kind: "surfels", format: "mlt", encoding: SURFEL_ENCODING, minOrder: order, maxOrder: order, bounds, center, faces: list, tiles: groups.size, bytes }, null, 1));
console.log(`円盤 ${n}・タイル ${groups.size}・${(bytes / 1e6).toFixed(2)} MB`);
