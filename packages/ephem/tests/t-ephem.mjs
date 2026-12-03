#!/usr/bin/env node
// ephem の常設検定＝一次資料（JPL Horizons）との照合。solar と japan の太陽系圏が同じ臓器に乗っている＝
// ここが狂うと両方が黙って狂う（2026-09-18：月だけ「日付の黄道」のままだった 0.37° のズレをこの照合で発見）。
// 標本は tests/horizons-fixture.json（取得手順は source 欄）。許容は実測誤差の約 2 倍＝理論の限界でなく「退行の検知線」。
//   惑星の日心方向   JPL 近似軌道要素の素性（土星が最大 0.17°＝大不等項を持たないため）
//   月の地心方向     Schlyter 月理論＋J2000 への歳差補正（実測 0.06° 以内）
//   ガリレオ衛星     円軌道モデル（実測 最大 1.2°＝離心率と秤動を捨てた分）
//   他の衛星         Laplace 面まわりの歳差楕円（1800–2050 全域 ~2,600 標本/衛星の実測最大の約 2 倍を衛星ごとに＝SAT_LIMIT）
import fs from "node:fs";
import { bodyPos, moonGeo, satRel, satPos, orientation, SATELLITES, satById, AU_KM, moonOrbitPoints, smoothLoop } from "../src/index.ts";

const fix = JSON.parse(fs.readFileSync(new URL("./horizons-fixture.json", import.meta.url), "utf8"));
const ang = (a, b) => Math.acos(Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b))) * 180 / Math.PI;
let fail = 0;
const check = (name, got, limit, unit = "°") => {
	const ok = got <= limit; if (!ok) fail++;
	console.log(`${ok ? "ok  " : "FAIL"} ${name.padEnd(34)} ${got.toFixed(3)}${unit}  (limit ${limit}${unit})`);
};

for (const [id, rows] of Object.entries(fix.bodies)) {
	if (id === "moon") continue;
	check(`${id} heliocentric direction`, Math.max(...rows.map((h, i) => ang(bodyPos(id, new Date(fix.dates[i])), h))), 0.35);
	check(`${id} heliocentric distance`, Math.max(...rows.map((h, i) => Math.abs(Math.hypot(...bodyPos(id, new Date(fix.dates[i]))) / Math.hypot(...h) - 1) * 100)), 0.6, "%");
}
const moonH = i => fix.bodies.moon[i].map((v, j) => v - fix.bodies.earth[i][j]);
check("moon geocentric direction", Math.max(...fix.dates.map((d, i) => ang(moonGeo(new Date(d)), moonH(i)))), 0.12);
check("moon geocentric distance", Math.max(...fix.dates.map((d, i) => Math.abs(Math.hypot(...moonGeo(new Date(d))) / Math.hypot(...moonH(i)) - 1) * 100)), 0.5, "%");
// 方向の許容（°）：全域実測の最大（括弧内）の約 2 倍。ガリレオ衛星は第一版の 2.0 のまま
const SAT_LIMIT = { phobos: 0.35 /*0.16*/, deimos: 0.7 /*0.34*/, mimas: 2.5 /*1.22*/, enceladus: 1.0 /*0.51*/, tethys: 0.2 /*0.08*/,
	dione: 0.15 /*0.07*/, rhea: 0.4 /*0.19*/, titan: 0.3 /*0.14*/, iapetus: 2.5 /*1.24*/, miranda: 4.0 /*1.97*/, ariel: 1.2 /*0.61*/,
	umbriel: 1.6 /*0.78*/, titania: 0.55 /*0.27*/, oberon: 0.5 /*0.24*/, triton: 0.05 /*0.023*/, charon: 0.02 /*0.006*/ };
for (const [id, rows] of Object.entries(fix.sats)) {
	check(`${id} ${satById[id].parent}-centric direction`, Math.max(...rows.map((h, i) => ang(satRel(id, new Date(fix.dates[i])), h))), SAT_LIMIT[id] ?? 2.0);
	check(`${id} ${satById[id].parent}-centric distance`, Math.max(...rows.map((h, i) => Math.abs(Math.hypot(...satRel(id, new Date(fix.dates[i]))) * AU_KM / Math.hypot(...h) - 1) * 100)), 1.5, "%");
}

// 2026-08-12 皆既日食（最大食 17:46 UT）：月影の軸が地心から何地球半径を通るか＝γ。NASA の食要素は γ=0.8977
// （北寄りをかすめる食）。月が 0.37° ずれていた頃は γ≈0.5 になっていた＝影が 2,500km 南へ落ちる。
{
	const d = new Date("2026-08-12T17:46:00Z"), e = bodyPos("earth", d), m = moonGeo(d);
	const s = [e[0] + m[0], e[1] + m[1], e[2] + m[2]], sl = Math.hypot(...s), u = s.map(v => v / sl);   // 太陽→月の向き＝影の軸
	const t = m[0] * u[0] + m[1] * u[1] + m[2] * u[2], perp = [m[0] - t * u[0], m[1] - t * u[1], m[2] - t * u[2]];
	check("2026-08-12 eclipse: |gamma - 0.8977|", Math.abs(Math.hypot(...perp) * AU_KM / 6378.14 - 0.8977), 0.03, "");
}
// 同期自転＝本初子午線（体固定 +x）が親を向く。IAU の W0 の写し間違いを捕まえる網（秤動と円軌道の粗さで数°は動く）。
// IAU 表を持たない衛星は軌道から組む＝0°（組み立ての退行検知）
for (const b of SATELLITES) {
	const d = new Date("2026-01-01T00:00:00Z"), M = orientation(b.id, d), x = [M[0][0], M[1][0], M[2][0]];
	check(`${b.id} prime meridian faces ${b.parent}`, ang(x, satRel(b.id, d).map(v => -v)), 6);
}
// 自転の向き＝親と同じ約束：天王星の衛星とトリトンは逆行（Wd<0）・カロンは冥王星と同じ正・他は順行
{
	const retro = SATELLITES.filter(b => b.rot.Wd < 0).map(b => b.id).join(",");
	check(`retrograde set = ${retro}`, retro === "miranda,ariel,umbriel,titania,oberon,triton" ? 0 : 1, 0, "");
}
{
	const d = new Date("2026-01-01T00:00:00Z"), j = bodyPos("jupiter", d), p = satPos("io", d);
	check("satPos = parent + satRel", Math.abs(Math.hypot(p[0] - j[0], p[1] - j[1], p[2] - j[2]) * AU_KM - 421745), 1, " km");
}
// 軌道線の細分（smoothLoop）：元の標本を全部そのまま通る＋真横から見た折り返しの角（隣り合う辺の折れ角の最大）が小さくなる。
// 月の軌道を軌道面すれすれ（見かけの短径＝長径の 2%）から見た絵で測る＝報告（2026-12-04 solar の折り返しが角ばる）の再現
{
	const d = new Date("2026-01-01T00:00:00Z"), raw = moonOrbitPoints(d, 128, 1), sm = moonOrbitPoints(d, 128, 8);
	let off = 0;
	for (let i = 0; i < 127; i++) for (let x = 0; x < 3; x++) off = Math.max(off, Math.abs(sm[i * 24 + x] - raw[i * 3 + x]));
	check("smoothLoop keeps original samples", off * AU_KM, 1e-3, " km");
	// 軌道面の法線を求めて、面の中の 2 軸＋法線へ射影＝ほぼ真横（法線成分を 50 倍に強めた視線）から見た 2D
	const pole = (() => { let n = [0, 0, 0]; for (let i = 0; i < 128; i++) { const a = [raw[i * 3], raw[i * 3 + 1], raw[i * 3 + 2]], j = (i + 32) % 128, b = [raw[j * 3], raw[j * 3 + 1], raw[j * 3 + 2]];
		n = [n[0] + a[1] * b[2] - a[2] * b[1], n[1] + a[2] * b[0] - a[0] * b[2], n[2] + a[0] * b[1] - a[1] * b[0]]; } const l = Math.hypot(...n); return n.map(v => v / l); })();
	const u = [raw[0], raw[1], raw[2]], ul = Math.hypot(...u), U = u.map(v => v / ul);
	const V = [pole[1] * U[2] - pole[2] * U[1], pole[2] * U[0] - pole[0] * U[2], pole[0] * U[1] - pole[1] * U[0]];
	const maxTurn = (f) => { const m = f.length / 3, P = []; for (let i = 0; i < m; i++) { const q = [f[i * 3], f[i * 3 + 1], f[i * 3 + 2]];
		P.push([q[0] * U[0] + q[1] * U[1] + q[2] * U[2], 0.02 * (q[0] * V[0] + q[1] * V[1] + q[2] * V[2])]); }
		let mx = 0; for (let i = 0; i < m; i++) { const a = P[(i - 1 + m) % m], b = P[i], c = P[(i + 1) % m];
			if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-12 || Math.hypot(c[0] - b[0], c[1] - b[1]) < 1e-12) continue;
			const t1 = Math.atan2(b[1] - a[1], b[0] - a[0]), t2 = Math.atan2(c[1] - b[1], c[0] - b[0]); let dt = Math.abs(t2 - t1); if (dt > Math.PI) dt = 2 * Math.PI - dt; mx = Math.max(mx, dt); }
		return mx * 180 / Math.PI; };
	const a0 = maxTurn(raw), a1 = maxTurn(sm);
	console.log(`  edge-on moon orbit corner: ${a0.toFixed(1)}° (128 pts) → ${a1.toFixed(1)}° (×8)`);
	check("edge-on moon orbit max corner (smoothed)", a1, a0 / 4, "°");
}
console.log(fail ? `\nFAIL  ${fail}` : "\nPASS");
process.exit(fail ? 1 : 0);
