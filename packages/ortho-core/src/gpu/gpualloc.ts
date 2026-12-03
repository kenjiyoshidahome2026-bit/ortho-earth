// GPU の確保の帳簿（?gpulog=1 の時だけ・2026-12-03）：device.createBuffer／createTexture を包み、呼び手（スタックの先頭 2 段）ごとに「今持っている大きさ」を数える。
// 台帳（memEstimate）に載らない確保を見つけるための計器＝M1 の実測で GPU プロセスが台帳の 3 倍（3.2 GB 対 1.1 GB）あった（mem-hpx.mjs が render worker の self.__gpuAlloc() を読む）。
// 大きさはテクスチャ＝幅×高さ×層×画素の大きさ×標本数（mip は 4/3 倍の近似）・バッファ＝size。destroy() で引き、destroy されずに GC された物は FinalizationRegistry で引く
const BPP: Record<string, number> = { r8unorm: 1, r8uint: 1, stencil8: 1, r16float: 2, r16uint: 2, depth16unorm: 2, rg8unorm: 2, rg16float: 4, r32float: 4, r32uint: 4, rgba8unorm: 4, "rgba8unorm-srgb": 4, bgra8unorm: 4, "bgra8unorm-srgb": 4, depth24plus: 4, "depth24plus-stencil8": 4, depth32float: 4, rgb10a2unorm: 4, rg32uint: 8, rg32float: 8, rgba16float: 8, rgba16uint: 8, rgba32uint: 16, rgba32float: 16 };
interface Row { n: number; bytes: number; peak: number; made: number }
export function tallyGpuAllocs(device: GPUDevice, host: { __gpuAlloc?: () => unknown } = globalThis as never): void {
	const rows = new Map<string, Row>(); let live = 0, peak = 0;
	const reg = typeof FinalizationRegistry !== "undefined" ? new FinalizationRegistry<{ k: string; b: number; gone: { v: boolean } }>(h => { if (!h.gone.v) take(h.k, h.b); }) : null;
	const take = (k: string, b: number) => { const r = rows.get(k); if (r) { r.n--; r.bytes -= b; } live -= b; };
	const site = (): string => {
		const st = (new Error().stack || "").split("\n").slice(1).map(s => s.trim()).filter(s => !/gpualloc/.test(s));
		return st.slice(0, 2).map(s => s.replace(/^at /, "").replace(/\(?(?:https?|blob):\/\/[^)]*\/([^/?)]+)(?:\?[^:)]*)?:(\d+):\d+\)?/, "$1:$2")).join(" < ");
	};
	const put = <T extends { destroy(): void }>(obj: T, b: number): T => {
		const k = site(), r = rows.get(k) ?? { n: 0, bytes: 0, peak: 0, made: 0 }, gone = { v: false };
		r.n++; r.made++; r.bytes += b; r.peak = Math.max(r.peak, r.bytes); rows.set(k, r); live += b; peak = Math.max(peak, live);
		const d = obj.destroy.bind(obj);
		obj.destroy = () => { if (!gone.v) { gone.v = true; take(k, b); } d(); };
		reg?.register(obj, { k, b, gone });
		return obj;
	};
	const cb = device.createBuffer.bind(device), ct = device.createTexture.bind(device);
	device.createBuffer = (d: GPUBufferDescriptor) => put(cb(d), d.size);
	device.createTexture = (d: GPUTextureDescriptor) => {
		const s = d.size as number[] | GPUExtent3DDict, w = Array.isArray(s) ? s[0] : (s as GPUExtent3DDict).width, h = Array.isArray(s) ? s[1] ?? 1 : (s as GPUExtent3DDict).height ?? 1, l = Array.isArray(s) ? s[2] ?? 1 : (s as GPUExtent3DDict).depthOrArrayLayers ?? 1;
		const b = w * h * l * (BPP[d.format] ?? 4) * (d.sampleCount ?? 1) * ((d.mipLevelCount ?? 1) > 1 ? 4 / 3 : 1);
		return put(ct(d), Math.round(b));
	};
	host.__gpuAlloc = () => ({ liveMB: +(live / 1048576).toFixed(1), peakMB: +(peak / 1048576).toFixed(1),
		top: [...rows].filter(([, r]) => r.bytes > 0 || r.peak > 8 << 20).sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 30).map(([k, r]) => ({ at: k, MB: +(r.bytes / 1048576).toFixed(1), n: r.n, peakMB: +(r.peak / 1048576).toFixed(1), made: r.made })) });
}
