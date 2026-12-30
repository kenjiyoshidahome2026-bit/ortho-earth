// 衛星の点と、選んだ衛星の軌道を描く（WebGPU）。決まりは v2（apps/sats/sats-gl.js）と同じ：
//   位置＝計算した時からの経過 × 速度で直線に伸ばす／色＝分類（地球の影の中は暗く薄く）／隠れ＝目からの線が地球に当たるか（奥行きは見ない）
import type { Eye } from "../../src/camera.ts";
import type { Paint, Samples, Veil } from "../../src/gpu.ts";
import { A, F, along, clamp, dot, ecef, sub, toLonLat } from "../../src/math.ts";
import type { V3 } from "../../src/math.ts";
import { KINDS } from "./orbits.ts";

/** 地球の見かけの半径（CSS px）がこれより小さければ、描かない */ const LEAST = 14;
/** 直線で伸ばすのは、ここまで（秒） */ const REACH = 30;
const SQUASH = 1 / (1 - F);

/** 目から p が、地球の陰に在るか */
export function hidden(eye: V3, p: V3): boolean {
	const e: V3 = [eye[0] / A, eye[1] / A, (eye[2] / A) * SQUASH],
		d = sub([p[0] / A, p[1] / A, (p[2] / A) * SQUASH], e),
		t = -dot(e, d) / dot(d, d);
	if (t <= 0 || t >= 1) return false;
	const q = along(e, d, t);
	return dot(q, q) < 0.9998;
}
/** 地球の影の中か（影は円柱とみなす） */
export function shaded(p: V3, sun: V3): boolean {
	const d = dot(p, sun);
	return d < 0 && dot(p, p) - d * d < A * A;
}

const CODE = /* wgsl */ `
struct U { right: vec4f, up: vec4f, fwd: vec4f, eye: vec4f, sun: vec4f, view: vec4f, on: vec4f, more: vec4f, line: vec4f }   // view＝画面の大きさ・焦点・手前の限り／eye.w＝密度／sun.w＝経過（秒）／on, more.x＝分類の入り切り／more.y＝点の半幅
@group(0) @binding(0) var<uniform> u: U;
struct V { @builtin(position) pos: vec4f, @location(0) @interpolate(linear) p: vec2f, @location(1) @interpolate(flat) color: vec4f, @location(2) @interpolate(flat) r: f32 }
const COLORS = array<vec3f, 5>(${KINDS.map((k) => `vec3f(${k.color.map((c) => (c / 255).toFixed(3))})`)});
fn hidden(at: vec3f) -> bool {
	let q = vec3f(1.0, 1.0, ${SQUASH}) / ${A}.0; let e = u.eye.xyz * q; let d = at * q - e; let t = -dot(e, d) / dot(d, d);
	if (t <= 0.0 || t >= 1.0) { return false; }
	let n = e + d * t; return dot(n, n) < 0.9998;
}
fn screen(at: vec3f) -> vec3f { let d = at - u.eye.xyz; let w = dot(d, u.fwd.xyz); return vec3f(vec2f(dot(d, u.right.xyz), dot(d, u.up.xyz)) * u.view.z / max(w, 1e-3), w); }
fn lit(at: vec3f) -> bool { let q = at / ${A}.0; let d = dot(q, u.sun.xyz); return d >= 0.0 || dot(q, q) - d * d >= 1.0; }
@vertex fn dot_(@builtin(vertex_index) i: u32, @location(0) a: vec4f, @location(1) v: vec4f) -> V {
	var o: V; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); let k = u32(a.w);
	if (k > 4u) { return o; }
	let mark = v.w;   // 0＝点・1＝宇宙ステーション・2＝選んだ衛星
	if (select(u.more.x, u.on[min(k, 3u)], k < 4u) < 0.5) { return o; }
	let at = a.xyz + v.xyz * u.sun.w; let s = screen(at);
	if (s.z <= u.view.w || hidden(at)) { return o; }
	let r = select(u.more.y, 4.5, mark > 0.5) * u.eye.w; o.r = select(0.0, r, mark > 0.5);
	o.p = (vec2f(f32((i & 1u)), f32((i >> 1u))) * 2.0 - 1.0) * (r + select(0.0, 1.0, mark > 0.5));
	o.pos = vec4f((s.xy + o.p) * 2.0 / u.view.xy, 0.5, 1.0);
	let sun = lit(at); let white = mark == 1.0;
	o.color = vec4f(select(COLORS[k], vec3f(1.0), white) * select(select(0.45, 0.6, white), 1.0, sun), select(0.8 * select(0.55, 1.0, sun), 1.0, mark > 0.5)); return o;
}
@fragment fn dotFs(v: V) -> @location(0) vec4f {
	var c = v.color; var cover = 1.0;
	if (v.r > 0.0) { let d = length(v.p); cover = clamp(v.r + 0.5 - d, 0.0, 1.0); if (cover <= 0.0) { discard; } c = mix(c, vec4f(0.08, 0.094, 0.125, 0.85), clamp(d - v.r * 0.68 + 0.5, 0.0, 1.0)); }
	let a = c.a * cover; return vec4f(c.rgb * a, a);
}
struct L { @builtin(position) pos: vec4f, @location(0) at: vec3f, @location(1) @interpolate(flat) a: f32 }
@vertex fn line(@builtin(vertex_index) i: u32, @location(0) a: vec4f, @location(1) b: vec4f) -> L {
	var o: L; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); let p = screen(a.xyz); let q = screen(b.xyz);
	if (p.z <= u.view.w || q.z <= u.view.w) { return o; }
	let d = normalize(q.xy - p.xy + vec2f(1e-4, 0.0)); let side = vec2f(-d.y, d.x) * (f32(i & 1u) * 2.0 - 1.0) * 0.75 * u.eye.w; let end = i >= 2u;
	o.pos = vec4f((select(p.xy, q.xy, end) + side) * 2.0 / u.view.xy, 0.5, 1.0); o.at = select(a.xyz, b.xyz, end); o.a = a.w; return o;
}
@fragment fn lineFs(v: L) -> @location(0) vec4f { if (hidden(v.at)) { discard; } return vec4f(u.line.rgb * v.a, v.a); }`;

export class Dots implements Veil {
	/** 分類ごとの入り切り */ on = KINDS.map(() => true);
	/** 太陽の向き（地球に固定した座標） */ sun: V3 = [1, 0, 0];
	n = 0;
	/** 位置 xyz（m）と分類・速度 xyz（m/s）と印 */ data = new Float32Array(0);
	/** data を計算した時刻（ms） */ at = 0;
	private device: GPUDevice;
	private uni: GPUBuffer;
	private group: GPUBindGroup;
	private pipes: Record<Samples, { dots: GPURenderPipeline; lines: GPURenderPipeline }>;
	private buffer: GPUBuffer | null = null;
	private marks: number[] = [];
	/** marks の初めの何機が宇宙ステーションか */ private stations = 0;
	private markBuffer: GPUBuffer;
	private lineBuffer: GPUBuffer | null = null;
	private path: { list: Float32Array<ArrayBuffer>; color: V3; sat: number } | null = null;
	private now: () => number;
	private shot: Eye | null = null;
	private away = true;
	constructor({ device, format, depthFormat }: Paint, now: () => number) {
		this.device = device;
		this.now = now;
		const module = device.createShaderModule({ code: CODE }),
			layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 3, buffer: {} }] }),
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
			four: GPUVertexFormat = "float32x4",
			/* 1 機 8 つ */ each: GPUVertexBufferLayout[] = [
				{
					arrayStride: 32,
					stepMode: "instance",
					attributes: [
						{ shaderLocation: 0, offset: 0, format: four },
						{ shaderLocation: 1, offset: 16, format: four },
					],
				},
			],
			/* 同じ並びを 1 点ずらして 2 つ読む */ pairs: GPUVertexBufferLayout[] = [0, 1].map((shaderLocation) => ({
				arrayStride: 16,
				stepMode: "instance",
				attributes: [{ shaderLocation, offset: 0, format: four }],
			})),
			pipe = (count: Samples, vs: string, fs: string, buffers: GPUVertexBufferLayout[]): GPURenderPipeline =>
				device.createRenderPipeline({
					layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
					vertex: { module, entryPoint: vs, buffers },
					fragment: {
						module,
						entryPoint: fs,
						targets: [{ format, blend: { color: over, alpha: { srcFactor: "zero", dstFactor: "one" } } }],
					},
					primitive: { topology: "triangle-strip" },
					multisample: { count },
					depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "always" },
				}),
			both = (n: Samples) => ({ dots: pipe(n, "dot_", "dotFs", each), lines: pipe(n, "line", "lineFs", pairs) }),
			{ UNIFORM, VERTEX, COPY_DST } = GPUBufferUsage;
		this.uni = device.createBuffer({ size: 144, usage: UNIFORM | COPY_DST });
		this.markBuffer = device.createBuffer({ size: 32 * 8, usage: VERTEX | COPY_DST });
		this.group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.uni } }] });
		this.pipes = { 1: both(1), 4: both(4) };
	}
	/** 計算した位置を入れる（data は 1 機 8 つ） */
	put(data: Float32Array<ArrayBuffer>, at: number, sun: V3): void {
		this.data = data;
		this.at = at;
		this.sun = sun;
		if (this.n !== data.length / 8 || !this.buffer) {
			this.buffer?.destroy();
			this.n = data.length / 8;
			this.buffer = this.device.createBuffer({
				size: Math.max(32, data.byteLength),
				usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
			});
		}
		this.device.queue.writeBuffer(this.buffer, 0, data);
	}
	/** 印を付ける衛星（宇宙ステーション）と、選んだ衛星の通り道（null＝無し） */
	mark(stations: number[], pick: number, path: V3[] | null, color: V3): void {
		this.marks = stations.slice(0, 7);
		this.stations = this.marks.length;
		this.path = null;
		this.lineBuffer?.destroy();
		this.lineBuffer = null;
		if (pick < 0 || !path?.length) return;
		if (!this.marks.includes(pick)) this.marks.push(pick);
		// 並び：地面の跡・宙の通り道・真下への糸（毎コマ書く）。点ごとに濃さを持ち、続きの点との間を線にする
		const row = (l: V3[], a: number): number[] => l.flatMap((p) => [...p, a]),
			list = new Float32Array([...row(path.map(foot), 0.35), ...row(path, 0.85), ...row([path[0], path[0]], 0.5)]);
		this.lineBuffer = this.device.createBuffer({ size: list.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		this.device.queue.writeBuffer(this.lineBuffer, 0, list);
		this.path = { list, color, sat: pick };
	}
	/** 今の経過（秒） */
	private get gone(): number {
		return clamp((this.now() - this.at) / 1000, -REACH, REACH);
	}
	/** i 番の今の位置。居なければ null */
	place(i: number, s = this.gone): V3 | null {
		const d = this.data,
			o = i * 8;
		return d[o + 3] > 4 || !(i >= 0) ? null : [d[o] + d[o + 4] * s, d[o + 1] + d[o + 5] * s, d[o + 2] + d[o + 6] * s];
	}
	prepare(_: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void {
		this.shot = eye;
		const ratio = w / eye.w,
			far = dot(eye.pos, eye.pos) / (A * A),
			size = eye.focal / Math.sqrt(Math.max(far - 1, 1e-12)),
			gone = this.gone,
			q = this.device.queue;
		this.away = size < LEAST;
		if (this.away || !this.n) return;
		const on = this.on.map(Number),
			color = (this.path?.color ?? [255, 255, 255]).map((c) => c / 255);
		q.writeBuffer(
			this.uni,
			0,
			new Float32Array([
				...eye.right, 0, ...eye.up, 0, ...eye.fwd, 0, ...eye.pos, ratio, ...this.sun, gone,
				w, h, eye.focal * ratio, near, ...on, 0.8 + Math.min(0.8, size / 1200), 0, 0, ...color, 0,
			]), // prettier-ignore
		);
		const marks = new Float32Array(this.marks.length * 8);
		this.marks.forEach((i, k) => {
			marks.set(this.data.subarray(i * 8, i * 8 + 8), k * 8);
			marks[k * 8 + 7] = k < this.stations ? 1 : 2;
		});
		if (marks.length) q.writeBuffer(this.markBuffer, 0, marks);
		const p = this.path && this.place(this.path.sat, gone);
		if (p) {
			const f = foot(p),
				{ list } = this.path!;
			list.set([...p, 0.5, ...f, 0.5], list.length - 8);
			q.writeBuffer(this.lineBuffer!, list.byteLength - 32, list, list.length - 8);
		}
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		if (this.away || !this.n) return;
		const { dots, lines } = this.pipes[n];
		p.setBindGroup(0, this.group);
		p.setPipeline(dots);
		p.setVertexBuffer(0, this.buffer);
		p.draw(4, this.n);
		if (this.path && this.on[this.data[this.path.sat * 8 + 3]]) {
			const half = (this.path.list.length / 4 - 2) / 2;
			p.setPipeline(lines);
			p.setVertexBuffer(0, this.lineBuffer);
			p.setVertexBuffer(1, this.lineBuffer, 16);
			p.draw(4, half - 1, 0, 0);
			p.draw(4, half - 1, 0, half);
			p.draw(4, 1, 0, half * 2);
			p.setPipeline(dots);
		}
		if (this.marks.length) {
			p.setVertexBuffer(0, this.markBuffer);
			p.draw(4, this.marks.length);
		}
	}
	/** i 番の、画面での場所（CSS px）。見えなければ null */
	where(i: number, s = this.gone): [number, number] | null {
		const eye = this.shot,
			p = this.place(i, s);
		if (!eye || !p || this.away || !this.on[this.data[i * 8 + 3]]) return null;
		const d = sub(p, eye.pos),
			w = dot(d, eye.fwd);
		if (w <= 0) return null;
		const x = eye.w / 2 + (dot(d, eye.right) * eye.focal) / w,
			y = eye.h / 2 - (dot(d, eye.up) * eye.focal) / w;
		return x < 0 || y < 0 || x > eye.w || y > eye.h || hidden(eye.pos, p) ? null : [x, y];
	}
	/** 画面の点に一番近い衛星（reach＝届く px）。無ければ -1 */
	pick(x: number, y: number, reach: number): number {
		let best = -1,
			least = reach;
		const s = this.gone;
		for (let i = 0; i < this.n; i++) {
			const p = this.where(i, s),
				d = p ? Math.hypot(p[0] - x, p[1] - y) : Infinity;
			if (d < least) {
				least = d;
				best = i;
			}
		}
		return best;
	}
	destroy(): void {
		for (const b of [this.uni, this.buffer, this.markBuffer, this.lineBuffer]) b?.destroy();
	}
}
/** 真下の地面 */
function foot(p: V3): V3 {
	const [lon, lat] = toLonLat(p);
	return ecef(lon, lat);
}
