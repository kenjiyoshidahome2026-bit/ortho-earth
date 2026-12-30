// addData の種類を 3 つ足す（オプション・V2 の @ortho-earth/scene と同じ名前と読み方）。`sceneKinds(dataLayers(globe))` を 1 度呼ぶ。
//   instanced＝同じ形をたくさん置く・billboards＝立体の場所に立つ絵・labels3d＝立体の場所の字。
// 地図と同じ絵の中に描く。形は奥行きを書き、絵と字は読むだけ。
import type { Eye } from "../src/camera.ts";
import { toScreen } from "../src/camera.ts";
import type { Extra, Globe } from "../src/globe.ts";
import type { Paint, Samples, Veil } from "../src/gpu.ts";
import { dot, ecef, len, sub, toLonLat } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Feature } from "../src/overlay.ts";
import { packed, read, rgba, rows } from "./bake.ts";
import type { Accessor, Color } from "./bake.ts";
import { propertiesOf } from "./index.ts";
import type { Data, DataLayer, DataOptions } from "./index.ts";
import { packAtlas, parseGlb, shapeMesh } from "./shapes.ts";
import type { Mesh, NormalizedMesh, ShapeName } from "./shapes.ts";

export type Picture = string | URL | ImageBitmap | HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | ImageData;
export type Anchor =
	"center" | "top" | "bottom" | "left" | "right" | "top-left" | "top-right" | "bottom-left" | "bottom-right" | [number, number];
export interface SceneOptions extends DataOptions {
	/** 形：名前・Mesh・.glb の URL か中身（圧縮なし） */ shape?: ShapeName | Mesh | string | URL | ArrayBuffer | ArrayBufferView;
	/** m。1 つか [東, 北, 上] */ getScale?: Accessor<number | number[]>;
	sizeScale?: number;
	/** 度。向き（北から時計回り）・機首上げ・右下げ */ getOrientation?: Accessor<number | number[]>;
	getIcon?: Accessor<Picture>;
	icons?: Record<string, Picture>;
	getText?: Accessor<string>;
	getSize?: Accessor<number>;
	getAngle?: Accessor<number>;
	facing?: "screen" | "flat" | "upright";
	sizeUnits?: "pixels" | "meters";
	anchor?: Anchor;
	font?: string;
	fontWeight?: number | string;
	haloColor?: Color;
	haloWidth?: number;
}
const HEAD = /* wgsl */ `
struct Uni { clip: mat4x4f, o: vec3f, oe: f32, e: vec3f, dpr: f32, vp: vec2f, focal: f32, mode: f32, units: f32, pad: vec3f };
@group(0) @binding(0) var<uniform> U: Uni;
@group(0) @binding(1) var<storage, read> spots: array<vec4f>;
fn behind(m: vec3f) -> bool { let p = m / 6378137.0; return U.oe - dot(U.o, p) + dot(p, U.e) - dot(p, p) < 0.0; }`;
const MESH =
	HEAD +
	/* wgsl */ `
struct Item { e: vec3f, color: u32, n: vec3f, a: f32, u: vec3f, b: f32 };
@group(0) @binding(2) var<storage, read> items: array<Item>;
struct V { @builtin(position) pos: vec4f, @location(0) n: vec3f, @location(1) color: vec4f, @location(2) up: vec3f, @location(3) eye: vec3f };
@vertex fn vs(@location(0) p: vec3f, @location(1) nrm: vec3f, @location(2) c: vec4f, @builtin(instance_index) k: u32) -> V {
	let i = items[k]; let at = spots[k].xyz; let l = i.e * p.x + i.n * p.y + i.u * p.z; var v: V; if (behind(at)) { v.pos = vec4f(2.0, 2.0, 2.0, 1.0); return v; }
	let s = vec3f(max(dot(i.e, i.e), 1e-12), max(dot(i.n, i.n), 1e-12), max(dot(i.u, i.u), 1e-12));   // 縦横で大きさが違う時の、面の向き
	v.pos = U.clip * vec4f(at + l, 1.0); v.n = i.e * nrm.x / s.x + i.n * nrm.y / s.y + i.u * nrm.z / s.z; v.color = c * unpack4x8unorm(i.color); v.up = normalize(U.o + at / 6378137.0); v.eye = U.e * 6378137.0 - at - l; return v;
}
@fragment fn fs(v: V) -> @location(0) vec4f {
	var n = normalize(v.n); if (dot(n, v.eye) < 0.0) { n = -n; } let up = normalize(v.up); let x = cross(vec3f(0.0, 0.0, 1.0), up); let east = select(normalize(x), vec3f(1.0, 0.0, 0.0), dot(x, x) < 1e-12); let north = cross(up, east);
	let d = 0.55 + 0.45 * max(dot(n, normalize(up * 0.8 - east * 0.35 + north * 0.45)), 0.0); if (v.color.a <= 0.0) { discard; } return vec4f(v.color.rgb * d * v.color.a, v.color.a);   // 北西の上からの光
}`;
const QUAD =
	HEAD +
	/* wgsl */ `
struct Item { uv: vec4f, size: vec2f, anchor: vec2f, color: u32, angle: f32, pad: vec2f };
@group(0) @binding(2) var<storage, read> items: array<Item>;
@group(0) @binding(3) var pic: texture_2d<f32>; @group(0) @binding(4) var smp: sampler;
struct V { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) color: vec4f };
@vertex fn vs(@builtin(vertex_index) k: u32, @builtin(instance_index) n: u32) -> V {
	let i = items[n]; let at = spots[n].xyz; let q = vec2f(f32(k & 1u), f32(k >> 1u)); var v: V; let c0 = U.clip * vec4f(at, 1.0); if (behind(at) || c0.w <= 0.0) { v.pos = vec4f(2.0, 2.0, 2.0, 1.0); return v; }
	let off = vec2f((q.x - i.anchor.x) * i.size.x, (i.anchor.y - q.y) * i.size.y); let a = -radians(i.angle); let ca = cos(a); let sa = sin(a); v.uv = mix(i.uv.xy, i.uv.zw, q); v.color = unpack4x8unorm(i.color);
	let r = vec2f(off.x * ca - off.y * sa, off.x * sa + off.y * ca);
	if (U.mode < 0.5) { let px = select(r * U.dpr, r * U.focal / c0.w, U.units > 0.5); v.pos = vec4f(c0.xy + px * 2.0 / U.vp * c0.w, c0.zw); return v; }
	let s = select(c0.w / U.focal * U.dpr, 1.0, U.units > 0.5); let up = normalize(U.o + at / 6378137.0); let x = cross(vec3f(0.0, 0.0, 1.0), up); let east = select(normalize(x), vec3f(1.0, 0.0, 0.0), dot(x, x) < 1e-12); let north = cross(up, east);
	let p = select((east * ca + north * sa) * off.x + up * off.y, east * r.x + north * r.y, U.mode < 1.5); v.pos = U.clip * vec4f(at + p * s, 1.0); return v;
}
@fragment fn fs(v: V) -> @location(0) vec4f { let t = textureSample(pic, smp, v.uv); if (t.a * v.color.a < 0.004) { discard; } return vec4f(t.rgb * v.color.rgb, t.a) * v.color.a; }`;
interface Look {
	kind: "mesh" | "quad";
	keep: number[];
	/** 経度・緯度・高さ */ at: Float64Array;
	/** 1 つずつの見た目 */ items: Float32Array;
	mesh?: NormalizedMesh;
	atlas?: HTMLCanvasElement | OffscreenCanvas;
	absolute: boolean;
	test: boolean;
	mode: number;
	meters: boolean;
}
const MODES = { screen: 0, flat: 1, upright: 2 },
	ANCHORS: Record<string, [number, number]> = {
		center: [0.5, 0.5],
		top: [0.5, 0],
		bottom: [0.5, 1],
		left: [0, 0.5],
		right: [1, 0.5],
		"top-left": [0, 0],
		"top-right": [1, 0],
		"bottom-left": [0, 1],
		"bottom-right": [1, 1],
	};
/** その場所の、東・北・上 */
const axesAt = (lon: number, lat: number): [V3, V3, V3] => {
	const a = (lon * Math.PI) / 180,
		b = (lat * Math.PI) / 180;
	return [
		[-Math.sin(a), Math.cos(a), 0],
		[-Math.sin(b) * Math.cos(a), -Math.sin(b) * Math.sin(a), Math.cos(b)],
		[Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)],
	];
};
/** 形の x・y・z の軸が、地球の上でどちらを向き、何 m か */
export function basis(lon: number, lat: number, scale: number[], [heading = 0, pitch = 0, roll = 0]: number[]): [V3, V3, V3] {
	const k = Math.PI / 180,
		ch = Math.cos(-heading * k),
		sh = Math.sin(-heading * k),
		cp = Math.cos(pitch * k),
		sp = Math.sin(pitch * k),
		cr = Math.cos(roll * k),
		sr = Math.sin(roll * k),
		axes = axesAt(lon, lat);
	const cols = [
		[ch * cr - sh * sp * sr, sh * cr + ch * sp * sr, -cp * sr],
		[-sh * cp, ch * cp, sp],
		[ch * sr + sh * sp * cr, sh * sr - ch * sp * cr, cp * cr],
	];
	return cols.map((c, j) => [0, 1, 2].map((i) => (axes[0][i] * c[0] + axes[1][i] * c[1] + axes[2][i] * c[2]) * scale[j])) as [V3, V3, V3];
}
const PAPER = (w: number, h: number): OffscreenCanvas => new OffscreenCanvas(w, h);
async function pictureOf(p: Picture): Promise<Exclude<Picture, string | URL | ImageData>> {
	if (typeof p === "string" || p instanceof URL) {
		const u = new URL(String(p), document.baseURI).href,
			r = await fetch(u);
		if (!r.ok) throw new Error(`icon ${p}: HTTP ${r.status}`);
		return createImageBitmap(await r.blob());
	}
	if (p instanceof ImageData) return createImageBitmap(p);
	if (p instanceof HTMLImageElement && !p.complete) await p.decode();
	return p;
}
const meshes = new Map<string, Promise<NormalizedMesh>>();
async function meshOf(s: SceneOptions["shape"]): Promise<NormalizedMesh> {
	if (s === undefined) return shapeMesh("box");
	if (s instanceof ArrayBuffer || ArrayBuffer.isView(s)) return parseGlb(s);
	if (s instanceof URL || (typeof s === "string" && /\.glb(\?|#|$)/i.test(s))) {
		const u = new URL(String(s), document.baseURI).href;
		let m = meshes.get(u);
		if (!m) {
			meshes.set(
				u,
				(m = fetch(u)
					.then((r) => {
						if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
						return r.arrayBuffer();
					})
					.then(parseGlb)),
			);
			m.catch(() => meshes.delete(u));
		}
		return m;
	}
	return shapeMesh(s);
}
/** 色の付いた絵を 1 枚にまとめる */
function atlas(list: { w: number; h: number; draw(g: OffscreenCanvasRenderingContext2D, x: number, y: number): void }[]): {
	paper: OffscreenCanvas;
	rects: { x: number; y: number; w: number; h: number }[];
} {
	const { w, h, rects } = packAtlas(list.map((e) => ({ w: Math.max(1, Math.ceil(e.w)), h: Math.max(1, Math.ceil(e.h)) }))),
		paper = PAPER(w, h),
		g = paper.getContext("2d")!;
	list.forEach((e, i) => e.draw(g, rects[i].x, rects[i].y));
	return { paper, rects };
}
async function look(kind: string, list: unknown[], o: SceneOptions): Promise<Look> {
	const at = read<unknown>(o.getPosition, null),
		keep: number[] = [],
		pos: number[] = [];
	list.forEach((d, i) => {
		const g = (d as { geometry?: { type: string; coordinates: number[] } } | null)?.geometry,
			p = (at(d, i) ?? (g?.type === "Point" ? g.coordinates : null)) as number[] | null;
		if (!p || !Number.isFinite(+p[0]) || !Number.isFinite(+p[1])) return;
		keep.push(i);
		pos.push(+p[0], +p[1], +p[2] || 0);
	});
	const n = keep.length,
		base = {
			keep,
			at: Float64Array.from(pos),
			absolute: o.altitude === "absolute",
			test: o.depthTest !== false,
			mode: MODES[o.facing ?? "screen"] ?? 0,
			meters: o.sizeUnits === "meters",
		},
		items = new Float32Array(12 * Math.max(1, n)),
		bits = new Uint32Array(items.buffer);
	if (kind === "instanced") {
		const mesh = await meshOf(o.shape),
			scale = read<number | number[]>(o.getScale, 1),
			turn = read<number | number[]>(o.getOrientation, 0),
			color = read<Color>(o.getColor, null),
			plain = rgba(o.color, [217, 217, 217, 255]),
			k = o.sizeScale ?? 1;
		keep.forEach((i, j) => {
			const s = scale(list[i], i),
				t = turn(list[i], i),
				[e, u, v] = basis(
					pos[3 * j],
					pos[3 * j + 1],
					(typeof s === "number" ? [s, s, s] : [s[0], s[1] ?? s[0], s[2] ?? s[0]]).map((v) => v * k),
					typeof t === "number" ? [t] : t,
				);
			items.set(e, 12 * j);
			bits[12 * j + 3] = packed(rgba(color(list[i], i), plain));
			items.set(u, 12 * j + 4);
			items.set(v, 12 * j + 8);
		});
		return { ...base, kind: "mesh", mesh, items };
	}
	const words = kind === "labels3d",
		size = read(o.getSize, base.meters ? 20 : words ? 16 : 32),
		angle = read(o.getAngle, 0),
		color = read<Color>(o.getColor, null),
		hold = Array.isArray(o.anchor) ? o.anchor : (ANCHORS[o.anchor ?? (words ? "center" : "bottom")] ?? ANCHORS.center),
		which: number[] = [],
		scales: number[] = [];
	let made: ReturnType<typeof atlas>;
	if (words) {
		const text = read(o.getText, ""),
			ratio = base.meters ? 1 : Math.min(2, devicePixelRatio || 1),
			family = o.font ?? "system-ui, -apple-system, 'Segoe UI', sans-serif",
			weight = o.fontWeight ?? 600,
			halo = rgba(o.haloColor, [0, 0, 0, 200]),
			css = (c: number[]) => `rgba(${c[0]},${c[1]},${c[2]},${c[3] / 255})`,
			edge = (o.haloWidth ?? 2) * (base.meters ? 4 : ratio),
			g = PAPER(4, 4).getContext("2d")!,
			seen = new Map<string, number>(),
			entries: Parameters<typeof atlas>[0] = [];
		await Promise.race([
			document.fonts
				?.load(
					`${weight} 32px ${family}`,
					keep
						.map((i) => text(list[i], i))
						.join("")
						.slice(0, 500) || "A",
				)
				.catch(() => null),
			new Promise((r) => setTimeout(r, 3000)),
		]);
		for (const i of keep) {
			const t = String(text(list[i], i) ?? ""),
				s = +size(list[i], i) || 16,
				px = Math.round(base.meters ? 64 : s * ratio),
				c = rgba(color(list[i], i), [255, 255, 255, 255]),
				key = `${t}\0${px}\0${c}`;
			let e = seen.get(key);
			if (e === undefined) {
				g.font = `${weight} ${px}px ${family}`;
				const lines = t.split("\n"),
					high = Math.ceil(px * 1.25),
					wide = Math.max(1, ...lines.map((l) => g.measureText(l).width));
				seen.set(key, (e = entries.length));
				entries.push({
					w: wide + edge * 2 + 2,
					h: high * lines.length + edge * 2 + 2,
					draw(q, x, y) {
						Object.assign(q, {
							font: `${weight} ${px}px ${family}`,
							textBaseline: "top",
							lineJoin: "round",
							strokeStyle: css(halo),
							fillStyle: css(c),
							lineWidth: edge * 2,
						});
						lines.forEach((l, j) => {
							const a = x + edge + 1,
								b = y + edge + 1 + j * high + (high - px) / 2;
							if (edge > 0) q.strokeText(l, a, b);
							q.fillText(l, a, b);
						});
					},
				});
			}
			which.push(e);
			scales.push(base.meters ? s / px : 1 / ratio);
		}
		made = atlas(entries);
	} else {
		const icon = read<Picture | null>(o.getIcon, null),
			keys = keep.map((i) => icon(list[i], i)),
			uniq = [...new Set(keys)],
			pics = await Promise.all(
				uniq.map((k) => {
					const p = typeof k === "string" ? (o.icons?.[k] ?? k) : k;
					if (!p) throw new Error("getIcon returned nothing");
					return pictureOf(p);
				}),
			);
		made = atlas(pics.map((p) => ({ w: p.width, h: p.height, draw: (g, x, y) => g.drawImage(p, x, y) })));
		keep.forEach((i, j) => {
			const e = uniq.indexOf(keys[j]);
			which.push(e);
			scales.push((+size(list[i], i) || 0) / made.rects[e].h);
		});
	}
	const { paper, rects } = made;
	keep.forEach((i, j) => {
		const r = rects[which[j]],
			k = 12 * j;
		items.set(
			[
				r.x / paper.width,
				r.y / paper.height,
				(r.x + r.w) / paper.width,
				(r.y + r.h) / paper.height,
				r.w * scales[j],
				r.h * scales[j],
				hold[0],
				hold[1],
			],
			k,
		);
		bits[k + 8] = words ? 0xffffffff : packed(rgba(color(list[i], i), [255, 255, 255, 255]));
		items[k + 9] = +angle(list[i], i) || 0;
	});
	return { ...base, kind: "quad", atlas: paper, items };
}

/** 1 コマで足元を見直す数と、見直しの間（ms） */
const LOT = 2000,
	GAP = 500;
class Props implements Veil, Extra {
	readonly veil = this;
	on = true;
	l: Look | null = null;
	private id: string;
	private globe: Globe;
	private device: GPUDevice;
	private paint: Paint;
	private uni: GPUBuffer;
	private own: { destroy(): void }[] = [];
	private group: GPUBindGroup | null = null;
	private pipes: Record<Samples, GPURenderPipeline> | null = null;
	private spots!: GPUBuffer;
	private xyz = new Float32Array(0);
	private ground = new Float32Array(0);
	private origin: V3 = [0, 0, 0];
	private cursor = 0;
	private last = 0;
	private due = 0;
	private solid: [GPUBuffer, GPUBuffer, GPUBuffer, GPUBuffer, number] | null = null;
	private box: V3[] = [];
	private propsOf: (i: number) => Feature["props"];
	constructor(id: string, globe: Globe, propsOf: Props["propsOf"]) {
		this.id = id;
		this.globe = globe;
		this.paint = globe.brush;
		this.device = this.paint.device;
		this.propsOf = propsOf;
		this.uni = this.device.createBuffer({ size: 144, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	}
	private buffer(data: ArrayBufferView, usage: number): GPUBuffer {
		const b = this.device.createBuffer({ size: Math.max(48, (data.byteLength + 3) & ~3), usage: usage | GPUBufferUsage.COPY_DST });
		this.device.queue.writeBuffer(b, 0, data as Float32Array<ArrayBuffer>);
		this.own.push(b);
		return b;
	}
	set(l: Look): void {
		const { device } = this,
			{ format, depthFormat } = this.paint,
			mesh = l.kind === "mesh",
			n = l.keep.length,
			stale = this.own;
		this.own = [];
		this.l = l;
		this.cursor = this.last = 0;
		let c: V3 = [0, 0, 0];
		for (let i = 0; i < n; i++) {
			const p = ecef(l.at[3 * i], l.at[3 * i + 1]);
			c = [c[0] + p[0], c[1] + p[1], c[2] + p[2]];
		}
		const r = len(c);
		this.origin = n && r > 1 ? [(c[0] / r) * 6378137, (c[1] / r) * 6378137, (c[2] / r) * 6378137] : [6378137, 0, 0];
		this.ground = Float32Array.from({ length: n }, (_, i) =>
			l.absolute ? 0 : (this.globe.heightAt([l.at[3 * i], l.at[3 * i + 1]]) ?? 0),
		);
		this.xyz = new Float32Array(4 * n);
		for (let i = 0; i < n; i++) this.place(i);
		const over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
			module = device.createShaderModule({ code: mesh ? MESH : QUAD }),
			S = GPUShaderStage,
			layout = device.createBindGroupLayout({
				entries: [
					{ binding: 0, visibility: S.VERTEX | S.FRAGMENT, buffer: {} },
					...[1, 2].map((binding) => ({ binding, visibility: S.VERTEX, buffer: { type: "read-only-storage" as const } })),
					...(mesh
						? []
						: [
								{ binding: 3, visibility: S.FRAGMENT, texture: {} },
								{ binding: 4, visibility: S.FRAGMENT, sampler: {} },
							]),
				],
			});
		const at = (shaderLocation: number, format: GPUVertexFormat, arrayStride: number): GPUVertexBufferLayout => ({
			arrayStride,
			attributes: [{ shaderLocation, format, offset: 0 }],
		});
		const pipe = (count: Samples) =>
			device.createRenderPipeline({
				layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
				vertex: { module, buffers: mesh ? [at(0, "float32x3", 12), at(1, "float32x3", 12), at(2, "unorm8x4", 4)] : [] },
				fragment: { module, targets: [{ format, blend: { color: over, alpha: over } }] },
				primitive: { topology: mesh ? "triangle-list" : "triangle-strip" },
				multisample: { count },
				depthStencil: { format: depthFormat, depthWriteEnabled: mesh && l.test, depthCompare: l.test ? "greater-equal" : "always" },
			});
		this.pipes = { 1: pipe(1), 4: pipe(4) };
		this.spots = this.buffer(this.xyz, GPUBufferUsage.STORAGE);
		const entries: GPUBindGroupEntry[] = [this.uni, this.spots, this.buffer(l.items, GPUBufferUsage.STORAGE)].map(
			(buffer, binding) => ({ binding, resource: { buffer } }),
		);
		this.solid = null;
		if (l.mesh) {
			const { pos, nrm, col, idx } = l.mesh;
			this.solid = [
				this.buffer(pos, GPUBufferUsage.VERTEX),
				this.buffer(nrm, GPUBufferUsage.VERTEX),
				this.buffer(col ?? new Uint8Array((pos.length / 3) * 4).fill(255), GPUBufferUsage.VERTEX),
				this.buffer(idx, GPUBufferUsage.INDEX),
				idx.length,
			];
			const a = [Infinity, Infinity, Infinity],
				b = [-Infinity, -Infinity, -Infinity];
			pos.forEach((v, i) => {
				a[i % 3] = Math.min(a[i % 3], v);
				b[i % 3] = Math.max(b[i % 3], v);
			});
			this.box = Array.from({ length: 8 }, (_, i) => [i & 1 ? b[0] : a[0], i & 2 ? b[1] : a[1], i & 4 ? b[2] : a[2]] as V3);
		} else if (l.atlas && n) {
			const { width: w, height: h } = l.atlas,
				levels = 1 + Math.floor(Math.log2(Math.max(w, h))),
				tex = device.createTexture({
					size: [w, h],
					format: "rgba8unorm",
					mipLevelCount: levels,
					usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
				});
			this.own.push(tex);
			let from: HTMLCanvasElement | OffscreenCanvas = l.atlas;
			for (let k = 0; k < levels; k++) {
				const x = Math.max(1, w >> k),
					y = Math.max(1, h >> k);
				if (k) {
					const p = PAPER(x, y),
						g = p.getContext("2d")!;
					g.imageSmoothingQuality = "high";
					g.drawImage(from, 0, 0, x, y);
					from = p;
				}
				device.queue.copyExternalImageToTexture({ source: from }, { texture: tex, mipLevel: k, premultipliedAlpha: true }, [x, y]);
			}
			entries.push(
				{ binding: 3, resource: tex.createView() },
				{ binding: 4, resource: device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear" }) },
			);
		}
		this.group = n ? device.createBindGroup({ layout, entries }) : null;
		for (const x of stale) x.destroy();
		this.globe.redraw();
	}
	private place(i: number): void {
		const { at } = this.l!,
			p = sub(ecef(at[3 * i], at[3 * i + 1], at[3 * i + 2] + this.ground[i]), this.origin);
		this.xyz.set(p, 4 * i);
	}
	private later(): void {
		if (!this.due)
			this.due = window.setTimeout(() => {
				this.due = 0;
				this.globe.redraw();
			}, GAP);
	}
	private settle(now: number): void {
		const { at, absolute } = this.l!,
			n = this.ground.length;
		if (absolute || !n) return;
		if (this.cursor >= n) {
			if (now - this.last < GAP) return this.later();
			this.cursor = 0;
		}
		const end = Math.min(n, this.cursor + LOT);
		let a = Infinity,
			z = -1;
		for (let i = this.cursor; i < end; i++) {
			const h = this.globe.heightAt([at[3 * i], at[3 * i + 1]]);
			if (h === null || Math.abs(h - this.ground[i]) < 0.05) continue;
			this.ground[i] = h;
			this.place(i);
			a = Math.min(a, i);
			z = i;
		}
		if (z >= 0) this.device.queue.writeBuffer(this.spots, a * 16, this.xyz as Float32Array<ArrayBuffer>, a * 4, (z - a + 1) * 4);
		this.cursor = end;
		if (end < n) requestAnimationFrame(() => this.globe.redraw());
		else {
			this.last = now;
			if (z >= 0) this.later();
		}
	}
	prepare(_: GPUCommandEncoder, eye: Eye, w: number, h: number, near: number): void {
		const { l } = this;
		if (!this.on || !this.group || !l) return;
		this.settle(performance.now());
		const { right: r, up: u, fwd: f } = eye,
			sx = (2 * eye.focal) / eye.w,
			sy = (2 * eye.focal) / eye.h,
			o = sub(this.origin, eye.pos),
			d = w / eye.w,
			R = 6378137,
			e = o.map((v) => -v / R) as V3,
			c = this.origin.map((v) => v / R) as V3;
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
				eye.focal * d,
				l.mode,
				+l.meters,
			]),
		);
	}
	draw(p: GPURenderPassEncoder, n: Samples): void {
		const { l, solid } = this;
		if (!this.on || !this.group || !l) return;
		p.setPipeline(this.pipes![n]);
		p.setBindGroup(0, this.group);
		if (solid) {
			for (let i = 0; i < 3; i++) p.setVertexBuffer(i, solid[i] as GPUBuffer);
			p.setIndexBuffer(solid[3], "uint32");
			p.drawIndexed(solid[4], l.keep.length);
		} else p.draw(4, l.keep.length);
	}
	/** 画面の点に掛かる物。手前から */
	near(x: number, y: number, eye: Eye, reach: number): { i: number; d: number; at: V3 }[] {
		const { l, origin: o } = this;
		if (!l || !this.on) return [];
		const out: { i: number; d: number; at: V3 }[] = [],
			add = (p: V3, ...q: [V3, number][]): V3 => [0, 1, 2].map((k) => p[k] + q.reduce((s, [v, m]) => s + v[k] * m, 0)) as V3;
		l.keep.forEach((_, i) => {
			const p: V3 = [this.xyz[4 * i] + o[0], this.xyz[4 * i + 1] + o[1], this.xyz[4 * i + 2] + o[2]],
				q = toScreen(eye, p);
			if (!q || dot(p, sub(eye.pos, p)) < 0) return;
			const k = 12 * i,
				v = l.items;
			let pts: ([number, number] | null)[];
			if (l.kind === "mesh") {
				const col = (j: number): V3 => [v[k + 4 * j], v[k + 4 * j + 1], v[k + 4 * j + 2]],
					[e, n, u] = [col(0), col(1), col(2)];
				pts = this.box.map((b) => {
					const s = toScreen(eye, add(p, [e, b[0]], [n, b[1]], [u, b[2]]));
					return s && [s[0], s[1]];
				});
			} else {
				const w = dot(eye.fwd, sub(p, eye.pos)),
					a = (-v[k + 9] * Math.PI) / 180,
					ca = Math.cos(a),
					sa = Math.sin(a),
					[e, n, u] = axesAt(l.at[3 * i], l.at[3 * i + 1]),
					s = l.meters ? 1 : w / eye.focal,
					px = l.meters ? eye.focal / w : 1;
				pts = [
					[0, 0],
					[1, 0],
					[1, 1],
					[0, 1],
				].map(([cx, cy]) => {
					const dx = (cx - v[k + 6]) * v[k + 4],
						dy = (v[k + 7] - cy) * v[k + 5],
						rx = dx * ca - dy * sa,
						ry = dx * sa + dy * ca;
					if (!l.mode) return [q[0] + rx * px, q[1] - ry * px];
					const t = toScreen(
						eye,
						l.mode === 1 ? add(p, [e, rx * s], [n, ry * s]) : add(p, [e, ca * dx * s], [n, sa * dx * s], [u, dy * s]),
					);
					return t && [t[0], t[1]];
				});
			}
			if (pts.some((t) => !t)) return;
			let d = away(hull(pts as [number, number][]), x, y);
			if (d <= reach && l.mesh && l.mesh.idx.length < 60000) {
				// 箱に掛かったら、三角 1 つずつで確かめる
				const { pos, idx } = l.mesh,
					c = (j: number): V3 => [v[k + 4 * j], v[k + 4 * j + 1], v[k + 4 * j + 2]],
					[e, n, u] = [c(0), c(1), c(2)],
					flat = Array.from({ length: pos.length / 3 }, (_, m) => {
						const t = toScreen(eye, add(p, [e, pos[3 * m]], [n, pos[3 * m + 1]], [u, pos[3 * m + 2]]));
						return t && ([t[0], t[1]] as [number, number]);
					});
				d = Infinity;
				for (let m = 0; m < idx.length && d > 0; m += 3) {
					const t = [flat[idx[m]], flat[idx[m + 1]], flat[idx[m + 2]]];
					if (t.every((q) => q)) d = Math.min(d, away(hull(t as [number, number][]), x, y));
				}
			}
			if (d <= reach) out.push({ i, d, at: p });
		});
		return out.sort((a, b) => len(sub(a.at, eye.pos)) - len(sub(b.at, eye.pos)));
	}
	hit(x: number, y: number, eye: Eye): Feature | null {
		const g = this.near(x, y, eye, 2)[0];
		if (!g) return null;
		const index = this.l!.keep[g.i];
		return {
			from: this.id,
			index,
			props: this.propsOf(index),
			shapes: [{ type: 0, parts: [Float64Array.of(this.l!.at[3 * g.i], this.l!.at[3 * g.i + 1])] }],
		};
	}
	destroy(): void {
		clearTimeout(this.due);
		this.group = null;
		this.l = null;
		for (const x of [...this.own, this.uni]) x.destroy();
	}
}
/** 点の並びを囲む、凸の輪 */
export function hull(p: [number, number][]): [number, number][] {
	const s = [...p].sort((a, b) => a[0] - b[0] || a[1] - b[1]),
		half = (l: [number, number][]): [number, number][] => {
			const h: [number, number][] = [];
			for (const q of l) {
				while (h.length > 1) {
					const a = h[h.length - 2],
						b = h[h.length - 1];
					if ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) > 0) break;
					h.pop();
				}
				h.push(q);
			}
			h.pop();
			return h;
		};
	const h = [...half(s), ...half(s.reverse())];
	return h.length ? h : [p[0]];
}
/** 凸の輪までの遠さ（中なら 0） */
export function away(h: [number, number][], x: number, y: number): number {
	let best = Infinity,
		inside = h.length > 2;
	h.forEach((a, i) => {
		const b = h[(i + 1) % h.length],
			dx = b[0] - a[0],
			dy = b[1] - a[1],
			l = dx * dx + dy * dy,
			t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0;
		if (dx * (y - a[1]) - dy * (x - a[0]) < 0) inside = false;
		best = Math.min(best, Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y));
	});
	return inside ? 0 : best;
}

/** addData の kind に、instanced・billboards・labels3d を足す */
export function sceneKinds(data: Data): Data {
	for (const kind of ["instanced", "billboards", "labels3d"])
		data.kinds.set(kind, (globe, given, options): DataLayer => {
			let list = rows(given),
				o: SceneOptions = options,
				turn = 0;
			const { id } = options,
				p = new Props(id, globe, (i) => propertiesOf(o.getProperties, list[i], i) as Feature["props"]),
				out = globe.addExtra(p);
			p.on = o.visible !== false;
			const put = async (): Promise<unknown> => {
				const t = ++turn,
					now = list,
					l = await look(kind, now, o);
				if (t === turn) p.set(l);
				return layer;
			};
			const layer: DataLayer = {
				id,
				kind,
				get n() {
					return p.l?.keep.length ?? 0;
				},
				ready: Promise.resolve(),
				setVisible(on) {
					p.on = on;
					globe.redraw();
					return layer;
				},
				setData(d) {
					list = rows(d);
					return (layer.ready = put());
				},
				setProps(q) {
					o = { ...o, ...q };
					return (layer.ready = put());
				},
				async pick(x, y, r = 4) {
					return p.near(x, y, globe.eye, r).map((g) => {
						const index = p.l!.keep[g.i],
							[lon, lat] = toLonLat(g.at);
						return {
							layer: id,
							index,
							object: list[index],
							properties: propertiesOf(o.getProperties, list[index], index),
							lngLat: [lon, lat],
							distance: g.d,
						};
					});
				},
				remove() {
					turn++;
					out();
					p.destroy();
				},
			};
			layer.ready = put();
			layer.ready.catch((e: Error) => console.error(`${id}: ${e.message}`));
			return layer;
		});
	return data;
}
