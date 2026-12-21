// 月の太陽光・地球光（2026-12-21）。月の体固定系（x＝本初子午線・z＝北極＝IAU・球メッシュと同じ約束）での太陽・地球の向き。
// moonOrientation＝体固定→黄道J2000 の回転行列（行優先）＝転置で戻す。太陽＝月から見た日心の逆向き（−bodyPos("moon")）・地球＝−moonGeo（地心月の逆）。
// 月から見た地球の満ち欠け k＝(1＋cos∠(地球→太陽, 地球→月))/2（新月の頃＝満地球＝最大）。
import { bodyPos, moonGeo, jd, EPS } from "@ortho-earth/ephem";

// 月の向き（体固定→黄道 J2000・行優先）＝IAU WGCCRE 2009 の月（平均地球／自転軸＝ME 系＝LOLA・LROC と同じ）を周期項 E1〜E13 まで。
// ephem の orientation("moon") は平均の定数だけ（極 266.86°/65.64° 固定・W は一次）＝極で約 4°・W で約 3.6° ずれる（秤動が経度 ±10.6°・緯度 ±4.1° に化ける。本当は約 ±7.9°・±6.7°）。
// 組み方は ephem と同じ（Rx(−ε)·Rz(α+90°)·Rx(90°−δ)·Rz(W)）
const D = Math.PI / 180;
const Rx = (t: number) => { const c = Math.cos(t), s = Math.sin(t); return [[1, 0, 0], [0, c, -s], [0, s, c]]; };
const Rz = (t: number) => { const c = Math.cos(t), s = Math.sin(t); return [[c, -s, 0], [s, c, 0], [0, 0, 1]]; };
const mul = (a: number[][], b: number[][]) => a.map(r => [0, 1, 2].map(j => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
/** 月の体固定→黄道 J2000 の回転行列（IAU 2009・周期項込み） */
export function moonOrientation(date: Date): number[][] {
	const d = jd(date) - 2451545.0, T = d / 36525;
	const E = [0, 125.045 - 0.0529921 * d, 250.089 - 0.1059842 * d, 260.008 + 13.0120009 * d, 176.625 + 13.3407154 * d, 357.529 + 0.9856003 * d, 311.589 + 26.4057084 * d,
		134.963 + 13.0649930 * d, 276.617 + 0.3287146 * d, 34.226 + 1.7484877 * d, 15.134 - 0.1589763 * d, 119.743 + 0.0036096 * d, 239.961 + 0.1643573 * d, 25.053 + 12.9590088 * d].map(x => x * D);
	const s = (i: number) => Math.sin(E[i]), c = (i: number) => Math.cos(E[i]);
	const ra = 269.9949 + 0.0031 * T - 3.8787 * s(1) - 0.1204 * s(2) + 0.0700 * s(3) - 0.0172 * s(4) + 0.0072 * s(6) - 0.0052 * s(10) + 0.0043 * s(13);
	const dec = 66.5392 + 0.0130 * T + 1.5419 * c(1) + 0.0239 * c(2) - 0.0278 * c(3) + 0.0068 * c(4) - 0.0029 * c(6) + 0.0009 * c(7) + 0.0008 * c(10) - 0.0009 * c(13);
	const W = 38.3213 + 13.17635815 * d - 1.4e-12 * d * d + 3.5610 * s(1) + 0.1208 * s(2) - 0.0642 * s(3) + 0.0158 * s(4) + 0.0252 * s(5) - 0.0066 * s(6) - 0.0047 * s(7)
		- 0.0046 * s(8) + 0.0028 * s(9) + 0.0052 * s(10) + 0.0040 * s(11) + 0.0019 * s(12) - 0.0044 * s(13);
	return mul(Rx(-EPS), mul(Rz(ra * D + Math.PI / 2), mul(Rx(Math.PI / 2 - dec * D), Rz(W * D))));
}

export type V3 = [number, number, number];
export interface LonLat { lon: number; lat: number }
/** その時刻の月の光（体固定系の単位ベクトルと、太陽直下点・地球直下点＝度） */
export interface MoonLight {
	/** 太陽の向き（月の中心から・体固定系） */ sun: V3;
	/** 地球の向き（月の中心から・体固定系） */ earth: V3;
	/** 月から見た地球の満ち具合（0＝新地球・1＝満地球） */ earthPhase: number;
	/** 太陽直下点（その点で太陽が天頂） */ subSolar: LonLat;
	/** 地球直下点＝地球から見た円盤の中心（秤動込み） */ subEarth: LonLat;
}

const unit = (v: number[]): V3 => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };
const toBody = (M: number[][], v: number[]): V3 => unit([M[0][0] * v[0] + M[1][0] * v[1] + M[2][0] * v[2], M[0][1] * v[0] + M[1][1] * v[1] + M[2][1] * v[2], M[0][2] * v[0] + M[1][2] * v[1] + M[2][2] * v[2]]);
const ll = (v: V3): LonLat => ({ lon: Math.atan2(v[1], v[0]) * 180 / Math.PI, lat: Math.asin(v[2]) * 180 / Math.PI });
const ms = (t: number | Date): number => typeof t === "number" ? t : t.getTime();

/** その時刻（ms か Date）の月の光 */
export function moonLight(t: number | Date): MoonLight {
	const date = new Date(ms(t)), M = moonOrientation(date);
	const m = bodyPos("moon", date), g = moonGeo(date);
	const sun = toBody(M, [-m[0], -m[1], -m[2]]), earth = toBody(M, [-g[0], -g[1], -g[2]]);
	const eSun = unit([-(m[0] - g[0]), -(m[1] - g[1]), -(m[2] - g[2])]), eMoon = unit(g);   // 地球→太陽・地球→月
	const k = (1 + eSun[0] * eMoon[0] + eSun[1] * eMoon[1] + eSun[2] * eMoon[2]) / 2;
	return { sun, earth, earthPhase: k, subSolar: ll(sun), subEarth: ll(earth) };
}
/** 地球直下点（地球から見た月の円盤の中心・秤動込み） */
export const subEarthPoint = (t: number | Date = Date.now()): LonLat => moonLight(t).subEarth;
/** 太陽直下点 */
export const subSolarPoint = (t: number | Date = Date.now()): LonLat => moonLight(t).subSolar;
/** 対蹠点（裏の中心） */
export const antipode = (p: LonLat): LonLat => ({ lon: p.lon > 0 ? p.lon - 180 : p.lon + 180, lat: -p.lat });

/** 月面の 1 点から見た太陽の方位（北から時計回り・度）と高度（度）。sun＝moonLight().sun */
export function sunAzAlt(sun: V3, lon: number, lat: number): { az: number; alt: number } {
	const lo = lon * Math.PI / 180, la = lat * Math.PI / 180, [x, y, z] = sun;
	const e = -Math.sin(lo) * x + Math.cos(lo) * y, n = -Math.sin(la) * Math.cos(lo) * x - Math.sin(la) * Math.sin(lo) * y + Math.cos(la) * z;
	const u = Math.cos(la) * Math.cos(lo) * x + Math.cos(la) * Math.sin(lo) * y + Math.sin(la) * z;
	return { az: (Math.atan2(e, n) * 180 / Math.PI + 360) % 360, alt: Math.asin(Math.max(-1, Math.min(1, u))) * 180 / Math.PI };
}
