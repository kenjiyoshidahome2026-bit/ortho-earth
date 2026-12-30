// Cesium の積雲（CloudCollection）を描く。式は CesiumJS 1.146（Apache-2.0）の CloudCollectionFS・CloudNoiseFS の写しで、WGSL に直しただけ。
// 雲＝目に向いた四角。その中で小さな楕円体へ光線を飛ばし、Gardner の雲の式と、3 段の Worley ノイズで縁を崩す。ノイズの絵は、作り方（detail・offset）ごとに 1 度だけ焼く。
import type { Eye } from "../src/camera.ts";
import type { Extra } from "../src/globe.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import { dot, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";

export interface CloudLayer {
	n: number;
	/** 地球の中心から測った、初めの雲の所（m）と、そこからのずれ */ origin: number[];
	pos: Float32Array;
	/** 四角の幅と高さ（m） */ scale: Float32Array;
	/** 楕円体の大きさ */ maxSize: Float32Array;
	/** 切り口 0〜1（負＝切らない） */ slice: Float32Array;
	bright: Float32Array;
	rgba: Uint8Array;
	noise: { detail: number; offset: number[] };
}
/** ノイズ：1 辺 128 の立体を、4 段に並べた 1 枚の絵 */
const SIDE = 128,
	ROWS = 4,
	WIDE = (SIDE * SIDE) / ROWS,
	HIGH = SIDE * ROWS;
const NOISE = /* wgsl */ `
@group(0) @binding(0) var<uniform> N: vec4f;   // xyz＝ずれ・w＝細かさ
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0); }
fn wrapped(v: vec3f, l: f32) -> vec3f { return v - l * floor(v / l); }
fn random3(p: vec3f) -> vec3f {
	let a = dot(p, vec3f(127.1, 311.7, 932.8)); let b = dot(p, vec3f(269.5, 183.3, 421.4));
	return fract(vec3f(sin(a - b), cos(a * b), a * b));
}
fn worley(p: vec3f, freq: f32) -> f32 {
	let center = floor(p * freq); let inside = fract(p * freq); var near = 1000.0;
	for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
		let o = vec3f(f32(x), f32(y), f32(z)); let cell = wrapped(center + o, ${SIDE}.0 / N.w) + floor(N.xyz / N.w);
		near = min(near, length(inside - o - random3(cell)));
	} } }
	return near;
}
fn layers(p: vec3f, scale: f32) -> f32 {
	var noise = 0.0; var freq = 1.0; var keep = 0.625;
	for (var i = 0; i < 3; i++) { noise += worley(p * scale, freq * scale) * keep; keep *= 0.5; freq *= 2.0; }
	return clamp(noise, 0.0, 1.0);
}
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
	let c = floor(at.xy / ${SIDE}.0); let q = at.xy - c * ${SIDE}.0;
	let p = vec3f(q, c.x + c.y * ${SIDE / ROWS}.0) / N.w;
	return vec4f(layers(p, 1.0), layers(p, 2.0), layers(p, 3.0), 1.0);
}`;
const CODE = /* wgsl */ `
struct Uni { right: vec4f, up: vec4f, fwd: vec4f };   // 目の向き・right.w, up.w＝1 m 先の 1 m が画面のどれだけか・fwd.w＝奥行きの元
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var noise: texture_2d<f32>;
struct V { @builtin(position) pos: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) size: vec4f, @location(2) @interpolate(flat) color: vec4f, @location(3) @interpolate(flat) more: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) center: vec4f, @location(1) box: vec4f, @location(2) size: vec4f, @location(3) color: vec4f) -> V {
	let q = vec2f(f32(i & 1u), f32(i >> 1u)) - 0.5; let x = dot(center.xyz, U.right.xyz) + q.x * box.x; let y = dot(center.xyz, U.up.xyz) + q.y * box.y;
	return V(vec4f(x * U.right.w, y * U.up.w, U.fwd.w, dot(center.xyz, U.fwd.xyz)), q, size, color, box.zw);
}
fn texel(p: vec3f) -> vec4f {
	let q = p - ${SIDE}.0 * floor(p / ${SIDE}.0); let col = q.z % ${SIDE / ROWS}.0; let row = floor(q.z / ${SIDE / ROWS}.0);
	return textureLoad(noise, vec2i(vec2f(q.x + col * ${SIDE}.0, q.y + row * ${SIDE}.0)), 0);
}
fn rough(p: vec3f) -> vec4f {
	let r = p + ${SIDE / 2}.0; let f = fract(r); let v = floor(r); let o = vec2f(0.0, 1.0);
	let a = mix(mix(texel(v), texel(v + o.yxx), f.x), mix(texel(v + o.xyx), texel(v + o.yyx), f.x), f.y);
	let b = mix(mix(texel(v + o.xxy), texel(v + o.yxy), f.x), mix(texel(v + o.xyy), texel(v + 1.0), f.x), f.y);
	return mix(a, b, f.z);
}
const PI = 3.141592653589793; const LIGHT = vec3f(0.16169041669, -0.80845208345, 0.56591645842);   // normalize(0.2, −1, 0.7)
fn texture_of(p: vec3f) -> f32 {
	var sum = vec2f(0.0); var c = 0.8; var f = vec2f(0.6);
	for (var i = 0; i < 5; i++) { let s = PI / 2.0 * sin(f.yx * p.yx) + PI * sin(f.x * p.z); c *= 0.707; f *= 2.0; sum += c * sin(f * p.xy + s) + 0.6; }
	return 0.1 * sum.x * sum.y;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let scale = 0.82 * v.size.xyz; if (scale.x <= 0.01 || scale.y < 0.01 || scale.z < 0.01) { discard; }
	let eye = vec3f(0.0, 0.0, -10.0 - max(scale.z - 10.0, 0.0)); let dir = normalize(vec3f(v.size.xy * v.at, 1.0) - eye);
	let o = eye / scale; let d = dir / scale; let a = dot(d, d); let b = dot(o, d); let disc = b * b - a * (dot(o, o) - 0.25); if (disc < 0.0) { discard; }
	var t = (-b - sqrt(disc)) / a; if (t < 0.0) { t = (-b + sqrt(disc)) / a; }
	var p = o + t * d; if (v.size.w >= 0.0) { p.z = v.size.w / 2.0 - 0.5; if (length(p) > 0.5) { discard; } }
	let normal = normalize(p); p = (p - 0.01 * normal) * scale;
	let diffuse = clamp(dot(normal, -LIGHT), 0.0, 1.0); let shine = pow(dot(LIGHT, dir), 2.0);
	let light = 0.5 * (0.6 * (0.75 * diffuse + 0.25 * shine) + 0.4 * texture_of(p)) + 0.5;
	let w = rough(v.more.y * p); let face = clamp(dot(normal, -dir), 0.0, 1.0); let edge = 0.5 - face;
	let thick = (pow(face, 3.0) - w.x) * 1.3 - min(edge * w.y, 0.0) - 0.8 * (edge + 0.25) * w.z;
	let shade = clamp(mix(1.0 - 0.8 * w.x * w.x, 1.0, diffuse * thick) + 0.2, 0.3, 1.0);
	let c = vec4f(mix(vec3f(0.5), vec3f(shade * light * clamp(v.more.x, 0.1, 1.0)), 1.15), clamp(thick, 0.0, 1.0)) * v.color;
	if (c.a < 0.01) { discard; }
	return vec4f(clamp(c.rgb, vec3f(0.0), vec3f(1.0)) * c.a, c.a);
}`;
const STRIDE = 16;
interface Held {
	layer: CloudLayer;
	on: boolean;
	noise: string;
}
export class Clouds implements Veil, Extra {
	readonly veil = this;
	readonly aloft = true;
	private paint: Paint;
	private held = new Map<string, Held>();
	private noises = new Map<string, { tex: GPUTexture; group: GPUBindGroup }>();
	private pipes: Record<Samples, GPURenderPipeline>;
	private baker: GPURenderPipeline;
	private layout: GPUBindGroupLayout;
	private uni: GPUBuffer;
	private table: GPUBuffer | null = null;
	private runs: { noise: string; first: number; count: number }[] = [];
	constructor(paint: Paint) {
		this.paint = paint;
		const { device, format, depthFormat } = paint,
			module = device.createShaderModule({ code: CODE }),
			bake = device.createShaderModule({ code: NOISE }),
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
		this.layout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			],
		});
		const pipe = (count: Samples): GPURenderPipeline =>
			device.createRenderPipeline({
				layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
				vertex: {
					module,
					buffers: [
						{
							arrayStride: STRIDE * 4,
							stepMode: "instance",
							attributes: [0, 1, 2, 3].map((i) => ({ shaderLocation: i, offset: 16 * i, format: "float32x4" as const })),
						},
					],
				},
				fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
				primitive: { topology: "triangle-strip" },
				multisample: { count },
				depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "greater" },
			});
		this.pipes = { 1: pipe(1), 4: pipe(4) };
		this.baker = device.createRenderPipeline({
			layout: "auto",
			vertex: { module: bake },
			fragment: { module: bake, targets: [{ format: "rgba8unorm" }] },
		});
		this.uni = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	}
	set(q: string, layer: CloudLayer): void {
		const { detail, offset } = layer.noise;
		this.held.set(q, { layer, on: this.held.get(q)?.on ?? true, noise: [Math.max(1, detail), ...offset].join() });
	}
	show(q: string, on: boolean): void {
		const h = this.held.get(q);
		if (h) h.on = on;
	}
	remove(q: string): void {
		this.held.delete(q);
	}
	private bake(enc: GPUCommandEncoder, key: string): void {
		if (this.noises.has(key)) return;
		const { device } = this.paint,
			[detail, x, y, z] = key.split(",").map(Number),
			how = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
			tex = device.createTexture({
				size: [WIDE, HIGH],
				format: "rgba8unorm",
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
			}),
			view = tex.createView();
		device.queue.writeBuffer(how, 0, new Float32Array([x, y, z, detail]));
		const p = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }] });
		p.setPipeline(this.baker);
		p.setBindGroup(
			0,
			device.createBindGroup({ layout: this.baker.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: how } }] }),
		);
		p.draw(3);
		p.end();
		this.noises.set(key, {
			tex,
			group: device.createBindGroup({
				layout: this.layout,
				entries: [
					{ binding: 0, resource: { buffer: this.uni } },
					{ binding: 1, resource: view },
				],
			}),
		});
	}
	prepare(enc: GPUCommandEncoder, eye: Eye, _w: number, _h: number, near: number): void {
		this.runs = [];
		if (eye.flat) return;
		const { device } = this.paint,
			rows: number[] = [],
			shown = [...this.held.values()].filter((h) => h.on && h.layer.n);
		for (const { layer: l, noise } of shown) {
			this.bake(enc, noise);
			const first = rows.length / STRIDE,
				away = Array.from({ length: l.n }, (_, i) => sub([0, 1, 2].map((k) => l.origin[k] + l.pos[3 * i + k]) as V3, eye.pos)),
				far = away.map((p) => dot(p, eye.fwd)),
				order = far.map((_, i) => i).filter((i) => far[i] > 0 && l.rgba[4 * i + 3]);
			order.sort((a, b) => far[b] - far[a]); // 遠い物から重ねる
			for (const i of order)
				rows.push(
					...away[i],
					0,
					...l.scale.subarray(2 * i, 2 * i + 2),
					l.bright[i],
					l.noise.detail,
					...l.maxSize.subarray(3 * i, 3 * i + 3),
					l.slice[i],
					...Array.from(l.rgba.subarray(4 * i, 4 * i + 4), (v) => v / 255),
				);
			if (order.length) this.runs.push({ noise, first, count: order.length });
		}
		for (const [key, n] of this.noises)
			if (![...this.held.values()].some((h) => h.noise === key)) {
				this.noises.delete(key);
				n.tex.destroy();
			}
		if (!rows.length) return;
		const data = new Float32Array(rows);
		if (!this.table || this.table.size < data.byteLength) {
			this.table?.destroy();
			this.table = device.createBuffer({ size: 2 * data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		}
		device.queue.writeBuffer(this.table, 0, data);
		device.queue.writeBuffer(
			this.uni,
			0,
			new Float32Array([...eye.right, (2 * eye.focal) / eye.w, ...eye.up, (2 * eye.focal) / eye.h, ...eye.fwd, near]),
		);
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		if (!this.runs.length || !this.table) return;
		p.setPipeline(this.pipes[n]);
		p.setVertexBuffer(0, this.table);
		for (const r of this.runs) {
			p.setBindGroup(0, this.noises.get(r.noise)!.group);
			p.draw(4, r.count, 0, r.first);
		}
	}
	destroy(): void {
		for (const n of this.noises.values()) n.tex.destroy();
		this.noises.clear();
		this.held.clear();
		this.runs = [];
		this.uni.destroy();
		this.table?.destroy();
	}
}
