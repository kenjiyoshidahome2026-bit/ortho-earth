// elev（gpu/wgsl.ts）の速い道＝窓の縁の帯の外では一番上の層の 1 標本だけ引く。その値が、全部の層を引いて溶かす従来の式と同じであることを
// JS の写しで確かめる（層の入れ子・縁の帯・層なしの組み合わせ）。あわせて WGSL に速い道が残っていることと、縁の帯では従来の式へ落ちることを見る。
import assert from "node:assert/strict";
import { FILL_WGSL } from "../src/gpu/wgsl.ts";

const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a, b, f) => a * (1 - f) + b * f;
const uvOf = (ll, b) => [(ll[0] - b[0]) / b[2], (ll[1] - b[1]) / b[3]];
const inside = uv => uv[0] >= 0 && uv[0] <= 1 && uv[1] >= 0 && uv[1] <= 1;
const fade = (uv, wDeg, b) => wDeg <= 0 ? 1 : Math.min(ss(0, wDeg / b[2], Math.min(uv[0], 1 - uv[0])), ss(0, wDeg / b[3], Math.min(uv[1], 1 - uv[1])));
// 層の値＝層ごとに違う滑らかな関数（どの層を引いたかが値で分かる）
const tex = k => ll => 100 * (k + 1) + 7 * Math.sin(ll[0] * (k + 3)) + 5 * Math.cos(ll[1] * (k + 2));
const L = { main: tex(0), far: tex(1), near: tex(2), fine: tex(3) };

function elevOld(ll, F, count) {
	const s = k => { count.n++; return L[k](ll); };
	const far = () => { if (!F.far) return 0; const uv = uvOf(ll, F.farB); return inside(uv) ? s("far") * fade(uv, F.farW, F.farB) : 0; };
	const uv = uvOf(ll, F.mainB);
	if (!inside(uv)) return far();
	let v = mix(far(), s("main"), fade(uv, F.mainW, F.mainB));
	if (!F.near) return v;
	const un = uvOf(ll, F.nearB);
	if (!inside(un)) return v;
	v = mix(v, s("near"), fade(un, F.nearW, F.nearB));
	if (!F.fine) return v;
	const uf = uvOf(ll, F.fineB);
	return inside(uf) ? mix(v, s("fine"), fade(uf, F.fineW, F.fineB)) : v;
}
function elevNew(ll, F, count) {
	const uv = uvOf(ll, F.mainB);
	if (!inside(uv)) return elevOld(ll, F, count);
	let inNear = false;
	if (F.near) {
		const un = uvOf(ll, F.nearB);
		if (inside(un)) {
			inNear = true;
			let inFine = false;
			if (F.fine) { const uf = uvOf(ll, F.fineB); if (inside(uf)) { inFine = true; if (fade(uf, F.fineW, F.fineB) >= 1) { count.n++; return L.fine(ll); } } }
			if (!inFine && fade(un, F.nearW, F.nearB) >= 1) { count.n++; return L.near(ll); }
		}
	}
	if (!inNear && fade(uv, F.mainW, F.mainB) >= 1) { count.n++; return L.main(ll); }
	return elevOld(ll, F, count);
}

const base = { mainB: [139, 35, 1, 1], mainW: 0.05, far: true, farB: [137, 33, 5, 5], farW: 0.2, near: true, nearB: [139.4, 35.4, 0.2, 0.2], nearW: 0.02, fine: true, fineB: [139.47, 35.47, 0.06, 0.06], fineW: 0.01 };
let rnd = 12345; const r = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
let fast = 0, total = 0, oldN = 0, newN = 0;
for (const F of [base, { ...base, fine: false }, { ...base, near: false, fine: false }, { ...base, far: false }, { ...base, mainW: 0 }]) {
	for (let i = 0; i < 4000; i++) {
		const tight = i % 2;   // 半分は中心の近く（足元の窓のあたり）
		const ll = tight ? [139.5 + (r() - 0.5) * 0.3, 35.5 + (r() - 0.5) * 0.3] : [138.8 + r() * 1.4, 34.8 + r() * 1.4];
		const a = { n: 0 }, b = { n: 0 };
		const vo = elevOld(ll, F, a), vn = elevNew(ll, F, b);
		assert.ok(Math.abs(vo - vn) < 1e-9, `elev differs at ${ll}: ${vo} vs ${vn}`);
		assert.ok(b.n <= a.n, "the fast path never samples more");
		total++; if (b.n === 1 && a.n > 1) fast++; oldN += a.n; newN += b.n;
	}
}
assert.ok(fast / total > 0.5, `most points take one sample (${fast}/${total})`);
assert.ok(newN < oldN * 0.7, `fewer samples overall (${newN} vs ${oldN})`);
// elevQ：4 隅を引く従来の式と、三角形の 3 頂点だけ引く式は同じ値（点が乗る側の三角形に無い 1 隅は式に出ない）
{
	const h = (x, y) => 50 + 9 * Math.sin(x * 1.7) + 4 * Math.cos(y * 2.3) + x * y;
	for (let i = 0; i < 5000; i++) {
		const gx = r(), gy = r(), h00 = h(0, 0), h10 = h(1, 0), h01 = h(0, 1), h11 = h(1, 1);
		const old = gx + gy < 1 ? h00 + gx * (h10 - h00) + gy * (h01 - h00) : h11 + (1 - gx) * (h01 - h11) + (1 - gy) * (h10 - h11);
		const lo = gx + gy < 1, hc = lo ? h00 : h11;
		const now = lo ? hc + gx * (h10 - hc) + gy * (h01 - hc) : hc + (1 - gx) * (h01 - hc) + (1 - gy) * (h10 - hc);
		assert.equal(old, now);
	}
}
assert.match(FILL_WGSL, /let pc = b0 \+ select\(st, vec2f\(0\.0\), lo\);/);
assert.match(FILL_WGSL, /fn elevQr\(/);
// WGSL の側：速い道（elevIn）と、縁の帯で落ちる従来の式の両方がある
assert.match(FILL_WGSL, /fn elevIn\(/);
assert.match(FILL_WGSL, /if \(!inNear && elevFadeAt\(uv\) >= 1\.0\) \{ return textureSampleLevel\(elevTex/);
assert.match(FILL_WGSL, /return elevNear\(ll, mix\(elevFar\(ll\), textureSampleLevel\(elevTex, elevSamp, uv, 0\.0\)\.r, elevFadeAt\(uv\)\)\);/);
console.log(`wgsl-elevfast OK (samples ${oldN} → ${newN})`);
