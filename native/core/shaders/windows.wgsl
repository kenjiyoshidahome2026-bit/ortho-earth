fn dice(c: vec3i) -> f32 { var h = (bitcast<u32>(c.x) * 73856093u) ^ (bitcast<u32>(c.y) * 19349663u) ^ (bitcast<u32>(c.z) * 83492791u); h = (h ^ (h >> 16u)) * 0x7feb352du; h = (h ^ (h >> 15u)) * 0x846ca68bu; h = h ^ (h >> 16u); return f32(h >> 8u) / 16777216.0; }
fn windows(n: vec3f, v: V, qx: vec3f, qy: vec3f, hx: f32, hy: f32) -> vec4f {
	let k = F.skin[6].w * F.light.w * (1.0 - smoothstep(-0.139, 0.035, height(v.p))); let up = normalize(v.p + F.home.xyz); if (k <= 0.0 || abs(dot(n, up)) > 0.35) { return vec4f(0.0); }
	let t = normalize(cross(up, n)); let size = vec2f(3.4, 3.6); let uv = vec2f(dot(v.q, t), v.h) / size; let w = max(vec2f(length(vec2f(dot(qx, t), dot(qy, t))), length(vec2f(hx, hy))) / size, vec2f(1e-4));
	let cell = vec2i(floor(uv)); let f = fract(uv); let wall = i32(floor(dot(v.q, n) * 0.5)); let one = dice(vec3i(cell, wall)); let two = dice(vec3i(cell.x + 7919, cell.y - 104729, wall + 31));
	let tall = smoothstep(25.0, 90.0, v.h); let rate = mix(0.28, 0.5, tall) * F.over.y; let x = smoothstep(0.10 - w.x, 0.10 + w.x, f.x) * (1.0 - smoothstep(0.90 - w.x, 0.90 + w.x, f.x)); let y = smoothstep(0.28 - w.y, 0.28 + w.y, f.y) * (1.0 - smoothstep(0.73 - w.y, 0.73 + w.y, f.y));
	let near = mix(vec3f(1.0, 0.70, 0.36), vec3f(0.90, 0.94, 1.0), step(mix(0.85, 0.55, tall), two)) * (0.75 + 0.25 * fract(two * 7.0)); let far = smoothstep(0.35, 0.9, max(w.x, w.y));
	return vec4f(mix(near, vec3f(0.95, 0.70, 0.40) * (0.35 + 0.65 * dice(vec3i(cell >> vec2u(2u), wall + 97))), far), clamp(mix(select(0.0, 1.0, one < rate) * x * y, rate * 1.1, far) * k, 0.0, 1.0));
}
