// WGSL。座標はどれも「目からの差」（m）＝地球の大きさの数を float32 に載せない。奥行きは逆向き（近い＝1・無限遠＝0）。
import { LAND, RAMP, RAMP_NEAR, SEA_RAMP, SEA_TINT, TINT, TINT_NEAR_ZOOM, WATER } from "./style.ts";
import type { Stops } from "./style.ts";

const COMMON = /* wgsl */`
struct Frame {
	clip: mat4x4f,       // 目からの差 → clip
	right: vec4f,        // xyz＝画面の右（w＝画面の半分の tan）
	up: vec4f,           // xyz＝画面の上（w＝同）
	fwd: vec4f,          // xyz＝前・w＝地平線までの距離 m
	eye: vec4f,          // xyz＝地球の中心から見た目の向き・w＝目の高さ m
	sun: vec4f,          // xyz＝光の来る向き・w＝建物の伸び 0〜1
	tone: vec4f,         // rgb＝建物の色・w＝霞の濃さ
	more: vec4f,         // x＝log2(256 px の世界の 1 画素 m × 焦点距離)：これから log2(距離) を引くと、その画素の zoom
};
@group(0) @binding(0) var<uniform> F: Frame;
const R = 6371000.0;
// 空の色：視線がいちばん地面に近づく所の高さで決まる。宇宙から見れば縁の青い光、地上から見れば地平線の白い空
fn sky(d: vec3f) -> vec3f {
	let b = dot(F.eye.xyz, d); let r = 1.0 + F.eye.w / R;
	let low = select(r * sqrt(max(0.0, 1.0 - b * b)) - 1.0, F.eye.w / R + b * 0.02, b > 0.0);
	let h = max(low, 0.0);
	let blue = exp(-h / 0.016); let white = exp(-h / 0.0032);
	return mix(mix(vec3f(0.031, 0.043, 0.086), vec3f(0.45, 0.66, 0.90), blue), vec3f(0.90, 0.94, 0.97), white * 0.8);
}
fn haze(c: vec3f, p: vec3f) -> vec3f {
	let dist = length(p);
	return mix(c, sky(normalize(p)), F.tone.w * smoothstep(0.25, 1.0, dist / F.fwd.w));
}
`;
/** style.ts の [標高, 色] の並び → 「地の色に対する倍率」を返す WGSL の関数 */
const rgb = (hex: string): number[] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const ramp = (name: string, stops: typeof RAMP, ground: string): string => `fn ${name}(h: f32) -> vec3f {\n${stops.map(([m, c], i) => {
	const k = `vec3f(${rgb(c).map((v, q) => (v / rgb(ground)[q]).toFixed(4)).join(", ")})`, p = i ? stops[i - 1][0] : 0;
	return i ? `	c = mix(c, ${k}, clamp((h - ${p}.0) / ${m - p}.0, 0.0, 1.0));` : `	var c = ${k};`;
}).join("\n")}\n	return c;\n}\n`;
/** [z, 値] の 2 点 → WGSL の式 */
const fade = ([[a, p], [b, q]]: Stops): string => `mix(${p.toFixed(3)}, ${q.toFixed(3)}, clamp((z - ${a}.0) / ${(b - a).toFixed(1)}, 0.0, 1.0))`;
export const GROUND = COMMON + ramp("land", RAMP, LAND) + ramp("landNear", RAMP_NEAR, LAND) + ramp("sea", SEA_RAMP, WATER) + /* wgsl */`
// 標高の色。濃さは画素ごとの zoom で決まる＝タイルの段の境に色の線が出ない
// 海か陸かは絵の青さで見る（標高の格子は海岸線より粗い＝格子の正負で分けると岸が白く縁取られる）
fn tint(c: vec3f, h: f32, z: f32) -> vec3f {
	let wet = mix(vec3f(1.0), sea(min(h, 0.0)), ${fade(SEA_TINT)});
	let dry = mix(vec3f(1.0), mix(land(h), landNear(h), smoothstep(${TINT_NEAR_ZOOM - 1}, ${TINT_NEAR_ZOOM + 0.5}, z)), ${fade(TINT)});
	return c * mix(dry, wet, smoothstep(0.03, 0.10, c.b - c.r));
}
@group(1) @binding(0) var picture: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) h: f32 };
@vertex fn vs(@location(0) a: vec3f, @location(1) uv: vec2f, @location(2) offset: vec3f, @location(3) h: f32) -> V {
	let p = a + offset; return V(F.clip * vec4f(p, 1.0), uv, p, h);
}
@fragment fn fs(v: V) -> @location(0) vec4f { 
	let c = tint(textureSample(picture, smp, v.uv).rgb, v.h, F.more.x - log2(length(v.p)));
	return vec4f(haze(c, v.p), 1.0);
}
`;
export const BUILDING = COMMON + /* wgsl */`
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) h: f32 };
@vertex fn vs(@location(0) a: vec4f, @location(1) offset: vec3f, @location(2) up: vec3f) -> V {
	let p = a.xyz + offset - up * max(a.w, 0.0) * (1.0 - F.sun.w); return V(F.clip * vec4f(p, 1.0), p, a.w);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	var n = normalize(cross(dpdx(v.p), dpdy(v.p))); n = select(n, -n, dot(n, v.p) > 0.0);   // 面の向き＝隣の画素との差から（法線を持たない）
	let roof = max(dot(n, F.eye.xyz), 0.0);
	let light = 0.70 + 0.30 * max(dot(n, F.sun.xyz), 0.0) + 0.08 * roof + 0.05 * dot(n, normalize(cross(F.eye.xyz, F.sun.xyz)));   // 最後の項＝陰の 2 面を見分ける
	let foot = mix(0.86, 1.0, smoothstep(0.0, 14.0, v.h + 60.0 * step(0.9, roof)));   // 壁の根元を少し暗く
	return vec4f(haze(F.tone.rgb * light * foot, v.p), 1.0);
}
`;
export const SKY = COMMON + /* wgsl */`
struct V { @builtin(position) pos: vec4f, @location(0) q: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0; return V(vec4f(q, 0.0, 1.0), q); }
@fragment fn fs(v: V) -> @location(0) vec4f { return vec4f(sky(normalize(F.fwd.xyz + F.right.xyz * F.right.w * v.q.x + F.up.xyz * F.up.w * v.q.y)), 1.0); }
`;
export const MIP = /* wgsl */`
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return V(vec4f(q.x * 2.0 - 1.0, 1.0 - q.y * 2.0, 0.0, 1.0), q); }
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(src, smp, v.uv); }
`;
