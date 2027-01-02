// 粗い建物（common.wgsl の後ろにつなぐ）。明るさは v3/src/shaders.ts の BUILDING の昼と同じ式
struct Rule { per: f32, range: f32, plain: f32, unit: f32, raise: f32, full: f32 };
@group(1) @binding(0) var<uniform> RULE: Rule;
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) h: f32 };
@vertex fn vs(@location(0) a: vec4i, @location(1) tall: f32, @location(2) offset: vec4f, @location(3) up: vec4f) -> V {   // up.w＝届いてからの伸び
	let q = vec3f(a.xyz) * RULE.unit + offset.xyz; let h = f32(a.w) * RULE.unit; let d = length(q);
	let least = max(RULE.per * max(RULE.raise * pow(min(d / RULE.full, 1.0), 2.0), 1.0) * d, RULE.plain) / max(1.0 - smoothstep(0.7, 1.0, d / RULE.range), 1e-3);
	let rise = smoothstep(least * 0.7, least, tall) * up.w;
	let p = q - up.xyz * (max(h, 0.0) * (1.0 - rise) + select(0.0, 6.0, rise <= 0.0));   // 立たない棟は地面の下へ
	return V(F.clip * vec4f(p, 1.0), p, h);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	var n = normalize(cross(dpdx(v.p), dpdy(v.p))); n = select(n, -n, dot(n, v.p) > 0.0);
	let roof = max(dot(n, F.eye.xyz), 0.0);
	let light = 0.70 + 0.08 * roof + 0.05 * dot(n, normalize(cross(F.eye.xyz, F.sun.xyz))) + 0.30 * max(dot(n, F.sun.xyz), 0.0);
	let foot = mix(0.86, 1.0, smoothstep(0.0, 14.0, v.h + 60.0 * step(0.9, roof)));
	return vec4f(haze(F.tone.rgb * light * foot, v.p), 1.0);
}
