// 平らな世界地図：Equal Earth 図法（Šavrič・Patterson・Jenny 2018・正積）。中央の経線は、いつも画面の中心の経度。
// 地図は、地球の注視点に接する平面の上に開く＝目もタイルも地球と同じ物を使い、頂点の行き先だけが変わる。GPU の側の同じ式は shaders.ts の chart()。
import { A, D2R, R2D, along, clamp, dot, ecef, len, sub, toLonLat, wrapLon } from "./math.ts";
import type { LonLat, V3 } from "./math.ts";

export const EE = [1.340264, -0.081106, 0.000893, 0.003796] as const,
	M = Math.sqrt(3) / 2;
/** これより寄ると地球儀へ戻る（図法のゆがみより、立体の方が役に立つ） */
export const CHART_MAX = 8;
/** 開き具合 t（0＝地球・1＝平ら）と、中心の経度・緯度（度） */
export interface Chart {
	t: number;
	lon: number;
	lat: number;
}
const [A1, A2, A3, A4] = EE,
	paramLat = (lat: number): number => Math.asin(M * Math.sin(lat * D2R));
const slope = (l: number): number => {
	const q = l * l,
		s = q * q * q;
	return A1 + 3 * A2 * q + s * (7 * A3 + 9 * A4 * q);
};
const rise = (l: number): number => {
	const q = l * l,
		s = q * q * q;
	return l * (A1 + A2 * q + s * (A3 + A4 * q));
};
/** 緯度 → 縦の位置（地球の半径＝1）・横は 経度の差（rad）× この倍率 */
export const chartY = (lat: number): number => rise(paramLat(lat));
export const chartK = (lat: number): number => {
	const l = paramLat(lat);
	return Math.cos(l) / (M * slope(l));
};
export const Y_MAX = chartY(90),
	X_MAX = Math.PI * chartK(0);
export function chartLat(y: number): number {
	const to = clamp(y, -Y_MAX, Y_MAX);
	let l = to;
	for (let i = 0; i < 12; i++) {
		const d = (rise(l) - to) / slope(l);
		l -= d;
		if (Math.abs(d) < 1e-12) break;
	}
	return Math.asin(clamp(Math.sin(l) / M, -1, 1)) * R2D;
}
/** 経緯度 → 地図の上の位置（m・中心から東と北） */
export function toChart(c: Chart, [lon, lat]: LonLat): [number, number] {
	return [wrapLon(lon - c.lon) * D2R * chartK(lat) * A, (chartY(lat) - chartY(c.lat)) * A];
}
/** 地図の上の位置 → 経緯度。地図の外なら null */
export function fromChart(c: Chart, x: number, y: number): LonLat | null {
	const up = chartY(c.lat) + y / A;
	if (Math.abs(up) > Y_MAX) return null;
	const lat = chartLat(up),
		lon = (x / A / chartK(lat)) * R2D;
	return Math.abs(lon) > 180 ? null : [wrapLon(c.lon + lon), lat];
}
/** 地図が画面の横いっぱいになる zoom（これより引かない） */
export const chartMin = (w: number): number => Math.log2((w * Math.PI) / 256 / X_MAX);
/** 中心の緯度の限り：地図の上下の端が画面に入ったら止まる。mpp＝1 画素の m */
export const chartClamp = (lat: number, h: number, mpp: number): number => {
	const room = Math.max(0, Y_MAX - ((h / 2) * mpp) / A),
		y = chartY(lat);
	return Math.abs(y) <= room ? lat : chartLat(clamp(y, -room, room));
};
/** つまんだ所 from を to の所へ：中心の [経度, 緯度]。横の倍率は緯度で違うので、2 回でぴったり合う */
export function dragChart(c: Chart, from: V3, to: V3): LonLat {
	const a = toLonLat(from),
		b = toLonLat(to);
	return [c.lon + wrapLon(a[0] - b[0]), chartLat(chartY(c.lat) + chartY(a[1]) - chartY(b[1]))];
}

interface Seat {
	pos: V3;
	right: V3;
	up: V3;
	fwd: V3;
	dist: number;
	flat?: Chart;
}
/** 地球の点が、開きかけの地図で居る所 */
export function spread(eye: Seat, p: V3): V3 {
	const c = eye.flat;
	if (!c) return p;
	const [lon, lat] = toLonLat(p),
		[x, y] = toChart(c, [lon, lat]),
		q = along(along(along(eye.pos, eye.fwd, eye.dist), eye.right, x), eye.up, y);
	return along(p, sub(q, p), c.t);
}
/** 半直線 d の先に在る地図の点（地球の上の位置で返す） */
export function chartHit(eye: Seat, d: V3): V3 | null {
	const k = eye.dist / dot(d, eye.fwd),
		at = fromChart(eye.flat!, dot(d, eye.right) * k, dot(d, eye.up) * k);
	return at && ecef(...at);
}

export interface ChartSpan {
	/** 中心から見た経度の差（rad） */ mid: number;
	/** 端までの経度の幅（rad・極を含めば π） */ half: number;
	bottom: number;
	top: number;
}
/** 包む球 → 経度の幅と、地図の縦の範囲（半径＝1） */
export function chartSpan(c: Chart, { c: at, r }: { c: V3; r: number }): ChartSpan {
	const [lon, lat] = toLonLat(at),
		size = Math.asin(Math.min(1, r / len(at))),
		room = Math.cos(lat * D2R);
	return {
		mid: wrapLon(lon - c.lon) * D2R,
		half: Math.sin(size) >= room ? Math.PI : Math.asin(Math.sin(size) / room),
		bottom: chartY(Math.max(-90, lat - size * R2D)),
		top: chartY(Math.min(90, lat + size * R2D)),
	};
}
/** 地図の端（中心の裏の経線）をまたぐか＝左右の両方に描く */
export const torn = (s: ChartSpan): boolean => Math.abs(s.mid) + s.half >= Math.PI;
/** 画面に入らないタイルを落とす */
export function chartCull(eye: Seat & { w: number; h: number; focal: number }): { hidden(s: { c: V3; r: number }): boolean } {
	const c = eye.flat!,
		one = eye.dist / eye.focal / A,
		w = (eye.w / 2) * one,
		h = (eye.h / 2) * one,
		y = chartY(c.lat);
	return {
		hidden(s) {
			const q = chartSpan(c, s);
			if (q.bottom > y + h || q.top < y - h) return true;
			if (torn(q)) return false;
			const low = Math.max(0, Math.abs(q.mid) - q.half);
			return low * Math.min(...[q.bottom, q.top].map((v) => chartK(chartLat(v)))) > w;
		},
	};
}
