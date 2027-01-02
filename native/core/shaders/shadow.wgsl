struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f };
@vertex fn vs(@location(0) a: vec3f, @location(2) offset: vec4f) -> V { let p = a + offset.xyz; var pos = F.clip * vec4f(p, 1.0); pos.z *= 1.00002; return V(pos, p); }
@fragment fn fs(v: V) -> @location(0) vec4f {
	let clear = 1.0 - F.tone.w * smoothstep(0.25, 1.0, length(v.p) / F.fwd.w);   // 霞の中では薄い
	return vec4f(mix(vec3f(1.0), mix(shadeTone(height(v.p)), vec3f(1.0), lit(v.p, vec3f(0.0))), clear), 1.0);   // 描いてある色に掛ける
}
