// labels2d（注記の Canvas2D 層）を偽の 2D 文脈で回す：衝突判定の格子（boxGrid）が線形の当て方と同じ答え・
// フェードアウト中のラベルが最後の箱の位置に留まる・MapLibre の別の層の同じ点・同じ文字を 1 つに畳まない・
// 記号の差し替えで SDF の写しを焼き直す・標識が触った書体の覚えを捨てる・書体が載ったら字送りの覚えも捨てる
import assert from "node:assert/strict";
import { createLabelLayer, boxGrid } from "../src/labels2d.ts";

// ── 1. boxGrid＝線形の当て方と同じ（無作為の箱・画面の外・大きな箱・NaN を混ぜる）
{
	let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
	const box = () => { const k = rnd(); const w = k < 0.05 ? 5000 * rnd() : 80 * rnd(), h = k < 0.05 ? 3000 * rnd() : 30 * rnd(); const x = -3000 + 9000 * rnd(), y = -3000 + 7000 * rnd(); return k > 0.99 ? [NaN, y, NaN, y + h] : [x, y, x + w, y + h]; };
	for (let trial = 0; trial < 20; trial++) {
		const lin = [], g = boxGrid();
		for (let i = 0; i < 400; i++) {
			const b = box();
			const a = lin.some(p => b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);
			assert.equal(g.hit(b), a, `格子と線形の答えが一致（試行 ${trial}・箱 ${i}）`);
			if (rnd() < 0.6) { lin.push(b); g.push(b); }
		}
	}
	const g = boxGrid(); g.push([0, 0, 10, 10]);
	assert.equal(g.hit([10, 0, 20, 10]), false, "接しているだけは重ならない");
	assert.equal(g.hit([9.9, 0, 20, 10]), true);
}

// ── 偽の 2D 文脈（描いた字と書体を記録する）
const offCtxs = [];   // 偽の OffscreenCanvas の文脈（字の版の頁＝焼いた字を数える）
globalThis.OffscreenCanvas ??= class { constructor(w, h) { this.width = w; this.height = h; } getContext() { const c = fakeCtx(this); offCtxs.push(c); return c; } };
function fakeCtx(canvas) {
	const log = [];
	const st = { font: "10px sans-serif", letterSpacing: "0px", textAlign: "start", textBaseline: "alphabetic" };
	const t = { x: 0, y: 0 }, stack = []; let tm = null, m6 = null;   // tm＝直近の transform（字ごとの行列＝線に沿う注記の検定）・m6＝直近の setTransform（字の版から貼る時の行列）
	const ctx = {
		canvas, log,
		get font() { return st.font; }, set font(v) { st.font = v; },
		get letterSpacing() { return st.letterSpacing; }, set letterSpacing(v) { st.letterSpacing = v; },
		get textAlign() { return st.textAlign; }, set textAlign(v) { st.textAlign = v; },
		get textBaseline() { return st.textBaseline; }, set textBaseline(v) { st.textBaseline = v; },
		measureText: s => ({ width: [...String(s)].length * parseFloat(st.font.match(/(\d+(?:\.\d+)?)px/)?.[1] ?? 10) * 0.6 }),
		fillText: (s, x, y) => log.push({ op: "fill", s, x: x + t.x, y: y + t.y, font: st.font, alpha: ctx.globalAlpha, fill: ctx.fillStyle, m: tm }),
		strokeText() {}, setTransform(...a) { t.x = 0; t.y = 0; tm = null; m6 = a; }, transform(a, b, c, d) { tm = [a, b, c, d]; }, translate(x, y) { t.x += x; t.y += y; }, save() { stack.push({ ...t, ...st }); }, restore() { const s = stack.pop(); if (s) { t.x = s.x; t.y = s.y; st.font = s.font; st.textAlign = s.textAlign; st.textBaseline = s.textBaseline; } },
		drawImage: (src, ...a) => log.push({ op: "img", src, a, m6 }),
		getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
		createRadialGradient: () => ({ addColorStop() {} }), createLinearGradient: () => ({ addColorStop() {} }),   // 太陽の絵（sunSprite・#1517）の暈と芯
		globalAlpha: 1,
	};
	return new Proxy(ctx, { get: (o, k) => (k in o ? o[k] : () => {}), set: (o, k, v) => { o[k] = v; return true; } });
}
const W = 800, H = 600;
const cam = { center: [139.7, 35.68], zoom: 14, pitch: 0, bearing: 0, dpr: 1 };
const mkLayer = (opts) => { const canvas = { width: W, height: H }; const ctx = fakeCtx(canvas); canvas.getContext = () => ctx; return { layer: createLabelLayer(canvas, { recollideMs: 1e9, glyphAtlas: false, ...opts }), ctx }; };   // glyphAtlas false＝字ごとの fillText を記録して位置を検める（版から貼る経路は 13）
const lab = (text, lon, lat, extra = {}) => ({ anchor: [lon, lat], text, size: 12, color: [0, 0, 0, 1], halo: [1, 1, 1, 1], haloW: 1, sort: 0, ...extra });
const texts = ctx => ctx.log.filter(e => e.op === "fill").map(e => e.s);

// ── 2. フェードアウト中のラベルは最後の箱（text-anchor＋offset）の位置に留まる
{
	const { layer, ctx } = mkLayer();
	const L = lab("Left", 139.7, 35.68, { an: "left", off: [2, 0] });
	layer.setLabels([L]);
	for (let i = 0; i < 30; i++) { ctx.log.length = 0; layer.draw(cam); }
	const shown = ctx.log.find(e => e.op === "fill" && e.s === "Left");
	assert.ok(shown, "当選したラベルが描かれる");
	// 同じ点に優先の高いラベルを足して押し出す＝フェードアウトへ
	layer.setLabels([lab("Winner!!", 139.7, 35.68, { sort: -10, size: 30 }), L]);
	ctx.log.length = 0; layer.draw(cam);
	const fading = ctx.log.find(e => e.op === "fill" && e.s === "Left");
	assert.ok(fading, "押し出されたラベルはフェードアウト中も描かれる");
	assert.ok(Math.abs(fading.x - shown.x) < 1e-6 && Math.abs(fading.y - shown.y) < 1e-6, `フェードアウト中も同じ位置（${shown.x},${shown.y} → ${fading.x},${fading.y}）`);
}

// ── 3. MapLibre の別の層（li 違い）の同じ点・同じ文字は別のラベル（フェードの状態を共有しない）
{
	const { layer, ctx } = mkLayer();
	layer.setLabels([lab("Stn", 139.7, 35.68, { mlp: true, li: 3, ov: true }), lab("Stn", 139.7, 35.68, { mlp: true, li: 7, ov: true })]);
	for (let i = 0; i < 30; i++) { ctx.log.length = 0; layer.draw(cam); }
	assert.equal(texts(ctx).filter(s => s === "Stn").length, 2, "層ごとに 1 つずつ描かれる");
	assert.equal(layer.placed().filter(p => p.text === "Stn").length, 2);
}

// ── 4. 記号の差し替え＝SDF の写しを焼き直す（古い写しを使い続けない）
{
	const { layer, ctx } = mkLayer();
	const bm = (w) => ({ width: w, height: w, close() {} });
	layer.setImage("dot", { bitmap: bm(8), sdf: true });
	layer.setLabels([lab("", 139.7, 35.68, { icon: "dot", icol: [1, 0, 0, 1] })]);
	for (let i = 0; i < 5; i++) { ctx.log.length = 0; layer.draw(cam); }
	const first = ctx.log.find(e => e.op === "img")?.src;
	assert.ok(first, "SDF の記号が描かれる");
	layer.setImage("dot", { bitmap: bm(8), sdf: true });
	ctx.log.length = 0; layer.draw(cam);
	const second = ctx.log.find(e => e.op === "img")?.src;
	assert.ok(second && second !== first, "差し替えた記号は焼き直した写しで描く");
}

// ── 5. 標識が restore の外で ctx.font を触っても、次のラベルは自分の書体で描かれる
{
	const shield = { w: 20, h: 12, draw(g) { g.font = "10px sans-serif"; } };
	const { layer, ctx } = mkLayer({ shieldFor: L => (L.code === 1 ? shield : null) });
	layer.setLabels([lab("A", 139.7, 35.68, { size: 20 }), lab("S", 139.72, 35.68, { code: 1, sort: 1 }), lab("B", 139.74, 35.68, { size: 20, sort: 2 })]);
	for (let i = 0; i < 30; i++) { ctx.log.length = 0; layer.draw(cam); }
	const b = ctx.log.find(e => e.op === "fill" && e.s === "B");
	assert.ok(b && /20px/.test(b.font), `標識の後のラベルは自分の書体（${b?.font}）`);
}

// ── 6. 書体が載った（clearFontCache）＝線の字送りの覚えも捨てる
{
	const { layer, ctx } = mkLayer();
	const path = new Float64Array([139.69, 35.68, 139.71, 35.68]);
	layer.setLabels([lab("Road", 139.7, 35.68, { lp: true, path, ai: 0, ov: true })]);
	for (let i = 0; i < 3; i++) { ctx.log.length = 0; layer.draw(cam); }
	const before = ctx.log.filter(e => e.op === "fill").map(e => e.x);
	assert.equal(before.length, 4, "線に沿う注記は字ごと");
	const realMeasure = ctx.measureText;
	ctx.measureText = s => ({ width: realMeasure(s).width * 2 });   // 書体が替わって字が 2 倍の幅になった
	layer.clearFontCache();
	ctx.log.length = 0; layer.draw(cam);
	const after = ctx.log.filter(e => e.op === "fill").map(e => e.x);
	assert.ok(Math.abs((after[3] - after[0]) - 2 * (before[3] - before[0])) < 1e-6, `字送りが新しい幅で測り直される（${before[3] - before[0]} → ${after[3] - after[0]}）`);
}

// ── 7. ズームに連続な文字の大きさ（szn＝[size(z−1), size(z+1)]・tz＝タイルの z）＝置いた箱の幅が表示の z で線形に補間され・±1 で止まる。線の注記は字送りも伸びる
{
	const { layer } = mkLayer();
	const L = lab("Scale", 139.7, 35.68, { size: 12, szn: [6, 24], tz: 14, ov: true });
	const widthAt = z => { layer.setLabels([L]); layer.draw({ ...cam, zoom: z }); return layer.placed()[0].w; };
	const w14 = widthAt(14), w145 = widthAt(14.5), w15 = widthAt(15), w16 = widthAt(16), w13 = widthAt(13), w125 = widthAt(12.5);
	assert.ok(Math.abs(w145 / w14 - 1.5) < 1e-6, `z+0.5＝1.5 倍（${w14}→${w145}）`);
	assert.ok(Math.abs(w15 / w14 - 2) < 1e-6 && Math.abs(w16 / w14 - 2) < 1e-6, "z+1 で 2 倍・それ以上は止まる");
	assert.ok(Math.abs(w13 / w14 - 0.5) < 1e-6 && Math.abs(w125 / w14 - 0.5) < 1e-6, "z−1 で半分・それ以下は止まる");
	const P = { ...lab("Fixed", 139.7, 35.68, { size: 12, ov: true }) };
	layer.setLabels([P]); layer.draw({ ...cam, zoom: 15 }); const fixed = layer.placed()[0].w; layer.draw({ ...cam, zoom: 14 });
	assert.equal(fixed, layer.placed()[0].w, "szn の無いラベルは z で変わらない");
	const { layer: ll, ctx: lc } = mkLayer();
	const path = new Float64Array([139.69, 35.68, 139.71, 35.68]);
	const adv = z => { ll.setLabels([lab("Road", 139.7, 35.68, { lp: true, path, ai: 0, ov: true, size: 12, szn: [6, 24], tz: 14 })]); lc.log.length = 0; ll.draw({ ...cam, zoom: z }); const xs = lc.log.filter(e => e.op === "fill").map(e => e.x); return xs[3] - xs[0]; };
	assert.ok(Math.abs(adv(15) / adv(14) - 2) < 1e-6, "線に沿う注記の字送りも z+1 で 2 倍");
}

// ── 8. フェードは時計（300ms の線形）＝フレームの数に依らない。variable-anchor は前回の錨を先に試す
{
	const { layer, ctx } = mkLayer();
	const A = lab("A", 139.7, 35.68, { sort: 1 });
	layer.setLabels([A]); layer.draw(cam);
	const alphaOf = s => { const e = ctx.log.find(e => e.op === "fill" && e.s === s); if (!e) return null; const m = /rgba\([^,]+,[^,]+,[^,]+,([^)]+)\)/.exec(String(e.fill)); return m ? +m[1] : 1; };   // 文字の不透明度＝塗りの rgba の α（globalAlpha ではない）
	ctx.log.length = 0; layer.draw(cam);
	assert.equal(alphaOf("A"), 1, "最初の描画で現れる（フェードイン無し）");
	layer.setLabels([lab("B", 139.7, 35.68, { sort: 0 }), A]);   // B が勝ち A は消えていく
	const t0 = performance.now();
	let a1 = null; for (let i = 0; i < 50; i++) { ctx.log.length = 0; layer.draw(cam); a1 = alphaOf("A"); if (a1 == null) break; }
	assert.ok(a1 == null ? performance.now() - t0 >= 250 : a1 > 0 && a1 < 1, `50 フレームでは消え切らない（時計で進む・α=${a1}）`);
}
{
	const { layer } = mkLayer();
	const V = lab("Var", 139.7, 35.68, { va: ["left", "right"], ro: 1, size: 12 });
	layer.setLabels([V]); layer.draw(cam);
	assert.equal(layer.placed()[0].x > W / 2, true, "最初の候補（left＝錨の右側に置く）");
	const blocker = lab("Block", 139.7, 35.68, { an: "left", off: [1, 0], sort: -1, size: 12 });   // 右側を塞ぐ
	layer.setLabels([blocker, V]); layer.draw(cam);
	assert.equal(layer.placed().find(p => p.text === "Var").x < W / 2, true, "塞がれたら次の候補（right）へ");
	layer.setLabels([V]); layer.draw(cam);
	assert.equal(layer.placed()[0].x < W / 2, true, "塞ぎが消えても前回の錨（right）に留まる");
}

// ── 9. text-translate（px・anchor map は −bearing で回す／viewport はそのまま）・icon-translate・text-variable-anchor-offset（錨ごとの em のずらし）
{
	const { layer } = mkLayer();
	const base = () => { layer.setLabels([lab("T", 139.7, 35.68, { ov: true })]); layer.draw(cam); return layer.placed()[0]; };
	const p0 = base();
	layer.setLabels([lab("T", 139.7, 35.68, { ov: true, tt: [10, -4], tta: "viewport" })]); layer.draw(cam); const pv = layer.placed()[0];
	assert.ok(Math.abs(pv.x - p0.x - 10) < 1e-6 && Math.abs(pv.y - p0.y + 4) < 1e-6, "viewport＝画面でそのまま足す");
	layer.setLabels([lab("T", 139.7, 35.68, { ov: true, tt: [10, 0] })]); layer.draw({ ...cam, bearing: Math.PI / 2 }); const pm = layer.placed()[0];
	assert.ok(Math.abs(pm.x - p0.x) < 1e-3 && Math.abs(pm.y - p0.y + 10) < 1e-3, `map＝bearing 90° で (10,0) は上へ（${(pm.x - p0.x).toFixed(2)}, ${(pm.y - p0.y).toFixed(2)}）`);
	const V = lab("V", 139.7, 35.68, { va: ["top", "bottom"], vao: { top: [0, -2], bottom: [0, 2] }, size: 10, ov: true });
	layer.setLabels([V]); layer.draw(cam); const pt = layer.placed()[0];
	layer.setLabels([lab("V", 139.7, 35.68, { an: "top", off: [0, -2], size: 10, ov: true })]); layer.draw(cam); const pe = layer.placed()[0];
	assert.ok(Math.abs(pt.x - pe.x) < 1e-6 && Math.abs(pt.y - pe.y) < 1e-6, "variable-anchor-offset の最初の候補＝anchor top＋offset [0,−2] と同じ箱");
}

// ── 10. format の区間（sec＝区間ごとの書体・大きさ・色）＝行は run の列・行の高さは最大の font-scale・run ごとの書体で描く。縦書き（wm）＝列は右から左・字は上から下・ラテンは回す・並びの順に試す
{
	const { layer, ctx } = mkLayer();
	const S = lab("東京\nTokyo", 139.7, 35.68, { ov: true, size: 10, lh: 1.2, sec: [{ t: "東京", fs: 1.5 }, { t: "\n" }, { t: "Tokyo", col: [1, 0, 0, 1], fnt: { fam: ["Noto Sans"], w: 700, st: "normal" } }] });
	layer.setLabels([S]); ctx.log.length = 0; layer.draw(cam);
	const p = layer.placed()[0];
	assert.ok(Math.abs(p.h - (1.2 * 15 + 1.2 * 10)) < 1e-6, `行の高さ＝1.2×15＋1.2×10（${p.h}）`);
	assert.ok(Math.abs(p.w - Math.max(2 * 15 * 0.6, 5 * 10 * 0.6)) < 1e-6, `幅＝広い行（${p.w}）`);
	const fills = ctx.log.filter(e => e.op === "fill");
	assert.deepEqual(fills.map(e => e.s), ["東京", "Tokyo"]);
	assert.ok(/^15px/.test(fills[0].font) && /700 10px "Noto Sans"/.test(fills[1].font), `run ごとの書体（${fills[0].font}／${fills[1].font}）`);
	assert.ok(/^rgba\(255,0,0/.test(String(fills[1].fill)) && !/^rgba\(255,0,0/.test(String(fills[0].fill)), "区間の text-color");
	assert.ok(fills[1].y > fills[0].y, "2 行目は下");
	// 縦書き
	const fresh = list => { const m = mkLayer(); m.layer.setLabels(list); m.layer.draw(cam); return m; };   // 新しい層＝最初の描画は即出す（フェードの時計に依らない）
	const V = lab("東京タワー", 139.7, 35.68, { ov: true, size: 10, lh: 1.2, wm: "v" });
	const mv = fresh([V]);
	const pv = mv.layer.placed()[0], fv = mv.ctx.log.filter(e => e.op === "fill");
	assert.ok(Math.abs(pv.w - 12) < 1e-6 && Math.abs(pv.h - 50) < 1e-6, `縦書きの箱＝幅 1.2 字・高さ 5 字（${pv.w}×${pv.h}）`);
	assert.deepEqual(fv.map(e => e.s), ["東", "京", "タ", "ワ", "｜"], "字は 1 つずつ・長音は縦の形");
	assert.ok(fv.every((e, i) => i === 0 || e.y > fv[i - 1].y) && fv.every(e => Math.abs(e.x - fv[0].x) < 1e-6), "上から下へ同じ列");
	// 2 列（"\n"）＝右から左・ラテンは回す（translate で描く＝x,y が字の中心）
	const V2 = lab("東京\nAB", 139.7, 35.68, { ov: true, size: 10, lh: 1, wm: "v" });
	const f2 = fresh([V2]).ctx.log.filter(e => e.op === "fill");
	assert.deepEqual(f2.map(e => e.s), ["東", "京", "A", "B"]);
	assert.ok(f2[2].x < f2[0].x, "2 列目は左");
	// 並びの順＝"hv"＝横が置ければ横・塞がれたら縦
	const H = lab("横縦", 139.7, 35.68, { size: 10, lh: 1, wm: "hv", pad: 0 });
	layer.setLabels([H]); layer.draw(cam);
	const ph = layer.placed()[0]; assert.ok(ph.w > ph.h, "横書きが先");
	const wide = lab("Blocker", 139.7, 35.68, { an: "left", off: [0.55, 0], sort: -1, size: 10, lh: 1, pad: 0 });   // 錨の右 5.5px から塞ぐ＝横（幅 12＝右 6px）は当たる・縦（幅 10＝右 5px）は当たらない
	layer.setLabels([wide, H]); layer.draw(cam);
	const ph2 = layer.placed().find(q => q.text === "横縦"); assert.ok(ph2 && ph2.h > ph2.w, "塞がれたら縦書き");
	// 線に沿う注記＝縦に近い線で縦書き（上から下・正立の字は 1 字分の送り）
	const path = new Float64Array([139.7, 35.69, 139.7, 35.67]);   // 南北
	const fl = fresh([lab("山手線", 139.7, 35.68, { lp: true, path, ai: 0, ov: true, size: 12, wm: "hv" })]).ctx.log.filter(e => e.op === "fill");
	assert.equal(fl.length, 3); assert.ok(fl[1].y - fl[0].y > 11 && fl[2].y > fl[1].y && Math.abs(fl[1].x - fl[0].x) < 1e-6, `縦の線＝上から下へ 1 字分（${(fl[1].y - fl[0].y).toFixed(1)}）`);
	const hpath = new Float64Array([139.69, 35.68, 139.71, 35.68]);
	const fh = fresh([lab("山手線", 139.7, 35.68, { lp: true, path: hpath, ai: 0, ov: true, size: 12, wm: "hv" })]).ctx.log.filter(e => e.op === "fill");
	assert.ok(fh[1].x > fh[0].x && Math.abs(fh[1].y - fh[0].y) < 1e-6, "横の線＝横書きのまま");
}

// ── 11. 線を丸ごと持つ注記（lp 2・symbol-placement line）＝錨は描く側が表示の整数 z で symbol-spacing の間隔に置く（MapLibre の getAnchors）。
// 間隔は画面 px＝z が 1 上がると線は 2 倍に伸び錨は約 2 倍・最初の錨＝（文字/2＋2 字）% spacing・枠に続く線（lc）は spacing/2・置けない短い線は中心に 1 つ（枠に続く線は無し）・錨はタイルの枠（tbx）の中だけ・z を跨ぐと鍵が替わりフェード
{
	const PXM = 256 * 2 ** 14 / 360, PXD = PXM * Math.cos(35.68 * Math.PI / 180);   // z14 の 1°＝メルカトル（タイル単位）の px・画面（正射の球＝cos 緯度）の px
	const road = (lon0, lon1, extra = {}) => { const px = (lon1 - lon0) * PXM; return lab("Road", (lon0 + lon1) / 2, 35.68, { lp: 2, path: new Float64Array([lon0, 35.68, lon1, 35.68]), cum: new Float32Array([0, px * 16]), tz: 14, upp: 16, tbx: [139, 35, 140, 36], lc: 0, sp: 100, ov: true, size: 12, key: "road" + lon0 + lon1, ...extra }); };
	const lines = layer => layer.placed().filter(q => q.line).sort((a, b) => a.x - b.x);
	const { layer, ctx } = mkLayer();
	const LEN = 0.04 * PXD;   // 画面 378.5px・文字 "Road"＝4×12×0.6＝28.8px・間隔 100・最初＝(14.4＋24) % 100＝38.4 → 38.4・138.4・238.4・338.4（＋14.4 ≤ 378.5）
	layer.setLabels([road(139.68, 139.72)]);
	layer.draw(cam); const a = lines(layer);
	assert.equal(a.length, 4, `z14＝4 つ: ${a.length}`);
	const x0 = 400 - LEN / 2;   // 線の西端の画面 x
	assert.ok(Math.abs(a[0].x - (x0 + 38.4)) < 1.5, `最初の錨＝文字/2＋2 字分（${a[0].x.toFixed(1)} vs ${(x0 + 38.4).toFixed(1)}）`);
	assert.ok(Math.abs(a[1].x - a[0].x - 100) < 1.5, "間隔＝symbol-spacing（画面 px）");
	ctx.log.length = 0; layer.draw({ ...cam, zoom: 15 }); const b = lines(layer);
	assert.equal(b.length, 8, `z15＝線は 2 倍（757px）・錨 8 つ: ${b.length}`);
	const rx = ctx.log.filter(e => e.op === "fill" && e.s === "R").map(e => e.x);   // 字 "R" の中心＝錨 − 28.8/2 ＋ 7.2/2
	assert.ok(a.every(q => rx.some(x => Math.abs(x - (400 + (q.x - 400) * 2 - 10.8)) < 1.5)), `z を跨いだ直後＝前の z の錨（経緯度に固定＝z15 では間隔 2 倍）がフェードアウト中も描かれる（${rx.map(v => v.toFixed(0))} vs ${a.map(q => (400 + (q.x - 400) * 2 - 10.8).toFixed(0))}）`);
	for (let i = 0; i < 10; i++) layer.draw({ ...cam, zoom: 15 });
	assert.equal(lines(layer).length, 8, "落ち着けば新しい z の錨だけ");
	// 枠に続く線（lc 1）＝最初の錨は spacing/2
	const { layer: l2 } = mkLayer(); l2.setLabels([road(139.68, 139.72, { lc: 1 })]); l2.draw(cam); const c = lines(l2);
	assert.ok(c.length === 4 && Math.abs(c[0].x - (x0 + 50)) < 1.5, `続く線＝spacing/2 から（${c.length}・${c[0]?.x.toFixed(1)}）`);
	// 短い線（40px・最初の錨が収まらない）＝中心に 1 つ・枠に続く線なら無し
	const d40 = 40 / PXD, { layer: l3 } = mkLayer(); l3.setLabels([road(139.7 - d40 / 2, 139.7 + d40 / 2)]); l3.draw(cam); const d = lines(l3);
	assert.ok(d.length === 1 && Math.abs(d[0].x - 400) < 1.5, `短い線＝中心に 1 つ（${d.map(q => q.x.toFixed(1))}）`);
	const { layer: l4 } = mkLayer(); l4.setLabels([road(139.7 - d40 / 2, 139.7 + d40 / 2, { lc: 1 })]); l4.draw(cam);
	assert.equal(lines(l4).length, 0, "枠に続く短い線＝置かない（隣のタイルの続きに任せる）");
	// タイルの枠（tbx）＝西半分だけのタイル＝東半分の錨は出ない
	const { layer: l5 } = mkLayer(); l5.setLabels([road(139.68, 139.72, { tbx: [139, 35, 139.7, 36] })]); l5.draw(cam); const e = lines(l5);
	assert.ok(e.length === 2 && e.every(q => q.x < 400), `枠の中だけ: ${e.map(q => q.x.toFixed(0))}`);
	// 字送りの倍率（szn）＝"RoadName" は z15 で 2 倍（115.2px）・spacing−長さ＜spacing/4 なら間隔＝長さ＋spacing/4＝140.2（MapLibre の getAnchors）
	const { layer: l6 } = mkLayer(); l6.setLabels([road(139.68, 139.72, { text: "RoadName", szn: [6, 24] })]); l6.draw({ ...cam, zoom: 15 }); const f = lines(l6);
	assert.ok(f.length === 5 && Math.abs(f[1].x - f[0].x - 140.2) < 1.5, `長い文字＝間隔は文字＋spacing/4（${f.length}・${f.length > 1 ? (f[1].x - f[0].x).toFixed(1) : "?"}）`);
}

// ── 12. 傾けた地図の線に沿う注記＝字は地面に寝る：字の行列は鏡像にならず（det＞0）・どの向きにも 1 を超えて伸びない・奥へ向かう道の名は字送りが縮み、横の道は縮まない。
// 旧＝地面の基底を「線に収めるために滑らせた後の位置」から測っていた＝短い道（傾けると画面でさらに縮む）で基底が壊れ、字が鏡像・数倍に化けた
{
	const D = Math.PI / 180, lat0 = 52.01, lon0 = 4.36, Z = 16, PXM = 256 * 2 ** Z / 360, cl = Math.cos(lat0 * D);
	const road = (lenPx, az) => {   // 長さ（真俯瞰の画面 px）・方位（北から時計回り）
		const dlon = Math.sin(az * D) * lenPx / 2 / (PXM * cl), dlat = Math.cos(az * D) * lenPx / 2 / (PXM * cl);
		return lab("Westplantsoen", lon0, lat0, { lp: 2, path: new Float64Array([lon0 - dlon, lat0 - dlat, lon0 + dlon, lat0 + dlat]), cum: new Float32Array([0, lenPx / cl * 16]), tz: Z, upp: 16, tbx: [4, 51, 5, 53], lc: 0, sp: 250, ov: true, key: "w" + lenPx + "_" + az });
	};
	const glyphs = (lenPx, az, c) => { const { layer, ctx } = mkLayer(); layer.setLabels([road(lenPx, az)]); layer.draw({ center: [lon0, lat0], dpr: 1, zoom: Z, pitch: 0, bearing: 0, ...c }); return ctx.log.filter(e => e.op === "fill"); };
	let n = 0;
	for (const pitch of [0, 45, 60]) for (const bearing of [0, 30, 120, 200]) for (const az of [0, 30, 60, 90, 135]) for (const len of [100, 130, 200, 400]) for (const zoom of [16, 16.4, 16.9])
		for (const e of glyphs(len, az, { zoom, pitch: pitch * D, bearing: bearing * D })) {
			const [a, b, c, d] = e.m; n++;
			assert.ok(a * d - b * c > 0 && Math.hypot(a, b) < 1.02 && Math.hypot(c, d) < 1.02, `字の行列（傾き ${pitch}・回転 ${bearing}・道の方位 ${az}・長さ ${len}・z${zoom}）: ${e.m.map(v => v.toFixed(2))}`);
		}
	assert.ok(n > 5000, `字が描かれている（${n}）`);
	const step = g => Math.hypot(g[1].x - g[0].x, g[1].y - g[0].y);
	const flat = step(glyphs(400, 0, {})), deep = step(glyphs(400, 0, { pitch: 60 * D })), across = step(glyphs(400, 90, { pitch: 60 * D }));
	assert.ok(deep < flat * 0.6, `奥へ向かう道＝字送りが縮む（${flat.toFixed(2)}→${deep.toFixed(2)}）`);
	assert.ok(Math.abs(across - flat) < flat * 0.02, `横の道＝字送りはそのまま（${flat.toFixed(2)}→${across.toFixed(2)}）`);
	assert.ok(Math.abs(flat - step(glyphs(400, 90, {}))) < 1e-9, "真俯瞰＝道の向きで字送りは変わらない");
}

// ── 13. 字の版（線に沿う注記の既定の描き方）＝字ごとの fillText と同じ位置・同じ行列で drawImage・字は 1 回だけ焼く（次のフレームは焼かない）・空白は貼らない・
// 貼る箱は字の中心（錨）を挟む・書体が載ったら（clearFontCache）焼き直す
{
	const D = Math.PI / 180, lat0 = 52.01, lon0 = 4.36, Z = 16, PXM = 256 * 2 ** Z / 360, cl = Math.cos(lat0 * D);
	const dlon = 200 / (PXM * cl), text = "Hugo de Grootstraat";
	const road = () => lab(text, lon0, lat0, { lp: 2, path: new Float64Array([lon0 - dlon, lat0 - dlon * 0.3, lon0 + dlon, lat0 + dlon * 0.3]), cum: new Float32Array([0, 420 / cl * 16]), tz: Z, upp: 16, tbx: [4, 51, 5, 53], lc: 0, sp: 250, ov: true, key: "hugo" });
	const camP = { center: [lon0, lat0], dpr: 1, zoom: Z, pitch: 55 * D, bearing: 20 * D };
	const v = mkLayer(), a = mkLayer({ glyphAtlas: true });
	v.layer.setLabels([road()]); v.layer.draw(camP); a.layer.setLabels([road()]);
	const baked = () => offCtxs.reduce((n, c) => n + c.log.filter(e => e.op === "fill").length, 0), b0 = baked();
	a.layer.draw(camP);
	const fv = v.ctx.log.filter(e => e.op === "fill" && e.s.trim()), ia = a.ctx.log.filter(e => e.op === "img");
	assert.ok(fv.length > 0 && fv.length % [...text].filter(c => c.trim()).length === 0 && ia.length === fv.length, `字の数（空白は貼らない）: fillText ${fv.length}・drawImage ${ia.length}`);
	assert.equal(a.ctx.log.filter(e => e.op === "fill").length, 0, "版から貼る時は注記の canvas に fillText しない");
	for (let i = 0; i < fv.length; i++) {
		const m = ia[i].m6, w = [...fv[i].m, fv[i].x, fv[i].y];
		assert.ok(m.every((q, j) => Math.abs(q - w[j]) < 1e-9), `字 ${i}（${fv[i].s}）の行列と位置が同じ: ${m.map(q => q.toFixed(3))} vs ${w.map(q => q.toFixed(3))}`);
		const [, sx, sy, sw, sh, dx, dy, dw, dh] = [ia[i].src, ...ia[i].a];
		assert.ok(dx < 0 && dx + dw > 0 && dy < 0 && dy + dh > 0 && Math.abs(sw / dw - 2) < 0.2 && Math.abs(sh / dh - 2) < 0.2 && sx >= 1 && sy >= 1, `貼る箱＝錨を挟む・版は 2 倍（${[sx, sy, sw, sh, dx, dy, dw, dh].map(q => +q.toFixed(1))}）`);
	}
	const distinct = new Set([...text].filter(c => c.trim())).size, b1 = baked();
	assert.equal(b1 - b0, distinct, `字は種類ごとに 1 回だけ焼く（${b1 - b0} vs ${distinct}）`);
	a.ctx.log.length = 0; a.layer.draw({ ...camP, bearing: 21 * D });
	assert.ok(a.ctx.log.filter(e => e.op === "img").length === fv.length && baked() === b1, "次のフレーム＝貼るだけ（焼かない）");
	a.layer.clearFontCache(); a.ctx.log.length = 0; a.layer.draw({ ...camP, bearing: 22 * D });
	assert.equal(baked() - b1, distinct, "書体が載ったら焼き直す");
}

// ── 14. 傾きで潰れた線の注記は出さない（lineFlatPx＝[消える, 全部出る]・潰れた向きの字の高さ CSS px）：潰れは線の向きに依らない・大きい字は残る・null＝潰れても出す・間は薄く
{
	const D = Math.PI / 180, lat0 = 52.01, lon0 = 4.36, Z = 16, PXM = 256 * 2 ** Z / 360, cl = Math.cos(lat0 * D);
	const road = (az, extra = {}) => { const dlon = Math.sin(az * D) * 200 / (PXM * cl), dlat = Math.cos(az * D) * 200 / (PXM * cl); return lab("Straat", lon0, lat0, { lp: 2, path: new Float64Array([lon0 - dlon, lat0 - dlat, lon0 + dlon, lat0 + dlat]), cum: new Float32Array([0, 400 / cl * 16]), tz: Z, upp: 16, tbx: [4, 51, 5, 53], lc: 0, sp: 250, ov: true, key: "f" + az, ...extra }); };
	const run = (pitch, az, opts, extra) => { const { layer, ctx } = mkLayer(opts); layer.setLabels([road(az, extra)]); layer.draw({ center: [lon0, lat0], dpr: 1, zoom: Z, pitch: pitch * D, bearing: 0 }); return { n: ctx.log.filter(e => e.op === "fill").length, flat: layer.placedDebug().line.flat || 0, alpha: ctx.log.find(e => e.op === "fill")?.fill }; };
	for (const az of [0, 45, 90]) {
		assert.ok(run(50, az).n > 0, `傾き 50°＝出る（道の方位 ${az}）`);
		const r = run(80, az); assert.ok(r.n === 0 && r.flat > 0, `傾き 80°＝12px の字は潰れて出さない（道の方位 ${az}・${r.n}・flat ${r.flat}）`);
		assert.ok(run(80, az, { lineFlatPx: null }).n > 0, "lineFlatPx null＝潰れても出す");
		assert.ok(run(80, az, {}, { size: 48 }).n > 0, "大きい字（48px）は同じ傾きでも残る");
	}
	// 間（消える〜全部出る）＝薄く：幅の広い帯にして、濃さが傾きで単調に下がる
	const al = p => { const m = /rgba?\(([^)]+)\)/.exec(run(p, 90, { lineFlatPx: [2, 11] }).alpha || ""), q = m ? m[1].split(",") : []; return q.length > 3 ? +q[3] : m ? 1 : 0; };
	const a40 = al(40), a55 = al(55), a65 = al(65);
	assert.ok(a40 > a55 && a55 > a65 && a65 > 0, `潰れるほど薄く（${a40}・${a55}・${a65}）`);
}

// ── 15. 利用者層の注記（setUserLabels）＝色は CSS の文字列でも配列でも（公開の型は string）。文字列のまま描く側へ流すと色の控え（WeakMap）の鍵にならず毎フレーム落ちていた
{
	const { layer, ctx } = mkLayer();
	layer.setUserLabels("parks", [{ anchor: [139.7, 35.68], text: "Park", color: "#dff5e3", halo: "#0b1021", haloW: 2 }, { anchor: [139.71, 35.69], text: "Array", color: [1, 0, 0, 1] }]);
	for (let i = 0; i < 30; i++) { ctx.log.length = 0; layer.draw(cam); }
	const park = ctx.log.find(e => e.op === "fill" && e.s === "Park"), arr = ctx.log.find(e => e.op === "fill" && e.s === "Array");
	assert.ok(park && arr, "色が文字列の注記も配列の注記も描かれる");
	assert.equal(park.fill, "rgba(223,245,227,1)", `文字列の色がそのまま効く（${park.fill}）`);
	assert.equal(arr.fill, "rgba(255,0,0,1)");
	// 読めない色・色でない値でも描画は落ちない（黒に落とす＝parseRGBA と同じ）
	layer.setUserLabels("bad", [{ anchor: [139.69, 35.67], text: "Bad", color: 7, halo: null, haloW: 2 }]);
	assert.doesNotThrow(() => { for (let i = 0; i < 3; i++) layer.draw(cam); });
}

// ── 16. 利用者の層（setUserLabels）の色＝CSS の色（文字列）で届いても [r,g,b,a] に揃える・無い（undefined）は既定。
// 旧＝文字列のまま持って css()（配列前提・WeakMap の覚え）が毎フレーム例外＝render worker がフレームを丸ごと落としていた（2026-10-13）
{
	const { layer, ctx } = mkLayer();
	layer.setUserLabels("u", [
		{ anchor: [139.7, 35.68], text: "Str", color: "#dff5e3", halo: "#0b1021", haloW: 2 },
		{ anchor: [139.71, 35.69], text: "Def", color: undefined, halo: undefined },
		{ anchor: [139.69, 35.67], text: "Arr", color: [1, 0, 0, 1], halo: [0, 0, 0, 1] },
	]);
	assert.doesNotThrow(() => { for (let i = 0; i < 30; i++) { ctx.log.length = 0; layer.draw(cam); } }, "文字列の色でも描画は落ちない");
	const fillOf = t => ctx.log.find(e => e.op === "fill" && e.s === t)?.fill;
	assert.equal(fillOf("Str"), "rgba(223,245,227,1)", "CSS の色（#dff5e3）が効く");
	assert.equal(fillOf("Def"), "rgba(38,46,56,1)", "色の無い注記＝既定の色");
	assert.equal(fillOf("Arr"), "rgba(255,0,0,1)", "配列の色は従来どおり");
}

// ── 17. 星空の注記（z<5）＝GPU の受け口（kind "webgpu"）へは字は pointText・メシエの記号と月は焼いた絵の pointIcon（T-P3）・最前面（layer(null, true)）・
// 2D の文脈には直に描かない。Canvas2D の受け口は今までどおり直描き（既定の絵は変えない）
{
	const dirs = []; for (let i = 0; i < 24; i++) for (let j = 1; j < 12; j++) { const lo = i / 24 * 2 * Math.PI, la = (j / 12 - 0.5) * Math.PI; dirs.push([Math.cos(la) * Math.cos(lo), Math.sin(la), Math.cos(la) * Math.sin(lo)]); }   // 天球を一回り（どれかは地球の外に見える）
	const sky = { constellations: dirs.map((cel, i) => ({ cel, name: "C" + i })), planets: dirs.filter((_, i) => i % 6 === 0).map((cel, i) => ({ cel, name: "P" + i })), messier: dirs.filter((_, i) => i % 3 === 1).map((cel, i) => ({ cel, name: "M" + i, type: ["gc", "s", "oc", "pn"][i % 4] })) };
	const z = { ...cam, zoom: 1.5 };
	const calls = [], ctx2 = fakeCtx({ width: W, height: H });
	const sink = { kind: "webgpu", ctx2d: ctx2, begin() {}, end() {}, clear() {}, fontsChanged() {}, layer: (li, pin) => calls.push(["layer", li, pin]), shield() {}, lineIcon() {}, lineText() {},
		pointIcon: (src, ib, sx, sy, Ti, irot, o) => calls.push(["icon", src, ib, irot, o]), pointText: (tl, font, T, sx, sy, x0, y0, just, p, o) => calls.push(["text", tl.lines[0], font, p.color, o, x0 + tl.w / 2, sx]), stats: () => ({ glyphs: 0 }) };
	const canvas = { width: W, height: H, getContext: () => ctx2 };
	const layer = createLabelLayer(canvas, { sink });
	layer.setSky(sky); layer.setMoon({ cel: dirs[60], sunCel: dirs[66], k: 0.3 });
	layer.draw(z);
	const tx = calls.filter(c => c[0] === "text"), ic = calls.filter(c => c[0] === "icon");
	assert.ok(tx.some(c => /^C/.test(c[1])) && tx.some(c => /^P/.test(c[1])) && tx.some(c => /^M/.test(c[1])), `星座・惑星・メシエの名が受け口へ（${tx.length}）`);
	assert.ok(tx.every(c => Math.abs(c[5] - c[6]) < 1e-9), "名は錨の真ん中（中央揃え）");
	assert.ok(tx.filter(c => /^C/.test(c[1])).every(c => /^11px /.test(c[2]) && c[4] <= 0.65 + 1e-9), "星座名＝11px・不透明度 0.65×出現度");
	assert.ok(ic.length > 0 && ic.every(c => c[1] && c[1].width > 0 && c[2][2] > 0), `メシエの記号は焼いた絵（${ic.length}）`);
	assert.equal(new Set(ic.filter(c => c[2][2] === 20).map(c => c[1])).size <= 4, true, "メシエの記号は 4 種だけ焼く（同じ種は同じ絵）");
	const L0 = calls.findIndex(c => c[0] === "layer"), first = calls.findIndex(c => c[0] === "text" || c[0] === "icon");
	assert.ok(L0 >= 0 && L0 < first && calls[L0][1] === null && calls[L0][2] === true, "星空は最前面（層の位置に描かない）");
	assert.equal(ctx2.log.filter(e => e.op === "fill").length, 0, "2D の文脈には直に描かない");
	// Canvas2D の受け口（既定）＝今までどおり直描き
	const { layer: l2, ctx: c2 } = mkLayer(); l2.setSky(sky); l2.draw(z);
	assert.ok(c2.log.some(e => e.op === "fill" && /^C/.test(e.s)), "Canvas2D の受け口は星座名を fillText で");
}

// ── 18. 利用者の組の順（setUserOrder・T-P3）＝別々の鍵で sort を焼いた 2 組（vector の描く層＝鍵 50・geojson の層＝鍵 3）が同じ点を取り合う時、
// 焼いた sort（鍵の大きい方が先）でなく、MapLibre の層の順（後の層が先に置く）で比べる。順を入れ替えれば勝ちも替わる
{
	const { layer } = mkLayer();
	const at = [139.7, 35.68];
	layer.setUserLabels("vt:vec", [{ anchor: at, text: "Vector", sort: -1e6 - 50 * 1e3, usk: 0, size: 16 }]);
	layer.setUserLabels("vt:gj", [{ anchor: at, text: "Geojson", sort: -1e6 - 3 * 1e3, usk: 0, size: 16 }]);
	const won = () => layer.placed().map(q => q.text).join();
	layer.draw(cam);
	assert.equal(won(), "Vector", "順が無い間は焼いた sort（鍵の大きい vector が先）");
	layer.setUserOrder(["vt:vec", "vt:gj"]); layer.draw(cam);
	assert.equal(won(), "Geojson", "層の順で geojson が上＝geojson が先に置く");
	layer.setUserOrder(["vt:gj", "vt:vec"]); layer.draw(cam);
	assert.equal(won(), "Vector", "moveLayer で入れ替えれば vector が先");
}

console.log("labels2d: ok");

// ── 19. 縦に近い線の横書き＝読む向きは下から上へ揃う（旧＝線の僅かな傾きの符号で上向き・下向きに混ざった）。同じ名前の別の線（dn）＝symbol-spacing より近ければ 1 つに畳む・同じ線の錨と dn の無い注記は畳まない
{
	const D = Math.PI / 180, lat0 = 35.705, lon0 = 139.65, Z = 16, PXM = 256 * 2 ** Z / 360, cl = Math.cos(lat0 * D);
	const road = (az, lenPx, extra = {}, dx = 0, dy = 0) => { const lo = lon0 + dx / (PXM * cl), la = lat0 - dy / (PXM * cl), dlon = Math.sin(az * D) * lenPx / 2 / (PXM * cl), dlat = Math.cos(az * D) * lenPx / 2 / (PXM * cl); return lab("Naka-dori", lo, la, { lp: 2, path: new Float64Array([lo - dlon, la - dlat, lo + dlon, la + dlat]), cum: new Float32Array([0, lenPx / cl * 16]), tz: Z, upp: 16, lc: 0, sp: 300, ov: true, key: "n" + az + "_" + dx + "_" + dy, lg: "g" + az + "_" + dx + "_" + dy, ...extra }); };
	const c16 = { center: [lon0, lat0], dpr: 1, zoom: Z, pitch: 0, bearing: 0 };
	// 方位 ±2°・178°・182°（どれも縦から 2°）＝字 "N" は "i"（最後の字）より下＝下から上へ読む
	for (const az of [2, -2, 178, 182, 0, 180]) {
		const { layer, ctx } = mkLayer(); layer.setLabels([road(az, 200)]); layer.draw(c16);
		const f = ctx.log.filter(e => e.op === "fill"), n = f.find(e => e.s === "N"), i = f.find(e => e.s === "i");
		assert.ok(n && i && n.y > i.y + 20, `縦に近い線（方位 ${az}）＝下から上へ（N ${n?.y.toFixed(0)}・i ${i?.y.toFixed(0)}）`);
	}
	// 斜めの線は従来どおり左から右へ
	for (const az of [45, 135, 225, 315]) {
		const { layer, ctx } = mkLayer(); layer.setLabels([road(az, 200)]); layer.draw(c16);
		const f = ctx.log.filter(e => e.op === "fill"), n = f.find(e => e.s === "N"), i = f.find(e => e.s === "i");
		assert.ok(n && i && n.x < i.x, `斜めの線（方位 ${az}）＝左から右へ`);
	}
	// 同じ名前の短い線が 1 本の通りに 3 つ（東西・120px ずつ）＝dn なら 1 つ・無ければ 3 つ
	const lines = layer => layer.placed().filter(q => q.line);
	const three = extra => [-120, 0, 120].map(dx => road(90, 110, extra, dx, 0));
	{ const { layer } = mkLayer(); layer.setLabels(three({ dn: true })); layer.draw(c16); assert.equal(lines(layer).length, 1, "dn＝同じ名前の別の線は間隔の中で 1 つ"); }
	{ const { layer } = mkLayer(); layer.setLabels(three({})); layer.draw(c16); assert.equal(lines(layer).length, 3, "dn 無し＝従来どおり線ごと"); }
	// 間隔より遠い別の線（400px 先）は残る・別の名前は畳まない・同じ線の中の錨（長い線）は畳まない
	{ const { layer } = mkLayer(); layer.setLabels([road(90, 110, { dn: true }, -200, 0), road(90, 110, { dn: true }, 200, 0)]); layer.draw(c16); assert.equal(lines(layer).length, 2, "間隔より遠ければ両方"); }
	{ const { layer } = mkLayer(); layer.setLabels([road(90, 110, { dn: true }, -60, 0), road(90, 110, { dn: true, text: "Kita-dori" }, 60, 0)]); layer.draw(c16); assert.equal(lines(layer).length, 2, "別の名前は畳まない"); }
	{ const { layer } = mkLayer(); layer.setLabels([road(90, 700, { dn: true })]); layer.draw(c16); assert.ok(lines(layer).length >= 2, `同じ線の錨は畳まない（${lines(layer).length}）`); }
}

// ── 点の注記の間引き（sp・2026-12-08）＝同じ層・同じ文字の点は sp（画面 px）より近くに置かない（地理院の注記は 1 つの市町村名を 10〜20 km おきに 2〜3 点持つ）。
// sp の無い点は今まで通り両方出る・別の名前は畳まない・sp より遠ければ両方出る
{
	const Z = 12, lat0 = 35.6, lon0 = 138.6, cl = Math.cos(lat0 * Math.PI / 180), PXM = 256 * 2 ** Z / 360, c12 = { center: [lon0, lat0], dpr: 1, zoom: Z, pitch: 0, bearing: 0 };
	const pt = (text, dx, extra = {}) => lab(text, lon0 + dx / (PXM * cl), lat0, { li: 3, key: text + dx, ...extra });
	const names = L => { const { layer } = mkLayer(); layer.setLabels(L); layer.draw(c12); return layer.placed().map(q => q.text ?? q.key); };
	assert.equal(names([pt("甲府市", -150), pt("甲府市", 150)]).length, 2, "sp なし＝両方出る（今まで通り）");
	assert.equal(names([pt("甲府市", -150, { sp: 1200 }), pt("甲府市", 150, { sp: 1200 })]).length, 1, "同じ層・同じ名前＝1 つ");
	assert.equal(names([pt("甲府市", -150, { sp: 1200 }), pt("甲州市", 150, { sp: 1200 })]).length, 2, "別の名前は畳まない");
	assert.equal(names([pt("甲府市", -150, { sp: 200 }), pt("甲府市", 150, { sp: 200 })]).length, 2, "間隔より遠ければ両方");
	assert.equal(names([pt("甲府市", -150, { sp: 1200 }), pt("甲府市", 150, { sp: 1200, li: 4 })]).length, 2, "別の層は畳まない");
}

// ── 深いチルトで注記を消す（setTiltFade・Kenji 2026-12-25「チルトが深くなると地名を出す必要がない」）
// 40° まで＝そのまま・40〜50° で薄く・50° 以上＝描かない・衝突判定もしない（当選が空）・戻すとまた出る。null＝消さない
{
	const { layer, ctx } = mkLayer({ fadeMs: 1e-6 });   // フェードは時計で進む＝この試しでは一瞬で
	layer.setLabels([lab("Tokyo", 139.7, 35.68)]);
	const at = deg => { for (let i = 0; i < 30; i++) { ctx.log.length = 0; layer.draw({ ...cam, pitch: deg * Math.PI / 180 }); } const e = ctx.log.find(q => q.op === "fill" && q.s === "Tokyo"); return e ? +String(e.fill).match(/,([\d.]+)\)$/)[1] * e.alpha : 0; };
	assert.ok(at(45) > 0.9, "消しの指定なし＝45° でも出る");
	layer.setTiltFade([40, 50]);
	assert.ok(at(30) > 0.9, "30° は濃いまま");
	const mid = at(45); assert.ok(mid > 0.05 && mid < 0.95, `45° は薄い（${mid}）`);
	assert.equal(at(55), 0, "50° 超は描かない");
	const n0 = layer.stats().collides; for (let i = 0; i < 5; i++) layer.draw({ ...cam, pitch: 60 * Math.PI / 180 }); assert.equal(layer.stats().collides, n0, "消えている間は衝突判定を回さない");
	assert.equal(layer.placed().length, 0, "消えている間は当選が空");
	assert.ok(at(20) > 0.9, "戻すとまた出る");
	layer.setTiltFade(null); assert.ok(at(60) > 0.9, "null＝消さない");
	// z の門（Kenji 2026-12-26「ビルが立ち上がったらにしましょう」）＝建物が立つ z16〜17 より引いた絵（ここは z14）では傾けても消さない
	layer.setTiltFade([40, 50], [16, 17]); assert.ok(at(60) > 0.9, "z14＝建物が立つ前は 60° でも出る");
	const atZ = (deg, z) => { for (let i = 0; i < 30; i++) { ctx.log.length = 0; layer.draw({ ...cam, zoom: z, pitch: deg * Math.PI / 180 }); } const e = ctx.log.find(q => q.op === "fill" && q.s === "Tokyo"); return e ? +String(e.fill).match(/,([\d.]+)\)$/)[1] * e.alpha : 0; };
	assert.equal(atZ(60, 17.5), 0, "z17.5（建物が立った）＝60° で消える");
	const half = atZ(60, 16.5); assert.ok(half > 0.05 && half < 0.95, `z16.5＝立ち上がる途中は薄い（${half}）`);
	assert.ok(atZ(30, 17.5) > 0.9, "z17.5 でも 30° は出る");
}
console.log("labels2d tilt fade: ok");
