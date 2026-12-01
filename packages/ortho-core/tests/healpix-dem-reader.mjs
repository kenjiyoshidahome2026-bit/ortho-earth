// t-healpix-dem-reader: EqualTiles の標高の読み手（src/elevation/hpxdem.ts・hpxdem-src.ts）の検定。合成の束（親との差 hpxd）を Node で読む。
// 守るもの＝①復号＝符号化した値そのもの（段を下っても）②束に無いタイル＝親の引き伸ばし・その下は索引も引かない ③無い画素（NaN）は親で埋まる
// ④一部だけ細かい段（版 2・0.25 m 刻み）＝在る所はその段・無い所は 1 段粗い（細かい段が丸ごと無い束でも同じ口）⑤並行の頼みは 1 回の取得
// ⑥1 点・窓・メルカトルのタイル・地形のセル（DemSource）・RTIN ⑦控えが小さくても通る ⑧壊れた目録は投げる。
// node tests/healpix-dem-reader.mjs
import zlib from "node:zlib";
const { createHpxDem, checkHpxDemIndex, hpxOrderForZoom } = await import("../src/elevation/hpxdem.ts");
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
// ② 無いタイル
reads.length = 0;
const g = P_GONE * 4 + 2, tg = await dem.tile(TOP, g), pg = await dem.tile(TOP - 1, P_GONE);
ok(tg && !tg.stored && noNaN(tg.h), "束に無いタイル＝親の引き伸ばしで返る");
{ let worst = 0; const up = hpxUpsampleQuadrant(pg.h, 2, W, 64); for (let i = 0; i < up.length; i++) worst = Math.max(worst, Math.abs(up[i] - tg.h[i])); ok(worst === 0, "引き伸ばし＝親の象限（滑らかな丸め）"); }
const before = reads.length; await dem.tile(FINE, g * 4 + 1);
ok(reads.length === before, "無い親の下の子は取りに行かない");
ok(await dem.finestOrder(-60, -10) === TOP - 1, "finestOrder＝束に在る最も細かい段（省かれた所は親の段）");
// ③ 穴
const th = await dem.tile(TOP, P_HOLE), ph = await dem.tile(TOP - 1, P_HOLE >> 2);
ok(th.stored && noNaN(th.h), "無い画素（NaN）は埋まって返る");
{ const up = hpxUpsampleQuadrant(ph.h, P_HOLE & 3, W, 64); ok(th.h[0] === up[0] && th.h[5 * W + 5] === up[5 * W + 5] && th.h[10 * W + 10] === src[TOP].get(P_HOLE)[10 * W + 10], "埋めた値＝親の引き伸ばし・在る画素は元のまま"); }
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
ok(srcA.covers(0, 0, 10) && Math.abs(await srcA.height(138.7, 35.3) - hf) < 1e-6 && Math.abs(await srcA.height(138.7, 35.3, 3) - hf) > 1e-9, "DemSource：covers・height（zHint で段が変わる）");
const srcB = createHpxDemSource({ type: "equaltiles-dem", url: "x", bounds: [120, 20, 150, 50], maxOrder: TOP }, { dem });
ok(srcB.covers(130, 30, 10) && !srcB.covers(0, 0, 10) && await srcB.cell(0, 0, 10, 17) === null && Number.isNaN(await srcB.height(2, 48)), "bounds の外は持たない");
ok(Math.abs(await srcB.height(138.7, 35.3) - await dem.height(138.7, 35.3, TOP)) < 1e-6, "spec.maxOrder＝細かい段を読まない");
let threw = false; try { createDemSource({ type: "equaltiles-dem" }); } catch { threw = true; }
ok(threw, "createDemSource：url の無い equaltiles-dem は投げる");
const m = await dem.mesh(TOP, n3, 5), m0 = await dem.mesh(TOP, n3, 0);
ok(m && m.mesh.nTri > 0 && m.mesh.nTri < m0.mesh.nTri && m0.mesh.nTri <= 2 * (W + 2) * (W + 2), `RTIN：誤差 5 m で ${m.mesh.nTri} 枚・誤差 0 で ${m0.mesh.nTri} 枚`);
// 描かれる地面の高さ（surfaceHeight）＝メッシュの三角形の面：誤差 0 なら角の格子の補間そのもの・誤差を許すとその範囲でずれる
{
	const s0 = await dem.surfaceHeight(100, 10, 0), s5 = await dem.surfaceHeight(100, 10, 5), hh = await dem.height(100, 10);
	ok(Number.isFinite(s0) && Math.abs(s0 - hh) < 15 && Math.abs(s5 - s0) <= 5 + 1e-3, `surfaceHeight：誤差 0＝${s0.toFixed(1)}・誤差 5＝${s5.toFixed(1)}・画素の補間＝${hh.toFixed(1)}`);
	const sj = await dem.surfaceHeight(138.7, 35.3, 0.25), sj3 = await dem.surfaceHeight(138.7, 35.3, 0.25, TOP);
	ok(Math.abs(sj - f(138.7, 35.3)) < 25 && Math.abs(sj3 - f(138.7, 35.3)) < 60 && sj !== sj3, "surfaceHeight：細かい段が在る所はその段の面（maxOrder で抑えられる）");
}
ok(hpxOrderForZoom(12) === 10 && hpxOrderForZoom(11.6) === 9 && hpxOrderForZoom(2) === 0, "hpxOrderForZoom：z12→10・z11.6→9");
// ⑦ 小さい控え
const small = open(FINE, { cacheBytes: 6 * W * W * 4 });
const cs = await createHpxDemSource({ type: "equaltiles-dem", url: "x" }, { dem: small }).cell(130, 30, 10, 65);
ok(same(cs.data, c.data), `控えが小さくても同じ値（控え ${small.stats().cacheBytes} バイト）`);
// ⑧ 目録
for (const bad of [null, {}, { format: "webp", minOrder: 0, maxOrder: 1, width: 16, faces: [] }, { format: "hpxd", minOrder: 2, maxOrder: 1, width: 16, faces: [] }, { format: "hpxd", minOrder: 0, maxOrder: 1, width: 15, faces: [] }, { format: "hpxd", minOrder: 0, maxOrder: 1, width: 16, faces: [{ face: 12, file: "a.pmtiles" }] }, { format: "hpxd", minOrder: 0, maxOrder: 1, width: 16, faces: [{ face: 1, file: "../a.pmtiles" }] }]) {
	let t = false; try { checkHpxDemIndex(bad); } catch { t = true; }
	ok(t, `壊れた目録は投げる：${JSON.stringify(bad)?.slice(0, 60)}`);
}
process.exit(fails ? 1 : 0);
