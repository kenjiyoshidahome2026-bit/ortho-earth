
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
fn land(h: f32) -> vec3f {
	var c = vec3f(0.8554, 0.9456, 0.8147);
	c = mix(c, vec3f(0.9215, 0.9623, 0.8276), clamp((h - 0.0) / 150.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9711, 0.9582, 0.8147), clamp((h - 150.0) / 250.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9587, 0.8954, 0.7500), clamp((h - 400.0) / 400.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9091, 0.8117, 0.6853), clamp((h - 800.0) / 700.0, 0.0, 1.0));
	c = mix(c, vec3f(0.8471, 0.7490, 0.6724), clamp((h - 1500.0) / 1000.0, 0.0, 1.0));
	c = mix(c, vec3f(0.8843, 0.8536, 0.8448), clamp((h - 2500.0) / 1000.0, 0.0, 1.0));
	c = mix(c, vec3f(1.0083, 1.0084, 1.0259), clamp((h - 3500.0) / 1500.0, 0.0, 1.0));
	return c;
}
fn landNear(h: f32) -> vec3f {
	var c = vec3f(1.0000, 1.0000, 1.0000);
	c = mix(c, vec3f(1.0000, 1.0000, 1.0000), clamp((h - 0.0) / 80.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9421, 0.9749, 0.8534), clamp((h - 80.0) / 170.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9711, 0.9582, 0.8147), clamp((h - 250.0) / 250.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9587, 0.8954, 0.7500), clamp((h - 500.0) / 400.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9091, 0.8117, 0.6853), clamp((h - 900.0) / 600.0, 0.0, 1.0));
	c = mix(c, vec3f(0.8471, 0.7490, 0.6724), clamp((h - 1500.0) / 1000.0, 0.0, 1.0));
	c = mix(c, vec3f(0.8843, 0.8536, 0.8448), clamp((h - 2500.0) / 1000.0, 0.0, 1.0));
	c = mix(c, vec3f(1.0083, 1.0084, 1.0259), clamp((h - 3500.0) / 1500.0, 0.0, 1.0));
	return c;
}
fn sea(h: f32) -> vec3f {
	var c = vec3f(0.5337, 0.6634, 0.7972);
	c = mix(c, vec3f(0.6067, 0.7228, 0.8433), clamp((h - -8000.0) / 2000.0, 0.0, 1.0));
	c = mix(c, vec3f(0.6854, 0.7871, 0.8894), clamp((h - -6000.0) / 1500.0, 0.0, 1.0));
	c = mix(c, vec3f(0.7753, 0.8564, 0.9309), clamp((h - -4500.0) / 1500.0, 0.0, 1.0));
	c = mix(c, vec3f(0.8596, 0.9158, 0.9631), clamp((h - -3000.0) / 1500.0, 0.0, 1.0));
	c = mix(c, vec3f(0.9438, 0.9703, 0.9862), clamp((h - -1500.0) / 1300.0, 0.0, 1.0));
	c = mix(c, vec3f(1.0000, 1.0000, 1.0000), clamp((h - -200.0) / 200.0, 0.0, 1.0));
	return c;
}

// 北西からの光の陰影（MapLibre の hillshade の standard と同じ式）。引くほど傾きを強める分も、画素ごとの zoom で決まる
fn steepOther(z: f32) -> f32 { return mix(mix(mix(14.000, 6.000, clamp((z - 2.0) / 4.0, 0.0, 1.0)), 2.200, clamp((z - 6.0) / 4.0, 0.0, 1.0)), 1.400, clamp((z - 10.0) / 3.0, 0.0, 1.0)); }
fn steep(z: f32) -> f32 { return mix(mix(mix(14.000, 6.500, clamp((z - 2.0) / 4.0, 0.0, 1.0)), 2.800, clamp((z - 6.0) / 4.0, 0.0, 1.0)), 2.000, clamp((z - 10.0) / 2.0, 0.0, 1.0)); }
fn shade(c: vec3f, g: vec2f) -> vec3f {
	let d = clamp(g, vec2f(-4.0), vec2f(4.0)); let len = length(d);
	let a = (pow(1.08750, atan(0.625 * len)) - 1.0) * 11.15343;   // 傾き → 陰の角
	let k = 0.900; let steepness = sin(a) * k;
	// 1＝光の方を向く斜面・0＝背を向ける斜面。平らな所は steepness が 0 なので向きは何でもよい
	let facing = 1.0 - acos(clamp(dot(-d, vec2f(-0.42262, 0.90631)) / max(len, 1e-6), -1.0, 1.0)) / 3.1415927;
	let tone = mix(vec4f(0.2031, 0.1812, 0.1537, 0.7000), vec4f(0.4000, 0.4000, 0.4000, 0.4000), facing) * steepness;
	let accent = vec4f(0.1592, 0.1427, 0.1208, 0.7000) * ((1.0 - cos(a)) * k);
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
	let land_ = mix(vec3f(0.9490, 0.9373, 0.9098), raw, max(smoothstep(F.more.z, F.more.z + 1.2, z), smoothstep(-0.035, 0.0, raw.b - raw.r)));
	let water = smoothstep(0.03, 0.10, land_.b - land_.r);
	let wet = mix(vec3f(1.0), sea(min(h, 0.0)), mix(1.000, 0.000, clamp((z - 5.0) / 3.0, 0.0, 1.0)));
	let dry = mix(vec3f(1.0), mix(land(h), landNear(h), smoothstep(5.5, 7, z)), mix(0.550, 0.000, clamp((z - 11.0) / 2.0, 0.0, 1.0)));
	return mix(shade(land_ * dry, slope * steep(z)), land_ * wet, water);   // 陰影は標高の色の上
}
// 配色テーマ：標準の色で描いた絵の「陸・水・緑」の割合を見分け、テーマの色で混ぜ直す。陸と水の境の混ざった画素は、その割合のまま（緑とは見ない）
fn themed(raw: vec3f, h: f32, slope: vec2f, z: f32) -> vec3f {
	let blue = raw.b - raw.r; let wet = clamp((blue - -0.0392) / 0.1922, 0.0, 1.0);
	let leaf = clamp((raw.g - raw.r - blue * 0.5510 - 0.0138) / 0.05, 0.0, 1.0) * smoothstep(F.more.z, F.more.z + 1.2, z);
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
	let water = smoothstep(0.03, 0.10, raw.b - raw.r); let deep = mix(vec3f(0.1137, 0.2902, 0.4392), vec3f(0.0314, 0.1098, 0.2275), sqrt(clamp(-h / 6000.0, 0.0, 1.0)));
	let ice = smoothstep(0.86, 0.88, abs(normalize(p + F.home.xyz).z)); let day = select(mix(vec3f(0.3569, 0.3765, 0.2667), vec3f(0.9333, 0.9490, 0.9647), ice), textureSampleLevel(dayMap, lampSmp, world(p), 0.0).rgb, textureDimensions(dayMap).x > 1u);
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
	// 絵に描き込んだ道（透け具合が印。ground.ts）は、傾けた画面の遠くで、まわりの色（縮めた絵の段 bare＝道が無い）へ溶かす
	var road = clamp((1.0 - ink.a) * 4.0, 0.0, 1.0);
	if (F.over.w > 0.0 && ink.a < 0.99) { let melt = smoothstep(1.25, 1.7, length(v.p) / F.chart.z); if (melt > 0.0) { raw = mix(raw, textureSampleLevel(picture, smp, v.uv, 4.0).rgb, melt * clamp(road * 7.5, 0.0, 1.0)); road *= 1.0 - melt; } }
	if (F.home.w > 0.5) {   // 地球の他：太陽光なら本当の太陽の明暗と、その向きの陰影。切れば北西からの一様な光
		let up = normalize(v.p + F.home.xyz); let east = normalize(cross(vec3f(0.0, 0.0, 1.0), up)); let north = cross(up, east);
		let on = F.light.w > 0.5; let s = F.light.xyz; let side = vec2f(dot(s, east), dot(s, north)); let high = clamp(asin(clamp(dot(s, up), -1.0, 1.0)), 0.0873, 1.0472);   // 陰影の太陽は高さ 5〜60 度に留める
		let from_ = select(vec3f(-0.61237, 0.61237, 0.5), vec3f(side / max(length(side), 1e-4) * cos(high), sin(high)), on);
		let c = relief(raw, slope * steepOther(z), from_, mix(0.270, 0.900, clamp((z - 2.0) / 3.0, 0.0, 1.0)));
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
		glow += vec3f(0.32, 0.24, 0.13) * clamp((c.r - c.b) * 4.0, 0.0, 1.0) * road;   // 絵に描き込んだ道（透け具合が印。ground.ts）も、線の道と同じく街灯に照らす
		c = mix(c, dim(c) + glow, k);
	}
	return vec4f(haze(c, v.p), 1.0);
}
