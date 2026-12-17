// draw-gpu.ts ── 列チャンク層の描画の WebGPU 版（2026-12-17・Kenji「WebGPU で！」「V3 の役に立ちます」）。
// draw-gl.ts（WebGL2）と同じ契約・同じメッセージ・同じ見た目：init(canvas, opts, host) / message(data) / frame(cam, camState, size, api) / destroy()
// 本体が WebGPU の時（V3）に render worker がこちらを選ぶ（BUILTIN_OVERLAYS の "columnar"）。本体の GPUDevice を共有する（host.gpuDevice()）＝
//   深度（#47）は本体の詰めた深度テクスチャ（rgba8unorm・行は下から）をコピーなしで引く（api.depth.gpuTexture(device)）。
// 描き方は draw-gl.ts と同じ：面＝三角形・線と面の輪郭＝辺ごとのインスタンス四角形（正方キャップ）・点＝インスタンス四角形の円（WebGPU に点の大きさは無い）。
//   地平の向こう＝原点相対の接平面の判定（u.org.w＝dot(O, E−O) は CPU の f64）・ドレープ＝頂点の標高（m）を属性に持ち u.eye.w（1m あたりの持ち上げ）で持ち上げる。
//   clip の z＝GL の [−w, w] を WebGPU の [0, w] へ（(z + w) / 2）。深度バッファは使わない（GL 版と同じ）。
import type { CameraPose, CameraState, OverlayApi, OverlayHost, OverlaySize } from "../types/overlay.ts";
import type { ChunkLevel, ColumnarChunk } from "./chunk.ts";

interface ColumnarOpts { perf?: boolean; drape?: boolean; depth?: boolean; rAx?: number }
interface Elev { cpu: Float32Array<ArrayBuffer>; gb: GPUBuffer; pos: Float32Array; at: number; done: number; n: number; z?: number }
interface GLines { pos: GPUBuffer; feat: GPUBuffer; nSeg: number; elev: Elev }
interface GFills { pos: GPUBuffer; feat: GPUBuffer; index: GPUBuffer; count: number; elev: Elev }
interface GLevel { zoom: number; lines: GLines | null; fills: GFills | null }
interface GPoints { pos: GPUBuffer; feat: GPUBuffer; n: number; elev: Elev }
interface GChunk { origin: number[]; n: number; tab: GPUBuffer; bg: GPUBindGroup; points: GPoints | null; levels: GLevel[]; bufs: GPUBuffer[] }
interface ChunkMsg { type: "chunk"; g: number; chunk: ColumnarChunk; table: Uint32Array }
type Msg =
	| ChunkMsg
	| { type: "table"; g: number; table: Uint32Array }
	| { type: "levels"; g: number; levels: ChunkLevel[] }
	| { type: "remove"; g: number } | { type: "vis"; on: unknown } | { type: "clear" } | { type: "perf"; on: unknown }
	| { type: "probe"; id: unknown };

// GPUBufferUsage／GPUTextureUsage／GPUShaderStage の値（worker で定数の大域が無い環境でも同じに）
const BU = { VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, STORAGE: 0x80, COPY_DST: 0x08, MAP_READ: 0x01 };
const TU = { TEXTURE_BINDING: 0x04, RENDER_ATTACHMENT: 0x10, COPY_DST: 0x02, COPY_SRC: 0x01 };
const SS = { VERTEX: 1, FRAGMENT: 2 };
const U_STRIDE = 256, U_SIZE = 128;   // 1 チャンクの uniform（mvp 64・org 16・eye 16・view 16・dp 16）＝動的 offset は 256 の倍数

export const COLUMNAR_WGSL = /* wgsl */`
struct U { mvp: mat4x4f, org: vec4f, eye: vec4f, view: vec4f, dp: vec4f };
// org＝(原点 O, dot(O, E−O))・eye＝(E−O, 1m あたりの持ち上げ)・view＝(幅, 高さ, dpr, 深度あり)・dp＝(logCoef, 許し, 深度の幅, 深度の高さ)
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var depthTex: texture_2d<f32>;
@group(1) @binding(0) var<storage, read> tab: array<vec4u>;
fn unpack(c: u32) -> vec4f { return vec4f(f32((c >> 24u) & 255u), f32((c >> 16u) & 255u), f32((c >> 8u) & 255u), f32(c & 255u)) / 255.0; }
fn lifted(p: vec3f, e: f32) -> vec3f { if (u.eye.w == 0.0) { return p; } return p + normalize(p + u.org.xyz) * (e * u.eye.w); }
fn behind(p: vec3f) -> bool { return u.org.w + dot(p, u.eye.xyz - p) - dot(u.org.xyz, p) <= 0.0; }
fn toClip(c: vec4f) -> vec4f { return vec4f(c.x, c.y, (c.z + c.w) * 0.5, c.w); }
fn log2p1(w: f32) -> f32 { if (w < 0.1) { return (w * (1.0 - w * (0.5 - w * (0.33333334 - w * (0.25 - w * (0.2 - w * (0.16666667 - w * 0.14285715))))))) * 1.4426950; } return log2(1.0 + w); }
fn occluded(fc: vec2f, w: f32) -> bool {
	if (u.view.w < 0.5) { return false; }
	let uv = vec2f(fc.x / u.view.x, 1.0 - fc.y / u.view.y);   // 深度の行は下から
	let sz = vec2i(u.dp.zw);
	let tx = clamp(vec2i(floor(uv * u.dp.zw)), vec2i(0), sz - vec2i(1));
	let c = floor(textureLoad(depthTex, tx, 0).rgb * 255.0 + 0.5);
	let s = dot(c, vec3f(65536.0, 256.0, 1.0)) / 16777215.0;
	return s < 1.0 && 0.5 * log2p1(max(w, 1e-30)) * u.dp.x > s + u.dp.y;
}
const OFF = vec4f(2.0, 2.0, 2.0, 1.0);
struct VOut { @builtin(position) pos: vec4f, @location(0) col: vec4f, @location(1) rel: vec3f, @location(2) w: f32, @location(3) q: vec3f };
fn none() -> VOut { var o: VOut; o.pos = OFF; o.col = vec4f(0.0); o.rel = vec3f(0.0); o.w = 1.0; o.q = vec3f(0.0); return o; }

@vertex fn vsFill(@location(0) p: vec3f, @location(1) f: u32, @location(2) e: f32) -> VOut {
	let r = tab[f]; let col = unpack(r.x);
	if ((r.z & 1u) == 0u || col.a <= 0.0) { return none(); }
	var o = none(); let c = u.mvp * vec4f(lifted(p, e), 1.0);
	o.pos = toClip(c); o.col = col; o.rel = p; o.w = c.w; return o;
}
@vertex fn vsLine(@builtin(vertex_index) id: u32, @location(0) p0: vec3f, @location(1) p1: vec3f, @location(2) fe: u32, @location(3) e0: f32, @location(4) e1: f32) -> VOut {
	let f = fe & 0x7fffffffu; let r = tab[f]; var col = unpack(r.y);
	let w = f32((r.z >> 24u) | (((r.z >> 16u) & 255u) << 8u)) / 8.0 * u.view.z;   // 線幅 u16（1/8 px）
	if ((fe & 0x80000000u) != 0u || (r.z & 1u) == 0u || col.a <= 0.0 || w <= 0.0) { return none(); }
	let c0 = u.mvp * vec4f(lifted(p0, e0), 1.0); let c1 = u.mvp * vec4f(lifted(p1, e1), 1.0);
	if (c0.w <= 0.0 || c1.w <= 0.0) { return none(); }
	let vp = u.view.xy;
	let s0 = c0.xy / c0.w * 0.5 * vp; let s1 = c1.xy / c1.w * 0.5 * vp;
	let d = s1 - s0; let L = length(d); let dir = select(vec2f(1.0, 0.0), d / L, L > 0.0); let nrm = vec2f(-dir.y, dir.x);
	let at1 = (id >> 1u) == 1u; let side = f32(i32(id & 1u) * 2 - 1);
	let wp = max(w, 1.0); col.a *= min(w, 1.0);   // 1 px 未満は 1 px で薄く
	let c = select(c0, c1, at1); let s = select(s0, s1, at1);
	let off = nrm * side * wp * 0.5 + dir * select(-1.0, 1.0, at1) * wp * 0.5;   // 正方キャップ
	let sp = s + off;
	var o = none(); o.pos = toClip(vec4f(sp / (0.5 * vp) * c.w, c.z, c.w)); o.col = col; o.rel = select(p0, p1, at1); o.w = c.w; return o;
}
@fragment fn fsSurf(i: VOut) -> @location(0) vec4f {
	if (i.col.a <= 0.0 || behind(i.rel)) { discard; }
	if (occluded(i.pos.xy, i.w)) { discard; }
	return vec4f(i.col.rgb * i.col.a, i.col.a);
}
@vertex fn vsPoint(@builtin(vertex_index) id: u32, @location(0) p: vec3f, @location(1) f: u32, @location(2) e: f32) -> VOut {
	let r = tab[f]; let col = unpack(r.y); let rad = f32((r.z >> 8u) & 255u) / 4.0 * u.view.z;
	if ((r.z & 1u) == 0u || col.a <= 0.0 || rad <= 0.0 || behind(p)) { return none(); }
	let c = u.mvp * vec4f(lifted(p, e), 1.0);
	if (c.w <= 0.0) { return none(); }
	let k = vec2f(f32(id & 1u) * 2.0 - 1.0, f32((id >> 1u) & 1u) * 2.0 - 1.0) * (rad + 1.0);   // 四角の隅（px）
	var o = none(); o.pos = toClip(vec4f(c.xy + k / (0.5 * u.view.xy) * c.w, c.z, c.w)); o.col = col; o.w = c.w; o.q = vec3f(k, rad); return o;
}
@fragment fn fsPoint(i: VOut) -> @location(0) vec4f {
	let cov = clamp(i.q.z + 0.5 - length(i.q.xy), 0.0, 1.0);
	if (cov <= 0.0 || i.col.a <= 0.0) { discard; }
	if (occluded(i.pos.xy, i.w)) { discard; }
	let a = i.col.a * cov;
	return vec4f(i.col.rgb * a, a);
}`;

export function create() {
	let device: GPUDevice = null!, ctx: GPUCanvasContext = null!, canvas: OffscreenCanvas = null!, host: OverlayHost | null = null, format: GPUTextureFormat = "bgra8unorm";
	let pFill: GPURenderPipeline, pLine: GPURenderPipeline, pPoint: GPURenderPipeline, bgl0: GPUBindGroupLayout, bgl1: GPUBindGroupLayout;
	let ubuf: GPUBuffer | null = null, uCap = 0, bg0: GPUBindGroup | null = null, bg0Tex: GPUTexture | null = null, dummyTex: GPUTexture | null = null;
	let msaa: GPUTexture | null = null, msaaW = 0, msaaH = 0;
	const probes: unknown[] = [];   // 検定用の画素の取り寄せ（次の frame の後で読む・draw-gl.ts と同じ形＝premultiplied RGBA・下の行から）
	let lost = false;
	let visible = true, perf = false, pfN = 0, pfMs = 0, drape = true, wantDepth = true, rAx = 1;
	const chunks = new Map<number, GChunk>();
	const R2D = 180 / Math.PI, RESAMPLE_PER_FRAME = 60_000, RESAMPLE_EVERY_MS = 2000, SAMPLES = 4, DEPTH_EPS = 2e-6;

	function init(cv: OffscreenCanvas, opts: ColumnarOpts = {}, h: OverlayHost | null = null) {
		host = h; canvas = cv;
		const dev = h?.gpuDevice?.() ?? null;
		if (!dev) throw new Error("columnar (WebGPU): the globe is not drawn with WebGPU (no shared GPUDevice)");
		device = dev; lost = false;
		// 共有の device が失われたら（本体は立て直しで作り直す）この層は以後何もしない・errors に上げる
		dev.lost.then(info => { lost = true; host?.post?.({ type: "error", where: "device", error: "GPU device lost: " + String(info?.message || info?.reason || "") }); });
		ctx = cv.getContext("webgpu") as GPUCanvasContext;
		if (!ctx) throw new Error("columnar (WebGPU): no webgpu context on the overlay canvas");
		format = (navigator as unknown as { gpu: GPU }).gpu.getPreferredCanvasFormat();
		ctx.configure({ device, format, alphaMode: "premultiplied", usage: TU.RENDER_ATTACHMENT | TU.COPY_SRC });   // COPY_SRC＝検定の画素の取り寄せ（probe）
		drape = opts.drape !== false; wantDepth = opts.depth !== false; rAx = opts.rAx || 1; perf = !!opts.perf;
		const mod = device.createShaderModule({ code: COLUMNAR_WGSL, label: "columnar" });
		bgl0 = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: SS.VERTEX | SS.FRAGMENT, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: U_SIZE } },
			{ binding: 1, visibility: SS.FRAGMENT, texture: { sampleType: "unfilterable-float" } }] });
		bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: SS.VERTEX, buffer: { type: "read-only-storage" } }] });
		const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
		const blend: GPUBlendState = { color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } };
		const target = [{ format, blend }];
		const ms = { count: SAMPLES };
		const f32x3 = (loc: number, step: GPUVertexStepMode = "vertex"): GPUVertexBufferLayout => ({ arrayStride: 12, stepMode: step, attributes: [{ shaderLocation: loc, offset: 0, format: "float32x3" }] });
		const u32x1 = (loc: number, step: GPUVertexStepMode = "vertex"): GPUVertexBufferLayout => ({ arrayStride: 4, stepMode: step, attributes: [{ shaderLocation: loc, offset: 0, format: "uint32" }] });
		const f32x1 = (loc: number, step: GPUVertexStepMode = "vertex"): GPUVertexBufferLayout => ({ arrayStride: 4, stepMode: step, attributes: [{ shaderLocation: loc, offset: 0, format: "float32" }] });
		pFill = device.createRenderPipeline({ label: "columnar-fill", layout, vertex: { module: mod, entryPoint: "vsFill", buffers: [f32x3(0), u32x1(1), f32x1(2)] },
			fragment: { module: mod, entryPoint: "fsSurf", targets: target }, primitive: { topology: "triangle-list" }, multisample: ms });
		pLine = device.createRenderPipeline({ label: "columnar-line", layout, vertex: { module: mod, entryPoint: "vsLine", buffers: [f32x3(0, "instance"), f32x3(1, "instance"), u32x1(2, "instance"), f32x1(3, "instance"), f32x1(4, "instance")] },
			fragment: { module: mod, entryPoint: "fsSurf", targets: target }, primitive: { topology: "triangle-strip" }, multisample: ms });
		pPoint = device.createRenderPipeline({ label: "columnar-point", layout, vertex: { module: mod, entryPoint: "vsPoint", buffers: [f32x3(0, "instance"), u32x1(1, "instance"), f32x1(2, "instance")] },
			fragment: { module: mod, entryPoint: "fsPoint", targets: target }, primitive: { topology: "triangle-strip" }, multisample: ms });
		dummyTex = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: TU.TEXTURE_BINDING | TU.COPY_DST });
		return wantDepth ? { depth: true } : undefined;
	}
	const gbuf = (data: ArrayBufferView, usage: number): GPUBuffer => {
		const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
		const b = device.createBuffer({ size, usage: usage | BU.COPY_DST, mappedAtCreation: true });
		new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
		b.unmap();
		return b;
	};
	function tableBuf(u32: Uint32Array, n: number): GPUBuffer {
		const len = Math.max(4, n * 4), data = u32.length >= len ? u32.subarray(0, len) : (() => { const d = new Uint32Array(len); d.set(u32.subarray(0, Math.min(u32.length, len))); return d; })();
		return gbuf(data, BU.STORAGE);
	}
	const bindTab = (tab: GPUBuffer): GPUBindGroup => device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: tab } }] });
	function drop(C: GChunk | undefined) { if (!C) return; for (const b of C.bufs) b.destroy(); C.tab.destroy(); }
	const elevOf = (C: GChunk, nv: number, pos: Float32Array): Elev => { const cpu = new Float32Array(nv), gb = gbuf(cpu, BU.VERTEX); C.bufs.push(gb); return { cpu, gb, pos, at: 0, done: drape ? 0 : nv, n: nv }; };
	function uploadLevel(C: GChunk, L: ChunkLevel) {
		const lv: GLevel = { zoom: L.zoom, lines: null, fills: null };
		if (L.lines && L.lines.feat.length >= 2) {
			const nv = L.lines.feat.length, pos = gbuf(L.lines.pos, BU.VERTEX), feat = gbuf(L.lines.feat, BU.VERTEX);
			C.bufs.push(pos, feat);
			lv.lines = { pos, feat, nSeg: nv - 1, elev: elevOf(C, nv, L.lines.pos) };
		}
		if (L.fills && L.fills.index.length) {
			const nv = L.fills.pos.length / 3, pos = gbuf(L.fills.pos, BU.VERTEX), feat = gbuf(L.fills.feat, BU.VERTEX), index = gbuf(L.fills.index, BU.INDEX);
			C.bufs.push(pos, feat, index);
			lv.fills = { pos, feat, index, count: L.fills.index.length, elev: elevOf(C, nv, L.fills.pos) };
		}
		C.levels = C.levels.filter(x => x.zoom !== lv.zoom);
		C.levels.push(lv);
		C.levels.sort((a, b) => a.zoom - b.zoom);
	}
	function upload(d: ChunkMsg) {
		drop(chunks.get(d.g));
		const c = d.chunk, tab = tableBuf(d.table, c.n);
		const C: GChunk = { origin: c.origin, n: c.n, tab, bg: bindTab(tab), points: null, levels: [], bufs: [] };
		if (c.points && c.points.feat.length) {
			const nv = c.points.feat.length, pos = gbuf(c.points.pos, BU.VERTEX), feat = gbuf(c.points.feat, BU.VERTEX);
			C.bufs.push(pos, feat);
			C.points = { pos, feat, n: nv, elev: elevOf(C, nv, c.points.pos) };
		}
		for (const L of c.levels) uploadLevel(C, L);
		chunks.set(d.g, C);
	}
	function message(d: Msg) {
		if (!device || lost) return;
		const fail = (e: unknown) => { const m = String((e as Error)?.message || e); console.error("[columnar overlay webgpu]", d.type, m); host?.post?.({ type: "error", where: d.type, error: m }); };
		// WebGPU の検証・メモリーの失敗は投げずに後から届く＝この層の仕事だけを囲って拾い、層の errors へ上げる（2026-12-17・M1 で device を立て直した後に createBuffer が黙って失敗した）
		device.pushErrorScope("out-of-memory"); device.pushErrorScope("validation");
		try { message1(d); } catch (e) { fail(e); }
		const dv = device;
		dv.popErrorScope().then(e => { if (e) fail(e); }).catch(() => {});
		dv.popErrorScope().then(e => { if (e) fail(e); }).catch(() => {});
	}
	function message1(d: Msg) {
		if (d.type === "chunk") upload(d);
		else if (d.type === "table") { const C = chunks.get(d.g); if (C) { C.tab.destroy(); C.tab = tableBuf(d.table, C.n); C.bg = bindTab(C.tab); } }
		else if (d.type === "levels") { const C = chunks.get(d.g); if (C) for (const L of d.levels) uploadLevel(C, L); }
		else if (d.type === "remove") { drop(chunks.get(d.g)); chunks.delete(d.g); }
		else if (d.type === "vis") visible = !!d.on;
		else if (d.type === "clear") { chunks.forEach(drop); chunks.clear(); }
		else if (d.type === "perf") { perf = !!d.on; pfN = 0; pfMs = 0; }
		else if (d.type === "probe") { probes.push(d.id); host?.requestDraw?.(); }
	}
	const levelFor = (C: GChunk, z: number) => { for (const L of C.levels) if (L.zoom >= z) return L; return C.levels[C.levels.length - 1]; };
	// ドレープ＝標高の引き直し（draw-gl.ts と同じ・今の段だけ・1 フレーム 6 万頂点まで）
	function resample(api: OverlayApi, now: number, z: number) {
		if (!drape || !api?.terrainOn || !(api.liftScale > 0)) return false;
		let budget = RESAMPLE_PER_FRAME, more = false;
		const zi = Math.round(z);
		const work = (C: GChunk, E: Elev | null | undefined) => {
			if (!E || budget <= 0) return;
			if (E.done >= E.n && (E.z !== zi || now - E.at >= RESAMPLE_EVERY_MS)) { E.done = 0; E.z = zi; }
			if (E.done >= E.n) return;
			const O = C.origin, pos = E.pos, start = E.done, end = Math.min(E.n, start + budget);
			for (let i = start; i < end; i++) {
				const x = pos[i * 3] + O[0], y = pos[i * 3 + 1] + O[1], zz = pos[i * 3 + 2] + O[2];
				const lon = Math.atan2(zz, x) * R2D, beta = Math.atan2(y, Math.hypot(x, zz)), lat = (rAx === 1 ? beta : Math.atan(Math.tan(beta) / rAx)) * R2D;
				E.cpu[i] = api.elevM(lon, lat) || 0;
			}
			device.queue.writeBuffer(E.gb, start * 4, E.cpu, start, end - start);
			budget -= end - start; E.done = end;
			if (E.done >= E.n) E.at = now; else more = true;
		};
		for (const C of chunks.values()) { const L = levelFor(C, z); if (L) { work(C, L.fills?.elev); work(C, L.lines?.elev); } work(C, C.points?.elev); if (budget <= 0) { more = true; break; } }
		return more;
	}
	function frame(cam: CameraPose, s: CameraState, { w, h }: OverlaySize, api: OverlayApi) {
		if (!device || lost) return false;
		const t0 = perf ? performance.now() : 0;
		if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
		if (!msaa || msaaW !== w || msaaH !== h) { msaa?.destroy(); msaa = device.createTexture({ size: [w, h], format, sampleCount: SAMPLES, usage: TU.RENDER_ATTACHMENT }); msaaW = w; msaaH = h; }
		const enc = device.createCommandEncoder({ label: "columnar" });
		const cur = ctx.getCurrentTexture();
		const pass = enc.beginRenderPass({ colorAttachments: [{ view: msaa.createView(), resolveTarget: cur.createView(), loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "discard" }] });
		const live = visible && chunks.size > 0;
		let more = false;
		if (live) {
			const dpr = cam.dpr || 1, z = cam.zoom ?? 0, M = s.mvp, E = s.eye;
			const lift = drape && api?.terrainOn ? (api.liftScale || 0) : 0;
			more = resample(api, t0 || performance.now(), z);
			// 深度（#47）＝本体のテクスチャ（同じ device はコピーなし）
			const dep = wantDepth ? api?.depth ?? null : null;
			const dtex = dep ? dep.gpuTexture(device) : dummyTex!;
			// uniform（チャンクごとに 256 バイト）
			const list = [...chunks.values()];
			if (list.length > uCap || !ubuf) { ubuf?.destroy(); uCap = Math.max(16, list.length * 2); ubuf = device.createBuffer({ size: uCap * U_STRIDE, usage: BU.UNIFORM | BU.COPY_DST }); bg0 = null; }
			if (!bg0 || bg0Tex !== dtex) { bg0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: ubuf, size: U_SIZE } }, { binding: 1, resource: dtex.createView() }] }); bg0Tex = dtex; }
			const ud = new Float32Array(list.length * U_STRIDE / 4);
			list.forEach((C, i) => {
				const b = i * U_STRIDE / 4, o = C.origin;
				for (let k = 0; k < 12; k++) ud[b + k] = M[k];
				for (let r = 0; r < 4; r++) ud[b + 12 + r] = M[r] * o[0] + M[4 + r] * o[1] + M[8 + r] * o[2] + M[12 + r];   // mvp·T(o)（倍精度で）
				const ex = E[0] - o[0], ey = E[1] - o[1], ez = E[2] - o[2];
				ud[b + 16] = o[0]; ud[b + 17] = o[1]; ud[b + 18] = o[2]; ud[b + 19] = o[0] * ex + o[1] * ey + o[2] * ez;
				ud[b + 20] = ex; ud[b + 21] = ey; ud[b + 22] = ez; ud[b + 23] = lift;
				ud[b + 24] = w; ud[b + 25] = h; ud[b + 26] = dpr; ud[b + 27] = dep ? 1 : 0;
				ud[b + 28] = dep ? dep.logCoef : 1; ud[b + 29] = DEPTH_EPS; ud[b + 30] = dep ? dep.w : 1; ud[b + 31] = dep ? dep.h : 1;
			});
			device.queue.writeBuffer(ubuf, 0, ud);
			// 1) 面
			pass.setPipeline(pFill);
			list.forEach((C, i) => { const L = levelFor(C, z); if (!L?.fills) return; pass.setBindGroup(0, bg0!, [i * U_STRIDE]); pass.setBindGroup(1, C.bg); pass.setVertexBuffer(0, L.fills.pos); pass.setVertexBuffer(1, L.fills.feat); pass.setVertexBuffer(2, L.fills.elev.gb); pass.setIndexBuffer(L.fills.index, "uint32"); pass.drawIndexed(L.fills.count); });
			// 2) 線と面の輪郭（辺＝インスタンス・次の頂点は同じ buffer の 12 バイト先）
			pass.setPipeline(pLine);
			list.forEach((C, i) => { const L = levelFor(C, z); if (!L?.lines) return; const Ln = L.lines; pass.setBindGroup(0, bg0!, [i * U_STRIDE]); pass.setBindGroup(1, C.bg); pass.setVertexBuffer(0, Ln.pos); pass.setVertexBuffer(1, Ln.pos, 12); pass.setVertexBuffer(2, Ln.feat); pass.setVertexBuffer(3, Ln.elev.gb); pass.setVertexBuffer(4, Ln.elev.gb, 4); pass.draw(4, Ln.nSeg); });
			// 3) 点
			pass.setPipeline(pPoint);
			list.forEach((C, i) => { if (!C.points) return; pass.setBindGroup(0, bg0!, [i * U_STRIDE]); pass.setBindGroup(1, C.bg); pass.setVertexBuffer(0, C.points.pos); pass.setVertexBuffer(1, C.points.feat); pass.setVertexBuffer(2, C.points.elev.gb); pass.draw(4, C.points.n); });
		}
		pass.end();
		const ids = probes.splice(0);
		let rb: GPUBuffer | null = null; const bpr = Math.ceil(w * 4 / 256) * 256;
		if (ids.length) { rb = device.createBuffer({ size: bpr * h, usage: BU.MAP_READ | BU.COPY_DST }); enc.copyTextureToBuffer({ texture: cur }, { buffer: rb, bytesPerRow: bpr }, [w, h]); }
		device.queue.submit([enc.finish()]);
		if (rb) {
			const info = { chunks: chunks.size, levels: [...chunks.values()].map(C => C.levels.map(L => [L.zoom, L.lines?.nSeg ?? 0, L.fills?.count ?? 0])), backend: "webgpu", drape, depth: wantDepth };
			const bgra = format === "bgra8unorm", buf = rb;
			buf.mapAsync(1 /* GPUMapMode.READ */).then(() => {
				const src = new Uint8Array(buf.getMappedRange()), data = new Uint8Array(w * h * 4);
				for (let y = 0; y < h; y++) {   // 行は下から（readPixels と同じ）・BGRA → RGBA
					const so = (h - 1 - y) * bpr, dO = y * w * 4;
					for (let x = 0; x < w * 4; x += 4) { data[dO + x] = src[so + x + (bgra ? 2 : 0)]; data[dO + x + 1] = src[so + x + 1]; data[dO + x + 2] = src[so + x + (bgra ? 0 : 2)]; data[dO + x + 3] = src[so + x + 3]; }
				}
				buf.unmap(); buf.destroy();
				for (const id of ids) host?.post?.({ type: "pixels", id, w, h, data: id === ids[ids.length - 1] ? data : data.slice(), info });
			}).catch(e => { for (const id of ids) host?.post?.({ type: "pixels", id, error: String((e as Error)?.message || e) }); });
		}
		if (perf && live) { const ms = performance.now() - t0; pfMs = pfN ? pfMs + (ms - pfMs) * 0.2 : ms; if (++pfN >= 3) host?.post?.({ type: "perf", ms: pfMs, n: pfN, chunks: chunks.size }); }
		return more;
	}
	function destroy() { if (!device) return; chunks.forEach(drop); chunks.clear(); ubuf?.destroy(); msaa?.destroy(); dummyTex?.destroy(); try { ctx.unconfigure(); } catch { /* 既に外れている */ } device = null!; }
	return { init, message, frame, destroy };
}
