// t-healpix-dem-reader: EqualTiles の標高の読み手（src/elevation/hpxdem.ts・hpxdem-src.ts）の検定。合成の束（親との差 hpxd）を Node で読む。
// 守るもの＝①復号＝符号化した値そのもの（段を下っても）②束に無いタイル＝親の引き伸ばし・その下は索引も引かない ③無い画素（NaN）は親で埋まる
// ④一部だけ細かい段（版 2・0.25 m 刻み）＝在る所はその段・無い所は 1 段粗い（細かい段が丸ごと無い束でも同じ口）⑤並行の頼みは 1 回の取得
// ⑥1 点・窓・メルカトルのタイル・地形のセル（DemSource）・RTIN ⑦控えが小さくても通る ⑧壊れた目録は投げる。
// node tests/healpix-dem-reader.mjs
import zlib from "node:zlib";
const { createHpxDem, checkHpxDemIndex, hpxOrderForZoom, hpxDemOrderFor, hpxDemStored, hpxDemStoredBelow, hpxDemPixelM } = await import("../src/elevation/hpxdem.ts");
const { createHpxDemSource } = await import("../src/elevation/hpxdem-src.ts");
const { createDemSource } = await import("../src/dem-src.ts");
const { hpxUpsampleQuadrant, encodeHpxDemDiff } = await import("../src/elevation/healpixdemdiff.ts");
const { hpxParentDem } = await import("../src/elevation/healpixdem.ts");
const { cellOf, hpxPixelLonLat, lonLatToNest, hpxCount } = await import("../src/healpix.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const W = 16, TOP = 3, FINE = 4, D2R = Math.PI / 180;
const f = (lon, lat) => 1200 + 900 * Math.sin(lat * D2R * 2) * Math.cos(lon * D2R * 3) + 300 * Math.cos(lat * D2R * 5 + lon * D2R);
const make = (order, npix, q) => { const c = cellOf(order, npix), h = new Float32Array(W * W), ll = [0, 0]; for (let r = 0; r < W; r++) for (let x = 0; x < W; x++) { hpxPixelLonLat(order, c, W, x, r, ll); h[r * W + x] = Math.round(f(ll[0], ll[1]) * q) / q; } return h; };
// 元の値：段 3 が全球・段 0〜2 は 2×2 平均（整数 m）。段 4（0.25 m）は 1 つの段 3 タイルの下だけ
const P_FINE = lonLatToNest(138.7, 35.3, TOP), P_GONE = lonLatToNest(-60, -10, TOP - 1), P_HOLE = lonLatToNest(20, 50, TOP);
const src = [];
src[TOP] = new Map(); for (let n = 0; n < hpxCount(TOP); n++) src[TOP].set(n, make(TOP, n, 1));
{ const h = src[TOP].get(P_HOLE); for (let r = 0; r < 6; r++) for (let x = 0; x < 6; x++) h[r * W + x] = NaN; }
for (let k = TOP - 1; k >= 0; k--) { src[k] = new Map(); for (let n = 0; n < hpxCount(k); n++) { const h = hpxParentDem([0, 1, 2, 3].map(i => src[k + 1].get(n * 4 + i)), W); for (let i = 0; i < h.length; i++) if (h[i] === h[i]) h[i] = Math.round(h[i]); src[k].set(n, h); } }
src[FINE] = new Map(); for (let i = 0; i < 4; i++) src[FINE].set(P_FINE * 4 + i, make(FINE, P_FINE * 4 + i, 4));
// 符号化（閉ループ・tol 0）。段 2 の P_GONE の子は書かない（＝平らで省いたタイルの代わり）
const store = new Map(), recon = new Map(), key = (k, n) => `${k}/${n}`;
for (let k = 0; k <= FINE; k++) for (const [n, h] of src[k]) {
	if (k === TOP && (n >> 2) === P_GONE) continue;
	const pr = k === 0 ? null : recon.get(key(k - 1, n >> 2));
	const pred = k === 0 ? null : hpxUpsampleQuadrant(pr, n & 3, W, k === FINE ? 4 : 1);
	const e = encodeHpxDemDiff(h, pred, W, 0, k === FINE ? 4 : 1);
	if (!e) continue;
	store.set(key(k, n), new Uint8Array(zlib.deflateRawSync(e.bytes))); recon.set(key(k, n), e.recon);
}
const index = (maxOrder) => checkHpxDemIndex({ format: "hpxd", minOrder: 0, maxOrder, width: W, attribution: "test", faces: Array.from({ length: 12 }, (_, i) => ({ face: i, file: `face${i}.pmtiles`, bytes: 1 })) });
const reads = [];
const open = (maxOrder = FINE, extra = {}) => createHpxDem({ index: index(maxOrder), fetchRaw: async (k, n) => { reads.push(key(k, n)); await null; return k <= maxOrder ? store.get(key(k, n)) ?? null : null; }, sliceMs: 0, ...extra });
const same = (a, b, eps = 0) => { if (!a || !b || a.length !== b.length) return false; for (let i = 0; i < a.length; i++) if (!(Math.abs(a[i] - b[i]) <= eps) && !(a[i] !== a[i] && b[i] !== b[i])) return false; return true; };
const noNaN = a => { for (let i = 0; i < a.length; i++) if (a[i] !== a[i]) return false; return true; };

const dem = open();
// ① 復号
const n3 = lonLatToNest(100, 10, TOP), t3 = await dem.tile(TOP, n3);
ok(t3 && t3.stored && t3.W === W && same(t3.h, src[TOP].get(n3)), "段 3 のタイル＝元の値そのもの（親を 3 段たどる）");
ok(reads.filter(r => r === key(0, n3 >> 6)).length === 1 && reads.length === 4, `親は根まで 1 回ずつ（取得 ${reads.length}）`);
// ⑤ 並行
reads.length = 0;
const nn = lonLatToNest(-120, 40, TOP), all = await Promise.all([dem.tile(TOP, nn), dem.tile(TOP, nn), dem.tile(TOP, nn ^ 1)]);
ok(all[0] === all[1] || same(all[0].h, all[1].h), "並行の頼み＝同じ値");
ok(new Set(reads).size === reads.length, `同じタイルを 2 度取らない（取得 ${reads.length}）`);
// ①' 親を待たずに自分の分を取り始める（2026-12-03・1 段ずつ順に待っていた）＝親の取得が終わる前に、根までの全段の取得が出ている
{
	let open1; const gate = new Promise(r => { open1 = r; }), got = [];
	const d = createHpxDem({ index: index(FINE), fetchRaw: async (k, n) => { got.push(k); await gate; return store.get(key(k, n)) ?? null; }, sliceMs: 0 });
	const want = d.tile(TOP, n3);
	for (let i = 0; i < 20; i++) await null;
	ok([0, 1, 2, 3].every(k => got.includes(k)) && got.length === 4, `親が届く前に全段を頼んでいる（頼んだ段 ${got.join(",")}）`);
	open1(); const t = await want;
	ok(t && same(t.h, src[TOP].get(n3)), "並べて取っても値は同じ");
}
// ② 無いタイル
reads.length = 0;
const g = P_GONE * 4 + 2, tg = await dem.tile(TOP, g), pg = await dem.tile(TOP - 1, P_GONE);
ok(tg && !tg.stored && noNaN(tg.h), "束に無いタイル＝親の引き伸ばしで返る");
{ let worst = 0; const up = hpxUpsampleQuadrant(pg.h, 2, W, 64, true); for (let i = 0; i < up.length; i++) worst = Math.max(worst, Math.abs(up[i] - tg.h[i])); ok(worst === 0, "引き伸ばし＝親の象限（滑らかな丸め）"); }
{ // 縁：表示用の引き伸ばし（extend）は親の縁の傾きをそのまま延ばす＝傾き一定の親なら子の縁の 1 列目も同じ傾き（止めると半分になり、陰影の縁に白い細線・2026-12-17）
	const ramp = new Float32Array(W * W); for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) ramp[y * W + x] = 4 * x + 2 * y;
	const ex = hpxUpsampleQuadrant(ramp, 0, W, 64, true), cl = hpxUpsampleQuadrant(ramp, 0, W, 64);
	ok(ex[1] - ex[0] === 2 && ex[W] - ex[0] === 1 && cl[1] - cl[0] === 1, `縁の傾き：延ばす ${ex[1] - ex[0]}・止める ${cl[1] - cl[0]}（内側は 2）`); }
const before = reads.length; await dem.tile(FINE, g * 4 + 1);
ok(reads.length === before, "無い親の下の子は取りに行かない");
ok(await dem.finestOrder(-60, -10) === TOP - 1, "finestOrder＝束に在る最も細かい段（省かれた所は親の段）");
// ③ 穴
const th = await dem.tile(TOP, P_HOLE), ph = await dem.tile(TOP - 1, P_HOLE >> 2);
ok(th.stored && noNaN(th.h), "無い画素（NaN）は埋まって返る");
{ const up = hpxUpsampleQuadrant(ph.h, P_HOLE & 3, W, 64, true); ok(th.h[0] === up[0] && th.h[5 * W + 5] === up[5 * W + 5] && th.h[10 * W + 10] === src[TOP].get(P_HOLE)[10 * W + 10], "埋めた値＝親の引き伸ばし・在る画素は元のまま"); }
// ④ 細かい段（版 2）
const tf = await dem.tile(FINE, P_FINE * 4 + 1);
ok(tf.stored && same(tf.h, src[FINE].get(P_FINE * 4 + 1)), "段 4（0.25 m 刻み・版 2）＝元の値そのもの");
ok(tf.h.some(v => v % 1 !== 0), "0.25 m の端数が残る");
ok(await dem.finestOrder(138.7, 35.3) === FINE && await dem.finestOrder(2.35, 48.85) === TOP, "細かい段は在る所だけ（日本＝4・パリ＝3）");
ok(await dem.finestOrder(138.7, 35.3, TOP) === TOP, "maxOrder で段を抑えられる");
const hf = await dem.height(138.7, 35.3), hp = await dem.height(2.35, 48.85);
ok(Math.abs(hf - f(138.7, 35.3)) < 25 && Math.abs(hp - f(2.35, 48.85)) < 60, `1 点の標高＝元の関数に近い（${hf.toFixed(1)}/${f(138.7, 35.3).toFixed(1)}・${hp.toFixed(1)}/${f(2.35, 48.85).toFixed(1)}）`);
ok(Math.abs(dem.heightSync(138.7, 35.3) - hf) < 1e-6, "heightSync＝手元に在れば同じ値");
ok(Number.isNaN(open().heightSync(138.7, 35.3)), "heightSync＝何も読んでいなければ NaN");
// 細かい段が丸ごと無い束（日本を GEL へ戻した束）でも同じ口
const dem3 = open(TOP);
ok(await dem3.finestOrder(138.7, 35.3) === TOP && Math.abs(await dem3.height(138.7, 35.3) - f(138.7, 35.3)) < 60, "細かい段の無い束＝同じ口で 1 段粗い値");
// ⑥ 窓・メルカトル・セル・RTIN
const lons = Float64Array.from({ length: 33 }, (_, i) => 0 + i * 0.25), lats = Float64Array.from({ length: 33 }, (_, i) => 52 - i * 0.25);
const w = await dem.sample(lons, lats, { order: FINE });
ok(w.order === TOP && noNaN(w.data), "窓：その段が 1 枚も無い所は在る段まで粗くする");
{ let worst = 0; for (let j = 0; j < 33; j++) for (let i = 0; i < 33; i++) worst = Math.max(worst, Math.abs(w.data[j * 33 + i] - f(lons[i], lats[j]))); ok(worst < 120, `窓の値＝元の関数に近い（最大差 ${worst.toFixed(1)} m・画素 3.7°）`); }
const wj = await dem.sample(Float64Array.from({ length: 9 }, (_, i) => 138.5 + i * 0.05), Float64Array.from({ length: 9 }, (_, i) => 35.5 - i * 0.05), { order: FINE });
ok(wj.order === FINE, "窓：細かい段が在る所はその段");
const mt = await dem.mercatorTile(3, 7, 3, 64);
ok(mt && mt.n === 64 && mt.h.length === 64 * 64 && noNaN(mt.h), `メルカトルのタイル（z3・64 px）＝穴なし・段 ${mt.order}`);
const srcA = createHpxDemSource({ type: "equaltiles-dem", url: "x" }, { dem });
const c = await srcA.cell(130, 30, 10, 65);
ok(c && c.width === 65 && c.height === 65 && c.lng === 130 && c.lat === 30 && c.range === 10 && c.valid === 1 && noNaN(c.data), "地形のセル＝格子点・穴なし");
ok(Math.abs(c.data[0] - f(130, 40)) < 120 && Math.abs(c.data[64 * 65 + 64] - f(140, 30)) < 120, "セルの向き：row0＝北・col0＝西");
ok(srcA.covers(0, 0, 10) && Math.abs(await srcA.height(138.7, 35.3) - hf) < 1e-6 && Math.abs(await srcA.height(138.7, 35.3, 0) - hf) > 1e-9, "DemSource：covers・height（zHint で段が変わる・z0＝1 画素 78 km を満たす在る段＝試しの束〈幅 16〉では粗い段）");
const srcB = createHpxDemSource({ type: "equaltiles-dem", url: "x", bounds: [120, 20, 150, 50], maxOrder: TOP }, { dem });
ok(srcB.covers(130, 30, 10) && !srcB.covers(0, 0, 10) && await srcB.cell(0, 0, 10, 17) === null && Number.isNaN(await srcB.height(2, 48)), "bounds の外は持たない");
ok(Math.abs(await srcB.height(138.7, 35.3) - await dem.height(138.7, 35.3, TOP)) < 1e-6, "spec.maxOrder＝細かい段を読まない");
let threw = false; try { createDemSource({ type: "equaltiles-dem" }); } catch { threw = true; }
ok(threw, "createDemSource：url の無い equaltiles-dem は投げる");
const m = await dem.mesh(TOP, n3, 500), m0 = await dem.mesh(TOP, n3, 0);
ok(m && m.mesh.nTri > 0 && m.mesh.nTri < m0.mesh.nTri && m0.mesh.nTri <= 2 * (W + 2) * (W + 2), `RTIN：誤差 500 m（Norder 3 は球の丸みが十数 km＝小さい誤差では全部割れる）で ${m.mesh.nTri} 枚・誤差 0 で ${m0.mesh.nTri} 枚`);
// 描かれる地面の高さ（surfaceHeight）＝メッシュの三角形の面：誤差 0 なら角の格子の補間そのもの・誤差を許すとその範囲でずれる
{
	const s0 = await dem.surfaceHeight(100, 10, 0), s5 = await dem.surfaceHeight(100, 10, 5), hh = await dem.height(100, 10);
	ok(Number.isFinite(s0) && Math.abs(s0 - hh) < 15 && Math.abs(s5 - s0) <= 5 + 1e-3, `surfaceHeight：誤差 0＝${s0.toFixed(1)}・誤差 5＝${s5.toFixed(1)}・画素の補間＝${hh.toFixed(1)}`);
	const sj = await dem.surfaceHeight(138.7, 35.3, 0.25), sj3 = await dem.surfaceHeight(138.7, 35.3, 0.25, { maxOrder: TOP });
	ok(Math.abs(sj - f(138.7, 35.3)) < 25 && Math.abs(sj3 - f(138.7, 35.3)) < 60 && sj !== sj3, "surfaceHeight：細かい段が在る所はその段の面（maxOrder で抑えられる）");
}
// （大きいタイル＝段 3 は 7° 四方＝格子と経緯度の曲がりで、経緯度の重心と格子の重心が数 cm ずれる。実際の段 9〜12 では無視できる）
// 地面の 1 枚（patch）＝ベクタのタイルと同じ番地：頂点の高さ＝角の格子・surfaceHeight が三角形の面と一致・束より細かい番地は祖先の窓・縁は隣と同じ高さ
{
	const { nestToLonLat, hpxNeighbors } = await import("../src/healpix.ts");
	// 地面の 1 枚は網を持たない（2026-12-18）：描く側と同じく、共有の揃った格子（rtinGridMesh）を位置と高さの絵（geo）で張って、頂点の並びに直して確かめる
	const { rtinGridMesh } = await import("../src/elevation/hpxrtin.ts"), { f16ToF32: h16 } = await import("../src/gpu/f16.ts");
	// 位置＝位置の格子（ctl）の双一次・標高＝hBase＋hStep·hq（描く側の VS と同じ式）
	const ctlAt = (p, u, v) => { const C = p.ctlN, CS = C - 1, cu = u * CS, cv = v * CS, a = Math.min(CS - 1, Math.floor(cu)), b = Math.min(CS - 1, Math.floor(cv)), fu = cu - a, fv = cv - b, r = b * C + a, L = k => p.ctl[2 * r + k], R = k => p.ctl[2 * (r + 1) + k], D = k => p.ctl[2 * (r + C) + k], E = k => p.ctl[2 * (r + C + 1) + k];
		return [0, 1].map(k => (L(k) * (1 - fu) + R(k) * fu) * (1 - fv) + (D(k) * (1 - fu) + E(k) * fu) * fv); };
	const expand = p => { if (!p) return p; const n = p.geoN, m = rtinGridMesh(n, p.skirt), nv = m.nVert, pos = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), grad = new Float32Array(nv * 2);
		for (let v = 0; v < nv; v++) { const i = m.xy[2 * v], j = m.xy[2 * v + 1], r = (j * n + i) * 4, xy = ctlAt(p, i / (n - 1), j / (n - 1)); pos[3 * v] = xy[0]; pos[3 * v + 1] = xy[1]; pos[3 * v + 2] = p.hBase + p.hStep * p.hq[j * n + i]; uv[2 * v] = i / (n - 1); uv[2 * v + 1] = j / (n - 1); grad[2 * v] = h16(p.tex[r + 1]); grad[2 * v + 1] = h16(p.tex[r + 2]); }
		const nT = m.tri.length / 3; return { ...p, pos, uv, grad, idx: m.tri, skirt: m.skirt, nTri: nT - m.nSkirtTri, nSkirtTri: m.nSkirtTri }; };
	const patchX = async (...a) => expand(await dem.patch(...a));
	const bary = (P, w) => [0, 1, 2].map(i => w[0] * P[0][i] + w[1] * P[1][i] + w[2] * P[2][i]);
	const check = async (order, npix, me, o = {}) => {
		const p = await patchX(order, npix, me, o); let worst = 0, inside = true;
		for (let t = 0; t < p.nTri; t++) {
			const P = [0, 1, 2].map(j => { const v = p.idx[t * 3 + j]; return [p.origin[0] + p.pos[3 * v], p.origin[1] + p.pos[3 * v + 1], p.pos[3 * v + 2]]; });
			const c = bary(P, [0.5, 0.3, 0.2]);
			if (lonLatToNest(c[0], c[1], order) !== npix) inside = false;
			worst = Math.max(worst, Math.abs(await dem.surfaceHeight(c[0], c[1], me, { order, ...o }) - c[2]));
		}
		return { p, worst, inside };
	};
	const a = await check(TOP, n3, 5);
	ok(a.p.demOrder === TOP && a.p.nTri > 0 && a.p.nSkirtTri > 0 && a.inside && a.worst < 0.2, `patch（段 3）：${a.p.nTri} 枚＋スカート ${a.p.nSkirtTri} 枚・三角形はタイルの中・surfaceHeight と一致（差 ${a.worst.toExponential(1)} m）`);
	const o0 = nestToLonLat(TOP, n3); ok(a.p.origin[0] === o0[0] && a.p.origin[1] === o0[1], "patch：原点＝タイルの中心（ベクタのタイルと同じ）");
	const deep = n3 * 16 + 7, b = await check(TOP + 2, deep, 5);
	ok(b.p.demOrder === TOP && b.p.order === TOP + 2 && b.inside && b.worst < 0.02 && b.p.nTri >= 2, `patch（束より 2 段細かい番地）：祖先の窓・${b.p.nTri} 枚・surfaceHeight（order 指定）と一致（差 ${b.worst.toExponential(1)} m）`);
	// 陰影・段彩の材料（hf）：標高の束の格子をそのままの細かさで（窓の一辺＋1）・角の格子（hq）は hf を間引いた点＝同じ高さ（16 bit の刻みの内）
	for (const [p, name, F] of [[a.p, "段 3", W + 1], [b.p, "祖先の窓", (W >> 2) + 1]]) {
		const S = p.geoN - 1, st = (F - 1) / S; let worst = 0;
		// hf は外側に 1 周足した (F+2)²（窓の角 (i, j)＝hf の (i+1, j+1)）
		for (let j = 0; j <= S; j++) for (let i = 0; i <= S; i++) worst = Math.max(worst, Math.abs((p.hfBase + p.hfStep * p.hf[(j * st + 1) * (F + 2) + i * st + 1]) - (p.hBase + p.hStep * p.hq[j * p.geoN + i])));
		let ringOk = true; for (let k = 0; k < F + 2; k++) for (const r of [k, (F + 1) * (F + 2) + k, k * (F + 2), k * (F + 2) + F + 1]) if (!(p.hf[r] < 65535)) ringOk = false;
		ok(p.hfN === F && p.hf.length === (F + 2) * (F + 2) && Number.isInteger(st) && worst <= p.hfStep + p.hStep && ringOk, `patch の hf（${name}）：(${F}+2)²・角の格子と同じ高さ（差 ${worst.toExponential(1)}）・外の 1 周に穴なし`);
	}
	// 色と陰影の絵（tex）：角の格子の高さ（f16）・頂点の uv の所の値＝頂点の高さ・勾配も頂点と同じ向き
	{
		const { f16ToF32 } = await import("../src/gpu/f16.ts");
		for (const [p, name] of [[a.p, "段 3"], [b.p, "祖先の窓"]]) {
			const N = p.texN, S = N - 1; let worst = 0, gworst = 0, n = 0, inUV = true;
			for (let v = 0; v < p.pos.length / 3; v++) {
				const u = p.uv[2 * v], w = p.uv[2 * v + 1]; if (u < -1e-6 || u > 1 + 1e-6 || w < -1e-6 || w > 1 + 1e-6) inUV = false;
				const i = u * S, j = w * S; if (Math.abs(i - Math.round(i)) > 1e-6 || Math.abs(j - Math.round(j)) > 1e-6) continue;
				const k = (Math.round(j) * N + Math.round(i)) * 4, h = p.pos[3 * v + 2];
				worst = Math.max(worst, Math.abs(f16ToF32(p.tex[k]) - h) / Math.max(1, Math.abs(h)));
				gworst = Math.max(gworst, Math.abs(f16ToF32(p.tex[k + 1]) - p.grad[2 * v]), Math.abs(f16ToF32(p.tex[k + 2]) - p.grad[2 * v + 1]));
				n++;
			}
			ok(N >= 2 && p.tex.length === N * N * 4 && inUV && n > 0 && worst < 2e-3, `patch の絵（${name}）：${N}² の角・頂点の所の高さが一致（${n} 点・相対の差 ${worst.toExponential(1)}）`);
			ok(name !== "段 3" || gworst < 0.05, `patch の絵（${name}）：勾配が頂点の勾配と近い（差 ${gworst.toFixed(3)}）`);
		}
	}
	// 点の束（surfaceHeights）＝タイル 1 枚ぶんをまとめて：1 点ずつの surfaceHeight と同じ値・標高の無い番地は null
	{
		for (const [order, npix] of [[TOP, n3], [TOP + 2, deep]]) {
			const p = await patchX(order, npix, 5), lons = [], lats = [];
			for (let t = 0; t < Math.min(p.nTri, 40); t++) { const P = [0, 1, 2].map(j => { const v = p.idx[t * 3 + j]; return [p.origin[0] + p.pos[3 * v], p.origin[1] + p.pos[3 * v + 1]]; }); lons.push((P[0][0] + P[1][0] + P[2][0]) / 3); lats.push((P[0][1] + P[1][1] + P[2][1]) / 3); }
			const hs = await dem.surfaceHeights(order, npix, lons, lats, 5); let worst = 0;
			for (let i = 0; i < lons.length; i++) worst = Math.max(worst, Math.abs(hs[i] - await dem.surfaceHeight(lons[i], lats[i], 5, { order })));
			ok(hs.length === lons.length && worst < 1e-3, `surfaceHeights（段 ${order}）：${lons.length} 点が 1 点ずつの値と一致（差 ${worst.toExponential(1)} m）`);
		}
	}
	const fj = P_FINE * 4 + 1, cF = await check(FINE, fj, 0.25), cC = await check(FINE, fj, 0.25, { maxOrder: TOP });
	ok(cF.p.demOrder === FINE && cC.p.demOrder === TOP && cF.worst < 0.2 && cC.worst < 0.2, `patch：細かい段が在る所はその段・maxOrder で抑えると祖先の窓（${cF.p.demOrder}/${cC.p.demOrder}・差 ${cF.worst.toExponential(1)}/${cC.worst.toExponential(1)}）`);
	const gone = await patchX(TOP, P_GONE * 4 + 2, 5);
	ok(gone && gone.demOrder === TOP - 1, "patch：束に無いタイル＝親の窓");
	// 縁：隣のタイル（同じ段）と、縁の上の頂点の高さが同じ（誤差 0＝全部の格子点が頂点）
	let stepMax = 0; const edgeH = async npix => { const p = await patchX(TOP, npix, 0, { skirt: false }), m = new Map(); stepMax = Math.max(stepMax, p.hStep); for (let v = 0; v < p.pos.length / 3; v++) m.set(`${(p.origin[0] + p.pos[3 * v]).toFixed(6)},${(p.origin[1] + p.pos[3 * v + 1]).toFixed(6)}`, p.pos[3 * v + 2]); return m; };
	const A = await edgeH(n3); let shared = 0, diff = 0;
	for (const nb of hpxNeighbors(TOP, n3)) { const B = await edgeH(nb); for (const [k, h] of B) if (A.has(k)) { shared++; diff = Math.max(diff, Math.abs(A.get(k) - h)); } }
	ok(shared >= 4 * W && diff <= stepMax + 1e-6, `patch：隣と分け合う縁の頂点 ${shared} 個の高さが一致（16 bit の刻みの内・差 ${diff.toExponential(1)} m・刻み ${stepMax.toExponential(1)} m）`);
	// 勾配：東・北の向き。元の関数の勾配に近い
	const p = a.p; let gw = 0, gn = 0;
	for (let v = 0; v < p.pos.length / 3; v++) { if (p.skirt[v]) continue; const lon = p.origin[0] + p.pos[3 * v], lat = p.origin[1] + p.pos[3 * v + 1], e = 0.05, cl = Math.cos(lat * D2R);
		const ge = (f(lon + e, lat) - f(lon - e, lat)) / (2 * e * 111319.49 * cl), gN = (f(lon, lat + e) - f(lon, lat - e)) / (2 * e * 111319.49);
		gw = Math.max(gw, Math.hypot(p.grad[2 * v] - ge, p.grad[2 * v + 1] - gN)); gn = Math.max(gn, Math.hypot(ge, gN)); }
	ok(gw < gn * 0.35, `patch：勾配（東・北）が元の関数に近い（最大差 ${gw.toExponential(1)}・勾配の大きさ ${gn.toExponential(1)}）`);
}
ok(hpxOrderForZoom(12) === 10 && hpxOrderForZoom(11.6) === 9 && hpxOrderForZoom(2) === 0, "hpxOrderForZoom：z12→10・z11.6→9");
{	// 束の定義から段を選ぶ（2026-12-16）：段飛ばしの束（0/1/3/5/7/9）は在る段だけを返す・細かさを満たす最も粗い段
	const ix = { minOrder: 0, maxOrder: 9, rootOrder: 1, step: 2, width: 512 };
	ok([0, 1, 3, 5, 7, 9].every(k => hpxDemStored(ix, k)) && [2, 4, 6, 8, 10].every(k => !hpxDemStored(ix, k)), "hpxDemStored：段飛ばしの束は 0/1/3/5/7/9");
	ok(hpxDemOrderFor(ix, hpxDemPixelM(4, 512)) === 5 && hpxDemOrderFor(ix, hpxDemPixelM(3, 512)) === 3 && hpxDemOrderFor(ix, hpxDemPixelM(2, 512) * 0.99) === 3, "hpxDemOrderFor：束に無い段は 1 つ細かい在る段へ（粗い方へ落とさない）");
	ok(hpxDemOrderFor(ix, 1e-3) === 9 && hpxDemOrderFor(ix, 1e9) === 0, "hpxDemOrderFor：範囲の外は最も細かい／最も粗い在る段");
	ok(hpxDemStoredBelow(ix, 8) === 7 && hpxDemStoredBelow(ix, 2) === 1, "hpxDemStoredBelow：1 つ粗い在る段");
	const full = { minOrder: 2, maxOrder: 10, rootOrder: 2, step: 1, width: 512 };
	ok(hpxDemOrderFor(full, hpxDemPixelM(4, 512)) === 4, "hpxDemOrderFor：全部の段を持つ束はその段");
}
// ⑦ 小さい控え
const small = open(FINE, { cacheBytes: 6 * W * W * 4 });
const cs = await createHpxDemSource({ type: "equaltiles-dem", url: "x" }, { dem: small }).cell(130, 30, 10, 65);
ok(same(cs.data, c.data), `控えが小さくても同じ値（控え ${small.stats().cacheBytes} バイト）`);
// ⑧ 目録
for (const bad of [null, {}, { format: "webp", minOrder: 0, maxOrder: 1, width: 16, faces: [] }, { format: "hpxd", minOrder: 2, maxOrder: 1, width: 16, faces: [] }, { format: "hpxd", minOrder: 0, maxOrder: 1, width: 15, faces: [] }, { format: "hpxd", minOrder: 0, maxOrder: 1, width: 16, faces: [{ face: 12, file: "a.pmtiles" }] }, { format: "hpxd", minOrder: 0, maxOrder: 1, width: 16, faces: [{ face: 1, file: "../a.pmtiles" }] }]) {
	let t = false; try { checkHpxDemIndex(bad); } catch { t = true; }
	ok(t, `壊れた目録は投げる：${JSON.stringify(bad)?.slice(0, 60)}`);
}
// ⑨ 見渡し用の段（Norder 0・1）を足した束：目録の rootOrder の段までは予測なし＝高さそのもの。差を足すのは起点より細かい段だけ（2026-12-02・起点を見ずに標高が 2〜3 倍になっていた）
{
	const ROOT = 2, st = new Map(), rc = new Map();
	for (let k = 0; k <= TOP; k++) for (const [n, h] of src[k]) {
		const pred = k <= ROOT ? null : hpxUpsampleQuadrant(rc.get(key(k - 1, n >> 2)), n & 3, W, 1);
		const e = encodeHpxDemDiff(h, pred, W, 0, 1); if (!e) continue;
		st.set(key(k, n), new Uint8Array(zlib.deflateRawSync(e.bytes))); rc.set(key(k, n), e.recon);
	}
	const ix = checkHpxDemIndex({ format: "hpxd", minOrder: 0, maxOrder: TOP, rootOrder: ROOT, width: W, attribution: "test", faces: Array.from({ length: 12 }, (_, i) => ({ face: i, file: `face${i}.pmtiles`, bytes: 1 })) });
	ok(ix.rootOrder === ROOT && index(1).rootOrder === 0, "目録の rootOrder（無ければ minOrder）");
	const rreads = [], rd0 = createHpxDem({ index: ix, fetchRaw: async (k, n) => { rreads.push(k); return st.get(key(k, n)) ?? null; }, sliceMs: 0 });
	const t2r = await rd0.tile(ROOT, lonLatToNest(138.7, 35.3, ROOT)), t3r = await rd0.tile(TOP, lonLatToNest(138.7, 35.3, TOP));
	ok(t2r && t3r && same(t3r.h, src[TOP].get(lonLatToNest(138.7, 35.3, TOP))) && !rreads.some(k => k < ROOT), `穴の無い起点のタイルは見渡しの段（Norder 0・1）を取らない（取った段 ${rreads.join(",")}）`);
	const rd = createHpxDem({ index: ix, fetchRaw: async (k, n) => st.get(key(k, n)) ?? null, sliceMs: 0 });
	let good = true;
	for (const k of [0, 1, 2, 3]) { const n = lonLatToNest(138.7, 35.3, k), t = await rd.tile(k, n); if (!(t && same(t.h, src[k].get(n)))) { good = false; console.error("段", k); } }
	ok(good, "rootOrder 2 の束：段 0〜3 とも元の値そのもの（見渡しの段に差を足さない）");
}
// ⑪ 目録は 5 分ごとに変わる印（?t=）付きで取る（上げ直した後にエッジ・ブラウザーの古い目録を使わない）
{
	let url = null;
	const d = createHpxDem({ baseUrl: "https://example.test/dem", fetchFn: async (u) => { url = u; return { ok: true, arrayBuffer: async () => new TextEncoder().encode(JSON.stringify({ format: "hpxd", minOrder: 0, maxOrder: 1, width: 16, attribution: "t", faces: [{ face: 0, file: "face0.pmtiles", bytes: 1 }] })).buffer }; } });
	await d.index();
	ok(url === `https://example.test/dem/index.json?t=${Math.floor(Date.now() / 300000)}`, `目録の URL に ?t=（${url}）`);
}
// ⑫ 窓が触れるタイルは最初にまとめて頼む（2026-12-19・行の束ごとに 1 枚ずつ往復を待たない）：取得を波ごとに止め、細かい段が 1 つの波で出そろうこと
{
	let waves = 0, at = new Set(), pend = [], timer = null;
	const raw = (k, n) => new Promise(r => { if (k === TOP) at.add(waves); pend.push(() => r(store.get(key(k, n)) ?? null)); timer ??= setTimeout(() => { timer = null; waves++; const p = pend; pend = []; for (const g of p) g(); }, 5); });
	const d = createHpxDem({ index: index(TOP), fetchRaw: raw, sliceMs: 0 }), N = 129, ax = (a, w) => Float64Array.from({ length: N }, (_, i) => a + i / (N - 1) * w);
	for (const [lon, lat, span] of [[0, 50, 10], [10, 50, 10], [-180, 85, 40], [40, 20, 60]]) {
		at = new Set(); const lo = ax(lon, span), la = ax(lat, -Math.min(span, 30)), a = await d.sample(lo, la, { order: TOP, sea: true });
		ok(a.order === TOP && at.size <= 1, `窓 ${lon},${lat} 幅 ${span}°＝段 ${TOP} の取得は 1 往復（${at.size}）`);
	}
}
// ⑨冠の面どうしの境（北の 0〜3・南の 8〜11 が子午線で接する）＝縁の勾配（GPU の陰影の絵と同じ式）が、面の中の縁と同じくらい当たる。
//   隣の面の画素の格子が折れているのに外の 1 周の角を中央差分に使うと、境に沿って勾配が外れ、陰影に細い筋が出た（2026-12-21 月）
{
	const { hpxCtlTri } = await import("../src/elevation/hpxdem.ts");
	const d = open(TOP), R0 = 6371008.8, MD = 111319.49079327357;   // patch の 1° の m（地球）・f は m の単位の合成の高さ
	const edgeErr = async (lon, lat, side) => {
		const p = await d.patch(TOP, lonLatToNest(lon, lat, TOP), 1), FN = p.hfN, FP = FN + 2, m = FN - 1, C = p.ctlN, cs = C - 1;
		const hAt = (i, j) => p.hfBase + p.hfStep * p.hf[(Math.min(Math.max(j, -1), FN) + 1) * FP + Math.min(Math.max(i, -1), FN) + 1];
		const ctl = (a, b) => [p.ctl[(b * C + a) * 2], p.ctl[(b * C + a) * 2 + 1]];
		const pos = (u, v) => { const x = Math.min(Math.max(u, 0), 1) * cs, y = Math.min(Math.max(v, 0), 1) * cs, i = Math.min(Math.floor(x), cs - 1), j = Math.min(Math.floor(y), cs - 1), q = [ctl(i, j), ctl(i + 1, j), ctl(i, j + 1), ctl(i + 1, j + 1)];
			return [0, 1].map(k => hpxCtlTri(q[0][k], q[1][k], q[2][k], q[3][k], x - i, y - j)); };
		const grad = (x, y) => { const hx = (hAt(x + 1, y) - hAt(x - 1, y)) / 2, hy = (hAt(x, y + 1) - hAt(x, y - 1)) / 2, x0 = Math.max(x - 1, 0), x1 = Math.min(x + 1, m), y0 = Math.max(y - 1, 0), y1 = Math.min(y + 1, m);
			const pA = pos(x0 / m, y / m), pB = pos(x1 / m, y / m), pP = pos(x / m, y0 / m), pQ = pos(x / m, y1 / m), cl = Math.cos((p.origin[1] + (pA[1] + pB[1]) / 2) * D2R);
			const ex = (pB[0] - pA[0]) * cl * MD / (x1 - x0), nx = (pB[1] - pA[1]) * MD / (x1 - x0), ey = (pQ[0] - pP[0]) * cl * MD / (y1 - y0), ny = (pQ[1] - pP[1]) * MD / (y1 - y0), det = ex * ny - ey * nx;
			return [(hx * ny - hy * nx) / det, (hy * ex - hx * ey) / det]; };
		let worst = 0;
		for (let k = 2; k <= m - 2; k++) {
			const [x, y] = side === "x" ? [m, k] : [k, m], g = grad(x, y), ll = pos(x / m, y / m), lo = p.origin[0] + ll[0], la = p.origin[1] + ll[1], e = 1e-3;
			const tE = (f(lo + e, la) - f(lo - e, la)) / (2 * e * MD * Math.cos(la * D2R)), tN = (f(lo, la + e) - f(lo, la - e)) / (2 * e * MD);
			worst = Math.max(worst, Math.hypot(g[0] - tE, g[1] - tN));
		}
		return worst;
	};
	void R0;
	// 冠の境：面 0 の x の縁（経度 90°・面 1 と接する）・面 0 の y の縁（経度 0°・面 3）。面の中の縁＝同じ面のタイルどうし
	const kinkX = await edgeErr(89.5, 60, "x"), kinkY = await edgeErr(0.5, 60, "y"), inner = Math.max(await edgeErr(60, 60, "x"), await edgeErr(30, 60, "y"));
	ok(kinkX < inner * 2 && kinkY < inner * 2, `冠の面どうしの境の縁の勾配の外れ（${kinkX.toExponential(2)}・${kinkY.toExponential(2)}）が面の中の縁（${inner.toExponential(2)}）の 2 倍より小さい`);
}
process.exit(fails ? 1 : 0);
