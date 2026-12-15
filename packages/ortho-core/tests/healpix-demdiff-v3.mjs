// hpxd 版 3（段飛ばし・刻み 2^e m・予測は gap 段上の祖先）の符号化と、読み口（hpxdem.ts）の orderStep（2026-12-10）
import assert from "node:assert/strict";
import { hpxUpsampleSub, hpxUpsampleQuadrant, encodeHpxDemDiff3, decodeHpxDemDiff, hpxDemDiffV3 } from "../src/elevation/healpixdemdiff.ts";
import { createHpxDem } from "../src/elevation/hpxdem.ts";

const W = 16;
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const field = (k, n) => { const h = new Float32Array(W * W); for (let i = 0; i < h.length; i++) h[i] = 500 + 300 * Math.sin((n * 7 + i) / 13) + rnd() * 40 * (k + 1); return h; };

// gap 1 の hpxUpsampleSub は hpxUpsampleQuadrant と同じ（刻み 1 m）
{ const p = field(1, 3); for (let q = 0; q < 4; q++) assert.deepEqual(hpxUpsampleSub(p, q, 1, W, 1), hpxUpsampleQuadrant(p, q, W, 1)); }

// 符号化 → 復号：誤差は刻みの半分以内
const files = new Map(), recon = new Map();
const put = (k, n, h, anc, e) => {
	const pred = anc ? hpxUpsampleSub(anc, n & 15, 2, W, 2 ** e) : null, r = encodeHpxDemDiff3(h, pred, W, e, 2, 0);
	const d = decodeHpxDemDiff(r.bytes, pred);
	for (let i = 0; i < h.length; i++) { assert.ok(Math.abs(d[i] - h[i]) <= 2 ** e / 2 + 1e-6); assert.equal(d[i], r.recon[i]); }
	assert.deepEqual(hpxDemDiffV3(r.bytes), { unit: 2 ** e, gap: 2 });
	files.set(`${k}/${n}`, r.bytes); recon.set(`${k}/${n}`, r.recon);
};
const root = 5, h1 = field(1, root); put(1, root, h1, null, 4);
for (let i = 0; i < 16; i++) put(3, root * 16 + i, field(3, root * 16 + i), recon.get(`1/${root}`), 0);

// 読み口：段 1・3 だけの束（orderStep 2）。段 2 は引き伸ばし（stored false）、段 3 は復号値そのもの
const deflate = async b => new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
const dem = createHpxDem({ index: { minOrder: 1, maxOrder: 3, rootOrder: 1, width: W, attribution: null, made: null, source: null, fine: null, step: 2, faces: [], bytes: 0 },
	fetchRaw: async (o, n) => { const b = files.get(`${o}/${n}`); return b ? deflate(b) : null; } });
for (const n of [root * 16, root * 16 + 5, root * 16 + 15]) {
	const t = await dem.tile(3, n);
	assert.ok(t.stored); assert.deepEqual(Array.from(t.h), Array.from(recon.get(`3/${n}`)));
}
const t2 = await dem.tile(2, root * 4 + 1);
assert.equal(t2.stored, false);
assert.equal(await dem.tile(3, 0), null);   // 祖先の無い所
console.log("healpix-demdiff-v3: all passed");
