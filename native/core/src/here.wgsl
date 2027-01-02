// 現在地の面と、歩いた跡の線（here.rs）。at＝画面の x・y（奥行きを掛けた物）と奥行き・local＝線に沿った所・線からの離れ・長さ・太さの半分（0＝面）。どれも画面の目盛り px
struct V { @builtin(position) pos: vec4f, @location(0) @interpolate(linear) local: vec4f, @location(1) color: vec4f };
@vertex fn vs(@location(0) at: vec3f, @location(1) local: vec4f, @location(2) color: vec4f) -> V {
	// 地面にめり込まないよう、奥行きを 1% だけ手前に見せる
	return V(vec4f(at.xy, F.clip[3].z * 1.01, at.z), local, color);
}
@fragment fn fs(v: V) -> @location(0) vec4f { return shown(v); }
fn shown(v: V) -> vec4f {
	if (v.local.w <= 0.0) { return v.color; }
	let d = length(vec2f(v.local.x - clamp(v.local.x, 0.0, v.local.z), v.local.y));
	return vec4f(v.color.rgb, v.color.a * clamp(v.local.w - d + 0.5, 0.0, 1.0));
}
// 建物や山に隠れた所：跡の中の線だけを薄く。薄い色は重なると濃くなる＝丸い端を切り、線どうしを重ねない。白い縁と面は出さない
fn behind(v: V) -> vec4f {
	if (v.local.w <= 0.0 || v.color.b > 0.9 || v.local.x < 0.0 || v.local.x > v.local.z) { return vec4f(0.0); }
	return vec4f(v.color.rgb, 0.4 * clamp(v.local.w - abs(v.local.y) + 0.5, 0.0, 1.0));
}
