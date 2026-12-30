// 日影と見える範囲の元になる高さの升目を集める：地形は束の細かい段から、建物は地図が描いている物を真上から測って（globe.tops）。
import type { Globe } from "../src/globe.ts";
import { frameAt } from "../src/math.ts";
import type { LonLat } from "../src/math.ts";
import { ecef, toLonLat } from "../src/math.ts";
import type { Field } from "./field.ts";

/** 地形を読む点の 1 辺の数。間は滑らかにつなぐ */
const COARSE = 257;
/** 中心から東へ x m・北へ y m の地点 */
export function offset(at: LonLat, x: number, y: number): LonLat {
	const o = ecef(at[0], at[1]),
		{ e, n } = frameAt(at[0], at[1]),
		p = toLonLat([o[0] + e[0] * x + n[0] * y, o[1] + e[1] * x + n[1] * y, o[2] + e[2] * x + n[2] * y]);
	return [p[0], p[1]];
}
export async function fieldOf(
	globe: Globe,
	at: LonLat,
	half: number,
	size: number,
): Promise<Field & { /** 建物の升の数 */ built: number }> {
	const m = Math.min(COARSE, size),
		gap = (2 * half) / (m - 1),
		rows = Array.from({ length: m }, (_, y) => Array.from({ length: m }, (_, x) => offset(at, x * gap - half, half - y * gap))),
		low = new Float32Array(m * m),
		lots: Promise<void>[] = [],
		lot = Math.ceil(m / 8);
	for (let y = 0; y < m; y += lot) lots.push(globe.elevations(rows.slice(y, y + lot).flat(), gap).then((h) => low.set(h, y * m)));
	const [tops] = await Promise.all([globe.tops({ at, half, size }), ...lots]),
		ground = new Float32Array(size * size),
		top = new Float32Array(size * size);
	let built = 0;
	for (let y = 0; y < size; y++) {
		const v = ((y + 0.5) / size) * (m - 1),
			j = Math.min(m - 2, Math.floor(v)),
			q = v - j;
		for (let x = 0; x < size; x++) {
			const u = ((x + 0.5) / size) * (m - 1),
				i = Math.min(m - 2, Math.floor(u)),
				p = u - i,
				a = j * m + i,
				g = (low[a] * (1 - p) + low[a + 1] * p) * (1 - q) + (low[a + m] * (1 - p) + low[a + m + 1] * p) * q,
				k = y * size + x,
				t = tops[k];
			ground[k] = g;
			if (t > g + 0.5) {
				top[k] = t;
				built++;
			} else top[k] = g;
		}
	}
	return { size, cell: (2 * half) / size, ground, top, built };
}
