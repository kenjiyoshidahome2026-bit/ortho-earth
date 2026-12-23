#!/usr/bin/env node
// メルカトルの surfel のタイル（dorayaki・{z}-{x}-{y}.mlt の入った dir）→ EqualTiles の kind "surfels" の束（index.json＋face{f}.pmtiles・2026-12-23）。
//   使い方：HPX_AUTHALIC=1 node sdk/splat/scripts/surfels-to-equaltiles.mjs <in dir> <out dir> --attribution="…" [--source="…"] [--shift=2]
//   段：メルカトル z → Norder z−shift（既定 2＝日本の緯度で 1 枚の大きさが近い）。x・y は全部の段で SPEC 3 節の面座標そのもの（平らな枠での補正をしない）。
//   円盤の回転と色は詰めたままの値を写す＝変わるのは x・y・z・大きさの刻みだけ。分類の枠（0xD1）も運ぶ。
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { join } from "node:path";
import { lonLatToXYF, xyfToLonLat, hpxLatMode } from "../../../packages/ortho-core/src/healpix.ts";
import { writePMTiles } from "../../../packages/geopbf/src/convert/pmtiles.ts";
import { surfelFrames, wrapFrame, decodeSurfels, encodeSurfels, decodeClasses, encodeClasses, FRAME_SURFELS, FRAME_CLASSES, SURFEL_ENCODING } from "../src/surfel-block.ts";

const [IN, OUT] = process.argv.slice(2).filter(a => !a.startsWith("--")), opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const ATTR = opt("attribution"), SHIFT = +opt("shift", 2);
if (!IN || !OUT || !ATTR) { console.error("usage: surfels-to-equaltiles.mjs <in dir> <out dir> --attribution=…"); process.exit(1); }
if (hpxLatMode() !== "authalic") { console.error("HPX_AUTHALIC=1 が要る（SPEC 2 節）"); process.exit(1); }
const t0 = performance.now(), groups = new Map(), stat = {};   // "order/face/ix/iy" → [{ d, cls, i, u, v }]
let west = 180, east = -180, south = 90, north = -90; const p = { face: 0, x: 0, y: 0 };
for (const f of readdirSync(IN).sort()) {
	const m = /^(\d+)-(\d+)-(\d+)\.mlt$/.exec(f); if (!m) continue;
	const [z, X, Y] = m.slice(1).map(Number), order = z - SHIFT, N = 2 ** z, K = 2 ** order, fr = surfelFrames(readFileSync(join(IN, f)));
	const blocks = fr.filter(q => q.tag === FRAME_SURFELS); if (blocks.length !== 1) throw new Error(`${f}: ${blocks.length} surfel frames`);
	const d = decodeSurfels(blocks[0].body), cf = fr.find(q => q.tag === FRAME_CLASSES), cls = cf ? await decodeClasses(cf.body, d.n, b => gunzipSync(b, { maxOutputLength: d.n })) : null;
	(stat[order] ??= { in: 0, out: 0, tiles: 0, bytes: 0 }).in += d.n;
	for (let i = 0; i < d.n; i++) {
		const lon = (X + d.u[i]) / N * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (Y + d.v[i]) / N))) * 180 / Math.PI;
		if (lon < west) west = lon; if (lon > east) east = lon; if (lat < south) south = lat; if (lat > north) north = lat;
		lonLatToXYF(lon, lat, p); const ix = Math.floor(p.x * K), iy = Math.floor(p.y * K), k = `${order}/${p.face}/${ix}/${iy}`;
		let g = groups.get(k); if (!g) groups.set(k, g = { order, face: p.face, ix, iy, alpha: d.alpha, u: [], v: [], z: [], s: [], rot: [], rgb: [], cls: cls ? [] : null });
		if (g.alpha !== d.alpha || !g.cls !== !cls) throw new Error(`${k}: 不透明度か分類の有無が混ざる`);
		g.u.push(p.x * K - ix); g.v.push(p.y * K - iy); g.z.push(d.z[i]); g.s.push(d.s[i * 3], d.s[i * 3 + 1], d.s[i * 3 + 2]); g.rot.push(d.rot[i]); g.rgb.push(d.rgb[i]); g.cls?.push(cls[i]);
	}
}
const faces = new Map();
for (const g of groups.values()) {
	const n = g.u.length, body = wrapFrame(FRAME_SURFELS, encodeSurfels({ n, alpha: g.alpha, u: Float64Array.from(g.u), v: Float64Array.from(g.v), z: Float64Array.from(g.z), s: Float32Array.from(g.s), rot: Uint32Array.from(g.rot), rgb: Uint32Array.from(g.rgb) }));
	let data = body; if (g.cls) { const c = Uint8Array.from(g.cls); data = Buffer.concat([body, wrapFrame(FRAME_CLASSES, encodeClasses(c, gzipSync(c, { level: 9 })))]); }
	(faces.get(g.face) ?? faces.set(g.face, []).get(g.face)).push({ z: g.order, x: g.ix, y: g.iy, data: new Uint8Array(data) });
	const s = stat[g.order]; s.out += n; s.tiles++; s.bytes += data.length;
}
for (const [k, s] of Object.entries(stat)) if (s.in !== s.out) throw new Error(`Norder ${k}: ${s.in} → ${s.out}`);
const orders = Object.keys(stat).map(Number), minOrder = Math.min(...orders), maxOrder = Math.max(...orders), bounds = [west, south, east, north], center = [(west + east) / 2, (south + north) / 2], made = new Date().toISOString();
mkdirSync(OUT, { recursive: true }); const list = [];
for (const [face, tiles] of [...faces].sort((a, b) => a[0] - b[0])) {
	const pm = await writePMTiles(tiles, { name: `surfels face ${face}`, attribution: ATTR, healpix: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", tileY: "up" } }, { tileCompression: "none", internalCompression: "gzip", tileType: 6, minZoom: minOrder, maxZoom: maxOrder, bounds, center: [...center, maxOrder] });
	writeFileSync(join(OUT, `face${face}.pmtiles`), pm); list.push({ face, file: `face${face}.pmtiles`, tiles: tiles.length, bytes: pm.length });
}
const sum = k => list.reduce((a, f) => a + f[k], 0);
writeFileSync(join(OUT, "index.json"), JSON.stringify({ made, lat: "authalic", ellipsoid: "WGS84", source: opt("source", ATTR), attribution: ATTR, kind: "surfels", format: "mlt", encoding: SURFEL_ENCODING, minOrder, maxOrder, bounds, center, faces: list, tiles: sum("tiles"), bytes: sum("bytes") }, null, "\t") + "\n");
console.log(stat, `${((performance.now() - t0) / 1000).toFixed(1)} 秒`);
