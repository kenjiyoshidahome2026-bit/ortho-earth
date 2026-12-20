// 基図の線（タイルの中の座標の束＝lineQ プール）を、線分ごとに 1 回だけ計算して描く（2026-12-20）。
// 旧＝頂点シェーダが 1 線分につき 6 回、毎回両端の位置・標高・継ぎ・四隅の深さを計算していた＝M1・東京 60° で主パス 12.6 ms のうち約 8 ms がこれだった。
// 今＝主パスの前の計算パスが線分ごとに 1 回計算して受け皿（SegOut）へ書き、描く頂点（4 頂点＋index）は読むだけ。式は LINE_WGSL から作る（mdLineCsWgsl）＝絵は同じ。
// 受け皿はそのコマの線分の数に合わせて伸び縮みする（segCap）。影・断面の派生とタイルの中の座標でない束は従来の頂点シェーダのまま。
import { mdLineCsWgsl } from "./wgsl.ts";

/** 受け皿の 1 線分のバイト数（wgsl.ts の SegOut と同じ） */
export const SEG_BYTES = 144;
/** 仕事の表の 1 行（WgT）のバイト数と、dynamic offset の境（256 B）に並ぶ行数 */
const WG_BYTES = 32, WG_ALIGN = 256 / WG_BYTES, WG_SEGS = 64;
const SHRINK_AFTER = 120;

/** 受け皿の線分の数：足りなければすぐ 1.25 倍の余裕で伸ばし、4 割未満しか使わないコマが 120 枚続いたら縮める。low＝続いた枚数 */
export function segCap(cap: number, need: number, low: number): { cap: number; low: number } {
	const fit = Math.ceil(need * 1.25 / 4096) * 4096;
	if (need > cap) return { cap: fit, low: 0 };
	if (fit >= cap || need >= cap * 0.4) return { cap, low: 0 };
	return low + 1 >= SHRINK_AFTER ? { cap: fit, low: 0 } : { cap, low: low + 1 };
}

/** 4 頂点/線分の index。三角形 2 つとも先頭が頂点 2（B−）＝flat の値はどちらも同じ頂点から */
export function segIndex(verts: number): Uint32Array<ArrayBuffer> {
	const n = Math.ceil(verts / 6), a = new Uint32Array(n * 6);
	for (let s = 0, i = 0, b = 0; s < n; s++, i += 6, b += 4) { a[i] = b + 2; a[i + 1] = b; a[i + 2] = b + 1; a[i + 3] = b + 2; a[i + 4] = b + 1; a[i + 5] = b + 3; }
	return a;
}

/** 1 層の draw 列を仕事の表（64 線分ごとに 1 行）へ積む。行＝[ox, oy, 位置の格子の番号, 0, 先頭の線分, 線分の数, 書き先, 0]。戻り＝次の行・draw ごとの書き先（線分の番号） */
export function packSegWork(f32: Float32Array, u32: Uint32Array, w0: number, out0: number, counts: ArrayLike<number>, firsts: ArrayLike<number>, org: ArrayLike<number>): { w: number; out: number; at: Uint32Array } {
	const at = new Uint32Array(counts.length); let w = w0, o = out0;
	for (let j = 0; j < counts.length; j++) {
		const n = counts[j] / 6, s0 = firsts[j] / 6; at[j] = o;
		for (let k = 0; k < n; k += WG_SEGS, w++) {
			const p = w * 8;
			f32[p] = org[3 * j]; f32[p + 1] = org[3 * j + 1]; f32[p + 2] = org[3 * j + 2]; f32[p + 3] = 0;
			u32[p + 4] = s0 + k; u32[p + 5] = Math.min(WG_SEGS, n - k); u32[p + 6] = o + k; u32[p + 7] = 0;
		}
		o += n;
	}
	return { w, out: o, at };
}

export interface LineCsDeps {
	device: GPUDevice; lineSrc: string; mkMod: (code: string, label: string) => GPUShaderModule; target: GPUColorTargetState;
	bgl0: GPUBindGroupLayout; bgl1: GPUBindGroupLayout; bglSegQ: GPUBindGroupLayout; depth: (test: boolean) => GPUDepthStencilState;
	/** 計算パスの時刻の口（主パスと同じ札で数える） */
	timestamps: () => GPUComputePassTimestampWrites | undefined;
}
export interface LineCsLayer { counts: ArrayLike<number>; firsts: ArrayLike<number>; org: ArrayLike<number> }

export function createLineCs(d: LineCsDeps) {
	const { device } = d, lim = Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize);
	let gpu: { cp: GPUComputePipeline; bglC: GPUBindGroupLayout; bglR: GPUBindGroupLayout; vs: GPUShaderModule; lay: GPUPipelineLayout } | null = null;
	const rp = new Map<string, GPURenderPipeline>();
	let cap = 0, low = 0, out: GPUBuffer | null = null, bgC: GPUBindGroup | null = null, bgR: GPUBindGroup | null = null;
	let wgCap = 0, work: GPUBuffer | null = null, f32 = new Float32Array(0), u32 = new Uint32Array(0);   // work は 2 倍の長さ＝dynamic offset の窓（wgCap 行）がどの位置からでも収まる
	let idx: GPUBuffer | null = null, idxN = 0;
	let enc: GPUCommandEncoder | null = null, pass: GPUComputePassEncoder | null = null, nOut = 0, nW = 0, on = false, over = false, warned = false;
	/** begin の数え漏れ＝呼び手の誤り。絵は従来の道で出るが遅いまま気付けない＝1 度だけ知らせる */
	const miss = (): false => { if (!warned) { warned = true; console.warn("[gpu] line compute pass: a layer was not counted in begin() = drawn by the old vertex shader"); } return false; };

	function init() {
		const c = mdLineCsWgsl(d.lineSrc), bglC = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } }, { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage", hasDynamicOffset: true } }] });
		const bglR = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }] });
		const cp = device.createComputePipeline({ label: "lineCS", layout: device.createPipelineLayout({ bindGroupLayouts: [d.bgl0, d.bgl1, bglC, d.bglSegQ] }), compute: { module: d.mkMod(c.cs, "lineCS"), entryPoint: "cs" } });
		return { cp, bglC, bglR, vs: d.mkMod(c.vs, "line"), lay: device.createPipelineLayout({ bindGroupLayouts: [d.bgl0, d.bgl1, bglR] }) };
	}
	/** コマの頭（線を描く前）：このコマで描く層から要る大きさを数えて受け皿を揃える。入らない（束縛の上限を超える）時は false＝従来の描き方 */
	function begin(layers: LineCsLayer[]): boolean {
		pass = null; enc = null; nOut = nW = 0; on = false;
		let need = 0, wgs = 0, mx = 0;
		for (const l of layers) { for (let j = 0; j < l.counts.length; j++) { const n = l.counts[j] / 6; need += n; wgs += Math.ceil(n / WG_SEGS); if (l.counts[j] > mx) mx = l.counts[j]; } wgs += WG_ALIGN; }
		const c = segCap(cap, need, low); low = c.low;
		over = Math.max(need * SEG_BYTES, wgs * WG_BYTES) > lim; if (over) return false;
		const want = Math.min(c.cap, Math.floor(lim / SEG_BYTES));
		if (!need && !want) { free(); return false; }
		if (!need) return false;
		gpu ??= init();
		let re = false;
		if (want !== cap) { out?.destroy(); out = device.createBuffer({ label: "lineSegs", size: want * SEG_BYTES, usage: GPUBufferUsage.STORAGE }); cap = want; re = true; }   // 前のコマは submit 済み＝destroy しても描き終わるまで生きる
		if (wgs > wgCap || wgCap > 4 * Math.max(wgs, 1024)) {
			wgCap = Math.ceil(wgs * 1.25 / 256) * 256; work?.destroy();
			work = device.createBuffer({ label: "lineSegWork", size: wgCap * WG_BYTES * 2, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
			const ab = new ArrayBuffer(wgCap * WG_BYTES); f32 = new Float32Array(ab); u32 = new Uint32Array(ab); re = true;
		}
		if (re) {
			bgC = device.createBindGroup({ layout: gpu.bglC, entries: [{ binding: 0, resource: { buffer: out! } }, { binding: 1, resource: { buffer: work!, offset: 0, size: wgCap * WG_BYTES } }] });
			bgR = device.createBindGroup({ layout: gpu.bglR, entries: [{ binding: 0, resource: { buffer: out! } }] });
		}
		if (mx > idxN) {
			const a = segIndex(Math.ceil(mx * 1.25)); idx?.destroy(); idxN = a.length;
			idx = device.createBuffer({ label: "lineSegIdx", size: a.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(idx, 0, a);
		}
		return on = true;
	}
	/** 1 層：計算を積んで描く（bg0＝その枠の Frame・bg1＝層の DrawP・seg＝線分プール）。begin で数えた分に収まらなければ false */
	function draw(p: GPURenderPassEncoder, l: LineCsLayer, bg0: GPUBindGroup, bg1: GPUBindGroup, seg: GPUBindGroup, test: boolean, samples: number): boolean {
		if (!on) return over ? false : miss();
		const w0 = Math.ceil(nW / WG_ALIGN) * WG_ALIGN; let n = 0, g = 0;
		for (let j = 0; j < l.counts.length; j++) { n += l.counts[j] / 6; g += Math.ceil(l.counts[j] / 6 / WG_SEGS); if (l.counts[j] > idxN) return miss(); }
		if (nOut + n > cap || w0 + g > wgCap) return miss();
		if (!g) return true;
		const r = packSegWork(f32, u32, w0, nOut, l.counts, l.firsts, l.org);
		nW = r.w; nOut = r.out;
		if (!pass) { enc = device.createCommandEncoder(); pass = enc.beginComputePass({ label: "lineCS", timestampWrites: d.timestamps() }); pass.setPipeline(gpu!.cp); }
		pass.setBindGroup(0, bg0); pass.setBindGroup(1, bg1); pass.setBindGroup(2, bgC!, [w0 * WG_BYTES]); pass.setBindGroup(3, seg);
		pass.dispatchWorkgroups(g);
		const key = `${test ? 1 : 0}/${samples}`; let pl = rp.get(key);
		if (!pl) rp.set(key, pl = device.createRenderPipeline({ label: "lineSeg", layout: gpu!.lay, vertex: { module: gpu!.vs, entryPoint: "vs" }, fragment: { module: gpu!.vs, entryPoint: "fs", targets: [d.target] },
			primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: d.depth(test), multisample: { count: samples } }));
		p.setPipeline(pl); p.setBindGroup(0, bg0); p.setBindGroup(1, bg1); p.setBindGroup(2, bgR!); p.setIndexBuffer(idx!, "uint32");
		for (let j = 0; j < l.counts.length; j++) p.drawIndexed(l.counts[j], 1, 0, r.at[j] * 4);   // baseVertex＝書き先×4＝頂点シェーダは vertex_index だけで受け皿を引く
		return true;
	}
	/** submit の直前：主パスより先に流す command buffer（このコマに線が無ければ空） */
	function finish(): GPUCommandBuffer[] {
		if (!pass) return [];
		pass.end(); device.queue.writeBuffer(work!, 0, f32.buffer as ArrayBuffer, 0, nW * WG_BYTES);
		const b = enc!.finish(); pass = null; enc = null; on = false; return [b];
	}
	function free() { for (const b of [out, work, idx]) b?.destroy(); out = work = idx = null; bgC = bgR = null; cap = wgCap = idxN = low = 0; f32 = new Float32Array(0); u32 = new Uint32Array(0); }
	return { begin, draw, finish, dispose: free, bytes: () => cap * SEG_BYTES + wgCap * WG_BYTES * 2 + idxN * 4 };
}
