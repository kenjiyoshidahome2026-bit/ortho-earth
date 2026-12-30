// 3D Tiles の範囲（箱・経緯度の升・球）→ 地球の中心から測った球と箱。4×4 の行列は、縦の並び（3D Tiles と同じ）。
import { cross, ecef, frameAt, len, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";

export type M4 = ArrayLike<number>;
export const ONE: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const mul = (a: M4, b: M4): number[] =>
	Array.from({ length: 16 }, (_, i) => {
		const r = i % 4,
			c = i - r;
		return a[r] * b[c] + a[r + 4] * b[c + 1] + a[r + 8] * b[c + 2] + a[r + 12] * b[c + 3];
	});
/** 向きだけ */
export const turned = (m: M4, x: number, y: number, z: number): V3 => [
	m[0] * x + m[4] * y + m[8] * z,
	m[1] * x + m[5] * y + m[9] * z,
	m[2] * x + m[6] * y + m[10] * z,
];
export const moved = (m: M4, x: number, y: number, z: number): V3 => {
	const p = turned(m, x, y, z);
	return [p[0] + m[12], p[1] + m[13], p[2] + m[14]];
};
/** 法線を移す行列（余因子） */
export const normals = (m: M4): number[] => {
	const a = turned(m, 1, 0, 0),
		b = turned(m, 0, 1, 0),
		c = turned(m, 0, 0, 1);
	return [...cross(b, c), 0, ...cross(c, a), 0, ...cross(a, b), 0, 0, 0, 0, 1];
};

export interface Volume {
	box?: number[];
	region?: number[];
	sphere?: number[];
	extensions?: Record<string, any>;
}
/** 円柱の範囲（3DTILES_bounding_volume_cylinder）。m＝軸を z とした座標から、タイルの座標へ。角度はラジアン */
export interface Drum {
	m: number[];
	radius: [number, number];
	angle: [number, number];
	height: [number, number];
}
export const DRUM = "3DTILES_bounding_volume_cylinder";
export function cylinderOf(v: Volume | undefined): Drum | null {
	const c = v?.extensions?.[DRUM];
	if (!c || !(c.maxRadius > 0)) return null;
	const [x, y, z, w] = c.rotation ?? [0, 0, 0, 1],
		t = c.translation ?? [0, 0, 0],
		h = c.height ?? 0;
	return {
		m: [
			1 - 2 * (y * y + z * z),
			2 * (x * y + z * w),
			2 * (x * z - y * w),
			0,
			2 * (x * y - z * w),
			1 - 2 * (x * x + z * z),
			2 * (y * z + x * w),
			0,
			2 * (x * z + y * w),
			2 * (y * z - x * w),
			1 - 2 * (x * x + y * y),
			0,
			t[0],
			t[1],
			t[2],
			1,
		],
		radius: [c.minRadius ?? 0, c.maxRadius],
		angle: [c.minAngle ?? -Math.PI, c.maxAngle ?? Math.PI],
		height: [c.minHeight ?? -h / 2, c.maxHeight ?? h / 2],
	};
}
/** c＝真ん中・r＝半径・axes＝箱の、真ん中から面までの 3 本 */
export interface Bulk {
	c: V3;
	r: number;
	axes: V3[] | null;
}
export function bulkOf(v: Volume | undefined, m: M4): Bulk | null {
	if (v?.box) {
		const b = v.box,
			axes = [3, 6, 9].map((i) => turned(m, b[i], b[i + 1], b[i + 2]));
		return { c: moved(m, b[0], b[1], b[2]), r: Math.hypot(...axes.map(len)), axes };
	}
	if (v?.sphere) {
		const [x, y, z, r] = v.sphere;
		return {
			c: moved(m, x, y, z),
			r: r * Math.max(len(turned(m, 1, 0, 0)), len(turned(m, 0, 1, 0)), len(turned(m, 0, 0, 1))),
			axes: null,
		};
	}
	const d = cylinderOf(v);
	if (d) {
		const q = mul(m, d.m),
			[lo, hi] = d.height,
			r = d.radius[1];
		return bulkOf({ box: [0, 0, (lo + hi) / 2, r, 0, 0, 0, r, 0, 0, 0, (hi - lo) / 2] }, q);
	}
	if (!v?.region) return null;
	const [w, s, e0, n, lo, hi] = v.region,
		e = e0 < w ? e0 + 2 * Math.PI : e0,
		D = 180 / Math.PI,
		points: V3[] = [],
		lats = Array.from({ length: 9 }, (_, i) => s + ((n - s) * i) / 8);
	if (s < 0 && n > 0) lats.push(0);
	for (let i = 0; i <= 8; i++) for (const y of lats) for (const h of [lo, hi]) points.push(ecef((w + ((e - w) * i) / 8) * D, y * D, h));
	const far = (c: V3): number => points.reduce((r, p) => Math.max(r, len(sub(p, c))), 0);
	if (e - w > Math.PI / 2 || n - s > Math.PI / 2) return { c: [0, 0, 0], r: far([0, 0, 0]), axes: null };
	// 真ん中の、東・北・上に沿う箱
	const f = frameAt(((w + e) / 2) * D, ((s + n) / 2) * D),
		dirs = [f.e, f.n, f.u],
		span = dirs.map((d) =>
			points.reduce(
				([a, b], p) => {
					const t = p[0] * d[0] + p[1] * d[1] + p[2] * d[2];
					return [Math.min(a, t), Math.max(b, t)];
				},
				[Infinity, -Infinity],
			),
		);
	const c = [0, 1, 2].map((i) => dirs.reduce((q, d, k) => q + (d[i] * (span[k][0] + span[k][1])) / 2, 0)) as V3;
	return { c, r: far(c), axes: dirs.map((d, k) => d.map((x) => (x * (span[k][1] - span[k][0])) / 2) as V3) };
}
