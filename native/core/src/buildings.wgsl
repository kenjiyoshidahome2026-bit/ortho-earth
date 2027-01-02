// 粗い建物（common.wgsl の後ろにつなぐ）。明るさは v3/src/shaders.ts の BUILDING の昼と同じ式
struct Rule { per: f32, range: f32, plain: f32, unit: f32, raise: f32, full: f32, base: f32 };
@group(1) @binding(0) var<uniform> RULE: Rule;
// 立ち上がりまで済ませた頂点（目からの差）と、足元からの高さ
fn standing(a: vec4i, tall: f32, offset: vec4f, up: vec4f) -> vec4f {   // up.w＝届いてからの伸び
	let q = vec3f(a.xyz) * RULE.unit + offset.xyz; let h = f32(a.w) * RULE.unit; let d = length(q);
	let least = max(RULE.per * max(RULE.raise * pow(min(d / RULE.full, 1.0), 2.0), RULE.base) * d, RULE.plain) / max(1.0 - smoothstep(0.7, 1.0, d / RULE.range), 1e-3);
	let rise = smoothstep(least * 0.7, least, tall) * up.w;
	return vec4f(q - up.xyz * (max(h, 0.0) * (1.0 - rise) + select(0.0, 6.0, rise <= 0.0)), h);   // 立たない棟は地面の下へ
}
