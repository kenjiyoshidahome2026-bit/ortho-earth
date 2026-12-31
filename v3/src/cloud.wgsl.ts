// 寄った地図の雲（初めて入れた時に読む）
import { COMMON, color } from "./shaders.ts";
import { CLOUDS } from "./style.ts";

export const CLOUD =
	COMMON +
	/* wgsl */ `
@group(1) @binding(0) var smp: sampler;
@group(1) @binding(3) var clouds: texture_2d<f32>;
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f };
struct O { @location(0) color: vec4f, @builtin(frag_depth) depth: f32 };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0; return V(vec4f(q, 0.0, 1.0), q); }
fn hash(p: vec3i) -> f32 { var h = u32(p.x) * 374761393u + u32(p.y) * 668265263u + u32(p.z) * 2147483647u; h = (h ^ (h >> 13u)) * 1274126177u; return f32((h ^ (h >> 16u)) & 0xffffu) / 65535.0; }
fn noise(p: vec3f) -> f32 {
	let i = vec3i(floor(p)); let f = fract(p); let u = f * f * (3.0 - 2.0 * f); var c = array<f32, 4>();
	for (var k = 0; k < 4; k++) { let o = i + vec3i(0, k & 1, k >> 1); c[k] = mix(hash(o), hash(o + vec3i(1, 0, 0)), u.x); }
	return mix(mix(c[0], c[1], u.y), mix(c[2], c[3], u.y), u.z);
}
const A = ${(6378137 + CLOUDS.height).toFixed(1)}; const FLAT = ${((6378137 + CLOUDS.height) / (6356752.314 + CLOUDS.height)).toFixed(9)};   // 地球だけに出す
fn thickAt(uv: vec2f, px: f32) -> f32 { return thickness(textureSampleLevel(clouds, smp, uv, max(log2(px / 7800.0), 0.0)).r, uv.y); }
@fragment fn fs(v: V) -> O {
	let d = normalize(F.fwd.xyz + F.right.xyz * F.right.w * v.q.x + F.up.xyz * F.up.w * v.q.y);
	// 扁平を z に掛けて、球との交わりにする。目が殻の上なら手前、下なら奥の交点
	let o = F.home.xyz * vec3f(1.0, 1.0, FLAT); let e = d * vec3f(1.0, 1.0, FLAT); let a = dot(e, e); let b = dot(o, e); let l = length(o); let c = (l - A) * (l + A); let disc = b * b - a * c;
	let above = l > A; let t = (-b + select(1.0, -1.0, above) * sqrt(max(disc, 0.0))) / a; let p = d * t; let n = normalize(F.home.xyz + p);
	// 絵の読み：日付変更線の継ぎ目で縮めた写しへ落ちないよう、段は距離から決める
	let uv = world(p); let px = t * F.veil.y; let raw = thickAt(uv, px);
	var grain = 0.0; var size = 18000.0; var k = 0.5;
	for (var i = 0; i < 6; i++) { let seen = 1.0 - smoothstep(0.2, 0.6, px / size); if (seen > 0.0) { grain += (noise(n * (6371000.0 / size)) - 0.5) * k * seen; } size *= 0.42; k *= 0.62; }
	let body = raw * (1.0 - raw) * 4.0; let thick = smoothstep(0.12, 0.92, raw + grain * (1.0 - 0.75 * smoothstep(300.0, 2500.0, px)) * (body * 1.1 + raw * 0.6 * (1.0 - smoothstep(300.0, 2000.0, px))));   // 寄るほど、厚い雲の中にも切れ目を作る
	let far = select(exp(-t / 180000.0), 1.0, above);   // 下から見る遠くの雲は、霞に消える
	let day = mix(${color(CLOUDS.day)} * mix(0.86, 1.0, thick), ${color(CLOUDS.day)} * mix(1.0, 0.88, thick) * (1.0 - grain * 0.35), select(1.0, 0.0, above));   // 見上げた曇り空にも濃淡を付ける
	// 太陽の側の隣がもっと厚ければ陰る：低い日ほど、雲の凹凸が浮く
	let side = clamp((thickAt(world(p + F.light.xyz * 24000.0), px) - raw) * 0.9, 0.0, 0.4) * F.light.w * select(0.0, 1.0, above);
	let near = smoothstep(200.0, 6000.0, t);   // くぐる時に、画面が急に白くならない
	let front = t * (1.0 - 0.01 * smoothstep(1.0e6, 3.0e6, t));   // 引くと重なる写真の球は、角ばっていて所々が殻より高い（space.ts の swell）。隠れて丸い模様にならないよう、奥行きだけ手前に置く
	return O(vec4f(haze(mix(day * (1.0 - side * vec3f(1.0, 0.92, 0.78)), ${color(CLOUDS.night)}, dusk(p)), p), select(0.0, thick * select(${CLOUDS.alpha[0].toFixed(2)} * min(F.veil.x * 10.0, 1.0), F.veil.x, above) * far * near, disc > 0.0 && t > 0.0)), clamp(F.clip[3].z / max(front * dot(d, F.fwd.xyz), 1.0), 0.0, 1.0));
}
`;
