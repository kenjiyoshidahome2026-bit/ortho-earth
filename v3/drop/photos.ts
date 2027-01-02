// KML の写真（PhotoOverlay）を、撮った所と向きに立てる：矩形・円筒・球。1 枚の絵も、何段もの細かさのタイル（ImagePyramid）も。
// 札の「写真の中に入る」で、目を撮った所に置く。その間は写真をいつも一番前に描き、濃さを変えて今の景色と見比べられる。
import "./play.css";
import { make } from "../kit/make.ts";
import { sayIn } from "../kit/say.ts";
import type { Eye } from "../src/camera.ts";
import type { Feature, Gaze, Globe } from "../src/globe.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import { along, clamp, cross, D2R, dot, ecef, frameAt, len, R2D, sub, toLonLat, wrapLon } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { open } from "../src/quilt.ts";
import type { Pyramid, Shot } from "./kml.ts";
import { inside } from "./track.ts";

/** 1 つの写真で一緒に出すタイルの上限・持っておくタイルの数・一緒に読む数・読み直す回数 */
const MOST = 96,
	KEEP = 240,
	TOGETHER = 8;
/** 目から注視点まで（m）・画角の幅（度）・全周写真に入った時の画角 */
const REACH = 30,
	NARROW = 2,
	WIDE = 100,
	ROUND = 65;

// ── 形 ──
export interface Node {
	l: number;
	x: number;
	y: number;
}
/** 絵の中の範囲（左上から 0〜1） */
type Rect = [s0: number, t0: number, s1: number, t1: number];
/** 一番細かい段の番号（0＝1 枚に全部が入る段） */
export const deepest = (p: Pyramid): number => Math.max(0, Math.ceil(Math.log2(Math.max(p.width, p.height) / p.tile) - 1e-9));
const sizeAt = (p: Pyramid, l: number): [number, number] => {
	const k = 2 ** (deepest(p) - l);
	return [p.width / k, p.height / k];
};
export function rectOf(p: Pyramid, { l, x, y }: Node): Rect {
	const [w, h] = sizeAt(p, l),
		a = (y * p.tile) / h,
		b = Math.min(1, ((y + 1) * p.tile) / h);
	return [(x * p.tile) / w, p.lower ? 1 - b : a, Math.min(1, ((x + 1) * p.tile) / w), p.lower ? 1 - a : b];
}
/** 絵の中の所 s, t → タイルの絵の中の所：u = s × a + b・v = t × c + d。w, h＝届いた絵の大きさ（端のタイルは、切り詰めた絵の事も、余白で埋めた絵の事もある） */
export function fitOf(p: Pyramid, { l, x, y }: Node, w: number, h: number): [number, number, number, number] {
	const [W, H] = sizeAt(p, l);
	return p.lower ? [W / w, (-x * p.tile) / w, H / h, 1 - H / h + (y * p.tile) / h] : [W / w, (-x * p.tile) / w, H / h, (-y * p.tile) / h];
}
/** 1 rad を want 画素で見せるのに要る段の、見えるタイル。多すぎれば、粗い段に下げる */
export function tilesFor(p: Pyramid, span: number, want: number, see: (r: Rect) => boolean, most = MOST): Node[] {
	const top = deepest(p);
	for (let goal = clamp(Math.ceil(top - Math.log2(p.width / span / want) - 0.3), 0, top); ; goal--) {
		const out: Node[] = [],
			walk = (n: Node): void => {
				if (out.length > most || !see(rectOf(p, n))) return;
				if (n.l === goal) return void out.push(n);
				const [w, h] = sizeAt(p, n.l + 1);
				for (const y of [2 * n.y, 2 * n.y + 1])
					for (const x of [2 * n.x, 2 * n.x + 1]) if (x * p.tile < w - 1e-6 && y * p.tile < h - 1e-6) walk({ l: n.l + 1, x, y });
			};
		walk({ l: 0, x: 0, y: 0 });
		if (out.length <= most || !goal) return out;
	}
}
type Shape = Pick<Shot, "shape" | "fov" | "near">;
/** 絵の中の所 → 写真の軸（右・上・前）での点（m） */
export function pointOn({ shape, fov: [l, r, b, t], near }: Shape, s: number, v: number): V3 {
	const mix = (a: number, b: number, k: number): number => a + (b - a) * k,
		tall = mix(Math.tan(t), Math.tan(b), v);
	if (shape === "rectangle") return [near * mix(Math.tan(l), Math.tan(r), s), near * tall, near];
	const a = mix(l, r, s);
	if (shape === "cylinder") return [near * Math.sin(a), near * tall, near * Math.cos(a)];
	const e = mix(t, b, v);
	return [near * Math.sin(a) * Math.cos(e), near * Math.sin(e), near * Math.cos(a) * Math.cos(e)];
}
/** 写真の軸での半直線（o から d へ・d は長さ 1）が写真に当たるまでの m。当たらなければ null */
export function strike({ shape, fov: [l, r, b, t], near }: Shape, o: V3, d: V3): number | null {
	const on = (k: number): V3 => along(o, d, k),
		ok = ([x, y, z]: V3): boolean => {
			if (shape === "rectangle")
				return x >= near * Math.tan(l) && x <= near * Math.tan(r) && y >= near * Math.tan(b) && y <= near * Math.tan(t);
			const a = Math.atan2(x, z),
				turn = 2 * Math.PI,
				within = (((a - l) % turn) + turn) % turn <= r - l + 1e-9;
			return (
				within &&
				(shape === "cylinder"
					? y >= near * Math.tan(b) && y <= near * Math.tan(t)
					: y >= near * Math.sin(b) && y <= near * Math.sin(t))
			);
		};
	if (shape === "rectangle") {
		const k = (near - o[2]) / d[2];
		return k > 0 && ok(on(k)) ? k : null;
	}
	const y = shape === "sphere" ? 1 : 0,
		A = d[0] ** 2 + d[2] ** 2 + y * d[1] ** 2,
		B = o[0] * d[0] + o[2] * d[2] + y * o[1] * d[1],
		C = o[0] ** 2 + o[2] ** 2 + y * o[1] ** 2 - near * near,
		q = B * B - A * C;
	if (q < 0 || A < 1e-12) return null;
	return [(-B - Math.sqrt(q)) / A, (-B + Math.sqrt(q)) / A].find((k) => k > 0 && ok(on(k))) ?? null;
}
interface Axes {
	right: V3;
	up: V3;
	fwd: V3;
}
/** 撮った向き → 右・上・前。tilt は真下が 0・水平が 90、spin は絵を左へ回す度 */
export function axesOf({ lon, lat, heading, tilt, roll }: Shot, spin = 0): Axes {
	const { e, n, u } = frameAt(lon, lat),
		b = heading * D2R,
		p = tilt * D2R,
		ahead: V3 = along([e[0] * Math.sin(b), e[1] * Math.sin(b), e[2] * Math.sin(b)], n, Math.cos(b)),
		fwd: V3 = along([-u[0] * Math.cos(p), -u[1] * Math.cos(p), -u[2] * Math.cos(p)], ahead, Math.sin(p)),
		level = cross(ahead, u),
		above = cross(level, fwd),
		a = (roll - spin) * D2R,
		c = Math.cos(a),
		s = Math.sin(a);
	return {
		right: along([level[0] * c, level[1] * c, level[2] * c], above, -s),
		up: along([above[0] * c, above[1] * c, above[2] * c], level, s),
		fwd,
	};
}
/** 写真の全部が入る縦の画角（度） */
export function fovFor({ shape, fov: [l, r, b, t] }: Shape, aspect: number): number {
	if (shape !== "rectangle" && r - l > 2) return Math.min(ROUND, WIDE);
	const high = Math.max(Math.abs(Math.tan(b)), Math.abs(Math.tan(t))),
		wide = Math.max(Math.abs(Math.tan(l)), Math.abs(Math.tan(r)));
	return clamp(2 * R2D * Math.atan(1.06 * Math.max(high, wide / aspect)), NARROW, WIDE);
}

// ── 描く ──
const CODE = /* wgsl */ `
struct Photo { x: vec4f, y: vec4f, w: vec4f, fov: vec4f, tint: vec4f, eye: vec4f, kind: vec4f };   // eye.w＝裏側を捨てる・kind＝形・距離・奥行きの元・一番前に描く
@group(0) @binding(0) var<uniform> P: Photo;
@group(1) @binding(0) var map: texture_2d<f32>;
@group(1) @binding(1) var smp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) p: vec3f };
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) rect: vec4f, @location(1) fit: vec4f, @location(2) n: f32) -> V {
	let c = array(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(0.0, 1.0), vec2f(1.0, 0.0), vec2f(1.0, 1.0))[i % 6u];
	let q = i / 6u; let k = u32(n); let g = mix(rect.xy, rect.zw, (vec2f(f32(q % k), f32(q / k)) + c) / n);
	let a = mix(P.fov.x, P.fov.y, g.x); let tall = mix(tan(P.fov.w), tan(P.fov.z), g.y); var p = vec3f(mix(tan(P.fov.x), tan(P.fov.y), g.x), tall, 1.0);
	if (P.kind.x == 1.0) { p = vec3f(sin(a), tall, cos(a)); }
	if (P.kind.x == 2.0) { let e = mix(P.fov.w, P.fov.z, g.y); p = vec3f(sin(a) * cos(e), sin(e), cos(a) * cos(e)); }
	p *= P.kind.y; let h = vec4f(p, 1.0); let w = dot(P.w, h);
	return V(vec4f(dot(P.x, h), dot(P.y, h), select(P.kind.z, w * 0.9999, P.kind.w > 0.0), w), g * fit.xz + fit.yw, p);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	let c = textureSample(map, smp, v.uv); let out = v.p * vec3f(1.0, select(0.0, 1.0, P.kind.x == 2.0), 1.0);
	if (P.eye.w > 0.0 && dot(v.p - P.eye.xyz, out) > 0.0) { discard; }
	return c * vec4f(P.tint.rgb * P.tint.a, P.tint.a);
}`;
const KINDS = { rectangle: 0, cylinder: 1, sphere: 2 } as const;
interface Skin {
	group: GPUBindGroup;
	texture: GPUTexture;
	w: number;
	h: number;
	used: number;
}
interface One {
	shot: Shot;
	index: number;
	/** 1 枚の絵は、1 段だけのタイルとして扱う */ pyramid: Pyramid;
	axes: Axes;
	uniform: GPUBuffer;
	group: GPUBindGroup;
	/** 撮った所（ECEF） */ at: V3;
	draws: { first: number; count: number; skin: Skin }[];
}
const STRIDE = 36;

export class Photos implements Veil {
	private globe: Globe;
	private device: GPUDevice;
	private list: One[];
	private pipes: Record<Samples, GPURenderPipeline> | null = null;
	private skins = new Map<string, Skin | null>();
	private queue: { key: string; one: One; n: Node }[] = [];
	private loading = new Set<string>();
	private smp: GPUSampler;
	private skinLayout: GPUBindGroupLayout;
	private instances: GPUBuffer | null = null;
	private tick = 0;
	private dead = false;
	private offs: (() => void)[] = [];
	/** 中に居る写真と、向き・画角・濃さ */ private into: { one: One; bearing: number; pitch: number; fov: number } | null = null;
	private thick = 1;
	private seen = "";
	private home: Globe["view"] | null = null;
	private bar: HTMLElement | null = null;
	private hands: AbortController | null = null;
	/** 入る途中の番（後から別の写真に入れば、前の番はやめる） */ private turn = 0;
	private t: ReturnType<typeof sayIn>;
	constructor(globe: Globe, shots: Shot[], lang: string) {
		this.globe = globe;
		this.t = sayIn(lang);
		const { device, format, depthFormat }: Paint = globe.brush;
		this.device = device;
		const frame = device.createBindGroupLayout({
			entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: {} }],
		});
		this.skinLayout = device.createBindGroupLayout({
			entries: [
				{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
				{ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
			],
		});
		this.smp = device.createSampler({ minFilter: "linear", magFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8 });
		const module = device.createShaderModule({ code: CODE }),
			over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
			pipe = (count: Samples): Promise<GPURenderPipeline> =>
				device.createRenderPipelineAsync({
					layout: device.createPipelineLayout({ bindGroupLayouts: [frame, this.skinLayout] }),
					vertex: {
						module,
						buffers: [
							{
								arrayStride: STRIDE,
								stepMode: "instance",
								attributes: [
									{ shaderLocation: 0, offset: 0, format: "float32x4" },
									{ shaderLocation: 1, offset: 16, format: "float32x4" },
									{ shaderLocation: 2, offset: 32, format: "float32" },
								],
							},
						],
					},
					fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
					multisample: { count },
					depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "greater-equal" },
				});
		void Promise.all([pipe(1), pipe(4)]).then(
			([a, b]) => {
				if (this.dead) return;
				this.pipes = { 1: a, 4: b };
				globe.redraw();
			},
			(e) => console.warn("[photo]", e.message),
		);
		this.list = shots.map((shot, index) => {
			const uniform = device.createBuffer({ size: 112, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
			return {
				shot,
				index,
				pyramid: shot.pyramid ?? { tile: 1, width: 1, height: 1, lower: false, url: "" },
				axes: axesOf(shot, shot.spin),
				uniform,
				group: device.createBindGroup({ layout: frame, entries: [{ binding: 0, resource: { buffer: uniform } }] }),
				at: [0, 0, 0],
				draws: [],
			};
		});
		this.offs.push(
			globe.addExtra({ veil: this, hit: (x, y, eye) => this.hit(x, y, eye) }),
			globe.on("frame", () => this.keep()),
			globe.on("body", () => this.leave(false)),
		);
		const ask = (e: Event): void => void this.enter((e as CustomEvent<number>).detail);
		document.addEventListener("photo", ask);
		this.offs.push(() => document.removeEventListener("photo", ask));
	}

	// ── 絵 ──
	private async load({ key, one, n }: Photos["queue"][number]): Promise<void> {
		const { shot, pyramid: p } = one;
		let im: ImageBitmap | null = null;
		try {
			if (!shot.pyramid) im = await createImageBitmap(shot.image!);
			else if (p.files) {
				const f = p.files.get(`${n.l}/${n.x}/${n.y}`);
				if (f) im = await open(f);
			} else {
				const u = p.url.replace(/__(level|x|y)__/g, (_, k: string) => String(k === "level" ? n.l : k === "x" ? n.x : n.y)),
					r = await fetch(u, { credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30000) });
				if (r.ok) im = await createImageBitmap(await r.blob());
			}
			if (im && !this.dead) this.skins.set(key, await this.skin(im, !shot.pyramid));
		} catch (e) {
			console.warn("[photo]", key, String((e as Error)?.message ?? e));
		} finally {
			im?.close();
		}
		if (this.dead) return void this.skins.get(key)?.texture.destroy();
		if (!this.skins.has(key)) this.skins.set(key, null); // 読めないタイルは、粗い絵のまま
		this.globe.redraw();
	}
	/** 1 枚の絵は、遠くからでもちらつかないよう、半分ずつ縮めた絵も持つ */
	private async skin(im: ImageBitmap, mips: boolean): Promise<Skin> {
		const { device } = this,
			k = Math.min(1, device.limits.maxTextureDimension2D / Math.max(im.width, im.height)),
			w = Math.max(1, Math.round(im.width * k)),
			h = Math.max(1, Math.round(im.height * k)),
			levels = mips ? 1 + Math.floor(Math.log2(Math.max(w, h))) : 1,
			texture = device.createTexture({
				size: [w, h],
				format: "rgba8unorm",
				mipLevelCount: levels,
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
			});
		for (let mipLevel = 0; mipLevel < levels; mipLevel++) {
			const a = Math.max(1, w >> mipLevel),
				b = Math.max(1, h >> mipLevel),
				own = a === im.width && b === im.height,
				source = own ? im : await createImageBitmap(im, { resizeWidth: a, resizeHeight: b, resizeQuality: "medium" });
			device.queue.copyExternalImageToTexture({ source }, { texture, mipLevel, premultipliedAlpha: true }, [a, b]);
			if (!own) source.close();
		}
		return {
			texture,
			w: im.width,
			h: im.height,
			used: this.tick,
			group: device.createBindGroup({
				layout: this.skinLayout,
				entries: [
					{ binding: 0, resource: texture.createView() },
					{ binding: 1, resource: this.smp },
				],
			}),
		};
	}
	private pump(): void {
		while (this.loading.size < TOGETHER && this.queue.length) {
			const q = this.queue.shift()!;
			this.loading.add(q.key);
			void this.load(q).finally(() => {
				this.loading.delete(q.key);
				if (!this.dead) this.pump();
			});
		}
	}
	/** 古い物から捨てる */
	private prune(): void {
		const held = [...this.skins].filter((e): e is [string, Skin] => !!e[1]);
		if (held.length <= KEEP) return;
		held.sort((a, b) => a[1].used - b[1].used);
		for (const [k, s] of held.slice(0, held.length - KEEP)) {
			if (s.used >= this.tick - 1) break;
			this.skins.delete(k);
			s.texture.destroy();
		}
	}

	// ── 毎コマ ──
	private origin({ shot }: One): V3 {
		const { lon, lat, height, mode } = shot;
		return ecef(
			lon,
			lat,
			mode === "sea" ? height : (this.globe.heightAt([lon, lat]) ?? 0) + Math.max(height, mode === "ground" ? 2 : 0),
		);
	}
	private local({ axes: { right, up, fwd } }: One, v: V3): V3 {
		return [dot(v, right), dot(v, up), dot(v, fwd)];
	}
	prepare(_: GPUCommandEncoder, eye: Eye, w: number, _h: number, near: number): void {
		if (!this.pipes) return;
		this.tick++;
		const { device, globe } = this,
			sx = (2 * eye.focal) / eye.w,
			sy = (2 * eye.focal) / eye.h,
			scale = w / eye.w,
			data: number[] = [],
			want = new Map<string, Photos["queue"][number]>();
		for (const one of this.list) {
			const { shot, pyramid: p, axes } = one,
				{ fov, near: far } = shot;
			one.draws = [];
			one.at = this.origin(one);
			const o = sub(one.at, eye.pos),
				from = this.local(one, [-o[0], -o[1], -o[2]]),
				here = this.into?.one === one,
				away = len(o),
				inner = here || away < far * 0.98,
				// 写真の面までの、一番近い距離で、要る細かさを決める
				gap = inner ? far : Math.max(away - far, far * 0.1),
				want1 = (eye.focal * scale * far) / gap;
			if (!inside(shot.avail, globe.time) || eye.flat) continue;
			if (!here && (far * eye.focal) / Math.max(gap, 1e-3) < 2) continue; // 2 px に満たない
			const half = Math.atan(Math.hypot(eye.w, eye.h) / 2 / eye.focal),
				look = this.local(one, eye.fwd),
				see = ([s0, t0, s1, t1]: Rect): boolean => {
					if (!here) return true;
					const pts = [0, 0.5, 1].flatMap((i) =>
							[0, 0.5, 1].map((j) => {
								const q = pointOn(shot, s0 + (s1 - s0) * i, t0 + (t1 - t0) * j),
									l = len(q);
								return [q[0] / l, q[1] / l, q[2] / l] as V3;
							}),
						),
						mid = pts[4],
						r = Math.max(...pts.map((q) => Math.acos(clamp(dot(q, mid), -1, 1))));
					return s1 - s0 > 0.24 || Math.acos(clamp(dot(mid, look), -1, 1)) < half + r;
				},
				span = Math.max(1e-3, fov[1] - fov[0]),
				leaves = shot.pyramid ? tilesFor(p, span, want1, see) : [{ l: 0, x: 0, y: 0 }];
			for (const n of leaves) {
				let skin: Skin | null | undefined,
					got: Node = n;
				for (let a = n; ; a = { l: a.l - 1, x: a.x >> 1, y: a.y >> 1 }) {
					const key = `${one.index}/${a.l}/${a.x}/${a.y}`,
						s = this.skins.get(key);
					if (s) {
						s.used = this.tick;
						if (!skin) [skin, got] = [s, a];
					} else if (s === undefined && !this.loading.has(key)) want.set(key, { key, one, n: a });
					if (!a.l) break;
				}
				if (!skin) continue;
				const rect = rectOf(p, n),
					grid =
						shot.shape === "rectangle"
							? 1
							: Math.max(
									2,
									Math.ceil((Math.max((rect[2] - rect[0]) * span, (rect[3] - rect[1]) * (fov[3] - fov[2])) * R2D) / 3),
								),
					fit = shot.pyramid ? fitOf(p, got, skin.w, skin.h) : [1, 0, 1, 0];
				one.draws.push({ first: data.length / 9, count: grid * grid * 6, skin });
				data.push(...rect, ...fit, grid);
			}
			const row = (v: V3, k: number): number[] =>
				[dot(v, axes.right), dot(v, axes.up), dot(v, axes.fwd), dot(v, o)].map((q) => q * k);
			device.queue.writeBuffer(
				one.uniform,
				0,
				new Float32Array([
					...row(eye.right, sx),
					...row(eye.up, sy),
					...row(eye.fwd, 1),
					...fov,
					...[1, 3, 5].map((i) => parseInt(shot.color.slice(i, i + 2), 16) / 255),
					shot.alpha * (here ? this.thick : 1),
					...from,
					+(!inner && shot.shape !== "rectangle"),
					KINDS[shot.shape],
					far,
					near,
					+here,
				]),
			);
		}
		if (data.length) {
			const d = new Float32Array(data);
			if (!this.instances || this.instances.size < d.byteLength) {
				this.instances?.destroy();
				this.instances = device.createBuffer({ size: d.byteLength * 2, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
			}
			device.queue.writeBuffer(this.instances, 0, d);
		}
		this.queue = [...want.values()].sort((a, b) => a.n.l - b.n.l); // 粗い物から。もう見えない物は読まない
		this.pump();
		this.prune();
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		const list = this.list.filter((o) => o.draws.length);
		if (!this.pipes || !list.length) return;
		p.setPipeline(this.pipes[n]);
		p.setVertexBuffer(0, this.instances!);
		const rank = (o: One): number => (o === this.into?.one ? 1e9 : o.shot.order);
		for (const one of list.sort((a, b) => rank(a) - rank(b))) {
			p.setBindGroup(0, one.group);
			for (const { first, count, skin } of one.draws) {
				p.setBindGroup(1, skin.group);
				p.draw(count, 1, 0, first);
			}
		}
	}
	private hit(x: number, y: number, eye: Eye): Feature | null {
		if (this.into) return null;
		let best: { k: number; one: One } | null = null;
		const ray = along(along(eye.fwd, eye.right, (x - eye.w / 2) / eye.focal), eye.up, (eye.h / 2 - y) / eye.focal),
			l = len(ray),
			d: V3 = [ray[0] / l, ray[1] / l, ray[2] / l];
		for (const one of this.list) {
			if (!one.draws.length) continue;
			const k = strike(one.shot, this.local(one, sub(eye.pos, one.at)), this.local(one, d));
			if (k !== null && (!best || k < best.k)) best = { k, one };
		}
		return best && { props: best.one.shot.props, shapes: [] };
	}

	// ── 中に入る ──
	/** 目を撮った所に置き、bearing・pitch を見る */
	private gazeOf(one: One, bearing: number, pitch: number, fov: number): Gaze {
		const { fwd } = axesOf({ ...one.shot, heading: bearing, tilt: pitch, roll: 0 }),
			[lon, lat, height] = toLonLat(along(this.origin(one), fwd, REACH));
		return { lon, lat, height, distance: REACH, bearing, pitch, roll: one.shot.roll, fov };
	}
	private put(): void {
		const { into, globe } = this;
		if (!into) return;
		try {
			globe.look(this.gazeOf(into.one, into.bearing, into.pitch, into.fov));
			this.seen = JSON.stringify(globe.view);
		} catch {
			this.leave(false);
		}
	}
	/** 地面の高さや画面の大きさが変われば、目を置き直す。検索などでほかの所へ飛んだら、出る */
	private keep(): void {
		const { into, globe } = this;
		if (!into) return;
		if (JSON.stringify(globe.view) !== this.seen) return this.leave(false);
		if (len(sub(globe.eye.pos, this.origin(into.one))) > 0.02) this.put();
	}
	async enter(index: number): Promise<void> {
		const { globe } = this,
			one = this.list[index],
			mine = ++this.turn;
		if (!one) return;
		if (this.into) this.out();
		else this.home = globe.view;
		globe.unpick();
		globe.setOverlays(true);
		if (globe.flat) await globe.setFlat(false);
		const { shot } = one,
			bearing = wrapLon(shot.heading),
			pitch = clamp(shot.tilt, 1, 179),
			to = { lon: shot.lon, lat: shot.lat, zoom: 17, pitch: Math.min(pitch, 75), bearing };
		await globe.flyTo(to);
		const v = globe.view;
		if (this.dead || mine !== this.turn || Math.abs(v.lon - to.lon) + Math.abs(v.lat - to.lat) > 1e-4) return; // 途中で人が動かした
		// 上から、撮った所へ降りる
		const still = matchMedia("(prefers-reduced-motion: reduce)").matches,
			a = globe.gaze,
			{ clientWidth: w, clientHeight: h } = globe.element,
			fov = fovFor(shot, w / h),
			t0 = performance.now();
		try {
			for (let k = still ? 1 : 0; k < 1;) {
				k = Math.min(1, (performance.now() - t0) / 900);
				const e = k * k * (3 - 2 * k),
					b = this.gazeOf(one, bearing, pitch, fov),
					mix = (p: number, q: number): number => p + (q - p) * e;
				globe.look({
					lon: a.lon + wrapLon(b.lon - a.lon) * e,
					lat: mix(a.lat, b.lat),
					height: mix(a.height, b.height),
					distance: a.distance * (b.distance / a.distance) ** e,
					bearing: a.bearing + wrapLon(b.bearing - a.bearing) * e,
					pitch: mix(a.pitch, b.pitch),
					roll: mix(0, b.roll!),
					fov: mix(a.fov, b.fov!),
				});
				this.seen = JSON.stringify(globe.view);
				await new Promise(requestAnimationFrame);
				if (this.dead || mine !== this.turn) return;
				if (JSON.stringify(globe.view) !== this.seen) return globe.look(null);
			}
		} catch {
			return; // 星を移った
		}
		this.into = { one, bearing, pitch, fov };
		this.thick = 1;
		this.put();
		this.panel();
		this.grasp();
	}
	private panel(): void {
		const { t, list, into } = this,
			{ one } = into!,
			name = String(one.shot.props.name ?? ""),
			button = (textContent: string, label: string, f: () => void): HTMLButtonElement => {
				const b = make("button", { type: "button", textContent, title: label, ariaLabel: label });
				b.onclick = f;
				return b;
			},
			next = (by: number): void => void this.enter((one.index + by + list.length) % list.length),
			thick = make("input", { type: "range", min: "0", max: "1", step: "0.01", value: "1", title: t("Photo opacity") });
		thick.ariaLabel = t("Photo opacity");
		thick.oninput = () => {
			this.thick = Number(thick.value);
			this.globe.redraw();
		};
		this.bar = make(
			"div",
			{ className: "player photo" },
			...(list.length > 1 ? [button("‹", t("Previous"), () => next(-1)), button("›", t("Next"), () => next(1))] : []),
			make("b", { textContent: name, title: name }),
			thick,
			button("×", t("Close"), () => this.leave()),
		);
		this.bar.role = "group";
		this.bar.ariaLabel = name;
		document.body.append(this.bar);
	}
	/** 中に居る間の手：引く＝見回す・ホイールとつまむ＝寄り引き・Esc＝出る */
	private grasp(): void {
		this.hands = new AbortController();
		const el = this.globe.element,
			o = { signal: this.hands.signal, capture: true },
			pts = new Map<number, { x: number; y: number }>(),
			mine = (e: Event): boolean => {
				if (!this.into || (e.target as Element).closest?.("button, a, input, select")) return false;
				e.stopImmediatePropagation();
				return true;
			},
			turn = (dx: number, dy: number): void => {
				const q = this.into!,
					k = q.fov / el.clientHeight;
				q.bearing = wrapLon(q.bearing - (dx * k) / Math.max(0.2, Math.sin(q.pitch * D2R)));
				q.pitch = clamp(q.pitch + dy * k, 1, 179);
				this.put();
			},
			zoom = (by: number): void => {
				this.into!.fov = clamp(this.into!.fov * by, NARROW, WIDE);
				this.put();
			},
			apart = (): number => {
				const [a, b] = [...pts.values()];
				return Math.hypot(a.x - b.x, a.y - b.y);
			};
		el.addEventListener(
			"pointerdown",
			(e) => {
				if (!mine(e)) return;
				pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
				try {
					el.setPointerCapture(e.pointerId);
				} catch {
					// もう離れた指
				}
			},
			o,
		);
		el.addEventListener(
			"pointermove",
			(e) => {
				if (!mine(e)) return;
				const was = pts.get(e.pointerId);
				if (!was) return;
				const d = pts.size === 2 ? apart() : 0;
				pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
				if (pts.size === 2 && d > 0) zoom(d / Math.max(1, apart()));
				if (this.into) turn((e.clientX - was.x) / pts.size, (e.clientY - was.y) / pts.size);
			},
			o,
		);
		for (const k of ["pointerup", "pointercancel", "lostpointercapture"] as const)
			el.addEventListener(
				k,
				(e) => {
					mine(e);
					pts.delete(e.pointerId);
				},
				o,
			);
		el.addEventListener(
			"wheel",
			(e) => {
				if (!mine(e)) return;
				e.preventDefault();
				zoom(Math.exp(clamp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015), -0.5, 0.5)));
			},
			{ ...o, passive: false },
		);
		el.addEventListener("dblclick", mine, o);
		const KEYS: Record<string, () => void> = {
			ArrowLeft: () => turn(60, 0),
			ArrowRight: () => turn(-60, 0),
			ArrowUp: () => turn(0, 60),
			ArrowDown: () => turn(0, -60),
			"+": () => zoom(0.8),
			"=": () => zoom(0.8),
			"-": () => zoom(1.25),
			Escape: () => this.leave(),
		};
		addEventListener(
			"keydown",
			(e) => {
				const f = KEYS[e.key];
				if (!f || e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open]")) return;
				if (e.key !== "Escape" && (e.target as Element).closest?.("input, textarea, select")) return;
				e.preventDefault();
				e.stopImmediatePropagation();
				f();
			},
			o,
		);
	}
	/** 道具を片付け、目をいつもの決まりに戻す */
	private out(): void {
		this.into = null;
		this.hands?.abort();
		this.hands = null;
		this.bar?.remove();
		this.bar = null;
		this.globe.look(null);
	}
	/** back＝入る前に見ていた所へ戻る */
	leave(back = true): void {
		if (!this.into) return;
		this.turn++;
		this.out();
		if (back && this.home) void this.globe.flyTo(this.home);
		this.globe.element.focus({ preventScroll: true });
	}
	close(): void {
		this.leave(false);
		this.dead = true;
		this.turn++;
		for (const f of this.offs) f();
		for (const s of this.skins.values()) s?.texture.destroy();
		for (const o of this.list) o.uniform.destroy();
		this.instances?.destroy();
	}
}
