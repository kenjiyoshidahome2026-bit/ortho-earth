struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) h: f32 };
@vertex fn vs(@location(0) a: vec4i, @location(1) tall: f32, @location(2) offset: vec4f, @location(3) up: vec4f) -> V {
	let s = standing(a, tall, offset, up); return V(F.clip * vec4f(s.xyz, 1.0), s.xyz, s.w);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	var n = normalize(cross(dpdx(v.p), dpdy(v.p))); n = select(n, -n, dot(n, v.p) > 0.0);
	let roof = max(dot(n, F.eye.xyz), 0.0);
	let light = 0.70 + 0.08 * roof + 0.05 * dot(n, normalize(cross(F.eye.xyz, F.sun.xyz))) + 0.30 * max(dot(n, F.sun.xyz), 0.0);
	let foot = mix(0.86, 1.0, smoothstep(0.0, 14.0, v.h + 60.0 * step(0.9, roof)));
	return vec4f(haze(F.tone.rgb * light * foot, v.p), 1.0);
}
