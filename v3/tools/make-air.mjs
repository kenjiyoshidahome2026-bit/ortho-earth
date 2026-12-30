// 太陽の高さごとに地面へ届く光を、大気の散乱の積分で求め、画面で使う短い式（src/air.ts の CURVE）を当てはめて、ずれを見せる。node tools/make-air.mjs
// 積分：丸い地球・指数で薄くなる空気・高さ 10〜40 km のオゾン層。太陽 → 空気 → 地面の 1 回の散乱だけ（2 回目からと、霞・大気の曲がりは数えない）
import { AIR, SKY, air, beam, shadeTone, beamTone, skyShare } from "../src/air.ts";
const R = 6371,
	TOP = 90,
	{ exp, sqrt, cos, sin, log, PI } = Math;
const ozone = (h) => Math.max(0, 1 - Math.abs(h - 25) / 15) / 15; // 縦に足すと 1
const fade = (a, o) => SKY.scatter.map((t, i) => exp(-t * a - SKY.ozone[i] * o));
/** 高さ h から、鉛直との余弦 mu の向きへ大気の外まで：残る光（赤・緑・青）。地球に遮られれば null */
export function sunward(h, mu, n) {
	const r = R + h;
	if (mu < 0 && r * r * (1 - mu * mu) < R * R) return null;
	const end = -r * mu + sqrt(r * r * (mu * mu - 1) + (R + TOP) ** 2),
		low = Math.max(0, -r * mu);
	let a = 0,
		o = 0;
	for (const to of [0, end])
		for (let i = 0; i < n && to !== low; i++) {
			// 一番低い所のまわりほど細かく
			const u = (i + 0.5) / n,
				x = low + (to - low) * u * u,
				dx = (Math.abs(to - low) * 2 * u) / n,
				y = sqrt(r * r + x * x + 2 * r * x * mu) - R;
			a += (exp(-y / SKY.thick) / SKY.thick) * dx;
			o += ozone(y) * dx;
		}
	return fade(a, o);
}
/** 水平な地面に届く光（空気が無い時の、真上の太陽＝1）。s＝太陽の高さの正弦 */
export function integrate(s, zen = 24, azi = 12, steps = 40) {
	const out = s > 0 ? sunward(0, s, 80).map((v) => v * s) : [0, 0, 0],
		c = sqrt(1 - s * s);
	for (let i = 0; i < zen; i++)
		for (let j = 0; j < azi; j++) {
			const mu = (i + 0.5) / zen,
				view = s * mu + c * sqrt(1 - mu * mu) * cos(((j + 0.5) / azi) * PI),
				weight = ((((3 / (16 * PI)) * (1 + view * view) * mu) / zen) * 2 * PI) / azi,
				end = -R * mu + sqrt(R * R * (mu * mu - 1) + (R + TOP) ** 2);
			let a = 0,
				o = 0;
			for (let k = 0; k < steps; k++) {
				const u = (k + 0.5) / steps,
					x = end * u * u,
					dx = (end * 2 * u) / steps,
					r = sqrt(R * R + x * x + 2 * R * x * mu),
					h = r - R,
					da = (exp(-h / SKY.thick) / SKY.thick) * dx,
					d3 = ozone(h) * dx,
					sun = sunward(h, (R * s + x * view) / r, 24);
				if (sun) {
					const back = fade(a + da / 2, o + d3 / 2);
					for (let q = 0; q < 3; q++) out[q] += SKY.scatter[q] * da * sun[q] * back[q] * weight;
				}
				a += da;
				o += d3;
			}
		}
	return out;
}
/** 重み付きの最小二乗（正規方程式を掃き出す） */
function solve(rows, n) {
	const m = Array.from({ length: n }, () => new Array(n + 1).fill(0));
	for (const { x, y, w } of rows)
		for (let i = 0; i < n; i++) {
			for (let j = 0; j < n; j++) m[i][j] += w * w * x[i] * x[j];
			m[i][n] += w * w * x[i] * y;
		}
	for (let i = 0; i < n; i++) {
		let p = i;
		for (let k = i + 1; k < n; k++) if (Math.abs(m[k][i]) > Math.abs(m[p][i])) p = k;
		[m[i], m[p]] = [m[p], m[i]];
		for (let k = 0; k < n; k++)
			if (k !== i) {
				const f = m[k][i] / m[i][i];
				for (let j = i; j <= n; j++) m[k][j] -= f * m[i][j];
			}
	}
	return m.map((r, i) => r[n] / r[i]);
}
if (import.meta.main) {
	const top = integrate(1, 40, 16, 60),
		seen = (l) => (1 / (1 + (AIR.knee * exp(-l)) ** 2)) ** AIR.eye,
		list = [];
	for (let s = -0.25; s < 1.0001; s += 0.01) list.push({ s, y: integrate(Math.min(s, 1), 40, 16, 60).map((v, i) => log(v / top[i])) });
	console.log("CURVE（1 つの次数に赤・緑・青。0 次から）");
	const curve = [0, 1, 2].map((k) =>
		solve(
			list.map(({ s, y }) => {
				const t = s / sqrt(s * s + AIR.bend ** 2),
					v = seen(y[k]);
				return { x: [0, 1, 2, 3, 4, 5].map((n) => t ** n), y: y[k], w: v / (1 + (exp(y[k]) / AIR.knee) ** 2) + 0.004 };
			}),
			6,
		),
	);
	for (let n = 0; n < 6; n++) console.log(`\t[${curve.map((c) => c[n].toFixed(4)).join(", ")}],`);
	console.log("度   緑の光を lux で（空気の外＝133,000）   画面の倍率：積分 赤 緑 青 / 今の CURVE 赤 緑 青");
	for (const deg of [60, 30, 15, 10, 5, 2, 0, -0.83, -2, -4, -6, -9, -12]) {
		const s = sin((deg * PI) / 180),
			e = integrate(s);
		console.log(
			String(deg).padStart(5),
			(e[1] * 133000).toPrecision(3).padStart(10),
			" ",
			e.map((v, i) => seen(log(v / top[i])).toFixed(3)).join(" "),
			"/",
			air(s)
				.map((v) => v.toFixed(3))
				.join(" "),
		);
	}
}
if (import.meta.main) {
	console.log("度   直射：積分 / 式   空から来る割合：積分 / 式   日陰の倍率   太陽を向いた面の倍率");
	const t = (v) => v.map((x) => x.toFixed(3)).join(" ");
	for (const deg of [90, 60, 37, 30, 15, 10, 5, 3, 2, 1, 0.3, 0]) {
		const s = sin((deg * PI) / 180),
			b = sunward(0, Math.max(s, 1e-6), 80),
			e = integrate(s);
		console.log(
			String(deg).padStart(4),
			t(b),
			"/",
			t(beam(s)),
			" ",
			t(e.map((v, i) => 1 - (s * b[i]) / v)),
			"/",
			t(skyShare(s)),
			" ",
			t(shadeTone(s)),
			" ",
			t(beamTone(s)),
		);
	}
}
