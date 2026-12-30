// quantized-mesh（Cesium の地形・layer.json と .terrain）の読み手。V2 の packages/ortho-core/src/qmesh.ts から、要る所だけを写した。画面も通信も使わない。
export interface Mesh {
	u: Float64Array;
	v: Float64Array;
	h: Float32Array;
	tri: Uint32Array;
}
interface Rect {
	startX: number;
	endX: number;
	startY: number;
	endY: number;
}
export interface Layer {
	tiles: string[];
	version: string;
	minZoom: number;
	maxZoom: number;
	bounds: [number, number, number, number] | null;
	available: Rect[][] | null;
	attribution: string;
}

/** base＝layer.json の URL（型紙の起点。問い合わせの鍵は引き継ぐ） */
export function layerOf(j: any, base: string): Layer {
	if (!j || (j.format && !/^quantized-mesh/.test(j.format))) throw new Error("the elevation is not quantized-mesh");
	if ((j.projection && j.projection !== "EPSG:4326") || (j.scheme ?? j.schema ?? "tms") !== "tms")
		throw new Error("only quantized-mesh in EPSG:4326 (TMS) can be read");
	const b = new URL(base),
		abs = (t: string): string => {
			const u = new URL(t.replace(/\{(z|x|y|version)\}/g, "__$1__"), b);
			for (const [k, v] of b.searchParams) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
			return u.href.replace(/__(z|x|y|version)__/g, "{$1}");
		},
		box = Array.isArray(j.bounds) && j.bounds.length === 4 && !(j.bounds[0] <= -180 && j.bounds[2] >= 180) ? j.bounds : null,
		available = Array.isArray(j.available) && j.available.length ? j.available : null;
	return {
		tiles: (j.tiles?.length ? j.tiles : ["{z}/{x}/{y}.terrain?v={version}"]).map(abs),
		version: j.version ?? "1.0.0",
		minZoom: j.minzoom ?? 0,
		maxZoom: j.maxzoom ?? (available ? available.length - 1 : 20),
		bounds: box,
		available,
		attribution: typeof j.attribution === "string" ? j.attribution : "",
	};
}
/** 目録に在るか（y は南から）。目録が無ければ、頼んでみる */
export const stocked = ({ available: a }: Layer, z: number, x: number, y: number): boolean =>
	!a || !!a[z]?.some((r) => x >= r.startX && x <= r.endX && y >= r.startY && y <= r.endY);
const zigzag = (v: number): number => (v >> 1) ^ -(v & 1);
/** null＝中身の無い置き物（高さの範囲が 0〜0） */
export function decodeMesh(b: Uint8Array): Mesh | null {
	const d = new DataView(b.buffer, b.byteOffset, b.byteLength);
	if (b.length < 92) throw new Error("the quantized-mesh tile is cut short");
	const low = d.getFloat32(24, true),
		high = d.getFloat32(28, true);
	if (!low && !high) return null;
	const n = d.getUint32(88, true);
	let p = 92;
	const row = (): Int32Array => {
			const out = new Int32Array(n);
			let v = 0;
			for (let i = 0; i < n; i++, p += 2) out[i] = v += zigzag(d.getUint16(p, true));
			return out;
		},
		U = row(),
		V = row(),
		H = row(),
		wide = n > 65536,
		w = wide ? 4 : 2;
	p = Math.ceil(p / w) * w;
	const tri = new Uint32Array(d.getUint32(p, true) * 3);
	p += 4;
	let top = 0;
	for (let i = 0; i < tri.length; i++, p += w) {
		const c = wide ? d.getUint32(p, true) : d.getUint16(p, true);
		tri[i] = wide ? (top - c) >>> 0 : (top - c) & 0xffff;
		if (!c) top++;
	} // 差は索引の幅で折り返す（PDOK の書き手）
	return {
		u: Float64Array.from(U, (v) => v / 32767),
		v: Float64Array.from(V, (v) => v / 32767),
		h: Float32Array.from(H, (v) => low + (v * (high - low)) / 32767),
		tri,
	};
}
/** 三角形を S × S の画素（1 行目＝北・画素の真ん中の高さ）に焼く。三角形の無い所は NaN */
export function bakeMesh({ u, v, h, tri }: Mesh, S: number): Float32Array {
	const out = new Float32Array(S * S).fill(NaN),
		e = 1e-9;
	for (let t = 0; t < tri.length; t += 3) {
		const [a, b, c] = [tri[t], tri[t + 1], tri[t + 2]],
			ax = u[a] * S - 0.5,
			ay = (1 - v[a]) * S - 0.5,
			bx = u[b] * S - 0.5,
			by = (1 - v[b]) * S - 0.5,
			cx = u[c] * S - 0.5,
			cy = (1 - v[c]) * S - 0.5,
			det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
		if (Math.abs(det) < 1e-12) continue;
		const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - e)),
			x1 = Math.min(S - 1, Math.floor(Math.max(ax, bx, cx) + e)),
			y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - e)),
			y1 = Math.min(S - 1, Math.floor(Math.max(ay, by, cy) + e));
		for (let y = y0; y <= y1; y++)
			for (let x = x0; x <= x1; x++) {
				const p = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det,
					q = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det,
					r = 1 - p - q;
				if (p >= -e && q >= -e && r >= -e) out[y * S + x] = p * h[a] + q * h[b] + r * h[c];
			}
	}
	return out;
}
