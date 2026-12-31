// 朝夕の光：太陽の高さから、地面に届く光の強さと色を出す。低い太陽の光は、長く空気を通って弱く赤くなり、散った青は空の光になって届く。沈んだ後は、地球の影より上の空気だけが光る。
// 大気の散乱の積分（tools/make-air.mjs）を、短い式に当てはめてある＝画素ごとに積分しない。空気の無い月などには使わない
import type { V3 } from "./math.ts";

/** 空気の分子の散乱・オゾンの吸収（真上から通る時に失われる割合。赤・緑・青＝sRGB の 3 色の主波長 611・549・464 nm）・空気の厚み（km。この高さごとに 1/e）・オゾンの高さ（km） */
export const SKY = { scatter: [0.065, 0.1, 0.2], ozone: [0.037, 0.027, 0.003], thick: 8, high: 25 } as const;
/** 空気に浮く細かい粒（ちり・水滴。普通に澄んだ日＝緑で 0.1、波長の −1.3 乗）：青ほど多く散らし、残った赤い光を太陽の側へ送る＝朝焼け・夕焼けの赤み。空の色だけに使う */
export const DUST: V3 = [0.087, 0.1, 0.125];
/** 見え方：明るさがこれ（真上の太陽＝1）より下がると、はっきり暗くなる・目が暗さに慣れる分のならし（小さいほど、暗い所も見える）。式の曲がり（太陽の高さの正弦）・式の下の端（約 −14.5 度＝もう真っ暗）・昼の色の基準にする太陽の高さ・日陰と、太陽を向いた面の、目のならし */
export const AIR = { knee: 0.12, eye: 0.2, bend: 0.12, low: -0.25, noon: 0.6, shade: 0.14, face: 0.55 } as const;
/** 光の強さの対数を表す 5 次式の係数（0 次から、赤・緑・青） */
const CURVE: readonly V3[] = [
	[-5.0625, -4.9746, -4.7765],
	[3.8101, 3.5722, 2.9736],
	[0.0377, -0.3875, -0.5411],
	[1.6792, 2.1542, 2.4164],
	[-8.5925, -7.7539, -7.3961],
	[7.5744, 6.8098, 6.7192],
];

const at = (s: number): V3 => {
	const q = Math.max(s, AIR.low),
		t = q / Math.sqrt(q * q + AIR.bend ** 2);
	return CURVE.reduceRight((a, c) => a.map((v, i) => v * t + c[i]!) as V3, [0, 0, 0] as V3);
};
/** 地面に届く光（赤・緑・青とも、太陽が真上の時＝1）。s＝太陽の高さの正弦 */
export const daylight = (s: number): V3 => at(s).map(Math.exp) as V3;
/** 直射光が、太陽を向いた面に届く割合。空気を通る長さは Kasten と Young の式（真上＝1・地平＝約 38） */
export const beam = (s: number): V3 => {
	const q = Math.max(s, 0),
		path = 1 / (q + 0.50572 * ((Math.asin(Math.min(q, 1)) * 180) / Math.PI + 6.07995) ** -1.6364),
		o = 1 / Math.sqrt(q * q + DIP);
	return SKY.scatter.map((t, i) => Math.exp(-t * path - SKY.ozone[i]! * o)) as V3;
};
const DIP = 1 - (6371 / (6371 + SKY.high)) ** 2;
/** 空の光（散った光だけ）：[日の出入りの時, 高い太陽で増える分, 増え方の曲がり]。積分に当てはめた短い式 */
const HAZY: readonly (readonly [number, number, number])[] = [
	[0.0058, 0.0232, 0.137],
	[0.0066, 0.037, 0.137],
	[0.0078, 0.075, 0.22],
];
/** 地面の光のうち、空から来る割合＝日陰に残る光。日が沈めば 1 */
export const skyShare = (s: number): V3 => {
	const q = Math.max(s, 0),
		b = beam(q);
	return HAZY.map(([a, m, c], i) => {
		const k = a + (m * q) / (q + c);
		return k / (k + q * b[i]!);
	}) as V3;
};
/** 地図の色に掛ける倍率 0〜1（赤・緑・青）。昼は 1 */
export const air = (s: number): V3 => daylight(s).map((v) => (1 / (1 + (AIR.knee / v) ** 2)) ** AIR.eye) as V3;
/** 日陰の色の倍率（日なた＝1）。目は日陰にも慣れる＝光の割合を AIR.shade 乗にならす。日が低いほど日なたとの差が消える */
export const shadeTone = (s: number): V3 => skyShare(s).map((v) => v ** AIR.shade) as V3;
/** 建物の、太陽を向いた面の光の倍率（AIR.noon の時＝1）：直射光と、まわりの地面の光との比 */
export const beamTone = (s: number): V3 => {
	const b = beam(s),
		d = daylight(s);
	return b.map((v, i) => (v / d[i]! / FACE[i]!) ** AIR.face) as V3;
};
const FACE = beam(AIR.noon).map((v, i) => v / daylight(AIR.noon)[i]!) as V3;

const f = (v: number): string => v.toFixed(6);
/** WGSL の vec3f */
export const v3 = (v: readonly number[]): string => `vec3f(${v.map((x) => x.toFixed(4)).join(", ")})`;
/** 同じ式の WGSL */
export const AIR_WGSL = /* wgsl */ `
fn daylight(s: f32) -> vec3f {
	let q = max(s, ${AIR.low}); let t = q * inverseSqrt(q * q + ${f(AIR.bend ** 2)});
	return exp(${CURVE.slice(0, -1).reduceRight((a, c) => `(${a} * t + ${v3(c)})`, v3(CURVE.at(-1)!))});
}
fn air(s: f32) -> vec3f { let k = ${f(AIR.knee)} / daylight(s); return pow(1.0 + k * k, vec3f(-${AIR.eye})); }
fn beamOf(s: f32) -> vec3f { let q = clamp(s, 0.0, 1.0); return exp(-${v3(SKY.scatter)} / (q + 0.50572 * pow(degrees(asin(q)) + 6.07995, -1.6364)) - ${v3(SKY.ozone)} * inverseSqrt(q * q + ${f(DIP)})); }
fn emberOf(s: f32) -> vec3f { let q = clamp(s, 0.0, 1.0); return beamOf(s) * exp(-${v3(DUST)} / (q + 0.50572 * pow(degrees(asin(q)) + 6.07995, -1.6364))); }
fn shadeTone(s: f32) -> vec3f { let q = max(s, 0.0); let k = ${v3(HAZY.map((h) => h[0]))} + ${v3(HAZY.map((h) => h[1]))} * q / (q + ${v3(HAZY.map((h) => h[2]))}); return pow(k / (k + q * beamOf(q)), vec3f(${AIR.shade})); }
fn beamTone(s: f32) -> vec3f { return pow(beamOf(s) / (daylight(s) * ${v3(FACE)}), vec3f(${AIR.face})); }
`;
