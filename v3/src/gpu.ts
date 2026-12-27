// WebGPU の描き手。地面・建物・空の 3 つだけを描く。地図のことは知らない（受け取るのは頂点と絵と、目からの差）。
import type { Buildings } from "./buildings.ts";
import { metersPerPixel } from "./camera.ts";
import type { Eye } from "./camera.ts";
import { GROUND_STRIDE, TEX, gridIndices } from "./ground.ts";
import type { Ground } from "./ground.ts";
import { along, clamp, frameAt, smoothstep, sub, toLonLat, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import { BUILDING, GROUND, MIP, SKY } from "./shaders.ts";
import { BUILDING as TONE } from "./style.ts";

export interface Drawable { center: V3; bytes: number; destroy(): void }
export interface GroundMesh extends Drawable { vertices: GPUBuffer; group: GPUBindGroup }
export interface BuildingMesh extends Drawable { vertices: GPUBuffer; indices: GPUBuffer; count: number }
export interface Scene { ground: GroundMesh[]; buildings: BuildingMesh[]; /** 建物の伸び 0〜1 */ rise: number; /** 地面から目までの高さ */ clearance: number }

/** 動いている間は 1、止まったら 4（v2 の「遷移時 AA」：画素ごとの 4 倍の読み書きを、動くコマから消す） */
export type Samples = 1 | 4;
interface Pipes { ground: GPURenderPipeline; building: GPURenderPipeline; sky: GPURenderPipeline }
const MIPS = Math.log2(TEX) + 1;
export class NoWebGPU extends Error { override name = "NoWebGPU"; }

export class Gpu {
	readonly device: GPUDevice;
	private ctx: GPUCanvasContext | null;
	private format: GPUTextureFormat;
	private pipes!: Record<Samples, Pipes>; private mip!: GPURenderPipeline; private picLayout: GPUBindGroupLayout; private ready: Promise<void>;
	private frame: GPUBuffer; private frameGroup: GPUBindGroup; private grid: GPUBuffer; private gridCount: number;
	private offsets: GPUBuffer; private smooth: GPUSampler; private linear: GPUSampler;
	private targets: { w: number; h: number; n: Samples; color: GPUTexture | null; depth: GPUTexture } | null = null;

	/** canvas＝null なら画面に出さない（snapshot だけ） */
	static async create(canvas: HTMLCanvasElement | null, lost: (why: string) => void): Promise<Gpu> {
		if (!navigator.gpu) throw new NoWebGPU("This browser has no WebGPU.");
		const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
		if (!adapter) throw new NoWebGPU("WebGPU found no usable GPU on this device.");
		const device = await adapter.requestDevice();
		void device.lost.then(i => { if (i.reason !== "destroyed") lost(i.message || "the GPU device was lost"); });
		const g = new Gpu(device, canvas); await g.ready;
		return g;
	}
	private constructor(device: GPUDevice, canvas: HTMLCanvasElement | null) {
		this.device = device;
		this.format = canvas ? navigator.gpu.getPreferredCanvasFormat() : "rgba8unorm";
		this.ctx = canvas ? canvas.getContext("webgpu") : null;
		this.ctx?.configure({ device, format: this.format, alphaMode: "opaque" });
		const frameLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: {} }] });
		const picLayout = this.picLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, texture: {} }, { binding: 1, visibility: 2, sampler: {} }] });
		const vec3 = (loc: number, offset = 0): GPUVertexAttribute => ({ shaderLocation: loc, offset, format: "float32x3" });
		const pipe = (code: string, layouts: GPUBindGroupLayout[], buffers: GPUVertexBufferLayout[], depth: boolean) => {
			const module = device.createShaderModule({ code });
			return (count: Samples) => device.createRenderPipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: layouts }), vertex: { module, buffers }, fragment: { module, targets: [{ format: this.format }] },
				primitive: { topology: "triangle-list" }, multisample: { count },
				depthStencil: { format: "depth32float", depthWriteEnabled: depth, depthCompare: depth ? "greater" : "greater-equal" },
			});
		};
		const mip = device.createShaderModule({ code: MIP });
		const make = {
			ground: pipe(GROUND, [frameLayout, picLayout], [
				{ arrayStride: GROUND_STRIDE, attributes: [vec3(0), { shaderLocation: 1, offset: 12, format: "unorm16x2" }, { shaderLocation: 3, offset: 16, format: "float32" }] },
				{ arrayStride: 32, stepMode: "instance", attributes: [vec3(2)] }], true),
			building: pipe(BUILDING, [frameLayout], [
				{ arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }] },
				{ arrayStride: 32, stepMode: "instance", attributes: [vec3(1), vec3(2, 16)] }], true),
			sky: pipe(SKY, [frameLayout], [], false),
		};
		const mipPipe = device.createRenderPipelineAsync({ layout: "auto", vertex: { module: mip }, fragment: { module: mip, targets: [{ format: "rgba8unorm" }] } });
		// 最初の絵より前に、全部を並べて組む（描き始めてから組むと、その場で止まる）
		const set = async (n: Samples): Promise<Pipes> => { const [ground, building, sky] = await Promise.all([make.ground(n), make.building(n), make.sky(n)]); return { ground, building, sky }; };
		this.ready = Promise.all([set(1), set(4), mipPipe]).then(([one, four, m]) => { this.pipes = { 1: one, 4: four }; this.mip = m; });
		this.frame = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.frameGroup = device.createBindGroup({ layout: frameLayout, entries: [{ binding: 0, resource: { buffer: this.frame } }] });
		this.linear = device.createSampler({ minFilter: "linear", magFilter: "linear" });
		this.smooth = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });
		const idx = gridIndices(); this.gridCount = idx.length; this.grid = this.buffer(idx, GPUBufferUsage.INDEX);
		this.offsets = device.createBuffer({ size: 32 * 256, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
	}
	private buffer(data: ArrayBuffer | ArrayBufferView, usage: number): GPUBuffer {
		const b = this.device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage, mappedAtCreation: true });
		new Uint8Array(b.getMappedRange()).set(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
		b.unmap(); return b;
	}

	addGround(center: V3, g: Ground): GroundMesh {
		const { device } = this, vertices = this.buffer(g.vertices, GPUBufferUsage.VERTEX);
		const tex = device.createTexture({ size: [TEX, TEX], format: "rgba8unorm", mipLevelCount: MIPS, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
		device.queue.copyExternalImageToTexture({ source: g.picture }, { texture: tex }, [TEX, TEX]); g.picture.close();
		const enc = device.createCommandEncoder(), layout = this.mip.getBindGroupLayout(0);
		for (let i = 1; i < MIPS; i++) {
			const p = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView({ baseMipLevel: i, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store" }] });
			p.setPipeline(this.mip);
			p.setBindGroup(0, device.createBindGroup({ layout, entries: [{ binding: 0, resource: tex.createView({ baseMipLevel: i - 1, mipLevelCount: 1 }) }, { binding: 1, resource: this.linear }] }));
			p.draw(3); p.end();
		}
		device.queue.submit([enc.finish()]);
		const group = device.createBindGroup({ layout: this.picLayout, entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: this.smooth }] });
		return { center, vertices, group, bytes: vertices.size + TEX * TEX * 4 * 4 / 3, destroy() { vertices.destroy(); tex.destroy(); } };
	}
	addBuildings(center: V3, b: Buildings): BuildingMesh {
		const vertices = this.buffer(b.vertices, GPUBufferUsage.VERTEX), indices = this.buffer(b.indices, GPUBufferUsage.INDEX);
		return { center, vertices, indices, count: b.indices.length, bytes: vertices.size + indices.size, destroy() { vertices.destroy(); indices.destroy(); } };
	}

	private writeFrame(eye: Eye, s: Scene): void {
		const { right: r, up: u, fwd: f, pos } = eye, sx = 2 * eye.focal / eye.w, sy = 2 * eye.focal / eye.h, near = clamp(s.clearance * 0.2, 0.5, 1e5);
		const [lon, lat, alt] = toLonLat(pos), top = frameAt(lon, lat), h = Math.max(alt, 2);
		// 光は北西の上から（地面の陰影と同じ向き）
		const g = toLonLat(along(pos, f, eye.dist)), k = frameAt(g[0], g[1]), sun = unit(along(along([k.u[0] * 0.8, k.u[1] * 0.8, k.u[2] * 0.8], k.n, 0.45), k.e, -0.55));
		const horizon = Math.sqrt(2 * 6371000 * h + h * h), foggy = 0.85 * (1 - smoothstep(2e5, 2e6, alt));
		this.device.queue.writeBuffer(this.frame, 0, new Float32Array([
			sx * r[0], sy * u[0], 0, f[0], sx * r[1], sy * u[1], 0, f[1], sx * r[2], sy * u[2], 0, f[2], 0, 0, near, 0,
			...r, 1 / sx, ...u, 1 / sy, ...f, horizon, ...top.u, h, ...sun, s.rise, ...TONE, foggy, Math.log2(metersPerPixel(0) * eye.focal), 0, 0, 0]));
	}
	/** 1 コマ描く。into＝渡せばその絵へ（無ければ画面へ） */
	render(eye: Eye, s: Scene, w: number, h: number, n: Samples, into?: GPUTexture): void {
		const { device } = this, out = into ?? this.ctx?.getCurrentTexture();
		if (!out) return;
		if (this.targets?.w !== w || this.targets.h !== h || this.targets.n !== n) {
			this.targets?.color?.destroy(); this.targets?.depth.destroy();
			const t = (format: GPUTextureFormat) => device.createTexture({ size: [w, h], format, sampleCount: n, usage: GPUTextureUsage.RENDER_ATTACHMENT });
			this.targets = { w, h, n, color: n > 1 ? t(this.format) : null, depth: t("depth32float") };
		}
		this.writeFrame(eye, s);
		const all = [...s.ground, ...s.buildings], off = new Float32Array(all.length * 8);
		all.forEach((d, i) => { off.set(sub(d.center, eye.pos), i * 8); off.set(unit(d.center), i * 8 + 4); });
		if (this.offsets.size < off.byteLength) { this.offsets.destroy(); this.offsets = device.createBuffer({ size: off.byteLength * 2, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); }
		device.queue.writeBuffer(this.offsets, 0, off);
		const { color } = this.targets, pipes = this.pipes[n], view = out.createView();
		const enc = device.createCommandEncoder(), p = enc.beginRenderPass({
			colorAttachments: [color ? { view: color.createView(), resolveTarget: view, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "discard" } : { view, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" }],
			depthStencilAttachment: { view: this.targets.depth.createView(), depthClearValue: 0, depthLoadOp: "clear", depthStoreOp: "discard" },
		});
		p.setBindGroup(0, this.frameGroup); p.setVertexBuffer(1, this.offsets);
		p.setPipeline(pipes.building);
		s.buildings.forEach((b, i) => { p.setVertexBuffer(0, b.vertices); p.setIndexBuffer(b.indices, "uint32"); p.drawIndexed(b.count, 1, 0, 0, s.ground.length + i); });
		p.setPipeline(pipes.ground); p.setIndexBuffer(this.grid, "uint16");
		s.ground.forEach((g, i) => { p.setBindGroup(1, g.group); p.setVertexBuffer(0, g.vertices); p.drawIndexed(this.gridCount, 1, 0, 0, i); });
		p.setPipeline(pipes.sky); p.draw(3);
		p.end(); device.queue.submit([enc.finish()]);
	}
	/** 出した仕事を GPU が終えるまで */
	done(): Promise<unknown> { return this.device.queue.onSubmittedWorkDone(); }
	/** 描いて、画素を読み戻す */
	async snapshot(eye: Eye, s: Scene, w: number, h: number): Promise<ImageData> {
		const { device } = this, tex = device.createTexture({ size: [w, h], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
		this.render(eye, s, w, h, 4, tex);
		const row = Math.ceil(w * 4 / 256) * 256, buf = device.createBuffer({ size: row * h, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
		const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture: tex }, { buffer: buf, bytesPerRow: row }, [w, h]); device.queue.submit([enc.finish()]);
		await buf.mapAsync(GPUMapMode.READ);
		const src = new Uint8Array(buf.getMappedRange()), im = new ImageData(w, h), swap = this.format.startsWith("bgra");
		for (let y = 0; y < h; y++) im.data.set(src.subarray(y * row, y * row + w * 4), y * w * 4);
		if (swap) for (let i = 0; i < im.data.length; i += 4) { const t = im.data[i]; im.data[i] = im.data[i + 2]; im.data[i + 2] = t; }
		buf.destroy(); tex.destroy(); return im;
	}
	destroy(): void { this.ctx?.unconfigure(); this.device.destroy(); }
}
