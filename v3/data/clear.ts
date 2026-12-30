// 地球を透かして、地面の下に置いた物を見せる（オプション）。地面の絵を暗い色へ寄せるだけ＝その後に描く物（`data/` の点や弧・頁が足した層）は、地下でも隠れずに見える。
import type { Globe } from "../src/globe.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import { rgba } from "./bake.ts";
import type { Color } from "./bake.ts";

const CODE = /* wgsl */ `
@group(0) @binding(0) var<uniform> C: vec4f;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0); }
@fragment fn fs() -> @location(0) vec4f { return C; }`;
class Dim implements Veil {
	private device: GPUDevice;
	private uni: GPUBuffer;
	private group: GPUBindGroup;
	private pipes: Record<Samples, GPURenderPipeline>;
	amount = 0;
	constructor({ device, format, depthFormat }: Paint) {
		this.device = device;
		const module = device.createShaderModule({ code: CODE }),
			layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, buffer: {} }] }),
			pipe = (count: Samples): GPURenderPipeline =>
				device.createRenderPipeline({
					layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
					vertex: { module },
					fragment: {
						module,
						targets: [
							{
								format,
								blend: {
									color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
									alpha: { srcFactor: "zero", dstFactor: "one" },
								},
							},
						],
					},
					multisample: { count },
					// 奥行きは近いほど大きく、空は 0＝何かが描かれた画素だけに効く
					depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "less" },
				});
		this.uni = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.uni } }] });
		this.pipes = { 1: pipe(1), 4: pipe(4) };
	}
	set(amount: number, color: Color): void {
		const [r, g, b] = rgba(color, [6, 9, 18, 255]);
		this.amount = Math.max(0, Math.min(1, amount));
		this.device.queue.writeBuffer(this.uni, 0, new Float32Array([r / 255, g / 255, b / 255, this.amount]));
	}
	prepare(): void {}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		if (!this.amount) return;
		p.setPipeline(this.pipes[n]);
		p.setBindGroup(0, this.group);
		p.draw(3);
	}
	destroy(): void {
		this.uni.destroy();
	}
}
export interface Clear {
	/** 透け具合 0（元のまま）〜1（地面が見えない）・寄せる色 */ set(amount: number, color?: Color): void;
	remove(): void;
}
export function seeThrough(globe: Globe, amount = 0.6, color: Color = null): Clear {
	const dim = new Dim(globe.brush),
		off = globe.addExtra({ veil: dim, under: true });
	const set: Clear["set"] = (a, c = color) => {
		color = c;
		dim.set(a, c);
		globe.redraw();
	};
	set(amount);
	return {
		set,
		remove() {
			off();
			dim.destroy();
		},
	};
}
