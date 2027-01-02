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
	let most = 6.0 * px; var sum = 0.0; var hit = 0.0;
	for (var i = 0; i < 12; i++) {
		let o = disk(i, 12.0) * (most + px); let t = textureLoad(sunMap, clamp(vec2i((uv + o) * size), vec2i(0), vec2i(i32(size) - 1)), k, 0); let at = q.z + dot(o, slope);
		if (t < at) { sum += at - t; hit += 1.0; }
	}
	if (hit == 0.0) { return 1.0; }
	if (hit == 12.0) { return 0.0; }
	let r = clamp(sum / hit / z * 0.00466 * m, vec2f(2.2 * px), vec2f(most)); var s = 0.0;
	for (var i = 0; i < 24; i++) { let o = disk(i, 24.0) * r; s += textureSampleCompareLevel(sunMap, sunSmp, uv + o, k, q.z + dot(o, slope)); }
	return s / 24.0;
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
fn lit(p: vec3f, n: vec3f) -> f32 { var s = 1.0; if (F.shade.x > 0.0 && s > 0.0) { s = min(s, sunlit(p, n)); } return s; }
// 建物の面に当たる光。背を向けた面はもともと暗い＝読まない
fn beam(p: vec3f, n: vec3f) -> f32 { let d = max(dot(n, F.sun.xyz), 0.0); if (d <= 0.0) { return d; } return d * lit(p, n); }

