// 経緯度と高さ ⇄ ECEF（m・float64）と、ベクトルの小道具。GPU へは「目からの差」だけを渡す＝float32 でも地面で震えない。
import { cellOf, hpxAuthalicRadius, lonLatToEcef, xyfToLonLat } from "equaltiles";

export type V3 = [number, number, number];
export type LonLat = [number, number];
export const D2R = Math.PI / 180, R2D = 180 / Math.PI;
export const A = 6378137, F = 1 / 298.257223563, E2 = F * (2 - F);

export const ecef = (lon: number, lat: number, h = 0): V3 => lonLatToEcef(lon, lat, h) as V3;
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** a + b·k */
export const along = (a: V3, b: V3, k: number): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: V3): V3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const clamp = (v: number, lo: number, hi: number): number => v < lo ? lo : v > hi ? hi : v;
export const smoothstep = (a: number, b: number, v: number): number => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const wrapLon = (lon: number): number => ((lon + 180) % 360 + 360) % 360 - 180;

/** ECEF → [経度, 測地緯度, 楕円体からの高さ]（Bowring を 2 回） */
export function toLonLat(p: V3): [number, number, number] {
	const r = Math.hypot(p[0], p[1]);
	let lat = Math.atan2(p[2], r * (1 - E2));
	for (let i = 0; i < 2; i++) { const s = Math.sin(lat), N = A / Math.sqrt(1 - E2 * s * s); lat = Math.atan2(p[2] + E2 * N * s, r); }
	const s = Math.sin(lat), c = Math.cos(lat), N = A / Math.sqrt(1 - E2 * s * s);
	return [Math.atan2(p[1], p[0]) * R2D, lat * R2D, r * c + p[2] * s - N * (1 - E2 * s * s)];
}
/** その場所の東・北・上 */
export function frameAt(lon: number, lat: number): { e: V3; n: V3; u: V3 } {
	const lo = lon * D2R, la = lat * D2R, so = Math.sin(lo), co = Math.cos(lo), sa = Math.sin(la), ca = Math.cos(la);
	return { e: [-so, co, 0], n: [-sa * co, -sa * so, ca], u: [ca * co, ca * so, sa] };
}
/** 半直線と「高さ h だけ膨らませた楕円体」の手前の交点までの距離。当たらなければ null */
export function rayEllipsoid(o: V3, d: V3, h = 0): number | null {
	const a = A + h, k = a / (A * (1 - F) + h);
	const oz = o[2] * k, dz = d[2] * k;
	const qa = d[0] ** 2 + d[1] ** 2 + dz * dz, qb = o[0] * d[0] + o[1] * d[1] + oz * dz, qc = o[0] ** 2 + o[1] ** 2 + oz * oz - a * a;
	const disc = qb * qb - qa * qc;
	if (disc < 0) return null;
	const t = (-qb - Math.sqrt(disc)) / qa;
	return t > 0 ? t : null;
}
/** 段 order のタイルの 1 辺（m）＝面積の平方根。等面積＝どのタイルも同じ */
const SIDE0 = Math.sqrt(4 * Math.PI / 12) * hpxAuthalicRadius();
export const tileSide = (order: number): number => SIDE0 / 2 ** order;
/** タイルの中の位置 (u, v)（0〜1・u＝北東へ・v＝北西へ）→ 経緯度 */
export function tilePoint(order: number, npix: number): (u: number, v: number) => LonLat {
	const c = cellOf(order, npix), n = 2 ** order;
	return (u, v) => xyfToLonLat(c.face, (c.ix + u) / n, (c.iy + v) / n) as LonLat;
}
