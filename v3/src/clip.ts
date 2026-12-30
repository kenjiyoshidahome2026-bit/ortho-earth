// 面の境をまたぐ大きい地物（国の形など）を、タイル 1 枚の周りだけに切る。遠くの点は、タイルの平らな座標に移せないため。
import { D2R, tilePoint } from "./math.ts";

type P5 = [lon: number, lat: number, x: number, y: number, z: number];
const at = (lon: number, lat: number): P5 => {
	const a = lon * D2R,
		b = lat * D2R,
		c = Math.cos(b);
	return [lon, lat, c * Math.cos(a), c * Math.sin(a), Math.sin(b)];
};
/** タイルの 4 辺を外へこれだけ広げて切る（対角の長さに対する割合）。線の太さと、辺のふくらみの分 */
const ROOM = 0.35;

/** order/npix の周りに切る関数。返る部品は、渡した部品の一部（輪は輪のまま・線は分かれることが在る） */
export function around(order: number, npix: number): (p: Float64Array, ring: boolean) => Float64Array[] {
	const tile = tilePoint(order, npix),
		c = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1],
		].map(([u, v]) => at(...tile(u, v))),
		mid = at(...tile(0.5, 0.5)),
		room = Math.min(0.5, ROOM * Math.hypot(c[0][2] - c[2][2], c[0][3] - c[2][3], c[0][4] - c[2][4]));
	const planes = c.map((a, i) => {
		const b = c[(i + 1) % 4],
			n = [a[3] * b[4] - a[4] * b[3], a[4] * b[2] - a[2] * b[4], a[2] * b[3] - a[3] * b[2]],
			l = Math.hypot(...n) * (n[0] * mid[2] + n[1] * mid[3] + n[2] * mid[4] < 0 ? -1 : 1);
		return n.map((v, k) => v / l + room * mid[2 + k]);
	}); // どれも地球の中心を通る面＝離れた 2 点を結ぶ切り口も、球の上でまっすぐになる
	const over = (n: number[], p: P5) => n[0] * p[2] + n[1] * p[3] + n[2] * p[4];
	const cross = (a: P5, b: P5, da: number, db: number): P5 => {
		const t = da / (da - db),
			x = a[2] + (b[2] - a[2]) * t,
			y = a[3] + (b[3] - a[3]) * t,
			z = a[4] + (b[4] - a[4]) * t;
		return [Math.atan2(y, x) / D2R, Math.atan2(z, Math.hypot(x, y)) / D2R, x, y, z];
	};
	return (p, ring) => {
		let parts: P5[][] = [[]];
		for (let i = 0; i < p.length; i += 2) parts[0].push(at(p[i], p[i + 1]));
		for (const n of planes) {
			const next: P5[][] = [];
			for (const l of parts) {
				const d = l.map((q) => over(n, q));
				if (d.every((v) => v >= 0)) {
					next.push(l);
					continue;
				}
				if (d.every((v) => v < 0)) continue;
				let out: P5[] = [];
				for (let i = ring ? 0 : 1, m = l.length; i < m; i++) {
					const j = (i + m - 1) % m,
						a = d[j],
						b = d[i];
					if (!ring && i === 1 && a >= 0) out.push(l[0]);
					if (a >= 0 !== b >= 0) {
						out.push(cross(l[j], l[i], a, b));
						if (!ring && b < 0) {
							next.push(out);
							out = [];
						}
					}
					if (b >= 0) out.push(l[i]);
				}
				if (out.length) next.push(out);
			}
			parts = next;
		}
		return parts
			.filter((l) => l.length > (ring ? 2 : 1))
			.map((l) => {
				const q = new Float64Array(l.length * 2);
				l.forEach((v, i) => {
					q[2 * i] = v[0];
					q[2 * i + 1] = v[1];
				});
				return q;
			});
	};
}
