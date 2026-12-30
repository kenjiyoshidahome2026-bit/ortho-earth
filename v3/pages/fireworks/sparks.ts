// 光る粒を描く（WebGPU）：重なるほど明るく足し、建物や山の後ろの粒は隠れる。粒の位置は、1 地点からの東・北・上（m）。
import type { Eye } from "../../src/camera.ts";
import type { Paint, Samples, Veil } from "../../src/gpu.ts";
import { dot, ecef, frameAt, sub } from "../../src/math.ts";
import type { V3 } from "../../src/math.ts";
import { FLOATS, MOST } from "./shells.ts";

const CODE = /* wgsl */ `
struct U { x: vec4f, y: vec4f, z: vec4f, view: vec4f, near: f32 }   // x・y・z＝目から見た右・上・奥（東・北・上の 1 m ごとの差と、地点）／view＝画面の大きさと焦点（画素）
@group(0) @binding(0) var<uniform> u: U;
struct V { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) color: vec4f }
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) at: vec4f, @location(1) color: vec4f) -> V {
	var o: V; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); let q = vec4f(at.xyz, 1.0); let w = dot(u.z, q); if (w <= u.near) { return o; }
	let px = at.w * u.view.z / w; let size = clamp(px, 2.0, 96.0);
	o.p = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0;
	o.pos = vec4f(vec2f(dot(u.x, q), dot(u.y, q)) * 2.0 * u.view.z / u.view.xy / w + o.p * size / u.view.xy, u.near / w, 1.0);
	o.color = vec4f(color.rgb, color.a * clamp(px / 2.0, 0.25, 1.0)); return o;   // 1 画素に満たない粒は薄く
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let d = length(v.p); if (d > 1.0) { discard; }
	return vec4f(v.color.rgb * v.color.a * exp(-d * d * 3.0) * (1.0 - d), 0.0);
}`;
export class Sparks implements Veil {
	private device: GPUDevice;
	private uni: GPUBuffer;
	private grains: GPUBuffer;
	private group: GPUBindGroup;
	private pipes: Record<Samples, GPURenderPipeline>;
	private at: V3;
	private axes: ReturnType<typeof frameAt>;
	private source: { data: Float32Array<ArrayBuffer>; count: number };
	constructor({ device, format, depthFormat }: Paint, lon: number, lat: number, source: Sparks["source"]) {
		this.device = device;
		this.source = source;
		this.at = ecef(lon, lat, 0);
		this.axes = frameAt(lon, lat);
		const module = device.createShaderModule({ code: CODE }),
			layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} }] }),
			add: GPUBlendComponent = { srcFactor: "one", dstFactor: "one" },
			pipe = (count: Samples): GPURenderPipeline =>
				device.createRenderPipeline({
					layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
					vertex: {
						module,
						buffers: [
							{
								arrayStride: FLOATS * 4,
								stepMode: "instance",
								attributes: [
									{ shaderLocation: 0, offset: 0, format: "float32x4" },
									{ shaderLocation: 1, offset: 16, format: "float32x4" },
								],
							},
						],
					},
					fragment: { module, targets: [{ format, blend: { color: add, alpha: add } }] },
					primitive: { topology: "triangle-strip" },
					multisample: { count },
					depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "greater-equal" },
				});
		this.uni = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.grains = device.createBuffer({ size: MOST * FLOATS * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		this.group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.uni } }] });
		this.pipes = { 1: pipe(1), 4: pipe(4) };
	}
	prepare(_: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void {
		const { count, data } = this.source;
		if (!count) return;
		const o = sub(this.at, eye.pos),
			{ e, n, u } = this.axes,
			row = (a: V3): number[] => [dot(a, e), dot(a, n), dot(a, u), dot(a, o)];
		this.device.queue.writeBuffer(
			this.uni,
			0,
			new Float32Array([...row(eye.right), ...row(eye.up), ...row(eye.fwd), w, h, (eye.focal * w) / eye.w, 0, near, 0, 0, 0]),
		);
		this.device.queue.writeBuffer(this.grains, 0, data, 0, count * FLOATS);
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		if (!this.source.count) return;
		p.setPipeline(this.pipes[n]);
		p.setBindGroup(0, this.group);
		p.setVertexBuffer(0, this.grains);
		p.draw(4, this.source.count);
	}
	destroy(): void {
		this.uni.destroy();
		this.grains.destroy();
	}
}
