// t-healpix-demdiff: 標高の「親との差」の形（src/elevation/healpixdemdiff.ts）の検定。
// 守るもの＝①往復で誤差 ±tol 以内（整数 m）②閉ループ＝段を下っても誤差がたまらない ③無効（NaN）の画素はマスクで往復・全部無効は null
// ④引き伸ばしの向き（象限 i＝列 i&1・行 i>>1）⑤滑らかな所はほぼ 0 の記号になる（縮む）
// ⑥版 2（高さの単位 1/div m）＝細かい刻みの往復・版 1 とバイト単位で同じ（div 1）・段ごとに div を混ぜても閉ループ。
// node tests/healpix-demdiff.mjs
import zlib from "node:zlib";
const { hpxUpsampleQuadrant, encodeHpxDemDiff, decodeHpxDemDiff, hpxDemDiffWidth, hpxDemDiffDiv } = await import("../src/elevation/healpixdemdiff.ts");
const { hpxParentDem } = await import("../src/elevation/healpixdem.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const W = 64;
// 合成の地形：最も細かい段（W·4 四方＝3 段ぶん）を整数 m で作り、2×2 平均で親を作る
const S = W * 8, fine = new Float32Array(S * S);
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) fine[y * S + x] = Math.round(800 + 600 * Math.sin(x / 37) * Math.cos(y / 23) + 40 * Math.sin(x / 3.1 + y / 4.7) + (rnd() - 0.5) * 6);
const cut = (A, AS, ox, oy) => { const t = new Float32Array(W * W); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) t[y * W + x] = A[(oy + y) * AS + ox + x]; return t; };
// 段 3（最も細かい）＝ 8×8 枚 → 段 2 ＝ 4×4 → 段 1 ＝ 2×2 → 段 0 ＝ 1。NESTED の順は「象限 i＝列 i&1・行 i>>1」を 4 分木で
const L3 = new Map();
const nest = (x, y, lvl) => { let n = 0; for (let b = lvl - 1; b >= 0; b--) n = n * 4 + (((y >> b) & 1) << 1 | ((x >> b) & 1)); return n; };
for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) L3.set(nest(x, y, 3), cut(fine, S, x * W, y * W));
const up = m => { const o = new Map(); const ks = new Set([...m.keys()].map(n => n >> 2)); for (const p of ks) { const h = hpxParentDem([0, 1, 2, 3].map(i => m.get(p * 4 + i)), W); for (let i = 0; i < h.length; i++) if (h[i] === h[i]) h[i] = Math.round(h[i]); o.set(p, h); } return o; };
const L2 = up(L3), L1 = up(L2), L0 = up(L1), LV = [L0, L1, L2, L3];
const sizes = [];
for (const tol of [0, 1, 2]) {
	const recon = new Map(); let worst = 0, zeros = 0, total = 0, raw = 0, packed = 0;
	for (let k = 0; k <= 3; k++) for (const [n, h] of LV[k]) {
		const pred = k === 0 ? null : hpxUpsampleQuadrant(recon.get(`${k - 1}/${n >> 2}`), n & 3, W);
		const e = encodeHpxDemDiff(h, pred, W, tol);
		const d = decodeHpxDemDiff(e.bytes, pred);
		for (let i = 0; i < h.length; i++) { worst = Math.max(worst, Math.abs(d[i] - h[i])); if (d[i] !== e.recon[i]) worst = Infinity; }
		if (k === 3) { for (let i = 7; i < e.bytes.length; i++) { total++; if (e.bytes[i] === 0) zeros++; } raw += W * W * 2; packed += zlib.deflateRawSync(e.bytes, { level: 9 }).length; }
		recon.set(`${k}/${n}`, e.recon);
	}
	ok(worst <= tol, `tol ${tol}：4 段を親から順に往復して誤差の最大 ${worst} m ≤ ${tol}（閉ループ＝たまらない）`);
	console.log(`   最も細かい段：記号 0 の割合 ${(zeros / total).toFixed(2)}・Int16 の生 比 ${(packed / raw).toFixed(3)}`);
	sizes.push(packed);
}
ok(sizes[0] > sizes[1] && sizes[1] > sizes[2], `tol を上げるほど縮む（${sizes.join(" > ")} バイト）`);
// 引き伸ばしの向き：親を象限ごとに違う一定値にすると、子の予測はその値（端の補間を除いた中ほど）
{
	const P = new Float32Array(W * W); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) P[y * W + x] = (y >= W / 2 ? 2 : 0) + (x >= W / 2 ? 1 : 0);
	const good = [0, 1, 2, 3].every(i => hpxUpsampleQuadrant(P, i, W)[(W / 2) * W + W / 2] === i);
	ok(good, "象限 i＝列 i&1・行 i>>1（hpxParentDem と同じ）");
	ok(hpxUpsampleQuadrant(null, 0, W).every(v => v !== v), "親が無い＝予測はすべて NaN（高さそのものを持つ）");
}
// 無効の画素
{
	const h = new Float32Array(W * W).map((_, i) => (i % 7 === 0 ? NaN : 100 + (i % W)));
	const e = encodeHpxDemDiff(h, null, W, 1), d = decodeHpxDemDiff(e.bytes, null);
	ok(d.every((v, i) => (v !== v) === (h[i] !== h[i]) && (v !== v || Math.abs(v - h[i]) <= 1)), "無効の画素はマスクで往復・有効は ±1 m");
	ok(encodeHpxDemDiff(new Float32Array(16).fill(NaN), null, 4, 1) === null, "全部無効＝null（タイルを作らない）");
	ok(hpxDemDiffWidth(e.bytes) === W, "幅を頭から読める");
	let threw = false; try { decodeHpxDemDiff(new Uint8Array([1, 2, 3, 4, 5, 6, 7]), null); } catch { threw = true; }
	ok(threw, "hpxd でない中身は拒む");
}
// 版 2：高さの単位 1/div m（日本の地理院 10 m 標高＝0.1 m まで持つ・2026-12-02）
{
	// 0.1 m の値を持つ細かい地形（平らな街の 1 m 未満の起伏）
	const F = new Map(); let s2 = 11; const r2 = () => (s2 = (s2 * 16807) % 2147483647) / 2147483647;
	const S2 = W * 2, g = new Float32Array(S2 * S2);
	for (let y = 0; y < S2; y++) for (let x = 0; x < S2; x++) g[y * S2 + x] = Math.round((20 + 3 * Math.sin(x / 9) + 0.6 * Math.cos(y / 5) + (r2() - 0.5) * 0.4) * 10) / 10;
	for (let i = 0; i < 4; i++) F.set(i, cut(g, S2, (i & 1) * W, (i >> 1) * W));
	const P = hpxParentDem([0, 1, 2, 3].map(i => F.get(i)), W);
	for (const [div, tol, lim] of [[4, 0, 0.125], [10, 1, 0.1], [10, 0, 0.05]]) {
		let worst = 0, same = true;
		// 親は版 1（整数 m・全球の原版と同じ）・子は版 2＝段ごとに div を混ぜる
		const pe = encodeHpxDemDiff(P, null, W, 1, 1), pr = decodeHpxDemDiff(pe.bytes, null);
		same = same && pe.bytes[2] === 1 && hpxDemDiffDiv(pe.bytes) === 1;
		for (let i = 0; i < 4; i++) {
			const h = F.get(i), pred = hpxUpsampleQuadrant(pr, i, W, div), e = encodeHpxDemDiff(h, pred, W, tol, div);
			const d = decodeHpxDemDiff(e.bytes, hpxUpsampleQuadrant(pr, i, W, hpxDemDiffDiv(e.bytes)));
			same = same && e.bytes[2] === 2 && hpxDemDiffDiv(e.bytes) === div && hpxDemDiffWidth(e.bytes) === W;
			for (let j = 0; j < h.length; j++) { worst = Math.max(worst, Math.abs(d[j] - h[j])); if (d[j] !== e.recon[j]) same = false; }
		}
		ok(same && worst <= lim + 1e-4, `版 2 div ${div}・tol ${tol}：親（版 1）から子を往復して誤差の最大 ${worst.toFixed(3)} m ≤ ${lim}（復号＝符号化の復号値）`);
	}
	// 閉ループ：div 4 で 4 段下っても誤差はたまらない（上の合成地形を 1/4 m に）
	{
		const q4 = m => new Map([...m].map(([n, h]) => [n, h.map(v => v + 0.3 * Math.sin(v))]));
		const LVq = LV.map(q4), recon = new Map(); let worst = 0;
		for (let k = 0; k <= 3; k++) for (const [n, h] of LVq[k]) {
			const pred = k === 0 ? null : hpxUpsampleQuadrant(recon.get(`${k - 1}/${n >> 2}`), n & 3, W, 4);
			const e = encodeHpxDemDiff(h, pred, W, 0, 4), d = decodeHpxDemDiff(e.bytes, pred);
			for (let i = 0; i < h.length; i++) worst = Math.max(worst, Math.abs(d[i] - h[i]));
			recon.set(`${k}/${n}`, e.recon);
		}
		ok(worst <= 0.125 + 1e-4, `版 2 div 4：4 段を親から順に往復して誤差の最大 ${worst.toFixed(3)} m ≤ 0.125（閉ループ）`);
	}
	// div 1 は版 1 とバイト単位で同じ（既存の全球の束を作り直さない）
	{
		const h = L3.get(5), pred = hpxUpsampleQuadrant(L2.get(1), 1, W);
		const a = encodeHpxDemDiff(h, pred, W, 1), b = encodeHpxDemDiff(h, pred, W, 1, 1);
		ok(a.bytes[2] === 1 && a.bytes.length === b.bytes.length && a.bytes.every((v, i) => v === b.bytes[i]), "div 1＝版 1 のまま（バイト単位で同じ）");
		let threw = false; try { encodeHpxDemDiff(h, pred, W, 1, 0); } catch { threw = true; }
		ok(threw, "div は 1〜255");
	}
}
if (fails) { console.error(`${fails} failed`); process.exit(1); }
console.log("all passed");
