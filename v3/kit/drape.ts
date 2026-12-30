// 升目の色を、地図の地面（と屋根）に貼る：描き終えた絵の上に、画素ごとの奥行きから地点を戻して塗る。壁や木など、塗る面から離れた所には塗らない。
import type { Eye } from "../src/camera.ts";
import type { Globe } from "../src/globe.ts";
import type { Samples, Veil } from "../src/gpu.ts";
import { A, dot, ecef, frameAt, len, sub } from "../src/math.ts";
import type { LonLat, V3 } from "../src/math.ts";
import type { Painted } from "./field.ts";

const CODE = (n: Samples): string => /* wgsl */ `
struct Uni { right: vec4f, up: vec4f, fwd: vec4f, e: vec4f, n: vec4f, u: vec4f };
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var depth: ${n > 1 ? "texture_depth_multisampled_2d" : "texture_depth_2d"};
@group(0) @binding(2) var paint: texture_2d<f32>;
@group(0) @binding(3) var level: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.5, 1.0); }
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
	let z = textureLoad(depth, vec2i(at.xy), 0); if (z <= 0.0) { discard; }
	let far = U.fwd.w / z; let p = (U.fwd.xyz + U.right.xyz * (at.x / U.right.w * 2.0 - 1.0) + U.up.xyz * (1.0 - at.y / U.up.w * 2.0)) * far;
	let q = vec3f(dot(U.e.xyz, p) - U.e.w, dot(U.n.xyz, p) - U.n.w, dot(U.u.xyz, p) - U.u.w); let half = HALF; let uv = vec2f(q.x, -q.y) / (2.0 * half) + 0.5;
	if (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0))) { discard; }
	let k = vec2i(uv * vec2f(textureDimensions(paint))); let c = textureLoad(paint, k, 0); let h = q.z + dot(q.xy, q.xy) / ${(2 * A).toFixed(1)};
	if (c.a == 0.0 || abs(h - textureLoad(level, k, 0).r) > 2.5 + far * 0.004) { discard; }   // 遠くの地面は粗い段で描いてある＝その分だけ許す
	return vec4f(c.rgb * c.a, c.a);
}`;
export class Drape implements Veil {
	private pipes: Partial<Record<Samples, GPURenderPipeline>> = {};
	private uni: GPUBuffer;
	private paint: GPUTexture;
	private level: GPUTexture;
	private group: { depth: GPUTexture; it: GPUBindGroup } | null = null;
	private globe: Globe;
	private o: V3;
	private axes: { e: V3; n: V3; u: V3 };
	private r: number;
	private dead = false;
	constructor(globe: Globe, at: LonLat, half: number, size: number, { rgba, level }: Painted) {
		const { device, format } = globe.brush,
			usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
		this.globe = globe;
		this.o = ecef(at[0], at[1]);
		this.axes = frameAt(at[0], at[1]);
		this.r = 2 * half;
		this.uni = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.paint = device.createTexture({ size: [size, size], format: "rgba8unorm", usage });
		this.level = device.createTexture({ size: [size, size], format: "r32float", usage });
		device.queue.writeTexture({ texture: this.paint }, rgba, { bytesPerRow: size * 4 }, [size, size]);
		device.queue.writeTexture({ texture: this.level }, level, { bytesPerRow: size * 4 }, [size, size]);
		const blend: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
			F = GPUShaderStage.FRAGMENT;
		const pipe = (n: Samples) => {
			const module = device.createShaderModule({ code: CODE(n).replace("HALF", half.toFixed(3)) }),
				layout = device.createBindGroupLayout({
					entries: [
						{ binding: 0, visibility: F, buffer: {} },
						{ binding: 1, visibility: F, texture: { sampleType: "depth", multisampled: n > 1 } },
						{ binding: 2, visibility: F, texture: {} },
						{ binding: 3, visibility: F, texture: { sampleType: "unfilterable-float" } },
					],
				});
			return device.createRenderPipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
				vertex: { module },
				fragment: { module, targets: [{ format, blend: { color: blend, alpha: blend } }] },
			});
		};
		this.ready = Promise.all([pipe(1), pipe(4)]).then(([one, four]) => {
			if (this.dead) return;
			this.pipes = { 1: one, 4: four };
			globe.setVeil(this);
		});
	}
	readonly ready: Promise<void>;
	prepare(): void {}
	draw(): void {}
	over(enc: GPUCommandEncoder, view: GPUTextureView, depth: GPUTexture, eye: Eye, w: number, h: number, near: number, n: Samples): void {
		const pipe = this.pipes[n],
			o = sub(this.o, eye.pos);
		if (!pipe || this.dead || len(o) > 400 * this.r) return;
		const { device } = this.globe.brush,
			{ e, n: north, u } = this.axes,
			x = eye.w / 2 / eye.focal,
			y = eye.h / 2 / eye.focal;
		if (this.group?.depth !== depth)
			this.group = {
				depth,
				it: device.createBindGroup({
					layout: pipe.getBindGroupLayout(0),
					entries: [
						{ binding: 0, resource: { buffer: this.uni } },
						{ binding: 1, resource: depth.createView({ aspect: "depth-only" }) },
						{ binding: 2, resource: this.paint.createView() },
						{ binding: 3, resource: this.level.createView() },
					],
				}),
			};
		device.queue.writeBuffer(
			this.uni,
			0,
			new Float32Array([
				...eye.right.map((v) => v * x),
				w,
				...eye.up.map((v) => v * y),
				h,
				...eye.fwd,
				near,
				...e,
				dot(e, o),
				...north,
				dot(north, o),
				...u,
				dot(u, o),
			]),
		);
		const p = enc.beginRenderPass({ colorAttachments: [{ view, loadOp: "load", storeOp: "store" }] });
		p.setPipeline(pipe);
		p.setBindGroup(0, this.group.it);
		p.draw(3);
		p.end();
	}
	destroy(): void {
		if (this.dead) return;
		this.dead = true;
		this.globe.setVeil(null);
		this.uni.destroy();
		this.paint.destroy();
		this.level.destroy();
	}
}
