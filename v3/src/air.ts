// 朝夕の光：太陽の高さから、地面に届く光の強さと色を出す。低い太陽の光は、長く空気を通って弱く赤くなり、散った青は空の光になって届く。沈んだ後は、地球の影より上の空気だけが光る。
// 大気の散乱の積分（tools/make-air.mjs）を、短い式に当てはめてある＝画素ごとに積分しない。空気の無い月などには使わない
import type { V3 } from "./math.ts";

/** 見え方：明るさがこれ（真上の太陽＝1）より下がると、はっきり暗くなる・目が暗さに慣れる分のならし（小さいほど、暗い所も見える）。式の曲がり（太陽の高さの正弦）・式の下の端（約 −14.5 度＝もう真っ暗） */
export const AIR = { knee: 0.12, eye: 0.2, bend: 0.12, low: -0.25 } as const;
/** 光の強さの対数を表す 5 次式の係数（0 次から、赤・緑・青） */
const CURVE: readonly V3[] = [
	[-5.0625, -4.9746, -4.7765],
	[3.8101, 3.5722, 2.9736],
	[0.0377, -0.3875, -0.5411],
	[1.6792, 2.1542, 2.4164],
	[-8.5925, -7.7539, -7.3961],
	[7.5744, 6.8098, 6.7192],
];

const at = (s: number): V3 => { const q = Math.max(s, AIR.low), t = q / Math.sqrt(q * q + AIR.bend ** 2); return CURVE.reduceRight((a, c) => a.map((v, i) => v * t + c[i]!) as V3, [0, 0, 0] as V3); };
/** 地面に届く光（赤・緑・青とも、太陽が真上の時＝1）。s＝太陽の高さの正弦 */
export const daylight = (s: number): V3 => at(s).map(Math.exp) as V3;
/** 地図の色に掛ける倍率 0〜1（赤・緑・青）。昼は 1 */
export const air = (s: number): V3 => daylight(s).map(v => (1 / (1 + (AIR.knee / v) ** 2)) ** AIR.eye) as V3;

const v3 = (v: readonly number[]): string => `vec3f(${v.map(x => x.toFixed(4)).join(", ")})`;
/** 同じ式の WGSL：air(s) */
export const AIR_WGSL = /* wgsl */`
fn air(s: f32) -> vec3f {
	let q = max(s, ${AIR.low}); let t = q * inverseSqrt(q * q + ${(AIR.bend ** 2).toFixed(6)});
	let l = ${CURVE.slice(0, -1).reduceRight((a, c) => `(${a} * t + ${v3(c)})`, v3(CURVE.at(-1)!))};
	return pow(1.0 + ${(AIR.knee ** 2).toFixed(6)} * exp(-2.0 * l), vec3f(-${AIR.eye}));
}
`;
