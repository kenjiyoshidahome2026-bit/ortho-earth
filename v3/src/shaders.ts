// WGSL。座標はどれも「目からの差」（m）＝地球の大きさの数を float32 に載せない。奥行きは逆向き（近い＝1・無限遠＝0）。
import { BUILDINGS, GREENS, LAND, RAMP, RAMP_NEAR, ROADS, SEA_RAMP, SHADE, SHADE_SLOPE, SEA_TINT, TINT, TINT_NEAR_ZOOM, TUNNEL, WATER, WIRES } from "./style.ts";
import { ROUND } from "./lines.ts";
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
	more: vec4f,         // x＝log2(256 px の世界の 1 画素 m × 焦点距離)：これから log2(距離) を引くと、その画素の zoom・y＝焦点距離（CSS px）・z＝緑が現れ始める zoom
	grow: vec4f,         // x＝木の育ち・y＝鉄塔の高さ・z＝電線の濃さ（0〜1）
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
// 真上から見た鉄塔と電線は、高さを畳んだ平面図＝地面や建物に隠れないよう手前に出す
fn flat_front() -> f32 { return mix(1.4, 1.0, F.grow.y); }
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
/** [z, 値] の並び → WGSL の式（at() と同じ） */
const steps = (s: Stops): string => s.slice(1).reduce((e, [z, v], i) => `mix(${e}, ${v.toFixed(3)}, clamp((z - ${s[i][0]}.0) / ${(z - s[i][0]).toFixed(1)}, 0.0, 1.0))`, s[0][1].toFixed(3));
const color = (hex: string): string => `vec3f(${rgb(hex).map(v => (v / 255).toFixed(4)).join(", ")})`;
/** 道の種類ごとの値を選ぶ switch */
const byRoad = (type: string, name: string, value: (r: typeof ROADS[number]) => string): string => `fn ${name}(k: u32, z: f32) -> ${type} { switch k {\n${ROADS.map((r, i) => `	case ${i}u: { return ${value(r)}; }`).join("\n")}\n	default: { return ${type}(0.0); }\n} }\n`;
/** [z, 値] の 2 点 → WGSL の式 */
const fade = ([[a, p], [b, q]]: Stops): string => `mix(${p.toFixed(3)}, ${q.toFixed(3)}, clamp((z - ${a}.0) / ${(b - a).toFixed(1)}, 0.0, 1.0))`;
export const GROUND = COMMON + ramp("land", RAMP, LAND) + ramp("landNear", RAMP_NEAR, LAND) + ramp("sea", SEA_RAMP, WATER) + /* wgsl */`
// 北西からの光の陰影。引くほど傾きを強める分も、画素ごとの zoom で決まる
fn steep(z: f32) -> f32 { return ${steps(SHADE_SLOPE)}; }
fn shade(c: vec3f, g: vec2f) -> vec3f {
	let s = (0.5 * g.x - 0.5 * g.y + 0.70711) / sqrt(1.0 + dot(g, g)) / 0.70711;   // 平らな所＝1
	let dark = smoothstep(0.0, 1.1, 1.0 - s) * 0.95; let light = clamp((s - 1.0) * 1.6, 0.0, 0.7);
	return mix(mix(c, vec3f(0.290, 0.259, 0.220), dark * ${(SHADE + 0.15).toFixed(3)}), vec3f(1.0), light * ${(SHADE + 0.15).toFixed(3)});
}
// 標高の色。濃さは画素ごとの zoom で決まる＝タイルの段の境に色の線が出ない
// 海か陸かは絵の青さで見る（標高の格子は海岸線より粗い＝格子の正負で分けると岸が白く縁取られる）
fn tint(raw: vec3f, h: f32, z: f32, slope: vec2f) -> vec3f {
	// 絵の中で、地の色でも水でもない所＝緑。引いた所では地の色へ戻す（粗い段の絵には緑が無い）
	let land_ = mix(${color(LAND)}, raw, max(smoothstep(F.more.z, F.more.z + ${GREENS.fade}, z), smoothstep(-0.035, 0.0, raw.b - raw.r)));
	let water = smoothstep(0.03, 0.10, land_.b - land_.r); let c = mix(shade(land_, slope * steep(z)), land_, water);
	let wet = mix(vec3f(1.0), sea(min(h, 0.0)), ${fade(SEA_TINT)});
	let dry = mix(vec3f(1.0), mix(land(h), landNear(h), smoothstep(${TINT_NEAR_ZOOM - 1}, ${TINT_NEAR_ZOOM + 0.5}, z)), ${fade(TINT)});
	return c * mix(dry, wet, water);
}
@group(1) @binding(0) var picture: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
@group(1) @binding(2) var slopes: texture_2d<f32>;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) h: f32 };
@vertex fn vs(@location(0) a: vec3f, @location(1) uv: vec2f, @location(2) offset: vec3f, @location(3) h: f32) -> V {
	let p = a + offset; return V(F.clip * vec4f(p, 1.0), uv, p, h);
}
@fragment fn fs(v: V) -> @location(0) vec4f { 
	let m = vec2f(textureDimensions(slopes)); let slope = textureSample(slopes, smp, (v.uv * (m - 2.0) + 1.0) / m).rg;
	let c = tint(textureSample(picture, smp, v.uv).rgb, v.h, F.more.x - log2(length(v.p)), slope);
	return vec4f(haze(c, v.p), 1.0);
}
`;
/** 道：線分 1 本を、地面に寝かせた両端の丸い帯で描く。番号 k＝種類 ×2（縁なら ＋1）＝instance の頭に積む */
export const ROAD = COMMON + byRoad("f32", "width", r => steps(r.width)) + byRoad("f32", "extra", r => r.casing ? steps(r.casing.add) : "0.0") + byRoad("f32", "begin", r => r.from.toFixed(1)) + byRoad("f32", "ends", r => (r.to ?? 99).toFixed(1)) + byRoad("f32", "soft", r => (r.soft ?? 1).toFixed(1)) + byRoad("f32", "edged", r => (r.casing?.from ?? 99).toFixed(1)) + byRoad("vec3f", "fill", r => color(r.color)) + byRoad("vec3f", "edge", r => color(r.casing?.color ?? r.color)) + /* wgsl */`
@group(1) @binding(0) var<uniform> K: vec4u;   // x＝道の種類・y＝縁なら 1
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f, @location(2) @interpolate(flat) size: vec2f, @location(3) @interpolate(flat) run: vec4f };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) a0: vec3f, @location(1) b0: vec3f, @location(2) run: vec4f, @location(3) offset: vec3f, @location(4) up: vec3f) -> V {
	let a = a0 + offset; let b = b0 + offset; let ab = b - a; let len = max(length(ab), 1e-4); let dir = ab / len; let side = normalize(cross(up, dir));
	let q = vec2f(f32(i & 1u), f32(i >> 1u)); let end = select(a, b, q.x > 0.5);
	let far = length(end); let z = F.more.x - log2(far); let px = far / F.more.y;   // px＝この場所の 1 画素（CSS）の m
	var w = width(K.x, z) * smoothstep(begin(K.x, z) - soft(K.x, z), begin(K.x, z), z) * (1.0 - smoothstep(ends(K.x, z), ends(K.x, z) + 1.0, z));
	if (K.y == 1u) { w = select(0.0, (w + extra(K.x, z)) * smoothstep(edged(K.x, z), edged(K.x, z) + 0.5, z), run.y < 0.5); }
	if (run.y > 0.5 && z < ${TUNNEL.from}.0) { w = 0.0; }
	let hw = w * 0.5 * px; let flatness = max(abs(dot(normalize(end), up)), 0.08); let pad = hw + 1.0 * px / flatness;
	let across = (q.y * 2.0 - 1.0) * pad; let turn = select(run.z, run.w, q.x > 0.5); let sign = q.x * 2.0 - 1.0;
	let out = select(-sign * turn * across, sign * pad, turn >= ${ROUND}.0);   // 端：丸いなら余らせ、継ぎ目なら斜めに突き合わせる
	let p = end + dir * out + side * across;
	var pos = F.clip * vec4f(p, 1.0); pos.z *= 1.0015;   // 少しだけ手前へ＝斜面で帯の端が地面に潜らない
	if (w <= 0.01) { pos = vec4f(2.0, 2.0, 2.0, 1.0); }
	return V(pos, vec2f(q.x * len + out, across), p, vec2f(hw, len), run);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let ux = vec2f(dpdx(v.uv.x), dpdy(v.uv.x)); let vx = vec2f(dpdx(v.uv.y), dpdy(v.uv.y));
	let q = vec2f(select(0.0, min(v.uv.x, 0.0), v.run.z >= ${ROUND}.0) + select(0.0, max(v.uv.x - v.size.y, 0.0), v.run.w >= ${ROUND}.0), v.uv.y); let d = length(q);
	let g = select(vec2f(0.0, 1.0), q / d, d > 1e-6); let step = max(length(ux * g.x + vx * g.y), 1e-6);   // 縁の向きに 1 画素（端末）進むと何 m か
	var cover = clamp(0.5 - (d - v.size.x) / step, 0.0, 1.0) * min(1.0, 2.0 * v.size.x / max(length(vx), 1e-6));
	var c = select(fill(K.x, 0.0), edge(K.x, 0.0), K.y == 1u);
	if (v.run.y > 0.5) {   // トンネル＝薄い点線
		let period = ${(TUNNEL.on + TUNNEL.off).toFixed(2)} * 2.0 * v.size.x; let t = abs(fract((v.run.x + clamp(v.uv.x, 0.0, v.size.y)) / period) - 0.5) * period;
		cover *= ${TUNNEL.strength} * clamp(0.5 - (t - ${(TUNNEL.on / 2).toFixed(2)} * 2.0 * v.size.x) / max(length(ux), 1e-6), 0.0, 1.0);
	}
	return vec4f(haze(c, v.p), cover);
}
`;
export const BUILDING = COMMON + /* wgsl */`
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) h: f32 };
@vertex fn vs(@location(0) a: vec4f, @location(1) offset: vec3f, @location(2) up: vec4f, @location(3) tall: f32) -> V {   // up.w＝届いてからの伸び 0〜1
	let least = ${BUILDINGS.tall}.0 * (1.0 - F.sun.w) * (1.0 - F.sun.w);   // 今の zoom で立つ棟の高さの下限
	let rise = select(smoothstep(least * 0.8, least, tall), 1.0, F.sun.w >= 1.0) * up.w;
	// 立つ前は地面に敷いた足形。地面の格子は段ごとに少しずつ高さが違うので、足形は数 m 手前にある物として比べる＝地面と出たり消えたりしない
	let p = a.xyz + offset - up.xyz * a.w * (1.0 - rise); var pos = F.clip * vec4f(p, 1.0);
	let lift = min(${BUILDINGS.lift}.0 * (1.0 - rise) / max(-dot(normalize(p), up.xyz), 0.1), pos.w * 0.5); pos.z *= pos.w / (pos.w - lift);
	return V(pos, p, a.w);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	var n = normalize(cross(dpdx(v.p), dpdy(v.p))); n = select(n, -n, dot(n, v.p) > 0.0);   // 面の向き＝隣の画素との差から（法線を持たない）
	let roof = max(dot(n, F.eye.xyz), 0.0);
	let light = 0.70 + 0.30 * max(dot(n, F.sun.xyz), 0.0) + 0.08 * roof + 0.05 * dot(n, normalize(cross(F.eye.xyz, F.sun.xyz)));   // 最後の項＝陰の 2 面を見分ける
	let foot = mix(0.86, 1.0, smoothstep(0.0, 14.0, v.h + 60.0 * step(0.9, roof)));   // 壁の根元を少し暗く
	return vec4f(haze(F.tone.rgb * light * foot, v.p), 1.0);
}
`;
/** 木と鉄塔：型（高さ 1）を、1 本ごとの足元・高さ・向きへ写す */
export const PROP = COMMON + /* wgsl */`
struct V { @builtin(position) pos: vec4f, @location(0) p: vec3f, @location(1) n: vec3f, @location(2) color: vec4f };
@vertex fn vs(@location(0) a: vec3f, @location(1) n: vec3f, @location(2) foot: vec3f, @location(3) size: vec3f, @location(4) color: vec4f, @location(5) offset: vec3f, @location(6) up: vec4f) -> V {
	let e = normalize(vec3f(-up.y, up.x, 0.0)); let north = cross(up.xyz, e); let c = cos(size.z); let s = sin(size.z);
	let tree = color.a > 0.5; let grow = up.w * select(F.grow.y, F.grow.x, tree);
	let x = e * c + north * s; let y = north * c - e * s;   // 型の x・y の向き
	let wide = size.x * size.y * select(1.0, grow, tree);   // 木は全体が育つ。鉄塔は高さだけ＝真上からは平面図の形
	let p = foot + offset + (x * a.x + y * a.y) * wide + up.xyz * a.z * size.x * max(grow, 0.02);
	var pos = F.clip * vec4f(p, 1.0); pos.z *= select(flat_front(), 0.99, tree);   // 木は 1% 奥として比べる＝樹冠が壁にめり込む所は建物が前
	return V(pos, p, x * n.x + y * n.y + up.xyz * n.z, color);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let n = normalize(v.n); let light = 0.93 + 0.09 * dot(n, F.sun.xyz) + 0.04 * dot(n, F.eye.xyz);
	return vec4f(haze(v.color.rgb * light, v.p), 1.0);
}
`;
/** 電線：1 節を、画面の上で太さの決まった帯にする */
export const WIRE = COMMON + /* wgsl */`
struct V { @builtin(position) pos: vec4f, @location(0) @interpolate(linear) d: f32, @location(1) p: vec3f };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) a0: vec4f, @location(1) b0: vec4f, @location(2) offset: vec3f, @location(3) up: vec4f) -> V {
	var a = a0.xyz + offset - up.xyz * a0.w * (1.0 - F.grow.y); var b = b0.xyz + offset - up.xyz * b0.w * (1.0 - F.grow.y);
	let da = dot(a, F.fwd.xyz); let db = dot(b, F.fwd.xyz); let near = 1.0;   // 目の後ろの分を切る
	if (max(da, db) <= near) { return V(vec4f(2.0, 2.0, 2.0, 1.0), 0.0, a); }
	if (da < near) { a = mix(a, b, (near - da) / (db - da)); } else if (db < near) { b = mix(b, a, (near - db) / (da - db)); }
	let ca = F.clip * vec4f(a, 1.0); let cb = F.clip * vec4f(b, 1.0); let half = vec2f(F.right.w, F.up.w) * F.more.y;   // half＝画面の半分（CSS px）
	let v = (cb.xy / cb.w - ca.xy / ca.w) * half; let dir = v / max(length(v), 1e-6); let end = i > 1u; let w = ${(WIRES.width / 2 + 1).toFixed(2)} * (f32(i & 1u) * 2.0 - 1.0);
	var pos = select(ca, cb, end); pos = vec4f(pos.xy + vec2f(-dir.y, dir.x) * w / half * pos.w, pos.z * flat_front(), pos.w);
	return V(pos, w, select(a, b, end));
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let gap = ${WIRES.gap}.0 * F.more.y / length(v.p);   // 電線どうしの間（CSS px）
	let cover = clamp((${(WIRES.width / 2).toFixed(2)} - abs(v.d)) / max(fwidth(v.d), 1e-6) + 0.5, 0.0, 1.0);
	return vec4f(haze(${color(WIRES.wire)}, v.p), cover * F.grow.z * smoothstep(${WIRES.fade[0]}, ${WIRES.fade[1]}.0, gap));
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
