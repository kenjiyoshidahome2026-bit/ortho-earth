// 地名の字（版の 1 升）と、都市の点。rect＝真ん中（画素）と、回す角度の cos・sin。size＝幅・高さ（画素）・点の半径（0 なら字）・濃さ。scale＝2 / 画面の画素
struct In {
	@location(0) rect: vec4f,
	@location(1) uv: vec4f,
	@location(2) ink: vec4f,
	@location(3) halo: vec4f,
	@location(4) size: vec4f,
	@location(5) scale: vec2f,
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
	o.uv = mix(v.uv.xy, v.uv.zw, c);
	o.local = (c - 0.5) * v.size.xy;
	let p = v.rect.xy + vec2f(o.local.x * v.rect.z - o.local.y * v.rect.w, o.local.x * v.rect.w + o.local.y * v.rect.z);
	o.at = vec4f(p * v.scale * vec2f(1.0, -1.0) + vec2f(-1.0, 1.0), 0.0, 1.0);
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
