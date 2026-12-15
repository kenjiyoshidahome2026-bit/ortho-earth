// t-healpix-demdiff-v4: 標高の版 4（隣の画素の予測＋勾配で切り替える算術符号・src/elevation/healpixdemdiff.ts）の検定。
// 守るもの＝①往復で符号化の復号値と同じ・誤差 ±tol 刻み以内 ②無効（NaN）の画素・全部無効＝null ③大きい残差（逃がしの記号）と崖
// ④版 3 より小さい（同じ予測・同じ誤差）⑤平らな所はほぼ 0 バイト ⑥刻み 2^e（e≠0）と予測なし ⑦壊れた中身は例外
// node tests/healpix-demdiff-v4.mjs
import zlib from "node:zlib";
const { hpxUpsampleSub, encodeHpxDemDiff3, encodeHpxDemDiff4, decodeHpxDemDiff, hpxDemDiffV3, hpxDemDiffWidth } = await import("../src/elevation/healpixdemdiff.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const W = 128;
const terrain = (f, noise) => { const h = new Float32Array(W * W); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) h[y * W + x] = Math.round(f(x, y) + (rnd() - 0.5) * noise); return h; };
const check = (h, pred, e, gap, tol, name) => {
	const r = encodeHpxDemDiff4(h, pred, W, e, gap, tol), d = decodeHpxDemDiff(r.bytes, pred), unit = 2 ** e;
	let same = true, maxErr = 0;
	for (let i = 0; i < h.length; i++) { if ((d[i] === d[i]) !== (h[i] === h[i]) || (d[i] === d[i] && d[i] !== r.recon[i])) same = false; if (h[i] === h[i]) maxErr = Math.max(maxErr, Math.abs(d[i] - Math.round(h[i] / unit) * unit)); }
	ok(same, `${name}：復号＝符号化の復号値`);
	ok(maxErr <= tol * unit + 1e-9, `${name}：誤差 ${maxErr} ≤ ${tol * unit}`);
	return r;
};
// 山：祖先（gap 2）から予測・±1 m
const mount = (x, y) => 1500 + 900 * Math.sin(x / 19) * Math.cos(y / 13) + 120 * Math.sin(x / 3.3 + y / 5.1);
const anc = terrain((x, y) => mount(x * 4, y * 4), 0), h = terrain((x, y) => mount(x / 4 + 32 * 0, y / 4), 5);
const pred = hpxUpsampleSub(anc, 0, 2, W, 1);
const r4 = check(h, pred, 0, 2, 1, "山・予測あり・±1 m");
ok(r4.bytes[2] === 4 && hpxDemDiffWidth(r4.bytes) === W && hpxDemDiffV3(r4.bytes)?.gap === 2, "頭：版 4・幅・gap");
const r3 = encodeHpxDemDiff3(h, pred, W, 0, 2, 1), z3 = zlib.deflateRawSync(r3.bytes, { level: 9 }).length, z4 = zlib.deflateRawSync(r4.bytes, { level: 9 }).length;
ok(z4 < z3, `版 4 は版 3 より小さい（${z4} < ${z3} バイト）`);
// 平ら（同じ高さ）：ほぼ 0 バイト
const flat = check(terrain(() => 37, 0), null, 0, 2, 1, "平ら・予測なし");
ok(flat.bytes.length < 9 + 200, `平らな ${W}×${W} は ${flat.bytes.length} バイト`);
// 無効の画素・崖（大きい残差＝逃がし）・海の上の島
const cliff = terrain((x, y) => (x > 64 ? 4200 : 10) + y, 0); for (let i = 0; i < cliff.length; i++) if ((i % W) < 20 && ((i / W) | 0) % 7 < 3) cliff[i] = NaN;
check(cliff, null, 0, 2, 1, "崖と無効の画素");
check(cliff, pred, 0, 2, 0, "崖・予測あり・±0（可逆）");
// 予測の一部が NaN（予測 0 で持つ）
const pn = Float32Array.from(pred); for (let i = 0; i < 3000; i++) pn[i] = NaN;
check(h, pn, 0, 2, 1, "予測の一部が無効");
// 刻み 2^e：e＝2（4 m・±4 m）と e＝-2（0.25 m）
check(terrain((x, y) => mount(x, y), 3), null, 2, 2, 1, "刻み 4 m");
check(terrain((x, y) => mount(x, y) / 10, 1), null, -2, 1, 1, "刻み 0.25 m・gap 1");
// 全部無効＝null
ok(encodeHpxDemDiff4(new Float32Array(W * W).fill(NaN), null, W, 0, 2, 1) === null, "全部無効は null");
// 壊れた中身
let threw = false; try { decodeHpxDemDiff(r4.bytes.subarray(0, 10), pred); } catch { threw = true; } ok(threw, "短すぎる中身は例外");
if (fails) { console.error(`${fails} 件失敗`); process.exit(1); } else console.log("全部通った");
