// 太陽光の下の建物：影・夜の暗さ・窓明かり。v3/src/shaders.ts の BUILDING と同じ式（lit.wgsl と windows.wgsl を前につなぐ）
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) h: f32, @location(2) q: vec3f };   // q＝タイルの中心からの差（窓の格子を、建物に貼り付ける）
@vertex fn vs(@location(0) a: vec4i, @location(1) tall: f32, @location(2) offset: vec4f, @location(3) up: vec4f) -> V {
	let s = standing(a, tall, offset, up); return V(F.clip * vec4f(s.xyz, 1.0), s.xyz, s.w, vec3f(a.xyz) * RULE.unit);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let qx = dpdx(v.q); let qy = dpdy(v.q); let hx = dpdx(v.h); let hy = dpdy(v.h);
	var n = normalize(cross(dpdx(v.p), dpdy(v.p))); n = select(n, -n, dot(n, v.p) > 0.0);
	let roof = max(dot(n, F.eye.xyz), 0.0);
	let light = lamp(0.70 + 0.08 * roof + 0.05 * dot(n, normalize(cross(F.eye.xyz, F.sun.xyz))), 0.30 * beam(v.p, n), v.p);
	let foot = mix(0.86, 1.0, smoothstep(0.0, 14.0, v.h + 60.0 * step(0.9, roof)));
	let c = F.tone.rgb * light * foot; let lit = vec3f(0.13, 0.085, 0.035) * (1.0 - smoothstep(0.0, 16.0, v.h)) * (1.0 - roof);
	var wall = mix(c, dim(c) + lit, dusk(v.p)); if (F.skin[6].w > 0.0) { let g = windows(n, v, qx, qy, hx, hy); wall = mix(wall, g.rgb, g.a); }
	return vec4f(haze(wall, v.p), 1.0);
}
