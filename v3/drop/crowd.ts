// 点だけのファイルの、もう 2 つの見せ方：混み具合の色（ヒートマップ）と、近い点を束ねた丸。
import { metersPerPixel } from "../src/camera.ts";
import type { Eye } from "../src/camera.ts";
import type { Drawing, Globe, Swarm } from "../src/globe.ts";
import type { Paint, Samples, Speck, Veil } from "../src/gpu.ts";
import { A, dot, ecef, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { latOf, lonOf, mercX, mercY } from "../src/mercator.ts";
import { DEEPEST, groups, short, strength } from "./groups.ts";
import type { Group } from "./groups.ts";
import type { pointsIn } from "./groups.ts";

type Points = Awaited<ReturnType<typeof pointsIn>>;
/** 1 点の広がり（CSS px）と、混み具合 0〜1 の色。V2 と MapLibre の決まりと同じ */
const SPREAD = 30,
	STOPS: [at: number, color: string][] = [
		[0, "rgba(65, 105, 225, 0)"],
		[0.1, "royalblue"],
		[0.3, "cyan"],
		[0.5, "lime"],
		[0.7, "yellow"],
		[1, "red"],
	];
const COMMON = /* wgsl */ `struct Uni { clip: mat4x4f, eye: vec4f, spread: vec2f, near: f32, strength: f32 }
@group(0) @binding(0) var<uniform> U: Uni;`;
const DENSITY =
	COMMON +
	/* wgsl */ `
struct V { @builtin(position) pos: vec4f, @location(0) p: vec2f }
@vertex fn vs(@builtin(vertex_index) v: u32, @location(0) at: vec3f, @location(1) up: vec3f) -> V {
	var o: V; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); let q = U.clip * vec4f(at, 1.0); if (q.w <= U.near || dot(U.eye.xyz - at, up) <= 0.0) { return o; }   // 地平線の向こうは数えない
	o.p = vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0; o.pos = vec4f(q.xy / q.w + o.p * U.spread, 0.5, 1.0); return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f { let r = dot(v.p, v.p); if (r > 1.0) { discard; } return vec4f(U.strength * 0.3989423 * exp(-4.5 * r), 0.0, 0.0, 1.0); }`;
const COLOR = /* wgsl */ `
@group(0) @binding(0) var density: texture_2d<f32>; @group(0) @binding(1) var ramp: texture_2d<f32>; @group(0) @binding(2) var smp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> V { let p = vec2f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0); return V(vec4f(p, 1.0, 1.0), vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5)); }
@fragment fn fs(v: V) -> @location(0) vec4f { let t = clamp(textureSampleLevel(density, smp, v.uv, 0.0).r, 0.0, 1.0); let c = textureLoad(ramp, vec2i(i32(t * 255.0), 0), 0); let a = c.a * 0.85; return vec4f(c.rgb * a, a); }`;

/** 今の縮尺の、メルカトルの段（小数） */
const levelAt = (globe: Globe): number => {
	const { zoom, lat } = globe.view;
	return Math.log2((2 * Math.PI * A * Math.cos((lat * Math.PI) / 180)) / (256 * metersPerPixel(zoom)));
};
/** 混み具合を半分の細かさの絵に足し込み、色に替えて、地図の一番上に重ねる */
class HeatVeil implements Veil {
	private device: GPUDevice;
	private pipes: { density: GPURenderPipeline; color: Record<Samples, GPURenderPipeline> } | null = null;
	private uni: GPUBuffer;
	private at: GPUBuffer;
	private ramp: GPUTexture;
	private smp: GPUSampler;
	private n: number;
	private center: V3;
	private to: { tex: GPUTexture; density: GPUBindGroup } | null = null;
	private dead = false;
	private strong: () => number;
	private groups: GPUBindGroup[] = [];
	constructor({ device, format, depthFormat }: Paint, points: Float64Array, strong: () => number, ready: () => void) {
		this.device = device;
		this.strong = strong;
		this.n = points.length / 2;
		const c = [0, 0, 0],
			all = new Float64Array(3 * this.n);
		for (let i = 0; i < this.n; i++) {
			const p = ecef(points[2 * i], points[2 * i + 1]);
			all.set(p, 3 * i);
			for (let k = 0; k < 3; k++) c[k] += p[k] / this.n;
		}
		this.center = c as V3;
		const v = new Float32Array(6 * this.n);
		for (let i = 0; i < this.n; i++) {
			const l = Math.hypot(all[3 * i], all[3 * i + 1], all[3 * i + 2]);
			for (let k = 0; k < 3; k++) {
				v[6 * i + k] = all[3 * i + k] - c[k];
				v[6 * i + 3 + k] = all[3 * i + k] / l;
			}
		}
		this.at = device.createBuffer({ size: v.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(this.at, 0, v);
		this.uni = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const g = new OffscreenCanvas(256, 1).getContext("2d")!,
			grad = g.createLinearGradient(0, 0, 256, 0);
		for (const [t, s] of STOPS) grad.addColorStop(t, s);
		g.fillStyle = grad;
		g.fillRect(0, 0, 256, 1);
		this.ramp = device.createTexture({
			size: [256, 1],
			format: "rgba8unorm",
			usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
		});
		device.queue.writeTexture({ texture: this.ramp }, g.getImageData(0, 0, 256, 1).data, {}, [256, 1]);
		this.smp = device.createSampler({ magFilter: "linear", minFilter: "linear" });
		const density = device.createShaderModule({ code: DENSITY }),
			color = device.createShaderModule({ code: COLOR }),
			one: GPUBlendComponent = { srcFactor: "one", dstFactor: "one" },
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
			vec = (shaderLocation: number, offset: number): GPUVertexAttribute => ({ shaderLocation, offset, format: "float32x3" });
		const paint = (count: Samples) =>
			device.createRenderPipelineAsync({
				layout: "auto",
				vertex: { module: color },
				fragment: { module: color, targets: [{ format, blend: { color: over, alpha: over } }] },
				multisample: { count },
				depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "always" },
			});
		void Promise.all([
			device.createRenderPipelineAsync({
				layout: "auto",
				vertex: { module: density, buffers: [{ arrayStride: 24, stepMode: "instance", attributes: [vec(0, 0), vec(1, 12)] }] },
				fragment: { module: density, targets: [{ format: "r16float", blend: { color: one, alpha: one } }] },
				primitive: { topology: "triangle-strip" },
			}),
			paint(1),
			paint(4),
		])
			.then(([d, a, b]) => {
				if (this.dead) return;
				this.pipes = { density: d, color: { 1: a, 4: b } };
				ready();
			})
			.catch((e) => {
				if (!this.dead) console.warn(`Heat map: ${e}`);
			});
	}
	prepare(enc: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void {
		const { device, pipes } = this;
		if (!pipes) return;
		const W = Math.max(1, w >> 1),
			H = Math.max(1, h >> 1);
		if (this.to?.tex.width !== W || this.to.tex.height !== H) {
			this.to?.tex.destroy();
			const tex = device.createTexture({
					size: [W, H],
					format: "r16float",
					usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
				}),
				entries = [tex.createView(), this.ramp.createView(), this.smp].map((resource, binding) => ({ binding, resource }));
			this.to = {
				tex,
				density: device.createBindGroup({
					layout: pipes.density.getBindGroupLayout(0),
					entries: [{ binding: 0, resource: { buffer: this.uni } }],
				}),
			};
			this.groups = [1, 4].map((n) => device.createBindGroup({ layout: pipes.color[n as Samples].getBindGroupLayout(0), entries }));
		}
		const { right: r, up: u, fwd: f } = eye,
			sx = (2 * eye.focal) / eye.w,
			sy = (2 * eye.focal) / eye.h,
			o = sub(this.center, eye.pos);
		device.queue.writeBuffer(
			this.uni,
			0,
			new Float32Array([
				sx * r[0],
				sy * u[0],
				0,
				f[0],
				sx * r[1],
				sy * u[1],
				0,
				f[1],
				sx * r[2],
				sy * u[2],
				0,
				f[2],
				sx * dot(r, o),
				sy * dot(u, o),
				near,
				dot(f, o),
				...o.map((v) => -v),
				0,
				(2 * SPREAD) / eye.w,
				(2 * SPREAD) / eye.h,
				near,
				this.strong(),
			]),
		);
		const p = enc.beginRenderPass({
			colorAttachments: [{ view: this.to!.tex.createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] }],
		});
		p.setPipeline(pipes.density);
		p.setBindGroup(0, this.to!.density);
		p.setVertexBuffer(0, this.at);
		p.draw(4, this.n);
		p.end();
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		if (!this.pipes || !this.to) return;
		p.setPipeline(this.pipes.color[n]);
		p.setBindGroup(0, this.groups[n === 1 ? 0 : 1]);
		p.draw(3);
	}
	destroy(): void {
		this.dead = true;
		this.uni.destroy();
		this.at.destroy();
		this.ramp.destroy();
		this.to?.tex.destroy();
	}
}
export class Heat implements Swarm {
	readonly veil: HeatVeil;
	readonly busy = false;
	constructor(globe: Globe, points: Points) {
		const most = groups(points.at).map((l) => l.reduce((n, g) => Math.max(n, g.n), 1));
		this.veil = new HeatVeil(
			globe.brush,
			points.at,
			() => strength(most, levelAt(globe)),
			() => globe.redraw(),
		);
	}
	pick(): Speck[] {
		return [];
	}
	destroy(): void {
		this.veil.destroy();
	}
}

const FONT = '600 12px "Noto Sans JP", "Hiragino Sans", system-ui, sans-serif',
	COLORS: [from: number, fill: string][] = [
		[750, "#f28cb1"],
		[100, "#f1f075"],
		[0, "#51bbd6"],
	];
/** 束ねた丸。押すと、ばらける所まで寄る。1 つだけの点は、押すと札が出る */
export class Crowd {
	private levels: Group[][];
	private seen: { g: Group; x: number; y: number; r: number }[] = [];
	private globe: Globe;
	private points: Points;
	private name: string;
	private high = new Map<Group, V3>();
	private when = 0;
	private say: (n: number) => string;
	private shut: () => void;
	constructor(globe: Globe, points: Points, name: string, /** 束の札の題 */ say: (n: number) => string) {
		this.say = say;
		this.globe = globe;
		this.points = points;
		this.name = name;
		this.levels = groups(points.at);
		this.shut = globe.addDrawing({ draw: (g, still) => this.draw(g, still), hit: (x, y) => this.hit(x, y) });
	}
	/** 今の縮尺の段 */
	get level(): number {
		return Math.max(0, Math.min(DEEPEST + 1, Math.floor(levelAt(this.globe))));
	}
	private draw(g: CanvasRenderingContext2D, still: boolean): void {
		this.seen = [];
		const { globe } = this;
		if (!globe.overlays || globe.body !== "earth") return;
		const now = performance.now();
		if (still || now - this.when > 500) {
			this.when = now;
			this.high.clear();
		} // 高さは、細かい地面が届くと変わる
		const { at } = globe.projector(),
			v = globe.view,
			x = mercX(v.lon),
			y = mercY(v.lat),
			reach =
				v.pitch > 30
					? 1
					: (1.5 * Math.max(innerWidth, innerHeight) * metersPerPixel(v.zoom)) /
						(2 * Math.PI * A * Math.cos((v.lat * Math.PI) / 180)),
			l = this.levels[this.level];
		for (const q of l) {
			const dx = Math.abs(q.x - x);
			if (Math.min(dx, 1 - dx) > reach || Math.abs(q.y - y) > reach) continue;
			let p = this.high.get(q);
			if (!p) {
				const ll: [number, number] = [lonOf(q.x), latOf(q.y)];
				this.high.set(q, (p = globe.place(ll, globe.heightAt(ll) ?? 0)));
			}
			const s = at(p);
			if (s && s[0] > -40 && s[1] > -40 && s[0] < innerWidth + 40 && s[1] < innerHeight + 40)
				this.seen.push({ g: q, x: s[0], y: s[1], r: q.n < 2 ? 5 : q.n < 100 ? 16 : q.n < 750 ? 22 : 29 });
		}
		g.font = FONT;
		g.textAlign = "center";
		g.textBaseline = "middle";
		for (const { g: q, x, y, r } of this.seen) {
			g.beginPath();
			g.arc(x, y, r, 0, 7);
			g.fillStyle = q.n < 2 ? "#11b4da" : COLORS.find(([n]) => q.n >= n)![1];
			g.globalAlpha = q.n < 2 ? 1 : 0.9;
			g.fill();
			g.globalAlpha = 1;
			g.lineWidth = q.n < 2 ? 1.5 : 1;
			g.strokeStyle = "#fff";
			g.stroke();
			if (q.n > 1) {
				g.fillStyle = "#223";
				g.fillText(short(q.n), x, y + 0.5);
			}
		}
	}
	private hit(x: number, y: number): ReturnType<NonNullable<Drawing["hit"]>> {
		const s = [...this.seen].reverse().find((s) => Math.hypot(s.x - x, s.y - y) < Math.max(s.r, 12));
		if (!s) return null;
		const { g: q } = s,
			ll: [number, number] = [lonOf(q.x), latOf(q.y)],
			{ globe } = this,
			v = globe.view;
		if (q.n > 1)
			void globe.flyTo({
				...v,
				lon: ll[0],
				lat: ll[1],
				zoom: Math.min(20, Math.max(v.zoom + 1, v.zoom + q.until - this.level + 0.2)),
			});
		return q.n > 1
			? { from: this.name, title: this.say(q.n), props: {}, shapes: [] }
			: { from: this.name, props: this.points.props(q.i), shapes: [{ type: 0, parts: [Float64Array.from(ll)] }] };
	}
	close(): void {
		this.shut();
	}
}
