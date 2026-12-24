#!/usr/bin/env node
// 区画ごとの途中物（gs-to-equaltiles.mjs --tiles の tiles.bin・tiles.json）→ EqualTiles の kind "surfels" の束（index.json＋PMTiles・2026-12-24）。
//   使い方：HPX_AUTHALIC=1 node sdk/splat/scripts/gs-merge-equaltiles.mjs <out dir> <区画の dir>... --attribution="…" [--source="…"] [--part-order=10] [--part-min=13]
//   同じタイルが 2 つ以上の区画にある（区画の境）＝円盤を全部ほどいて 1 枚に詰め直す。
//   分け方（HF は 1 ファイル 50 GB まで）：Norder --part-min より粗い段は face{f}.pmtiles、細かい段は Norder --part-order の祖先ごとの
//     face{f}-{order}-{ix}-{iy}.pmtiles。目録の parts に並べる（SPEC 7 節）。--part-order=0 で分けない。
//   --fine-mask=<building-mask.mjs の出力> --fine-cell=2：一番細かい段のタイルのうち、印（建物のある升）の無いタイルは円盤を --fine-cell m の 3 次元の升ごとに
//     モーメントで 1 つにまとめる（山間部を軽くする・2026-12-24 Kenji「2 m にまとめる」）。重み＝共分散の跡・色は重み付きの平均。
//   1 つの部分ずつ作って書く＝メモリーは一番大きい部分の分だけ。
import { readFileSync, writeFileSync, mkdirSync, openSync, readSync, closeSync, fstatSync, existsSync } from "node:fs";
import { join } from "node:path";
import { hpxLatMode, xyfToLonLat, lonLatToXYF } from "../../../packages/ortho-core/src/healpix.ts";
import { quatMat3, eig3, matQuat, packQuat, writeBig } from "./lib/surfel-math.mjs";
import { writePMTiles } from "../../../packages/geopbf/src/convert/pmtiles.ts";
import { surfelFrames, wrapFrame, decodeSurfels, encodeSurfels, surfelQuat, FRAME_SURFELS, SURFEL_ENCODING } from "../src/surfel-block.ts";

const args = process.argv.slice(2), [OUT, ...DIRS] = args.filter(a => !a.startsWith("--")), opt = (k, d) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const ATTR = opt("attribution"), PO = +opt("part-order", 10), PMIN = +opt("part-min", 13), t0 = performance.now();
const MASK = opt("fine-mask") ? JSON.parse(readFileSync(opt("fine-mask"), "utf8")) : null, CELL = +opt("fine-cell", 2), MASKED = MASK ? new Set(MASK.cells) : null;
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
let merged = 0, coarsened = 0, nBefore = 0, nAfter = 0;
const decodeAll = t => t.src.map(s => decodeSurfels(surfelFrames(bytesOf(s)).find(f => f.tag === FRAME_SURFELS).body));
function concat(ds) {
	const n = ds.reduce((a, d) => a + d.n, 0), o = { n, alpha: ds[0].alpha, u: new Float64Array(n), v: new Float64Array(n), z: new Float64Array(n), s: new Float32Array(n * 3), rot: new Uint32Array(n), rgb: new Uint32Array(n) }; let p = 0;
	for (const d of ds) { o.u.set(d.u, p); o.v.set(d.v, p); o.z.set(d.z, p); o.s.set(d.s, p * 3); o.rot.set(d.rot, p); o.rgb.set(d.rgb, p); p += d.n; }
	return o;
}
const D2R = Math.PI / 180, RE = 6378137, MIN_S = 0.01;
/** タイルの円盤を cell m の升（東・北・高さの 3 次元）ごとに 1 つへ。位置と共分散はタイルの中心の東北上（m・200 m 四方なので平らとみなす） */
function coarsen(d, face, z, x, y, cell) {
	const K = 2 ** z, c0 = xyfToLonLat(face, (x + 0.5) / K, (y + 0.5) / K, [0, 0]), ce = Math.cos(c0[1] * D2R) * D2R * RE, cn = D2R * RE, ll = [0, 0], q = [0, 0, 0, 1], m = new Map();
	for (let i = 0; i < d.n; i++) {
		xyfToLonLat(face, (x + d.u[i]) / K, (y + d.v[i]) / K, ll); const e = (ll[0] - c0[0]) * ce, n = (ll[1] - c0[1]) * cn, h = d.z[i];
		const k = `${Math.floor(e / cell)}/${Math.floor(n / cell)}/${Math.floor(h / cell)}`; let g = m.get(k); if (!g) m.set(k, g = []); g.push(i, e, n);
	}
	const N = m.size, o = { n: N, alpha: d.alpha, u: new Float64Array(N), v: new Float64Array(N), z: new Float64Array(N), s: new Float32Array(N * 3), rot: new Uint32Array(N), rgb: new Uint32Array(N) }, p = { face: 0, x: 0, y: 0 };
	let j = 0;
	for (const g of m.values()) {
		let W = 0; const mu = [0, 0, 0], col = [0, 0, 0], C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], pts = [];
		for (let a = 0; a < g.length; a += 3) {
			const i = g[a]; surfelQuat(d.rot[i], q); const R = quatMat3(q[0], q[1], q[2], q[3]), s2 = [0, 1, 2].map(k => d.s[i * 3 + k] ** 2);
			// 東・南・上 → 東・北・上（y を裏返す）：C_enu = F R S² Rᵀ F・F＝diag(1, −1, 1)
			const Ci = [0, 1, 2].map(r => [0, 1, 2].map(c => (r === 1 ? -1 : 1) * (c === 1 ? -1 : 1) * (R[r][0] * s2[0] * R[c][0] + R[r][1] * s2[1] * R[c][1] + R[r][2] * s2[2] * R[c][2])));
			const w = Ci[0][0] + Ci[1][1] + Ci[2][2] || 1e-6, P = [g[a + 1], g[a + 2], d.z[i]]; pts.push([P, Ci, w]); W += w;
			for (let k = 0; k < 3; k++) { mu[k] += w * P[k]; col[k] += w * ((d.rgb[i] >>> (k * 6)) & 63); }
		}
		for (let k = 0; k < 3; k++) { mu[k] /= W; col[k] /= W; }
		for (const [P, Ci, w] of pts) for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) C[r][c] += w * (Ci[r][c] + (P[r] - mu[r]) * (P[c] - mu[c]));
		for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) C[r][c] /= W;
		const { l, V } = eig3(C);
		if (V[0][0] * (V[1][1] * V[2][2] - V[1][2] * V[2][1]) - V[0][1] * (V[1][0] * V[2][2] - V[1][2] * V[2][0]) + V[0][2] * (V[1][0] * V[2][1] - V[1][1] * V[2][0]) < 0) for (let k = 0; k < 3; k++) V[k][2] = -V[k][2];
		const [qx, qy, qz, qw] = matQuat(V); o.rot[j] = packQuat([-qx, qy, -qz, qw]);
		for (let k = 0; k < 3; k++) o.s[j * 3 + k] = Math.max(MIN_S, Math.sqrt(Math.max(0, l[k])));
		lonLatToXYF(c0[0] + mu[0] / ce, c0[1] + mu[1] / cn, p);
		o.u[j] = Math.min(1 - 1e-9, Math.max(0, p.x * K - x)); o.v[j] = Math.min(1 - 1e-9, Math.max(0, p.y * K - y)); o.z[j] = mu[2];
		o.rgb[j] = Math.round(col[0]) | (Math.round(col[1]) << 6) | (Math.round(col[2]) << 12); j++;
	}
	return o;
}
function data(t) {
	const thin = MASKED && t.z === MASK.order && !MASKED.has(`${t.face}/${t.x}/${t.y}`);
	if (t.src.length === 1 && !thin) return bytesOf(t.src[0]);
	if (t.src.length > 1) merged++;
	let d = concat(decodeAll(t));
	if (thin) { nBefore += d.n; d = coarsen(d, t.face, t.z, t.x, t.y, CELL); nAfter += d.n; coarsened++; }
	return new Uint8Array(wrapFrame(FRAME_SURFELS, encodeSurfels(d)));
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
	writeBig(join(OUT, file), pm); const e = { face, file, tiles: items.length, bytes: pm.length };
	if (part) parts.push({ ...e, ix, iy }); else faces.push(e);
	console.log(file, items.length, `${(pm.length / 2 ** 20).toFixed(1)} MB`, `${((performance.now() - t0) / 1000).toFixed(0)} 秒`);
}
const all = [...faces, ...parts], sum = k => all.reduce((a, f) => a + f[k], 0);
const ix = { made, lat: "authalic", ellipsoid: "WGS84", source: opt("source", ATTR), attribution: ATTR, kind: "surfels", format: "mlt", encoding: SURFEL_ENCODING, minOrder, maxOrder, bounds, center, faces, ...(parts.length ? { parts: { order: PO, minOrder: PMIN, files: parts } } : {}), tiles: sum("tiles"), bytes: sum("bytes") };
writeFileSync(join(OUT, "index.json"), JSON.stringify(ix, null, "\t") + "\n");
for (const fd of fds) closeSync(fd);
if (MASK && MASK.order !== maxOrder) console.warn(`印の段 ${MASK.order} が束の一番細かい段 ${maxOrder} と違う＝粗くしていない`);
console.log(ostat, `境で詰め直したタイル ${merged}`, MASK ? `粗くしたタイル ${coarsened}・円盤 ${nBefore} → ${nAfter}` : "", `${((performance.now() - t0) / 1000).toFixed(1)} 秒`);
