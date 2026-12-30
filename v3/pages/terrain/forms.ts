// 地形の形を作る：山脈の軸線 → 幅のある帯、海流の線 → 矢印。計算は v2（apps/terrain・apps/physical の rangeBand・chunks）と同じ。
export type Line = number[][];
const KY = 110.57,
	kx = (lat: number): number => 111.32 * Math.cos((lat * Math.PI) / 180);
const km = (a: number[], b: number[]): number => Math.hypot((b[0] - a[0]) * kx((a[1] + b[1]) / 2), (b[1] - a[1]) * KY);
/** 経度をほどき、日付変更線で切れた線を継ぐ */
export function unwrap(parts: Line[]): Line {
	const out: Line = [];
	for (const [x, y] of parts.flat()) {
		const last = out.at(-1),
			p = [last ? x + 360 * Math.round((last[0] - x) / 360) : x, y];
		if (!last || Math.abs(p[0] - last[0]) + Math.abs(p[1] - last[1]) > 2e-6) out.push(p);
	}
	return out;
}
export const lengthOf = (l: Line): number => l.reduce((n, p, i) => n + (i ? km(l[i - 1], p) : 0), 0);
/** 線の a〜b km の間 */
export function cut(l: Line, a: number, b: number): Line {
	const out: Line = [];
	let at = 0;
	for (let i = 1; i < l.length; i++) {
		const d = km(l[i - 1], l[i]),
			on = (v: number): number[] => {
				const u = d ? Math.max(0, Math.min(1, (v - at) / d)) : 0;
				return [0, 1].map((k) => l[i - 1][k] + (l[i][k] - l[i - 1][k]) * u);
			};
		if (at + d >= a && at <= b) {
			if (!out.length) out.push(on(a));
			out.push(on(b));
		}
		at += d;
	}
	return out;
}
export const middle = (l: Line): number[] => cut(l, 0, lengthOf(l) / 2).at(-1) ?? l[0];
/** Catmull-Rom で滑らかに */
function smooth(l: Line): Line {
	const out = [l[0]];
	for (let i = 0; i + 1 < l.length; i++) {
		const [a, b, c, d] = [l[Math.max(0, i - 1)], l[i], l[i + 1], l[Math.min(l.length - 1, i + 2)]];
		for (let j = 1; j <= 6; j++) {
			const u = j / 6;
			out.push(
				[0, 1].map(
					(k) =>
						0.5 *
						(2 * b[k] +
							(c[k] - a[k]) * u +
							(2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * u * u +
							(3 * b[k] - a[k] - 3 * c[k] + d[k]) * u ** 3),
				),
			);
		}
	}
	return out;
}
/** 線の両側へ、half(u)（km・u＝端からの割合）ずつ張り出した面。長い物は 2,000 km ほどで分け、日付変更線をまたぐ所は −180〜180 に収まる側へ寄せる */
function swell(l: Line, half: (u: number) => number): Line[][] {
	const at = [0];
	for (let i = 1; i < l.length; i++) at.push(at[i - 1] + km(l[i - 1], l[i]));
	const total = at.at(-1) || 1,
		side = (s: number): Line =>
			l.map((p, i) => {
				const a = l[Math.max(0, i - 1)],
					b = l[Math.min(l.length - 1, i + 1)],
					k = kx(p[1]),
					dx = (b[0] - a[0]) * k,
					dy = (b[1] - a[1]) * KY,
					n = Math.hypot(dx, dy) || 1,
					w = half(at[i] / total) * s;
				return [p[0] - (dy / n) * (w / k), p[1] + (dx / n) * (w / KY)];
			}),
		left = side(1),
		right = side(-1),
		n = Math.max(1, Math.round(total / 2000));
	return Array.from({ length: n }, (_, i) => {
		const a = Math.round((i * (l.length - 1)) / n),
			b = Math.round(((i + 1) * (l.length - 1)) / n);
		return [[...left.slice(a, b + 1), ...right.slice(a, b + 1).reverse(), left[a]]];
	});
}
/** 山脈・海溝の帯：両端の 2 割はすぼむ */
export const band = (axis: Line, width: number): Line[][] =>
	swell(smooth(axis), (u) => (width / 2) * Math.min(1, u / 0.2, (1 - u) / 0.2) ** 0.6);
/** 海流：step km ごとの矢印（途中でも向きが読める） */
export function arrows(l: Line, step: number): Line[][] {
	const total = lengthOf(l),
		n = Math.max(1, Math.round(total / step)),
		each = total / n;
	return Array.from({ length: n }, (_, i) => {
		const from = i * each,
			neck = from + each * 0.74,
			shaft = swell(smooth(cut(l, from, neck)), () => each * 0.03)[0][0],
			[a, b] = [cut(l, 0, neck).at(-1)!, cut(l, 0, from + each * 0.94).at(-1)!],
			k = kx(a[1]),
			d = km(a, b) || 1,
			nx = (-(b[1] - a[1]) * KY * each * 0.085) / d / k,
			ny = ((b[0] - a[0]) * k * each * 0.085) / d / KY,
			half = (shaft.length - 1) / 2;
		return [[...shaft.slice(0, half), [a[0] + nx, a[1] + ny], b, [a[0] - nx, a[1] - ny], ...shaft.slice(half)]];
	});
}
/** 間引く（Douglas–Peucker・度） */
export function simplify(l: Line, tol: number): Line {
	const keep = new Uint8Array(l.length),
		todo = [[0, l.length - 1]];
	keep[0] = keep[l.length - 1] = 1;
	while (todo.length) {
		const [a, b] = todo.pop()!,
			k = Math.cos(((l[a][1] + l[b][1]) * Math.PI) / 360),
			dx = (l[b][0] - l[a][0]) * k,
			dy = l[b][1] - l[a][1],
			q = dx * dx + dy * dy;
		let far = tol * tol,
			at = 0;
		for (let i = a + 1; i < b; i++) {
			const x = (l[i][0] - l[a][0]) * k,
				y = l[i][1] - l[a][1],
				u = q ? Math.max(0, Math.min(1, (x * dx + y * dy) / q)) : 0,
				d = (x - u * dx) ** 2 + (y - u * dy) ** 2;
			if (d > far) [far, at] = [d, i];
		}
		if (at) {
			keep[at] = 1;
			todo.push([a, at], [at, b]);
		}
	}
	return l.filter((_, i) => keep[i]);
}
/** 点から線までの距離（度・緯度の尺） */
export function away(l: Line, x: number, y: number): number {
	const k = Math.cos((y * Math.PI) / 180);
	let best = Infinity;
	for (let i = 1; i < l.length; i++) {
		const ax = (l[i - 1][0] - x) * k,
			ay = l[i - 1][1] - y,
			dx = (l[i][0] - l[i - 1][0]) * k,
			dy = l[i][1] - l[i - 1][1],
			q = dx * dx + dy * dy,
			u = q ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / q)) : 0;
		best = Math.min(best, Math.hypot(ax + u * dx, ay + u * dy));
	}
	return best;
}
