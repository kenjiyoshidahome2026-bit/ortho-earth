// 計測の数字：2 点の測地線の距離・多角形の面積・大円の上の点。計算は v2（packages/ortho-core の geodesic.ts）と同じ。楕円体は今見ている星の物（math.ts）＝月や火星でも測れる。
import { A, D2R, E2, F, R2D, clamp } from "../src/math.ts";
import type { LonLat } from "../src/math.ts";

/** 等積緯度の道具：q(φ) */
const q = (s: number): number => {
	const e = Math.sqrt(E2);
	return e < 1e-9 ? 2 * s : (1 - E2) * (s / (1 - E2 * s * s) - Math.log((1 - e * s) / (1 + e * s)) / (2 * e));
};
/** 面積の等しい球の半径（m） */
const round = (): number => A * Math.sqrt(q(1) / 2);
/** Vincenty の逆解（m）。ほぼ真裏の 2 点だけは収束しない＝球の距離で返す */
export function distance(p: LonLat, r: LonLat): number {
	const B = A * (1 - F),
		L = (r[0] - p[0]) * D2R,
		U1 = Math.atan((1 - F) * Math.tan(p[1] * D2R)),
		U2 = Math.atan((1 - F) * Math.tan(r[1] * D2R)),
		s1 = Math.sin(U1),
		c1 = Math.cos(U1),
		s2 = Math.sin(U2),
		c2 = Math.cos(U2);
	for (let i = 0, lam = L; i < 100; i++) {
		const sl = Math.sin(lam),
			cl = Math.cos(lam),
			ss = Math.hypot(c2 * sl, c1 * s2 - s1 * c2 * cl);
		if (!ss) return 0;
		const cs = s1 * s2 + c1 * c2 * cl,
			sig = Math.atan2(ss, cs),
			sa = (c1 * c2 * sl) / ss,
			ca = 1 - sa * sa,
			cm = ca ? cs - (2 * s1 * s2) / ca : 0,
			C = (F / 16) * ca * (4 + F * (4 - 3 * ca)),
			was = lam;
		lam = L + (1 - C) * F * sa * (sig + C * ss * (cm + C * cs * (2 * cm * cm - 1)));
		if (Math.abs(lam - was) > 1e-12) continue;
		const u = (ca * (A * A - B * B)) / (B * B),
			kA = 1 + (u / 16384) * (4096 + u * (-768 + u * (320 - 175 * u))),
			kB = (u / 1024) * (256 + u * (-128 + u * (74 - 47 * u)));
		return (
			B * kA * (sig - kB * ss * (cm + (kB / 4) * (cs * (2 * cm * cm - 1) - (kB / 6) * cm * (4 * ss * ss - 3) * (4 * cm * cm - 3))))
		);
	}
	const a = p[1] * D2R,
		b = r[1] * D2R,
		h = Math.sin((b - a) / 2) ** 2 + Math.cos(a) * Math.cos(b) * Math.sin(L / 2) ** 2;
	return 2 * round() * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** 輪の面積（m²）。辺は大円。極を囲む輪・半分より広い輪は、小さい側 */
export function area(ring: LonLat[]): number {
	if (ring.length < 3) return 0;
	const half = (lat: number): number => Math.tan(Math.asin(clamp(q(Math.sin(lat * D2R)) / q(1), -1, 1)) / 2);
	let sum = 0;
	ring.forEach((p, i) => {
		const r = ring[(i + 1) % ring.length],
			t1 = half(p[1]),
			t2 = half(r[1]);
		let d = (r[0] - p[0]) * D2R;
		if (d > Math.PI) d -= 2 * Math.PI;
		else if (d < -Math.PI) d += 2 * Math.PI;
		sum += d + 2 * Math.atan2(Math.sin(d / 2) * (t1 + t2), Math.cos(d / 2) * (1 + t1 * t2));
	});
	const R = round(),
		a = Math.abs(sum) * R * R,
		whole = 4 * Math.PI * R * R;
	return Math.min(a, whole - a);
}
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

/** 3 桁ごとの区切り */
export const comma = (n: string | number): string => String(n).replace(/\B(?<!\.\d*)(?=(\d{3})+(?!\d))/g, ",");
/** 距離の字：100 m までは 0.1 m、1 km までは 1 m、10 km までは 0.01 km、100 km までは 0.1 km */
export const distText = (m: number): string => {
	const km = m / 1000;
	return km < 0.1 ? `${m.toFixed(1)} m` : km < 1 ? `${Math.round(m)} m` : `${comma(km.toFixed(km < 10 ? 2 : km < 100 ? 1 : 0))} km`;
};
export const areaText = (a: number): string =>
	a < 1e6 ? `${comma(Math.round(a))} m²` : `${comma((a / 1e6).toFixed(a < 1e9 ? 3 : 0))} km²`;
