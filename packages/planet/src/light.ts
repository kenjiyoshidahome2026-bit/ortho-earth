// 惑星（水星・金星・火星）の太陽光と満ち欠け（2026-12-22）。天体の体固定系（x＝本初子午線・z＝北極＝IAU・東経＋）での太陽・地球の向き。
// 向き＝ephem の orientation（IAU WGCCRE：水星 W0 329.5988°＝MESSENGER の地図・金星 160.20°（逆行）・火星 176.630°＝MOLA の地図と同じ）。
// 位置＝ephem の bodyPos（日心黄道 J2000・AU）。光の行き来の時間（数分〜20 分）は入れない（自転で火星 5° 程度＝陰影の向きには小さい）。
// 地球から見た満ち欠け k＝(1＋cos 位相角)/2（位相角＝惑星から見た太陽と地球のなす角）。内惑星は 0〜1、火星は 0.84 以上。
import { bodyPos, orientation } from "@ortho-earth/ephem";

export type PlanetId = "mercury" | "venus" | "mars";
export type V3 = [number, number, number];
export interface LonLat { lon: number; lat: number }
/** その時刻の惑星の光（体固定系の単位ベクトルと、直下点＝度・東経） */
export interface PlanetLight {
	/** 太陽の向き（惑星の中心から・体固定系） */ sun: V3;
	/** 地球の向き（惑星の中心から・体固定系） */ earth: V3;
	/** 地球から見た満ち具合（0＝新・1＝満） */ phase: number;
	/** 位相角（度・惑星から見た太陽と地球のなす角） */ phaseAngle: number;
	/** 地球までの距離（AU） */ distAU: number;
	/** 太陽直下点 */ subSolar: LonLat;
	/** 地球直下点＝地球から見た円盤の中心 */ subEarth: LonLat;
}

const unit = (v: number[]): V3 => { const n = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / n, v[1] / n, v[2] / n]; };
const toBody = (M: number[][], v: number[]): V3 => unit([M[0][0] * v[0] + M[1][0] * v[1] + M[2][0] * v[2], M[0][1] * v[0] + M[1][1] * v[1] + M[2][1] * v[2], M[0][2] * v[0] + M[1][2] * v[1] + M[2][2] * v[2]]);
const ll = (v: V3): LonLat => ({ lon: Math.atan2(v[1], v[0]) * 180 / Math.PI, lat: Math.asin(v[2]) * 180 / Math.PI });
const ms = (t: number | Date): number => typeof t === "number" ? t : t.getTime();

/** その時刻（ms か Date）の惑星の光 */
export function planetLight(id: PlanetId, t: number | Date): PlanetLight {
	const date = new Date(ms(t)), M = orientation(id, date) as unknown as number[][];
	const p = bodyPos(id, date), e = bodyPos("earth", date);
	const toE = [e[0] - p[0], e[1] - p[1], e[2] - p[2]];
	const sun = toBody(M, [-p[0], -p[1], -p[2]]), earth = toBody(M, toE);
	const c = Math.max(-1, Math.min(1, sun[0] * earth[0] + sun[1] * earth[1] + sun[2] * earth[2]));
	return { sun, earth, phase: (1 + c) / 2, phaseAngle: Math.acos(c) * 180 / Math.PI, distAU: Math.hypot(toE[0], toE[1], toE[2]), subSolar: ll(sun), subEarth: ll(earth) };
}
/** 対蹠点（裏の中心） */
export const antipode = (p: LonLat): LonLat => ({ lon: p.lon > 0 ? p.lon - 180 : p.lon + 180, lat: -p.lat });

/** 面の 1 点から見た太陽の方位（北から時計回り・度）と高度（度）。sun＝planetLight().sun（球で近似＝火星の扁平は陰影の向きには小さい） */
export function sunAzAlt(sun: V3, lon: number, lat: number): { az: number; alt: number } {
	const lo = lon * Math.PI / 180, la = lat * Math.PI / 180, [x, y, z] = sun;
	const e = -Math.sin(lo) * x + Math.cos(lo) * y, n = -Math.sin(la) * Math.cos(lo) * x - Math.sin(la) * Math.sin(lo) * y + Math.cos(la) * z;
	const u = Math.cos(la) * Math.cos(lo) * x + Math.cos(la) * Math.sin(lo) * y + Math.sin(la) * z;
	return { az: (Math.atan2(e, n) * 180 / Math.PI + 360) % 360, alt: Math.asin(Math.max(-1, Math.min(1, u))) * 180 / Math.PI };
}
