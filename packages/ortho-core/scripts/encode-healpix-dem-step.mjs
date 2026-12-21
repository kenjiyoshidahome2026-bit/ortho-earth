#!/usr/bin/env node
// 標高の EqualTiles を「段飛ばし」の形（hpxd 版 3・src/elevation/healpixdemdiff.ts）へ作る（2026-12-10・Kenji「DEM は奇数の段 N1/3/5/7/9・刻み 64/16/4/1 m・親は 2 段上の差分」）。
// 元＝bake-healpix-dem.mjs の原版（可逆 WebP・mapbox の符号化・Norder 2..9）。持つ段は --orders（既定 1,3,5,7,9）だけ。
//   いちばん粗い段（起点）は高さそのもの、その下は「復号した 2 段上の祖先」の 1/16 の升を 4 倍に引き伸ばした予測との差。刻みは段ごと（--units＝2 の冪の指数・既定 6,6,4,2,0＝64/64/16/4/1 m）。
//   原版より粗い段（N1）は子 4 枚の 2×2 平均。粗い段（--sea-max 以下）の無い画素（海）は --sea（bake-healpix-elev.mjs の altpbf・海底込み）で埋める。
//   平らなタイルは省かない（祖先が必ず束に在る＝読む側の予測が祖先の復号値だけで決まる）。
// 使い方（repo の根から・HPX_AUTHALIC は原版と合わせる）:
//   node packages/ortho-core/scripts/encode-healpix-dem-step.mjs --in=<原版> --out=<出力> --sea=<elev> [--sea-max=5] [--orders=1,3,5,7,9] [--units=6,6,4,2,0] [--check=100]
//   束ねる：node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=<出力> --out=<束>
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { decode as decodeAltpbf } from "altpbf";
import { hpxPath, hpxLatMismatch, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";
import { decodeMapboxRGBA, hpxParentDem } from "../src/elevation/healpixdem.ts";
import { hpxUpsampleSub, encodeHpxDemDiff3, decodeHpxDemDiff } from "../src/elevation/healpixdemdiff.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const IN = path.resolve(ROOT, opt("in", "bake-out/hpx/dem")), OUT = path.resolve(ROOT, opt("out", "bake-out/hpx/dem-step"));
const SEA = opt("sea", null) && path.resolve(ROOT, opt("sea")), SEA_MAX = +opt("sea-max", 5), CHECK = +opt("check", 100);
const ORDERS = opt("orders", "1,3,5,7,9").split(",").map(Number), UNITS = opt("units", "6,6,4,2,0").split(",").map(Number);
const IDX = JSON.parse(fs.readFileSync(path.join(IN, "index.json"), "utf8"));
{ const m = hpxLatMismatch(IDX.lat, IDX.ellipsoid); if (m) { console.error(`[hpxd3] ${m}`); process.exit(1); } }
if (IDX.format !== "webp" || IDX.encoding !== "mapbox") throw new Error(`${IN}: 原版（format webp・encoding mapbox）ではない`);
const W = IDX.width, STEP = ORDERS[1] - ORDERS[0];
if (ORDERS.length !== UNITS.length || ORDERS.some((k, i) => i && k - ORDERS[i - 1] !== STEP) || !(STEP >= 1 && STEP <= 4)) throw new Error("--orders は等間隔（間隔 1〜4）・--units と同じ数");
if (ORDERS.at(-1) > IDX.maxOrder) throw new Error(`原版は Norder ${IDX.maxOrder} まで`);
const unitOf = k => UNITS[ORDERS.indexOf(k)];

const mastFile = (k, n) => path.join(IN, hpxPath(k, n, "webp"));
async function readMaster(k, n) {
	const f = mastFile(k, n); if (!fs.existsSync(f)) return null;
	const { data, info } = await sharp(f).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	if (info.width !== W || info.height !== W) throw new Error(`${f} が ${info.width}x${info.height}`);
	const h = decodeMapboxRGBA(data);
	// GEL の海＝ちょうど 0 m＝無し（下の海底で埋める）。海の無い原版（月・2026-12-21）は目録に zeroIsNoData: false＝0 m も高さのまま
	if (IDX.zeroIsNoData !== false) for (let i = 0; i < h.length; i++) if (Math.abs(h[i]) < 0.05) h[i] = NaN;
	return h;
}
async function readSea(k, n) {
	if (!SEA || k > SEA_MAX) return null;
	const f = path.join(SEA, hpxPath(k, n, "altpbf")); if (!fs.existsSync(f)) return null;
	let b = fs.readFileSync(f); if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
	const t = await decodeAltpbf(new Blob([b]));
	if (t.width !== W) throw new Error(`${f} の幅 ${t.width}`);
	return t.data;
}
/** 段 k・npix n の標高（Float32・NaN＝無し）。原版より粗い段は子 4 枚の平均 */
async function readTile(k, n) {
	let h;
	if (k < IDX.minOrder) { const ch = []; for (let i = 0; i < 4; i++) ch.push(await readTile(k + 1, n * 4 + i)); h = hpxParentDem(ch, W); }
	else h = await readMaster(k, n);
	const sea = await readSea(k, n);
	if (!sea) return h;
	const out = h ?? new Float32Array(W * W).fill(NaN);
	for (let i = 0; i < out.length; i++) if (out[i] !== out[i]) out[i] = sea[i];
	return out;
}
const written = [], perOrder = {};
function writeOut(k, n, bytes) {
	const z = zlib.deflateRawSync(bytes, { level: 9 }), rel = hpxPath(k, n, "hpxd"), file = path.join(OUT, rel);
	fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, z);
	written.push(rel); const o = (perOrder[k] ??= { tiles: 0, bytes: 0 }); o.tiles++; o.bytes += z.length;
}
const SUB = 4 ** STEP - 1;
let nDone = 0; const t0 = Date.now();
async function walk(k, n, anc) {
	const h = await readTile(k, n); if (!h) return;
	const e = unitOf(k), pred = anc ? hpxUpsampleSub(anc, n & SUB, STEP, W, 2 ** e) : null;
	const r = encodeHpxDemDiff3(h, pred, W, e, STEP, 0); if (!r) return;
	writeOut(k, n, r.bytes);
	if (++nDone % 500 === 0) console.log(`  ${nDone} 枚・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
	if (k + STEP <= ORDERS.at(-1)) for (let i = 0; i <= SUB; i++) await walk(k + STEP, n * (SUB + 1) + i, r.recon);
}
// --shard=i/m：起点の段のタイルのうち n % m === i だけ焼く（別プロセスで並べる・出力は消さない・目録は index-part{i}.json・後で --merge=m で 1 本にする）
const SHARD = opt("shard", null)?.split("/").map(Number) ?? null, MERGE = opt("merge", null) && +opt("merge");
if (MERGE) {
	const parts = Array.from({ length: MERGE }, (_, i) => JSON.parse(fs.readFileSync(path.join(OUT, `index-part${i}.json`), "utf8")));
	const ix = { ...parts[0], made: new Date().toISOString(), tiles: parts.flatMap(p => p.tiles), orders: {} };
	const kk = rel => { const m = /^Norder(\d+)\/Dir\d+\/Npix(\d+)/.exec(rel); return +m[1] * 2 ** 40 + +m[2]; }; ix.tiles.sort((a, b) => kk(a) - kk(b));
	for (const p of parts) for (const [k, o] of Object.entries(p.orders)) { const t = (ix.orders[k] ??= { tiles: 0, bytes: 0 }); t.tiles += o.tiles; t.bytes += o.bytes; }
	ix.bytes = Object.values(ix.orders).reduce((s, o) => s + o.bytes, 0);
	fs.writeFileSync(path.join(OUT, SHARD ? `index-part${SHARD[0]}.json` : "index.json"), JSON.stringify(ix)); console.log(`[hpxd3] 目録を 1 本に：${ix.tiles.length} 枚・${(ix.bytes / 1e6).toFixed(1)} MB`); process.exit(0);
}
if (!SHARD) fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
console.log(`[hpxd3] ${path.relative(ROOT, IN)} → ${path.relative(ROOT, OUT)}・段 ${ORDERS.join("/")}・刻み ${UNITS.map(e => 2 ** e).join("/")} m${SEA ? `・海は Norder ${SEA_MAX} まで ${path.basename(SEA)}` : ""}`);
for (let n = 0; n < 12 * 4 ** ORDERS[0]; n++) if (!SHARD || n % SHARD[1] === SHARD[0]) await walk(ORDERS[0], n, null);
const key = rel => { const m = /^Norder(\d+)\/Dir\d+\/Npix(\d+)/.exec(rel); return +m[1] * 2 ** 40 + +m[2]; };
written.sort((a, b) => key(a) - key(b));
const bytes = Object.values(perOrder).reduce((s, o) => s + o.bytes, 0);
fs.writeFileSync(path.join(OUT, SHARD ? `index-part${SHARD[0]}.json` : "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: `${IDX.source}（段飛ばし・段 ${ORDERS.join("/")}・刻み ${UNITS.map(e => 2 ** e).join("/")} m）`, attribution: IDX.attribution, kind: "raster-dem", format: "hpxd", encoding: "hpxd-v3", width: W, minOrder: ORDERS[0], rootOrder: ORDERS[0], maxOrder: ORDERS.at(-1), orderStep: STEP, units: Object.fromEntries(ORDERS.map((k, i) => [k, 2 ** UNITS[i]])), box: IDX.box, orders: perOrder, bytes, tiles: written }) + "\n");
console.log(`[hpxd3] ${written.length} 枚・${(bytes / 1e6).toFixed(1)} MB・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
for (const k of Object.keys(perOrder).sort((a, b) => a - b)) console.log(`  Norder ${k}：${perOrder[k].tiles} 枚・${(perOrder[k].bytes / 1e6).toFixed(1)} MB・1 枚平均 ${(perOrder[k].bytes / perOrder[k].tiles / 1e3).toFixed(1)} KB`);
// 読み戻し：祖先から順に復号し、元との差が刻みの半分以内か
let worst = 0, nc = 0;
for (let c = 0; c < Math.min(CHECK, written.length); c++) {
	const rel = written[Math.floor(Math.random() * written.length)], m = /^Norder(\d+)\/Dir\d+\/Npix(\d+)/.exec(rel), k = +m[1], i = +m[2];
	let recon = null;
	for (const j of ORDERS) {
		if (j > k) break;
		const ij = Math.floor(i / 4 ** (k - j)), b = zlib.inflateRawSync(fs.readFileSync(path.join(OUT, hpxPath(j, ij, "hpxd"))));
		recon = decodeHpxDemDiff(b, recon ? hpxUpsampleSub(recon, ij & SUB, STEP, W, 2 ** unitOf(j)) : null);
	}
	const h = await readTile(k, i), lim = 2 ** unitOf(k) / 2 + 1e-6;
	for (let p = 0; p < h.length; p++) { const a = h[p], b = recon[p]; if ((a === a) !== (b === b)) { worst = Infinity; break; } if (a === a) worst = Math.max(worst, Math.abs(a - b) - lim); }
	nc++;
}
console.log(`  読み戻し ${nc} 枚：刻みの半分を超えた最大 ${worst <= 0 ? 0 : worst.toFixed(3)} m ${worst <= 0 ? "OK" : "✗"}`);
if (worst > 0) process.exit(1);
