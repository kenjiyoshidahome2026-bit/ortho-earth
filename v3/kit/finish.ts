// 仕上げ：描き終えた地図の絵に、光のにじみ・縁の均し・調子・色の表・四隅の暗さを掛ける（字と印には掛からない）。
// 設定の名・既定・範囲・式・掛ける順（fxaa → bloom → tonemap → lut → vignette）は V2 の map.setPostProcess と同じ（packages/ortho-core の postfx.ts・gpu/postfx.ts）。
import type { Finish, Paint } from "../src/gpu.ts";
import { clamp } from "../src/math.ts";
import { loadLUT } from "./lut.ts";

export type Tone = "linear" | "reinhard" | "aces" | "agx" | "filmic";
export interface FinishOptions {
	/** threshold＝これより明るい所だけがにじむ（輝度 0〜1）・strength＝足す量・radius＝ぼかしの広さ */ bloom?:
		true | { threshold?: number; strength?: number; radius?: number };
	vignette?: true | { strength?: number; radius?: number; softness?: number };
	fxaa?: boolean;
	tonemap?: true | { mode?: Tone; exposure?: number };
	/** 色の表：.cube か、size² × size の画像 */ lut?: { url: string; size?: number; intensity?: number };
	/** 夜だけ：夜の深さ（0〜1）に応じて、にじみを強める。昼は何もしない（負荷も無い） */ atNight?: boolean;
}
const MODES: Tone[] = ["linear", "reinhard", "aces", "agx", "filmic"];
const FULL_VS = `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
	let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
	return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}`;
// U：b＝(threshold, strength, radius, 0)・vig＝(strength, radius, softness, on)・size＝(W, H, 1/W, 1/H)・dir＝(dx, dy, 0, 0)・tm＝(mode 0..4, exposure, on, fxaaOn)・lut＝(size, intensity, on, 0)
const HEAD = `struct PostP { b: vec4f, vig: vec4f, size: vec4f, dir: vec4f, tm: vec4f, lut: vec4f };
@group(0) @binding(0) var<uniform> U: PostP;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
`;
const BRIGHT =
	HEAD +
	FULL_VS +
	`
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
	let p = vec2i(pos.xy) * 2;
	let c = (textureLoad(src, p, 0).rgb + textureLoad(src, p + vec2i(1, 0), 0).rgb + textureLoad(src, p + vec2i(0, 1), 0).rgb + textureLoad(src, p + vec2i(1, 1), 0).rgb) * 0.25;
	let l = dot(c, vec3f(0.2126, 0.7152, 0.0722));
	let k = max(l - U.b.x, 0.0) / max(l, 1e-4);
	return vec4f(c * k, 1.0);
}`;
const BLUR =
	HEAD +
	FULL_VS +
	`
const W = array<f32, 5>(0.227027, 0.1945946, 0.1216216, 0.054054, 0.016216);
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
	let ts = 1.0 / vec2f(textureDimensions(src));
	let uv = pos.xy * ts;
	var s = textureSample(src, smp, uv).rgb * W[0];
	for (var i = 1; i < 5; i++) { let d = U.dir.xy * f32(i) * ts; s += textureSample(src, smp, uv + d).rgb * W[i]; s += textureSample(src, smp, uv - d).rgb * W[i]; }
	return vec4f(s, 1.0);
}`;
const COMP =
	HEAD +
	`@group(0) @binding(3) var bloom: texture_2d<f32>;
@group(0) @binding(4) var lut: texture_2d<f32>;
` +
	FULL_VS +
	`
fn tmReinhard(x: vec3f) -> vec3f { return x / (1.0 + x); }
fn tmAces(x: vec3f) -> vec3f { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0)); }
fn tmFilmic(x: vec3f) -> vec3f {   // Hable（Uncharted 2）・白点 11.2
	let A = 0.15; let B = 0.50; let C = 0.10; let D = 0.20; let E = 0.02; let F = 0.30; let W = 11.2;
	let c = ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
	let w = ((W * (A * W + C * B) + D * E) / (W * (A * W + B) + D * F)) - E / F;
	return clamp(c / w, vec3f(0.0), vec3f(1.0));
}
fn tmAgx(c0: vec3f) -> vec3f {   // AgX の最小版＝入出力の行列と 6 次の S 字（GL2 と同じ係数）
	let IN = mat3x3f(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
	let OUT = mat3x3f(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
	var c = IN * c0;
	c = clamp((log2(max(c, vec3f(1e-10))) + 12.47393) / 16.5, vec3f(0.0), vec3f(1.0));
	let x2 = c * c; let x4 = x2 * x2;
	c = 15.5 * x4 * x2 - 40.14 * x4 * c + 31.96 * x4 - 6.868 * x2 * c + 0.4298 * x2 + 0.1191 * c - 0.00232;
	return clamp(OUT * c, vec3f(0.0), vec3f(1.0));
}
fn tonemap(c0: vec3f) -> vec3f {
	let c = c0 * U.tm.y;
	let m = i32(U.tm.x + 0.5);
	if (m == 1) { return tmReinhard(c); }
	if (m == 2) { return tmAces(c); }
	if (m == 3) { return tmAgx(c); }
	if (m == 4) { return tmFilmic(c); }
	return clamp(c, vec3f(0.0), vec3f(1.0));
}
fn fxaa(fc: vec2f, inv: vec2f) -> vec3f {   // FXAA 3.11 の簡約版（GL2 の depthout.js と同じ式）
	let SPAN = 8.0; let RMIN = 1.0 / 128.0; let RMUL = 1.0 / 8.0;
	let L = vec3f(0.299, 0.587, 0.114);
	let rgbM = textureSample(src, smp, fc * inv).rgb;
	let lNW = dot(textureSample(src, smp, (fc + vec2f(-1.0, -1.0)) * inv).rgb, L); let lNE = dot(textureSample(src, smp, (fc + vec2f(1.0, -1.0)) * inv).rgb, L);
	let lSW = dot(textureSample(src, smp, (fc + vec2f(-1.0, 1.0)) * inv).rgb, L); let lSE = dot(textureSample(src, smp, (fc + vec2f(1.0, 1.0)) * inv).rgb, L); let lM = dot(rgbM, L);
	let lMin = min(lM, min(min(lNW, lNE), min(lSW, lSE))); let lMax = max(lM, max(max(lNW, lNE), max(lSW, lSE)));
	var dir = vec2f(-((lNW + lNE) - (lSW + lSE)), (lNW + lSW) - (lNE + lSE));
	let red = max((lNW + lNE + lSW + lSE) * (0.25 * RMUL), RMIN); let rcp = 1.0 / (min(abs(dir.x), abs(dir.y)) + red);
	dir = min(vec2f(SPAN), max(vec2f(-SPAN), dir * rcp)) * inv;
	let uv = fc * inv;
	let a = 0.5 * (textureSample(src, smp, uv + dir * (1.0 / 3.0 - 0.5)).rgb + textureSample(src, smp, uv + dir * (2.0 / 3.0 - 0.5)).rgb);
	let b = a * 0.5 + 0.25 * (textureSample(src, smp, uv - dir * 0.5).rgb + textureSample(src, smp, uv + dir * 0.5).rgb);
	let lB = dot(b, L);
	if (lB < lMin || lB > lMax) { return a; }
	return b;
}
fn lut3(c0: vec3f) -> vec3f {   // 帯＝x に B の板×size＋R・y に G
	let n = U.lut.x; let c = clamp(c0, vec3f(0.0), vec3f(1.0));
	let bb = c.b * (n - 1.0); let b0 = floor(bb); let b1 = min(b0 + 1.0, n - 1.0); let f = bb - b0;
	let x = (c.r * (n - 1.0) + 0.5) / (n * n); let y = (c.g * (n - 1.0) + 0.5) / n;
	return mix(textureSample(lut, smp, vec2f(b0 / n + x, y)).rgb, textureSample(lut, smp, vec2f(b1 / n + x, y)).rgb, f);
}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
	let uv = pos.xy * U.size.zw;
	var c = textureLoad(src, vec2i(pos.xy), 0);
	if (U.tm.w > 0.5) { c = vec4f(fxaa(pos.xy, U.size.zw), c.a); }
	if (U.b.y > 0.0) { c = vec4f(c.rgb + textureSample(bloom, smp, uv).rgb * U.b.y, c.a); }
	if (U.tm.z > 0.5) { c = vec4f(tonemap(c.rgb), c.a); }
	if (U.lut.z > 0.5) { c = vec4f(mix(c.rgb, lut3(c.rgb), U.lut.y), c.a); }
	if (U.vig.w > 0.5) { let d = length(uv - 0.5) * 1.41421356; c = vec4f(c.rgb * (1.0 - U.vig.x * smoothstep(U.vig.y - U.vig.z, U.vig.y, d)), c.a); }
	return c;
}`;

const num = (v: unknown, d: number, lo: number, hi: number): number => clamp(typeof v === "number" && Number.isFinite(v) ? v : d, lo, hi);
/** 書いていない所を既定で埋める。掛ける物が 1 つも無ければ null */
export function settled(o: FinishOptions | null): {
	bloom: number[] | null;
	vignette: number[] | null;
	fxaa: boolean;
	tone: number[] | null;
	lut: { url: string; size: number; intensity: number } | null;
	atNight: boolean;
} | null {
	if (!o) return null;
	const b = o.bloom === true ? {} : o.bloom,
		v = o.vignette === true ? {} : o.vignette,
		t = o.tonemap === true ? {} : o.tonemap,
		l = o.lut;
	const bloom = b ? [num(b.threshold, 0.75, 0, 1), num(b.strength, 0.5, 0, 4), num(b.radius, 1, 0.25, 4)] : null,
		vignette = v ? [num(v.strength, 0.5, 0, 1), num(v.radius, 0.8, 0, 1.5), num(v.softness, 0.5, 0.01, 1.5)] : null;
	const out = {
		bloom: bloom?.[1] ? bloom : null,
		vignette: vignette?.[0] ? vignette : null,
		fxaa: !!o.fxaa,
		tone: t ? [Math.max(0, MODES.indexOf(t.mode ?? "aces")), num(t.exposure, 1, 0, 16)] : null,
		lut: l?.url ? { url: l.url, size: [16, 32, 64].includes(l.size!) ? l.size! : 32, intensity: num(l.intensity, 1, 0, 1) } : null,
		atNight: !!o.atNight,
	};
	return out.bloom || out.vignette || out.fxaa || out.tone || out.lut ? out : null;
}
/** globe.setFinish に渡す物を作る。drawn＝色の表が届いた */
export function finish(options: FinishOptions, drawn: () => void = () => {}): (paint: Paint) => Finish {
	const o = settled(options);
	return ({ device, format }) => {
		const F = GPUShaderStage.FRAGMENT,
			texture = {},
			plain = device.createBindGroupLayout({
				entries: [
					{ binding: 0, visibility: F, buffer: {} },
					{ binding: 1, visibility: F, texture },
					{ binding: 2, visibility: F, sampler: {} },
				],
			}),
			whole = device.createBindGroupLayout({
				entries: [
					{ binding: 0, visibility: F, buffer: {} },
					{ binding: 1, visibility: F, texture },
					{ binding: 2, visibility: F, sampler: {} },
					{ binding: 3, visibility: F, texture },
					{ binding: 4, visibility: F, texture },
				],
			});
		const pipe = (code: string, layout: GPUBindGroupLayout, target: GPUTextureFormat): GPURenderPipeline => {
			const module = device.createShaderModule({ code });
			return device.createRenderPipeline({
				layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
				vertex: { module },
				fragment: { module, targets: [{ format: target }] },
			});
		};
		const last = pipe(COMP, whole, format),
			soft = o?.bloom ? [pipe(BRIGHT, plain, "rgba8unorm"), pipe(BLUR, plain, "rgba8unorm")] : null,
			smp = device.createSampler({ magFilter: "linear", minFilter: "linear" }),
			uniforms = [0, 1, 2, 3].map(() => device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
		const none = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING });
		let half: GPUTexture[] = [],
			table: GPUTexture | null = null,
			side = 0,
			gone = false;
		if (o?.lut)
			loadLUT(o.lut.url, o.lut.size).then(
				(r) => {
					if (gone) return;
					table = device.createTexture({
						size: [r.size * r.size, r.size],
						format: "rgba8unorm",
						usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
					});
					device.queue.writeTexture({ texture: table }, r.data as Uint8Array<ArrayBuffer>, { bytesPerRow: r.size * r.size * 4 }, [
						r.size * r.size,
						r.size,
					]);
					side = r.size;
					drawn();
				},
				(e: Error) => console.warn(e.message),
			);
		return {
			wanted: (night) => !!o && (!o.atNight || night > 0.01),
			run(enc, from, to, w, h, night) {
				const b = o!.bloom && [o!.bloom[0], o!.bloom[1] * (o!.atNight ? night : 1), o!.bloom[2]],
					v = o!.vignette,
					t = o!.tone,
					hw = Math.ceil(w / 2),
					hh = Math.ceil(h / 2);
				if (b && (half[0]?.width !== hw || half[0].height !== hh)) {
					for (const x of half) x.destroy();
					half = [0, 1, 2].map(() =>
						device.createTexture({
							size: [hw, hh],
							format: "rgba8unorm",
							usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
						}),
					);
				}
				const pass = (
					i: number,
					p: GPURenderPipeline,
					source: GPUTextureView,
					target: GPUTextureView,
					dir: number[],
					more: GPUBindGroupEntry[] = [],
				): void => {
					device.queue.writeBuffer(
						uniforms[i],
						0,
						new Float32Array([
							...(b ?? [1, 0, 1]),
							0,
							...(v ? [...v, 1] : [0, 1, 0.5, 0]),
							w,
							h,
							1 / w,
							1 / h,
							...dir,
							0,
							0,
							...(t ?? [0, 1]),
							+!!t,
							+o!.fxaa,
							side || 1,
							o!.lut?.intensity ?? 0,
							+!!table,
							0,
						]),
					);
					const q = enc.beginRenderPass({
						colorAttachments: [{ view: target, loadOp: "clear", clearValue: [0, 0, 0, 1], storeOp: "store" }],
					});
					q.setPipeline(p);
					q.setBindGroup(
						0,
						device.createBindGroup({
							layout: more.length ? whole : plain,
							entries: [
								{ binding: 0, resource: { buffer: uniforms[i] } },
								{ binding: 1, resource: source },
								{ binding: 2, resource: smp },
								...more,
							],
						}),
					);
					q.draw(3);
					q.end();
				};
				const views = b ? half.map((x) => x.createView()) : [];
				if (b && soft) {
					pass(0, soft[0], from, views[0], [0, 0]);
					pass(1, soft[1], views[0], views[1], [b[2], 0]);
					pass(2, soft[1], views[1], views[2], [0, b[2]]);
				}
				pass(
					3,
					last,
					from,
					to,
					[0, 0],
					[
						{ binding: 3, resource: b ? views[2] : none.createView() },
						{ binding: 4, resource: (table ?? none).createView() },
					],
				);
			},
			destroy() {
				gone = true;
				for (const x of [...half, none, table]) x?.destroy();
				for (const u of uniforms) u.destroy();
			},
		};
	};
}
/** 夜の窓明かりと一緒に掛ける、灯りのにじみ（強さと広さは V2 の夜景と同じ。窓は 1 枚が小さく、V2 の境 0.6 ではほとんどにじまないので、境は 0.45 に下げる） */
export const NIGHT_GLOW: FinishOptions = { bloom: { threshold: 0.45, strength: 1.3, radius: 1.5 }, atNight: true };
