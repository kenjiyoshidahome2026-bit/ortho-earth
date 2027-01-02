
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
fn thickness(cold: f32, y: f32) -> f32 { return pow(clamp(cold * 127.5 / (70.0 - 81.0 * abs(0.5 - y)), 0.0, 1.0), 0.9) * 0.92; }
fn world(p: vec3f) -> vec2f { let g = normalize((p + F.home.xyz) * vec3f(1.0, 1.0, 1.0067)); return vec2f(atan2(g.y, g.x) / 6.2831853 + 0.5, 0.5 - asin(clamp(g.z, -1.0, 1.0)) / 3.1415927); }   // 測地緯度の向き
const R = 6371000.0; const RADIUS = 6378137.0; const MM = 0.86602540; const E1 = 1.340264; const E2 = -0.081106; const E3 = 0.000893; const E4 = 0.003796;
// 地形の奥行きを押し下げる倍率と、地平線の向こう（目から見て球に隠れる所）か：模型を地形の前に出す時だけ
fn sink() -> f32 { return select(1.0, 1e-6, F.over.x > 0.0); }
fn beneath(p: vec3f) -> bool {
	if (F.over.x <= 0.0) { return false; }
	let k = vec3f(1.0, 1.0, 1.0033641); let e = F.home.xyz * k / RADIUS; let q = p * k / RADIUS; let a = dot(q, q); let b = dot(e, q); let c = dot(e, e) - 1.0;
	return c > 1e-6 && -b > c && b * b > a * c;
}

fn daylight(s: f32) -> vec3f {
	let q = max(s, -0.25); let t = q * inverseSqrt(q * q + 0.014400);
	return exp((((((vec3f(7.5744, 6.8098, 6.7192) * t + vec3f(-8.5925, -7.7539, -7.3961)) * t + vec3f(1.6792, 2.1542, 2.4164)) * t + vec3f(0.0377, -0.3875, -0.5411)) * t + vec3f(3.8101, 3.5722, 2.9736)) * t + vec3f(-5.0625, -4.9746, -4.7765)));
}
fn air(s: f32) -> vec3f { let k = 0.120000 / daylight(s); return pow(1.0 + k * k, vec3f(-0.2)); }
fn beamOf(s: f32) -> vec3f { let q = clamp(s, 0.0, 1.0); return exp(-vec3f(0.0650, 0.1000, 0.2000) / (q + 0.50572 * pow(degrees(asin(q)) + 6.07995, -1.6364)) - vec3f(0.0370, 0.0270, 0.0030) * inverseSqrt(q * q + 0.007802)); }
fn emberOf(s: f32) -> vec3f { let q = clamp(s, 0.0, 1.0); return beamOf(s) * exp(-vec3f(0.0870, 0.1000, 0.1250) / (q + 0.50572 * pow(degrees(asin(q)) + 6.07995, -1.6364))); }
fn shadeTone(s: f32) -> vec3f { let q = max(s, 0.0); let k = vec3f(0.0058, 0.0066, 0.0078) + vec3f(0.0232, 0.0370, 0.0750) * q / (q + vec3f(0.1370, 0.1370, 0.2200)); return pow(k / (k + q * beamOf(q)), vec3f(0.14)); }
fn beamTone(s: f32) -> vec3f { return pow(beamOf(s) / (daylight(s) * vec3f(1.8497, 1.8176, 1.6676)), vec3f(0.55)); }
fn height(p: vec3f) -> f32 { return dot(normalize(p + F.home.xyz), F.light.xyz); }
// 太陽が見えている割合：影の絵が消える高さ（shadow.ts の sunStrength）と揃える
fn direct(s: f32) -> f32 { return mix(1.0, smoothstep(0.0052, 0.0872, s), F.light.w); }
// 朝夕の色が出ている割合：夜になりきれば無し（夜の色は dim が受け持つ）
fn awake(a: vec3f) -> f32 { return smoothstep(0.0, 0.2, a.g) * F.light.w; }
// 地面の光の色み（明るさは dusk が受け持つ）
fn mood(c: vec3f, p: vec3f) -> vec3f { if (F.light.w <= 0.0) { return c; } let a = air(height(p)); return c * mix(vec3f(1.0), a / max(a.g, 1e-3), awake(a)); }
// 立っている物の色の倍率：soft＝どの面にも当たる光（空と、まわりの地面から）・sun＝太陽を向いた面の光
fn lamp(soft: f32, sun: f32, p: vec3f) -> vec3f {
	if (F.light.w <= 0.0) { return vec3f(soft + sun); }
	let s = height(p); let a = air(s); let w = awake(a); let tint = a / max(a.g, 1e-3);
	return mix(vec3f(soft + sun), tint * (soft * shadeTone(s) / vec3f(0.6507, 0.6895, 0.7497) + sun * direct(s) * beamTone(s)), w);
}
// 空の色：視線がいちばん地面に近づく所の高さで決まる。宇宙から見れば縁の青い光、地上から見れば地平線の白い空
fn sky(d: vec3f) -> vec3f { return heaven(d) * mix(vec3f(1.0), F.skin[5].rgb, F.space.y); }
fn heaven(d: vec3f) -> vec3f {
	let b = dot(F.eye.xyz, d); let r = 1.0 + F.eye.w / R;
	let far = mix(mix(vec3f(0.031, 0.043, 0.086), vec3f(0.008, 0.010, 0.020), F.space.x), vec3f(0.1647, 0.1922, 0.2392), F.chart.w);
	if (F.space.y <= 0.0) { return far; }
	let low = select(r * length(cross(F.eye.xyz, d)) - 1.0, F.eye.w / R + b * 0.02, b > 0.0);
	let h = max(low, 0.0);
	let day = mix(1.0, smoothstep(mix(-0.2, -0.25, F.space.z), mix(0.05, 0.25, F.space.z), dot(normalize(F.eye.xyz * r + d * max(-b * r, 0.0)), F.light.xyz)), F.light.w) * F.space.y;
	let blue = exp(-h / 0.016) * day; let white = exp(-h / 0.0032) * day;
	let c = mix(mix(far, vec3f(0.45, 0.66, 0.90), blue), vec3f(0.90, 0.94, 0.97), white * 0.8);
	// 朝焼け・夕焼け：太陽の側の低い空ほど濃い。色は、空気とちりの中を長く通って残った直射光の色で、地平線と太陽に近いほど赤い。地上から見る時だけ
	let s = dot(F.eye.xyz, F.light.xyz); let left = pow(emberOf(s), vec3f(0.45)); let glow = left / left.r;
	let w = F.light.w * (1.0 - glow.b) * smoothstep(-0.20, -0.02, s) * F.space.y * (1.0 - F.space.z) * (1.0 - smoothstep(0.003, 0.03, F.eye.w / R)); if (w <= 0.0) { return c; }
	let side = 0.5 + 0.5 * dot(normalize(d - F.eye.xyz * b + 1e-6), normalize(F.light.xyz - F.eye.xyz * s + 1e-6)); let toward = 0.25 + 0.75 * side * side;
	let red = pow(glow, vec3f(0.75 + 0.35 * side * side * side * exp(-h / 0.004)));
	return mix(mix(c, vec3f(0.96, 0.78, 0.72) * mix(vec3f(1.0), red, 0.45), w * w * toward * 0.6 * exp(-h / 0.02)), vec3f(0.98) * mix(vec3f(1.0), red, 0.85), w * toward * 0.85 * exp(-h / 0.005));
}
// 太陽光の明るさ：夜の側の底から、太陽高度 24 度で全開まで
fn sunlight(n: vec3f, s: vec3f) -> f32 { return mix(F.space.w, 1.0, clamp(dot(n, s) * 2.5, 0.0, 1.0)); }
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
fn width(k: u32, z: f32) -> f32 { switch k {
	case 0u: { return mix(0.500, 1.000, clamp((z - 3.0) / 3.0, 0.0, 1.0)); }
	case 1u: { return mix(0.500, 0.800, clamp((z - 4.0) / 3.0, 0.0, 1.0)); }
	case 2u: { return mix(0.500, 0.600, clamp((z - 4.0) / 2.0, 0.0, 1.0)); }
	case 3u: { return mix(0.700, 1.200, clamp((z - 3.0) / 4.0, 0.0, 1.0)); }
	case 4u: { return mix(0.700, 1.300, clamp((z - 3.0) / 4.0, 0.0, 1.0)); }
	case 5u: { return mix(mix(0.500, 1.600, clamp((z - 15.0) / 3.0, 0.0, 1.0)), 4.000, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 6u: { return mix(mix(mix(0.800, 1.600, clamp((z - 14.0) / 2.0, 0.0, 1.0)), 4.000, clamp((z - 16.0) / 2.0, 0.0, 1.0)), 7.000, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 7u: { return mix(mix(mix(0.800, 1.800, clamp((z - 14.0) / 2.0, 0.0, 1.0)), 4.000, clamp((z - 16.0) / 2.0, 0.0, 1.0)), 7.000, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 8u: { return mix(mix(mix(mix(0.400, 0.900, clamp((z - 9.0) / 4.0, 0.0, 1.0)), 1.400, clamp((z - 13.0) / 3.0, 0.0, 1.0)), 2.200, clamp((z - 16.0) / 2.0, 0.0, 1.0)), 5.000, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 9u: { return mix(mix(mix(mix(mix(0.400, 1.000, clamp((z - 8.0) / 4.0, 0.0, 1.0)), 1.800, clamp((z - 12.0) / 2.0, 0.0, 1.0)), 3.200, clamp((z - 14.0) / 2.0, 0.0, 1.0)), 7.000, clamp((z - 16.0) / 2.0, 0.0, 1.0)), 11.000, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 10u: { return mix(mix(mix(mix(mix(mix(0.500, 0.800, clamp((z - 6.0) / 2.0, 0.0, 1.0)), 1.400, clamp((z - 8.0) / 3.0, 0.0, 1.0)), 2.600, clamp((z - 11.0) / 3.0, 0.0, 1.0)), 4.200, clamp((z - 14.0) / 2.0, 0.0, 1.0)), 9.000, clamp((z - 16.0) / 2.0, 0.0, 1.0)), 14.000, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 11u: { return mix(mix(mix(0.600, 1.100, clamp((z - 11.0) / 3.0, 0.0, 1.0)), 1.800, clamp((z - 14.0) / 3.0, 0.0, 1.0)), 3.000, clamp((z - 17.0) / 3.0, 0.0, 1.0)); }
	default: { return f32(0.0); }
} }
fn extra(k: u32, z: f32) -> f32 { switch k {
	case 0u: { return 0.0; }
	case 1u: { return 0.0; }
	case 2u: { return 0.0; }
	case 3u: { return 0.0; }
	case 4u: { return 0.0; }
	case 5u: { return 0.0; }
	case 6u: { return 0.0; }
	case 7u: { return 0.0; }
	case 8u: { return 0.0; }
	case 9u: { return mix(mix(1.000, 2.000, clamp((z - 14.0) / 4.0, 0.0, 1.0)), 2.500, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 10u: { return mix(mix(1.200, 2.000, clamp((z - 12.0) / 6.0, 0.0, 1.0)), 3.000, clamp((z - 18.0) / 3.0, 0.0, 1.0)); }
	case 11u: { return 0.0; }
	default: { return f32(0.0); }
} }
fn begin(k: u32, z: f32) -> f32 { switch k {
	case 0u: { return 3.0; }
	case 1u: { return 4.0; }
	case 2u: { return 4.0; }
	case 3u: { return 2.5; }
	case 4u: { return 2.5; }
	case 5u: { return 16.0; }
	case 6u: { return 15.0; }
	case 7u: { return 14.0; }
	case 8u: { return 9.0; }
	case 9u: { return 8.0; }
	case 10u: { return 6.0; }
	case 11u: { return 11.0; }
	default: { return f32(0.0); }
} }
fn ends(k: u32, z: f32) -> f32 { switch k {
	case 0u: { return 6.0; }
	case 1u: { return 7.0; }
	case 2u: { return 6.0; }
	case 3u: { return 7.0; }
	case 4u: { return 7.0; }
	case 5u: { return 99.0; }
	case 6u: { return 99.0; }
	case 7u: { return 99.0; }
	case 8u: { return 99.0; }
	case 9u: { return 99.0; }
	case 10u: { return 99.0; }
	case 11u: { return 99.0; }
	default: { return f32(0.0); }
} }
fn soft(k: u32, z: f32) -> f32 { switch k {
	case 0u: { return 1.0; }
	case 1u: { return 0.5; }
	case 2u: { return 0.5; }
	case 3u: { return 0.5; }
	case 4u: { return 0.5; }
	case 5u: { return 1.0; }
	case 6u: { return 1.0; }
	case 7u: { return 1.0; }
	case 8u: { return 1.0; }
	case 9u: { return 1.0; }
	case 10u: { return 1.0; }
	case 11u: { return 1.0; }
	default: { return f32(0.0); }
} }
fn edged(k: u32, z: f32) -> f32 { switch k {
	case 0u: { return 99.0; }
	case 1u: { return 99.0; }
	case 2u: { return 99.0; }
	case 3u: { return 99.0; }
	case 4u: { return 99.0; }
	case 5u: { return 99.0; }
	case 6u: { return 99.0; }
	case 7u: { return 99.0; }
	case 8u: { return 99.0; }
	case 9u: { return 14.0; }
	case 10u: { return 12.0; }
	case 11u: { return 99.0; }
	default: { return f32(0.0); }
} }
fn fill(k: u32, z: f32) -> vec3f { switch k {
	case 0u: { return vec3f(0.5608, 0.7020, 0.8000); }
	case 1u: { return vec3f(0.7882, 0.7490, 0.7961); }
	case 2u: { return vec3f(0.5608, 0.6627, 0.7333); }
	case 3u: { return vec3f(0.5412, 0.3725, 0.5020); }
	case 4u: { return vec3f(0.6275, 0.5608, 0.6706); }
	case 5u: { return vec3f(0.8667, 0.8392, 0.7961); }
	case 6u: { return vec3f(0.8471, 0.8157, 0.7647); }
	case 7u: { return vec3f(0.8471, 0.8157, 0.7647); }
	case 8u: { return vec3f(0.6627, 0.6353, 0.6824); }
	case 9u: { return vec3f(0.8314, 0.7686, 0.6510); }
	case 10u: { return vec3f(0.8784, 0.6510, 0.4353); }
	case 11u: { return vec3f(0.4353, 0.4157, 0.4706); }
	default: { return vec3f(0.0); }
} }
fn edge(k: u32, z: f32) -> vec3f { switch k {
	case 0u: { return vec3f(0.5608, 0.7020, 0.8000); }
	case 1u: { return vec3f(0.7882, 0.7490, 0.7961); }
	case 2u: { return vec3f(0.5608, 0.6627, 0.7333); }
	case 3u: { return vec3f(0.5412, 0.3725, 0.5020); }
	case 4u: { return vec3f(0.6275, 0.5608, 0.6706); }
	case 5u: { return vec3f(0.8667, 0.8392, 0.7961); }
	case 6u: { return vec3f(0.8471, 0.8157, 0.7647); }
	case 7u: { return vec3f(0.8471, 0.8157, 0.7647); }
	case 8u: { return vec3f(0.6627, 0.6353, 0.6824); }
	case 9u: { return vec3f(0.7490, 0.6824, 0.5569); }
	case 10u: { return vec3f(0.7882, 0.5490, 0.3333); }
	case 11u: { return vec3f(0.4353, 0.4157, 0.4706); }
	default: { return vec3f(0.0); }
} }

struct Kind { id: vec4u, /** w＝1 なら、この色で（配色テーマ） */ color: vec4f };
@group(1) @binding(0) var<uniform> KIND: Kind;   // id.x＝道の種類・y＝縁なら 1
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) @interpolate(flat) size: vec2f, @location(3) @interpolate(flat) run: vec4f, @location(4) lon: f32, @location(6) fade: f32 };
fn bore(up: vec3f) -> f32 { return smoothstep(0.50, 0.82, -dot(F.fwd.xyz, up)); }   // 地中のトンネルの濃さ（tunnel.ts の boreFade）
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) a0: vec3f, @location(1) b0: vec3f, @location(2) run: vec4f, @location(3) offset: vec4f, @location(4) up0: vec4f) -> V {   // up0.w＝0 なら、手前の道は地面の絵に描き込んである
	let K = KIND.id; let ca = chart(a0 + offset.xyz, offset.xyz, offset.w > 2.0); let cb = chart(b0 + offset.xyz, offset.xyz, offset.w > 2.0); let a = ca.xyz; let b = cb.xyz; let up = normalize(mix(up0.xyz, -F.fwd.xyz, F.chart.w)); let ab = b - a; let len = max(length(ab), 1e-4); let dir = ab / len; let side = normalize(cross(up, dir));
	let q = vec2f(f32(i & 1u), f32(i >> 1u)); let end = select(a, b, q.x > 0.5);
	let far = away(end); let z = F.more.x - log2(far) - F.over.w * log2(max(far / (1.3 * F.chart.z), 1.0)); let px = far / F.more.y;   // px＝この場所の 1 画素（CSS）の m
	var w = width(K.x, z) * smoothstep(begin(K.x, z) - soft(K.x, z), begin(K.x, z), z) * (1.0 - smoothstep(ends(K.x, z), ends(K.x, z) + 1.0, z));
	if (K.y == 1u) { w = select(0.0, (w + extra(K.x, z)) * smoothstep(edged(K.x, z), edged(K.x, z) + 0.5, z), run.y < 0.5); }
	if (run.y > 0.5 && z < 13.0) { w = 0.0; }
	let sunk = run.y >= 2.0; let clear = select(1.0, bore(up), sunk); if (clear <= 0.0) { w = 0.0; }
	let flatness = max(abs(dot(normalize(end), up)), 0.08); let off = far / F.chart.z;   // off＝注視点までの何倍の遠さか
	var fade = mix(smoothstep(1.05, 1.3, off), 1.0, max(up0.w, f32(sunk)));
	// 傾けた画面の遠く：横へ走る線だけが薄くなり、奥へ向かう部分が切れ端に見える＝奥行きで縮んだ太さで、向きに関係なく同じだけ薄くして消す
	if (F.over.w > 0.0 && F.chart.w <= 0.0) { fade *= mix(1.0, smoothstep(0.05, 0.45, w * flatness), smoothstep(1.3, 2.0, off)) * (1.0 - smoothstep(1.8, 2.3, off)); }
	if (fade <= 0.004) { w = 0.0; }
	let hw = w * 0.5 * px; let pad = hw + 1.0 * px / flatness;
	let across = (q.y * 2.0 - 1.0) * pad; let turn = select(run.z, run.w, q.x > 0.5); let sign = q.x * 2.0 - 1.0;
	let out = select(-sign * turn * across, sign * pad, turn >= 9.0);   // 端：丸いなら余らせ、継ぎ目なら斜めに突き合わせる
	let p = end + dir * out + side * across;
	var pos = F.clip * vec4f(p, 1.0); pos.z *= 1.0015 * sink();   // 少しだけ手前へ＝斜面で帯の端が地面に潜らない
	if (sunk) { pos.z /= 1.0 - min(((run.y - 2.0) * 2.0 + 3.0) / far, 0.9); }   // 地中：上に載る地面だけを透かす＝その上の建物には隠れる
	if (w <= 0.01) { pos = vec4f(2.0, 2.0, 2.0, 1.0); }
	return V(pos, vec2f(q.x * len + out, across), select(p, mix(a0, b0, q.x) + offset.xyz, F.chart.w > 0.0), vec2f(hw, len), vec4f(run.x, select(run.y, 2.0 + clear, sunk), run.zw), mix(ca.w, cb.w, q.x), fade);   // 昼夜は、地球の上の場所で決まる
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let ux = vec2f(dpdx(v.uv.x), dpdy(v.uv.x)); let vx = vec2f(dpdx(v.uv.y), dpdy(v.uv.y));
	let q = vec2f(select(0.0, min(v.uv.x, 0.0), v.run.z >= 9.0) + select(0.0, max(v.uv.x - v.size.y, 0.0), v.run.w >= 9.0), v.uv.y); let d = length(q);
	let g = select(vec2f(0.0, 1.0), q / d, d > 1e-6); let step = max(length(ux * g.x + vx * g.y), 1e-6);   // 縁の向きに 1 画素（端末）進むと何 m か
	var cover = clamp(0.5 - (d - v.size.x) / step, 0.0, 1.0) * min(1.0, 2.0 * v.size.x / max(length(vx), 1e-6));
	cover *= v.fade;
	let K = KIND.id; var c = mix(select(fill(K.x, 0.0), edge(K.x, 0.0), K.y == 1u), KIND.color.rgb, KIND.color.w);
	if (v.run.y > 0.5) {   // トンネル＝薄い点線
		let period = 2.60 * 2.0 * v.size.x; let t = abs(fract((v.run.x + clamp(v.uv.x, 0.0, v.size.y)) / period) - 0.5) * period;
		if (v.run.y >= 2.0) { cover *= v.run.y - 2.0; }
		cover *= 0.6 * clamp(0.5 - (t - 0.50 * 2.0 * v.size.x) / max(length(ux), 1e-6), 0.0, 1.0);
	}
	let sat = F.grow.w;   // 衛星の絵の上：国境は明るい線・川は絵に写っている
	if (K.x == 0u) { cover *= 1.0 - sat; } else if (K.x < 3u) { cover *= 1.0 - 0.5 * sat; c = mix(c, vec3f(0.9529, 0.9333, 0.9725), sat); } else if (K.x < 5u) { c = mix(c, vec3f(0.9529, 0.9333, 0.9725), sat); }
	c = mood(c, v.p); c = mix(c, dim(c) + vec3f(0.32, 0.24, 0.13) * clamp((c.r - c.b) * 4.0, 0.0, 1.0), dusk(v.p) * select(1.0, 1.0 - 0.3 * sat, K.x > 0u && K.x < 3u));   // 夜の道は、街灯に照らされた落ち着いた茶。衛星の絵の国境は、夜も読める明るさを残す
	return vec4f(haze(c, v.p), select(cover, 0.0, abs(v.lon) > 3.1415927));   // 捨てずに透かす＝discard は GPU の隠面消去を止める
}
