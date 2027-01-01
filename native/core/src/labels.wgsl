// 地名の字（版の 1 升）と、都市の点。rect＝画面（-1〜1）の左上と右下・size＝画素の大きさ・round＝点の半径（0 なら字）
struct In {
	@location(0) rect: vec4f,
	@location(1) uv: vec4f,
	@location(2) ink: vec4f,
	@location(3) halo: vec4f,
	@location(4) size: vec4f,
}
struct Out {
	@builtin(position) at: vec4f,
	@location(0) uv: vec2f,
	@location(1) local: vec2f,
	@location(2) @interpolate(flat) ink: vec4f,
	@location(3) @interpolate(flat) halo: vec4f,
	@location(4) @interpolate(flat) more: vec2f,
}
@group(0) @binding(0) var sheet: texture_2d<f32>;
@group(0) @binding(1) var smooth_: sampler;
@vertex fn vs(@builtin(vertex_index) i: u32, v: In) -> Out {
	let c = vec2f(f32(i & 1u), f32(i >> 1u));
	var o: Out;
	o.at = vec4f(mix(v.rect.xy, v.rect.zw, c), 0.0, 1.0);
	o.uv = mix(v.uv.xy, v.uv.zw, c);
	o.local = (c - 0.5) * v.size.xy;
	o.ink = v.ink;
	o.halo = v.halo;
	o.more = v.size.zw;
	return o;
}
@fragment fn fs(v: Out) -> @location(0) vec4f {
	let t = textureSampleLevel(sheet, smooth_, v.uv, 0.0);
	if (v.more.x > 0.0) {
		return vec4f(v.ink.rgb, v.ink.a * v.more.y * clamp(v.more.x - length(v.local) + 0.5, 0.0, 1.0));
	}
	let edge = t.g * v.halo.a * (1.0 - t.r);
	let a = t.r + edge;
	return vec4f((v.ink.rgb * t.r + v.halo.rgb * edge) / max(a, 1e-4), a * v.more.y);
}
