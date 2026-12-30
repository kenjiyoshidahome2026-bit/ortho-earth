// 震源を球で描く（WebGPU）。決まりは v2（apps/quakes/quakes-gl.js）と同じ：
//   位置＝震源（深さの分だけ地面の下）／色＝深さ／大きさ＝エネルギー（半径 ∝ 10^(0.5M)・M6 を基準に実寸）。小さ過ぎる物は最小の大きさで薄く
//   透け＝目からの線が地球の中を通る長さ L に応じて exp(−L/λ)。裏側は見えず、深い震源は少し沈んで見える
// 球は、目を向いた円に球の陰影を付けた物。M6 以下はマグニチュードの順、大きい物は奥から順に重ねる（地下に在るので、地面の奥行きは見ない）。
import type { Eye } from "../../src/camera.ts";
import type { Paint, Samples, Veil } from "../../src/gpu.ts";
import { A, F, dot, sub } from "../../src/math.ts";
import type { V3 } from "../../src/math.ts";

/** これより大きい物を、大きい地震として扱う */ export const BIG = 6;
/** M6 の半径（m） */ const M6 = 15000;
const DEEP = 700;
/** 色の段：√(深さ/700km) → 色 */
export const STOPS: [number, V3][] = [
	[0, [255, 38, 38]],
	[0.15, [255, 48, 34]],
	[0.3, [255, 140, 26]],
	[0.42, [255, 214, 32]],
	[0.55, [86, 214, 96]],
	[0.72, [30, 196, 255]],
	[1, [52, 84, 255]],
];
export const depthAt = (km: number): number => Math.sqrt(Math.min(Math.max(km, 0), DEEP) / DEEP);
export function depthColor(km: number): V3 {
	const t = depthAt(km),
		i = Math.max(
			1,
			STOPS.findIndex(([s]) => t <= s),
		),
		[a, p] = STOPS[i - 1],
		[b, q] = STOPS[i],
		k = (t - a) / (b - a);
	return [0, 1, 2].map((c) => Math.round(p[c] + (q[c] - p[c]) * k)) as V3;
}
export interface Look {
	mag: [number, number];
	/** 小数の年 [から, まで) */ years: [number, number];
	/** 球の大きさの倍率 */ size: number;
	/** 小さい地震の濃さ */ faint: number;
	/** 地球の透け具合 0〜1 */ clear: number;
}
/** 1 件＝地心座標（m）・マグニチュード・深さ（km）・年 */
const FLOATS = 6;
/** 透けの減衰長（地球の半径を 1 として） */ const reach = (clear: number): number => 0.012 + 0.28 * clear * clear;
const small = (m: number): number => (m > BIG ? 2.2 : 1.1);

/** 目からの線が、地球の中を通る分の見え方 0〜1（楕円体は、球へ伸ばして数える） */
export function seen(eye: V3, p: V3, clear: number): number {
	const k = 1 / (1 - F),
		e = [eye[0] / A, eye[1] / A, (eye[2] / A) * k],
		d = [p[0] / A - e[0], p[1] / A - e[1], (p[2] / A) * k - e[2]],
		a = d[0] ** 2 + d[1] ** 2 + d[2] ** 2,
		b = e[0] * d[0] + e[1] * d[1] + e[2] * d[2],
		s = b * b - a * (e[0] ** 2 + e[1] ** 2 + e[2] ** 2 - 1);
	if (s <= 0) return 1;
	const r = Math.sqrt(s),
		into = (t: number): number => Math.min(1, Math.max(0, t));
	return Math.exp((-(into((-b + r) / a) - into((-b - r) / a)) * Math.sqrt(a)) / reach(clear));
}

const CODE = /* wgsl */ `
struct U { right: vec4f, up: vec4f, fwd: vec4f, eye: vec4f, view: vec4f, mag: vec2f, years: vec2f, size: f32, faint: f32, reach: f32, squash: f32 }   // view＝画面の大きさ・焦点・手前の限り／eye.w＝密度
@group(0) @binding(0) var<uniform> u: U;
struct V { @builtin(position) pos: vec4f, @location(0) p: vec2f, @location(1) @interpolate(flat) color: vec4f, @location(2) @interpolate(flat) r: f32 }
fn depthColor(km: f32) -> vec3f {
	let t = sqrt(clamp(km, 0.0, ${DEEP}.0) / ${DEEP}.0);
	var c = vec3f(${STOPS[0][1].map((v) => (v / 255).toFixed(4))});
	${STOPS.slice(1)
		.map(
			([b, q], i) =>
				`c = mix(c, vec3f(${q.map((v) => (v / 255).toFixed(4))}), clamp((t - ${STOPS[i][0].toFixed(3)}) / ${(b - STOPS[i][0]).toFixed(3)}, 0.0, 1.0));`,
		)
		.join("\n\t")}
	return c;
}
fn seen(p: vec3f) -> f32 {
	let e = u.eye.xyz * vec3f(1.0, 1.0, u.squash) / ${A}.0; let d = p * vec3f(1.0, 1.0, u.squash) / ${A}.0 - e;
	let a = dot(d, d); let b = dot(e, d); let s = b * b - a * (dot(e, e) - 1.0); if (s <= 0.0) { return 1.0; }
	let r = sqrt(s); return exp(-(clamp((-b + r) / a, 0.0, 1.0) - clamp((-b - r) / a, 0.0, 1.0)) * sqrt(a) / u.reach);
}
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) at: vec3f, @location(1) what: vec3f) -> V {
	var o: V; o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
	if (what.x < u.mag.x || what.x > u.mag.y || what.z < u.years.x || what.z >= u.years.y) { return o; }
	let d = at - u.eye.xyz; let w = dot(d, u.fwd.xyz); if (w <= u.view.w) { return o; }
	let see = seen(at); if (see < 0.015) { return o; }
	let big = what.x > ${BIG}.0; let least = select(1.1, 2.2, big) * u.eye.w;
	let px = ${M6}.0 * u.size * pow(10.0, 0.5 * (what.x - 6.0)) * u.view.z / w; let r = max(px, least);
	o.r = r; o.p = (vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0) * (r + 1.0);   // 円を囲む三角 1 枚。1 画素は、縁をぼかす余白
	o.pos = vec4f((vec2f(dot(d, u.right.xyz), dot(d, u.up.xyz)) * u.view.z / w + o.p) * 2.0 / u.view.xy, 0.5, 1.0);
	o.color = vec4f(depthColor(what.y), see * select(select(max(u.faint, px / least), 1.0, px >= least), 0.94, big)); return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let cover = clamp(v.r + 0.5 - length(v.p), 0.0, 1.0); if (cover <= 0.0) { discard; }
	var c = v.color.rgb;
	if (v.r > 1.5) {   // 左上から照らす
		let q = v.p / v.r; let n = vec3f(q, sqrt(max(0.0, 1.0 - dot(q, q)))); let l = normalize(vec3f(-0.45, 0.55, 0.7));
		c = c * (0.32 + 0.78 * max(dot(n, l), 0.0)) + pow(max(dot(reflect(-l, n), vec3f(0.0, 0.0, 1.0)), 0.0), 28.0) * 0.45;
	}
	let a = v.color.a * cover; return vec4f(c * a, a);
}`;

export interface Batch {
	n: number;
	/** 大きい物は末尾に並ぶ：その数 */ big: number;
	at: Float32Array<ArrayBuffer>;
}
export class Balls implements Veil {
	look: Look = { mag: [2, 10], years: [0, 9999], size: 1, faint: 0.22, clear: 0.6 };
	private device: GPUDevice;
	private uni: GPUBuffer;
	private group: GPUBindGroup;
	private pipes: Record<Samples, GPURenderPipeline>;
	private batches: (Batch & { buffer: GPUBuffer })[] = [];
	/** 大きい物だけの写し（奥から順に並べて送る） */ private bigs = {
		n: 0,
		all: new Float32Array(0),
		out: new Float32Array(0),
		buffer: null as GPUBuffer | null,
	};
	private shot: { eye: Eye; ratio: number } | null = null;
	constructor({ device, format, depthFormat }: Paint) {
		this.device = device;
		const module = device.createShaderModule({ code: CODE }),
			layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: 1, buffer: {} }] }),
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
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
									{ shaderLocation: 0, offset: 0, format: "float32x3" },
									{ shaderLocation: 1, offset: 12, format: "float32x3" },
								],
							},
						],
					},
					fragment: { module, targets: [{ format, blend: { color: over, alpha: { srcFactor: "zero", dstFactor: "one" } } }] },
					multisample: { count },
					depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "always" },
				});
		this.uni = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: this.uni } }] });
		this.pipes = { 1: pipe(1), 4: pipe(4) };
	}
	/** 層 q を差し替える（マグニチュードの順に並んだ列） */
	put(q: number, b: Batch): void {
		this.batches[q]?.buffer.destroy();
		const buffer = this.device.createBuffer({
			size: Math.max(24, b.at.byteLength),
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		this.device.queue.writeBuffer(buffer, 0, b.at);
		this.batches[q] = { ...b, buffer };
		const all = this.batches.filter(Boolean).map((l) => l.at.subarray((l.n - l.big) * FLOATS)),
			size = all.reduce((n, a) => n + a.length, 0),
			g = { n: 0, all: new Float32Array(size), out: new Float32Array(size), buffer: null as GPUBuffer | null };
		for (const a of all) {
			g.all.set(a, g.n);
			g.n += a.length;
		}
		this.bigs.buffer?.destroy();
		if (size) g.buffer = this.device.createBuffer({ size: size * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		this.bigs = g;
	}
	/** 見せる大きい地震を、奥から順に並べて送る */
	private sort(eye: Eye): void {
		const g = this.bigs,
			{ mag, years } = this.look,
			far: [number, number][] = [];
		for (let i = 0; i < g.all.length; i += FLOATS) {
			const m = g.all[i + 3],
				y = g.all[i + 5];
			if (m < mag[0] || m > mag[1] || y < years[0] || y >= years[1]) continue;
			far.push([
				(g.all[i] - eye.pos[0]) * eye.fwd[0] + (g.all[i + 1] - eye.pos[1]) * eye.fwd[1] + (g.all[i + 2] - eye.pos[2]) * eye.fwd[2],
				i,
			]);
		}
		far.sort((a, b) => b[0] - a[0]);
		far.forEach(([, i], k) => g.out.set(g.all.subarray(i, i + FLOATS), k * FLOATS));
		g.n = far.length;
		if (g.n) this.device.queue.writeBuffer(g.buffer!, 0, g.out, 0, g.n * FLOATS);
	}
	prepare(_: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void {
		const ratio = w / eye.w,
			{ mag, years, size, faint, clear } = this.look;
		this.shot = { eye, ratio };
		this.device.queue.writeBuffer(
			this.uni,
			0,
			new Float32Array([
				...eye.right, 0, ...eye.up, 0, ...eye.fwd, 0, ...eye.pos, ratio,
				w, h, eye.focal * ratio, near, ...mag, ...years, size, faint, reach(clear), 1 / (1 - F),
			]), // prettier-ignore
		);
		this.sort(eye);
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		p.setPipeline(this.pipes[n]);
		p.setBindGroup(0, this.group);
		for (const b of this.batches)
			if (b) {
				// 並びはマグニチュードの順＝見せない小さい物は、初めから送らない
				const from = lower(b, this.look.mag[0]),
					to = b.n - b.big;
				if (to <= from) continue;
				p.setVertexBuffer(0, b.buffer);
				p.draw(3, to - from, 0, from);
			}
		if (this.bigs.n) {
			p.setVertexBuffer(0, this.bigs.buffer);
			p.draw(3, this.bigs.n);
		}
	}
	/** 層 q の i 番の、画面での場所と半径（CSS px）。見えなければ null */
	where(q: number, i: number): { x: number; y: number; r: number } | null {
		if (!this.shot) return null;
		const { eye } = this.shot,
			{ at } = this.batches[q],
			o = i * FLOATS,
			p: V3 = [at[o], at[o + 1], at[o + 2]],
			d = sub(p, eye.pos),
			w = dot(d, eye.fwd);
		if (w <= 0) return null;
		const x = eye.w / 2 + (dot(d, eye.right) * eye.focal) / w,
			y = eye.h / 2 - (dot(d, eye.up) * eye.focal) / w;
		if (x < 0 || y < 0 || x > eye.w || y > eye.h || seen(eye.pos, p, this.look.clear) < 0.05) return null;
		const m = at[o + 3];
		return { x, y, r: Math.max((M6 * this.look.size * 10 ** (0.5 * (m - 6)) * eye.focal) / w, small(m)) };
	}
	shown(q: number, i: number): boolean {
		const { at } = this.batches[q],
			{ mag, years } = this.look,
			m = at[i * FLOATS + 3],
			y = at[i * FLOATS + 5];
		return m >= mag[0] && m <= mag[1] && y >= years[0] && y < years[1];
	}
	/** 画面の点に在る地震（近さが同じくらいなら、大きい方） */
	pick(x: number, y: number): [number, number] | null {
		let best: [number, number] | null = null,
			least = Infinity;
		this.batches.forEach((b, q) => {
			for (let i = lower(b, this.look.mag[0]); i < b.n; i++) {
				if (!this.shown(q, i)) continue;
				const s = this.where(q, i);
				if (!s) continue;
				const reach = Math.max(s.r, 5),
					d = Math.hypot(s.x - x, s.y - y);
				if (d > reach) continue;
				const score = d / reach - b.at[i * FLOATS + 3] * 0.02;
				if (score < least) {
					least = score;
					best = [q, i];
				}
			}
		});
		return best;
	}
	destroy(): void {
		this.uni.destroy();
		this.bigs.buffer?.destroy();
		for (const b of this.batches) b?.buffer.destroy();
	}
}
/** マグニチュードが m 以上の、初めの番号 */
export function lower({ n, at }: Batch, m: number): number {
	let a = 0,
		b = n;
	while (a < b) {
		const c = (a + b) >> 1;
		if (at[c * FLOATS + 3] < m) a = c + 1;
		else b = c;
	}
	return a;
}
