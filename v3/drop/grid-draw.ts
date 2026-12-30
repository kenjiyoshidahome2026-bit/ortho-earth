// ボクセルを描く（頁の側・初めて開いた時に読み込む）。地図を描き終えた絵の上に、画素ごとに目からの線を進めて、升の値を重ねる。線は、地図の奥行きの所で止める＝山や建物の後ろは隠れる。
// 描き方は V2 の @ortho-earth/voxel（sdk/voxel/src/voxel-gpu.ts）と同じ 3 つ：volume（霧）・blocks（升）・iso（値の等しい面）。
import { dot, ecef, frameAt, len, sub, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Eye } from "../src/camera.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import type { Globe } from "../src/globe.ts";
import { by, cellSize, inverse, ramp } from "./grid.ts";
import type { Grid, Look, M9, Place } from "./grid.ts";

// o・rot＝箱と円柱は、目の位置と向きを格子の座標へ（箱は升・円柱は m）。経緯度の格子は、地球の半径を 1 とした座標のまま
const CODE = (n: Samples): string => /* wgsl */ `
// right.w・up.w＝画面の画素・fwd.w＝向きを測る時のずらし（m）・west.w＝東西の端が在る・east.w＝どの値も同じ濃さ
struct Uni { o: vec3f, kind: u32, r0: vec3f, mode: u32, r1: vec3f, rgba: u32, r2: vec3f, opacity: f32, dims: vec3f, least: f32, lo: vec3f, near: f32, hi: vec3f, most: f32, a: vec4f, b: vec4f, west: vec4f, east: vec4f, ball: vec4f, right: vec4f, up: vec4f, fwd: vec4f, light: vec4f, span: vec4f }
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var vol: texture_3d<f32>;
@group(0) @binding(2) var tint: texture_2d<f32>;
@group(0) @binding(3) var smooth3: sampler;
@group(0) @binding(4) var depth: ${n > 1 ? "texture_depth_multisampled_2d" : "texture_depth_2d"};
const A = 6378137.0; const E2 = 0.00669437999014; const K = 0.99664718933525;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.5, 1.0); }
fn turn360(x: f32) -> f32 { return x - 360.0 * floor(x / 360.0); }
fn local(d: vec3f) -> vec3f { return vec3f(dot(U.r0, d), dot(U.r1, d), dot(U.r2, d)); }
// 格子の座標の点が、どの升か
fn cell(p: vec3f) -> vec3f {
	if (U.kind == 0u) { return p; }
	if (U.kind == 1u) { return vec3f((length(p.xy) - U.a.x) * U.a.y, turn360(degrees(atan2(p.y, p.x)) - U.a.z) * U.a.w, (p.z - U.b.x) * U.b.y); }
	let q = length(p.xy); let s = normalize(vec2f(q * K, p.z)); let n = normalize(vec2f(q - E2 * s.x * s.x * s.x, p.z + E2 / K * s.y * s.y * s.y));
	let h = (q * n.x + p.z * n.y - sqrt(1.0 - E2 * n.y * n.y)) * A; return vec3f(turn360(degrees(atan2(p.y, p.x)) - U.a.x) * U.a.y, (degrees(atan2(n.y, n.x)) - U.a.z) * U.a.w, (h - U.b.x) * U.b.y);
}
fn within(c: vec3f) -> bool { return all(c >= U.lo) && all(c < U.hi); }
// x＝値 0〜1・y＝空でない割合
fn seen(s: vec4f) -> vec2f { return vec2f(s.r / max(s.g, 1e-3), s.g); }
fn at(c: vec3f) -> vec4f { return textureSampleLevel(vol, smooth3, c / U.dims, 0.0); }
fn value(c: vec3f) -> f32 { let s = at(c); if (U.rgba == 1u) { return s.a; } let v = seen(s); return select(-1.0, v.x, v.y > 0.5); }
fn solid(c: vec3f) -> bool { if (!within(c)) { return false; } let s = textureLoad(vol, vec3i(c), 0); if (U.rgba == 1u) { return s.a > 0.5; } return s.g > 0.5 && s.r >= U.least; }
// span＝このタイルの値の位置を、描いているタイル全部の値の幅の中の位置に
fn paint(x: f32) -> vec4f { let v = clamp(x * U.span.x + U.span.y, 0.0, 1.0); return textureSampleLevel(tint, smooth3, vec2f(v * 255.0 / 256.0 + 0.5 / 256.0, 0.5), 0.0); }
// 楕円体を高さ h だけ広げた面との交わり。y が x より小さければ、当たらない
fn ball(d: vec3f, h: f32) -> vec2f { let r = 1.0 + h / A; let k = vec3f(1.0, 1.0, r / (K + h / A)); let p = U.o * k; let q = d * k; let a = dot(q, q); let b = dot(p, q); let x = b * b - a * (dot(p, p) - r * r); if (x <= 0.0) { return vec2f(1.0, 0.0); } let s = sqrt(x); return vec2f(-b - s, -b + s) / a; }
fn beyond(n: vec3f, d: vec3f, s: vec2f) -> vec2f { let a = dot(n, d); let b = -dot(n, U.o) / a; if (a > 0.0) { return vec2f(max(s.x, b), s.y); } return vec2f(s.x, min(s.y, b)); }
fn lit(c: vec4f, n: vec3f) -> vec4f { return vec4f(c.rgb * (0.62 + 0.38 * max(dot(n, U.light.xyz), 0.0)), 1.0) * U.opacity; }
@fragment fn fs(@builtin(position) at2: vec4f) -> @location(0) vec4f {
	let ndc = vec2f(at2.x / U.right.w * 2.0 - 1.0, 1.0 - at2.y / U.up.w * 2.0); let w = normalize(U.fwd.xyz + U.right.xyz * ndc.x + U.up.xyz * ndc.y); let d = local(w);
	let e = dot(w, U.ball.xyz); let g = e * e - dot(U.ball.xyz, U.ball.xyz) + U.ball.w * U.ball.w; if (g <= 0.0) { discard; }
	var s = vec2f(max(e - sqrt(g), 0.0), e + sqrt(g)); var gap = vec2f(1.0, 0.0);
	if (U.kind == 0u) { let i = 1.0 / d; let x = (U.lo - U.o) * i; let y = (U.hi - U.o) * i; let a = min(x, y); let b = max(x, y); s = vec2f(max(s.x, max(a.x, max(a.y, a.z))), min(s.y, min(b.x, min(b.y, b.z)))); }
	else if (U.kind == 1u) {
		let a = dot(d.xy, d.xy); let b = dot(U.o.xy, d.xy); let x = b * b - a * (dot(U.o.xy, U.o.xy) - U.b.w * U.b.w); if (x < 0.0) { discard; } let r = sqrt(x); if (a > 1e-12) { s = vec2f(max(s.x, (-b - r) / a), min(s.y, (-b + r) / a)); }
		let z0 = (U.b.x - U.o.z) / d.z; let z1 = (U.b.z - U.o.z) / d.z; if (abs(d.z) > 1e-9) { s = vec2f(max(s.x, min(z0, z1)), min(s.y, max(z0, z1))); }
	} else {
		let o = ball(d, U.b.z); if (o.y <= o.x) { discard; } s = vec2f(max(s.x, o.x), min(s.y, o.y)); gap = ball(d, U.b.x);
		if (U.west.w > 0.5) { s = beyond(U.west.xyz, d, s); s = beyond(U.east.xyz, d, s); }
	}
	let far = textureLoad(depth, vec2i(at2.xy), 0); if (far > 0.0) { s.y = min(s.y, U.near / far / dot(w, U.fwd.xyz)); } if (gap.y > gap.x && s.x >= gap.x) { s.x = max(s.x, gap.y); } if (s.y <= s.x) { discard; }
	// 1 歩＝半升（升を塗る時は 1/4）。升の向きは場所で変わるので、歩くたびに合わせ直す
	let want = select(0.5, 0.25, U.mode == 1u); let least = (s.y - s.x) / U.most; let probe = U.fwd.w;
	let c0 = cell(U.o + d * (s.x + probe)); let v0 = abs(cell(U.o + d * (s.x + 2.0 * probe)) - c0) / probe; var step = max(least, want / max(max(v0.x, max(v0.y, v0.z)), 1e-9)); let noise = fract(sin(dot(at2.xy, vec2f(12.9898, 78.233))) * 43758.5453);
	var t = s.x + min(step, (s.y - s.x) * 0.5) * (0.25 + 0.5 * noise); var was = s.x; var c = cell(U.o + d * s.x); var out = vec4f(0.0); var ago = -2.0;
	for (var i = 0u; i < 2048u; i++) {
		if (t >= s.y || f32(i) > U.most * 1.5) { break; }
		if (gap.y > gap.x && t > gap.x && t < gap.y) { t = gap.y + step * 0.5; was = gap.y; c = cell(U.o + d * was); ago = -2.0; continue; }
		let n = cell(U.o + d * t); var m = abs(n - c); if (U.kind > 0u) { if (U.kind == 1u) { m.y = min(m.y, 360.0 * U.a.w - m.y); } else { m.x = min(m.x, 360.0 * U.a.y - m.x); } } let moved = max(m.x, max(m.y, m.z)); let gone = t - was;
		if (within(n)) {
			if (U.mode == 0u) {
				let q = at(n); var col = q.rgb / max(q.a, 1e-3); var a = q.a; if (U.rgba == 0u) { let v = seen(q); let p = paint(v.x); col = p.rgb; a = select(0.0, p.a * v.y, v.x >= U.least); }
				if (U.east.w > 0.5 && a > 0.0) { a = 1.0; } a = 1.0 - pow(1.0 - min(a * U.opacity, 0.999), min(moved, 8.0) * 2.0); out += (1.0 - out.a) * vec4f(col * a, a); if (out.a > 0.985) { break; }
			} else if (U.mode == 1u) {
				if (solid(n)) {
					var a = was; var b = t; var k = c; for (var j = 0u; j < 7u; j++) { let h = 0.5 * (a + b); let q = cell(U.o + d * h); if (solid(q)) { b = h; } else { a = h; k = q; } } let hit = cell(U.o + d * b); var u = abs(floor(hit) - floor(k)); if (all(u == vec3f(0.0))) { let g = abs(hit - round(hit)); u = vec3f(f32(g.x <= min(g.y, g.z)), f32(g.y < min(g.x, g.z)), 0.0); } let side = select(select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), u.y > 0.0), vec3f(1.0, 0.0, 0.0), u.x > 0.0);   // 初めから中にいた時は、一番近い升の境
					let q = textureLoad(vol, clamp(vec3i(hit), vec3i(0), vec3i(U.dims) - 1), 0); out = lit(select(vec4f(paint(seen(q).x).rgb, 1.0), vec4f(q.rgb / max(q.a, 1e-3), 1.0), U.rgba == 1u), facing(d, w, b, side)); break;
				}
			} else {
				// 範囲の端で切れている所は、切り口を中の値の色で塗ってふさぐ（目が中にある時は、ふさがない）
				let v = value(n); if (ago < -0.5 && v >= U.least && was > 0.0) { let g = min(abs(n - U.lo), abs(U.hi - n)); let side = select(select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), g.y < g.z), vec3f(1.0, 0.0, 0.0), g.x < min(g.y, g.z)); let q = at(n); out = lit(select(vec4f(paint(seen(q).x).rgb, 1.0), vec4f(q.rgb / max(q.a, 1e-3), 1.0), U.rgba == 1u), facing(d, w, t, side)); break; }
				if (ago > -1.5 && (ago < U.least) != (v < U.least) && min(ago, v) > -0.5) {
					var a = was; var b = t; let up = v >= U.least; for (var j = 0u; j < 7u; j++) { let h = 0.5 * (a + b); if ((value(cell(U.o + d * h)) >= U.least) == up) { b = h; } else { a = h; } } let hit = cell(U.o + d * b);
					let k = vec3f(value(hit + vec3f(0.5, 0.0, 0.0)) - value(hit - vec3f(0.5, 0.0, 0.0)), value(hit + vec3f(0.0, 0.5, 0.0)) - value(hit - vec3f(0.0, 0.5, 0.0)), value(hit + vec3f(0.0, 0.0, 0.5)) - value(hit - vec3f(0.0, 0.0, 0.5)));
					let q = at(hit); out = lit(select(vec4f(paint(U.least).rgb, 1.0), vec4f(q.rgb / max(q.a, 1e-3), 1.0), U.rgba == 1u), facing(d, w, b, k)); break;
				} ago = v;
			}
		} else { ago = -2.0; }
		step = max(least, min(2.0 * gone, want * gone / max(moved, 1e-6))); was = t; c = n; t += max(step, 1e-2 * U.fwd.w);
	}
	if (out.a < 1.0 / 255.0) { discard; } return out;
}
// 升の座標での向き k を、地球の座標の向きに（少しずらした 3 点の升の差から）。目の方を向ける
fn facing(d: vec3f, w: vec3f, t: f32, k: vec3f) -> vec3f {
	let e = U.fwd.w; let c = cell(U.o + d * t); let g = vec3f(dot(k, cell(U.o + d * t + local(vec3f(e, 0.0, 0.0))) - c), dot(k, cell(U.o + d * t + local(vec3f(0.0, e, 0.0))) - c), dot(k, cell(U.o + d * t + local(vec3f(0.0, 0.0, e))) - c)); if (dot(g, g) < 1e-20) { return -w; } let n = normalize(g); return select(n, -n, dot(n, w) > 0.0);
}
`;

/** 32 ビットの小数では、地球の半径を 1 とした座標は 0.5m ほど震える。小さい経緯度の格子（1.5km まで・丸みは 0.3m に満たない）は、箱とみなす */
function slab(p: Place, r: number): GridMesh["near"] {
	if (p.type !== "region" || r > 1500) return null;
	const lon = p.west + p.wide / 2,
		lat = p.south + p.tall / 2,
		mid = (p.low + p.high) / 2,
		x = sub(ecef(p.west + p.wide, lat, mid), ecef(p.west, lat, mid)),
		y = sub(ecef(lon, p.south + p.tall, mid), ecef(lon, p.south, mid)),
		z = sub(ecef(lon, lat, p.high), ecef(lon, lat, p.low)),
		c = ecef(lon, lat, mid);
	return { type: "box", m: [...x, 0, ...y, 0, ...z, 0, ...c.map((v, i) => v - (x[i] + y[i] + z[i]) / 2), 1] };
}
interface GridMesh {
	grid: Grid;
	/** 小さい経緯度の格子を、箱とみなした物 */ near: Extract<Place, { type: "box" }> | null;
	bytes: number;
	tex: GPUTexture;
	tint: GPUTexture;
	uni: GPUBuffer;
	inv: M9 | null;
	cell: number;
	frame: number;
	group: GPUBindGroup | null;
	depth: GPUTexture | null;
	destroy(): void;
}
const D = Math.PI / 180,
	A = 6378137,
	OPACITY = 0.35,
	/** 光の当たる向き（北西の上） */ SUN: V3 = [-0.35, 0.45, 0.82];
/** 円い範囲が収まる、画面の四角（画素）。目が中に在れば、画面の全部。画面の外は null */
export function patchOf(eye: Eye, center: V3, r: number, w: number, h: number): [number, number, number, number] | null {
	const o = sub(center, eye.pos),
		z = dot(o, eye.fwd),
		k = (eye.focal * w) / eye.w,
		side = (x: number, most: number): [number, number] | null => {
			const d = Math.hypot(x, z);
			if (d <= r) return [0, most];
			const a = Math.atan2(x, z),
				b = Math.asin(r / d),
				at = (q: number, end: number): number =>
					Math.abs(q) >= Math.PI / 2 ? end : Math.min(most, Math.max(0, most / 2 + k * Math.tan(q)));
			if (a - b >= Math.PI / 2 || a + b <= -Math.PI / 2) return null;
			const lo = Math.floor(at(a - b, a - b < 0 ? 0 : most)),
				hi = Math.ceil(at(a + b, a + b > 0 ? most : 0));
			return hi > lo ? [lo, hi] : null;
		};
	const x = side(dot(o, eye.right), w),
		y = side(-dot(o, eye.up), h);
	return x && y && [x[0], y[0], x[1] - x[0], y[1] - y[0]];
}
export class GridVeil implements Veil {
	/** 今描く物 */ shown: GridMesh[] = [];
	look: Look;
	private device: GPUDevice;
	private pipes: Record<Samples, GPURenderPipeline> | null = null;
	private layouts: Record<Samples, GPUBindGroupLayout>;
	private samplers: GPUSampler[];
	private list = new Set<GridMesh>();
	private dead = false;
	constructor({ device, format }: Paint, look: Look, ready: () => void) {
		this.device = device;
		this.look = look;
		const F = GPUShaderStage.FRAGMENT,
			V = GPUShaderStage.VERTEX,
			layout = (n: Samples) =>
				device.createBindGroupLayout({
					entries: [
						{ binding: 0, visibility: F | V, buffer: {} },
						{ binding: 1, visibility: F, texture: { viewDimension: "3d" } },
						{ binding: 2, visibility: F, texture: {} },
						{ binding: 3, visibility: F, sampler: {} },
						{ binding: 4, visibility: F, texture: { sampleType: "depth", multisampled: n > 1 } },
					],
				});
		this.layouts = { 1: layout(1), 4: layout(4) };
		this.samplers = (["clamp-to-edge", "repeat"] as const).map((addressModeU) =>
			device.createSampler({ addressModeU, minFilter: "linear", magFilter: "linear" }),
		);
		const blend: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
		const pipe = (n: Samples) => {
			const module = device.createShaderModule({ code: CODE(n) });
			return device.createRenderPipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [this.layouts[n]] }),
				vertex: { module },
				fragment: { module, targets: [{ format, blend: { color: blend, alpha: blend } }] },
			});
		};
		void Promise.all([pipe(1), pipe(4)])
			.then(([one, four]) => {
				if (this.dead) return;
				this.pipes = { 1: one, 4: four };
				ready();
			})
			.catch((e) => {
				if (!this.dead) console.warn(`Grid: ${e}`);
			});
	}
	add(grid: Grid): GridMesh {
		const { device } = this,
			{ dims, place: p } = grid,
			usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
			tex = device.createTexture({ size: dims, dimension: "3d", format: grid.rgba ? "rgba8unorm" : "rg8unorm", usage }),
			tint = device.createTexture({ size: [256, 1], format: "rgba8unorm", usage }),
			uni = device.createBuffer({ size: 288, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		device.queue.writeTexture({ texture: tint }, ramp(this.look.colors), {}, [256, 1]);
		const small = slab(p, grid.r),
			m: GridMesh = {
				grid,
				bytes: dims[0] * dims[1] * dims[2] * (grid.rgba ? 4 : 2),
				tex,
				tint,
				uni,
				near: small,
				inv: small ? inverse(small.m) : p.type === "region" ? null : inverse(p.m),
				cell: Math.min(...cellSize(p, dims)),
				frame: -1,
				group: null,
				depth: null,
				destroy: () => {
					this.list.delete(m);
					this.shown = this.shown.filter((q) => q !== m);
					tex.destroy();
					tint.destroy();
					uni.destroy();
				},
			};
		this.list.add(m);
		this.show(m, 0);
		return m;
	}
	/** コマを替える。空の升の色が隣に滲まないよう、空かどうかも一緒に入れる */
	show(m: GridMesh, frame: number): void {
		if (m.frame === frame) return;
		m.frame = frame;
		const a = m.grid.frames[frame],
			[w, h, d] = m.grid.dims,
			k = m.grid.rgba ? 4 : 2,
			sheet = w * h,
			some = Math.max(1, Math.min(d, Math.floor(16e6 / sheet))),
			out = new Uint8Array(sheet * some * k);
		for (let z = 0; z < d; z += some) {
			const n = Math.min(some, d - z),
				from = z * sheet;
			if (m.grid.rgba)
				for (let i = 0; i < sheet * n; i++) {
					const o = 4 * (from + i),
						q = a[o + 3];
					for (let c = 0; c < 3; c++) out[4 * i + c] = Math.round((a[o + c] * q) / 255);
					out[4 * i + 3] = q;
				}
			else
				for (let i = 0; i < sheet * n; i++) {
					const v = a[from + i];
					out[2 * i] = v ? Math.round(((v - 1) * 255) / 254) : 0;
					out[2 * i + 1] = v ? 255 : 0;
				}
			this.device.queue.writeTexture({ texture: m.tex, origin: [0, 0, z] }, out, { bytesPerRow: w * k, rowsPerImage: h }, [w, h, n]);
		}
	}
	prepare(): void {}
	draw(): void {}
	over(enc: GPUCommandEncoder, view: GPUTextureView, depth: GPUTexture, eye: Eye, w: number, h: number, near: number, n: Samples): void {
		if (!this.pipes || !this.shown.length) return;
		const far = (m: GridMesh): number => len(sub(m.grid.center, eye.pos));
		let p: GPURenderPassEncoder | null = null;
		const span: [number, number] = [
			Math.min(...this.shown.map((m) => m.grid.range[0])),
			Math.max(...this.shown.map((m) => m.grid.range[1])),
		];
		for (const m of this.shown.sort((a, b) => far(b) - far(a))) {
			const box = patchOf(eye, m.grid.center, m.grid.r, w, h);
			if (!box) continue;
			if (m.depth !== depth) {
				m.depth = depth;
				const turns = !m.near && m.grid.place.type === "region" && m.grid.place.wide > 359.9;
				m.group = this.device.createBindGroup({
					layout: this.layouts[n],
					entries: [
						{ binding: 0, resource: { buffer: m.uni } },
						{ binding: 1, resource: m.tex.createView() },
						{ binding: 2, resource: m.tint.createView() },
						{ binding: 3, resource: this.samplers[+turns] },
						{ binding: 4, resource: depth.createView({ aspect: "depth-only" }) },
					],
				});
			}
			this.aim(m, span, eye, w, h, near, n);
			if (!p) {
				p = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "load", storeOp: "store" }] });
				p.setPipeline(this.pipes[n]);
			}
			p.setScissorRect(...box);
			p.setBindGroup(0, m.group!);
			p.draw(3);
		}
		p?.end();
	}
	private aim(
		{ grid: g, near: small, inv, cell, uni }: GridMesh,
		[from, to]: [number, number],
		eye: Eye,
		w: number,
		h: number,
		near: number,
		n: Samples,
	): void {
		const { look: l } = this,
			{
				dims: d,
				range: [lo, hi],
			} = g,
			p = small ?? g.place,
			f = new Float32Array(72),
			u = new Uint32Array(f.buffer),
			mode = ["volume", "blocks", "iso"].indexOf(l.mode),
			put = (i: number, ...v: number[]): void => f.set(v, i),
			flat = d[2] === 1 && !g.rgba,
			tx = eye.w / 2 / eye.focal,
			ty = eye.h / 2 / eye.focal;
		if (p.type === "region") {
			put(0, ...eye.pos.map((v) => v / A));
			put(4, 1 / A);
			put(9, 1 / A);
			put(14, 1 / A);
			put(28, p.west, d[0] / p.wide, p.south, d[1] / p.tall);
			put(32, p.low, d[2] / (p.high - p.low), p.high);
			const e = (p.west + p.wide) * D,
				s = p.west * D;
			if (p.wide < 179) {
				put(36, -Math.sin(s), Math.cos(s), 0, 1);
				put(40, Math.sin(e), -Math.cos(e), 0);
			}
		} else {
			const k = p.type === "box" ? d : [1, 1, 1],
				o = by(inv!, sub(eye.pos, p.m.slice(12, 15) as V3));
			for (let i = 0; i < 3; i++) {
				f[i] = o[i] * k[i];
				put(4 + 4 * i, ...[0, 1, 2].map((j) => inv![3 * i + j] * k[i]));
			}
			if (p.type === "cylinder") {
				put(28, p.radius[0], d[0] / (p.radius[1] - p.radius[0]), p.from, d[1] / p.turn);
				put(32, p.low, d[2] / (p.high - p.low), p.high, p.radius[1]);
			}
		}
		u[3] = p.type === "box" ? 0 : p.type === "cylinder" ? 1 : 2;
		u[7] = mode;
		u[11] = +g.rgba;
		f[15] = l.opacity ?? (mode ? 1 : flat ? 0.75 : g.rgba ? 1 : OPACITY);
		put(16, ...d, g.rgba ? 0.5 : l.least === null ? (mode === 2 ? ((from + to) / 2 - lo) / (hi - lo) : 0) : (l.least - lo) / (hi - lo));
		const c = l.clip ?? [0, 1, 0, 1, 0, 1];
		put(20, ...d.map((v, i) => v * c[2 * i]), near);
		put(24, ...d.map((v, i) => v * c[2 * i + 1]), n > 1 ? 640 : 256);
		f[43] = +flat;
		put(44, ...sub(g.center, eye.pos), g.r);
		put(48, ...eye.right.map((v) => v * tx), w);
		put(52, ...eye.up.map((v) => v * ty), h);
		put(56, ...eye.fwd, p.type === "region" ? Math.max(8, 0.05 * cell) : 0.05 * cell);
		const { e, n: north, u: top } = this.frame(g);
		put(60, ...unit([0, 1, 2].map((i) => e[i] * SUN[0] + north[i] * SUN[1] + top[i] * SUN[2]) as V3));
		put(64, (hi - lo) / (to - from), (lo - from) / (to - from));
		this.device.queue.writeBuffer(uni, 0, f);
	}
	private frame(g: Grid): { e: V3; n: V3; u: V3 } {
		const [w, s, e, n] = g.bounds;
		return frameAt((w + e) / 2, (s + n) / 2);
	}
	destroy(): void {
		this.dead = true;
		for (const m of [...this.list]) m.destroy();
		this.shown = [];
	}
}
export type { GridMesh };
export const gridVeil = (globe: Globe, look: Look): GridVeil => new GridVeil(globe.brush, look, () => globe.redraw());
