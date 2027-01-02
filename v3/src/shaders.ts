// WGSL。座標はどれも「目からの差」（m）＝地球の大きさの数を float32 に載せない。奥行きは逆向き（近い＝1・無限遠＝0）。
import { COLD } from "./weather-tiles.ts";
import {
	BUILDINGS,
	CHOSEN,
	FLAT_BACK,
	GREENS,
	LAND,
	LIGHT,
	NIGHT,
	RAMP,
	RAMP_NEAR,
	ROADS,
	SATELLITE,
	SEA_RAMP,
	RELIEF_SLOPE,
	SHADE,
	SHADE_COLORS,
	SHADE_FROM,
	SHADE_SLOPE,
	SEA_TINT,
	SHADOW,
	TINT,
	TINT_NEAR_ZOOM,
	TUNNEL,
	WATER,
	WIRES,
} from "./style.ts";
import { ROUND } from "./lines.ts";
import { EE, M } from "./chart.ts";
import { AIR, AIR_WGSL, shadeTone, v3 } from "./air.ts";
import { A, F } from "./math.ts";
import type { Stops } from "./style.ts";

const hex = (c: string): string => `vec3f(${[1, 3, 5].map((i) => (parseInt(c.slice(i, i + 2), 16) / 255).toFixed(4)).join(", ")})`,
	sine = (deg: number): string => Math.sin((deg * Math.PI) / 180).toFixed(4);
export const COMMON = /* wgsl */ `
struct Frame {
	clip: mat4x4f,       // 目からの差 → clip
	right: vec4f,        // xyz＝画面の右（w＝画面の半分の tan）
	up: vec4f,           // xyz＝画面の上（w＝同）
	fwd: vec4f,          // xyz＝前・w＝地平線までの距離 m
	eye: vec4f,          // xyz＝地球の中心から見た目の向き・w＝目の高さ m
	sun: vec4f,          // xyz＝光の来る向き・w＝建物の伸び 0〜1
	tone: vec4f,         // rgb＝建物の色・w＝霞の濃さ
	more: vec4f,         // x＝log2(256 px の世界の 1 画素 m × 焦点距離)：これから log2(距離) を引くと、その画素の zoom（地球の他は、256 px でその星 1 周の目盛り＝起伏の見せ方を星の大きさに合わせる）・y＝焦点距離（CSS px）・z＝緑が現れ始める zoom・w＝街の灯の絵の濃さ
	grow: vec4f,         // x＝木の育ち・y＝鉄塔の高さ・z＝電線の濃さ・w＝衛星の絵の濃さ（0〜1）
	light: vec4f,        // xyz＝今の星から見た本当の太陽・w＝1 なら太陽光・0 なら全体を一様に
	home: vec4f,         // xyz＝星の中心から見た目（m）・w＝1 なら地球の他の星（絵の色をそのまま使う）
	space: vec4f,        // x＝恒星の見え方・y＝大気の濃さ・z＝地面を写真に替えた割合・w＝夜の側の明るさ（月は地球光）
	turn: mat3x3f,       // 黄道 → 今の星に固定した座標
	veil: vec4f,         // x＝寄った地図の雲の濃さ・y＝1 画素の角度・z＝1 なら重ねるデータを見せる・w＝経緯線の濃さ
	chart: vec4f,        // 平らな世界地図：xy＝中心の経度（rad）と縦の位置（半径＝1）・z＝目から地図まで m・w＝開き具合（0＝地球のまま）
	sunX: vec4f,         // 影の絵：目からの差 → 手前の 1 枚の右（−1〜1）
	sunY: vec4f,         // 同じく上
	sunZ: vec4f,         // 同じく奥行き（0＝太陽の側）
	sunFar: vec4f,       // 手前 → 遠くの 1 枚の倍率と、ずれ（0＝遠くは無い）
	shade: vec4f,        // x＝0 なら影の絵は無い・yz＝手前と遠くの、影の絵の 1 画素 m・w＝1 なら縁をなめらかに（止まっている時）・2 なら太陽の大きさの分だけやわらかく（力のある端末）
	skin: array<vec4f, 7>,   // 配色テーマ（themes.ts の skinOf）：0＝陸・w＝1 なら塗り替える／1＝水・w＝等高線の濃さ／2＝緑・w＝夜の暗さ／3＝等高線・w＝陰影の濃さ／4＝高い所・w＝1 m ごとの濃さ／5＝空に掛ける色・w＝寄せ切る高さ m／6＝木に掛ける色・w＝夜の窓明かりの濃さ
	ridgeX: vec4f,       // 山の影の格子（ridge.ts）：目からの差 → 手前の格子の横（太陽の方。−1〜1）
	ridgeY: vec4f,       // 同じく縦
	ridgeU: vec4f,       // 同じく、真ん中の地面に接する面からの高さ（m）
	ridge: vec4f,        // x＝効き（0＝無い）・y＝手前 → 遠くの格子の倍率・z＝手前の格子の半分の幅（m）・w＝縁をぼかす高さ（m）
	over: vec4f,         // x＝1 なら、模型と点群を地形の前に出す（地球の裏側だけ隠す）・y＝夜の窓明かりのうち、まだ点いている割合（夜が更けるほど減る）・z＝1 なら、寄った地図の雲に高低差を付ける・w＝注視点より遠い道を細くし、細い種類から消す強さ（距離 2 倍につき、何段引いた見た目にするか。0＝しない）
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var lampSmp: sampler;
@group(0) @binding(2) var lampMap: texture_2d<f32>;   // 夜の灯（正距円筒）。届くまでは黒
@group(0) @binding(3) var dayMap: texture_2d<f32>;    // 昼の地球（同）。届くまでは 1 画素
// 雲の冷たさ（weather-heat.ts・y＝全球の絵の縦の位置）→ 濃さ 0〜0.92：−50 ℃ で真っ白（v2 と同じ式）
fn thickness(cold: f32, y: f32) -> f32 { return pow(clamp(cold * ${(255 / COLD).toFixed(1)} / (70.0 - 81.0 * abs(0.5 - y)), 0.0, 1.0), 0.9) * 0.92; }
fn world(p: vec3f) -> vec2f { let g = normalize((p + F.home.xyz) * vec3f(1.0, 1.0, 1.0067)); return vec2f(atan2(g.y, g.x) / 6.2831853 + 0.5, 0.5 - asin(clamp(g.z, -1.0, 1.0)) / 3.1415927); }   // 測地緯度の向き
const R = 6371000.0; const RADIUS = ${A.toFixed(1)}; const MM = ${M.toFixed(8)}; const E1 = ${EE[0]}; const E2 = ${EE[1]}; const E3 = ${EE[2]}; const E4 = ${EE[3]};
// 地形の奥行きを押し下げる倍率と、地平線の向こう（目から見て球に隠れる所）か：模型を地形の前に出す時だけ
fn sink() -> f32 { return select(1.0, 1e-6, F.over.x > 0.0); }
fn beneath(p: vec3f) -> bool {
	if (F.over.x <= 0.0) { return false; }
	let k = vec3f(1.0, 1.0, 1.0033641); let e = F.home.xyz * k / RADIUS; let q = p * k / RADIUS; let a = dot(q, q); let b = dot(e, q); let c = dot(e, e) - 1.0;
	return c > 1e-6 && -b > c && b * b > a * c;
}
${AIR_WGSL}fn height(p: vec3f) -> f32 { return dot(normalize(p + F.home.xyz), F.light.xyz); }
// 太陽が見えている割合：影の絵が消える高さ（shadow.ts の sunStrength）と揃える
fn direct(s: f32) -> f32 { return mix(1.0, smoothstep(${sine(SHADOW.low[0])}, ${sine(SHADOW.low[1])}, s), F.light.w); }
// 朝夕の色が出ている割合：夜になりきれば無し（夜の色は dim が受け持つ）
fn awake(a: vec3f) -> f32 { return smoothstep(0.0, 0.2, a.g) * F.light.w; }
// 地面の光の色み（明るさは dusk が受け持つ）
fn mood(c: vec3f, p: vec3f) -> vec3f { if (F.light.w <= 0.0) { return c; } let a = air(height(p)); return c * mix(vec3f(1.0), a / max(a.g, 1e-3), awake(a)); }
// 立っている物の色の倍率：soft＝どの面にも当たる光（空と、まわりの地面から）・sun＝太陽を向いた面の光
fn lamp(soft: f32, sun: f32, p: vec3f) -> vec3f {
	if (F.light.w <= 0.0) { return vec3f(soft + sun); }
	let s = height(p); let a = air(s); let w = awake(a); let tint = a / max(a.g, 1e-3);
	return mix(vec3f(soft + sun), tint * (soft * shadeTone(s) / ${v3(shadeTone(AIR.noon))} + sun * direct(s) * beamTone(s)), w);
}
// 空の色：視線がいちばん地面に近づく所の高さで決まる。宇宙から見れば縁の青い光、地上から見れば地平線の白い空
fn sky(d: vec3f) -> vec3f { return heaven(d) * mix(vec3f(1.0), F.skin[5].rgb, F.space.y); }
fn heaven(d: vec3f) -> vec3f {
	let b = dot(F.eye.xyz, d); let r = 1.0 + F.eye.w / R;
	let far = mix(mix(vec3f(0.031, 0.043, 0.086), vec3f(0.008, 0.010, 0.020), F.space.x), ${hex(FLAT_BACK)}, F.chart.w);
	if (F.space.y <= 0.0) { return far; }
	let low = select(r * length(cross(F.eye.xyz, d)) - 1.0, F.eye.w / R + b * 0.02, b > 0.0);
	let h = max(low, 0.0);
	let day = mix(1.0, smoothstep(mix(-0.2, -0.25, F.space.z), mix(0.05, 0.25, F.space.z), dot(normalize(F.eye.xyz * r + d * max(-b * r, 0.0)), F.light.xyz)), F.light.w) * F.space.y;
	let blue = exp(-h / 0.016) * day; let white = exp(-h / 0.0032) * day;
	let c = mix(mix(far, vec3f(0.45, 0.66, 0.90), blue), vec3f(0.90, 0.94, 0.97), white * 0.8);
	// 朝焼け・夕焼け：太陽の側の低い空ほど濃い。色は、空気とちりの中を長く通って残った直射光の色で、地平線と太陽に近いほど赤い。地上から見る時だけ
	let s = dot(F.eye.xyz, F.light.xyz); let left = pow(emberOf(s), vec3f(0.45)); let glow = left / left.r;
	let w = F.light.w * (1.0 - glow.b) * smoothstep(${NIGHT.dusk[0].toFixed(2)}, ${(NIGHT.dusk[1] - 0.02).toFixed(2)}, s) * F.space.y * (1.0 - F.space.z) * (1.0 - smoothstep(0.003, 0.03, F.eye.w / R)); if (w <= 0.0) { return c; }
	let side = 0.5 + 0.5 * dot(normalize(d - F.eye.xyz * b + 1e-6), normalize(F.light.xyz - F.eye.xyz * s + 1e-6)); let toward = 0.25 + 0.75 * side * side;
	let red = pow(glow, vec3f(0.75 + 0.35 * side * side * side * exp(-h / 0.004)));
	return mix(mix(c, vec3f(0.96, 0.78, 0.72) * mix(vec3f(1.0), red, 0.45), w * w * toward * 0.6 * exp(-h / 0.02)), vec3f(0.98) * mix(vec3f(1.0), red, 0.85), w * toward * 0.85 * exp(-h / 0.005));
}
// 太陽光の明るさ：夜の側の底から、太陽高度 24 度で全開まで
fn sunlight(n: vec3f, s: vec3f) -> f32 { return mix(F.space.w, 1.0, clamp(dot(n, s) * ${LIGHT.gain}, 0.0, 1.0)); }
// 地図の夜：0＝昼・1＝夜。暗い紺へ沈めるが、道と家並みは読める明るさに留める
fn dusk(p: vec3f) -> f32 { if (F.light.w <= 0.0) { return 0.0; } return F.light.w * F.skin[2].w * (1.0 - air(height(p)).g); }
fn dim(c: vec3f) -> vec3f { return mix(vec3f(dot(c, vec3f(0.30, 0.59, 0.11))), c, 0.75) * vec3f(0.20, 0.235, 0.34); }
// 真上から見た鉄塔と電線は、高さを畳んだ平面図＝地面や建物に隠れないよう手前に出す
fn flat_front() -> f32 { return mix(1.4, 1.0, F.grow.y); }
// 平らな世界地図（Equal Earth。式は chart.ts と同じ）：地球の点 p の行き先と、中央の経線からの経度の差（rad）。どちらも目からの差。
// c＝タイルの中心：経度は c から測る＝1 枚のタイルが地図の左右の端に裂けない。copy＝1 なら反対の端に描くもう 1 枚。±π の外は捨てる
fn turn_(a: f32) -> f32 { return a - 6.2831853 * round(a / 6.2831853); }
fn chart(p: vec3f, c: vec3f, copy: bool) -> vec4f {
	if (F.chart.w <= 0.0) { return vec4f(p, 0.0); }
	let g = p + F.home.xyz; let m = c + F.home.xyz; let lon = atan2(m.y, m.x); let mid = turn_(lon - F.chart.x); let r = length(g.xy);
	let d = mid + select(0.0, turn_(atan2(g.y, g.x) - lon), r > 100.0) - select(0.0, select(-6.2831853, 6.2831853, mid > 0.0), copy);
	let s = MM * normalize(vec2f(r, g.z * 1.0067395)).y; let l = atan2(s, sqrt(1.0 - s * s)); let q = l * l; let q3 = q * q * q;
	let x = d * cos(l) / (MM * (E1 + 3.0 * E2 * q + q3 * (7.0 * E3 + 9.0 * E4 * q))); let y = l * (E1 + E2 * q + q3 * (E3 + E4 * q)) - F.chart.y;
	return vec4f(mix(p, F.fwd.xyz * F.chart.z + (F.right.xyz * x + F.up.xyz * y) * RADIUS, F.chart.w), d);
}
// 目からの遠さ（縮尺を決める）。平らな地図では、どこも同じ
fn away(p: vec3f) -> f32 { return mix(length(p), F.chart.z, F.chart.w); }
fn haze(c: vec3f, p: vec3f) -> vec3f {
	let dist = length(p);
	return mix(c, sky(normalize(p)), F.tone.w * smoothstep(0.25, 1.0, dist / F.fwd.w));
}
`;
/** style.ts の [標高, 色] の並び → 「地の色に対する倍率」を返す WGSL の関数 */
const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const ramp = (name: string, stops: typeof RAMP, ground: string): string =>
	`fn ${name}(h: f32) -> vec3f {\n${stops
		.map(([m, c], i) => {
			const k = `vec3f(${rgb(c)
					.map((v, q) => (v / rgb(ground)[q]).toFixed(4))
					.join(", ")})`,
				p = i ? stops[i - 1][0] : 0;
			return i ? `	c = mix(c, ${k}, clamp((h - ${p}.0) / ${m - p}.0, 0.0, 1.0));` : `	var c = ${k};`;
		})
		.join("\n")}\n	return c;\n}\n`;
/** [z, 値] の並び → WGSL の式（at() と同じ） */
const steps = (s: Stops): string =>
	s
		.slice(1)
		.reduce(
			(e, [z, v], i) => `mix(${e}, ${v.toFixed(3)}, clamp((z - ${s[i][0]}.0) / ${(z - s[i][0]).toFixed(1)}, 0.0, 1.0))`,
			s[0][1].toFixed(3),
		);
export const color = (hex: string): string =>
	`vec3f(${rgb(hex)
		.map((v) => (v / 255).toFixed(4))
		.join(", ")})`;
/** 道の種類ごとの値を選ぶ switch */
const byRoad = (type: string, name: string, value: (r: (typeof ROADS)[number]) => string): string =>
	`fn ${name}(k: u32, z: f32) -> ${type} { switch k {\n${ROADS.map((r, i) => `	case ${i}u: { return ${value(r)}; }`).join("\n")}\n	default: { return ${type}(0.0); }\n} }\n`;
/** [z, 値] の 2 点 → WGSL の式 */
const fade = ([[a, p], [b, q]]: Stops): string =>
	`mix(${p.toFixed(3)}, ${q.toFixed(3)}, clamp((z - ${a}.0) / ${(b - a).toFixed(1)}, 0.0, 1.0))`;
/** 陰影の定数 */
const SHADE_BASE = 1.875 - SHADE * 1.75,
	SHADE_DIR = `vec2f(${Math.sin((SHADE_FROM * Math.PI) / 180).toFixed(5)}, ${Math.cos((SHADE_FROM * Math.PI) / 180).toFixed(5)})`;
const ink = ([r, g, b, a]: readonly [number, number, number, number]): string =>
	`vec4f(${[(r / 255) * a, (g / 255) * a, (b / 255) * a, a].map((v) => v.toFixed(4)).join(", ")})`;
const SHADE_INK = { shadow: ink(SHADE_COLORS.shadow), light: ink(SHADE_COLORS.light), accent: ink(SHADE_COLORS.accent) };
/** 陸と水の色の青さ（b − r）と、陸と水を混ぜた色の緑（g − r）が乗る直線 */
const D = (c: string, i: number): number => (rgb(c)[i] - rgb(c)[0]) / 255,
	BLUE = [D(LAND, 2), D(WATER, 2)],
	TILT = (D(WATER, 1) - D(LAND, 1)) / (BLUE[1] - BLUE[0]),
	LEAF = D(LAND, 1) - BLUE[0] * TILT;
export const GROUND =
	COMMON +
	ramp("land", RAMP, LAND) +
	ramp("landNear", RAMP_NEAR, LAND) +
	ramp("sea", SEA_RAMP, WATER) +
	/* wgsl */ `
// 北西からの光の陰影（MapLibre の hillshade の standard と同じ式）。引くほど傾きを強める分も、画素ごとの zoom で決まる
fn steepOther(z: f32) -> f32 { return ${steps(RELIEF_SLOPE)}; }
fn steep(z: f32) -> f32 { return ${steps(SHADE_SLOPE)}; }
fn shade(c: vec3f, g: vec2f) -> vec3f {
	let d = clamp(g, vec2f(-4.0), vec2f(4.0)); let len = length(d);
	let a = (pow(${SHADE_BASE.toFixed(5)}, atan(0.625 * len)) - 1.0) * ${(Math.PI / 2 / (SHADE_BASE ** (Math.PI / 2) - 1)).toFixed(5)};   // 傾き → 陰の角
	let k = ${Math.min(1, SHADE * 2).toFixed(3)}; let steepness = sin(a) * k;
	// 1＝光の方を向く斜面・0＝背を向ける斜面。平らな所は steepness が 0 なので向きは何でもよい
	let facing = 1.0 - acos(clamp(dot(-d, ${SHADE_DIR}) / max(len, 1e-6), -1.0, 1.0)) / 3.1415927;
	let tone = mix(${SHADE_INK.shadow}, ${SHADE_INK.light}, facing) * steepness;
	let accent = ${SHADE_INK.accent} * ((1.0 - cos(a)) * k);
	let over = accent * (1.0 - tone.a) + tone;   // 色は濃さを掛けた形
	return c * (1.0 - over.a) + over.rgb;
}
// 他の星の起伏：色を変えずに明るさだけで見せる
fn relief(c: vec3f, g: vec2f, l: vec3f, k: f32) -> vec3f {
	let s = (l.z - dot(g, l.xy)) / sqrt(1.0 + dot(g, g)) / l.z;
	return c * mix(1.0, clamp(s, 0.12, 2.0), k);
}
// 標高の色。濃さは画素ごとの zoom で決まる＝タイルの段の境に色の線が出ない
// 海か陸かは絵の青さで見る（標高の格子は海岸線より粗い＝格子の正負で分けると岸が白く縁取られる）
fn tint(raw: vec3f, h: f32, z: f32, slope: vec2f) -> vec3f {
	// 絵の中で、地の色でも水でもない所＝緑。引いた所では地の色へ戻す（粗い段の絵には緑が無い）
	let land_ = mix(${color(LAND)}, raw, max(smoothstep(F.more.z, F.more.z + ${GREENS.fade}, z), smoothstep(-0.035, 0.0, raw.b - raw.r)));
	let water = smoothstep(0.03, 0.10, land_.b - land_.r);
	let wet = mix(vec3f(1.0), sea(min(h, 0.0)), ${fade(SEA_TINT)});
	let dry = mix(vec3f(1.0), mix(land(h), landNear(h), smoothstep(${TINT_NEAR_ZOOM - 1}, ${TINT_NEAR_ZOOM + 0.5}, z)), ${fade(TINT)});
	return mix(shade(land_ * dry, slope * steep(z)), land_ * wet, water);   // 陰影は標高の色の上
}
// 配色テーマ：標準の色で描いた絵の「陸・水・緑」の割合を見分け、テーマの色で混ぜ直す。陸と水の境の混ざった画素は、その割合のまま（緑とは見ない）
fn themed(raw: vec3f, h: f32, slope: vec2f, z: f32) -> vec3f {
	let blue = raw.b - raw.r; let wet = clamp((blue - ${BLUE[0].toFixed(4)}) / ${(BLUE[1] - BLUE[0]).toFixed(4)}, 0.0, 1.0);
	let leaf = clamp((raw.g - raw.r - blue * ${TILT.toFixed(4)} - ${(LEAF + 0.004).toFixed(4)}) / 0.05, 0.0, 1.0) * smoothstep(F.more.z, F.more.z + ${GREENS.fade}, z);
	var c = mix(F.skin[0].rgb, F.skin[2].rgb, leaf); c = mix(c, F.skin[4].rgb, clamp(h, 0.0, F.skin[5].w) * F.skin[4].w);
	return mix(mix(c, shade(c, slope * steep(z)), F.skin[3].w), F.skin[1].rgb, wet);
}
// 等高線：間隔は、画素の zoom が 1 つ引くごとに倍（15 m から）。4 本ごとに濃い線。消える線は少しずつ薄れる。混み過ぎる所（急な崖・遠く）では消す
fn iso(h: f32, step: f32, gap: f32) -> f32 { let g = h / gap; let w = step / gap; return (1.0 - smoothstep(0.3, 1.1, abs(fract(g + 0.5) - 0.5) / max(w, 1e-6))) * (1.0 - smoothstep(0.12, 0.35, w)); }
fn contours(raw: vec3f, h: f32, step: f32, z: f32) -> f32 {
	let x = clamp(14.0 - z, 0.0, 7.0); let n = floor(x); let f = x - n; let gap = 15.0 * exp2(n);
	let a = max(max(iso(h, step, gap) * 0.45 * (1.0 - f), iso(h, step, gap * 2.0) * 0.45), max(iso(h, step, gap * 4.0) * (0.45 + 0.35 * (1.0 - f)), iso(h, step, gap * 8.0) * 0.8));
	return a * smoothstep(0.5, 4.0, h) * (1.0 - smoothstep(0.03, 0.10, raw.b - raw.r)) * smoothstep(0.0, 1e-3, step) * smoothstep(6.5, 8.0, z) * (1.0 - smoothstep(17.5, 19.0, z));
}
@group(1) @binding(0) var picture: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
@group(1) @binding(2) var slopes: texture_2d<f32>;
@group(1) @binding(3) var photo: texture_2d<f32>;   // 衛星の絵（色は濃さを掛けた物）
@group(1) @binding(4) var over: texture_2d<f32>;    // 重ねるデータ（同）
// 海は深さの色（絵の海は写りがまちまち）・陸と湖は絵・絵の無い陸（束に無い所・まだ読めない所）は、まわりの絵の色・それも無ければ引いた地球の昼の絵（届くまでは、極に近い所は氷）
fn satellite(raw: vec3f, s: vec4f, around: vec4f, h: f32, g: vec2f, p: vec3f) -> vec3f {
	let water = smoothstep(0.03, 0.10, raw.b - raw.r); let deep = mix(${color(SATELLITE.sea[0])}, ${color(SATELLITE.sea[1])}, sqrt(clamp(-h / 6000.0, 0.0, 1.0)));
	let ice = smoothstep(0.86, 0.88, abs(normalize(p + F.home.xyz).z)); let day = select(mix(${color(SATELLITE.bare)}, ${color(SATELLITE.ice)}, ice), textureSampleLevel(dayMap, lampSmp, world(p), 0.0).rgb, textureDimensions(dayMap).x > 1u);
	let bare = mix(mix(day, around.rgb / max(around.a, 1e-3), smoothstep(0.0, 0.1, around.a)), deep, water);
	let c = mix(bare, s.rgb / max(s.a, 1e-3), smoothstep(0.02, 0.5, s.a) * smoothstep(0.008, 0.02, max(s.r, max(s.g, s.b))));   // 真っ黒＝写っていない所
	return mix(shade(c, g), deep, water * (1.0 - smoothstep(0.0, 1.0, h)));
}
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) h: f32, @location(3) @interpolate(flat) fade: f32, @location(5) lon: f32 };
@vertex fn vs(@location(0) a: vec3f, @location(1) uv: vec2f, @location(2) offset: vec4f, @location(3) h: f32) -> V {
	let p = a + offset.xyz; let copy = offset.w > 2.0; let to = chart(p, offset.xyz, copy); var pos = F.clip * vec4f(to.xyz, 1.0);   // offset.w＝溶け具合（反対の端のもう 1 枚は ＋4）
	if (F.chart.w <= 0.0 && dot(F.home.xyz, p) < 0.0 && dot(normalize(p + F.home.xyz), normalize(p)) > 0.1) { pos.z = -pos.w; } else { pos.z *= sink(); }   // 地平線のずっと向こうは描かない（裾の壁は、裏を捨てるだけでは残る）。目より高い所は、星の向こう側ではなく、見上げる山
	return V(pos, uv, p, h, select(offset.w, offset.w - 4.0, copy), to.w);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	/*TORN*/
	let m = vec2f(textureDimensions(slopes)); var slope = textureSample(slopes, smp, (v.uv * (m - 2.0) + 1.0) / m).rg;
	let stretch = 1.0 / (512.0 * max(length(fwidth(v.uv)), 1e-7));   // 絵の 1 画素が画面の何画素か
	/*MELT*/
	 let ink = textureSample(picture, smp, v.uv); var raw = ink.rgb; let z = F.more.x - log2(away(v.p));
	// 絵に描き込んだ道（透け具合が印。ground.ts）は、傾けた画面の遠くで、まわりの色（縮めた絵の段 4＝道が無い）へ溶かす
	if (F.over.w > 0.0 && ink.a < 0.99) { let melt = clamp((1.0 - ink.a) * 30.0, 0.0, 1.0) * smoothstep(1.2, 1.55, length(v.p) / F.chart.z); if (melt > 0.0) { raw = mix(raw, textureSampleLevel(picture, smp, v.uv, 4.0).rgb, melt); } }
	if (F.home.w > 0.5) {   // 地球の他：太陽光なら本当の太陽の明暗と、その向きの陰影。切れば北西からの一様な光
		let up = normalize(v.p + F.home.xyz); let east = normalize(cross(vec3f(0.0, 0.0, 1.0), up)); let north = cross(up, east);
		let on = F.light.w > 0.5; let s = F.light.xyz; let side = vec2f(dot(s, east), dot(s, north)); let high = clamp(asin(clamp(dot(s, up), -1.0, 1.0)), 0.0873, 1.0472);   // 陰影の太陽は高さ 5〜60 度に留める
		let from_ = select(vec3f(-0.61237, 0.61237, 0.5), vec3f(side / max(length(side), 1e-4) * cos(high), sin(high)), on);
		let c = relief(raw, slope * steepOther(z), from_, ${steps(LIGHT.shade)});
		return vec4f(c * select(1.0, sunlight(normalize(up - east * slope.x - north * slope.y), s), on), 1.0);
	}
	// 何段も粗い下敷きの陰影は、ぼけた染みに見える＝引き伸ばすほど消す
	slope *= 1.0 - smoothstep(2.0, 6.0, stretch);
	let sat = F.grow.w; var c: vec3f; if (F.skin[0].w > 0.0) { c = themed(raw, v.h, slope, z); } else { c = tint(raw, v.h, z, slope); }
	if (F.skin[1].w > 0.0) { let dh = length(vec2f(dpdx(v.h), dpdy(v.h))); c = mix(c, F.skin[3].rgb, contours(raw, v.h, dh, z) * F.skin[1].w * (1.0 - sat)); }
	if (sat > 0.0) { c = mix(c, satellite(raw, textureSample(photo, smp, v.uv), textureSampleLevel(photo, smp, v.uv, 4.0), v.h, slope * steep(z) * 0.5, v.p), sat); }
	let data = textureSample(over, smp, v.uv) * F.veil.z; c = c * (1.0 - data.a) + data.rgb;   // 陰影は、塗りの下に透けて見える
	c = mood(c, v.p);
	let k = dusk(v.p);
	if (k > 0.0) {
		var glow = vec3f(0.0);
		if (F.more.w > 0.0) {   // 灯の絵は、消える zoom より寄った所では読まない
			let lamps = textureSampleLevel(lampMap, lampSmp, world(v.p), 0.0).rgb;
			glow = pow(lamps, vec3f(1.5)) * mix(vec3f(1.7, 1.35, 0.85), vec3f(2.8, 2.3, 1.6), sat) * F.more.w;
		}
		glow += vec3f(0.32, 0.24, 0.13) * clamp((c.r - c.b) * 4.0, 0.0, 1.0) * clamp((1.0 - ink.a) * 6.0 - 0.5, 0.0, 1.0);   // 絵に描き込んだ道（透け具合が印。ground.ts）も、線の道と同じく街灯に照らす
		c = mix(c, dim(c) + glow, k);
	}
	return vec4f(haze(c, v.p), 1.0);
}
`;
/** 画素を捨てる地面（discard は、書いてあるだけで GPU の隠面消去を止める＝要る時だけ使う）：平らな世界地図の左右の端の外と、溶けて替わる途中。
 *  溶ける途中：画素を間引く。現れる側と消える側で同じ模様を使う＝合わせると隙間も重なりも無い（間引いた画素には、下敷きが出る） */
export const GROUND_MELT = GROUND.replace("/*TORN*/", "if (abs(v.lon) > 3.1415927) { discard; }").replace(
	"/*MELT*/",
	"let grain = fract(52.9829189 * fract(dot(floor(v.pos.xy), vec2f(0.06711056, 0.00583715)))); let gone = select((grain + v.fade) < 0.0, (grain - v.fade) >= 0.0, v.fade > 0.0); if (gone) { discard; }",
);
/** 道：線分 1 本を、地面に寝かせた両端の丸い帯で描く。番号 k＝種類 ×2（縁なら ＋1）＝instance の頭に積む */
export const ROAD =
	COMMON +
	byRoad("f32", "width", (r) => steps(r.width)) +
	byRoad("f32", "extra", (r) => (r.casing ? steps(r.casing.add) : "0.0")) +
	byRoad("f32", "begin", (r) => r.from.toFixed(1)) +
	byRoad("f32", "ends", (r) => (r.to ?? 99).toFixed(1)) +
	byRoad("f32", "soft", (r) => (r.soft ?? 1).toFixed(1)) +
	byRoad("f32", "edged", (r) => (r.casing?.from ?? 99).toFixed(1)) +
	byRoad("vec3f", "fill", (r) => color(r.color)) +
	byRoad("vec3f", "edge", (r) => color(r.casing?.color ?? r.color)) +
	/* wgsl */ `
struct Kind { id: vec4u, /** w＝1 なら、この色で（配色テーマ） */ color: vec4f };
@group(1) @binding(0) var<uniform> KIND: Kind;   // id.x＝道の種類・y＝縁なら 1
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) @interpolate(flat) size: vec2f, @location(3) @interpolate(flat) run: vec4f, @location(4) lon: f32, @location(6) fade: f32 };
fn bore(up: vec3f) -> f32 { return smoothstep(${TUNNEL.steep[0].toFixed(2)}, ${TUNNEL.steep[1].toFixed(2)}, -dot(F.fwd.xyz, up)); }   // 地中のトンネルの濃さ（tunnel.ts の boreFade）
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) a0: vec3f, @location(1) b0: vec3f, @location(2) run: vec4f, @location(3) offset: vec4f, @location(4) up0: vec4f) -> V {   // up0.w＝0 なら、手前の道は地面の絵に描き込んである
	let K = KIND.id; let ca = chart(a0 + offset.xyz, offset.xyz, offset.w > 2.0); let cb = chart(b0 + offset.xyz, offset.xyz, offset.w > 2.0); let a = ca.xyz; let b = cb.xyz; let up = normalize(mix(up0.xyz, -F.fwd.xyz, F.chart.w)); let ab = b - a; let len = max(length(ab), 1e-4); let dir = ab / len; let side = normalize(cross(up, dir));
	let q = vec2f(f32(i & 1u), f32(i >> 1u)); let end = select(a, b, q.x > 0.5);
	let far = away(end); let z = F.more.x - log2(far) - F.over.w * log2(max(far / (1.3 * F.chart.z), 1.0)); let px = far / F.more.y;   // px＝この場所の 1 画素（CSS）の m
	var w = width(K.x, z) * smoothstep(begin(K.x, z) - soft(K.x, z), begin(K.x, z), z) * (1.0 - smoothstep(ends(K.x, z), ends(K.x, z) + 1.0, z));
	if (K.y == 1u) { w = select(0.0, (w + extra(K.x, z)) * smoothstep(edged(K.x, z), edged(K.x, z) + 0.5, z), run.y < 0.5); }
	if (run.y > 0.5 && z < ${TUNNEL.from}.0) { w = 0.0; }
	let sunk = run.y >= 2.0; let clear = select(1.0, bore(up), sunk); if (clear <= 0.0) { w = 0.0; }
	let flatness = max(abs(dot(normalize(end), up)), 0.08); let off = far / F.chart.z;   // off＝注視点までの何倍の遠さか
	var fade = mix(smoothstep(1.05, 1.3, off), 1.0, max(up0.w, f32(sunk)));
	// 傾けた画面の遠く：横へ走る線だけが薄くなり、奥へ向かう部分が切れ端に見える＝奥行きで縮んだ太さで、向きに関係なく同じだけ薄くして消す
	if (F.over.w > 0.0 && F.chart.w <= 0.0) { fade *= mix(1.0, smoothstep(0.05, 0.45, w * flatness), smoothstep(1.3, 2.0, off)) * (1.0 - smoothstep(2.2, 2.8, off)); }
	if (fade <= 0.004) { w = 0.0; }
	let hw = w * 0.5 * px; let pad = hw + 1.0 * px / flatness;
	let across = (q.y * 2.0 - 1.0) * pad; let turn = select(run.z, run.w, q.x > 0.5); let sign = q.x * 2.0 - 1.0;
	let out = select(-sign * turn * across, sign * pad, turn >= ${ROUND}.0);   // 端：丸いなら余らせ、継ぎ目なら斜めに突き合わせる
	let p = end + dir * out + side * across;
	var pos = F.clip * vec4f(p, 1.0); pos.z *= 1.0015 * sink();   // 少しだけ手前へ＝斜面で帯の端が地面に潜らない
	if (sunk) { pos.z /= 1.0 - min(((run.y - 2.0) * 2.0 + 3.0) / far, 0.9); }   // 地中：上に載る地面だけを透かす＝その上の建物には隠れる
	if (w <= 0.01) { pos = vec4f(2.0, 2.0, 2.0, 1.0); }
	return V(pos, vec2f(q.x * len + out, across), select(p, mix(a0, b0, q.x) + offset.xyz, F.chart.w > 0.0), vec2f(hw, len), vec4f(run.x, select(run.y, 2.0 + clear, sunk), run.zw), mix(ca.w, cb.w, q.x), fade);   // 昼夜は、地球の上の場所で決まる
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let ux = vec2f(dpdx(v.uv.x), dpdy(v.uv.x)); let vx = vec2f(dpdx(v.uv.y), dpdy(v.uv.y));
	let q = vec2f(select(0.0, min(v.uv.x, 0.0), v.run.z >= ${ROUND}.0) + select(0.0, max(v.uv.x - v.size.y, 0.0), v.run.w >= ${ROUND}.0), v.uv.y); let d = length(q);
	let g = select(vec2f(0.0, 1.0), q / d, d > 1e-6); let step = max(length(ux * g.x + vx * g.y), 1e-6);   // 縁の向きに 1 画素（端末）進むと何 m か
	var cover = clamp(0.5 - (d - v.size.x) / step, 0.0, 1.0) * min(1.0, 2.0 * v.size.x / max(length(vx), 1e-6));
	cover *= v.fade;
	let K = KIND.id; var c = mix(select(fill(K.x, 0.0), edge(K.x, 0.0), K.y == 1u), KIND.color.rgb, KIND.color.w);
	if (v.run.y > 0.5) {   // トンネル＝薄い点線
		let period = ${(TUNNEL.on + TUNNEL.off).toFixed(2)} * 2.0 * v.size.x; let t = abs(fract((v.run.x + clamp(v.uv.x, 0.0, v.size.y)) / period) - 0.5) * period;
		if (v.run.y >= 2.0) { cover *= v.run.y - 2.0; }
		cover *= ${TUNNEL.strength} * clamp(0.5 - (t - ${(TUNNEL.on / 2).toFixed(2)} * 2.0 * v.size.x) / max(length(ux), 1e-6), 0.0, 1.0);
	}
	let sat = F.grow.w;   // 衛星の絵の上：国境は明るい線・川は絵に写っている
	if (K.x == 0u) { cover *= 1.0 - sat; } else if (K.x < 3u) { cover *= 1.0 - 0.5 * sat; c = mix(c, ${color(SATELLITE.line)}, sat); } else if (K.x < ${ROADS.findIndex((r) => r.kinds[0] === "path")}u) { c = mix(c, ${color(SATELLITE.line)}, sat); }
	c = mood(c, v.p); c = mix(c, dim(c) + vec3f(0.32, 0.24, 0.13) * clamp((c.r - c.b) * 4.0, 0.0, 1.0), dusk(v.p) * select(1.0, 1.0 - 0.3 * sat, K.x > 0u && K.x < 3u));   // 夜の道は、街灯に照らされた落ち着いた茶。衛星の絵の国境は、夜も読める明るさを残す
	return vec4f(haze(c, v.p), select(cover, 0.0, abs(v.lon) > 3.1415927));   // 捨てずに透かす＝discard は GPU の隠面消去を止める
}
`;
/** 影の絵を読む：1＝日なた・0＝影。手前の範囲の縁から遠くの 1 枚へ移り、その外は日なた */
const SUNLIT = /* wgsl */ `
@group(0) @binding(4) var sunMap: texture_depth_2d_array;   // 0＝手前・1＝遠く
@group(0) @binding(5) var sunSmp: sampler_comparison;
fn shaded(q: vec3f, k: i32) -> f32 {   // 4 点（それぞれ 2×2 のならし）。動いている間は 1 点
	let uv = vec2f(q.x, -q.y) * 0.5 + 0.5; if (F.shade.w < 0.5) { return textureSampleCompareLevel(sunMap, sunSmp, uv, k, q.z); }
	let e = 1.0 / f32(textureDimensions(sunMap).y); var s = 0.0;
	for (var i = 0; i < 4; i++) { let o = (vec2f(f32(i & 1), f32(i >> 1)) - 0.5) * 1.5 * e; s += textureSampleCompareLevel(sunMap, sunSmp, uv + o, k, q.z); }
	return s * 0.25;
}
// 力のある端末の影：太陽の見かけの大きさの分だけ、影を落とす物から離れるほど縁がやわらかい（根元はくっきり・高い棟の先はぼける）。
// 影の絵を円の中で BLOCK 点読んで落とす物までの距離を知り、その距離で決まる円の中を SOFT 点ならす。円の中の点は、面の傾きの分だけ奥行きをずらす＝自分の面に縞が出ない
fn disk(i: i32, n: f32) -> vec2f { let a = f32(i) * 2.3999632; return vec2f(cos(a), sin(a)) * sqrt((f32(i) + 0.5) / n); }
fn soft(q: vec3f, k: i32, n: vec3f) -> f32 {
	let size = f32(textureDimensions(sunMap).y); let uv = vec2f(q.x, -q.y) * 0.5 + 0.5; let px = 1.0 / size;
	var m = vec2f(length(F.sunX.xyz), length(F.sunY.xyz)); let z = length(F.sunZ.xyz);   // 1 m が、絵の幅の半分・奥行きのどれだけか
	let d = max(-dot(n, F.sunZ.xyz) / z, 0.1); let lean = vec2f(dot(n, F.sunX.xyz) / m.x, dot(n, F.sunY.xyz) / m.y) / d * z;   // 面の上を右・上へ 1 m → 奥行き
	if (k == 1) { m *= F.sunFar.xy; }
	m *= 0.5; let slope = vec2f(lean.x, -lean.y) / m;   // uv の差 → 奥行き
	let most = ${SHADOW.blur.toFixed(1)} * px; var sum = 0.0; var hit = 0.0;
	for (var i = 0; i < ${SHADOW.block}; i++) {
		let o = disk(i, ${SHADOW.block}.0) * (most + px); let t = textureLoad(sunMap, clamp(vec2i((uv + o) * size), vec2i(0), vec2i(i32(size) - 1)), k, 0); let at = q.z + dot(o, slope);
		if (t < at) { sum += at - t; hit += 1.0; }
	}
	if (hit == 0.0) { return 1.0; }
	if (hit == ${SHADOW.block}.0) { return 0.0; }
	let r = clamp(sum / hit / z * ${Math.tan((SHADOW.disc * Math.PI) / 180).toFixed(5)} * m, vec2f(2.2 * px), vec2f(most)); var s = 0.0;
	for (var i = 0; i < ${SHADOW.soft}; i++) { let o = disk(i, ${SHADOW.soft}.0) * r; s += textureSampleCompareLevel(sunMap, sunSmp, uv + o, k, q.z + dot(o, slope)); }
	return s / ${SHADOW.soft}.0;
}
fn cover(q: vec3f, k: i32, p: vec3f, n: vec3f) -> f32 { if (F.shade.w < 1.5) { return shaded(q, k); } return soft(q, k, select(normalize(p + F.home.xyz), n, dot(n, n) > 0.0)); }
// n＝面の向き：影の絵の粗さの分だけ面から浮かせて読む＝自分の面に縞が出ない（地面は影を落とさないので 0）
fn sunlit(p: vec3f, n: vec3f) -> f32 {
	let a = vec4f(p + n * F.shade.y, 1.0); let q = vec3f(dot(F.sunX, a), dot(F.sunY, a), dot(F.sunZ, a)); let edge = max(abs(q.x), abs(q.y));
	if (edge < 0.95) { return cover(q, 0, p, n); }
	var far = 1.0;
	if (F.sunFar.x > 0.0) { let b = vec4f(p + n * F.shade.z, 1.0); let t = vec3f(vec2f(dot(F.sunX, b), dot(F.sunY, b)) * F.sunFar.xy + F.sunFar.zw, dot(F.sunZ, b)); let rim = max(abs(t.x), abs(t.y)); if (rim < 1.0) { far = mix(cover(t, 1, p, n), 1.0, smoothstep(0.85, 1.0, rim)); } }
	if (edge >= 1.0) { return far; }
	return mix(cover(q, 0, p, n), far, (edge - 0.95) * 20.0);
}
@group(0) @binding(7) var ridgeMap: texture_2d_array<f32>;   // 0＝手前・1＝遠く。x＝影の高さ − 地面・y＝地面（m）
fn crest(q: vec2f, k: i32, h: f32, soft: f32) -> f32 { let t = textureSampleLevel(ridgeMap, lampSmp, q * 0.5 + 0.5, k, 0.0).xy; return 1.0 - smoothstep(-soft, soft, t.x - max(h - t.y, 0.0)); }
// 山の影：1＝日なた・0＝影。tall＝地面より高い所かもしれない（建物）
fn ridge(p: vec3f, tall: bool) -> f32 {
	if (F.ridge.x <= 0.0) { return 1.0; }
	let a = vec4f(p, 1.0); let q = vec2f(dot(F.ridgeX, a), dot(F.ridgeY, a)); let edge = max(abs(q.x), abs(q.y)); let r = q * F.ridge.z;
	let h = select(-1e5, dot(F.ridgeU, a) + dot(r, r) / (2.0 * RADIUS), tall); var s = 1.0;
	if (edge < 1.0) { s = crest(q, 0, h, F.ridge.w); }
	if (edge > 0.9) { let t = q * F.ridge.y; let rim = max(abs(t.x), abs(t.y)); s = mix(s, mix(crest(t, 1, h, F.ridge.w / F.ridge.y), 1.0, smoothstep(0.85, 1.0, rim)), smoothstep(0.9, 1.0, edge)); }
	return mix(1.0, s, F.ridge.x);
}
fn lit(p: vec3f, n: vec3f) -> f32 { var s = ridge(p, dot(n, n) > 0.0); if (F.shade.x > 0.0 && s > 0.0) { s = min(s, sunlit(p, n)); } return s; }
// 建物の面に当たる光。背を向けた面はもともと暗い＝読まない
fn beam(p: vec3f, n: vec3f) -> f32 { let d = max(dot(n, F.sun.xyz), 0.0); if (d <= 0.0) { return d; } return d * lit(p, n); }
`;
/** 地面の影：地面と道を描き終えた上に、地面の網をもう 1 度、影の色で重ねる＝道の描き方は影を知らず、読むのも 1 画素に 1 度で済む */
export const GROUND_SHADOW =
	COMMON +
	SUNLIT +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f };
@vertex fn vs(@location(0) a: vec3f, @location(2) offset: vec4f) -> V { let p = a + offset.xyz; var pos = F.clip * vec4f(p, 1.0); pos.z *= 1.00002; return V(pos, p); }
@fragment fn fs(v: V) -> @location(0) vec4f {
	let clear = 1.0 - F.tone.w * smoothstep(0.25, 1.0, length(v.p) / F.fwd.w);   // 霞の中では薄い
	return vec4f(mix(vec3f(1.0), mix(shadeTone(height(v.p)), vec3f(1.0), lit(v.p, vec3f(0.0))), clear), 1.0);   // 描いてある色に掛ける
}
`;
/** 建物の伸び（描く時と影で同じ）。grown＝届いてからの伸び 0〜1 */
const RISEN = /* wgsl */ `
fn risen(tall: f32, grown: f32) -> f32 {
	let least = abs(F.sun.w);   // 今の zoom で立つ棟の高さの下限（style.ts の standing。負＝足形は出さない）
	return select(smoothstep(least * 0.8, least, tall), 1.0, least <= 0.0) * grown;
}
`;
export const BUILDING =
	COMMON +
	SUNLIT +
	RISEN +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) h: f32, @location(2) q: vec3f };   // q＝タイルの中心からの差（窓の格子を、建物に貼り付ける）
// 夜の窓明かり（V2 の cityWin と同じ）：幅 3.4 m × 階 3.6 m の格子に窓を置き、点く・点かないと色を 1 つずつ決める。高い所ほど多く点き、白い灯りが混じる。日の入りの頃から点き始め、夜が更けると 1 つずつ消える（消える順は one の大きい窓から＝窓ごとに決まっていて、ちらつかない）。格子が 1〜3 画素を切る遠くは、平均の明るさへ溶かす
fn dice(c: vec3i) -> f32 { var h = (bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u); h = (h ^ (h >> 16u)) * 0x7feb352du; h = (h ^ (h >> 15u)) * 0x846ca68bu; h = h ^ (h >> 16u); return f32(h >> 8u) / 16777216.0; }
fn windows(n: vec3f, v: V, qx: vec3f, qy: vec3f, hx: f32, hy: f32) -> vec4f {
	let k = F.skin[6].w * F.light.w * (1.0 - smoothstep(-0.139, 0.035, height(v.p))); let up = normalize(v.p + F.home.xyz); if (k <= 0.0 || abs(dot(n, up)) > 0.35) { return vec4f(0.0); }
	let t = normalize(cross(up, n)); let size = vec2f(3.4, 3.6); let uv = vec2f(dot(v.q, t), v.h) / size; let w = max(vec2f(length(vec2f(dot(qx, t), dot(qy, t))), length(vec2f(hx, hy))) / size, vec2f(1e-4));
	let cell = vec2i(floor(uv)); let f = fract(uv); let wall = i32(floor(dot(v.q, n) * 0.5)); let one = dice(vec3i(cell, wall)); let two = dice(vec3i(cell.x + 7919, cell.y - 104729, wall + 31));
	let tall = smoothstep(25.0, 90.0, v.h); let rate = mix(0.28, 0.5, tall) * F.over.y; let x = smoothstep(0.10 - w.x, 0.10 + w.x, f.x) * (1.0 - smoothstep(0.90 - w.x, 0.90 + w.x, f.x)); let y = smoothstep(0.28 - w.y, 0.28 + w.y, f.y) * (1.0 - smoothstep(0.73 - w.y, 0.73 + w.y, f.y));
	let near = mix(vec3f(1.0, 0.70, 0.36), vec3f(0.90, 0.94, 1.0), step(mix(0.85, 0.55, tall), two)) * (0.75 + 0.25 * fract(two * 7.0)); let far = smoothstep(0.35, 0.9, max(w.x, w.y));
	return vec4f(mix(near, vec3f(0.95, 0.70, 0.40) * (0.35 + 0.65 * dice(vec3i(cell >> vec2u(2u), wall + 97))), far), clamp(mix(select(0.0, 1.0, one < rate) * x * y, rate * 1.1, far) * k, 0.0, 1.0));
}
@vertex fn vs(@location(0) a: vec4f, @location(1) offset: vec3f, @location(2) up: vec4f, @location(3) tall: f32) -> V {   // up.w＝届いてからの伸び 0〜1
	let rise = risen(tall, up.w);
	// 立つ前は地面に敷いた足形。地面の格子は段ごとに少しずつ高さが違うので、足形は数 m 手前にある物として比べる＝地面と出たり消えたりしない
	let p = a.xyz + offset - up.xyz * a.w * (1.0 - rise); var pos = F.clip * vec4f(p, 1.0);
	if (F.sun.w < 0.0 && tall <= -0.8 * F.sun.w) { return V(vec4f(2.0, 2.0, 2.0, 1.0), p, 0.0, a.xyz); }   // 引いた所では、立たない棟の足形は出さない
	let lift = min(${BUILDINGS.lift}.0 * (1.0 - rise) / max(-dot(normalize(p), up.xyz), 0.1), pos.w * 0.5); pos.z *= pos.w / (pos.w - lift);
	return V(pos, p, a.w, a.xyz);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let qx = dpdx(v.q); let qy = dpdy(v.q); let hx = dpdx(v.h); let hy = dpdy(v.h);
	var n = normalize(cross(dpdx(v.p), dpdy(v.p))); n = select(n, -n, dot(n, v.p) > 0.0);   // 面の向き＝隣の画素との差から（法線を持たない）
	let roof = max(dot(n, F.eye.xyz), 0.0);
	let light = lamp(0.70 + 0.08 * roof + 0.05 * dot(n, normalize(cross(F.eye.xyz, F.sun.xyz))), 0.30 * beam(v.p, n), v.p);   // 最後の項＝陰の 2 面を見分ける
	let foot = mix(0.86, 1.0, smoothstep(0.0, 14.0, v.h + 60.0 * step(0.9, roof)));   // 壁の根元を少し暗く
	let c = F.tone.rgb * light * foot; let lit = vec3f(0.13, 0.085, 0.035) * (1.0 - smoothstep(0.0, 16.0, v.h)) * (1.0 - roof);   // 夜は、壁の根元に街灯が当たる
	var wall = mix(c, dim(c) + lit, dusk(v.p)); if (F.skin[6].w > 0.0) { let g = windows(n, v, qx, qy, hx, hy); wall = mix(wall, g.rgb, g.a); }
	return vec4f(haze(wall, v.p), 1.0);
}
`;
/** 選んだ建物：色だけが違う。夜も色が分かるよう、暗さは半分 */
export const BUILDING_CHOSEN = BUILDING.replace("F.tone.rgb", color(CHOSEN)).replace("dusk(v.p))", "0.5 * dusk(v.p))");
/** 建物の細かい形（GLB）：絵と法線を持つ。光は建物と同じ。place.w＝選んだ印 */
/** 四元数で回す。長さの 2 乗が倍率 */
export const TURNED = /* wgsl */ `fn turned(q: vec4f, v: vec3f) -> vec3f { return 2.0 * dot(q.xyz, v) * q.xyz + (q.w * q.w - dot(q.xyz, q.xyz)) * v + 2.0 * q.w * cross(q.xyz, v); }`;
export const MODEL =
	COMMON +
	SUNLIT +
	/* wgsl */ `
@group(1) @binding(0) var map: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
${TURNED}
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) color: vec4f, @location(4) @interpolate(flat) chosen: f32 };
@vertex fn vs(@location(0) a: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) color: vec4f, @location(4) place: vec4f, @location(5) turn: vec4f) -> V { let p = turned(turn, a) + place.xyz; return V(F.clip * vec4f(p, 1.0), p, turned(turn, n), uv, color, place.w); }
@fragment fn fs(v: V) -> @location(0) vec4f {
	let t = textureSample(map, smp, v.uv) * v.color; if (t.a < 0.5) { discard; } if (beneath(v.p)) { discard; }
	var n = normalize(v.n); n = select(n, -n, dot(n, v.p) > 0.0);
	let light = lamp(0.72 + 0.08 * max(dot(n, F.eye.xyz), 0.0), 0.32 * beam(v.p, n), v.p);
	let c = mix(t.rgb, ${color(CHOSEN)}, 0.6 * v.chosen) * light;
	return vec4f(haze(mix(c, dim(c), dusk(v.p) * (1.0 - 0.5 * v.chosen)), v.p), 1.0);
}
`;
/** 型の向きと置き場所（描く時と影で同じ）。x, y＝型の x・y の向き */
const PLANTED = /* wgsl */ `
struct Planted { p: vec3f, x: vec3f, y: vec3f };
fn planted(a: vec3f, foot: vec3f, size: vec3f, tree: bool, up: vec4f) -> Planted {
	let e = normalize(vec3f(-up.y, up.x, 0.0)); let north = cross(up.xyz, e); let c = cos(size.z); let s = sin(size.z);
	let grow = up.w * select(F.grow.y, F.grow.x, tree); let x = e * c + north * s; let y = north * c - e * s;
	let wide = size.x * size.y * select(1.0, grow, tree);   // 木は全体が育つ。鉄塔は高さだけ＝真上からは平面図の形
	return Planted(foot + (x * a.x + y * a.y) * wide + up.xyz * a.z * size.x * max(grow, 0.02), x, y);
}
`;
/** 影の絵：太陽から見た奥行きだけを描く。K.x＝0 なら手前・1 なら遠くの 1 枚 */
const CAST =
	COMMON +
	/* wgsl */ `
@group(1) @binding(0) var<uniform> K: vec4u;
fn toSun(p: vec3f) -> vec4f { let a = vec4f(p, 1.0); let q = vec2f(dot(F.sunX, a), dot(F.sunY, a)); return vec4f(select(q, q * F.sunFar.xy + F.sunFar.zw, K.x == 1u), dot(F.sunZ, a), 1.0); }
`;
export const CAST_BUILDING =
	CAST +
	RISEN +
	/* wgsl */ `@vertex fn vs(@location(0) a: vec4f, @location(1) offset: vec3f, @location(2) up: vec4f, @location(3) tall: f32) -> @builtin(position) vec4f { return toSun(a.xyz + offset - up.xyz * a.w * (1.0 - risen(tall, up.w))); }`;
export const CAST_MODEL =
	CAST +
	TURNED +
	/* wgsl */ `@vertex fn vs(@location(0) a: vec3f, @location(4) place: vec4f, @location(5) turn: vec4f) -> @builtin(position) vec4f { return toSun(turned(turn, a) + place.xyz); }`;
export const CAST_PROP =
	CAST +
	PLANTED +
	/* wgsl */ `@vertex fn vs(@location(0) a: vec3f, @location(2) foot: vec3f, @location(3) size: vec3f, @location(4) color: vec4f, @location(5) offset: vec3f, @location(6) up: vec4f) -> @builtin(position) vec4f { return toSun(planted(a, foot + offset, size, color.a > 0.5, up).p); }`;
/** 木と鉄塔：型（高さ 1）を、1 本ごとの足元・高さ・向きへ写す */
export const PROP =
	COMMON +
	PLANTED +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) color: vec4f };
@vertex fn vs(@location(0) a: vec3f, @location(1) n: vec3f, @location(2) foot: vec3f, @location(3) size: vec3f, @location(4) color: vec4f, @location(5) offset: vec3f, @location(6) up: vec4f) -> V {
	let tree = color.a > 0.5; let at = planted(a, foot + offset, size, tree, up); let p = at.p;
	var pos = F.clip * vec4f(p, 1.0); pos.z *= select(flat_front(), 0.99, tree);   // 木は 1% 奥として比べる＝樹冠が壁にめり込む所は建物が前
	return V(pos, p, at.x * n.x + at.y * n.y + up.xyz * n.z, color);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let n = normalize(v.n); let light = 0.93 + 0.09 * dot(n, F.sun.xyz) + 0.04 * dot(n, F.eye.xyz);
	let c = mood(v.color.rgb * F.skin[6].rgb * light, v.p); return vec4f(haze(mix(c, dim(c), dusk(v.p)), v.p), 1.0);
}
`;
/** 点群：1 点を、画面に向いた円にする。大きさは点の間が埋まるくらい（半径 1〜4 px）。地面より僅かに手前 */
export const POINT =
	COMMON +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) @interpolate(flat) color: vec3f, @location(1) at: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) a: vec3f, @location(1) color: vec4f, @location(2) place: vec4f) -> V {
	let p = a + place.xyz; var pos = F.clip * vec4f(p, 1.0); if (beneath(p)) { return V(vec4f(2.0, 2.0, 2.0, 1.0), vec3f(0.0), vec2f(0.0)); } let at = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0;
	let r = clamp(0.6 * place.w * F.more.y / length(p), 1.0, 4.0); pos = vec4f(pos.xy + at * r * pos.w / (vec2f(F.right.w, F.up.w) * F.more.y), pos.z * (1.002 + 0.5 / max(pos.w, 1.0)), pos.w);
	let c = mood(color.rgb, p); return V(pos, haze(mix(c, dim(c), dusk(p)), p), at);
}
@fragment fn fs(v: V) -> @location(0) vec4f { if (dot(v.at, v.at) > 1.0) { discard; } return vec4f(v.color, 1.0); }
`;
/** 電線：1 節を、画面の上で太さの決まった帯にする */
export const WIRE =
	COMMON +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) @interpolate(linear) d: f32, @location(1) p: vec3f };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) a0: vec4f, @location(1) b0: vec4f, @location(2) offset: vec3f, @location(3) up: vec4f) -> V {
	var a = a0.xyz + offset - up.xyz * a0.w * (1.0 - F.grow.y); var b = b0.xyz + offset - up.xyz * b0.w * (1.0 - F.grow.y);
	let da = dot(a, F.fwd.xyz); let db = dot(b, F.fwd.xyz); let near = 1.0;   // 目の後ろの分を切る
	if (max(da, db) <= near) { return V(vec4f(2.0, 2.0, 2.0, 1.0), 0.0, a); }
	if (da < near) { a = mix(a, b, (near - da) / (db - da)); } else if (db < near) { b = mix(b, a, (near - db) / (da - db)); }
	let ca = F.clip * vec4f(a, 1.0); let cb = F.clip * vec4f(b, 1.0); let half = vec2f(F.right.w, F.up.w) * F.more.y;   // half＝画面の半分（CSS px）
	let v = (cb.xy / cb.w - ca.xy / ca.w) * half; let dir = v / max(length(v), 1e-6); let end = i > 1u; let w = ${(WIRES.width / 2 + 1).toFixed(2)} * (f32(i & 1u) * 2.0 - 1.0);
	var pos = select(ca, cb, end); pos = vec4f(pos.xy + vec2f(-dir.y, dir.x) * w / half * pos.w, pos.z * flat_front(), pos.w);
	return V(pos, w, select(a, b, end));
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let gap = ${WIRES.gap}.0 * F.more.y / length(v.p);   // 電線どうしの間（CSS px）
	let cover = clamp((${(WIRES.width / 2).toFixed(2)} - abs(v.d)) / max(fwidth(v.d), 1e-6) + 0.5, 0.0, 1.0);
	let c = mood(${color(WIRES.wire)}, v.p); return vec4f(haze(mix(c, dim(c), dusk(v.p)), v.p), cover * F.grow.z * smoothstep(${WIRES.fade[0]}, ${WIRES.fade[1]}.0, gap));
}
`;
export const SKY =
	COMMON +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0; return V(vec4f(q, 0.0, 1.0), q); }
@fragment fn fs(v: V) -> @location(0) vec4f { let d = normalize(F.fwd.xyz + F.right.xyz * F.right.w * v.q.x + F.up.xyz * F.up.w * v.q.y); /*LOW*/ return vec4f(sky(d), 1.0); }
`;
/** 切り抜いた地図の背景：地平線より下も、地平線と同じ色で続ける（いつもは地面に隠れて見えない所） */
export const SKY_CUT = SKY.replace(
	"/*LOW*/ return vec4f(sky(d)",
	"let up = normalize(F.home.xyz); return vec4f(sky(normalize(d - up * min(dot(d, up), 0.0)))",
);
/** 寄った地図の雲：地面から一定の高さの殻と視線の交わる所を、画素ごとに解く（網は要らない）。上からは地図を覆い、下からは空の雲になる。
 *  絵（weather.ts が読む本物の雲の濃さ）は 1 画素 約 8 km。寄っても塊に見えないよう、絵の雲の縁だけを、地球に貼り付いた細かい模様で崩す */
/** 経緯線：画素ごとに視線と楕円体の交わりの経緯度を解き、線までの距離を画素の数で測る（v2 の fsGrat と同じ線）。平らな世界地図では、図法を逆に解く。全部の上に重ねる */
export const GRATICULE =
	COMMON +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0; return V(vec4f(q, 1.0, 1.0), q); }
const DEG = 57.29577951; const FLAT = ${(1 / (1 - F)).toFixed(9)};
// 幅 every 度の格子の線の濃さ。g の上限は、極や継ぎ目で fw が大きくなり、線が面に化けるのを防ぐ
fn rule(a: f32, every: f32, fw: f32) -> f32 { let g = abs(fract(a / every + 0.5) - 0.5) * every; return (1.0 - smoothstep(0.25, 0.75, g / fw)) * (1.0 - smoothstep(0.8, 1.6, g)); }
@fragment fn fs(v: V) -> @location(0) vec4f {
	let s = v.q * vec2f(F.right.w, F.up.w); var ll: vec2f; var on: bool;
	if (F.chart.w > 0.5) {
		let to = s * F.chart.z / RADIUS + vec2f(0.0, F.chart.y); var l = to.y / E1; var k = E1;
		for (var i = 0; i < 6; i++) { let q = l * l; let q3 = q * q * q; k = E1 + 3.0 * E2 * q + q3 * (7.0 * E3 + 9.0 * E4 * q); l -= (l * (E1 + E2 * q + q3 * (E3 + E4 * q)) - to.y) / k; }
		let d = to.x * MM * k / max(cos(l), 1e-4); ll = vec2f(d + F.chart.x, asin(clamp(sin(l) / MM, -1.0, 1.0))) * DEG; on = abs(d) <= 3.1415927 && abs(l) <= 1.0471976;
	} else {
		let d = normalize(F.fwd.xyz + F.right.xyz * s.x + F.up.xyz * s.y); let o = F.home.xyz * vec3f(1.0, 1.0, FLAT); let e = d * vec3f(1.0, 1.0, FLAT);
		let a = dot(e, e); let b = dot(o, e); let l = length(o); let disc = b * b - a * (l - RADIUS) * (l + RADIUS); let t = (-b - sqrt(max(disc, 0.0))) / a;
		let n = normalize((F.home.xyz + d * t) * vec3f(1.0, 1.0, FLAT * FLAT)); ll = vec2f(atan2(n.y, n.x), asin(clamp(n.z, -1.0, 1.0))) * DEG; on = disc > 0.0 && t > 0.0;
	}
	let fw = max(fwidth(ll), vec2f(1e-6)); let mid = abs(ll.y) <= 80.0;
	let line = max(rule(ll.x, select(90.0, 10.0, mid), fw.x), select(0.0, rule(ll.y, 10.0, fw.y), mid));
	return vec4f(1.0, 1.0, 1.0, select(0.0, line * F.veil.w, on));
}
`;
export const MIP = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return V(vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0), q); }
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(src, smp, v.uv); }
`;

/** 天体の球：経緯度の網を頂点の番号から作る。instance＝中心・半径・3 つの軸・太陽の向き・色 */
export const BALL_CELLS = [96, 48] as const;
export const BALL =
	COMMON +
	/* wgsl */ `
@group(1) @binding(0) var smp: sampler;
@group(1) @binding(1) var day: texture_2d<f32>;
@group(1) @binding(2) var night: texture_2d<f32>;
@group(1) @binding(3) var clouds: texture_2d<f32>;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) n: vec3f, @location(2) p: vec3f, @location(3) @interpolate(flat) sun: vec4f, @location(4) @interpolate(flat) color: vec4f, @location(5) @interpolate(flat) even: f32 };
// sun.w＝1：自分で光る（太陽）・2：地球（夜の灯・雲・大気の縁）・3：地球で、雲は今の観測（冷たさの絵）。地球の color.r＝雲の濃さの倍率
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) c: vec4f, @location(1) x: vec4f, @location(2) y: vec4f, @location(3) z: vec4f, @location(4) sun: vec4f, @location(5) color: vec4f) -> V {
	let cell = i / 6u; let k = i % 6u; let q = vec2f(f32(cell % ${BALL_CELLS[0]}u) + select(0.0, 1.0, k == 1u || k == 3u || k == 4u), f32(cell / ${BALL_CELLS[0]}u) + select(0.0, 1.0, k == 2u || k == 4u || k == 5u)) / vec2f(${BALL_CELLS[0]}.0, ${BALL_CELLS[1]}.0);
	let lon = (q.x - 0.5) * 6.2831853; let lat = (0.5 - q.y) * 3.1415927; let o = vec3f(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat));
	let n = x.xyz * o.x + y.xyz * o.y + z.xyz * o.z; let p = c.xyz + (n - z.xyz * o.z * x.w) * c.w;   // x.w＝扁平率・y.w＝1 なら太陽光を切って一様に
	return V(F.clip * vec4f(p, 1.0), q, n, p, sun, color, y.w);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let n = normalize(v.n); let s = select(dot(n, v.sun.xyz), 1.0, v.even > 0.5); let face = max(dot(n, -normalize(v.p)), 0.0);
	let base = textureSample(day, smp, v.uv).rgb; let lamps = textureSample(night, smp, v.uv).rgb; let raw = textureSample(clouds, smp, v.uv).r; let cloud = select(raw, thickness(raw, v.uv.y), v.sun.w > 2.5) * v.color.r;
	if (v.sun.w > 1.5) {
		let lit = air(s); let veil = smoothstep(0.1, 0.95, cloud);   // 地球には空気が在る＝境は、月・惑星より柔らかい
		let shine = pow(max(dot(reflect(-v.sun.xyz, n), -normalize(v.p)), 0.0), 40.0) * smoothstep(0.02, 0.12, base.b - base.r) * (1.0 - veil);   // 海の照り返し
		var c = mix(base * 1.25 + vec3f(0.10, 0.09, 0.07) * shine, vec3f(1.0), veil * 0.92) * mix(vec3f(${LIGHT.night.toFixed(3)}), vec3f(1.0), lit);
		c += pow(lamps, vec3f(1.5)) * vec3f(2.8, 2.3, 1.6) * (1.0 - smoothstep(-0.15, 0.08, s)) * (1.0 - veil * 0.75);
		let rim = pow(1.0 - face, 3.0) * smoothstep(-0.25, 0.3, s);
		return vec4f(mix(c, vec3f(0.45, 0.66, 0.90), rim * 0.75), v.color.a);
	}
	let c = base * v.color.rgb;
	if (v.sun.w > 0.5) { return vec4f(c * mix(0.75, 1.25, sqrt(face)), v.color.a); }
	return vec4f(c * mix(${LIGHT.night.toFixed(3)}, 1.0, clamp(s * ${LIGHT.gain}, 0.0, 1.0)), v.color.a);
}
`;
/** 環：赤道の面の 4 角形に、半径で引いた帯の絵。x.w＝内の半径・y.w＝外の半径（赤道半径の倍率） */
export const RING =
	COMMON +
	/* wgsl */ `
@group(1) @binding(0) var smp: sampler;
@group(1) @binding(1) var band: texture_2d<f32>;
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) @interpolate(flat) edge: vec2f, @location(2) o: vec3f, @location(3) @interpolate(flat) sun: vec3f, @location(4) @interpolate(flat) even: f32 };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) c: vec4f, @location(1) x: vec4f, @location(2) y: vec4f, @location(3) z: vec4f, @location(4) sun: vec4f, @location(5) color: vec4f) -> V {
	let q = (vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0) * color.y; let o = x.xyz * q.x + y.xyz * q.y;
	return V(F.clip * vec4f(c.xyz + o * c.w, 1.0), q, color.xy, o, sun.xyz, y.w);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let r = length(v.q); let t = textureSample(band, smp, vec2f((r - v.edge.x) / (v.edge.y - v.edge.x), 0.5));
	if (r < v.edge.x || r > v.edge.y) { discard; }
	let b = dot(v.o, v.sun); let away = length(v.o - v.sun * b); let shadow = select(1.0, smoothstep(0.97, 1.02, away), b < 0.0 && v.even < 0.5);   // 土星の影：太陽光を切ったら、球と同じく落とさない
	return vec4f(t.rgb * (0.06 + 0.94 * shadow), t.a);
}
`;
/** 光の点（恒星・遠い天体・太陽の輝き）：空の奥（奥行き 0）に置く＝地面や球の後ろに隠れる */
export const DOT =
	COMMON +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f, @location(1) color: vec4f };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) dir: vec3f, @location(1) size: f32, @location(2) color: vec4f) -> V {
	let q = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0; let c = F.clip * vec4f(F.turn * dir, 0.0); let r = size * 2.0 / F.more.y;
	return V(vec4f(c.xy + q * r * vec2f(1.0 / F.right.w, 1.0 / F.up.w) * c.w, 0.0, c.w), q, vec4f(color.rgb, color.a * F.space.x));
}
@fragment fn fs(v: V) -> @location(0) vec4f { let d = dot(v.q, v.q); return vec4f(v.color.rgb, v.color.a * (exp(-d * 5.0) - 0.0067) * 1.25 * step(d, 1.0)); }
`;
/** 星座線：無限遠の線分 */
export const FIGURE =
	COMMON +
	/* wgsl */ `
@vertex fn vs(@location(0) dir: vec3f) -> @builtin(position) vec4f { return F.clip * vec4f(F.turn * dir, 0.0); }
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.44, 0.58, 0.90, 0.26 * F.space.x); }
`;
/** 軌道：天体を起点にした折れ線 */
export const ORBIT =
	COMMON +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) color: vec4f };
@vertex fn vs(@location(0) p: vec3f, @location(1) at: vec4f, @location(2) color: vec4f) -> V { return V(F.clip * vec4f(F.turn * p + at.xyz, 1.0), color); }
@fragment fn fs(v: V) -> @location(0) vec4f { return v.color; }
`;
/** 字の足元が隠れているか（sight.ts）。奥行きの値は near / 目からの奥行き */
export const SIGHT_TEST = (samples: 1 | 4): string => /* wgsl */ `
@group(0) @binding(0) var depth: ${samples > 1 ? "texture_depth_multisampled_2d" : "texture_depth_2d"};
@group(0) @binding(1) var<storage, read> asks: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> hidden: array<u32>;
@group(0) @binding(3) var<uniform> near: vec4f;
@compute @workgroup_size(64) fn cs(@builtin(global_invocation_id) id: vec3u) {
	if (id.x >= arrayLength(&asks)) { return; }
	let a = asks[id.x]; let d = textureLoad(depth, vec2i(a.xy * vec2f(textureDimensions(depth))), 0);
	hidden[id.x] = select(0u, 1u, d * a.z > near.x);
}
`;
