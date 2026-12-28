// WebGPU の描き手。地面・道・建物・木と鉄塔・電線・空を描く。地図のことは知らない（受け取るのは頂点と絵と、目からの差）。
import type { Buildings } from "./buildings.ts";
import { metersPerPixel } from "./camera.ts";
import type { Eye } from "./camera.ts";
import { GROUND_STRIDE, TEX, gridIndices } from "./ground.ts";
import type { Ground } from "./ground.ts";
import { BUILDING_STRIDE } from "./buildings.ts";
import { LINE_STRIDE } from "./lines.ts";
import { along, clamp, frameAt, smoothstep, sub, toLonLat, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import { MODELS, PROP_STRIDE, WIRE_STRIDE, models } from "./props.ts";
import type { Props } from "./props.ts";
import { BUILDING, GROUND, MIP, PROP, ROAD, SKY, WIRE } from "./shaders.ts";
import { BUILDING as TONE, ROADS } from "./style.ts";

export interface Drawable { center: V3; bytes: number; destroy(): void }
export interface GroundMesh extends Drawable { vertices: GPUBuffer; group: GPUBindGroup; lines: { buffer: GPUBuffer; ranges: [number, number][] } | null }
/** 届いた時刻（performance.now()）から短い間に背が伸びる */
interface Standing extends Drawable { born: number }
export interface PropMesh extends Standing { items: GPUBuffer; ranges: [number, number][]; wires: GPUBuffer | null }
export interface BuildingMesh extends Standing { vertices: GPUBuffer; indices: GPUBuffer; count: number }
export interface Scene { /** 地面。rank の大きい順に並べる。大きい物が覆った画素には、小さい物（下敷きの粗い祖先など）を描かない */ ground: { mesh: GroundMesh; /** 1〜255 */ rank: number }[]; buildings: BuildingMesh[]; props: PropMesh[]; /** 今の時刻（born と比べる） */ now: number; /** 建物の伸び 0〜1 */ rise: number; /** 木・鉄塔・電線の出方 0〜1 */ grow: [number, number, number]; /** 緑が現れ始める zoom */ green: number; /** 地面から目までの高さ */ clearance: number }

/** 動いている間は 1、止まったら 4（v2 の「遷移時 AA」：画素ごとの 4 倍の読み書きを、動くコマから消す） */
export type Samples = 1 | 4;
interface Pipes { ground: GPURenderPipeline; road: GPURenderPipeline; building: GPURenderPipeline; prop: GPURenderPipeline; wire: GPURenderPipeline; sky: GPURenderPipeline }
/** 届いた建物・木・鉄塔が伸びきるまで（ms） */
export const GROW_MS = 350;
export class NoWebGPU extends Error { override name = "NoWebGPU"; }

export class Gpu {
	readonly device: GPUDevice;
	private ctx: GPUCanvasContext | null;
	private format: GPUTextureFormat; private depthFormat: GPUTextureFormat;
	private pipes!: Record<Samples, Pipes>; private mips!: Record<"rgba8unorm" | "rg16float", GPURenderPipeline>; private picLayout: GPUBindGroupLayout; private ready: Promise<void>;
	private frame: GPUBuffer; private frameGroup: GPUBindGroup; private kinds: GPUBindGroup; private grid: GPUBuffer; private gridCount: number;
	private model: GPUBuffer; private modelRanges: [number, number][];
	private offsets: GPUBuffer; private smooth: GPUSampler; private linear: GPUSampler;
	private targets: { w: number; h: number; n: Samples; color: GPUTexture | null; depth: GPUTexture } | null = null;

	/** canvas＝null なら画面に出さない（snapshot だけ） */
	static async create(canvas: HTMLCanvasElement | null, lost: (why: string) => void): Promise<Gpu> {
		if (!navigator.gpu) throw new NoWebGPU("This browser has no WebGPU.");
		const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }), exact = "depth32float-stencil8";
		if (!adapter) throw new NoWebGPU("WebGPU found no usable GPU on this device.");
		const device = await adapter.requestDevice({ requiredFeatures: adapter.features.has(exact) ? [exact] : [] });
		void device.lost.then(i => { if (i.reason !== "destroyed") lost(i.message || "the GPU device was lost"); });
		const g = new Gpu(device, canvas); await g.ready;
		return g;
	}
	private constructor(device: GPUDevice, canvas: HTMLCanvasElement | null) {
		this.device = device;
		this.format = canvas ? navigator.gpu.getPreferredCanvasFormat() : "rgba8unorm";
		this.depthFormat = device.features.has("depth32float-stencil8") ? "depth32float-stencil8" : "depth24plus-stencil8";
		this.ctx = canvas ? canvas.getContext("webgpu") : null;
		this.ctx?.configure({ device, format: this.format, alphaMode: "opaque" });
		const frameLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: {} }] });
		const picLayout = this.picLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 2, texture: {} }, { binding: 1, visibility: 2, sampler: {} }, { binding: 2, visibility: 2, texture: {} }] });
		const kindLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: { hasDynamicOffset: true, minBindingSize: 16 } }] });
		const vec3 = (loc: number, offset = 0): GPUVertexAttribute => ({ shaderLocation: loc, offset, format: "float32x3" });
		const vec4 = (loc: number, offset = 0): GPUVertexAttribute => ({ shaderLocation: loc, offset, format: "float32x4" });
		const pipe = (code: string, layouts: GPUBindGroupLayout[], buffers: GPUVertexBufferLayout[], depth: boolean, over = false, stencil?: GPUStencilFaceState) => {
			const module = device.createShaderModule({ code });
			return (count: Samples) => device.createRenderPipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: layouts }), vertex: { module, buffers }, fragment: { module, targets: [{ format: this.format, ...(over ? { blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } } as GPUBlendState } : {}) }] },
				primitive: { topology: over ? "triangle-strip" : "triangle-list" }, multisample: { count },
				depthStencil: { format: this.depthFormat, depthWriteEnabled: depth, depthCompare: depth ? "greater" : "greater-equal", stencilFront: stencil, stencilBack: stencil },
			});
		};
		const mip = device.createShaderModule({ code: MIP });
		const make = {
			ground: pipe(GROUND, [frameLayout, picLayout], [
				{ arrayStride: GROUND_STRIDE, attributes: [vec3(0), { shaderLocation: 1, offset: 12, format: "unorm16x2" }, { shaderLocation: 3, offset: 16, format: "float32" }] },
				{ arrayStride: 32, stepMode: "instance", attributes: [vec3(2)] }], true, false, { compare: "greater-equal", passOp: "replace", depthFailOp: "replace" }),   // 建物に隠れた画素にも印を付ける＝そこへ下敷きが出ない
			building: pipe(BUILDING, [frameLayout], [
				{ arrayStride: BUILDING_STRIDE, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }, { shaderLocation: 3, offset: 16, format: "float32" }] },
				{ arrayStride: 32, stepMode: "instance", attributes: [vec3(1), vec4(2, 16)] }], true),
			road: pipe(ROAD, [frameLayout, kindLayout], [
				{ arrayStride: LINE_STRIDE, stepMode: "instance", attributes: [vec3(0), vec3(1, 12), vec4(2, 24)] },
				{ arrayStride: 0, stepMode: "instance", attributes: [vec3(3), vec3(4, 16)] }], false, true, { compare: "equal" }),   // 歩幅 0＝1 枚のタイルの線分は、どれも同じ差を読む
			prop: pipe(PROP, [frameLayout], [
				{ arrayStride: 24, attributes: [vec3(0), vec3(1, 12)] },
				{ arrayStride: 0, stepMode: "instance", attributes: [vec3(5), vec4(6, 16)] },
				{ arrayStride: PROP_STRIDE, stepMode: "instance", attributes: [vec3(2), vec3(3, 12), { shaderLocation: 4, offset: 24, format: "unorm8x4" }] }], true),
			wire: pipe(WIRE, [frameLayout], [
				{ arrayStride: WIRE_STRIDE, stepMode: "instance", attributes: [vec4(0), vec4(1, 16)] },
				{ arrayStride: 0, stepMode: "instance", attributes: [vec3(2), vec4(3, 16)] }], false, true),
			sky: pipe(SKY, [frameLayout], [], false),
		};
		const mipPipe = (format: GPUTextureFormat) => device.createRenderPipelineAsync({ layout: "auto", vertex: { module: mip }, fragment: { module: mip, targets: [{ format }] } });
		// 最初の絵より前に、全部を並べて組む（描き始めてから組むと、その場で止まる）
		const set = async (n: Samples): Promise<Pipes> => { const [ground, road, building, prop, wire, sky] = await Promise.all([make.ground(n), make.road(n), make.building(n), make.prop(n), make.wire(n), make.sky(n)]); return { ground, road, building, prop, wire, sky }; };
		this.ready = Promise.all([set(1), set(4), mipPipe("rgba8unorm"), mipPipe("rg16float")]).then(([one, four, rgba8unorm, rg16float]) => { this.pipes = { 1: one, 4: four }; this.mips = { rgba8unorm, rg16float }; });
		this.frame = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.frameGroup = device.createBindGroup({ layout: frameLayout, entries: [{ binding: 0, resource: { buffer: this.frame } }] });
		const kinds = new Uint32Array(ROADS.length * 2 * 64); ROADS.forEach((_, i) => { kinds[i * 128] = kinds[i * 128 + 64] = i; kinds[i * 128 + 64 + 1] = 1; });
		this.kinds = device.createBindGroup({ layout: kindLayout, entries: [{ binding: 0, resource: { buffer: this.buffer(kinds, GPUBufferUsage.UNIFORM), size: 16 } }] });
		this.linear = device.createSampler({ minFilter: "linear", magFilter: "linear" });
		this.smooth = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });
		const idx = gridIndices(); this.gridCount = idx.length; this.grid = this.buffer(idx, GPUBufferUsage.INDEX);
		const m = models(); this.model = this.buffer(m.vertices, GPUBufferUsage.VERTEX); this.modelRanges = m.ranges;
		this.offsets = device.createBuffer({ size: 32 * 256, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
	}
	private buffer(data: ArrayBuffer | ArrayBufferView, usage: number): GPUBuffer {
		const b = this.device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage, mappedAtCreation: true });
		new Uint8Array(b.getMappedRange()).set(ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data));
		b.unmap(); return b;
	}

	private texture(format: "rgba8unorm" | "rg16float", size: number): GPUTexture {
		return this.device.createTexture({ size: [size, size], format, mipLevelCount: Math.floor(Math.log2(size)) + 1, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
	}
	/** 縮めた写しを下の段へ順に作る */
	private shrink(enc: GPUCommandEncoder, tex: GPUTexture): void {
		const pipe = this.mips[tex.format as keyof typeof this.mips], layout = pipe.getBindGroupLayout(0);
		for (let i = 1; i < tex.mipLevelCount; i++) {
			const p = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView({ baseMipLevel: i, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store" }] });
			p.setPipeline(pipe);
			p.setBindGroup(0, this.device.createBindGroup({ layout, entries: [{ binding: 0, resource: tex.createView({ baseMipLevel: i - 1, mipLevelCount: 1 }) }, { binding: 1, resource: this.linear }] }));
			p.draw(3); p.end();
		}
	}
	addGround(center: V3, g: Ground): GroundMesh {
		const { device } = this, vertices = this.buffer(g.vertices, GPUBufferUsage.VERTEX);
		const enc = device.createCommandEncoder();
		const tex = this.texture("rgba8unorm", TEX), slope = this.texture("rg16float", g.slope.size);
		device.queue.copyExternalImageToTexture({ source: g.picture }, { texture: tex }, [TEX, TEX]); g.picture.close();
		device.queue.writeTexture({ texture: slope }, g.slope.data as BufferSource, { bytesPerRow: g.slope.size * 4 }, [g.slope.size, g.slope.size]);
		this.shrink(enc, tex); this.shrink(enc, slope); device.queue.submit([enc.finish()]);
		const lines = g.lines && { buffer: this.buffer(g.lines.segments, GPUBufferUsage.VERTEX), ranges: g.lines.ranges };
		const group = device.createBindGroup({ layout: this.picLayout, entries: [{ binding: 0, resource: tex.createView() }, { binding: 1, resource: this.smooth }, { binding: 2, resource: slope.createView() }] });
		return { center, vertices, group, lines, bytes: vertices.size + (lines?.buffer.size ?? 0) + (TEX * TEX + g.slope.size ** 2) * 4 * 4 / 3, destroy() { vertices.destroy(); lines?.buffer.destroy(); tex.destroy(); slope.destroy(); } };
	}
	addBuildings(center: V3, b: Buildings): BuildingMesh {
		const vertices = this.buffer(b.vertices, GPUBufferUsage.VERTEX), indices = this.buffer(b.indices, GPUBufferUsage.INDEX);
		return { center, vertices, indices, count: b.indices.length, born: performance.now(), bytes: vertices.size + indices.size, destroy() { vertices.destroy(); indices.destroy(); } };
	}
	addProps(center: V3, q: Props): PropMesh {
		const items = this.buffer(q.items, GPUBufferUsage.VERTEX), wires = q.wires && this.buffer(q.wires, GPUBufferUsage.VERTEX);
		return { center, items, wires, ranges: q.ranges, born: performance.now(), bytes: items.size + (wires?.size ?? 0), destroy() { items.destroy(); wires?.destroy(); } };
	}

	private writeFrame(eye: Eye, s: Scene): void {
		const { right: r, up: u, fwd: f, pos } = eye, sx = 2 * eye.focal / eye.w, sy = 2 * eye.focal / eye.h, near = clamp(s.clearance * 0.2, 0.5, 1e5);
		const [lon, lat, alt] = toLonLat(pos), top = frameAt(lon, lat), h = Math.max(alt, 2);
		// 光は北西の上から（地面の陰影と同じ向き）
		const g = toLonLat(along(pos, f, eye.dist)), k = frameAt(g[0], g[1]), sun = unit(along(along([k.u[0] * 0.8, k.u[1] * 0.8, k.u[2] * 0.8], k.n, 0.45), k.e, -0.55));
		const horizon = Math.sqrt(2 * 6371000 * h + h * h), foggy = 0.85 * (1 - smoothstep(2e5, 2e6, alt));
		this.device.queue.writeBuffer(this.frame, 0, new Float32Array([
			sx * r[0], sy * u[0], 0, f[0], sx * r[1], sy * u[1], 0, f[1], sx * r[2], sy * u[2], 0, f[2], 0, 0, near, 0,
			...r, 1 / sx, ...u, 1 / sy, ...f, horizon, ...top.u, h, ...sun, s.rise, ...TONE, foggy, Math.log2(metersPerPixel(0) * eye.focal), eye.focal, s.green, 0, ...s.grow, 0]));
	}
	/** 1 コマ描く。into＝渡せばその絵へ（無ければ画面へ） */
	render(eye: Eye, s: Scene, w: number, h: number, n: Samples, into?: GPUTexture): void {
		const { device } = this, out = into ?? this.ctx?.getCurrentTexture();
		if (!out) return;
		if (this.targets?.w !== w || this.targets.h !== h || this.targets.n !== n) {
			this.targets?.color?.destroy(); this.targets?.depth.destroy();
			const t = (format: GPUTextureFormat) => device.createTexture({ size: [w, h], format, sampleCount: n, usage: GPUTextureUsage.RENDER_ATTACHMENT });
			this.targets = { w, h, n, color: n > 1 ? t(this.format) : null, depth: t(this.depthFormat) };
		}
		this.writeFrame(eye, s);
		const ground = s.ground.map(g => g.mesh), all = [...ground, ...s.buildings, ...s.props], off = new Float32Array(all.length * 8);
		all.forEach((d, i) => { off.set(sub(d.center, eye.pos), i * 8); off.set(unit(d.center), i * 8 + 4); off[i * 8 + 7] = "born" in d ? smoothstep(0, GROW_MS, s.now - (d as Standing).born) : 1; });
		if (this.offsets.size < off.byteLength) { this.offsets.destroy(); this.offsets = device.createBuffer({ size: off.byteLength * 2, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); }
		device.queue.writeBuffer(this.offsets, 0, off);
		const { color } = this.targets, pipes = this.pipes[n], view = out.createView();
		const enc = device.createCommandEncoder(), p = enc.beginRenderPass({
			colorAttachments: [color ? { view: color.createView(), resolveTarget: view, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "discard" } : { view, clearValue: [0, 0, 0, 1], loadOp: "clear", storeOp: "store" }],
			depthStencilAttachment: { view: this.targets.depth.createView(), depthClearValue: 0, depthLoadOp: "clear", depthStoreOp: "discard", stencilClearValue: 0, stencilLoadOp: "clear", stencilStoreOp: "discard" },
		});
		p.setBindGroup(0, this.frameGroup); p.setVertexBuffer(1, this.offsets);
		p.setPipeline(pipes.building);
		s.buildings.forEach((b, i) => { p.setVertexBuffer(0, b.vertices); p.setIndexBuffer(b.indices, "uint32"); p.drawIndexed(b.count, 1, 0, 0, ground.length + i); });
		p.setPipeline(pipes.prop);
		const props = ground.length + s.buildings.length;
		for (let m = 0; m < MODELS; m++) s.props.forEach((d, i) => { const [first, count] = d.ranges[m], [v, n] = this.modelRanges[m]; if (!count) return; p.setVertexBuffer(0, this.model); p.setVertexBuffer(1, this.offsets, (props + i) * 32, 32); p.setVertexBuffer(2, d.items); p.draw(n, count, v, first); });
		p.setPipeline(pipes.ground); p.setVertexBuffer(1, this.offsets); p.setIndexBuffer(this.grid, "uint16");
		ground.forEach((g, i) => { p.setStencilReference(s.ground[i].rank); p.setBindGroup(1, g.group); p.setVertexBuffer(0, g.vertices); p.drawIndexed(this.gridCount, 1, 0, 0, i); });
		// 道：縁を全部敷いてから、種類の低い順に中を塗る（タイルを跨いでも重なりの順が同じ）
		p.setPipeline(pipes.road);
		for (const edge of [1, 0]) ROADS.forEach((road, k) => {
			if (edge && !road.casing) return;
			p.setBindGroup(1, this.kinds, [(k * 2 + edge) * 256]);
			ground.forEach((g, i) => { const [first, count] = g.lines?.ranges[k] ?? [0, 0]; if (!count) return; p.setStencilReference(s.ground[i].rank); p.setVertexBuffer(0, g.lines!.buffer); p.setVertexBuffer(1, this.offsets, i * 32, 32); p.draw(4, count, 0, first); });
		});
		p.setPipeline(pipes.sky); p.draw(3);
		// 電線は空の後（透ける線が空の上にも乗る）
		if (s.grow[2]) { p.setPipeline(pipes.wire); s.props.forEach((d, i) => { if (!d.wires) return; p.setVertexBuffer(0, d.wires); p.setVertexBuffer(1, this.offsets, (props + i) * 32, 32); p.draw(4, d.wires.size / WIRE_STRIDE); }); }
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
