// 画面に固定の升の集計（deck.gl の ScreenGridLayer の相当）。点を毎コマ画面へ移して升ごとに数え、値 ÷ 一番大きい値で色の段を選ぶ。決まりと既定の色は V2（packages/globe の screengrid-gl.ts）と同じ。
import type { Eye } from "../src/camera.ts";
import { toScreen } from "../src/camera.ts";
import type { Extra } from "../src/globe.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import { ecef } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Feature } from "../src/overlay.ts";
import { packed, rgba } from "./bake.ts";
import type { Color } from "./bake.ts";
import { pointsOf, weightFn } from "./cells.ts";
import type { CellWeight, PointSrc } from "./cells.ts";

export interface ScreenStyle {
	/** 升の 1 辺（CSS px） */ cellPx?: number;
	colorRange?: Color[];
	weight?: CellWeight;
	agg?: "sum" | "count" | "max";
	opacity?: number;
	/** 升の間（CSS px） */ gap?: number;
}
export const RANGE: Color[] = [
	[255, 255, 178, 40],
	[254, 217, 118, 120],
	[254, 178, 76, 170],
	[253, 141, 60, 200],
	[240, 59, 32, 230],
	[189, 0, 38, 255],
];
export interface Tally {
	cols: number;
	rows: number;
	cell: number;
	count: Uint32Array;
	value: Float64Array;
	max: number;
}
/** 点（地球の中心から）→ 升ごとの数と値。地球の裏の点は数えない */
export function tally(at: Float64Array, weight: Float64Array, eye: Eye, cell: number, agg: NonNullable<ScreenStyle["agg"]>): Tally {
	const cols = Math.ceil(eye.w / cell),
		rows = Math.ceil(eye.h / cell),
		count = new Uint32Array(cols * rows),
		value = new Float64Array(cols * rows);
	let max = 0;
	for (let i = 0; i < weight.length; i++) {
		const p: V3 = [at[3 * i], at[3 * i + 1], at[3 * i + 2]];
		if (p[0] * (eye.pos[0] - p[0]) + p[1] * (eye.pos[1] - p[1]) + p[2] * (eye.pos[2] - p[2]) < 0) continue;
		const s = toScreen(eye, p);
		if (!s || s[0] < 0 || s[1] < 0 || s[0] >= eye.w || s[1] >= eye.h) continue;
		const k = Math.floor(s[1] / cell) * cols + Math.floor(s[0] / cell),
			w = agg === "count" ? 1 : weight[i];
		value[k] = agg === "max" && count[k] ? Math.max(value[k], w) : value[k] + w;
		count[k]++;
		max = Math.max(max, value[k]);
	}
	return { cols, rows, cell, count, value, max };
}
const CODE = /* wgsl */ `
struct Uni { cell: f32, gap: f32, cols: u32, pad: u32 };
@group(0) @binding(0) var<uniform> U: Uni; @group(0) @binding(1) var<storage, read> cells: array<u32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0); }
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
	let c = vec2u(floor(p.xy / U.cell)); let q = p.xy - vec2f(c) * U.cell; if (q.x < U.gap * 0.5 || q.y < U.gap * 0.5 || q.x > U.cell - U.gap * 0.5 || q.y > U.cell - U.gap * 0.5) { discard; }
	let v = unpack4x8unorm(cells[c.y * U.cols + c.x]); if (v.a <= 0.0) { discard; } return vec4f(v.rgb * v.a, v.a);
}`;
export class ScreenGrid implements Veil, Extra {
	readonly veil = this;
	n = 0;
	on = true;
	private id: string;
	private device: GPUDevice;
	private pipes: Record<Samples, GPURenderPipeline>;
	private layout: GPUBindGroupLayout;
	private uni: GPUBuffer;
	private store: GPUBuffer | null = null;
	private group: GPUBindGroup | null = null;
	private at = new Float64Array(0);
	private weight = new Float64Array(0);
	private last: Tally | null = null;
	private s: ScreenStyle = {};
	private redraw: () => void;
	constructor(id: string, { device, format, depthFormat }: Paint, redraw: () => void) {
		this.id = id;
		this.device = device;
		this.redraw = redraw;
		this.layout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
			],
		});
		this.uni = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const module = device.createShaderModule({ code: CODE }),
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
			pipe = (count: Samples) =>
				device.createRenderPipeline({
					layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
					vertex: { module },
					fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
					multisample: { count },
					depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "always" },
				});
		this.pipes = { 1: pipe(1), 4: pipe(4) };
	}
	set(src: PointSrc): void {
		const p = pointsOf(src).filter((q) => Number.isFinite(q.lon) && Number.isFinite(q.lat)),
			w = weightFn(this.s.weight);
		this.n = p.length;
		this.at = new Float64Array(3 * p.length);
		this.weight = Float64Array.from(p, w);
		p.forEach((q, i) => this.at.set(ecef(q.lon, q.lat), 3 * i));
		this.redraw();
	}
	style(s: ScreenStyle): void {
		this.s = { ...this.s, ...s };
		this.redraw();
	}
	prepare(_: GPUCommandEncoder, eye: Eye, w: number): void {
		if (!this.on || !this.n) return;
		const { device, s } = this,
			d = w / eye.w,
			t = (this.last = tally(this.at, this.weight, eye, Math.max(4, s.cellPx ?? 24), s.agg ?? "sum")),
			range = (s.colorRange?.length ? s.colorRange : RANGE).map((c) => rgba(c, [0, 0, 0, 0])),
			out = new Uint32Array(t.count.length),
			alpha = s.opacity ?? 1;
		for (let i = 0; i < out.length; i++)
			if (t.count[i]) {
				const c = range[Math.max(0, Math.min(range.length - 1, Math.floor((t.max > 0 ? t.value[i] / t.max : 0) * range.length)))];
				out[i] = packed([c[0], c[1], c[2], c[3] * alpha]);
			}
		if (!this.store || this.store.size < out.byteLength) {
			this.store?.destroy();
			this.store = device.createBuffer({ size: out.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
			this.group = device.createBindGroup({
				layout: this.layout,
				entries: [this.uni, this.store].map((buffer, binding) => ({ binding, resource: { buffer } })),
			});
		}
		const u = new ArrayBuffer(16);
		new Float32Array(u).set([t.cell * d, (s.gap ?? 1) * d]);
		new Uint32Array(u)[2] = t.cols;
		device.queue.writeBuffer(this.uni, 0, u);
		device.queue.writeBuffer(this.store, 0, out);
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		if (!this.on || !this.n || !this.group) return;
		p.setPipeline(this.pipes[n]);
		p.setBindGroup(0, this.group);
		p.draw(3);
	}
	/** 画面の点の升。空なら null */
	cell(x: number, y: number): { index: number; count: number; value: number; col: number; row: number; max: number } | null {
		const t = this.last;
		if (!t || !this.on) return null;
		const col = Math.floor(x / t.cell),
			row = Math.floor(y / t.cell),
			index = row * t.cols + col;
		return col >= 0 && row >= 0 && col < t.cols && row < t.rows && t.count[index]
			? { index, count: t.count[index], value: t.value[index], col, row, max: t.max }
			: null;
	}
	hit(x: number, y: number): Feature | null {
		const c = this.cell(x, y);
		if (!c) return null;
		const { index, count, value } = c;
		return { from: this.id, index, props: { count, value }, shapes: [] };
	}
	destroy(): void {
		this.uni.destroy();
		this.store?.destroy();
		this.group = null;
		this.n = 0;
	}
}
