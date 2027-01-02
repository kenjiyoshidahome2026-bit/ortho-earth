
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

struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0; return V(vec4f(q, 0.0, 1.0), q); }
@fragment fn fs(v: V) -> @location(0) vec4f { let d = normalize(F.fwd.xyz + F.right.xyz * F.right.w * v.q.x + F.up.xyz * F.up.w * v.q.y); /*LOW*/ return vec4f(sky(d), 1.0); }
