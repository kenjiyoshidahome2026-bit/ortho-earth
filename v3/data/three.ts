// three.js の物を、地図と同じコマに描く（オプション・V2 の map.addThree({ renderer: "webgpu" }) と同じ口）。
// three の WebGPURenderer が、地図の GPUDevice をそのまま使う。地図の奥行きを先に three の奥行きへ写すので、材質を直さなくても地形と建物に隠れる。
// 単位は m。原点 origin の、x＝東・y＝北・z＝上。
import type { Eye } from "../src/camera.ts";
import type { Globe } from "../src/globe.ts";
import type { Samples, Veil } from "../src/gpu.ts";
import { dot, ecef, sub, toLonLat } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Feature } from "../src/overlay.ts";

/** setup・update に渡す物。THREE の型は three の物 */
export interface Helpers {
	THREE: any;
	scene: any;
	camera: any;
	renderer: any;
	globe: Globe;
	origin: V3;
	params: unknown;
	/** [経度, 緯度, 高さ m] → シーンの場所 */ lnglatToLocal(lon: number, lat: number, h?: number): any;
	localToLnglat(v: { x: number; y: number; z: number }): V3;
	/** その場所の地面の高さ（m・まだ読めていなければ 0） */ groundAt(lon: number, lat: number): number;
	requestDraw(): void;
	/** 秒 */ time: number;
}
export interface Module {
	setup?(THREE: any, scene: any, h: Helpers): unknown;
	/** true を返す間、描き続ける */ update?(dt: number, h: Helpers): unknown;
	onMessage?(data: unknown, h: Helpers): void;
	dispose?(h: Helpers): void;
}
export interface ThreeOptions extends Module {
	/** setup などを書いたモジュールの URL（同じ頁で動く） */ module?: string;
	/** [経度, 緯度, 高さ m]。省くと今の中心 */ origin?: number[];
	/** 地形と建物に隠す（既定） */ depth?: boolean;
	params?: unknown;
	name?: string;
}
export interface ThreeLayer {
	readonly name: string;
	/** setup が済んだ */ ready: Promise<ThreeLayer>;
	readonly h: Helpers | null;
	post(data: unknown): void;
	/** 画面の点に在る物（手前から） */ pick(x: number, y: number): { object: any; point: V3; lngLat: V3; distance: number }[];
	requestDraw(): void;
	remove(): void;
}

const FAR = /* wgsl */ `
@group(0) @binding(0) var depth: DEPTH;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0); }
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f { return vec4f(textureLoad(depth, vec2u(p.xy), 0), 0.0, 0.0, 1.0); }`;
const LAY = /* wgsl */ `
@group(0) @binding(0) var pic: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0); }
fn srgb(c: vec3f) -> vec3f { return select(1.055 * pow(c, vec3f(1.0 / 2.4)) - 0.055, c * 12.92, c <= vec3f(0.0031308)); }
@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f { let c = textureLoad(pic, vec2u(p.xy), 0); if (c.a <= 0.0) { discard; } let a = min(c.a, 1.0); return vec4f(srgb(clamp(c.rgb / c.a, vec3f(0.0), vec3f(1.0))) * a, a); }`;

class ThreeVeil implements Veil {
	readonly apart = true;
	on = false;
	private device: GPUDevice;
	private lay: GPURenderPipeline;
	private far: Record<Samples, GPURenderPipeline>;
	private T: any;
	private S: any;
	private h: Helpers;
	private update: () => void;
	private rt: any = null;
	private dist: GPUTexture | null = null;
	private ext: any = null;
	private pre: any = null;
	private mat: any;
	private hide: boolean;
	private axes: [V3, V3, V3, V3];
	constructor(
		T: any,
		S: any,
		h: Helpers,
		device: GPUDevice,
		format: GPUTextureFormat,
		hide: boolean,
		axes: [V3, V3, V3, V3],
		update: () => void,
	) {
		this.T = T;
		this.S = S;
		this.h = h;
		this.device = device;
		this.hide = hide;
		this.axes = axes;
		this.update = update;
		const over: GPUBlendComponent = { srcFactor: "one", dstFactor: "one-minus-src-alpha" };
		const pipe = (code: string, target: GPUColorTargetState) => {
			const module = device.createShaderModule({ code });
			return device.createRenderPipeline({ layout: "auto", vertex: { module }, fragment: { module, targets: [target] } });
		};
		this.lay = pipe(LAY, { format, blend: { color: over, alpha: over } });
		this.far = {
			1: pipe(FAR.replace("DEPTH", "texture_depth_2d"), { format: "r32float" }),
			4: pipe(FAR.replace("DEPTH", "texture_depth_multisampled_2d"), { format: "r32float" }),
		};
		// 奥行きの前置き：全面の 1 枚が、色を塗らずに、地図の奥行きだけを書く
		this.mat = new T.MeshBasicNodeMaterial();
		this.mat.vertexNode = S.vec4(S.positionGeometry.xy, 0.5, 1);
		Object.assign(this.mat, { colorWrite: false, depthWrite: true, depthTest: true, depthFunc: T.AlwaysDepth });
		const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), this.mat);
		mesh.frustumCulled = false;
		this.pre = new T.Scene();
		this.pre.add(mesh);
	}
	private size(w: number, h: number): void {
		if (this.rt?.width === w && this.rt.height === h) return;
		const { T, S, device } = this;
		this.rt?.dispose();
		this.dist?.destroy();
		this.ext?.dispose();
		this.rt = new T.RenderTarget(w, h, { type: T.HalfFloatType, samples: 4, depthBuffer: true, stencilBuffer: false });
		this.dist = device.createTexture({
			size: [w, h],
			format: "r32float",
			usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
		});
		this.ext = new T.ExternalTexture(this.dist);
		Object.assign(this.ext, {
			type: T.FloatType,
			format: T.RedFormat,
			minFilter: T.NearestFilter,
			magFilter: T.NearestFilter,
			generateMipmaps: false,
		});
		this.mat.depthNode = S.textureLoad(this.ext, S.ivec2(S.screenCoordinate.xy)).x;
		this.mat.needsUpdate = true;
	}
	/** カメラを、今の目に合わせる。奥行きは地図と同じ near ÷ 距離 */
	aim(eye: Eye, near: number): void {
		const { camera } = this.h,
			[e, n, u, o] = this.axes,
			{ right: r, up: v, fwd: f } = eye,
			d = sub(o, eye.pos),
			row = (a: V3, s: number): number[] => [s * dot(a, e), s * dot(a, n), s * dot(a, u), s * dot(a, d)],
			x = row(r, 1),
			y = row(v, 1),
			z = row(f, -1);
		camera.projectionMatrix.fromArray([(2 * eye.focal) / eye.w, 0, 0, 0, 0, (2 * eye.focal) / eye.h, 0, 0, 0, 0, 0, -1, 0, 0, near, 0]);
		camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
		camera.matrixWorldInverse.fromArray([0, 1, 2, 3].flatMap((i) => [x[i], y[i], z[i], +(i === 3)]));
		camera.matrixWorld.copy(camera.matrixWorldInverse).invert();
		camera.matrix.copy(camera.matrixWorld);
		camera.matrixWorld.decompose(camera.position, camera.quaternion, camera.scale);
	}
	prepare(): void {}
	draw(): void {}
	over(enc: GPUCommandEncoder, view: GPUTextureView, depth: GPUTexture, eye: Eye, w: number, h: number, near: number, n: Samples): void {
		if (!this.on) return;
		const {
			device,
			h: { renderer, scene, camera },
		} = this;
		this.size(w, h);
		this.aim(eye, near);
		this.update();
		const full = (e: GPUCommandEncoder, pipe: GPURenderPipeline, from: GPUTextureView, to: GPUTextureView, loadOp: GPULoadOp): void => {
			const p = e.beginRenderPass({ colorAttachments: [{ view: to, loadOp, storeOp: "store" }] });
			p.setPipeline(pipe);
			p.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: from }] }));
			p.draw(3);
			p.end();
		};
		if (this.hide) {
			const e = device.createCommandEncoder();
			full(e, this.far[n], depth.createView({ aspect: "depth-only" }), this.dist!.createView(), "clear");
			device.queue.submit([e.finish()]);
		}
		renderer.setRenderTarget(this.rt);
		renderer.autoClear = true;
		if (this.hide) {
			renderer.render(this.pre, camera);
			renderer.autoClear = false;
		}
		renderer.render(scene, camera);
		renderer.setRenderTarget(null);
		const pic = renderer.backend.get(this.rt.texture).texture as GPUTexture | undefined;
		if (pic) full(enc, this.lay, pic.createView(), view, "load");
	}
	destroy(): void {
		this.on = false;
		this.rt?.dispose();
		this.dist?.destroy();
		this.mat.dispose();
	}
}

let seq = 0;
/** 足した物は、地図が破棄されるか remove() まで残る。1 つごとに three の描き手が 1 つ増えるので、多い時は 1 つの scene にまとめる */
export function addThree(globe: Globe, o: ThreeOptions = {}): ThreeLayer {
	const name = o.name ?? `three${++seq}`,
		at = (o.origin ?? [globe.view.lon, globe.view.lat, 0]).map(Number),
		origin: V3 = [at[0], at[1], at[2] || 0],
		a = (origin[0] * Math.PI) / 180,
		b = (origin[1] * Math.PI) / 180,
		center = ecef(...origin),
		axes: [V3, V3, V3, V3] = [
			[-Math.sin(a), Math.cos(a), 0],
			[-Math.sin(b) * Math.cos(a), -Math.sin(b) * Math.sin(a), Math.cos(b)],
			[Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)],
			center,
		];
	let user: Module = o,
		h: Helpers | null = null,
		veil: ThreeVeil | null = null,
		out: (() => void) | null = null,
		dead = false,
		last = 0;
	const queue: unknown[] = [],
		redraw = (): void => globe.redraw();
	const cast = (x: number, y: number): any[] => {
		if (!h || !veil?.on) return [];
		const e = globe.eye,
			r = new h.THREE.Raycaster();
		veil.aim(e, 1);
		const p = new h.THREE.Vector3((x - e.w / 2) / e.focal, (e.h / 2 - y) / e.focal, -1).applyMatrix4(h.camera.matrixWorld);
		r.ray.origin.setFromMatrixPosition(h.camera.matrixWorld);
		r.ray.direction.copy(p).sub(r.ray.origin).normalize();
		r.camera = h.camera;
		return r.intersectObjects(h.scene.children, true);
	};
	const layer: ThreeLayer = {
		name,
		get h() {
			return h;
		},
		ready: null!,
		requestDraw: redraw,
		post(d) {
			if (h && veil?.on) {
				user.onMessage?.(d, h);
				redraw();
			} else queue.push(d);
		},
		pick: (x, y) =>
			cast(x, y).map((q) => ({
				object: q.object,
				point: [q.point.x, q.point.y, q.point.z] as V3,
				lngLat: h!.localToLnglat(q.point),
				distance: q.distance as number,
			})),
		remove() {
			if (dead) return;
			dead = true;
			out?.();
			if (h) {
				try {
					user.dispose?.(h);
				} finally {
					veil?.destroy();
					h.renderer.dispose();
				}
			}
		},
	};
	layer.ready = (async () => {
		const [T, S, own] = await Promise.all([
			import("three/webgpu"),
			import("three/tsl"),
			o.module ? (import(/* @vite-ignore */ new URL(o.module, document.baseURI).href) as Promise<Module>) : null,
		]);
		if (own) user = own;
		if (dead) throw new Error(`${name} was removed`);
		const { device, format } = globe.brush,
			renderer = new T.WebGPURenderer({
				canvas: new OffscreenCanvas(1, 1),
				device,
				antialias: false,
				alpha: true,
				reversedDepthBuffer: true,
			});
		await renderer.init();
		if (dead) {
			renderer.dispose();
			throw new Error(`${name} was removed`);
		}
		renderer.setPixelRatio(1);
		renderer.setClearColor(0, 0);
		const scene = new T.Scene(),
			camera = new T.PerspectiveCamera();
		Object.assign(camera, {
			matrixAutoUpdate: false,
			matrixWorldAutoUpdate: false,
			coordinateSystem: T.WebGPUCoordinateSystem,
			_reversedDepth: true,
		});
		const local = (lon: number, lat: number, m = 0) => {
			const p = sub(ecef(lon, lat, m), center);
			return new T.Vector3(dot(p, axes[0]), dot(p, axes[1]), dot(p, axes[2]));
		};
		h = {
			THREE: T,
			scene,
			camera,
			renderer,
			globe,
			origin,
			params: o.params,
			lnglatToLocal: local,
			localToLnglat: (v) =>
				toLonLat([0, 1, 2].map((i) => center[i] + axes[0][i] * v.x + axes[1][i] * v.y + axes[2][i] * v.z) as V3) as V3,
			groundAt: (lon, lat) => globe.heightAt([lon, lat]) ?? 0,
			requestDraw: redraw,
			time: 0,
		};
		veil = new ThreeVeil(T, S, h, device, format, o.depth !== false, axes, () => {
			const now = performance.now() / 1000,
				dt = last ? Math.min(0.1, now - last) : 0;
			last = now;
			h!.time = now;
			if (user.update?.(dt, h!) === true) requestAnimationFrame(redraw);
			else last = 0;
		});
		await user.setup?.(T, scene, h);
		if (dead) throw new Error(`${name} was removed`);
		veil.on = true;
		for (const d of queue.splice(0)) user.onMessage?.(d, h);
		out = globe.addExtra({
			veil,
			hit: (x, y): Feature | null => {
				const q = cast(x, y)[0];
				if (!q) return null;
				const p = h!.localToLnglat(q.point);
				return {
					from: name,
					index: q.object.id,
					props: {
						...(q.object.name ? { name: q.object.name } : {}),
						...(Object.fromEntries(
							Object.entries(q.object.userData).filter(([, v]) => typeof v === "string" || typeof v === "number"),
						) as Feature["props"]),
					},
					shapes: [{ type: 0, parts: [Float64Array.of(p[0], p[1])] }],
				};
			},
		});
		return layer;
	})();
	layer.ready.catch((e) => {
		if (!dead) console.error(`addThree: ${name}`, e);
	});
	return layer;
}
