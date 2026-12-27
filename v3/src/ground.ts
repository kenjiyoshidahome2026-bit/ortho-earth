// 地面の 1 枚（worker の中）：標高に沿った格子と、そこへ貼る地図の絵を作る。
// 絵はタイルの番地ごとに描き直す＝束の一番細かい段より寄っても、線は鋭いまま。
import type { Data, Feature, Found, Heights, Layer } from "./data.ts";
import { D2R, clamp, ecef, frameAt, dot, smoothstep, sub, tilePoint, tileSide } from "./math.ts";
import type { V3 } from "./math.ts";
import { metersPerPixel } from "./camera.ts";
import { GREEN, LAND, RIVER, RIVERS, ROADS, SHADE, SHADE_SLOPE, WATER, at } from "./style.ts";

/** 絵の 1 辺（画素）と、格子の分割 */
export const TEX = 512, GRID = 64;
/** 1 頂点＝位置（f32×3・タイルの中心から）＋絵の位置（unorm16×2）＋標高（f32・海は深さ＝色を塗るのは shaders.ts） */
export const GROUND_STRIDE = 20;

export interface Ground { vertices: ArrayBuffer; picture: ImageBitmap; /** 格子の高さ（m・(GRID+1)²・行＝v） */ heights: Float32Array; min: number; max: number }

export async function buildGround(data: Data, order: number, npix: number, dpr: number): Promise<Ground> {
	const [layers, dem] = await Promise.all([data.layers(order, npix), data.heights(order, npix)]);
	const heights = surface(dem, landMask(layers, order, npix));
	let min = Infinity, max = -Infinity;
	for (const h of heights) { if (h < min) min = h; if (h > max) max = h; }
	return { vertices: mesh(order, npix, heights, dem), picture: paint(layers, dem, order, npix, dpr), heights, min, max };
}

/** 海の上は 0 m（深さは色だけで見せる）。陸は海面より低くてもそのまま（死海・干拓地） */
function surface(dem: Heights, land: (i: number) => boolean): Float32Array {
	const n = GRID + 1, out = new Float32Array(n * n);
	for (let r = 0, i = 0; r < n; r++) for (let c = 0; c < n; c++, i++) { const h = dem.at(c / GRID, r / GRID); out[i] = h < 0 && !land(i) ? 0 : h; }
	return out;
}
function landMask(layers: Map<string, Found<Layer>>, order: number, npix: number): (i: number) => boolean {
	const earth = layers.get("earth"), n = GRID + 1;
	if (!earth) return () => false;
	const g = new OffscreenCanvas(n, n).getContext("2d", { willReadFrequently: true })!, w = windowOf(order, npix, earth.order, GRID, 0.5);
	for (const f of earth.data.features) if (f.type === 2) { trace(g, f, w); g.fill("evenodd"); }
	const px = g.getImageData(0, 0, n, n).data;
	return i => px[i * 4 + 3] > 127;
}

/** 格子の頂点。縁には、隣の段との隙間を塞ぐ裾を下ろす（添字は gridIndices） */
function mesh(order: number, npix: number, heights: Float32Array, dem: Heights): ArrayBuffer {
	const n = GRID + 1, total = n * n + 4 * n, buf = new ArrayBuffer(total * GROUND_STRIDE), f = new Float32Array(buf), u16 = new Uint16Array(buf);
	const at = tilePoint(order, npix), center = tileCenter(order, npix), skirt = tileSide(order) / GRID * 1.5 + 5;
	let k = 0;
	const put = (c: number, r: number, drop: number) => {
		const [lon, lat] = at(c / GRID, r / GRID), p = sub(ecef(lon, lat, heights[r * n + c] - drop), center);
		f[k * 5] = p[0]; f[k * 5 + 1] = p[1]; f[k * 5 + 2] = p[2]; f[k * 5 + 4] = dem.at(c / GRID, r / GRID);
		u16[k * 10 + 6] = Math.round(c / GRID * 65535); u16[k * 10 + 7] = Math.round(r / GRID * 65535); k++;
	};
	for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) put(c, r, 0);
	for (const [c0, r0, dc, dr] of EDGES) for (let i = 0; i < n; i++) put(c0 + dc * i, r0 + dr * i, skirt);
	return buf;
}
const EDGES = [[0, 0, 1, 0], [GRID, 0, 0, 1], [GRID, GRID, -1, 0], [0, GRID, 0, -1]] as const;
/** 全部のタイルで同じ添字 */
export function gridIndices(): Uint16Array {
	const n = GRID + 1, out: number[] = [];
	for (let r = 0; r < GRID; r++) for (let c = 0; c < GRID; c++) { const a = r * n + c; out.push(a, a + 1, a + n, a + 1, a + n + 1, a + n); }
	EDGES.forEach(([c0, r0, dc, dr], e) => { for (let i = 0; i < GRID; i++) { const a = (r0 + dr * i) * n + c0 + dc * i, b = (r0 + dr * (i + 1)) * n + c0 + dc * (i + 1), s = n * n + e * n + i; out.push(a, s, b, b, s, s + 1); } });
	return new Uint16Array(out);
}
export function tileCenter(order: number, npix: number): V3 { const [lon, lat] = tilePoint(order, npix)(0.5, 0.5); return ecef(lon, lat); }

// ───────── 絵 ─────────

type Ctx = OffscreenCanvasRenderingContext2D;
/** 祖先のタイルの座標（0〜1）→ この絵の画素 */
interface Window { s: number; x: number; y: number; /** この絵が占める範囲（祖先の座標・縁に少し余り） */ box: [number, number, number, number] }
function windowOf(order: number, npix: number, from: number, size: number, pad = 0): Window {
	const d = order - from, n = 2 ** d; let ix = 0, iy = 0;
	for (let j = 0, q = npix; j < d; j++, q = Math.floor(q / 4)) { ix += (q % 4 & 1) * 2 ** j; iy += (q % 4 >> 1) * 2 ** j; }
	const m = 24 / size;
	return { s: size * n, x: pad - ix * size, y: pad - iy * size, box: [(ix - m) / n, (iy - m) / n, (ix + 1 + m) / n, (iy + 1 + m) / n] };
}
const inside = (f: Feature, w: Window): boolean => f.box[0] <= w.box[2] && f.box[2] >= w.box[0] && f.box[1] <= w.box[3] && f.box[3] >= w.box[1];
function trace(g: Ctx, f: Feature, w: Window): void {
	g.beginPath();
	for (const p of f.parts) {
		for (let i = 0; i < p.length; i += 2) { const x = p[i] * w.s + w.x, y = p[i + 1] * w.s + w.y; if (i) g.lineTo(x, y); else g.moveTo(x, y); }
		if (f.type === 2) g.closePath();
	}
}
/** 絵の座標（u, v）→ 東・北（m）の 2×2。HEALPix の升は場所によって斜めに歪む＝線の太さと光の向きはこれで直す */
function jacobian(order: number, npix: number, u = 0.5, v = 0.5, d = 0.05): [number, number, number, number] {
	const at = tilePoint(order, npix), c = at(u, v), o = ecef(...c), { e, n } = frameAt(...c);
	const x = sub(ecef(...at(u + d, v)), o), y = sub(ecef(...at(u, v + d)), o);
	return [dot(x, e) / d, dot(x, n) / d, dot(y, e) / d, dot(y, n) / d];
}

function paint(layers: Map<string, Found<Layer>>, dem: Heights, order: number, npix: number, dpr: number): ImageBitmap {
	const cv = new OffscreenCanvas(TEX, TEX), g = cv.getContext("2d", { alpha: false })!;
	const side = tileSide(order), z = Math.log2(metersPerPixel(0) / (side / TEX * dpr));   // 絵の 1 画素＝画面の 1 画素になる zoom
	const each = (name: string, type: number, fn: (f: Feature, w: Window) => void) => {
		const l = layers.get(name); if (!l) return;
		const w = windowOf(order, npix, l.order, TEX);
		for (const f of l.data.features) if (f.type === type && inside(f, w)) fn(f, w);
	};
	const relief = new Relief(dem, order, npix);
	// 海 → 陸 → 緑 → 陰影 → 水 → 道（標高の色は描く時に掛ける＝段の違うタイルの間に色の境が出ない）
	g.fillStyle = WATER; g.fillRect(0, 0, TEX, TEX);
	g.save();
	g.beginPath();
	each("earth", 2, (f, w) => { for (const p of f.parts) { for (let i = 0; i < p.length; i += 2) { const x = p[i] * w.s + w.x, y = p[i + 1] * w.s + w.y; if (i) g.lineTo(x, y); else g.moveTo(x, y); } g.closePath(); } });
	g.fillStyle = LAND; g.fill("evenodd"); g.clip("evenodd");
	each("landuse", 2, (f, w) => { trace(g, f, w); g.fillStyle = GREEN[f.props.kind] ?? GREEN.grass; g.fill("evenodd"); });
	relief.draw(g, relief.shade(at(SHADE_SLOPE, z)));
	g.restore();

	const [a, b, c, d] = jacobian(order, npix).map(v => v / side), det = a * d - b * c;
	/** 太さを地面の上で同じにして引く：形は絵の座標でなぞり、ペン先だけ升の歪みの逆に変える */
	const stroke = (color: string, width: number, dash: number[] = []) => {
		g.save(); g.setTransform(d / det, -b / det, -c / det, a / det, 0, 0);
		g.strokeStyle = color; g.lineWidth = width * dpr; g.setLineDash(dash.map(v => v * width * dpr)); g.stroke(); g.restore();
	};
	g.lineCap = g.lineJoin = "round";
	each("water", 1, (f, w) => { const r = RIVERS[f.props.kind]; if (r && z >= r.from - 0.5) { trace(g, f, w); stroke(RIVER, at(r.width, z)); } });
	each("water", 2, (f, w) => { trace(g, f, w); g.fillStyle = WATER; g.fill("evenodd"); });

	const roads = layers.get("roads");
	if (roads) {
		const w = windowOf(order, npix, roads.order, TEX), rank = (f: Feature) => ROADS.findIndex(r => r.kinds.includes(f.props.kind) && (!r.detail || r.detail.includes(f.props.kind_detail)));
		const list: Feature[][] = ROADS.map(() => []);
		for (const f of roads.data.features) if (f.type === 1 && inside(f, w)) { const i = rank(f); if (i >= 0 && z >= ROADS[i].from - 0.5) list[i].push(f); }
		// トンネルは地上の道の下に、点線で薄く
		g.globalAlpha = 0.6; g.lineCap = "butt";
		list.forEach((fs, i) => { if (z >= 13) for (const f of fs) if (f.props.is_tunnel) { trace(g, f, w); stroke(ROADS[i].color, at(ROADS[i].width, z), [1, 1.6]); } });
		g.globalAlpha = 1; g.lineCap = "round";
		list.forEach((fs, i) => { const e = ROADS[i].casing; if (e && z >= e.from) for (const f of fs) if (!f.props.is_tunnel) { trace(g, f, w); stroke(e.color, at(ROADS[i].width, z) + at(e.add, z)); } });
		list.forEach((fs, i) => { for (const f of fs) if (!f.props.is_tunnel) { trace(g, f, w); stroke(ROADS[i].color, at(ROADS[i].width, z)); } });
	}
	return cv.transferToImageBitmap();
}

/** 標高から作る陰影の小さな絵。縁の外に 1 画素ずつ余分に持ち、引き伸ばしても隣のタイルとつながる */
class Relief {
	private n: number; private h: Float32Array; private dem: Heights; private order: number; private npix: number;
	constructor(dem: Heights, order: number, npix: number) {
		this.dem = dem; this.order = order; this.npix = npix;
		this.n = clamp(Math.round(dem.pixels), 16, TEX / 2);
		const m = this.n + 2; this.h = new Float32Array(m * m);
		for (let r = 0, i = 0; r < m; r++) for (let c = 0; c < m; c++, i++) this.h[i] = dem.at((c - 0.5) / this.n, (r - 0.5) / this.n);
	}
	draw(g: Ctx, img: OffscreenCanvas): void { const s = TEX / this.n; g.imageSmoothingQuality = "high"; g.drawImage(img, -s, -s, (this.n + 2) * s, (this.n + 2) * s); }
	private image(px: (i: number, c: number, r: number, out: Uint8ClampedArray) => void): OffscreenCanvas {
		const m = this.n + 2, cv = new OffscreenCanvas(m, m), g = cv.getContext("2d")!, im = g.createImageData(m, m);
		for (let r = 0, i = 0; r < m; r++) for (let c = 0; c < m; c++, i++) px(i, c, r, im.data);
		g.putImageData(im, 0, 0); return cv;
	}
	/** 北西からの光の陰影（影＝濃い色・光＝白・平らな所は透明） */
	shade(slope: number): OffscreenCanvas {
		const { n, h, dem } = this, m = n + 2, B = 8, step = Math.max(1, Math.ceil(m / B)), J: number[][] = [];
		for (let r = 0; r < B; r++) for (let c = 0; c < B; c++) J.push(jacobian(this.order, this.npix, clamp((c + 0.5) * step / n, 0.05, 0.9), clamp((r + 0.5) * step / n, 0.05, 0.9)));
		const us = Array.from({ length: m }, (_, i) => dem.clampU((i - 0.5) / n)), vs = Array.from({ length: m }, (_, i) => dem.clampV((i - 0.5) / n));
		const lx = -Math.SQRT1_2 * Math.cos(45 * D2R), ly = Math.SQRT1_2 * Math.cos(45 * D2R), lz = Math.sin(45 * D2R);
		// 差を取る両隣。標高のタイルの縁の外は縁へ丸めてある＝同じ場所どうしになったら、内側へ 1 つずらす（ずらさないと縁に明るい線が出る）
		const pair = (x: number[], i: number): [number, number] => { let a = Math.max(0, i - 1), b = Math.min(m - 1, i + 1); if (x[a] === x[b]) { if (a > 0) a--; else b++; } return [a, b]; };
		return this.image((i, c, r, out) => {
			const [c0, c1] = pair(us, c), [r0, r1] = pair(vs, r);
			const hu = (h[r * m + c1] - h[r * m + c0]) / (us[c1] - us[c0] || 1), hv = (h[r1 * m + c] - h[r0 * m + c]) / (vs[r1] - vs[r0] || 1);
			const [ue, un, ve, vn] = J[Math.min(B - 1, r / step | 0) * B + Math.min(B - 1, c / step | 0)], det = ue * vn - un * ve;
			const ge = (hu * vn - hv * un) / det * slope, gn = (hv * ue - hu * ve) / det * slope;
			const s = (-ge * lx - gn * ly + lz) / Math.sqrt(1 + ge * ge + gn * gn) / lz;   // 平らな所＝1
			const o = i * 4, k = s < 1 ? smoothstep(0, 1.1, 1 - s) * 0.95 : clamp((s - 1) * 1.6, 0, 0.7);
			out[o] = s < 1 ? 74 : 255; out[o + 1] = s < 1 ? 66 : 255; out[o + 2] = s < 1 ? 56 : 255; out[o + 3] = 255 * k * (SHADE + 0.15);
		});
	}
}
