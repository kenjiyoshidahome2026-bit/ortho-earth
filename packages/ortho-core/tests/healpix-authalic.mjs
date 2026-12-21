// t-healpix-authalic: EqualTiles の緯度の版 authalic（等積緯度）の検定（2026-12-08・Kenji「真の等積にしよう。楕円体が宇宙との違い」）。
// 守るもの＝①級数（healpix.ts の HPX_AUTH_FWD／INV）は定義の式 sin ξ＝q(φ)/q_p（Snyder 3-11・3-12）と同じ ②往復する
// ③authalic の版では WGS84 の楕円体の上でセルの面積が全部同じ（geodetic の版では赤道と極で 1.35% 違う）④版の切り替えが効く所（面を決め打ちにした写し・
// 標高の読み口・シェーダの JS 版・面の窓）が全部同じ版で動く ⑤束の目録の lat が版と違えば読み口が止める ⑥geodetic の版は元のまま
import { setHpxAuthalic, hpxIsAuthalic, hpxLatMode, hpxLatMismatch, authalicLat, geodeticLatOfAuthalic, hpxLatToZ, hpxZToLat, lonLatToXYF, xyfToLonLat, lonLatToNest, hpxBoundary, hpxLatWgsl, hpxLatGlsl, HPX_AUTH_FWD, HPX_AUTH_COEFS, hpxEllipsoid } from "../src/healpix.ts";
import { ELLIPSOIDS, parseEllipsoidName } from "../src/ellipsoid.ts";
import { execFileSync } from "node:child_process";
import { hpxFaceWindow, hpxSplitFaces } from "../src/healpixvt.ts";
import { hpxZ } from "../src/elevation/healpixread.ts";
import { hpxTileUV } from "../src/ground-tile-col.ts";
import { checkHpxVtIndex } from "../src/healpix-vt-src.ts";
import { checkHpxDemIndex } from "../src/elevation/hpxdem.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
const D2R = Math.PI / 180, A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F), E = Math.sqrt(E2), B = A * (1 - F);
const q = s => (1 - E2) * (s / (1 - E2 * s * s) + Math.atanh(E * s) / E), QP = q(1);
ok(!hpxIsAuthalic() && hpxLatMode() === "geodetic", "既定の版は geodetic（今の本番の束）");
ok(hpxEllipsoid() === "WGS84" && HPX_AUTH_FWD === HPX_AUTH_COEFS.WGS84.fwd, "既定の楕円体は WGS84（ORTHO_ELLIPSOID が無い時）");

// ⑦ 楕円体ごとの係数（WGS84・GRS80）＝それぞれの楕円体の定義の式と同じ・2 つの差は地面で 1 mm 未満（2026-12-20・GRS80 も選べる）
for (const name of ["WGS84", "GRS80", "MARS"]) {
	const { f } = ELLIPSOIDS[name], e2 = f * (2 - f), e = Math.sqrt(e2), qq = s => (1 - e2) * (s / (1 - e2 * s * s) + Math.atanh(e * s) / e), qp = qq(1), c = HPX_AUTH_COEFS[name];
	const sr = (k, a) => a + k[0] * Math.sin(2 * a) + k[1] * Math.sin(4 * a) + k[2] * Math.sin(6 * a) + k[3] * Math.sin(8 * a);
	let w = 0, wr = 0;
	for (let i = -8990; i <= 8990; i++) {
		const p = i / 100 * D2R, v = qq(Math.sin(p)) / qp, ex = Math.atan2(v, Math.sqrt((1 - v) * (1 + v)));
		w = Math.max(w, Math.abs(sr(c.fwd, p) - ex)); wr = Math.max(wr, Math.abs(sr(c.inv, sr(c.fwd, p)) - p));
	}
	ok(w < 5e-13 && wr < 5e-13, `${name}：級数は定義の式と同じ（最大差 ${w.toExponential(1)} rad・往復 ${wr.toExponential(1)} rad）`);
}
{
	let w = 0; for (let i = 0; i <= 9000; i++) { const p = i / 100 * D2R, d = (k, a) => k[0] * Math.sin(2 * a) + k[1] * Math.sin(4 * a) + k[2] * Math.sin(6 * a) + k[3] * Math.sin(8 * a); w = Math.max(w, Math.abs(d(HPX_AUTH_COEFS.WGS84.fwd, p) - d(HPX_AUTH_COEFS.GRS80.fwd, p))); }
	ok(w * 6378137 < 1e-3 && w > 0, `WGS84 と GRS80 の等積緯度の差は最大 ${(w * 6378137 * 1000).toFixed(3)} mm（束はどちらで読んでも同じ）`);
	ok(ELLIPSOIDS.GRS80.a === ELLIPSOIDS.WGS84.a && Math.abs(ELLIPSOIDS.GRS80.b - ELLIPSOIDS.WGS84.b) < 2e-4, `極半径の差 ${((ELLIPSOIDS.GRS80.b - ELLIPSOIDS.WGS84.b) * 1000).toFixed(3)} mm`);
	ok(parseEllipsoidName("grs 80") === "GRS80" && parseEllipsoidName("WGS 1984") === "WGS84" && parseEllipsoidName("bessel") === null, "楕円体の名前の書き方");
	const run = env => execFileSync(process.execPath, ["--input-type=module", "-e", `import { hpxEllipsoid, HPX_AUTH_FWD, HPX_AUTH_COEFS } from ${JSON.stringify(new URL("../src/healpix.ts", import.meta.url).href)}; import { ELL_AXIS_RATIO } from ${JSON.stringify(new URL("../src/ellipsoid.ts", import.meta.url).href)}; console.log(hpxEllipsoid(), HPX_AUTH_FWD === HPX_AUTH_COEFS[hpxEllipsoid()].fwd, ELL_AXIS_RATIO);`], { env: { ...process.env, ...env } }).toString().trim().split(" ");
	const g = run({ ORTHO_ELLIPSOID: "GRS80" });
	ok(g[0] === "GRS80" && g[1] === "true" && +g[2] === 1 - 1 / 298.257222101, "ORTHO_ELLIPSOID=GRS80 で GRS80 の係数と b/a になる");
	// 球（月・2026-12-21）：係数は全部 0＝等積緯度は測地緯度そのもの・b/a＝1・面積等価球の半径＝半径
	const m = run({ ORTHO_ELLIPSOID: "MOON" });
	ok(m[0] === "MOON" && m[1] === "true" && +m[2] === 1, "ORTHO_ELLIPSOID=MOON で球の係数（0）と b/a＝1 になる");
	ok(ELLIPSOIDS.MOON.a === 1737400 && ELLIPSOIDS.MOON.b === 1737400 && ELLIPSOIDS.MOON.e2 === 0 && HPX_AUTH_COEFS.MOON.fwd.every(v => v === 0) && HPX_AUTH_COEFS.MOON.inv.every(v => v === 0), "MOON＝半径 1737.4 km の球");
	const mg = execFileSync(process.execPath, ["--input-type=module", "-e", `import { AUTHALIC_R, geodesicDistance } from ${JSON.stringify(new URL("../src/geodesic.ts", import.meta.url).href)}; import { hpxLatToZ, hpxZToLat, setHpxAuthalic } from ${JSON.stringify(new URL("../src/healpix.ts", import.meta.url).href)}; setHpxAuthalic(true); let w = 0; for (let i = -900; i <= 900; i++) { const l = i / 10; w = Math.max(w, Math.abs(hpxLatToZ(l) - Math.sin(l * Math.PI / 180)), Math.abs(hpxZToLat(Math.sin(l * Math.PI / 180)) - l)); } console.log(AUTHALIC_R, geodesicDistance([0, 0], [90, 0]), w);`], { env: { ...process.env, ORTHO_ELLIPSOID: "MOON" } }).toString().trim().split(" ").map(Number);
	ok(Math.abs(mg[0] - 1737400) < 1e-6 && Math.abs(mg[1] - Math.PI / 2 * 1737400) < 1e-6 && mg[2] < 1e-12, `MOON：面積等価球の半径＝${mg[0]} m・赤道の 1/4 周＝πR/2・authalic の z＝sin(緯度)（差 ${mg[2].toExponential(1)}）`);
	ok(parseEllipsoidName("moon") === "MOON" && parseEllipsoidName("IAU Moon 2015") === "MOON", "月の名前の書き方");
	let threw = false; try { execFileSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL("../src/ellipsoid.ts", import.meta.url).href)})`], { env: { ...process.env, ORTHO_ELLIPSOID: "bessel" }, stdio: "pipe" }); } catch { threw = true; }
	ok(threw, "知らない楕円体の名前は止める");
}

// ⑨ 火星（2026-12-22・ORTHO_ELLIPSOID=MARS）＝IAU 2015 の楕円体（3396.19／3376.20 km）・等積緯度の級数は ⑦ で定義と突き合わせ済み・地球や月の束とは混ぜない
{
	const M = ELLIPSOIDS.MARS;
	ok(M.a === 3396190 && Math.abs(M.b - 3376200) < 1e-6 && Math.abs(1 / M.f - 169.8944472236118) < 1e-9, `MARS＝赤道 3396.19 km・極 ${M.b.toFixed(3)} m・1/f ${(1 / M.f).toFixed(6)}`);
	ok(parseEllipsoidName("mars") === "MARS" && parseEllipsoidName("IAU Mars 2015") === "MARS", "火星の名前の書き方");
	const src = new URL("../src/", import.meta.url).href;
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
		import { hpxEllipsoid, hpxLatMode, hpxLatMismatch, HPX_AUTH_FWD, HPX_AUTH_COEFS } from ${JSON.stringify(src + "healpix.ts")};
		import { ELL_AXIS_RATIO, BODY_MEAN_R_M, BODY_CIRC_M } from ${JSON.stringify(src + "ellipsoid.ts")};
		console.log(JSON.stringify([hpxEllipsoid(), hpxLatMode(), ELL_AXIS_RATIO, HPX_AUTH_FWD === HPX_AUTH_COEFS.MARS.fwd, BODY_MEAN_R_M, BODY_CIRC_M,
			hpxLatMismatch("authalic", "MARS"), hpxLatMismatch("geodetic", "MARS"), hpxLatMismatch("authalic", "WGS84"), hpxLatMismatch("authalic", "MOON")]));`],
		{ env: { ...process.env, ORTHO_ELLIPSOID: "MARS", HPX_AUTHALIC: "1" }, stdio: ["ignore", "pipe", "inherit"] }).toString();
	const [name, mode, ratio, coef, meanR, circ, okA, geo, earth, moon] = JSON.parse(out);
	ok(name === "MARS" && mode === "authalic" && Math.abs(ratio - 3376200 / 3396190) < 1e-15 && coef, "ORTHO_ELLIPSOID=MARS HPX_AUTHALIC=1：火星の係数・b/a・目録は authalic");
	ok(meanR === 3389500 && Math.abs(circ - 2 * Math.PI * 3396190) < 1e-6, "火星の平均半径 3389.5 km・赤道一周＝2πa");
	ok(okA === null && /geodetic latitude/.test(geo ?? "") && /on WGS84 but this build reads MARS/.test(earth ?? "") && /on MOON but this build reads MARS/.test(moon ?? ""), "火星の頁は火星の authalic の束だけ読む（地球・月・geodetic の束は止める）");
	ok(/on MARS but this build reads WGS84/.test(hpxLatMismatch("authalic", "MARS") ?? ""), "地球の頁は火星の束を読まない");
}

// ⑩ 水星・金星（2026-12-22）＝球（2439.4／6051.8 km）・係数 0・天体ごとに束を分ける
{
	ok(ELLIPSOIDS.MERCURY.a === 2439400 && ELLIPSOIDS.MERCURY.f === 0 && ELLIPSOIDS.VENUS.a === 6051800 && ELLIPSOIDS.VENUS.f === 0 && HPX_AUTH_COEFS.MERCURY.fwd.every(c => c === 0) && HPX_AUTH_COEFS.VENUS.inv.every(c => c === 0), "MERCURY・VENUS＝球（係数 0）");
	ok(parseEllipsoidName("mercury") === "MERCURY" && parseEllipsoidName("IAU Venus") === "VENUS", "水星・金星の名前の書き方");
	const src = new URL("../src/", import.meta.url).href;
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
		import { hpxLatMode, hpxLatMismatch } from ${JSON.stringify(src + "healpix.ts")};
		import { BODY_MEAN_R_M, BODY_SPHERE_M, BODY_CIRC_M, ELL_AXIS_RATIO } from ${JSON.stringify(src + "ellipsoid.ts")};
		console.log(JSON.stringify([hpxLatMode(), BODY_MEAN_R_M, BODY_SPHERE_M, BODY_CIRC_M, ELL_AXIS_RATIO, hpxLatMismatch("authalic", "VENUS"), hpxLatMismatch("authalic", "MERCURY"), hpxLatMismatch("authalic", "MOON")]));`],
		{ env: { ...process.env, ORTHO_ELLIPSOID: "VENUS" }, stdio: ["ignore", "pipe", "inherit"] }).toString();
	const [mode, meanR, sph, circ, ratio, okV, mer, moon] = JSON.parse(out);
	ok(mode === "authalic" && meanR === 6051800 && sph === 6051800 && Math.abs(circ - 2 * Math.PI * 6051800) < 1e-6 && ratio === 1, "ORTHO_ELLIPSOID=VENUS：半径 6051.8 km の球・目録は authalic");
	ok(okV === null && /on MERCURY but this build reads VENUS/.test(mer ?? "") && /on MOON but this build reads VENUS/.test(moon ?? ""), "金星の頁は金星の束だけ読む");
}

// ⑧ 月の球（2026-12-21・ORTHO_ELLIPSOID=MOON）＝半径 1737.4 km・扁平率 0・等積緯度＝測地緯度・目録は authalic・地球の束とは混ぜない
{
	const M = ELLIPSOIDS.MOON;
	ok(M.a === 1737400 && M.f === 0 && M.b === 1737400 && M.e2 === 0 && HPX_AUTH_COEFS.MOON.fwd.every(c => c === 0), "Moon＝半径 1737.4 km の球（級数の係数は全部 0）");
	ok(parseEllipsoidName("moon") === "MOON" && parseEllipsoidName("IAU Moon") === "MOON", "Moon の名前の書き方");
	const src = new URL("../src/", import.meta.url).href;
	const out = execFileSync(process.execPath, ["--input-type=module", "-e", `
		import { hpxEllipsoid, hpxLatMode, hpxLatToZ, hpxZToLat, hpxLatMismatch, lonLatToNest } from ${JSON.stringify(src + "healpix.ts")};
		import { ELL_AXIS_RATIO } from ${JSON.stringify(src + "ellipsoid.ts")};
		import { checkHpxDemIndex } from ${JSON.stringify(src + "elevation/hpxdem.ts")};
		const dem = { minOrder: 0, maxOrder: 6, format: "hpxd", width: 512, faces: [{ face: 0, file: "face0.pmtiles", tiles: 1, bytes: 1 }] };
		const t = f => { try { f(); return "ok"; } catch (e) { return e.message.includes("WGS84") ? "earth" : e.message; } };
		console.log(JSON.stringify([hpxEllipsoid(), hpxLatMode(), ELL_AXIS_RATIO, Math.abs(hpxLatToZ(35) - Math.sin(35 * Math.PI / 180)), Math.abs(hpxZToLat(0.5) - 30),
			t(() => checkHpxDemIndex({ ...dem, lat: "authalic", ellipsoid: "MOON" })), t(() => checkHpxDemIndex({ ...dem, lat: "geodetic", ellipsoid: "MOON" })),
			t(() => checkHpxDemIndex({ ...dem, lat: "authalic", ellipsoid: "WGS84" })), t(() => checkHpxDemIndex(dem)), lonLatToNest(10, 35, 8)]));`],
		{ env: { ...process.env, ORTHO_ELLIPSOID: "MOON" }, stdio: ["ignore", "pipe", "inherit"] }).toString();
	const [name, mode, ratio, dz, dlat, okA, okG, earthA, earthNone, nest] = JSON.parse(out);
	ok(name === "MOON" && mode === "authalic" && ratio === 1, "ORTHO_ELLIPSOID=MOON：楕円体は Moon・目録に書く版は authalic・b/a＝1");
	ok(dz < 1e-15 && dlat < 1e-12, "月では z＝sin(緯度) そのもの（月の色の束と同じ式）");
	ok(okA === "ok" && okG === "ok", "月の頁は月の束を lat の版によらず読む（球では同じ）");
	ok(earthA === "earth" && earthNone === "earth", "月の頁は地球の束（ellipsoid が WGS84・書いてない）を読まない");
	ok(nest === lonLatToNest(10, 35, 8), "月の番地は地球の geodetic の版と同じ（球の z の式）");
	ok(/on MOON but this build reads WGS84/.test(hpxLatMismatch("authalic", "MOON") ?? "") && hpxLatMismatch(undefined, "GRS80") === null && /unknown ellipsoid/.test(hpxLatMismatch(undefined, "bessel") ?? ""), "地球の頁は月の束を読まない・GRS80 の束は読む・知らない楕円体は止める");
}

// ① 級数 ＝ 定義の式
{
	let w = 0, wr = 0;
	for (let i = -90000; i <= 90000; i++) {
		const lat = i / 1000, s = q(Math.sin(lat * D2R)) / QP, ex = Math.atan2(s, Math.sqrt((1 - s) * (1 + s))) / D2R;   // asin より極の際で桁が残る
		if (Math.abs(lat) < 89.9) w = Math.max(w, Math.abs(authalicLat(lat) - ex));
		wr = Math.max(wr, Math.abs(geodeticLatOfAuthalic(authalicLat(lat)) - lat));
	}
	ok(w < 2e-11, `級数は定義の式 sin ξ＝q(φ)/q_p と同じ（18 万点・最大差 ${w.toExponential(1)} 度＝${(w * D2R * 6371007 * 1e6).toFixed(2)} µm）`);
	ok(wr < 1e-11, `測地緯度 → 等積緯度 → 測地緯度が往復する（最大差 ${wr.toExponential(1)} 度）`);
	ok(authalicLat(90) === 90 && authalicLat(-90) === -90 && authalicLat(0) === 0, "極と赤道は動かない");
	const d45 = authalicLat(45) - 45;
	ok(Math.abs(d45 + 0.12830) < 1e-4, `北緯 45° の等積緯度は ${d45.toFixed(5)}° ずれる（≒ 14.3 km）`);
}

// 楕円体の上の面積：経緯度の多角形（辺を細かく刻む）を等積円筒 (λ, q(φ)) の平面に写せば、面積＝a²/2·∮ q dλ（厳密）。セルの縁を刻んで積分する
const areaOf1 = (order, npix, step) => {
	const ring = hpxBoundary(order, npix, step); let s = 0;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i], b = ring[(i + 1) % ring.length]; let dl = (b[0] - a[0]) * D2R; if (dl > Math.PI) dl -= 2 * Math.PI; if (dl < -Math.PI) dl += 2 * Math.PI;
		s += dl * (q(Math.sin(a[1] * D2R)) + q(Math.sin(b[1] * D2R))) / 2;
	}
	return Math.abs(s) * A * A / 2;
};
const areaOf = (order, npix) => { const a = areaOf1(order, npix, 256), b = areaOf1(order, npix, 512); return b + (b - a) / 3; };   // 台形の和を 2 つの刻みで外挿（冠の縁は (λ, q) で曲がる）
const spread = order => {   // 極を隅に持たないセルで比べる（極の隅は経度が決まらない＝刻みの和が崩れる）
	let lo = Infinity, hi = 0; const n = 12 * 4 ** order;
	for (let p = 0; p < n; p++) { const r = hpxBoundary(order, p, 1); if (r.some(c => Math.abs(c[1]) > 89.9999)) continue; const a = areaOf(order, p); if (a < lo) lo = a; if (a > hi) hi = a; }
	return { lo, hi };
};
const total = 2 * Math.PI * A * A * QP;   // 楕円体の表面積＝2π a² q_p

// ⑥ geodetic の版＝1.35% の差
{
	const g = spread(3), r = g.hi / g.lo - 1;
	ok(r > 0.012 && r < 0.0136, `geodetic の版：Norder 3 のセルの面積は最大 ${(r * 100).toFixed(2)}% 違う（極が大きい）`);
	ok(Math.abs(hpxLatToZ(35) - Math.sin(35 * D2R)) < 1e-16 && hpxZToLat(0.5) === Math.asin(0.5) / D2R, "geodetic の版：z＝sin(測地緯度) のまま");
	ok(Math.abs(hpxFaceWindow(4)[3] - 41.810314895778596) < 1e-12, "geodetic の版：冠と赤道帯の境は 41.81°");
}

// ③④⑤ authalic の版
setHpxAuthalic(true);
try {
	ok(hpxLatMode() === "authalic", "版を authalic に切り替えた");
	for (const order of [0, 1, 3]) {
		const g = spread(order), cell = total / (12 * 4 ** order);
		ok(g.hi / g.lo - 1 < 2e-9 && Math.abs(g.lo / cell - 1) < 2e-9, `authalic の版：Norder ${order} のセルの面積は全部同じ＝楕円体の表面積 ÷ ${12 * 4 ** order}（差 ${(g.hi / g.lo - 1).toExponential(1)}・${(cell / 1e6).toFixed(0)} km²）`);
	}
	{
		let w = 0, seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
		for (let i = 0; i < 20000; i++) { const lon = rnd() * 360 - 180, lat = Math.asin(rnd() * 2 - 1) / D2R, f = lonLatToXYF(lon, lat), ll = xyfToLonLat(f.face, f.x, f.y); if (Math.abs(lat) < 89.99) w = Math.max(w, Math.abs(ll[1] - lat), Math.abs(((ll[0] - lon + 540) % 360) - 180) * Math.cos(lat * D2R)); }
		ok(w < 1e-9, `lonLatToXYF ⇄ xyfToLonLat が往復する（2 万点・最大差 ${w.toExponential(1)} 度）`);
	}
	ok(Math.abs(hpxLatToZ(45) - q(Math.sin(45 * D2R)) / QP) < 1e-13 && Math.abs(hpxZ(45) - hpxLatToZ(45)) === 0, "z＝q(φ)/q_p（標高の読み口の hpxZ も同じ）");
	const w4 = hpxFaceWindow(4)[3];
	ok(Math.abs(w4 - 41.93785391016) < 1e-9 && Math.abs(hpxLatToZ(w4) - 2 / 3) < 1e-12, `冠と赤道帯の境（z＝2/3）は測地緯度 ${w4.toFixed(5)}°（面の窓もこの緯度）`);
	{ const a = lonLatToXYF(139.7, 35.68); setHpxAuthalic(false); const g = lonLatToXYF(139.7, 35.68); setHpxAuthalic(true);
		const km = Math.hypot(a.x - g.x, a.y - g.y) * Math.sqrt(total / 12) / 1000;
		ok(a.face === g.face && km > 9 && km < 16, `東京の面の座標は版で ${km.toFixed(1)} km ぶん変わる（束と読む側の版を混ぜてはいけない訳）`); }
	{   // 面を決め打ちにした写し（焼き器の hpxSplitFaces）＝lonLatToXYF と同じ座標
		let w = 0; const pts = [[139.7, 35.68], [2.35, 48.86], [-74, 40.7], [100, 60], [-60, -75], [20, 5], [179.5, -41.9]];
		for (const [lon, lat] of pts) {
			const d = 1e-4, parts = hpxSplitFaces({ type: "polygon", coords: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] }), f = lonLatToXYF(lon - d, lat - d);
			const hit = parts.find(p => p.face === f.face); if (!hit) { w = 1; continue; }
			let best = 1; for (const ring of hit.parts) for (const p of ring) best = Math.min(best, Math.hypot(p[0] - f.x, p[1] - f.y)); w = Math.max(w, best);
		}
		ok(w < 1e-12, `焼き器の面への写し（hpxSplitFaces）は lonLatToXYF と同じ座標（最大差 ${w.toExponential(1)}）`);
	}
	{   // シェーダの JS 版（地面のタイルの焼き）
		let w = 0;
		for (const [lon, lat] of [[139.7, 35.68], [10, 80], [-120, -85], [45, 0.5], [200, 41.9]]) {
			const o = 8, n = 2 ** o, f = lonLatToXYF(lon, lat), ix = Math.floor(f.x * n), iy = Math.floor(f.y * n), k = f.face & 3, cLon = f.face >= 4 && f.face < 8 ? k * 90 : k * 90 + 45;
			const r = hpxTileUV(lon - cLon, lat, f.face, n, ix, iy); w = Math.max(w, Math.abs(r[0] - (f.x * n - ix)), Math.abs(r[1] - (f.y * n - iy)));
		}
		ok(w < 1e-7, `地面のタイルの写し（hpxTileUV）は lonLatToXYF と同じ（最大差 ${w.toExponential(1)} タイル）`);
	}
	ok(hpxLatWgsl().includes(String(HPX_AUTH_FWD[0])) && hpxLatWgsl("hpxLatT").startsWith("fn hpxLatT(") && hpxLatGlsl().includes("sin(4.0 * p)"), "シェーダの文は級数を持つ");
	{   // f32 の 3 項でも足りる
		let w = 0; for (let lat = -90; lat <= 90; lat += 0.25) { const p = Math.fround(lat * D2R), v = Math.fround(lat + Math.fround((HPX_AUTH_FWD[0] * Math.sin(2 * p) + HPX_AUTH_FWD[1] * Math.sin(4 * p) + HPX_AUTH_FWD[2] * Math.sin(6 * p)) / D2R)); w = Math.max(w, Math.abs(v - authalicLat(lat))); }
		ok(w < 1e-5, `シェーダの式（f32・3 項）と級数の差は最大 ${w.toExponential(1)} 度（f32 の緯度の刻みと同じ桁）`);
	}
	const idx = { minOrder: 4, maxOrder: 12, faces: [{ face: 0, file: "face0.pmtiles", tiles: 1, bytes: 1 }] }, dem = { ...idx, format: "hpxd", width: 256 };
	const throws = fn => { try { fn(); return ""; } catch (e) { return e.message; } };
	ok(/geodetic latitude but this build reads authalic/.test(throws(() => checkHpxVtIndex(idx))) && throws(() => checkHpxVtIndex({ ...idx, lat: "authalic" })) === "", "基図の読み口：lat の無い（geodetic の）束は authalic の版では読まない・authalic の束は読む");
	ok(/hpx-dem: EqualTiles: this bundle is baked with geodetic/.test(throws(() => checkHpxDemIndex(dem))) && throws(() => checkHpxDemIndex({ ...dem, lat: "authalic" })) === "", "標高の読み口も同じ");
	setHpxAuthalic(false);
	ok(hpxLatMismatch(undefined, "GRS80") === null && hpxLatMismatch(undefined, "WGS84") === null && /baked on MOON but this build reads WGS84/.test(hpxLatMismatch(undefined, "MOON")) && /unknown ellipsoid/.test(hpxLatMismatch(undefined, "bessel")), "地球の頁は WGS84・GRS80 の束を読み、月（MOON）の束・知らない楕円体の束は読まない");
	ok(/authalic latitude but this build reads geodetic/.test(throws(() => checkHpxVtIndex({ ...idx, lat: "authalic" }))) && throws(() => checkHpxVtIndex(idx)) === "" && hpxLatMismatch(undefined) === null, "geodetic の版は authalic の束を読まない・今の束（lat なし）は読む");
	ok(hpxLatWgsl() === "fn hpxLat(lat: f32) -> f32 { return lat; }\n", "geodetic の版のシェーダの文は素通し");
} finally { setHpxAuthalic(false); }

if (fails) { console.error(`\n${fails} 件失敗`); process.exit(1); }
console.log("\nhealpix-authalic: すべて通過");
