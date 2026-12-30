// 向きの計算（四元数 [x, y, z, w]）。模型は、東 +X・北 +Y・上 +Z で持つ（src/glb.ts の readGltf）。
import { frameAt } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Quat } from "../src/gpu.ts";
export type { Quat };

export const times = ([a, b, c, d]: Quat, [e, f, g, h]: Quat): Quat => [
	d * e + a * h + b * g - c * f,
	d * f - a * g + b * h + c * e,
	d * g + a * f - b * e + c * h,
	d * h - a * e - b * f - c * g,
];
/** 軸のまわりに度だけ */
export const around = (axis: V3, deg: number): Quat => {
	const s = Math.sin((deg * Math.PI) / 360);
	return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos((deg * Math.PI) / 360)];
};
/** 直交する 3 本の軸（+X・+Y・+Z の行き先）→ 四元数 */
export function fromAxes(x: V3, y: V3, z: V3): Quat {
	const t = x[0] + y[1] + z[2];
	let q: Quat;
	if (t > 0) q = [y[2] - z[1], z[0] - x[2], x[1] - y[0], 1 + t];
	else if (x[0] > y[1] && x[0] > z[2]) q = [1 + x[0] - y[1] - z[2], y[0] + x[1], z[0] + x[2], y[2] - z[1]];
	else if (y[1] > z[2]) q = [y[0] + x[1], 1 - x[0] + y[1] - z[2], z[1] + y[2], z[0] - x[2]];
	else q = [z[0] + x[2], z[1] + y[2], 1 - x[0] - y[1] + z[2], x[1] - y[0]];
	const l = Math.hypot(...q);
	return q.map((v) => v / l) as Quat;
}
/** その地点で、北を向いて立つ */
export const stand = (lon: number, lat: number): Quat => {
	const { e, n, u } = frameAt(lon, lat);
	return fromAxes(e, n, u);
};
/** 倍率を掛ける（長さの 2 乗が倍率） */
export const sized = (q: Quat, k: number): Quat => q.map((v) => v * Math.sqrt(k)) as Quat;
