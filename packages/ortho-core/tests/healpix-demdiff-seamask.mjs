// t-healpix-demdiff-seamask: encode-healpix-demdiff.mjs の --sea-mask（外洋の升目の 0 m 前後の雑音を海にする・2026-12-03 孀婦岩の升目）の検定。
// 守るもの＝①箱の中の低い画素は無し（高い岩は残る）②済んだ出力に掛け直した結果＝最初から掛けた結果とバイト単位で同じ（古い枝の出力が残らない）
// ③箱から遠いタイルは掛けない時と 1 バイトも変わらない ④読み戻しの検定が通る。node tests/healpix-demdiff-seamask.mjs
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import zlib from "node:zlib"; import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
const { hpxPath, nestToLonLat, cellOf, hpxPixelLonLat, lonLatToNest } = await import("../src/healpix.ts");
const { encodeMapboxRGBA } = await import("../src/elevation/healpixdem.ts");
const { hpxUpsampleQuadrant, decodeHpxDemDiff, hpxDemDiffDiv } = await import("../src/elevation/healpixdemdiff.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const ENC = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/encode-healpix-demdiff.mjs");
const T = fs.mkdtempSync(path.join(os.tmpdir(), "seamask-")), W = 16, BOX = [140, 29, 141, 30], ROCK = [140.34, 29.79];
// 原版：Norder 2〜7。箱の中は −1〜3 m の雑音（真ん中に 90 m の岩）、外は 250〜390 m
const tiles = [], near = (k, n, r) => { const c = nestToLonLat(k, n); return Math.abs(c[0] - 140.5) < r && Math.abs(c[1] - 29.5) < r; };
for (let k = 2; k <= 7; k++) for (let n = 0; n < 12 * 4 ** k; n++) {
	if (k >= 4 && !near(k, n, k >= 6 ? 2.5 : 6)) continue;
	const cell = cellOf(k, n), h = new Float32Array(W * W), ll = [0, 0];
	for (let r = 0; r < W; r++) for (let x = 0; x < W; x++) {
		hpxPixelLonLat(k, cell, W, x, r, ll);
		const inb = ll[0] >= BOX[0] && ll[0] < BOX[2] && ll[1] >= BOX[1] && ll[1] < BOX[3], rock = Math.abs(ll[0] - ROCK[0]) < 0.05 && Math.abs(ll[1] - ROCK[1]) < 0.05;
		h[r * W + x] = inb ? (rock ? 90 : ((x * 7 + r * 3 + k) % 5) - 1) : 300 + Math.round(50 * Math.sin(ll[0]) + 40 * Math.cos(ll[1] * 3));
	}
	const f = path.join(T, "m", hpxPath(k, n, "webp")); fs.mkdirSync(path.dirname(f), { recursive: true });
	await sharp(Buffer.from(encodeMapboxRGBA(h)), { raw: { width: W, height: W, channels: 4 } }).webp({ lossless: true }).toFile(f); tiles.push(hpxPath(k, n, "webp"));
}
fs.writeFileSync(path.join(T, "m", "index.json"), JSON.stringify({ format: "webp", encoding: "mapbox", width: W, minOrder: 2, maxOrder: 7, tiles, source: "t", attribution: "t" }));
const run = (out, ...extra) => { const r = spawnSync(process.execPath, [ENC, `--in=${T}/m`, `--out=${T}/${out}`, "--tol=1", "--zero-nodata", "--jobs=2", "--check=60", ...extra], { encoding: "utf8" }); if (r.status) console.error(r.stdout, r.stderr); return r; };
const MASK = `--sea-mask=${BOX.join(",")}`;
ok(run("A").status === 0, "掛けない版を作れる");
fs.cpSync(path.join(T, "A"), path.join(T, "B"), { recursive: true });
const rb = run("B", MASK);
ok(rb.status === 0 && /読み戻し.*OK/.test(rb.stdout) && /作り直した枝 \d+ 本/.test(rb.stdout), "済んだ出力に掛け直せる（読み戻し OK）");
ok(run("C", MASK).status === 0, "最初から掛けた版を作れる");
const files = d => { const o = new Map(); const walk = p => { for (const e of fs.readdirSync(p, { withFileTypes: true })) { const q = path.join(p, e.name); if (e.isDirectory()) walk(q); else if (e.name.endsWith(".hpxd")) o.set(path.relative(path.join(T, d), q), fs.readFileSync(q)); } }; walk(path.join(T, d)); return o; };
const A = files("A"), B = files("B"), C = files("C");
ok(B.size === C.size && [...C].every(([k, v]) => B.get(k)?.equals(v)), `掛け直し＝最初から掛けた版（${C.size} 枚・バイト単位）`);
let far = 0, farSame = 0;
for (const [k, v] of A) { const m = k.match(/Norder(\d+)\/Dir\d+\/Npix(\d+)/), c = nestToLonLat(+m[1], +m[2]); if (+m[1] >= 5 && Math.hypot(c[0] - 140.5, c[1] - 29.5) > 2.2) { far++; if (C.get(k)?.equals(v)) farSame++; } }
ok(far > 0 && far === farSame, `箱から遠いタイルは変わらない（${farSame}/${far}）`);
const decode = (d, lon, lat, K = 7) => { const n = lonLatToNest(lon, lat, K); let r = null; for (let j = 2; j <= K; j++) { const ij = Math.floor(n / 4 ** (K - j)), f = path.join(T, d, hpxPath(j, ij, "hpxd")); if (!fs.existsSync(f)) { r = r && hpxUpsampleQuadrant(r, ij & 3, W); continue; } const b = zlib.inflateRawSync(fs.readFileSync(f)); r = decodeHpxDemDiff(b, j === 2 ? null : hpxUpsampleQuadrant(r, ij & 3, W, hpxDemDiffDiv(b))); } return r; };
const stat = h => { let nan = 0, low = 0, mx = -Infinity; for (const v of h) { if (v !== v) nan++; else { if (v <= 30) low++; mx = Math.max(mx, v); } } return { nan, low, mx }; };
const a = stat(decode("A", 140.5, 29.5)), c = stat(decode("C", 140.5, 29.5)), rk = stat(decode("C", ...ROCK));
ok(a.low > 100 && c.low === 0 && c.nan > 200, `箱の中の低い画素は無しになる（前 ${a.low} 画素 → ${c.low}・無し ${c.nan}）`);
ok(rk.mx >= 89, `箱の中でも高い岩は残る（${rk.mx} m）`);
fs.rmSync(T, { recursive: true, force: true });
if (fails) { console.error(`${fails} 件 失敗`); process.exit(1); } else console.log("全部通った");
