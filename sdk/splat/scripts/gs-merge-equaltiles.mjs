#!/usr/bin/env node
// 区画ごとの途中物（gs-to-equaltiles.mjs --tiles の tiles.bin・tiles.json）→ EqualTiles の kind "surfels" の束（index.json＋PMTiles・2026-12-24）。
//   使い方：HPX_AUTHALIC=1 node sdk/splat/scripts/gs-merge-equaltiles.mjs <out dir> <区画の dir>... --attribution="…" [--source="…"] [--part-order=10] [--part-min=13]
//   同じタイルが 2 つ以上の区画にある（区画の境）＝円盤を全部ほどいて 1 枚に詰め直す。
//   分け方（HF は 1 ファイル 50 GB まで）：Norder --part-min より粗い段は face{f}.pmtiles、細かい段は Norder --part-order の祖先ごとの
//     face{f}-{order}-{ix}-{iy}.pmtiles。目録の parts に並べる（SPEC 7 節）。--part-order=0 で分けない。
//   1 つの部分ずつ作って書く＝メモリーは一番大きい部分の分だけ。
import { readFileSync, writeFileSync, mkdirSync, openSync, readSync, closeSync, fstatSync, existsSync } from "node:fs";
import { join } from "node:path";
import { hpxLatMode } from "../../../packages/ortho-core/src/healpix.ts";
import { writePMTiles } from "../../../packages/geopbf/src/convert/pmtiles.ts";
import { surfelFrames, wrapFrame, decodeSurfels, encodeSurfels, FRAME_SURFELS, SURFEL_ENCODING } from "../src/surfel-block.ts";

const args = process.argv.slice(2), [OUT, ...DIRS] = args.filter(a => !a.startsWith("--")), opt = (k, d) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const ATTR = opt("attribution"), PO = +opt("part-order", 10), PMIN = +opt("part-min", 13), t0 = performance.now();
if (!OUT || !DIRS.length || !ATTR) { console.error("usage: gs-merge-equaltiles.mjs <out dir> <block dir>... --attribution=…"); process.exit(1); }
if (hpxLatMode() !== "authalic") { console.error("HPX_AUTHALIC=1 が要る（SPEC 2 節）"); process.exit(1); }

// 目次：タイル → [区画の番号, 位置, 長さ]
const tiles = new Map(); let west = 180, east = -180, south = 90, north = -90; const fds = [];
for (const d of DIRS) {
	if (!existsSync(join(d, "tiles.json"))) { console.warn("済んでいない区画を飛ばす", d); continue; }
	const j = JSON.parse(readFileSync(join(d, "tiles.json"), "utf8")), [w, s, e, n] = j.bounds; west = Math.min(west, w); south = Math.min(south, s); east = Math.max(east, e); north = Math.max(north, n);
	const fd = openSync(join(d, "tiles.bin"), "r"), size = fstatSync(fd).size, h = Buffer.alloc(14), bi = fds.push(fd) - 1;
	for (let o = 0; o < size;) {
		readSync(fd, h, 0, 14, o); const z = h[0], face = h[1], x = h.readUInt32LE(2), y = h.readUInt32LE(6), len = h.readUInt32LE(10), k = `${z}/${face}/${x}/${y}`;
		let t = tiles.get(k); if (!t) tiles.set(k, t = { z, face, x, y, src: [] }); t.src.push([bi, o + 14, len]); o += 14 + len;
	}
}
const bytesOf = ([bi, o, len]) => { const b = Buffer.allocUnsafe(len); readSync(fds[bi], b, 0, len, o); return new Uint8Array(b.buffer, b.byteOffset, len); };
let merged = 0;
function data(t) {
	if (t.src.length === 1) return bytesOf(t.src[0]);
	merged++; const ds = t.src.map(s => decodeSurfels(surfelFrames(bytesOf(s)).find(f => f.tag === FRAME_SURFELS).body)), n = ds.reduce((a, d) => a + d.n, 0);
	const o = { n, alpha: ds[0].alpha, u: new Float64Array(n), v: new Float64Array(n), z: new Float64Array(n), s: new Float32Array(n * 3), rot: new Uint32Array(n), rgb: new Uint32Array(n) }; let p = 0;
	for (const d of ds) { o.u.set(d.u, p); o.v.set(d.v, p); o.z.set(d.z, p); o.s.set(d.s, p * 3); o.rot.set(d.rot, p); o.rgb.set(d.rgb, p); p += d.n; }
	return new Uint8Array(wrapFrame(FRAME_SURFELS, encodeSurfels(o)));
}
// 部分に分ける
const groups = new Map();   // "face" | "face-ix-iy" → タイル[]
for (const t of tiles.values()) {
	const k = !PO || t.z < PMIN ? `${t.face}` : `${t.face}-${t.x >>> (t.z - PO)}-${t.y >>> (t.z - PO)}`;
	(groups.get(k) ?? groups.set(k, []).get(k)).push(t);
}
const orders = [...new Set([...tiles.values()].map(t => t.z))].sort((a, b) => a - b), minOrder = orders[0], maxOrder = orders.at(-1);
for (let o = minOrder; o <= maxOrder; o++) if (!orders.includes(o)) throw new Error(`Norder ${o} が無い（読み手は段を 1 つずつ下る）`);
const bounds = [west, south, east, north], center = [(west + east) / 2, (south + north) / 2], made = new Date().toISOString();
mkdirSync(OUT, { recursive: true }); const faces = [], parts = [], ostat = {};
for (const [k, list] of [...groups].sort()) {
	const [face, ix, iy] = k.split("-").map(Number), part = ix !== undefined, file = part ? `face${face}-${PO}-${ix}-${iy}.pmtiles` : `face${face}.pmtiles`;
	const items = list.map(t => { const d = data(t), s = (ostat[t.z] ??= { tiles: 0, bytes: 0 }); s.tiles++; s.bytes += d.length; return { z: t.z, x: t.x, y: t.y, data: d }; });
	const zs = items.map(t => t.z), lo = Math.min(...zs), hi = Math.max(...zs);
	const pm = await writePMTiles(items, { name: `surfels ${file}`, attribution: ATTR, healpix: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", tileY: "up" } }, { tileCompression: "none", internalCompression: "gzip", tileType: 6, minZoom: lo, maxZoom: hi, bounds, center: [...center, maxOrder] });
	writeFileSync(join(OUT, file), pm); const e = { face, file, tiles: items.length, bytes: pm.length };
	if (part) parts.push({ ...e, ix, iy }); else faces.push(e);
	console.log(file, items.length, `${(pm.length / 2 ** 20).toFixed(1)} MB`, `${((performance.now() - t0) / 1000).toFixed(0)} 秒`);
}
const all = [...faces, ...parts], sum = k => all.reduce((a, f) => a + f[k], 0);
const ix = { made, lat: "authalic", ellipsoid: "WGS84", source: opt("source", ATTR), attribution: ATTR, kind: "surfels", format: "mlt", encoding: SURFEL_ENCODING, minOrder, maxOrder, bounds, center, faces, ...(parts.length ? { parts: { order: PO, minOrder: PMIN, files: parts } } : {}), tiles: sum("tiles"), bytes: sum("bytes") };
writeFileSync(join(OUT, "index.json"), JSON.stringify(ix, null, "\t") + "\n");
for (const fd of fds) closeSync(fd);
console.log(ostat, `境で詰め直したタイル ${merged}`, `${((performance.now() - t0) / 1000).toFixed(1)} 秒`);
