// Cesium の仕上げの段（scene.postProcessStages）を、地図を描き終えた絵に並び順で掛ける。式と段の形は V2（packages/ortho-core の gpu/poststage.ts）と同じ＝Cesium の shader の写し。
// 利用者の GLSL の段は、WebGPU では描けないので飛ばす（host.ts が 1 度だけ知らせる）。
import type { Behind, Finish, Paint } from "../src/gpu.ts";

export type Stage =
	| { type: "silhouette"; color: number[]; length: number }
	| { type: "grey"; gradations: number }
	| { type: "brightness"; value: number }
	| { type: "nightVision" }
	| { type: "fxaa" }
	| { type: "cesiumBloom"; contrast: number; brightness: number; delta: number; sigma: number; stepSize: number; glowOnly: boolean }
	| {
			type: "depthOfField";
			focalDistance: number;
			delta: number;
			sigma: number;
			stepSize: number;
			near: number;
			far: number;
			/** 地球の中心（目の座標）と半径 */ earth?: number[];
			/** 画角の半分の tan */ tan?: number[];
	  }
	| {
			type: "lensFlare";
			intensity: number;
			distortion: number;
			ghostDispersal: number;
			haloWidth: number;
			dirtAmount: number;
			sun: number[];
			earth: number[];
			space: boolean;
			camrot: number;
			dirt?: string;
			star?: string;
	  };
const DRAWN = ["silhouette", "grey", "brightness", "nightVision", "cesiumBloom", "depthOfField", "lensFlare"];
/** 描ける段か（fxaa は、V3 が 4 倍の標本で縁を均しているので掛けない） */
export const drawable = (s: { type: string }): s is Stage => DRAWN.includes(s.type);
const CZM_NEAR = 1,
	CZM_FAR = 5e8;
const FULL_VS = `struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
	var o: VOut;
	let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
	o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0); o.uv = p;
	return o;
}`;
// V3 の奥行き（near / 距離・遠いほど 0）を、Cesium の尺（log2(w−near+1)／log2(far−near+1)）に写す
const DEPTH = (n: number): string => `@group(0) @binding(0) var<uniform> P: vec4f;
@group(0) @binding(1) var dep: ${n > 1 ? "texture_depth_multisampled_2d" : "texture_depth_2d"};
${FULL_VS}
@fragment fn fs(in: VOut) -> @builtin(frag_depth) f32 {
	var z = textureLoad(dep, vec2i(in.pos.xy), 0);
	if (P.w > 0.5 && z <= 1e-6) { z *= 1e6; }
	if (z <= 0.0) { return 1.0; }
	return clamp(log2(max(P.x / z - P.z, 0.0) + 1.0) * P.y, 0.0, 1.0);
}`;
// S.c＝縁の色 rgba／S.p＝(length｜gradations｜value, frame, dpr, 0)／S.size＝(W, H, 1/W, 1/H)
const HEAD =
	`struct SP { c: vec4f, p: vec4f, size: vec4f };
@group(0) @binding(0) var<uniform> S: SP;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var dep: texture_depth_2d;
fn luminance(rgb: vec3f) -> f32 { return dot(rgb, vec3f(0.2125, 0.7154, 0.0721)); }
fn depthAt(p: vec2i) -> f32 { let dim = vec2i(textureDimensions(dep)); return textureLoad(dep, clamp(p, vec2i(0), dim - 1), 0); }
` + FULL_VS;
const SIL =
	HEAD +
	`
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let q = vec2i(in.pos.xy); let pad = max(1, i32(round(S.p.z)));
	let dirs = array<i32, 3>(-1, 0, 1); let sc = array<f32, 3>(3.0, 10.0, 3.0);
	var h = 0.0; var v = 0.0;
	for (var i = 0; i < 3; i++) {
		let dir = dirs[i]; let s = sc[i];
		h -= depthAt(q + vec2i(-pad, dir * pad)) * s;
		h += depthAt(q + vec2i(pad, dir * pad)) * s;
		v -= depthAt(q + vec2i(dir * pad, -pad)) * s;
		v += depthAt(q + vec2i(dir * pad, pad)) * s;
	}
	let len = sqrt(h * h + v * v);
	let a = select(0.0, S.c.a, len > S.p.x);
	let c = textureLoad(src, q, 0);
	return mix(c, vec4f(S.c.rgb, a), a);
}`;
const GREY =
	HEAD +
	`
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let rgb = textureLoad(src, vec2i(in.pos.xy), 0).rgb;
	var darkness = luminance(rgb) * S.p.x;
	darkness = (darkness - fract(darkness)) / S.p.x;
	return vec4f(vec3f(darkness), 1.0);
}`;
const DIM =
	HEAD +
	`
@fragment fn fs(in: VOut) -> @location(0) vec4f { let rgb = textureLoad(src, vec2i(in.pos.xy), 0).rgb; return vec4f(mix(vec3f(0.0), rgb, S.p.x), 1.0); }`;
const NV =
	HEAD +
	`
fn rand(co: vec2f) -> f32 { return fract(sin(dot(co, vec2f(12.9898, 78.233))) * 43758.5453); }
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let noise = rand(in.uv + sin(S.p.y)) * 0.1;
	let rgb = textureLoad(src, vec2i(in.pos.xy), 0).rgb;
	return vec4f((noise + rgb) * vec3f(0.0, 1.0, 0.0), 1.0);
}`;
// 画像を 2 枚まで読む段（レンズフレア・被写界深度）：X.a〜d＝段ごとの値・X.size＝(W, H, 1/W, 1/H)。uv＝GL の v_textureCoordinates（下が 0）＝tex() が上下を返して読む
const XHEAD =
	`struct XP { a: vec4f, b: vec4f, c: vec4f, d: vec4f, size: vec4f };
@group(0) @binding(0) var<uniform> X: XP;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var dep: texture_depth_2d;
@group(0) @binding(4) var texA: texture_2d<f32>;
@group(0) @binding(5) var texB: texture_2d<f32>;
fn tex(t: texture_2d<f32>, uv: vec2f) -> vec4f { return textureSampleLevel(t, smp, vec2f(uv.x, 1.0 - uv.y), 0.0); }
` + FULL_VS;
// レンズフレア（Cesium の LensFlare.glsl と同式）：X.a＝(intensity, distortion, ghostDispersal, haloWidth)・X.b＝(dirtAmount, space, camrot, dpr)・X.c＝(太陽の NDC x, y, 汚れの幅, 高さ)・X.d＝(地球の中心の NDC x, y, 縁の NDC x, 0)。texA＝汚れ・texB＝星形
const LF =
	XHEAD +
	`
fn isInEarth(texcoord: vec2f, sceneSize: vec2f) -> f32 {
	var ndc = texcoord * 2.0 - 1.0;
	ndc -= X.d.xy;
	let x = abs(ndc.x) * sceneSize.x; let y = abs(ndc.y) * sceneSize.y;
	// Cesium の本文は clamp(0.0, 1.0, m)（下限＞上限＝GLSL では未定義）。実機（Mac の Metal）の Cesium の絵＝min(1, m)＝地球を隠す（V2 の gl/poststage.js と同じ）
	return min(1.0, max(sqrt(x * x + y * y) / max(abs(X.d.z * sceneSize.x), 1.0) - 0.8, 0.0));
}
// 太陽の光の玉（gl/poststage.js sunGlow と同式）
fn sunGlow(uv: vec2f) -> vec3f {
	let sp = (X.c.xy * 0.5 + 0.5) * X.size.xy;
	let d = length(uv * X.size.xy - sp) / X.b.w;
	return vec3f(1.0, 1.0, 0.72) * 0.75 * clamp(1.0 - d / 22.0, 0.0, 1.0) + vec3f(exp(-d * d / 2.0));
}
fn sceneAt(uv: vec2f) -> vec4f { let c = tex(src, uv); return vec4f(c.rgb + sunGlow(uv), c.a);
}
fn distorted(texcoord: vec2f, direction: vec2f, distortion: vec3f) -> vec4f {
	let sceneSize = X.size.xy;
	let r = isInEarth(texcoord + direction * distortion.r, sceneSize) * sceneAt(texcoord + direction * distortion.r).r;
	let g = isInEarth(texcoord + direction * distortion.g, sceneSize) * sceneAt(texcoord + direction * distortion.g).g;
	let b = isInEarth(texcoord + direction * distortion.b, sceneSize) * sceneAt(texcoord + direction * distortion.b).b;
	return vec4f(clamp(vec3f(r, g, b), vec3f(0.0), vec3f(1.0)), 0.0);
}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let uv = in.uv;
	let originalColor = tex(src, uv);
	let sunPos = X.c.xy;
	if (X.b.y < 0.5 || !(sunPos.x >= -1.1 && sunPos.x <= 1.1 && sunPos.y >= -1.1 && sunPos.y <= 1.1)) { return originalColor; }
	let intensity = X.a.x; let distortion = X.a.y; let ghostDispersal = X.a.z; let haloWidth = X.a.w; let dirtAmount = X.b.x;
	let texcoord = vec2f(1.0) - uv;
	let pixelSize = X.b.w * X.size.zw;
	let invPixelSize = 1.0 / pixelSize;
	let distortionVec = pixelSize.x * vec3f(-distortion, 0.0, distortion);
	let ghostVec = (vec2f(0.5) - texcoord) * ghostDispersal;
	let direction = normalize(vec3f(ghostVec, 0.0));
	var result = vec4f(0.0);
	for (var i = 0; i < 4; i++) { result += distorted(fract(texcoord + ghostVec * f32(i)), direction.xy, distortionVec); }
	let haloVec = normalize(ghostVec) * haloWidth;
	var weightForHalo = length(vec2f(0.5) - fract(texcoord + haloVec)) / length(vec2f(0.5));
	weightForHalo = pow(1.0 - weightForHalo, 5.0);
	result += distorted(texcoord + haloVec, direction.xy, distortionVec) * weightForHalo * 1.5;
	var dc = (uv * invPixelSize) / X.c.zw;
	if (dc.x > 1.0) { dc.x = select(fract(dc.x), 1.0 - fract(dc.x), floor(dc.x) % 2.0 == 1.0); }
	if (dc.y > 1.0) { dc.y = select(fract(dc.y), 1.0 - fract(dc.y), floor(dc.y) % 2.0 == 1.0); }
	result += dirtAmount * tex(texA, dc);
	let camrot = X.b.z; let cs = cos(camrot); let sn = sin(camrot);
	let rotation = mat3x3f(cs, -sn, 0.0, sn, cs, 0.0, 0.0, 0.0, 1.0);
	let st1 = vec3f(uv * 2.0 - vec2f(1.0), 1.0);
	let st2 = vec3f((rotation * st1).xy, 1.0);
	let st3 = st2 * 0.5 + vec3f(0.5);
	let weightForLensFlare = length(vec3f(sunPos, 0.0));
	let oneMinus = max(1.0 - weightForLensFlare, 0.0);
	result *= oneMinus * intensity;
	result *= tex(texB, st3.xy) * weightForLensFlare * max(1.0 - length(st1.xy), 0.0) * 2.0;
	let o = result + sceneAt(uv);
	return vec4f(o.rgb, clamp(max(o.a, max(o.r, max(o.g, o.b))), 0.0, 1.0));   // 透かした宇宙（premultiplied）の上でも光が乗る＝α を色の明るさまで上げる（色＞α は合成で落ちる）
}`;
// 被写界深度のぼかし（Cesium の GaussianBlur1D・USE_STEP_SIZE）：X.a＝(delta, sigma, stepSize, direction)・X.b.w＝dpr
const BLUR =
	XHEAD +
	`
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let delta = X.a.x; let sigma = X.a.y; let dir = vec2f(1.0 - X.a.w, X.a.w);
	let stp = vec2f(X.a.z * X.b.w) * X.size.zw;
	var g = vec3f(1.0 / (sqrt(6.283185307179586) * sigma), exp((-0.5 * delta * delta) / (sigma * sigma)), 0.0);
	g.z = g.y * g.y;
	var result = tex(src, in.uv) * g.x;
	for (var i = 1; i < 8; i++) { g = vec3f(g.x * g.y, g.y * g.z, g.z); let o = f32(i) * dir * stp; result += tex(src, in.uv - o) * g.x; result += tex(src, in.uv + o) * g.x; }
	return result;
}`;
// 被写界深度の合成（Cesium の DepthOfField.glsl）：X.a＝(focalDistance, near, far, 地球あり)・X.c＝地球の中心（目の座標）・半径・X.d.xy＝画角の半分の tan・texA＝ぼかし。
// 深度＝Cesium の尺（log2(w−near+1)／log2(far−near+1)）・深度の無い画素＝目の光線が球に当たる奥行き（V2 の gl/poststage.js と同式）
const DOF =
	XHEAD +
	`
fn groundW(uv: vec2f) -> f32 {
	if (X.a.w < 0.5) { return X.a.z; }
	let dir = vec3f((uv * 2.0 - 1.0) * X.d.xy, -1.0);
	let a = dot(dir, dir); let b = -2.0 * dot(dir, X.c.xyz); let c = dot(X.c.xyz, X.c.xyz) - X.c.w * X.c.w;
	let disc = b * b - 4.0 * a * c;
	if (disc < 0.0) { return X.a.z; }
	let t = (-b - sqrt(disc)) / (2.0 * a);
	return select(X.a.z, t, t > 0.0);
}
fn computeDepthBlur(depth: f32) -> f32 {
	let focalDistance = X.a.x; let near = X.a.y; let far = X.a.z;
	var f: f32;
	if (depth < focalDistance) { f = (focalDistance - depth) / (focalDistance - near); }
	else { f = pow((depth - focalDistance) / (far - focalDistance), 0.1); }
	f *= f;
	return pow(clamp(f, 0.0, 1.0), 0.5);
}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let dim = vec2i(textureDimensions(dep));
	let d = textureLoad(dep, clamp(vec2i(in.pos.xy), vec2i(0), dim - 1), 0);
	let w = select(exp2(d * ${Math.log2(CZM_FAR - CZM_NEAR + 1).toFixed(6)}) - 1.0 + ${CZM_NEAR.toFixed(1)}, groundW(in.uv), d >= 1.0);
	return mix(tex(src, in.uv), tex(texA, in.uv), computeDepthBlur(w));
}`;
// Cesium の bloom（gl/poststage.js BLOOM_CB_FS・BLOOM_FS と同式）：明るさとコントラスト X.a＝(contrast, brightness)／合成 X.a.x＝glowOnly・texA＝ぼかした絵
const BLOOM_CB =
	XHEAD +
	`
fn rgbToHsb(rgb: vec3f) -> vec3f {
	let K = vec4f(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
	let p = mix(vec4f(rgb.bg, K.wz), vec4f(rgb.gb, K.xy), step(rgb.b, rgb.g));
	let q = mix(vec4f(p.xyw, rgb.r), vec4f(rgb.r, p.yzx), step(p.x, rgb.r));
	let d = q.x - min(q.w, q.y);
	return vec3f(abs(q.z + (q.w - q.y) / (6.0 * d + 0.0000001)), d / (q.x + 0.0000001), q.x);
}
fn hsbToRgb(hsb: vec3f) -> vec3f {
	let K = vec4f(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
	let p = abs(fract(hsb.xxx + K.xyz) * 6.0 - K.www);
	return hsb.z * mix(K.xxx, clamp(p - K.xxx, vec3f(0.0), vec3f(1.0)), hsb.y);
}
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	var c = rgbToHsb(textureLoad(src, vec2i(in.pos.xy), 0).rgb);
	c.z += X.a.y;
	let factor = (259.0 * (X.a.x + 255.0)) / (255.0 * (259.0 - X.a.x));
	return vec4f(factor * (hsbToRgb(c) - vec3f(0.5)) + vec3f(0.5), 1.0);
}`;
const BLOOM_COMP =
	XHEAD +
	`
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let q = vec2i(in.pos.xy);
	let bloom = textureLoad(texA, q, 0);
	if (X.a.x > 0.5) { return bloom; }
	return bloom + textureLoad(src, q, 0);
}`;

const CODE: Record<string, string> = {
	silhouette: SIL,
	grey: GREY,
	brightness: DIM,
	nightVision: NV,
	lensFlare: LF,
	blur: BLUR,
	depthOfField: DOF,
	bloomCB: BLOOM_CB,
	bloomComp: BLOOM_COMP,
};
const STRIDE = 256,
	SLOTS = 32;
interface Picture {
	view: GPUTextureView | null;
	w: number;
	h: number;
}
/** 段の並びは、描く物を作り直さずに set で替える（Cesium の頁は、毎コマ書き換える） */
export class Stages implements Finish {
	private list: Stage[] = [];
	private paint: Paint;
	private drawn: () => void;
	private small: GPUBindGroupLayout;
	private large: GPUBindGroupLayout;
	private pipes = new Map<string, GPURenderPipeline>();
	private uni: GPUBuffer;
	private scale: GPUBuffer;
	private smp: GPUSampler;
	private black: GPUTexture;
	private pictures = new Map<string, Picture>();
	private kept: GPUTexture[] = [];
	private work: { w: number; h: number; pair: GPUTextureView[]; soft: GPUTextureView[]; deep: GPUTextureView } | null = null;
	private frame = 0;
	private gone = false;
	constructor(paint: Paint, drawn: () => void) {
		this.paint = paint;
		this.drawn = drawn;
		const { device } = paint,
			F = GPUShaderStage.FRAGMENT,
			four: GPUBindGroupLayoutEntry[] = [
				{ binding: 0, visibility: F, buffer: {} },
				{ binding: 1, visibility: F, texture: {} },
				{ binding: 2, visibility: F, sampler: {} },
				{ binding: 3, visibility: F, texture: { sampleType: "depth" } },
			];
		this.small = device.createBindGroupLayout({ entries: four });
		this.large = device.createBindGroupLayout({
			entries: [...four, { binding: 4, visibility: F, texture: {} }, { binding: 5, visibility: F, texture: {} }],
		});
		this.uni = device.createBuffer({ size: STRIDE * SLOTS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.scale = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		this.smp = device.createSampler({ magFilter: "linear", minFilter: "linear" });
		this.black = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING });
	}
	set(list: Stage[]): void {
		this.list = list;
	}
	get deep(): boolean {
		return this.list.some((s) => s.type === "silhouette" || s.type === "depthOfField");
	}
	wanted(): boolean {
		return this.list.length > 0;
	}
	private pipe(key: string): GPURenderPipeline {
		let p = this.pipes.get(key);
		if (p) return p;
		const { device, format } = this.paint,
			code = CODE[key],
			module = device.createShaderModule({ code });
		p = device.createRenderPipeline({
			layout: device.createPipelineLayout({ bindGroupLayouts: [code.includes("var texA") ? this.large : this.small] }),
			vertex: { module },
			fragment: { module, targets: [{ format }] },
		});
		this.pipes.set(key, p);
		return p;
	}
	private deepen(n: number): GPURenderPipeline {
		const key = `depth${n}`;
		let p = this.pipes.get(key);
		if (p) return p;
		const { device } = this.paint,
			module = device.createShaderModule({ code: DEPTH(n) });
		p = device.createRenderPipeline({
			layout: "auto",
			vertex: { module },
			fragment: { module, targets: [] },
			depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" },
		});
		this.pipes.set(key, p);
		return p;
	}
	private free(): void {
		for (const t of this.kept) t.destroy();
		this.kept = [];
		this.work = null;
	}
	private room(w: number, h: number): NonNullable<Stages["work"]> {
		if (this.work?.w === w && this.work.h === h) return this.work;
		this.free();
		const make = (format: GPUTextureFormat): GPUTextureView => {
			const t = this.paint.device.createTexture({
				size: [w, h],
				format,
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
			});
			this.kept.push(t);
			return t.createView();
		};
		const two = (): GPUTextureView[] => [make(this.paint.format), make(this.paint.format)];
		return (this.work = { w, h, pair: two(), soft: two(), deep: make("depth32float") });
	}
	/** 段が使う絵（汚れ・星形）。届くまでは null */
	private picture(url: string | undefined): Picture | null {
		if (!url) return null;
		const had = this.pictures.get(url);
		if (had) return had.view ? had : null;
		const it: Picture = { view: null, w: 1, h: 1 };
		this.pictures.set(url, it);
		void (async () => {
			const r = await fetch(url);
			if (!r.ok) throw new Error(`${r.status} ${url}`);
			const bmp = await createImageBitmap(await r.blob());
			if (this.gone) return bmp.close();
			const { device } = this.paint,
				t = device.createTexture({
					size: [bmp.width, bmp.height],
					format: "rgba8unorm",
					usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
				});
			device.queue.copyExternalImageToTexture({ source: bmp }, { texture: t }, [bmp.width, bmp.height]);
			Object.assign(it, { view: t.createView(), w: bmp.width, h: bmp.height });
			bmp.close();
			this.drawn();
		})().catch((e: Error) => console.warn(`[cesium] a picture of a post-processing stage: ${e.message}`));
		return null;
	}
	run(
		enc: GPUCommandEncoder,
		from: GPUTextureView,
		to: GPUTextureView,
		w: number,
		h: number,
		_night: number,
		{ depth, near, n, sunk }: Behind,
	): void {
		const { device } = this.paint,
			{ pair, soft, deep } = this.room(w, h),
			dpr = globalThis.devicePixelRatio || 1,
			black = this.black.createView(),
			u = new Float32Array((STRIDE / 4) * SLOTS);
		let slot = 0;
		const pass = (key: string, source: GPUTextureView, target: GPUTextureView, values: number[][], a = black, b = black): void => {
			const o = slot * (STRIDE / 4),
				wide = CODE[key].includes("var texA");
			values.forEach((v, i) => u.set(v, o + i * 4));
			u.set([w, h, 1 / w, 1 / h], o + (wide ? 16 : 8));
			const entries: GPUBindGroupEntry[] = [
				{ binding: 0, resource: { buffer: this.uni, offset: slot++ * STRIDE, size: 80 } },
				{ binding: 1, resource: source },
				{ binding: 2, resource: this.smp },
				{ binding: 3, resource: deep },
			];
			if (wide) entries.push({ binding: 4, resource: a }, { binding: 5, resource: b });
			const p = enc.beginRenderPass({ colorAttachments: [{ view: target, loadOp: "clear", storeOp: "store" }] });
			p.setPipeline(this.pipe(key));
			p.setBindGroup(0, device.createBindGroup({ layout: wide ? this.large : this.small, entries }));
			p.draw(3);
			p.end();
		};
		/** 横と縦にぼかす。戻り値＝できた絵の番号 */
		const blur = (s: { delta: number; sigma: number; stepSize: number }, source: GPUTextureView, first: number): GPUTextureView => {
			pass("blur", source, soft[first], [
				[s.delta, s.sigma, s.stepSize, 0],
				[0, 0, 0, dpr],
			]);
			pass("blur", soft[first], soft[1 - first], [
				[s.delta, s.sigma, s.stepSize, 1],
				[0, 0, 0, dpr],
			]);
			return soft[1 - first];
		};
		const list = this.list.slice(0, SLOTS / 4);
		{
			device.queue.writeBuffer(this.scale, 0, new Float32Array([near, 1 / Math.log2(CZM_FAR - CZM_NEAR + 1), CZM_NEAR, +sunk]));
			const p = enc.beginRenderPass({
					colorAttachments: [],
					depthStencilAttachment: { view: deep, depthLoadOp: "clear", depthClearValue: 1, depthStoreOp: "store" },
				}),
				pipe = this.deepen(n);
			if (this.deep) {
				p.setPipeline(pipe);
				p.setBindGroup(
					0,
					device.createBindGroup({
						layout: pipe.getBindGroupLayout(0),
						entries: [
							{ binding: 0, resource: { buffer: this.scale } },
							{ binding: 1, resource: depth.createView({ aspect: "depth-only" }) },
						],
					}),
				);
				p.draw(3);
			}
			p.end();
		}
		this.frame++;
		let now = from;
		list.forEach((s, i) => {
			const target = i === list.length - 1 ? to : pair[i & 1],
				rest = [0, this.frame, dpr, 0];
			if (s.type === "silhouette") pass(s.type, now, target, [s.color, [s.length, ...rest.slice(1)]]);
			else if (s.type === "grey") pass(s.type, now, target, [[], [s.gradations, ...rest.slice(1)]]);
			else if (s.type === "brightness") pass(s.type, now, target, [[], [s.value, ...rest.slice(1)]]);
			else if (s.type === "nightVision") pass(s.type, now, target, [[], rest]);
			else if (s.type === "cesiumBloom") {
				pass("bloomCB", now, soft[0], [[s.contrast, s.brightness, 0, 0]]);
				pass("bloomComp", now, target, [[+s.glowOnly, 0, 0, 0]], blur(s, soft[0], 1));
			} else if (s.type === "depthOfField")
				pass(
					s.type,
					now,
					target,
					[[s.focalDistance, s.near, s.far, +!!s.earth], [0, 0, 0, dpr], s.earth ?? [0, 0, 0, 0], s.tan ?? [1, 1]],
					blur(s, now, 0),
				);
			else if (s.type === "lensFlare") {
				const dirt = this.picture(s.dirt),
					star = this.picture(s.star);
				pass(
					s.type,
					now,
					target,
					[
						[s.intensity, s.distortion, s.ghostDispersal, s.haloWidth],
						[dirt ? s.dirtAmount : 0, +s.space, s.camrot, dpr],
						[s.sun[0], s.sun[1], dirt?.w ?? 1, dirt?.h ?? 1],
						s.earth,
					],
					dirt?.view ?? black,
					star?.view ?? black,
				);
			}
			now = target;
		});
		device.queue.writeBuffer(this.uni, 0, u, 0, slot * (STRIDE / 4)); // 送るのは、この後の submit より前
	}
	destroy(): void {
		this.gone = true;
		this.free();
		this.uni.destroy();
		this.scale.destroy();
		this.black.destroy();
	}
}
