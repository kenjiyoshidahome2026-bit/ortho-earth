// t-healpix-rtin: EqualTiles の標高タイルの RTIN（src/elevation/hpxrtin.ts）の検定。
// 守るもの＝①格子のどの点でもメッシュの高さとの差が maxError 以内 ②平らなタイルは 2 枚の三角形 ③山は細かく・平地は粗く（頂点が減る）
// ④隣のタイルの縁の画素を渡すと、継ぎ目の角の高さが両側で一致・別々に分けても継ぎ目の差は 2·誤差 以内 ⑤スカート＝縁の辺ごとに壁 2 枚・回りの向きが揃う ⑥三角形が格子を隙間なく覆う。
// node tests/healpix-rtin.mjs
const { hpxCornerGrid, createRtin, rtinErrors, rtinMesh, rtinSkirt, hpxTileMesh } = await import("../src/elevation/hpxrtin.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const W = 64, G = W + 1;
// 左半分は平地（20 m・ほぼ一定）・右半分は山（数百 m の起伏）
const px = new Float32Array(W * W);
for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) px[y * W + x] = x < W / 2 ? 20 : Math.round(300 + 250 * Math.sin(x / 3.3) * Math.cos(y / 4.1) + (rnd() - 0.5) * 30);

// メッシュの高さを格子の各点で求める（三角形ごとに重心座標で塗る）
function meshHeights(m, h, G, n = m.nTri) {
	const out = new Float32Array(G * G).fill(NaN), hit = new Uint8Array(G * G);
	for (let t = 0; t < n; t++) {
		const [a, b, c] = [m.tri[3 * t], m.tri[3 * t + 1], m.tri[3 * t + 2]];
		const P = [a, b, c].map(v => [m.xy[2 * v], m.xy[2 * v + 1]]), H = P.map(([x, y]) => h[y * G + x]);
		const x0 = Math.min(...P.map(p => p[0])), x1 = Math.max(...P.map(p => p[0])), y0 = Math.min(...P.map(p => p[1])), y1 = Math.max(...P.map(p => p[1]));
		const d = (P[1][1] - P[2][1]) * (P[0][0] - P[2][0]) + (P[2][0] - P[1][0]) * (P[0][1] - P[2][1]);
		for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
			const l0 = ((P[1][1] - P[2][1]) * (x - P[2][0]) + (P[2][0] - P[1][0]) * (y - P[2][1])) / d, l1 = ((P[2][1] - P[0][1]) * (x - P[2][0]) + (P[0][0] - P[2][0]) * (y - P[2][1])) / d, l2 = 1 - l0 - l1;
			if (l0 < -1e-9 || l1 < -1e-9 || l2 < -1e-9) continue;
			out[y * G + x] = l0 * H[0] + l1 * H[1] + l2 * H[2]; hit[y * G + x] = 1;
		}
	}
	return { out, hit };
}
const signedArea = (m, t) => { const [a, b, c] = [m.tri[3 * t], m.tri[3 * t + 1], m.tri[3 * t + 2]]; return (m.xy[2 * b] - m.xy[2 * a]) * (m.xy[2 * c + 1] - m.xy[2 * a + 1]) - (m.xy[2 * c] - m.xy[2 * a]) * (m.xy[2 * b + 1] - m.xy[2 * a + 1]); };

const h = hpxCornerGrid(px, W), r = createRtin(G), err = rtinErrors(r, h);
for (const E of [0, 1, 5, 20]) {
	const m = rtinMesh(r, err, E), { out, hit } = meshHeights(m, h, G);
	let worst = 0, cover = 0; for (let i = 0; i < G * G; i++) { cover += hit[i]; worst = Math.max(worst, Math.abs(out[i] - h[i])); }
	ok(worst <= E + 1e-4, `①誤差 ${E} m：格子の最大のずれ ${worst.toFixed(3)} m（頂点 ${m.nVert}・三角形 ${m.nTri}）`);
	ok(cover === G * G, `⑥誤差 ${E} m：三角形が格子の全点を覆う`);
	const s0 = Math.sign(signedArea(m, 0)); let same = true; for (let t = 0; t < m.nTri; t++) if (Math.sign(signedArea(m, t)) !== s0) same = false;
	ok(same, `⑥誤差 ${E} m：三角形の回りの向きが揃う`);
}
{ const flat = hpxTileMesh(new Float32Array(W * W).fill(5), W, 1, { skirt: false }).mesh; ok(flat.nTri === 2 && flat.nVert === 4, `②平らなタイル＝三角形 ${flat.nTri}・頂点 ${flat.nVert}`); }
{
	const m = rtinMesh(r, err, 2); let L = 0, R = 0;
	for (let v = 0; v < m.nVert; v++) (m.xy[2 * v] < W / 2 ? L++ : R++);
	ok(L * 5 < R, `③平地は粗く・山は細かく：左（平地）の頂点 ${L}・右（山）の頂点 ${R}`);
}
// ④隣どうし（左右に並ぶ 2 枚）を縁の画素を渡して作ると、共有する縁の角の高さが一致
{
	const A = px, B = new Float32Array(W * W); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) B[y * W + x] = Math.round(500 + 200 * Math.sin((x + W) / 3.3) * Math.cos(y / 4.1));
	const col = (T, x) => Float32Array.from({ length: W }, (_, y) => T[y * W + x]);
	const hA = hpxCornerGrid(A, W, { right: col(B, 0) }), hB = hpxCornerGrid(B, W, { left: col(A, W - 1) });
	let d = 0; for (let y = 0; y < G; y++) d = Math.max(d, Math.abs(hA[y * G + W] - hB[y * G]));
	ok(d < 1e-4, `④継ぎ目の角の高さが両側で一致（最大差 ${d}）`);
	const hA0 = hpxCornerGrid(A, W), hB0 = hpxCornerGrid(B, W); let d0 = 0; for (let y = 0; y < G; y++) d0 = Math.max(d0, Math.abs(hA0[y * G + W] - hB0[y * G]));
	ok(d0 > 1, `④縁を渡さないと継ぎ目で食い違う（${d0.toFixed(1)} m）＝渡す意味がある`);
	// 継ぎ目の隙間：両側を別々に分けても、縁の上の高さの差は 2·誤差 以内＝スカートを 2·誤差 より深く垂らせば塞がる
	{
		// 1 枚の大きな地形を左右に切る：継ぎ目の近くは緩やか・右のタイルの奥だけ険しい＝両側で分け方が変わる
		const big = (x, y) => Math.round(200 + 80 * Math.sin(x / 9 + y / 13) + (x > W * 1.5 ? 120 * Math.sin(x / 2.1) * Math.cos(y / 2.7) : 0));
		const SA = new Float32Array(W * W), SB = new Float32Array(W * W);
		for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) { SA[y * W + x] = big(x, y); SB[y * W + x] = big(x + W, y); }
		const gA = hpxCornerGrid(SA, W, { right: col(SB, 0) }), gB = hpxCornerGrid(SB, W, { left: col(SA, W - 1) });
		for (const E of [2, 10]) {
			const mA = rtinMesh(r, rtinErrors(r, gA), E), mB = rtinMesh(r, rtinErrors(r, gB), E);
			const zA = meshHeights(mA, gA, G).out, zB = meshHeights(mB, gB, G).out;
			let gap = 0, va = 0, vb = 0; for (let y = 0; y < G; y++) gap = Math.max(gap, Math.abs(zA[y * G + W] - zB[y * G]));
			for (let v = 0; v < mA.nVert; v++) if (mA.xy[2 * v] === W) va++; for (let v = 0; v < mB.nVert; v++) if (mB.xy[2 * v] === 0) vb++;
			ok(gap <= 2 * E + 1e-4, `④誤差 ${E} m：継ぎ目の頂点 左 ${va}・右 ${vb}・縁の上の高さの差 ${gap.toFixed(2)} m ≤ 2·誤差（スカートの深さの目安）`);
		}
	}
	const hN = hpxCornerGrid(new Float32Array(W * W).fill(NaN), W); ok(hN.every(v => v === 0), "④全部無効は 0（海面）");
}
// ⑤スカート
{
	const m = rtinMesh(r, err, 5), s = rtinSkirt(m, G);
	let border = 0; for (let t = 0; t < m.nTri; t++) for (let j = 0; j < 3; j++) { const a = m.tri[3 * t + j], b = m.tri[3 * t + (j + 1) % 3]; const e = v => { const x = m.xy[2 * v], y = m.xy[2 * v + 1]; return (y === 0 ? 1 : 0) | (y === W ? 2 : 0) | (x === 0 ? 4 : 0) | (x === W ? 8 : 0); }; if (e(a) & e(b)) border++; }
	ok(s.nSkirtTri === border * 2, `⑤縁の辺 ${border} 本 → 壁 ${s.nSkirtTri} 枚`);
	let nS = 0; for (let v = 0; v < s.nVert; v++) nS += s.skirt[v]; ok(nS === s.nVert - m.nVert && s.skirt.subarray(0, m.nVert).every(v => !v), `⑤垂らした頂点 ${nS}（元の頂点には印なし）`);
	// 3D にして（スカート＝高さ −1000）辺ごとに向きを数える＝向きの揃った面なら、どの辺も両向きで 1 回ずつ（縁の下端だけは片向き）
	const cnt = new Map(); for (let t = 0; t < s.nTri; t++) for (let j = 0; j < 3; j++) { const a = s.tri[3 * t + j], b = s.tri[3 * t + (j + 1) % 3]; cnt.set(a + "," + b, (cnt.get(a + "," + b) || 0) + 1); }
	let dup = 0; for (const v of cnt.values()) if (v > 1) dup++;
	ok(dup === 0, "⑤同じ向きの辺が 2 度出ない＝壁も上の面と回りの向きが揃う");
	let closed = 0; for (const k of cnt.keys()) { const [a, b] = k.split(","); if (cnt.has(b + "," + a)) closed++; }
	ok(closed >= m.nTri, `⑤上の面と壁が辺を共有してつながる（両向きの辺 ${closed}）`);
}
// 512 画素（本番の幅）での頂点の数の目安
{
	const W5 = 512, P = new Float32Array(W5 * W5); for (let y = 0; y < W5; y++) for (let x = 0; x < W5; x++) P[y * W5 + x] = Math.round(800 + 600 * Math.sin(x / 41) * Math.cos(y / 29) + 30 * Math.sin(x / 5 + y / 7));
	const t0 = performance.now(), { mesh } = hpxTileMesh(P, W5, 4), ms = performance.now() - t0, t1 = performance.now(), fast = hpxTileMesh(P, W5, 4, { exact: false }).mesh, ms2 = performance.now() - t1;
	console.log(`  （速い見積もり：頂点 ${fast.nVert}・${ms2.toFixed(0)} ms）`);
	ok(mesh.nVert < 513 * 513 / 4, `512 画素・誤差 4 m：頂点 ${mesh.nVert}（全格子の ${(mesh.nVert / 513 / 513 * 100).toFixed(1)}%）・${ms.toFixed(0)} ms`);
}
let threw = false; try { createRtin(100); } catch { threw = true; } ok(threw, "格子の幅が 2^k+1 でなければ投げる");
// 面の高さ（rtinHeightAt）＝メッシュの三角形の面そのもの：各三角形の頂点・重心・辺の中点で、3 頂点の平面と同じ値。格子の点では元の高さとの差が maxError 以内
{
	const { rtinHeightAt } = await import("../src/elevation/hpxrtin.ts");
	const G = 65, T = G - 1, h = new Float32Array(G * G);
	for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) h[y * G + x] = 500 + 300 * Math.sin(x / 9) * Math.cos(y / 7) + 40 * Math.sin(x * y / 300);
	const r = createRtin(G), err = rtinErrors(r, h);
	for (const me of [0.5, 5, 50]) {
		const m = rtinMesh(r, err, me);
		let worst = 0;
		for (let t = 0; t < m.nTri; t++) {
			const v = [0, 1, 2].map(j => m.tri[t * 3 + j]), P = v.map(i => [m.xy[2 * i], m.xy[2 * i + 1], h[m.xy[2 * i + 1] * G + m.xy[2 * i]]]);
			for (const w of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1 / 3, 1 / 3, 1 / 3], [0.5, 0.5, 0], [0, 0.5, 0.5], [0.6, 0.1, 0.3]]) {
				const x = w[0] * P[0][0] + w[1] * P[1][0] + w[2] * P[2][0], y = w[0] * P[0][1] + w[1] * P[1][1] + w[2] * P[2][1], z = w[0] * P[0][2] + w[1] * P[1][2] + w[2] * P[2][2];
				worst = Math.max(worst, Math.abs(rtinHeightAt(h, err, G, me, x, y) - z));
			}
		}
		let dev = 0; for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) dev = Math.max(dev, Math.abs(rtinHeightAt(h, err, G, me, x, y) - h[y * G + x]));
		ok(worst < 1e-3 && dev <= me + 1e-3, `rtinHeightAt（誤差 ${me} m・${m.nTri} 枚）：三角形の面と同じ（差 ${worst.toExponential(1)}）・格子の点との差 ${dev.toFixed(2)} m`);
	}
	ok(rtinHeightAt(h, err, G, 5, -3, 999) === rtinHeightAt(h, err, G, 5, 0, T), "rtinHeightAt：外の点は縁へ寄せる");
}
{	// ⑥ 球の丸みと曲がった縁（hpxTangentGrid）：平らな海でも粗い段の大きな三角形は球の弦＝沈む・極に接するタイルの縁は経緯度で曲がる＝弦が隣の縁と水平に食い違う
	const { hpxTangentGrid } = await import("../src/elevation/hpxdem.ts");
	const Wq = 64, Gq = Wq + 1, flat = new Float32Array(Gq * Gq), r = createRtin(Gq);
	const tg = hpxTangentGrid(flat, Wq, 4, 3, 5, 16);   // Norder 4（1 辺 約 460 km）
	const mid = tg.h[(Wq / 2) * Gq + Wq / 2], corner = tg.h[0];
	ok(Math.abs(mid) < 1e-6 && corner < -2000 && corner > -12000 && Math.abs(tg.x[(Wq / 2) * Gq + Wq / 2]) < 1e-6, `丸みの高さ：中心 0・隅 ${corner.toFixed(0)} m（約 d²/2R）・中心の水平の位置 0`);
	const e0 = rtinErrors(r, flat), e1 = rtinErrors(r, tg.h, { x: tg.x, y: tg.y }), maxE = 1200;
	const m0 = rtinMesh(r, e0, maxE), m1 = rtinMesh(r, e1, maxE);
	ok(m0.nTri === 2 && m1.nTri > 8, `平らな海：標高だけなら 2 枚・丸み込みなら ${m1.nTri} 枚（誤差 ${maxE} m）`);
	// 極に接する Norder 6（面 10 の ix＝iy＝0＝南極）：縁が曲がる＝水平込みで測ると、平らでも縁が割れる
	const pole = hpxTangentGrid(flat, Wq, 10, 0, 0, 64), eh = rtinErrors(r, pole.h), ex = rtinErrors(r, pole.h, { x: pole.x, y: pole.y }), err6 = 330;
	const mh = rtinMesh(r, eh, err6), mx = rtinMesh(r, ex, err6);
	ok(mx.nTri > mh.nTri * 4, `南極に接する Norder 6：高さだけ ${mh.nTri} 枚・水平込み ${mx.nTri} 枚（縁の弦の食い違いで割る）`);
	const eq = hpxTangentGrid(flat, Wq, 5, 30, 30, 64), meq = rtinMesh(r, rtinErrors(r, eq.h, { x: eq.x, y: eq.y }), err6);
	ok(meq.nTri <= 8, `赤道の Norder 6 は水平込みでも粗いまま（${meq.nTri} 枚）`);
}
if (fails) { console.error(`✗ ${fails} 件`); process.exit(1); } console.log("✓ healpix-rtin 全部通過");
