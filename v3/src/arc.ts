// 大円の上の点
import { D2R, R2D } from "./math.ts";
import type { LonLat } from "./math.ts";

/** 大円の上の、n 等分の点（両端を含む n + 1 個） */
export function arc(p: LonLat, r: LonLat, n: number): LonLat[] {
	const v = ([lon, lat]: LonLat): number[] => [
			Math.cos(lat * D2R) * Math.cos(lon * D2R),
			Math.cos(lat * D2R) * Math.sin(lon * D2R),
			Math.sin(lat * D2R),
		],
		a = v(p),
		b = v(r);
	const w = 2 * Math.asin(Math.min(1, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2)),
		s = Math.sin(w),
		out: LonLat[] = [];
	for (let i = 0; i <= n; i++) {
		if (!i || i === n || s < 1e-12) {
			out.push(i === n ? r : p);
			continue;
		}
		const t = i / n,
			k = Math.sin((1 - t) * w) / s,
			m = Math.sin(t * w) / s,
			[x, y, z] = a.map((c, j) => c * k + b[j] * m);
		out.push([Math.atan2(y, x) * R2D, Math.atan2(z, Math.hypot(x, y)) * R2D]);
	}
	return out;
}
