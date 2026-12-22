// 太陽系圏（z<1）の天体を本物の球で描く＝render worker の同一フレームのオーバーレイ（builtin "solarbodies"・WebGPU＝本体の device を共有）。
// /solar/（ortho-solar の WebGL2 の劇場）の天体の描き方を地図へ移した物（Kenji 2026-12-21「V3 では solar を無くしてすべて統合」）：
//   表面の絵（Solar System Scope・CC BY 4.0／冥王星 NASA/JHUAPL/SwRI）・IAU の自転の向き・太陽の側だけ明るい・食（月食の赤銅色・衛星の影）・
//   土星の環（環の影が本体に落ち、本体の影が環に落ちる）・主な衛星（親⇄衛星の影）。
// 作り：球は網を持たず、天体ごとに画面の四角（その球が写る範囲）を 1 枚描き、画素ごとに視線と球（・環の面）の交点を解く（impostor）。
//   位置は CPU（f64）で目からの相対にしてから渡す（RTE）＝海王星（地球から約 70 万単位）でも f32 の桁落ちが絵に出ない。
//   前後は遠い順に塗る（球どうしは重ならない＝深度は要らない）。地球は engine の球が描く＝その順番で「穴」（透明）を塗る＝地球の向こうの天体は隠れ、手前の月は地球に重なる。
// 受け持ち：本当の見かけの半径が 2D の点の下駄を越えた天体だけ（solar-common.ts の solid3D）＝小さい間は main の 2D の絵（solarsky.ts）が点で出す。
import { BODIES, SATELLITES, byId, satById, bodyPos, satPos, orientation } from "@ortho-earth/ephem";
import { gmstAt } from "@ortho-earth/ephem/sun";
import { eclToWorld, eclDirToWorld, KM_PER_UNIT, AU_UNIT, solid3D, sunCorePx, solarFade } from "./solar-common.ts";
import type { V3 } from "./solar-common.ts";
import type { OverlayHost, OverlayModule, OverlayApi, CameraPose, CameraState, OverlaySize } from "../types/overlay.ts";

// 表面の絵（パッケージ同梱＝バンドラが資産として出す・初めて見える大きさになった時に取りに行く）。ephem の台帳の名前は .jpg のまま＝置き場の実体は WebP（/solar/ と同じ）
const TEX: Record<string, string> = {
	sun: new URL("../assets/solar/2k_sun.webp", import.meta.url).href,
	mercury: new URL("../assets/solar/2k_mercury.webp", import.meta.url).href,
	venus: new URL("../assets/solar/2k_venus_atmosphere.webp", import.meta.url).href,
	moon: new URL("../assets/solar/2k_moon.webp", import.meta.url).href,
	mars: new URL("../assets/solar/2k_mars.webp", import.meta.url).href,
	jupiter: new URL("../assets/solar/2k_jupiter.webp", import.meta.url).href,
	saturn: new URL("../assets/solar/2k_saturn.webp", import.meta.url).href,
	uranus: new URL("../assets/solar/2k_uranus.webp", import.meta.url).href,
	neptune: new URL("../assets/solar/2k_neptune.webp", import.meta.url).href,
	pluto: new URL("../assets/solar/2k_pluto.webp", import.meta.url).href,
};
const RING_TEX = new URL("../assets/solar/2k_saturn_ring_alpha.png", import.meta.url).href;
// GPUBufferUsage／GPUTextureUsage／GPUShaderStage の値（worker で定数の大域が無い環境でも同じに・columnar/draw-gpu.ts と同じ）
const BU = { UNIFORM: 0x40, COPY_DST: 0x08 };
const TU = { TEXTURE_BINDING: 0x04, RENDER_ATTACHMENT: 0x10, COPY_DST: 0x02 };
const SS = { VERTEX: 1, FRAGMENT: 2 };
const TEX_PX = 3;   // 見かけの半径（CSS px）がこれを越えたら絵を取りに行く（太陽は 8 px＝暈に埋もれる間は取らない）

// 影を落とし合う組：受ける側 → 遮る側（親⇄その衛星・地球⇄月）。月食の本影だけ赤銅色が残る（地球の大気が曲げた夕焼けの光）
const OCCLUDERS: Record<string, string[]> = { moon: ["earth"] };
for (const s of SATELLITES) { (OCCLUDERS[s.parent] ||= []).push(s.id); OCCLUDERS[s.id] = [s.parent]; }
const UMBRA: Record<string, number[]> = { moon: [0.30, 0.09, 0.04] };
const MAX_OCC = 4;

const WGSL = /* wgsl */`
struct Frame { A: vec4f, B: vec4f, C: vec4f };   // 視線＝A + ndc.x·B + ndc.y·C（目から遠平面の点へ・β 空間）
struct Body {
	c: vec4f,              // xyz＝天体の中心−目（β 空間）・w＝半径
	m0: vec4f, m1: vec4f, m2: vec4f,   // 体固定→世界の回転の列（x＝本初子午線・z＝北極）
	sun: vec4f,            // xyz＝ここから見た太陽の向き・w＝太陽の視半径（rad）
	ringN: vec4f,          // xyz＝環の面の法線・w＝環あり
	ringR: vec4f,          // x＝内縁・y＝外縁（半径比）・z＝環の明るさ
	occ: array<vec4f, 4>,  // 遮る球（xyz＝この天体の中心から・w＝半径。単位＝この天体の半径）
	umbra: vec4f,          // rgb＝本影に残る色・w＝遮る球の数
	bounds: vec4f,         // 画面の四角（ndc の xmin, ymin, xmax, ymax）
	flags: vec4f,          // x＝自ら光る（太陽）・y＝穴（地球）・z＝絵の mip の段・w＝濃さ
};
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> b: Body;
@group(1) @binding(1) var tex: texture_2d<f32>;
@group(1) @binding(2) var ringTex: texture_2d<f32>;
@group(1) @binding(3) var samp: sampler;
struct VOut { @builtin(position) pos: vec4f, @location(0) ndc: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VOut {
	let k = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(0, 1), vec2f(0, 1), vec2f(1, 0), vec2f(1, 1))[vi];
	let p = mix(b.bounds.xy, b.bounds.zw, k);
	var o: VOut; o.pos = vec4f(p, 0.0, 1.0); o.ndc = p; return o;
}
const PI = 3.14159265358979;
fn ringAt(r: f32) -> vec4f { return textureSampleLevel(ringTex, samp, vec2f((r - b.ringR.x) / (b.ringR.y - b.ringR.x), 0.5), 0.0); }
@fragment fn fs(in: VOut) -> @location(0) vec4f {
	let d = normalize(F.A.xyz + in.ndc.x * F.B.xyz + in.ndc.y * F.C.xyz);
	let o = -b.c.xyz / b.c.w;                     // 目（この天体の中心から・半径単位）
	// 遠い天体（目まで半径の 1 万倍）で bq² − |o|² の引き算は f32 の桁落ち＝縁が毎コマ震える（Kenji 2026-12-22「ブルブル震える」）。
	// 視線に垂直な成分 pr から h を出す＝桁落ちしない。地表の点も pr から作る
	let bq = dot(o, d);
	let pr = o - bq * d;
	let h = 1.0 - dot(pr, pr);
	var ts = -1.0;
	var sq = 0.0;
	if (h >= 0.0) { sq = sqrt(h); ts = -bq - sq; }
	if (b.flags.y > 0.5) {                        // 地球＝穴（engine の球が見える）
		if (ts > 0.0) { return vec4f(0.0); }
		discard;
	}
	var col = vec4f(0.0);
	if (ts > 0.0) {
		let p = pr - sq * d;                      // 地表の点＝法線（世界の向き）＝o + ts·d を桁落ちなく
		let q = vec3f(dot(b.m0.xyz, p), dot(b.m1.xyz, p), dot(b.m2.xyz, p));   // 体固定
		let uv = vec2f((atan2(q.y, q.x) + PI) / (2.0 * PI), (0.5 * PI - asin(clamp(q.z, -1.0, 1.0))) / PI);
		let t = textureSampleLevel(tex, samp, uv, b.flags.z);
		let s = b.sun.xyz;
		let dl = dot(p, s);
		// 食：地表の点から見て、太陽の円盤が遮る球の円盤にどれだけ隠れるか（小角近似・/solar/ と同式）
		var shade = 0.0;
		let n = i32(b.umbra.w);
		for (var i = 0; i < 4; i++) {
			if (i >= n) { break; }
			let qo = b.occ[i].xyz - p;
			let along = dot(qo, s);
			if (along <= 0.0) { continue; }
			let sep = length(qo - along * s) / along;
			let ro = b.occ[i].w / along;
			let f = (1.0 - smoothstep(abs(ro - b.sun.w), ro + b.sun.w, sep)) * min(1.0, (ro * ro) / (b.sun.w * b.sun.w));
			shade = max(shade, f);
		}
		// 環の影：地表の点から太陽へ向かう線が環の面を貫く所が帯の中なら、環の濃さぶん暗い
		if (b.ringN.w > 0.5) {
			let dn = dot(s, b.ringN.xyz);
			if (abs(dn) > 1e-4) {
				let k = -dot(p, b.ringN.xyz) / dn;
				if (k > 0.0) {
					let r = length(p + k * s);
					if (r > b.ringR.x && r < b.ringR.y) { shade = max(shade, 0.85 * ringAt(r).a); }
				}
			}
		}
		let direct = clamp(dl * 1.1, 0.0, 1.0) * 0.94;
		let l = mix(direct * (1.0 - shade) + 0.05, 1.0, b.flags.x);
		col = vec4f(t.rgb * l + t.rgb * b.umbra.rgb * (direct * shade), 1.0);
	}
	// 環（平らな帯）：手前にあれば本体に重なり、奥なら本体に隠れる。本体の影が環に落ちる
	if (b.ringN.w > 0.5) {
		let dn = dot(d, b.ringN.xyz);
		if (abs(dn) > 1e-6) {
			let tr = -dot(o, b.ringN.xyz) / dn;
			if (tr > 0.0 && (ts < 0.0 || tr < ts)) {
				let qr = o + tr * d;
				let r = length(qr);
				if (r > b.ringR.x && r < b.ringR.y) {
					let c = ringAt(r);
					let along = dot(qr, b.sun.xyz);
					var sh = 0.0;
					if (along < 0.0) { sh = 1.0 - smoothstep(0.97, 1.03, length(qr - along * b.sun.xyz)); }
					let rc = c.rgb * b.ringR.z * (1.0 - 0.93 * sh);
					col = vec4f(rc * c.a + col.rgb * (1.0 - c.a), c.a + col.a * (1.0 - c.a));
				}
			}
		}
	}
	if (col.a <= 0.0) { discard; }
	return col * b.flags.w;   // premultiplied
}`;

interface Slot { id: string; R: number; tex: GPUTexture; texW: number; asked: boolean; ubuf: GPUBuffer; bg: GPUBindGroup | null }

export function create(): OverlayModule {
	let device: GPUDevice | null = null, ctx: GPUCanvasContext | null = null, host: OverlayHost | null = null;
	let pipe: GPURenderPipeline | null = null, holePipe: GPURenderPipeline | null = null, frameBuf: GPUBuffer | null = null, frameBG: GPUBindGroup | null = null;
	let sampler: GPUSampler | null = null, ringTex: GPUTexture | null = null, layout1: GPUBindGroupLayout | null = null;
	const slots = new Map<string, Slot>();
	let focus: string | null = null, on = false, drewLast = false, dead = false;
	const U = new Float32Array(56);   // Body（14 vec4）

	const solidTex = (rgb: number[]): GPUTexture => {
		const t = device!.createTexture({ size: [1, 1], format: "rgba8unorm", usage: TU.TEXTURE_BINDING | TU.COPY_DST });
		device!.queue.writeTexture({ texture: t }, new Uint8Array([rgb[0] * 255, rgb[1] * 255, rgb[2] * 255, 255]), { bytesPerRow: 4 }, [1, 1]);
		return t;
	};
	// 絵を mip つきで（段ごとに createImageBitmap で縮めて写す＝WebGPU は mip を自動では作らない）
	async function loadTex(url: string): Promise<GPUTexture | null> {
		try {
			const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const img = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none" });
			if (!device) return null;
			const levels = Math.floor(Math.log2(Math.max(img.width, img.height))) + 1;
			const t = device.createTexture({ size: [img.width, img.height], format: "rgba8unorm", mipLevelCount: levels,
				usage: TU.TEXTURE_BINDING | TU.COPY_DST });
			for (let l = 0; l < levels; l++) {
				const w = Math.max(1, img.width >> l), h = Math.max(1, img.height >> l);
				// 画素は 2D の canvas で取り出して writeTexture（copyExternalImageToTexture は GPU 間の受け渡しで落ちる環境がある＝SwiftShader）
				const cv = new OffscreenCanvas(w, h), c2 = cv.getContext("2d", { willReadFrequently: true })!;
				c2.imageSmoothingQuality = "high";
				c2.drawImage(img, 0, 0, w, h);
				device.queue.writeTexture({ texture: t, mipLevel: l }, c2.getImageData(0, 0, w, h).data, { bytesPerRow: w * 4 }, [w, h]);
			}
			img.close();
			return t;
		} catch (e) { console.warn("[solar] texture failed", url, (e as Error)?.message); return null; }
	}
	const bindFor = (s: Slot): GPUBindGroup => device!.createBindGroup({ layout: layout1!, entries: [
		{ binding: 0, resource: { buffer: s.ubuf } }, { binding: 1, resource: s.tex.createView() },
		{ binding: 2, resource: ringTex!.createView() }, { binding: 3, resource: sampler! }] });
	function slotOf(id: string): Slot {
		let s = slots.get(id);
		if (s) return s;
		const B = byId[id] ?? satById[id];
		s = { id, R: id === "earth" ? 1 : B.radiusKm / KM_PER_UNIT, tex: solidTex(B?.color ?? [0.5, 0.5, 0.5]), texW: 1, asked: false,
			ubuf: device!.createBuffer({ size: 256, usage: BU.UNIFORM | BU.COPY_DST }), bg: null };
		s.bg = bindFor(s);
		slots.set(id, s);
		return s;
	}

	function init(canvas: OffscreenCanvas, _opts: object, h: OverlayHost): unknown {
		host = h;
		device = h.gpuDevice?.() ?? null;
		if (!device) { h.stage?.("failed", { error: "solarbodies needs the WebGPU backend" }); dead = true; return null; }
		ctx = canvas.getContext("webgpu") as GPUCanvasContext;
		const format = (navigator as unknown as { gpu: GPU }).gpu.getPreferredCanvasFormat();
		ctx.configure({ device, format, alphaMode: "premultiplied" });
		const mod = device.createShaderModule({ code: WGSL, label: "solarbodies" });
		const layout0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.FRAGMENT, buffer: {} }] });
		layout1 = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: SS.VERTEX | SS.FRAGMENT, buffer: {} },
			{ binding: 1, visibility: SS.FRAGMENT, texture: {} },
			{ binding: 2, visibility: SS.FRAGMENT, texture: {} },
			{ binding: 3, visibility: SS.FRAGMENT, sampler: {} }] });
		const layout = device.createPipelineLayout({ bindGroupLayouts: [layout0, layout1] });
		const blend: GPUBlendState = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
		pipe = device.createRenderPipeline({ layout, vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fs", targets: [{ format, blend }] }, primitive: { topology: "triangle-list" } });
		holePipe = device.createRenderPipeline({ layout, vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fs", targets: [{ format }] }, primitive: { topology: "triangle-list" } });   // 混ぜずに透明を書く
		frameBuf = device.createBuffer({ size: 48, usage: BU.UNIFORM | BU.COPY_DST });
		frameBG = device.createBindGroup({ layout: layout0, entries: [{ binding: 0, resource: { buffer: frameBuf } }] });
		sampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "clamp-to-edge" });
		ringTex = solidTex([0.8, 0.75, 0.65]);
		loadTex(RING_TEX).then(t => { if (t && device) { ringTex = t; for (const s of slots.values()) s.bg = bindFor(s); host?.requestDraw(); } });
		h.stage?.("gpu-ready");
		return null;
	}
	function message(m: unknown): void {
		const d = m as { on?: boolean; focus?: string | null };
		if (typeof d?.on === "boolean") on = d.on;
		if (d && "focus" in d) focus = d.focus ?? null;
		host?.requestDraw();
	}

	// 列優先 4×4（f64）で β 空間の点を clip へ
	const clipOf = (m: ArrayLike<number>, p: V3): number[] => [
		m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
		m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14], m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]];
	const unproj = (inv: ArrayLike<number>, x: number, y: number): V3 => { const c = clipOf(inv, [x, y, 1]); return [c[0] / c[3], c[1] / c[3], c[2] / c[3]]; };

	function frame(cam: CameraPose, st: CameraState, size: OverlaySize, api: OverlayApi): unknown {
		if (dead || !device || !ctx || !pipe) return false;
		const fade = solarFade(cam.zoom, !!focus);
		const want = on && fade > 0 && !!st.invMvp;
		if (!want) {
			if (drewLast) { clear(); drewLast = false; }
			return false;
		}
		const dpr = cam.dpr || 1, inv = st.invMvp!, E = st.eye;
		// 視線の基底：遠平面の点は ndc に対して一次＝d(ndc) = P(x,y) − 目 = A + x·B + y·C
		const P00 = unproj(inv, 0, 0), P10 = unproj(inv, 1, 0), P01 = unproj(inv, 0, 1);
		const A = [P00[0] - E[0], P00[1] - E[1], P00[2] - E[2]], Bv = [P10[0] - P00[0], P10[1] - P00[1], P10[2] - P00[2]], Cv = [P01[0] - P00[0], P01[1] - P00[1], P01[2] - P00[2]];
		const sc = 1 / Math.hypot(A[0], A[1], A[2]);
		device.queue.writeBuffer(frameBuf!, 0, new Float32Array([A[0] * sc, A[1] * sc, A[2] * sc, 0, Bv[0] * sc, Bv[1] * sc, Bv[2] * sc, 0, Cv[0] * sc, Cv[1] * sc, Cv[2] * sc, 0]));

		const now = cam.spaceTime ?? (api.time || Date.now()), date = new Date(now);   // 注視中はカメラが的を出した時刻（画面側と同じ）   // 共通の時計（#42）
		const g = gmstAt(now), cg = Math.cos(g), sg = Math.sin(g);
		const pE = bodyPos("earth", date);
		const helio = new Map<string, number[]>();
		const hp = (id: string): number[] => { let p = helio.get(id); if (!p) { p = satById[id] ? satPos(id, date) : bodyPos(id, date); helio.set(id, p); } return p; };
		const world = (id: string): V3 => id === "earth" ? [0, 0, 0] : eclToWorld([hp(id)[0] - pE[0], hp(id)[1] - pE[1], hp(id)[2] - pE[2]], cg, sg);
		// 地球の見かけの半径（2D の受け持ちの判定と同じ）
		const e0 = clipOf(st.mvp, [0, 0, 0]), globePx = e0[3] > 0 ? st.focal / e0[3] : 0;
		const sunCore = sunCorePx(cam.zoom, dpr);
		type Item = { id: string; c: V3; dist: number; R: number; trueR: number };
		const items: Item[] = [];
		const ids = [...BODIES.map(b => b.id), ...SATELLITES.map(s => s.id)];
		for (const id of ids) {
			const R = id === "earth" ? 1 : (byId[id] ?? satById[id]).radiusKm / KM_PER_UNIT;
			const w = world(id), c = [w[0] - E[0], w[1] - E[1], w[2] - E[2]], dist = Math.hypot(c[0], c[1], c[2]);
			const cl = clipOf(st.mvp, w), trueR = cl[3] > 0 ? R * st.focal / cl[3] : (dist < R * 50 ? Infinity : 0);
			if (id !== "earth" && !(solid3D(id, trueR, dpr, globePx, sunCore) || (satById[id] && trueR >= 2.5 * dpr))) continue;
			if (id === "earth" && !(globePx > 0.5)) continue;
			items.push({ id, c, dist, R, trueR });
		}
		const anySolid = items.some(i => i.id !== "earth");
		if (!anySolid) { if (drewLast) { clear(); drewLast = false; } return false; }
		items.sort((a, b) => b.dist - a.dist);
		const enc = device.createCommandEncoder({ label: "solarbodies" });
		const pass = enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] });
		pass.setBindGroup(0, frameBG!);
		const sunR = byId.sun.radiusKm / KM_PER_UNIT;   // 太陽の半径（単位＝地球半径）
		for (const it of items) {
			const s = slotOf(it.id);
			const B = byId[it.id] ?? satById[it.id];
			const ring = byId[it.id]?.ring ?? null;
			// 画面の四角＝球（環込み）を囲む立方体の 8 隅を写した範囲。目の後ろに回る隅がある＝画面いっぱい
			const ext = it.R * (ring ? ring.outer : 1) * 1.02, wc = [it.c[0] + E[0], it.c[1] + E[1], it.c[2] + E[2]];
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, full = false;
			for (let k = 0; k < 8 && !full; k++) {
				const q = clipOf(st.mvp, [wc[0] + (k & 1 ? ext : -ext), wc[1] + (k & 2 ? ext : -ext), wc[2] + (k & 4 ? ext : -ext)]);
				if (q[3] <= 1e-9) { full = true; break; }
				const x = q[0] / q[3], y = q[1] / q[3];
				x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
			}
			if (full) { x0 = -1; y0 = -1; x1 = 1; y1 = 1; }
			x0 = Math.max(-1, x0); y0 = Math.max(-1, y0); x1 = Math.min(1, x1); y1 = Math.min(1, y1);
			if (x0 >= x1 || y0 >= y1) continue;
			U.fill(0);
			U.set([it.c[0], it.c[1], it.c[2], it.R], 0);
			if (it.id !== "earth") {
				// 絵：見える大きさ（CSS px）になったら取りに行く
				if (!s.asked && TEX[it.id] && it.trueR / dpr > (it.id === "sun" ? 8 : TEX_PX)) {
					s.asked = true;
					loadTex(TEX[it.id]).then(t => { if (t && device) { s.tex.destroy(); s.tex = t; s.texW = t.width; s.bg = bindFor(s); host?.requestDraw(); } });
				}
				// 向き：体固定→黄道（IAU）→世界（黄道→赤道→GMST＝eclToWorld と同じ回転）
				const M = orientation(it.id, date);
				for (let j = 0; j < 3; j++) {
					const col = eclDirToWorld([M[0][j], M[1][j], M[2][j]], cg, sg);
					U.set([col[0], col[1], col[2], 0], 4 + j * 4);
				}
				const ph = hp(it.id), pl = Math.hypot(ph[0], ph[1], ph[2]);
				const sd = it.id === "sun" ? [0, 0, 1] : eclDirToWorld([-ph[0] / pl, -ph[1] / pl, -ph[2] / pl], cg, sg);
				U.set([sd[0], sd[1], sd[2], it.id === "sun" ? 0.01 : sunR / (pl * AU_UNIT)], 16);
				if (ring) U.set([U[12], U[13], U[14], 1], 20), U.set([ring.inner, ring.outer, 0.35 + 0.65 * Math.abs(U[12] * sd[0] + U[13] * sd[1] + U[14] * sd[2]), 0], 24);
				// 食：遮る球（太陽の側にいて太陽の向きに近い順に 4 つ）
				let occ = it.id === "sun" ? [] : (OCCLUDERS[it.id] || []);
				const mine = world(it.id);
				if (occ.length > MAX_OCC) occ = occ.map((oid): [string, number] => { const q = world(oid), r = [q[0] - mine[0], q[1] - mine[1], q[2] - mine[2]], ql = Math.hypot(r[0], r[1], r[2]); return [oid, (r[0] * sd[0] + r[1] * sd[1] + r[2] * sd[2]) / ql]; })
					.filter(o => o[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, MAX_OCC).map(o => o[0]);
				let n = 0;
				for (const oid of occ) {
					const q = world(oid), oR = oid === "earth" ? 1 : (byId[oid] ?? satById[oid]).radiusKm / KM_PER_UNIT;
					U.set([(q[0] - mine[0]) / it.R, (q[1] - mine[1]) / it.R, (q[2] - mine[2]) / it.R, oR / it.R], 28 + n * 4); n++;
				}
				const um = UMBRA[it.id] || [0, 0, 0];
				U.set([um[0], um[1], um[2], n], 44);
				const lod = Math.max(0, Math.log2(Math.max(1, s.texW) / (2 * Math.PI * Math.max(1, it.trueR))));
				U.set([B && (B as { emissive?: boolean }).emissive ? 1 : 0, 0, lod, fade], 52);
			} else U.set([0, 1, 0, 1], 52);
			U.set([x0, y0, x1, y1], 48);
			device.queue.writeBuffer(s.ubuf, 0, U);
			pass.setPipeline(it.id === "earth" ? holePipe! : pipe);
			pass.setBindGroup(1, s.bg!);
			pass.draw(6);
		}
		pass.end();
		device.queue.submit([enc.finish()]);
		drewLast = true;
		return false;
	}
	function clear(): void {
		if (!device || !ctx) return;
		const enc = device.createCommandEncoder();
		enc.beginRenderPass({ colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] }).end();
		device.queue.submit([enc.finish()]);
	}
	function destroy(): void {
		for (const s of slots.values()) { s.tex.destroy(); s.ubuf.destroy(); }
		slots.clear(); frameBuf?.destroy(); ringTex?.destroy();
		try { ctx?.unconfigure(); } catch { /* 既に外れている */ }
		device = null; ctx = null; dead = true;
	}
	return { init, message, frame, destroy };
}
