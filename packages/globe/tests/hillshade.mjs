// hillshade.js の shadeTile＝MapLibre 6.11.2 の hillshade_prepare＋hillshade fragment を画素で写した物の検定（node・網なし）。
// 2026-09-30：傾き atan(0.625·|d|)・勾配×DEM の実寸・頭打ち ±4・向き atan(d.y,−d.x)・method 5 つ（公式例の門で斜面が暗すぎた）。
import { shadeTile, hillshadeParams, createHillshadeProvider } from "../src/hillshade.ts";

let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };
const W = [1, 1, 1, 1], K = [0, 0, 0, 1];
const plane = (n, fx, fy) => Float32Array.from({ length: n * n }, (_, i) => fx * (i % n) + fy * Math.floor(i / n));   // 高さ＝fx·x＋fy·y（y は南へ）
const px = (rgba, n, x, y) => { const o = (y * n + x) * 4; return [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]]; };
const run = (h, n, paint, z = 12) => shadeTile({ h, n, z, lat0: 0.01, lat1: -0.01, p: hillshadeParams({ "hillshade-shadow-color": K, "hillshade-highlight-color": W, "hillshade-accent-color": K, ...paint }) });

// 平ら＝何も塗らない（standard）
{ const n = 8, r = run(plane(n, 0, 0), n, {}); ok("平らは透明", px(r, n, 4, 4)[3] === 0, px(r, n, 4, 4).join(",")); }

// 向き：東へ上る斜面（西向きの面）＝西からの光で明るい・東からの光で暗い（旧の式は 45° の線で折り返していた＝315° 以外で狂う）
{
	const n = 16, h = plane(n, 20, 0);
	const west = px(run(h, n, { "hillshade-illumination-direction": 270 }), n, 8, 8), east = px(run(h, n, { "hillshade-illumination-direction": 90 }), n, 8, 8);
	ok("西からの光＝明るい（highlight）", west[0] > 200 && west[3] > 0, west.join(","));
	ok("東からの光＝暗い（shadow）", east[0] < 50 && east[3] > 0, east.join(","));
	const north = px(run(plane(n, 0, -20), n, { "hillshade-illumination-direction": 0 }), n, 8, 8);   // 北へ上る＝南向きの面・北からの光＝影
	ok("北へ上る面に北からの光＝暗い", north[0] < 50 && north[3] > 0, north.join(","));
}

// 強さ：MapLibre の式をそのまま手で計算した値と一致（standard・z12・赤道・実寸 n で割る）
{
	const n = 16, z = 12, fx = 300, h = plane(n, fx, 0);
	const ex = (z - 15) * 0.3, k0 = n / Math.pow(2, ex + 28.2562 - z);
	const raw = 8 * fx * k0, packed = Math.round(Math.max(0, Math.min(1, raw / 8 + 128 / 255)) * 255) / 255, d = (packed - 128 / 255) * 8 / Math.cos(0);
	const slope = Math.atan(0.625 * Math.abs(d)), I = 0.5, k = 1, alpha = Math.sin(slope) * k;   // I＝0.5 は scaled＝slope・accent は黒×(1−cos)
	const accentA = (1 - Math.cos(slope)) * k, want = accentA * (1 - alpha) + alpha;
	const got = px(run(h, n, {}, z), n, 8, 8)[3] / 255;
	ok("standard の不透明度＝MapLibre の式（意味のある強さで）", want > 0.2 && Math.abs(got - want) < 0.01, `got ${got.toFixed(3)} want ${want.toFixed(3)} (旧の式なら ${(Math.sin(Math.atan(1.25 * Math.min(1, raw))) ).toFixed(3)} 前後)`);
	const got256 = px(run(plane(32, fx, 0), 32, {}, z), 32, 16, 16)[3] / 255;
	ok("DEM の実寸で勾配が変わる（32px は 16px の 2 倍の勾配）", got256 > got, `${got256.toFixed(3)} > ${got.toFixed(3)}`);
}

// 頭打ち ±4：急な崖でも d は 4 を超えない（旧 ±1）
{
	const n = 8, r = run(plane(n, 1e6, 0), n, { "hillshade-exaggeration": 0.5 }), a = px(r, n, 4, 4)[3] / 255;
	const want = (() => { const s = Math.atan(0.625 * (1 - 128 / 255) * 8), al = Math.sin(s); return (1 - Math.cos(s)) * (1 - al) + al; })();
	ok("急な崖は ±4 で頭打ち", Math.abs(a - want) < 0.01, `${a.toFixed(3)} vs ${want.toFixed(3)}`);
}

// multidirectional：光ごとの色が混ざる（旧＝最初の光だけ）
{
	const n = 16, h = plane(n, 20, 0);
	const p = hillshadeParams({ "hillshade-method": "multidirectional", "hillshade-illumination-direction": [270, 90], "hillshade-illumination-altitude": [30, 30],
		"hillshade-highlight-color": [[1, 0, 0, 1], [0, 1, 0, 1]], "hillshade-shadow-color": [[0, 0, 1, 1], [1, 1, 0, 1]] });
	ok("光の本数＝最長に揃う", p.directions.length === 2 && p.altitudes.length === 2 && p.highlights.length === 2 && p.shadows.length === 2);
	const c = px(shadeTile({ h, n, z: 12, lat0: 0.01, lat1: -0.01, p }), n, 8, 8);
	ok("西の光の highlight（赤）と東の光の shadow（黄）が混ざる", c[0] > 100 && c[1] > 30 && c[3] > 0, c.join(","));
	const q = hillshadeParams({ "hillshade-illumination-direction": [0, 90, 180], "hillshade-highlight-color": "#fff" });
	ok("足りない光は最後の値で埋める", q.highlights.length === 3 && q.altitudes.join() === "45,45,45");
}

// basic・combined・igor も色を出す（未知の method は standard）
{
	const n = 16, h = plane(n, 20, 0);
	for (const m of ["basic", "combined", "igor"]) { const c = px(run(h, n, { "hillshade-method": m, "hillshade-illumination-direction": 270 }), n, 8, 8); ok(`method ${m}`, c[3] > 0, c.join(",")); }
	ok("未知の method＝standard", hillshadeParams({ "hillshade-method": "nope" }).method === "standard");
}

// warn：知らない hillshade-method（standard で描く）は知らせる・知っている 5 つと未指定は黙る
{
	const store = { spec: { tileSize: 256, minzoom: 0, maxzoom: 14, bounds: null }, tile: async () => null };
	const msgs = [], mk = paint => { const hs = createHillshadeProvider({ dem: null, paint, tiles: store, warn: m => msgs.push(m) }); return hs; };
	for (const m of [undefined, "standard", "basic", "combined", "igor", "multidirectional"]) mk(m ? { "hillshade-method": m } : {}).close();
	ok("既知の method と未指定は警告なし", msgs.length === 0, msgs.join(" | "));
	const hs = mk({ "hillshade-method": "bogus" });
	ok("知らない method は警告 1 回", msgs.length === 1 && /bogus/.test(msgs[0]) && /standard/.test(msgs[0]), msgs.join(" | "));
	ok("描く形は standard のまま", hillshadeParams({ "hillshade-method": "bogus" }).method === "standard");
	hs.setPaint({ "hillshade-method": "nope" }); hs.setPaint({ "hillshade-method": "igor" });
	ok("setPaint も同じ", msgs.length === 2 && /nope/.test(msgs[1]), msgs.join(" | "));
	hs.close();
	let threw = false; try { createHillshadeProvider({ dem: null, paint: { "hillshade-method": "bogus" }, tiles: store }).close(); } catch { threw = true; }
	ok("warn 無しでも動く", !threw);
}

{
	// 勾配を外から渡す道（EqualTiles の番地のままの陰影・2026-12-03）＝同じ斜面なら、メルカトルの 1 枚（高さの差分から）と同じ色
	const p = hillshadeParams({ "hillshade-exaggeration": 0.5 }), n = 64, z = 9, px = 40075016.686 / (512 * 2 ** z) * (512 / n);
	let worst = 0;
	for (const [sE, sN] of [[0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2], [0.1, 0.1], [0.03, -0.3]]) {
		const h = new Float32Array(n * n), g = new Float32Array(n * n * 2);
		for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { h[y * n + x] = 1000 + sE * x * px - sN * y * px; g[(y * n + x) * 2] = sE; g[(y * n + x) * 2 + 1] = sN; }
		const a = shadeTile({ h, n, z, lat0: 0.01, lat1: -0.01, p }), b = shadeTile({ h, n, z, lat0: 0, lat1: 0, grad: g, p }), i = (n / 2 * n + n / 2) * 4;
		for (let k = 0; k < 4; k++) worst = Math.max(worst, Math.abs(a[i + k] - b[i + k]));
	}
	ok(`勾配を渡す陰影＝メルカトルの差分の陰影と同じ色（差 ${worst}）`, worst <= 2);
}

// 絵づくりを worker へ頼む口（relief-bake.ts）：h は写しを転送（元の配列は残る）・返事は頼んだ順に依らず id で結ぶ・worker が落ちたら reject（呼び手がその場で作る）
{
	const { createReliefBake } = await import("../src/relief-bake.ts");
	const made = [];
	const spawn = role => { const w = { role, postMessage(m, tr) { w.got = m; w.tr = tr; setTimeout(() => w.onmessage({ data: { id: m.id, bitmap: { tag: m.kind + m.n } } }), m.kind === "shade" ? 20 : 1); }, terminate() { w.dead = true; } }; made.push(w); return w; };
	const bake = createReliefBake(spawn, 1), h = new Float32Array(16).fill(7);
	const [a, b] = await Promise.all([bake({ kind: "shade", z: 3, x: 1, y: 2, n: 4, zEq: 5.6, p: {} }, h), bake({ kind: "relief", n: 4, ramp: { n: 0 } }, h)]);
	ok("worker へ頼む：役割 relief の 1 本・返事は id で結ぶ", made.length === 1 && made[0].role === "relief" && a.tag === "shade4" && b.tag === "relief4");
	ok("worker へ頼む：h は写しを転送（元は残る）", h.length === 16 && h[0] === 7 && made[0].tr.length === 1 && made[0].got.h !== h);
	const pend = bake({ kind: "relief", n: 8, ramp: { n: 0 } }, h); made[0].onmessage = () => {}; made[0].onerror({ message: "boom" });
	let rej = 0; await pend.catch(() => rej++); await bake({ kind: "relief", n: 8, ramp: { n: 0 } }, h).catch(() => rej++);
	ok("worker が落ちたら reject（その後の頼みも）＝呼び手がその場で作る", rej === 2);
	bake.close();
}

console.log(fail ? `\n✗ ${fail} 件失敗` : "\n✓ hillshade 全 PASS");
process.exit(fail ? 1 : 0);
