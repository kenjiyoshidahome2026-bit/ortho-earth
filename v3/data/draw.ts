// 点・弧・軌跡を GPU で描く（地図の全部を描いた後に重ねる）。式と見た目は V2（packages/globe の points-gl.ts・arcs-gl.ts・trips-gl.ts）と同じ。
// 位置は層の真ん中からの差で持つ。地球の裏の物は描かない。地形と建物に隠すのは depthTest を頼んだ時だけ。
import type { Eye } from "../src/camera.ts";
import { toScreen } from "../src/camera.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import type { Extra } from "../src/globe.ts";
import type { Feature } from "../src/overlay.ts";
import { dot, ecef, len, sub, toLonLat } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Baked } from "./bake.ts";

const R = 6378137;
const HEAD = /* wgsl */ `
struct Uni { clip: mat4x4f, o: vec3f, oe: f32, e: vec3f, dpr: f32, vp: vec2f, time: f32, blend: f32, keep: vec4f, brush: vec4f, trail: f32, fade: f32, steps: f32, pad: f32 };   // o・e＝層の真ん中と、そこから目までの差（地球の半径＝1）
struct Item { color: u32, color2: u32, size: f32, height: f32, value: f32, on: u32 };
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var<storage, read> nodes: array<vec4f>;
@group(0) @binding(2) var<storage, read> items: array<Item>;
@group(0) @binding(3) var<storage, read> more: array<vec4f>;   // 点＝動く前の場所
@group(0) @binding(4) var<storage, read> segs: array<vec2u>;
struct V { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) q: vec2f, @location(2) half: f32, @location(3) hid: f32, @location(4) t: f32, @location(5) long: f32 };
const OFF = V(vec4f(2.0, 2.0, 2.0, 1.0), vec4f(0.0), vec2f(0.0), 0.0, -1.0, 0.0, 0.0);
fn hidden(m: vec3f) -> f32 { let p = m / ${R}.0; return U.oe - dot(U.o, p) + dot(p, U.e) - dot(p, p); }   // 0 より小さい＝地球の裏
fn clipOf(p: vec3f) -> vec4f { return U.clip * vec4f(p, 1.0); }
fn scr(c: vec4f) -> vec2f { return vec2f(c.x / c.w + 1.0, 1.0 - c.y / c.w) * 0.5 * U.vp; }
fn shown(i: Item) -> bool { return i.on == 1u && (U.keep.z < 0.5 || (i.value >= U.keep.x && i.value <= U.keep.y)); }
fn away(c: vec4f) -> bool { return U.brush.z > 0.0 && (c.w <= 0.0 || distance(scr(c), U.brush.xy) > U.brush.z); }
fn paint(c: vec4f, a: f32) -> vec4f { return vec4f(c.rgb * c.a * a, c.a * a); }
`;
const POINTS =
	HEAD +
	/* wgsl */ `
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> V {
	let i = items[n]; let p = mix(more[n].xyz, nodes[n].xyz, U.blend); let c = clipOf(p); if (!shown(i) || c.w <= 0.0 || away(c)) { return OFF; }
	let r = i.size * U.dpr; let q = (vec2f(f32(v & 1u), f32(v >> 1u)) * 2.0 - 1.0) * (r + 1.0);
	return V(vec4f(c.xy + q * 2.0 / U.vp * c.w, c.zw), unpack4x8unorm(i.color), q, r, hidden(p), 0.0, 0.0);
}
@fragment fn fs(v: V) -> @location(0) vec4f { let a = clamp(v.half + 0.5 - length(v.q), 0.0, 1.0); if (v.hid < 0.0 || a <= 0.0) { discard; } return paint(v.color, a); }`;
const ARCS =
	HEAD +
	/* wgsl */ `
fn arc(a: vec3f, b: vec3f, th: f32, h: f32, t: f32) -> vec3f {
	var ca = 1.0 - t; var cb = t; if (th > 1e-4) { ca = sin((1.0 - t) * th) / sin(th); cb = sin(t * th) / sin(th); }
	let rel = ca * a + cb * b + 2.0 * sin((1.0 - t) * th * 0.5) * sin(t * th * 0.5) / cos(th * 0.5) * U.o * ${R}.0;   // ca + cb − 1 を、引き算をせずに出す（近い 2 点でも崩れない）
	return rel + normalize(rel / ${R}.0 + U.o) * 4.0 * h * length(b - a) * t * (1.0 - t);
}
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> V {
	let i = items[n]; let a = nodes[2u * n].xyz; let b = nodes[2u * n + 1u].xyz; if (!shown(i) || (away(clipOf(a)) && away(clipOf(b)))) { return OFF; }
	let t = f32(v >> 1u) / U.steps; let side = f32(v & 1u) * 2.0 - 1.0; let th = 2.0 * asin(clamp(length(b - a) / (2.0 * ${R}.0), 0.0, 0.99999)); let s = select(-1.0, 1.0, t < 1.0);
	let p = arc(a, b, th, i.height, t); let c = clipOf(p); if (c.w <= 0.0) { return OFF; } var d = clipOf(arc(a, b, th, i.height, t + s / U.steps)); if (d.w <= 0.0) { d = c; }
	let g = (scr(d) - scr(c)) * s; let l = length(g); let f = select(vec2f(1.0, 0.0), g / max(l, 1e-6), l > 1e-6); let half = i.size * U.dpr * 0.5; let y = side * (half + 1.0); let o = vec2f(-f.y, f.x) * y;
	return V(vec4f(c.xy + vec2f(o.x, -o.y) * 2.0 / U.vp * c.w, c.zw), mix(unpack4x8unorm(i.color), unpack4x8unorm(i.color2), t), vec2f(0.0, y), half, hidden(p), 0.0, 0.0);
}
@fragment fn fs(v: V) -> @location(0) vec4f { let a = clamp(v.half + 0.5 - abs(v.q.y), 0.0, 1.0); if (v.hid < 0.0 || a <= 0.0) { discard; } return paint(v.color, a); }`;
const TRIPS =
	HEAD +
	/* wgsl */ `
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) n: u32) -> V {
	let s = segs[n]; let i = items[s.y]; let a = nodes[s.x]; let b = nodes[s.x + 1u]; let c = clipOf(a.xyz); let d = clipOf(b.xyz);
	if (!shown(i) || c.w <= 0.0 || d.w <= 0.0 || a.w > U.time || b.w < U.time - U.trail || (away(c) && away(d))) { return OFF; }
	let p = scr(c); let g = scr(d) - p; let l = length(g); let f = select(vec2f(1.0, 0.0), g / max(l, 1e-6), l > 1e-6); let half = i.size * U.dpr * 0.5; let far = (v & 1u) == 1u; let e = half + 1.0;
	let q = vec2f(select(-e, l + e, far), (f32(v >> 1u) * 2.0 - 1.0) * e); let o = f * select(-e, e, far) + vec2f(-f.y, f.x) * q.y; let w = select(c, d, far); let k = clamp(q.x / max(l, 1e-3), -1.0, 2.0);
	return V(vec4f(w.xy + vec2f(o.x, -o.y) * 2.0 / U.vp * w.w, w.zw), unpack4x8unorm(i.color), q, half, hidden(select(a.xyz, b.xyz, far)), mix(a.w, b.w, k), l);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let a = clamp(v.half + 0.5 - distance(v.q, vec2f(clamp(v.q.x, 0.0, v.long), 0.0)), 0.0, 1.0); let age = U.time - v.t; if (v.hid < 0.0 || a <= 0.0 || age < 0.0 || age > U.trail) { discard; }
	return paint(v.color, a * select(1.0, 1.0 - age / U.trail, U.fade > 0.5));
}`;
const CODE = { points: POINTS, arcs: ARCS, trips: TRIPS },
	STEPS = 32,
	/** 1 コマで、足元の高さを見直す点の数と、見直しの間（ms） */ LOT = 2000,
	GAP = 400;

export interface DrawOptions {
	depthTest?: boolean;
	/** 高さの元：地面（既定）か、海面 */ absolute?: boolean;
}
export class Stroke implements Veil, Extra {
	readonly veil = this;
	on = true;
	time = 0;
	trail = 1;
	fade = true;
	range: [number, number] | null = null;
	/** CSS px */ brush: [number, number, number] | null = null;
	mask: ((lon: number, lat: number) => boolean) | null = null;
	/** 毎コマの初めに呼ぶ（軌跡の時刻を進める） */ tick: (() => void) | null = null;
	b: Baked | null = null;
	private id: string;
	private device: GPUDevice;
	private pipes: Record<Samples, GPURenderPipeline> | null = null;
	private layout: GPUBindGroupLayout;
	private uni: GPUBuffer;
	private group: GPUBindGroup | null = null;
	private own: GPUBuffer[] = [];
	private xyz = new Float32Array(0);
	private ground = new Float32Array(0);
	private origin: V3 = [0, 0, 0];
	/** 軌跡の時刻の起点。GPU へは、ここからの差を渡す（1970 年からのミリ秒は f32 では約 2 分刻みに丸まる） */ private base = 0;
	private cursor = 0;
	private last = 0;
	private due = 0;
	private shift: { from: number; ms: number } | null = null;
	private absolute: boolean;
	private heightAt: (p: [number, number]) => number | null;
	private redraw: () => void;
	private propsOf: (index: number) => Feature["props"];
	constructor(
		id: string,
		kind: Baked["kind"],
		{ device, format, depthFormat }: Paint,
		o: DrawOptions,
		heightAt: Stroke["heightAt"],
		redraw: () => void,
		propsOf: Stroke["propsOf"],
	) {
		this.id = id;
		this.device = device;
		this.absolute = !!o.absolute;
		this.heightAt = heightAt;
		this.redraw = redraw;
		this.propsOf = propsOf;
		const S = GPUShaderStage,
			read: GPUBufferBindingLayout = { type: "read-only-storage" };
		this.layout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: S.VERTEX | S.FRAGMENT, buffer: {} },
				...[1, 2, 3, 4].map((binding) => ({ binding, visibility: S.VERTEX, buffer: read })),
			],
		});
		this.uni = device.createBuffer({ size: 176, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const module = device.createShaderModule({ code: CODE[kind] }),
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
			pipe = (count: Samples) =>
				device.createRenderPipeline({
					layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
					vertex: { module },
					fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
					primitive: { topology: "triangle-strip" },
					multisample: { count },
					depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: o.depthTest ? "greater-equal" : "always" },
				});
		this.pipes = { 1: pipe(1), 4: pipe(4) };
	}
	/** 中身を入れ替える。ease＝点を、今の場所から動かす時間（ms） */
	set(b: Baked, ease = 0): void {
		const { device } = this,
			n = b.nodes.length / 4,
			old = ease && this.b?.n === b.n ? this.xyz : null,
			before = this.origin;
		this.b = b;
		this.base = b.kind === "trips" ? b.time[0] : 0;
		this.ground = new Float32Array(n);
		this.xyz = new Float32Array(n * 4);
		this.cursor = 0;
		this.last = 0;
		let c: V3 = [0, 0, 0];
		const at = (i: number): V3 => ecef(b.nodes[4 * i], b.nodes[4 * i + 1], b.nodes[4 * i + 2]);
		for (let i = 0; i < n; i++) {
			const p = at(i);
			c = [c[0] + p[0], c[1] + p[1], c[2] + p[2]];
		}
		const r = len(c);
		this.origin = n ? (r > 1 ? [(c[0] / r) * R, (c[1] / r) * R, (c[2] / r) * R] : at(0)) : [0, 0, 0];
		for (let i = 0; i < n; i++) {
			this.ground[i] = this.absolute ? 0 : (this.heightAt([b.nodes[4 * i], b.nodes[4 * i + 1]]) ?? 0);
			this.place(i);
			this.xyz[4 * i + 3] = b.nodes[4 * i + 3] - this.base;
		}
		const from = old
			? old.map((v, i) => (i % 4 < 3 ? v + before[i % 4] - this.origin[i % 4] : v))
			: b.kind === "points"
				? this.xyz
				: new Float32Array(4);
		this.shift = old ? { from: performance.now(), ms: ease } : null;
		for (const x of this.own) x.destroy();
		const make = (size: number): GPUBuffer =>
			device.createBuffer({ size: Math.max(32, size), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		this.own = [make(this.xyz.byteLength), make(b.n * 24), make(from.byteLength), make(b.segments.byteLength)];
		device.queue.writeBuffer(this.own[0], 0, this.xyz);
		this.looks();
		device.queue.writeBuffer(this.own[2], 0, from as Float32Array<ArrayBuffer>);
		device.queue.writeBuffer(this.own[3], 0, b.segments as Uint32Array<ArrayBuffer>);
		this.group = n
			? device.createBindGroup({
					layout: this.layout,
					entries: [this.uni, ...this.own].map((buffer, binding) => ({ binding, resource: { buffer } })),
				})
			: null;
		this.redraw();
	}
	/** 1 つずつの見た目と、マスクの中か */
	looks(): void {
		const { b } = this;
		if (!b) return;
		const u = new Uint32Array(b.n * 6),
			f = new Float32Array(u.buffer);
		for (let i = 0; i < b.n; i++) {
			u[6 * i] = b.color[i];
			u[6 * i + 1] = b.color2[i];
			f[6 * i + 2] = b.size[i];
			f[6 * i + 3] = b.height[i];
			f[6 * i + 4] = b.value[i];
			u[6 * i + 5] = +this.lets(i);
		}
		this.device.queue.writeBuffer(this.own[1], 0, u);
		this.redraw();
	}
	private lets(i: number): boolean {
		const b = this.b!,
			k = 4 * b.first[i];
		return !this.mask || this.mask(b.nodes[k], b.nodes[k + 1]);
	}
	private place(i: number): void {
		const { nodes } = this.b!,
			p = ecef(nodes[4 * i], nodes[4 * i + 1], nodes[4 * i + 2] + this.ground[i]);
		for (let k = 0; k < 3; k++) this.xyz[4 * i + k] = p[k] - this.origin[k];
	}
	private spot(i: number): V3 {
		const { xyz, origin: o } = this;
		return [xyz[4 * i] + o[0], xyz[4 * i + 1] + o[1], xyz[4 * i + 2] + o[2]];
	}
	/** 細かい地面が届いたら、足元を合わせ直す。1 コマに少しずつ */
	private settle(now: number): void {
		const n = this.ground.length;
		if (this.absolute || !n) return;
		if (this.cursor >= n) {
			if (now - this.last < GAP) {
				if (!this.due)
					this.due = window.setTimeout(() => {
						this.due = 0;
						this.redraw();
					}, GAP);
				return;
			}
			this.cursor = 0;
		}
		const { nodes } = this.b!,
			end = Math.min(n, this.cursor + LOT);
		let a = Infinity,
			z = -1;
		for (let i = this.cursor; i < end; i++) {
			const h = this.heightAt([nodes[4 * i], nodes[4 * i + 1]]);
			if (h === null || Math.abs(h - this.ground[i]) < 0.5) continue;
			this.ground[i] = h;
			this.place(i);
			a = Math.min(a, i);
			z = i;
		}
		if (z >= 0) this.device.queue.writeBuffer(this.own[0], a * 16, this.xyz as Float32Array<ArrayBuffer>, a * 4, (z - a + 1) * 4);
		this.cursor = end;
		if (end >= n) {
			this.last = now;
			if (z >= 0 && !this.due)
				this.due = window.setTimeout(() => {
					this.due = 0;
					this.redraw();
				}, GAP);
		} else requestAnimationFrame(this.redraw);
	}
	prepare(_: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void {
		this.tick?.();
		if (!this.on || !this.group) return;
		const now = performance.now();
		this.settle(now);
		const { right: r, up: u, fwd: f } = eye,
			sx = (2 * eye.focal) / eye.w,
			sy = (2 * eye.focal) / eye.h,
			o = sub(this.origin, eye.pos),
			d = w / eye.w,
			e: V3 = [-o[0] / R, -o[1] / R, -o[2] / R],
			c: V3 = [this.origin[0] / R, this.origin[1] / R, this.origin[2] / R];
		let blend = 1;
		if (this.shift) {
			const t = Math.min(1, (now - this.shift.from) / this.shift.ms);
			blend = t * t * (3 - 2 * t);
			if (t < 1) requestAnimationFrame(this.redraw);
			else this.shift = null;
		}
		this.device.queue.writeBuffer(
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
				...c,
				dot(c, e),
				...e,
				d,
				w,
				h,
				this.time - this.base,
				blend,
				...(this.range ?? [0, 0]),
				+!!this.range,
				0,
				...(this.brush ? this.brush.map((v) => v * d) : [0, 0, 0]),
				0,
				Math.max(this.trail, 1e-9),
				+this.fade,
				STEPS,
				0,
			]),
		);
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		const { b } = this;
		if (!this.on || !this.group || !b) return;
		p.setPipeline(this.pipes![n]);
		p.setBindGroup(0, this.group);
		if (b.kind === "arcs") p.draw(2 * (STEPS + 1), b.n);
		else p.draw(4, b.kind === "points" ? b.n : b.segments.length / 2);
	}
	/** 画面の点から reach（px）までで、一番近い物 */
	near(x: number, y: number, eye: Eye, reach: number): { i: number; d: number; at: [number, number] } | null {
		const { b } = this;
		if (!b || !this.on) return null;
		let best: { i: number; d: number; at: V3 } | null = null;
		const seen = (p: V3): V3 | null =>
				p[0] * (eye.pos[0] - p[0]) + p[1] * (eye.pos[1] - p[1]) + p[2] * (eye.pos[2] - p[2]) < 0 ? null : toScreen(eye, p),
			lets = (i: number) => (!this.range || (b.value[i] >= this.range[0] && b.value[i] <= this.range[1])) && this.lets(i),
			far = (q: V3 | null) => !!this.brush && (!q || Math.hypot(q[0] - this.brush[0], q[1] - this.brush[1]) > this.brush[2]);
		const line = (i: number, p: V3, q: V3): void => {
			const a = seen(p),
				c = seen(q);
			if (!a || !c) return;
			const dx = c[0] - a[0],
				dy = c[1] - a[1],
				l = dx * dx + dy * dy,
				t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0,
				d = Math.max(0, Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y) - b.size[i] / 2);
			if (d <= reach && (!best || d <= best.d))
				best = { i, d, at: [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t] };
		};
		if (b.kind === "points")
			for (let i = 0; i < b.n; i++) {
				const p = this.spot(i),
					q = seen(p);
				if (!q) continue;
				const d = Math.max(0, Math.hypot(q[0] - x, q[1] - y) - b.size[i]);
				if (d <= reach && (!best || d <= (best as { d: number }).d) && lets(i) && !far(q)) best = { i, d, at: p };
			}
		else if (b.kind === "arcs")
			for (let i = 0; i < b.n; i++) {
				if (!lets(i)) continue;
				const p = this.spot(2 * i),
					q = this.spot(2 * i + 1);
				if (this.brush && far(seen(p)) && far(seen(q))) continue;
				const l = len(sub(q, p)),
					th = 2 * Math.asin(Math.min(0.99999, l / (2 * R)));
				let was = p;
				for (let k = 1; k <= STEPS; k++) {
					const t = k / STEPS,
						a = th > 1e-6 ? Math.sin((1 - t) * th) / Math.sin(th) : 1 - t,
						c = th > 1e-6 ? Math.sin(t * th) / Math.sin(th) : t,
						m: V3 = [a * p[0] + c * q[0], a * p[1] + c * q[1], a * p[2] + c * q[2]],
						up = 1 + (4 * b.height[i] * l * t * (1 - t)) / len(m),
						s: V3 = [m[0] * up, m[1] * up, m[2] * up];
					line(i, was, s);
					was = s;
				}
			}
		else
			for (let k = 0; k < b.segments.length; k += 2) {
				const a = b.segments[k],
					i = b.segments[k + 1],
					s = b.nodes[4 * a + 3],
					e = b.nodes[4 * a + 7];
				if (s > this.time || e < this.time - this.trail || !lets(i)) continue;
				const p = this.spot(a),
					q = this.spot(a + 1),
					cut = (t: number): V3 => {
						const m = e > s ? Math.max(0, Math.min(1, (t - s) / (e - s))) : 0;
						return [p[0] + (q[0] - p[0]) * m, p[1] + (q[1] - p[1]) * m, p[2] + (q[2] - p[2]) * m];
					};
				line(i, cut(this.time - this.trail), cut(this.time));
			}
		const g = best as { i: number; d: number; at: V3 } | null;
		if (!g) return null;
		const [lon, lat] = toLonLat(g.at);
		return { i: g.i, d: g.d, at: [lon, lat] };
	}
	hit(x: number, y: number, eye: Eye): Feature | null {
		const g = this.near(x, y, eye, 8),
			b = this.b!;
		if (!g) return null;
		const k = b.first[g.i],
			end = b.kind === "trips" ? (b.first[g.i + 1] ?? b.nodes.length / 4) : k + 1,
			parts =
				b.kind === "arcs"
					? [Float64Array.of(...g.at)]
					: [Float64Array.from({ length: 2 * (end - k) }, (_, i) => b.nodes[4 * (k + (i >> 1)) + (i % 2)])];
		return {
			from: this.id,
			index: b.index[g.i],
			props: this.propsOf(b.index[g.i]),
			shapes: [{ type: b.kind === "trips" ? 1 : 0, parts }],
		};
	}
	destroy(): void {
		clearTimeout(this.due);
		this.group = null;
		this.b = null;
		for (const x of [...this.own, this.uni]) x.destroy();
	}
}
