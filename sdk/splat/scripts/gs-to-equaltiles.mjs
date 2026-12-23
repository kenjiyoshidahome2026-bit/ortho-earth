#!/usr/bin/env node
// Gaussian splat の 3D Tiles（apps/pointcloud/scripts/copc2gs.py の出力＝tileset.json＋<区画>/*.glb・KHR_gaussian_splatting＋SPZ）
//   → EqualTiles の kind "surfels" の束（index.json＋face{f}.pmtiles・SPEC 7 節・surfel-block-v6・2026-12-24）。
//   使い方：HPX_AUTHALIC=1 node sdk/splat/scripts/gs-to-equaltiles.mjs <tileset.json> <out dir> --attribution="…" [--source="…"] [--levels=8:13,4:14,1:15] [--coarse=3] [--grid=128] [--work=<dir>]
//   段：GS の段（glb の名前の末尾 _8・_4・_1・_05＝m）→ Norder（--levels）。一番粗い段からさらに --coarse 段、1 段ずつ粗い段を作る
//     （タイルを --grid×--grid の升に割り、升の中の円盤をモーメントで 1 つにまとめる＝平均・共分散＋中心のばらつき・色は重み付きの平均・重み＝共分散の跡）。
//   円盤の形：GS の回転と尺 → ECEF の共分散 → タイルの中心の東北上で固有分解 → 東・南・上の四元数（format.md）。尺は 1 cm 未満を 1 cm に（v6 の尺の刻みは 1 タイル 21 オクターブまで）。
//   高さ：GS の高さ（copc2gs は LAS の z をそのまま楕円体高として ECEF に置いた）をそのまま z に写す＝読み手（sdk/splat/src/surfel-worker.ts）は z を高さとしてそのまま置く。
//   --tiles＝束にせず区画ごとの途中物（tiles.bin・tiles.json）を書く（全域は区画ごとに回して gs-merge-equaltiles.mjs で束ねる）。
//   不透明度は 1 タイル 1 つ（v6）＝255。分類は持たない（GS に無い）。
//   大きさに備えて 2 回に分ける：1 回目で glb を読み、円盤を Norder --shard（既定 9）の祖先ごとの一時ファイルへ書く。2 回目で祖先ごとに読んでタイルにする。
import { readFileSync, writeFileSync, mkdirSync, openSync, writeSync, closeSync, readdirSync, rmSync, existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join, dirname } from "node:path";
import { lonLatToXYF, xyfToLonLat, hpxLatMode } from "../../../packages/ortho-core/src/healpix.ts";
import { writePMTiles } from "../../../packages/geopbf/src/convert/pmtiles.ts";
import { decodeSpz } from "../src/formats.ts";
import { wrapFrame, encodeSurfels, FRAME_SURFELS, SURFEL_ENCODING } from "../src/surfel-block.ts";

const args = process.argv.slice(2), [TS, OUT] = args.filter(a => !a.startsWith("--")), opt = (k, d) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const ATTR = opt("attribution"), LEVELS = new Map(opt("levels", "8:13,4:14,1:15,0.5:16").split(",").map(s => s.split(":").map(Number))), COARSE = +opt("coarse", 3), GRID = +opt("grid", 128), SHARD = +opt("shard", 9);
const FINE_SHARD = +opt("fine-shard", 2), WORK = opt("work", join(OUT ?? ".", "_work")), LIMIT = +opt("limit", Infinity);
if (!TS || !OUT || !ATTR) { console.error("usage: gs-to-equaltiles.mjs <tileset.json> <out dir> --attribution=…"); process.exit(1); }
if (hpxLatMode() !== "authalic") { console.error("HPX_AUTHALIC=1 が要る（SPEC 2 節）"); process.exit(1); }

// ---- WGS84 ----
const A = 6378137, E2 = 6.69437999014e-3, D2R = Math.PI / 180;
function llh2ecef(lon, lat, h, o = new Float64Array(3)) {
	const sl = Math.sin(lon * D2R), cl = Math.cos(lon * D2R), sf = Math.sin(lat * D2R), cf = Math.cos(lat * D2R), N = A / Math.sqrt(1 - E2 * sf * sf);
	o[0] = (N + h) * cf * cl; o[1] = (N + h) * cf * sl; o[2] = (N * (1 - E2) + h) * sf; return o;
}
function ecef2llh(x, y, z, o = new Float64Array(3)) {
	const p = Math.hypot(x, y), lon = Math.atan2(y, x); let lat = Math.atan2(z, p * (1 - E2)), h = 0;
	for (let i = 0; i < 6; i++) { const sf = Math.sin(lat), N = A / Math.sqrt(1 - E2 * sf * sf); h = p / Math.cos(lat) - N; lat = Math.atan2(z, p * (1 - E2 * N / (N + h))); }
	o[0] = lon / D2R; o[1] = lat / D2R; o[2] = h; return o;
}
/** 東・北・上の単位ベクトル（行＝e, n, u・ECEF） */
function enuRows(lon, lat) {
	const sl = Math.sin(lon * D2R), cl = Math.cos(lon * D2R), sf = Math.sin(lat * D2R), cf = Math.cos(lat * D2R);
	return [[-sl, cl, 0], [-sf * cl, -sf * sl, cf], [cf * cl, cf * sl, sf]];
}
// ---- 3×3 ----
const mul4 = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
function quatMat3(x, y, z, w) {
	return [[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]];
}
/** 対称 3×3 の固有分解（Jacobi）：値 l[3]・列ベクトル V（V[r][c]） */
function eig3(m) {
	const a = m.map(r => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
	for (let sweep = 0; sweep < 24; sweep++) {
		const off = a[0][1] ** 2 + a[0][2] ** 2 + a[1][2] ** 2; if (off < 1e-30 * (a[0][0] ** 2 + a[1][1] ** 2 + a[2][2] ** 2 + 1e-300)) break;
		for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
			if (Math.abs(a[p][q]) < 1e-300) continue;
			const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
			for (let k = 0; k < 3; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
			for (let k = 0; k < 3; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
			for (let k = 0; k < 3; k++) { const vkp = V[k][p], vkq = V[k][q]; V[k][p] = c * vkp - s * vkq; V[k][q] = s * vkp + c * vkq; }
		}
	}
	return { l: [a[0][0], a[1][1], a[2][2]], V };
}
/** 回転行列 → 四元数 (x, y, z, w) */
function matQuat(R) {
	const t = R[0][0] + R[1][1] + R[2][2]; let x, y, z, w;
	if (t > 0) { const s = Math.sqrt(t + 1) * 2; w = s / 4; x = (R[2][1] - R[1][2]) / s; y = (R[0][2] - R[2][0]) / s; z = (R[1][0] - R[0][1]) / s; }
	else if (R[0][0] > R[1][1] && R[0][0] > R[2][2]) { const s = Math.sqrt(1 + R[0][0] - R[1][1] - R[2][2]) * 2; w = (R[2][1] - R[1][2]) / s; x = s / 4; y = (R[0][1] + R[1][0]) / s; z = (R[0][2] + R[2][0]) / s; }
	else if (R[1][1] > R[2][2]) { const s = Math.sqrt(1 + R[1][1] - R[0][0] - R[2][2]) * 2; w = (R[0][2] - R[2][0]) / s; x = (R[0][1] + R[1][0]) / s; y = s / 4; z = (R[1][2] + R[2][1]) / s; }
	else { const s = Math.sqrt(1 + R[2][2] - R[0][0] - R[1][1]) * 2; w = (R[1][0] - R[0][1]) / s; x = (R[0][2] + R[2][0]) / s; y = (R[1][2] + R[2][1]) / s; z = s / 4; }
	const l = Math.hypot(x, y, z, w); return [x / l, y / l, z / l, w / l];
}
/** 四元数 (x, y, z, w) → v6 の 17 bit（surfelQuat の逆：最大成分の番号 2 bit＋残り 3 つを 5 bit ずつ・並びは w, x, y, z） */
export function packQuat([x, y, z, w]) {
	let q = [w, x, y, z], m = 0; for (let k = 1; k < 4; k++) if (Math.abs(q[k]) > Math.abs(q[m])) m = k;
	if (q[m] < 0) q = q.map(v => -v);
	let r = m, sh = 2; for (let k = 0; k < 4; k++) { if (k === m) continue; const c = Math.max(0, Math.min(30, Math.round(q[k] / Math.SQRT1_2 * 15 + 15))); r |= c << sh; sh += 5; }
	return r >>> 0;
}

// ---- 1 回目：glb → 一時ファイル（円盤 1 つ＝64 byte：lon lat h f64・ECEF の共分散 f32×6・RGB u8×3・重み f32） ----
const REC = 64, ts = JSON.parse(readFileSync(TS, "utf8")), base = dirname(TS), t0 = performance.now();
const levelOf = uri => { const m = /_(\d+)\.glb$/.exec(uri); if (!m) return null; const s = m[1] === "05" ? 0.5 : +m[1]; return LEVELS.has(s) ? s : null; };
const bufs = new Map(), CHUNK = 1 << 22;   // "level/face/ix/iy"（Norder SHARD）→ { b: Buffer(CHUNK), o }＝満ちたら追記
const shardFile = k => join(WORK, k.replaceAll("/", "_") + ".bin");
function slot(k) {
	let s = bufs.get(k); if (!s) bufs.set(k, s = { b: Buffer.allocUnsafe(CHUNK), o: 0 });
	if (s.o + REC > CHUNK) { const fd = openSync(shardFile(k), "a"); writeSync(fd, s.b, 0, s.o); closeSync(fd); s.o = 0; }
	return s;
}
function flush() { for (const [k, s] of bufs) if (s.o) { const fd = openSync(shardFile(k), "a"); writeSync(fd, s.b, 0, s.o); closeSync(fd); } bufs.clear(); }
const stat = {}; let nGlb = 0;
const leaves = [];
(function walk(t, M) {
	const T = t.transform ? mul4(M, t.transform) : M, uri = t.content?.uri;
	if (uri && levelOf(uri) !== null) leaves.push({ uri, M: T, level: levelOf(uri) });
	for (const c of t.children ?? []) walk(c, T);
})(ts.root, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
if (existsSync(WORK)) rmSync(WORK, { recursive: true }); mkdirSync(WORK, { recursive: true });
const p = { face: 0, x: 0, y: 0 }, llh = new Float64Array(3);
// 一時ファイルの升：一番粗い段＝Norder SHARD（粗い段をその中で作る）・ほかの段＝その段の Norder − --fine-shard（既定 2＝1 升 4×4 タイル・密な市街地で 1 升の一時ファイルが 2 GiB を超えると読めない）
const coarsestLevel = Math.max(...leaves.map(l => l.level)), shardOf = lv => lv === coarsestLevel ? SHARD : LEVELS.get(lv) - FINE_SHARD;
for (const { uri, M, level } of leaves.slice(0, LIMIT)) {
	const path = join(base, uri); if (!existsSync(path)) { console.warn("無い", uri); continue; }
	const g = readFileSync(path), jl = g.readUInt32LE(12), json = JSON.parse(g.subarray(20, 20 + jl).toString()), bin = g.subarray(28 + jl);
	const bv = json.bufferViews[json.meshes[0].primitives[0].extensions.KHR_gaussian_splatting_compression_spz_2.bufferView], spz = gunzipSync(bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength));
	const d = decodeSpz(spz), Rm = [[M[0], M[4], M[8]], [M[1], M[5], M[9]], [M[2], M[6], M[10]]];
	// glTF（東・上・−北）→ 東北上の行列 G（行＝e, n, u）と ECEF への回転 Rm を合わせる：W = Rm · G
	const G = [[1, 0, 0], [0, 0, -1], [0, 1, 0]], W = [0, 1, 2].map(r => [0, 1, 2].map(c => Rm[r][0] * G[0][c] + Rm[r][1] * G[1][c] + Rm[r][2] * G[2][c]));
	const st = (stat[level] ??= { glb: 0, n: 0 }); st.glb++; st.n += d.n; nGlb++; const Ks = 2 ** shardOf(level);
	for (let i = 0; i < d.n; i++) {
		const lx = d.positions[i * 3], ly = -d.positions[i * 3 + 2], lz = d.positions[i * 3 + 1];   // glTF（東・上・−北）→ 東北上
		const X = M[0] * lx + M[4] * ly + M[8] * lz + M[12], Y = M[1] * lx + M[5] * ly + M[9] * lz + M[13], Z = M[2] * lx + M[6] * ly + M[10] * lz + M[14];
		ecef2llh(X, Y, Z, llh);
		const R = quatMat3(d.rotations[i * 4], d.rotations[i * 4 + 1], d.rotations[i * 4 + 2], d.rotations[i * 4 + 3]), s = [0, 1, 2].map(k => d.scales[i * 3 + k] ** 2);
		const B = [0, 1, 2].map(r => [0, 1, 2].map(c => W[r][0] * R[0][c] + W[r][1] * R[1][c] + W[r][2] * R[2][c]));   // 軸 → ECEF
		const C = [0, 1, 2].map(r => [0, 1, 2].map(c => B[r][0] * s[0] * B[c][0] + B[r][1] * s[1] * B[c][1] + B[r][2] * s[2] * B[c][2]));
		lonLatToXYF(llh[0], llh[1], p); const k = `${level}/${p.face}/${Math.floor(p.x * Ks)}/${Math.floor(p.y * Ks)}`;
		const sl = slot(k), b = sl.b, o = sl.o; sl.o += REC;
		b.writeDoubleLE(llh[0], o); b.writeDoubleLE(llh[1], o + 8); b.writeDoubleLE(llh[2], o + 16);
		b.writeFloatLE(C[0][0], o + 24); b.writeFloatLE(C[0][1], o + 28); b.writeFloatLE(C[0][2], o + 32); b.writeFloatLE(C[1][1], o + 36); b.writeFloatLE(C[1][2], o + 40); b.writeFloatLE(C[2][2], o + 44);
		b[o + 48] = d.colors[i * 4]; b[o + 49] = d.colors[i * 4 + 1]; b[o + 50] = d.colors[i * 4 + 2]; b[o + 51] = 0; b.writeFloatLE(s[0] + s[1] + s[2], o + 52); b.writeDoubleLE(0, o + 56);
	}
	if (bufs.size > 500) flush();   // 開いた升が多すぎたら全部書き出す（1 升 4 MB）
	if (nGlb % 200 === 0) console.log(`glb ${nGlb}/${leaves.length} ${((performance.now() - t0) / 1000).toFixed(0)} 秒`);
}
flush();
console.log("1 回目", stat, `${((performance.now() - t0) / 1000).toFixed(1)} 秒`);

// ---- 2 回目：一時ファイル → タイル ----
const readRecs = f => { const b = readFileSync(f), n = b.length / REC, r = { n, lon: new Float64Array(n), lat: new Float64Array(n), h: new Float64Array(n), C: new Float32Array(n * 6), rgb: new Uint8Array(n * 3), w: new Float32Array(n) };
	for (let i = 0, o = 0; i < n; i++, o += REC) { r.lon[i] = b.readDoubleLE(o); r.lat[i] = b.readDoubleLE(o + 8); r.h[i] = b.readDoubleLE(o + 16); for (let k = 0; k < 6; k++) r.C[i * 6 + k] = b.readFloatLE(o + 24 + k * 4); r.rgb.set(b.subarray(o + 48, o + 51), i * 3); r.w[i] = b.readFloatLE(o + 52); }
	return r; };
/** 円盤の集まりをタイル（Norder order）ごとに分ける → [{ face, ix, iy, idx[] }] */
function byTile(r, order) {
	const K = 2 ** order, m = new Map();
	for (let i = 0; i < r.n; i++) { lonLatToXYF(r.lon[i], r.lat[i], p); const ix = Math.floor(p.x * K), iy = Math.floor(p.y * K), k = `${p.face}/${ix}/${iy}`; let t = m.get(k); if (!t) m.set(k, t = { face: p.face, ix, iy, idx: [], u: [], v: [] }); t.idx.push(i); t.u.push(p.x * K - ix); t.v.push(p.y * K - iy); }
	return [...m.values()];
}
const MIN_S = 0.01;
function encodeTile(r, t, order) {
	const n = t.idx.length, K = 2 ** order, c = xyfToLonLat(t.face, (t.ix + 0.5) / K, (t.iy + 0.5) / K, [0, 0]), F = enuRows(c[0], c[1]);
	const d = { n, alpha: 255, u: Float64Array.from(t.u), v: Float64Array.from(t.v), z: new Float64Array(n), s: new Float32Array(n * 3), rot: new Uint32Array(n), rgb: new Uint32Array(n) };
	for (let j = 0; j < n; j++) {
		const i = t.idx[j], q = r.C.subarray(i * 6, i * 6 + 6), Ce = [[q[0], q[1], q[2]], [q[1], q[3], q[4]], [q[2], q[4], q[5]]];
		const Cl = [0, 1, 2].map(a => [0, 1, 2].map(b => { let s = 0; for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) s += F[a][x] * Ce[x][y] * F[b][y]; return s; }));
		const { l, V } = eig3(Cl);
		if (V[0][0] * (V[1][1] * V[2][2] - V[1][2] * V[2][1]) - V[0][1] * (V[1][0] * V[2][2] - V[1][2] * V[2][0]) + V[0][2] * (V[1][0] * V[2][1] - V[1][1] * V[2][0]) < 0) for (let k = 0; k < 3; k++) V[k][2] = -V[k][2];
		const [x, y, z, w] = matQuat(V);
		d.rot[j] = packQuat([-x, y, -z, w]);   // 東北上 → 東・南・上（sdk/splat/src/surfel-worker.ts の逆・同じ写像）
		for (let k = 0; k < 3; k++) d.s[j * 3 + k] = Math.max(MIN_S, Math.sqrt(Math.max(0, l[k])));
		d.z[j] = r.h[i];
		const c6 = k => Math.round(r.rgb[i * 3 + k] * 63 / 255); d.rgb[j] = c6(0) | (c6(1) << 6) | (c6(2) << 12);
	}
	return new Uint8Array(wrapFrame(FRAME_SURFELS, encodeSurfels(d)));
}
/** 1 段粗く：Norder order のタイルを GRID×GRID の升に割り、升ごとにモーメントで 1 つに */
function coarser(r, order) {
	const K = 2 ** order, m = new Map(), e = new Float64Array(3);
	for (let i = 0; i < r.n; i++) { lonLatToXYF(r.lon[i], r.lat[i], p); const k = `${p.face}/${Math.floor(p.x * K * GRID)}/${Math.floor(p.y * K * GRID)}`; let g = m.get(k); if (!g) m.set(k, g = []); g.push(i); }
	const n = m.size, o = { n, lon: new Float64Array(n), lat: new Float64Array(n), h: new Float64Array(n), C: new Float32Array(n * 6), rgb: new Uint8Array(n * 3), w: new Float32Array(n) };
	let j = 0; const P = new Float64Array(3), out = new Float64Array(3);
	for (const g of m.values()) {
		let W = 0; const mu = [0, 0, 0], col = [0, 0, 0], pts = [];
		for (const i of g) { const w = r.w[i] || 1e-6; llh2ecef(r.lon[i], r.lat[i], r.h[i], e); pts.push([e[0], e[1], e[2], w]); W += w; for (let k = 0; k < 3; k++) { mu[k] += w * e[k]; col[k] += w * r.rgb[i * 3 + k]; } }
		for (let k = 0; k < 3; k++) { mu[k] /= W; col[k] /= W; }
		const C = [0, 0, 0, 0, 0, 0], ij = [[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]];
		g.forEach((i, a) => { const [x, y, z, w] = pts[a], dd = [x - mu[0], y - mu[1], z - mu[2]]; for (let k = 0; k < 6; k++) C[k] += w * (r.C[i * 6 + k] + dd[ij[k][0]] * dd[ij[k][1]]); });
		ecef2llh(mu[0], mu[1], mu[2], out); o.lon[j] = out[0]; o.lat[j] = out[1]; o.h[j] = out[2];
		for (let k = 0; k < 6; k++) o.C[j * 6 + k] = C[k] / W;
		for (let k = 0; k < 3; k++) o.rgb[j * 3 + k] = Math.round(col[k]);
		o.w[j] = W; j++;
	}
	return o;
}
const faces = new Map(), ostat = {}; let west = 180, east = -180, south = 90, north = -90;
const put = (face, z, x, y, data, n) => { (faces.get(face) ?? faces.set(face, []).get(face)).push({ z, x, y, data }); const s = (ostat[z] ??= { tiles: 0, n: 0, bytes: 0 }); s.tiles++; s.n += n; s.bytes += data.length; };
const files = readdirSync(WORK).filter(f => f.endsWith(".bin")).sort();
let gi = 0;
for (const f of files) {
	const s = +f.split("_")[0], order = LEVELS.get(s); let r = readRecs(join(WORK, f));
	for (let i = 0; i < r.n; i++) { if (r.lon[i] < west) west = r.lon[i]; if (r.lon[i] > east) east = r.lon[i]; if (r.lat[i] < south) south = r.lat[i]; if (r.lat[i] > north) north = r.lat[i]; }
	for (const t of byTile(r, order)) put(t.face, order, t.ix, t.iy, encodeTile(r, t, order), t.idx.length);
	if (s === coarsestLevel) for (let c = 1; c <= COARSE; c++) { const o2 = order - c; if (o2 < SHARD) { console.warn(`Norder ${o2} は升（${SHARD}）より粗い＝作らない`); break; } r = coarser(r, o2); for (const t of byTile(r, o2)) put(t.face, o2, t.ix, t.iy, encodeTile(r, t, o2), t.idx.length); }
	if (++gi % 20 === 0) console.log(`升 ${gi}/${files.length} ${((performance.now() - t0) / 1000).toFixed(0)} 秒`);
}
const orders = Object.keys(ostat).map(Number), minOrder = Math.min(...orders), maxOrder = Math.max(...orders), bounds = [west, south, east, north], center = [(west + east) / 2, (south + north) / 2], made = new Date().toISOString();
if (args.includes("--tiles")) {   // 区画ごとの途中物：タイルをそのまま並べた tiles.bin（[u8 z][u8 face][u32 x][u32 y][u32 長さ][中身]…）＋ tiles.json＝あとで gs-merge-equaltiles.mjs が束にする
	mkdirSync(OUT, { recursive: true }); const fd = openSync(join(OUT, "tiles.bin"), "w"), h = Buffer.alloc(14);
	for (const [face, tiles] of faces) for (const t of tiles) { h[0] = t.z; h[1] = face; h.writeUInt32LE(t.x, 2); h.writeUInt32LE(t.y, 6); h.writeUInt32LE(t.data.length, 10); writeSync(fd, h); writeSync(fd, t.data); }
	closeSync(fd); writeFileSync(join(OUT, "tiles.json"), JSON.stringify({ made, bounds, stat, ostat }) + "\n");
	if (!args.includes("--keep-work")) rmSync(WORK, { recursive: true });
	console.log(ostat, `${((performance.now() - t0) / 1000).toFixed(1)} 秒`); process.exit(0);
}
for (let o = minOrder; o <= maxOrder; o++) if (!ostat[o]) throw new Error(`Norder ${o} が無い（読み手は段を 1 つずつ下る）`);
mkdirSync(OUT, { recursive: true }); const list = [];
for (const [face, tiles] of [...faces].sort((a, b) => a[0] - b[0])) {
	const pm = await writePMTiles(tiles, { name: `surfels face ${face}`, attribution: ATTR, healpix: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", tileY: "up" } }, { tileCompression: "none", internalCompression: "gzip", tileType: 6, minZoom: minOrder, maxZoom: maxOrder, bounds, center: [...center, maxOrder] });
	writeFileSync(join(OUT, `face${face}.pmtiles`), pm); list.push({ face, file: `face${face}.pmtiles`, tiles: tiles.length, bytes: pm.length });
}
const sum = k => list.reduce((a, f) => a + f[k], 0);
writeFileSync(join(OUT, "index.json"), JSON.stringify({ made, lat: "authalic", ellipsoid: "WGS84", source: opt("source", ATTR), attribution: ATTR, kind: "surfels", format: "mlt", encoding: SURFEL_ENCODING, minOrder, maxOrder, bounds, center, faces: list, tiles: sum("tiles"), bytes: sum("bytes") }, null, "\t") + "\n");
if (!args.includes("--keep-work")) rmSync(WORK, { recursive: true });
console.log(ostat, `${((performance.now() - t0) / 1000).toFixed(1)} 秒`);
