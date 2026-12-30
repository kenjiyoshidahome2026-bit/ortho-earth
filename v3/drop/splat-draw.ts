// Gaussian splat を描く（頁の側・初めて開いた時に読み込む）。地図の全部を描いた後に、奥の物から順に透かして重ねる。地図の奥行きには隠れるが、自分の奥行きは書かない。
// 並べ替えは GPU で（鍵と数・累積・散らしの 3 段）、見る向きが変わった時だけ。式は V2 の @ortho-earth/splat（sdk/splat/src/splat-gpu.ts）と同じ。
import { dot, len, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Eye } from "../src/camera.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import type { Globe } from "../src/globe.ts";
import type { Splats } from "./splats.ts";

const DRAW = /* wgsl */ `
struct Uni { clip: mat4x4f, rot: mat3x3f, vp: vec2f, near: f32, scale: f32, degree: u32, words: u32, ahead: f32 }
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var<storage, read> ctr: array<vec4f>;
@group(0) @binding(2) var<storage, read> cov: array<f32>;
@group(0) @binding(3) var<storage, read> order: array<u32>;
@group(0) @binding(4) var<storage, read> sh: array<u32>;
struct V { @builtin(position) pos: vec4f, @location(0) color: vec4f, @location(1) p: vec2f }
fn one(b: u32, j: u32) -> f32 { let v = unpack4x8snorm(sh[b + (j >> 2u)]); return v[j & 3u]; }
fn co(b: u32, k: u32) -> vec3f { return vec3f(one(b, k * 3u), one(b, k * 3u + 1u), one(b, k * 3u + 2u)); }
// 見る向き d（元の軸）での色の足し分：3DGS の決まり
fn tint(i: u32, d: vec3f) -> vec3f {
	let b = i * U.words; let x = d.x; let y = d.y; let z = d.z; var r = 0.4886025119029199 * (z * co(b, 1u) - y * co(b, 0u) - x * co(b, 2u));
	if (U.degree >= 2u) {
		let xx = x * x; let yy = y * y; let zz = z * z;
		r += 1.0925484305920792 * (x * y * co(b, 3u) - y * z * co(b, 4u) - x * z * co(b, 6u)) + 0.31539156525252005 * (2.0 * zz - xx - yy) * co(b, 5u) + 0.5462742152960396 * (xx - yy) * co(b, 7u);
		if (U.degree >= 3u) { r += -0.5900435899266435 * (y * (3.0 * xx - yy) * co(b, 8u) + x * (xx - 3.0 * yy) * co(b, 14u)) + 2.890611442640554 * x * y * z * co(b, 9u) - 0.4570457994644658 * (4.0 * zz - xx - yy) * (y * co(b, 10u) + x * co(b, 12u)) + 0.3731763325901154 * z * (2.0 * zz - 3.0 * xx - 3.0 * yy) * co(b, 11u) + 1.445305721320277 * z * (xx - yy) * co(b, 13u); }
	}
	return r * U.scale;
}
@vertex fn vs(@builtin(vertex_index) v: u32, @builtin(instance_index) at: u32) -> V {
	var o: V; o.pos = vec4f(2.0, 2.0, 2.0, 1.0); let i = order[at]; let c = ctr[i].xyz; let q = U.clip * vec4f(c, 1.0); if (q.w <= U.near) { return o; }
	let ndc = q.xy / q.w; if (any(abs(ndc) > vec2f(1.3))) { return o; }
	let k = i * 6u; let S = mat3x3f(cov[k], cov[k + 1u], cov[k + 2u], cov[k + 1u], cov[k + 3u], cov[k + 4u], cov[k + 2u], cov[k + 4u], cov[k + 5u]);
	// 画素への写り方（微分）で、立体の楕円を画面の楕円にする。0.3＝画素より細い物がちらつかない幅
	let m = transpose(U.clip); let jx = (m[0].xyz - ndc.x * m[3].xyz) / q.w * 0.5 * U.vp.x; let jy = (m[1].xyz - ndc.y * m[3].xyz) / q.w * 0.5 * U.vp.y;
	let xx = dot(jx, S * jx) + 0.3; let xy = dot(jx, S * jy); let yy = dot(jy, S * jy) + 0.3; let mid = 0.5 * (xx + yy); let rad = length(vec2f(0.5 * (xx - yy), xy)); if (mid - rad <= 0.0) { return o; }
	var a = select(vec2f(0.0, 1.0), vec2f(1.0, 0.0), xx >= yy); if (abs(xy) > 1e-12) { a = normalize(vec2f(xy, mid + rad - xx)); }
	let p = vec2f(f32(v & 1u), f32(v >> 1u)) * 6.0 - 3.0; let s = min(sqrt(vec2f(mid + rad, mid - rad)), vec2f(1024.0));
	o.pos = vec4f(ndc + (p.x * s.x * a + p.y * s.y * vec2f(-a.y, a.x)) * 2.0 / U.vp, U.near / max(q.w - U.ahead, U.near), 1.0); o.p = p; o.color = unpack4x8unorm(bitcast<u32>(ctr[i].w));
	if (U.degree > 0u) { let e = vec3f(dot(m[0].xyz, m[0].xyz), dot(m[1].xyz, m[1].xyz), 1.0); let t = m[0].xyz * q.x / e.x + m[1].xyz * q.y / e.y + m[3].xyz * q.w; o.color = vec4f(clamp(o.color.rgb + tint(i, normalize(U.rot * normalize(t))), vec3f(0.0), vec3f(1.0)), o.color.a); }
	return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f { let r = dot(v.p, v.p); if (r > 9.0) { discard; } let a = exp(-0.5 * r) * v.color.a; if (a < 1.0 / 255.0) { discard; } return vec4f(v.color.rgb * a, a); }`;
// 奥が小さい鍵。遠くに散った物が在っても近くの目が粗くならないよう、真ん中から離れるほど詰める
const SORT = /* wgsl */ `
struct Uni { row: vec3f, r: f32, n: u32 }
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var<storage, read> ctr: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> keys: array<u32>;
@group(0) @binding(3) var<storage, read_write> counts: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> order: array<u32>;
@compute @workgroup_size(256) fn count(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= U.n) { return; } let d = dot(U.row, ctr[i].xyz) / U.r; let k = u32(clamp(0.5 - 0.5 * d / (1.0 + abs(d)), 0.0, 1.0) * 65535.0); keys[i] = k; atomicAdd(&counts[k], 1u); }
var<workgroup> part: array<u32, 256>;
@compute @workgroup_size(256) fn scan(@builtin(local_invocation_id) l: vec3u) {
	let t = l.x; var s = 0u; for (var j = 0u; j < 256u; j++) { s += atomicLoad(&counts[t * 256u + j]); } part[t] = s; workgroupBarrier();
	for (var o = 1u; o < 256u; o = o << 1u) { var v = 0u; if (t >= o) { v = part[t - o]; } workgroupBarrier(); part[t] += v; workgroupBarrier(); }
	var run = part[t] - s; for (var j = 0u; j < 256u; j++) { let i = t * 256u + j; let c = atomicLoad(&counts[i]); atomicStore(&counts[i], run); run += c; }
}
@compute @workgroup_size(256) fn scatter(@builtin(global_invocation_id) g: vec3u) { let i = g.x; if (i >= U.n) { return; } order[atomicAdd(&counts[keys[i]], 1u)] = i; }`;

export interface SplatMesh {
	center: V3;
	r: number;
	count: number;
	bytes: number;
	draw: GPUBindGroup;
	sort: GPUBindGroup | null;
	own: { ctr: GPUBuffer; order: GPUBuffer; uni: GPUBuffer; sorting: GPUBuffer };
	rot: number[];
	sh: [number, number, number];
	ahead: number;
	/** 並べた時の向きと数 */ aim: V3 | null;
	n: number;
	destroy(): void;
}
const STEP = 1.25,
	LEAST = 4096;
/** 描く数：画面で占める画素の 2 倍まで（1.25 倍刻み＝少し動くたびに並べ直さない） */
export const enough = (area: number, n: number): number => {
	const want = Math.max(LEAST, 2 * area);
	return want >= n ? n : Math.min(n, Math.round(STEP ** Math.ceil(Math.log(want) / Math.log(STEP))));
};

export class SplatVeil implements Veil {
	/** 今描く物と、その真ん中 */ shown: { mesh: SplatMesh; center: V3 }[] = [];
	private device: GPUDevice;
	private pipes: Record<Samples, GPURenderPipeline> | null = null;
	private sorts: GPUComputePipeline[] = [];
	private sortLayout: GPUBindGroupLayout;
	private drawLayout: GPUBindGroupLayout;
	private counts: GPUBuffer;
	private keys: GPUBuffer | null = null;
	private none: GPUBuffer;
	private list: SplatMesh[] = [];
	private dead = false;
	/** 描く準備の途中か（作れなかった時も、待たせない） */ waiting = true;
	constructor({ device, format, depthFormat }: Paint, ready: () => void) {
		this.device = device;
		const kinds = (n: number, types: GPUBufferBindingType[], visibility: number): GPUBindGroupLayout =>
				device.createBindGroupLayout({
					entries: types.slice(0, n).map((type, binding) => ({ binding, visibility, buffer: { type } })),
				}),
			read = "read-only-storage",
			write = "storage";
		this.drawLayout = kinds(5, ["uniform", read, read, read, read], GPUShaderStage.VERTEX);
		this.sortLayout = kinds(5, ["uniform", read, write, write, write], GPUShaderStage.COMPUTE);
		this.counts = device.createBuffer({ size: 65536 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		this.none = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE });
		const module = device.createShaderModule({ code: DRAW }),
			sort = device.createShaderModule({ code: SORT }),
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
		const pipe = (count: Samples) =>
			device.createRenderPipelineAsync({
				layout: device.createPipelineLayout({ bindGroupLayouts: [this.drawLayout] }),
				vertex: { module },
				fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
				primitive: { topology: "triangle-strip" },
				multisample: { count },
				depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "greater-equal" },
			});
		void Promise.all([
			pipe(1),
			pipe(4),
			Promise.all(
				["count", "scan", "scatter"].map((entryPoint) =>
					device.createComputePipelineAsync({
						layout: device.createPipelineLayout({ bindGroupLayouts: [this.sortLayout] }),
						compute: { module: sort, entryPoint },
					}),
				),
			),
		])
			.then(([one, four, sorts]) => {
				if (this.dead) return;
				this.pipes = { 1: one, 4: four };
				this.sorts = sorts;
				this.waiting = false;
				ready();
			})
			.catch((e) => {
				if (this.dead) return;
				console.warn(`Gaussian splats: ${e.message}`);
				this.waiting = false;
				ready();
			});
	}
	add(s: Splats): SplatMesh {
		const { device } = this,
			put = (d: ArrayBufferView<ArrayBuffer>): GPUBuffer => {
				const b = device.createBuffer({ size: d.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
				device.queue.writeBuffer(b, 0, d);
				return b;
			},
			uniform = (size: number): GPUBuffer => device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const ctr = put(s.ctr),
			cov = put(s.cov),
			sh = s.sh ? put(s.sh.data) : null,
			order = device.createBuffer({ size: s.count * 4, usage: GPUBufferUsage.STORAGE }),
			uni = uniform(144),
			sorting = uniform(32),
			group = device.createBindGroup({
				layout: this.drawLayout,
				entries: [uni, ctr, cov, order, sh ?? this.none].map((buffer, binding) => ({ binding, resource: { buffer } })),
			});
		const mesh: SplatMesh = {
			center: s.center,
			r: s.r,
			count: s.count,
			bytes: ctr.size + cov.size + order.size + (sh?.size ?? 0),
			draw: group,
			sort: null,
			own: { ctr, order, uni, sorting },
			rot: s.rot,
			sh: s.sh ? [s.sh.scale, s.sh.degree, s.sh.words] : [0, 0, 0],
			ahead: s.ahead ?? 0,
			aim: null,
			n: 0,
			destroy: () => {
				this.list = this.list.filter((m) => m !== mesh);
				this.shown = this.shown.filter((m) => m.mesh !== mesh);
				for (const b of [ctr, cov, sh, order, uni, sorting]) b?.destroy();
			},
		};
		this.list.push(mesh);
		return mesh;
	}
	prepare(enc: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void {
		if (!this.pipes || !this.shown.length) return;
		const { device } = this,
			{ right: r, up: u, fwd: f } = eye,
			sx = (2 * eye.focal) / eye.w,
			sy = (2 * eye.focal) / eye.h;
		this.shown.sort((a, b) => len(sub(b.center, eye.pos)) - len(sub(a.center, eye.pos)));
		const most = this.shown.reduce((m, s) => Math.max(m, s.mesh.count), 0);
		if (!this.keys || this.keys.size < most * 4) {
			this.keys?.destroy();
			this.keys = device.createBuffer({ size: most * 4, usage: GPUBufferUsage.STORAGE });
			for (const m of this.list) m.sort = null;
		}
		for (const { mesh: m, center } of this.shown) {
			const o = sub(center, eye.pos),
				data = new ArrayBuffer(144),
				v = new Float32Array(data);
			v.set([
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
			]);
			for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) v[16 + 4 * c + k] = m.rot[3 * k + c];
			v.set([w, h, near, m.sh[0]], 28);
			new Uint32Array(data).set([m.sh[1], m.sh[2]], 32);
			v[34] = m.ahead;
			device.queue.writeBuffer(m.own.uni, 0, data);
			const d = len(o),
				px = (m.r * eye.focal * (w / eye.w)) / Math.sqrt(Math.max(d * d - m.r * m.r, 1e-6)),
				n = enough(d <= m.r ? w * h : Math.min(w * h, Math.PI * px * px), m.count);
			if (m.aim && n === m.n && dot(m.aim, f) > 1 - 1e-6) continue;
			m.aim = [...f];
			m.n = n;
			const s = new ArrayBuffer(32);
			new Float32Array(s).set([...f, m.r]);
			new Uint32Array(s)[4] = n;
			device.queue.writeBuffer(m.own.sorting, 0, s);
			m.sort ??= device.createBindGroup({
				layout: this.sortLayout,
				entries: [m.own.sorting, m.own.ctr, this.keys, this.counts, m.own.order].map((buffer, binding) => ({
					binding,
					resource: { buffer },
				})),
			});
			enc.clearBuffer(this.counts);
			const p = enc.beginComputePass(),
				groups = Math.ceil(n / 256);
			p.setBindGroup(0, m.sort);
			this.sorts.forEach((pipe, i) => {
				p.setPipeline(pipe);
				p.dispatchWorkgroups(i === 1 ? 1 : groups);
			});
			p.end();
		}
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		if (!this.pipes || !this.shown.length) return;
		p.setPipeline(this.pipes[n]);
		for (const { mesh: m } of this.shown) {
			p.setBindGroup(0, m.draw);
			p.draw(4, m.n);
		}
	}
	destroy(): void {
		this.dead = true;
		for (const m of [...this.list]) m.destroy();
		this.shown = [];
		this.counts.destroy();
		this.keys?.destroy();
		this.none.destroy();
	}
}
export const veilFor = (globe: Globe): SplatVeil => new SplatVeil(globe.brush, () => globe.redraw());
