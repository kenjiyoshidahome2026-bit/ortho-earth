// 影の絵：太陽から見た建物の奥行きだけを描く（v3/src/shaders.ts の CAST_BUILDING）。K.x＝0 なら手前・1 なら遠くの 1 枚
@group(2) @binding(0) var<uniform> K: vec4u;
@vertex fn vs(@location(0) a: vec4i, @location(1) tall: f32, @location(2) offset: vec4f, @location(3) up: vec4f) -> @builtin(position) vec4f {
	let p = vec4f(standing(a, tall, offset, up).xyz, 1.0); let q = vec2f(dot(F.sunX, p), dot(F.sunY, p));
	return vec4f(select(q, q * F.sunFar.xy + F.sunFar.zw, K.x == 1u), dot(F.sunZ, p), 1.0);
}
