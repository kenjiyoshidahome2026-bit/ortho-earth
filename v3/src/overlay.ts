// 地図に重ねるデータ（worker の中）：`geopbf equalsplit` が書いた GeoPBF のタイルを、地面の 1 枚に貼る絵にする。
// 地物は切らずに、代表点のあるタイル 1 枚に丸ごと入っている（大きい物は粗い段）＝自分の祖先と、その隣まで読む。
import { cellOf, hpxNeighborsWrap, lonLatToXYF, xyfToLonLat } from "equaltiles";
import { again, Lru, versioned } from "./data.ts";
import { readGeoPBF } from "./geopbf.ts";
import type { Shape } from "./geopbf.ts";
import { TEX, jacobian } from "./ground.ts";
import { dot, ecef, frameAt, sub, tilePoint, tileSide } from "./math.ts";
import type { LonLat } from "./math.ts";
import { paintCells, readCells } from "./overview.ts";
import type { Cells } from "./overview.ts";

export interface OverlayStyle {
	/** 塗りと線の色（CSS の色）。by が在れば、どれにも当たらない地物の色。null＝描かない */
	color?: string | null;
	/** 色を決める属性の名前と、その値 → 色。後ろに書いた値ほど上に描く（整数の値は、書いた順によらず大きいほど上） */
	by?: string; colors?: Record<string, string>;
	/** 塗りの濃さ 0〜1（既定 0.4）・線の太さ px（既定 1.2・0＝無し）・点の半径 px（既定 4） */
	fill?: number; width?: number; radius?: number;
}
/** 重ねる物 1 つ。url＝index.json の在るフォルダ。style が無ければ index.json の style */
export interface Overlay { url: string; style?: OverlayStyle }
interface Index { kind: string; name?: string; description?: string; license?: string; attribution?: string; /** 利用の条件や注意の全文（設定の画面に出す・改行と https の URL はそのまま効く） */ notes?: string; style?: OverlayStyle; maxOrder: number; /** 引いた時に描く集計（overview.ts） */ overview?: { file: string; order: number }; tiles: [order: number, npix: number, features: number, bytes: number, /** 地物が升の外へはみ出す長さ（升の 1 辺＝1）。無ければ 1 と見る */ reach?: number][] }
/** 地物。xy＝基底の面の中の 0〜1。面を跨ぐ物だけは null で、代わりに ll＝経緯度を持つ */
interface Item { type: Shape["type"]; ll: Float64Array[] | null; xy: Float64Array[] | null; face: number; rank: number; color: string | null; box: [number, number, number, number] }

/** 引いた時、この段数だけ細かい段のタイルまで読む（4 枚と、要る隣）。それより細かい物は、まだ点にしか見えない */
const AHEAD = 1;
/** 長い辺は、経緯度でこの角度（度）ごとに刻む（升の中では曲がるので） */
const STEP = 0.25;
/** 絵の縁の余り（線の太さと点の分・絵の 1 辺＝1） */
const PAD = 24 / TEX;
/** これより小さい面は箱で塗る（絵の画素） */
const SMALL = 4;
const COLOR = "#e0452b", NONE: Item[] = [];

const has = (order: number, npix: number): string => order + "/" + npix;
/** order/npix の絵に掛かり得る、段 o のタイル */
export function homes(order: number, npix: number, o: number): number[] {
	const out = new Set<number>(), n = 4 ** Math.max(0, o - order), first = o <= order ? Math.floor(npix / 4 ** (order - o)) : npix * n;
	for (let i = 0; i < n; i++) { out.add(first + i); for (const k of hpxNeighborsWrap(o, first + i)) if (k >= 0) out.add(k); }
	return [...out];
}
/** 段 o のタイル n の地物が、order/npix の絵に掛かり得るか。reach＝その地物が升の外へはみ出す長さ */
export function touches(order: number, npix: number, o: number, n: number, reach = 1): boolean {
	const a = cellOf(order, npix), b = cellOf(o, n), s = 2 ** (o - order); if (reach >= 1 || a.face !== b.face) return reach >= 1;
	const gap = (i: number, j: number) => Math.max(j - (i + 1) * s, i * s - (j + 1)); return Math.max(gap(a.ix, b.ix), gap(a.iy, b.iy)) <= reach + PAD * s;
}
function cut(p: Float64Array, ring: boolean): Float64Array {
	const out: number[] = [], n = p.length / 2;
	for (let i = 0; i < n; i++) {
		out.push(p[2 * i], p[2 * i + 1]); if (i === n - 1 && !ring) break;
		const j = (i + 1) % n, dx = p[2 * j] - p[2 * i], dy = p[2 * j + 1] - p[2 * i + 1], m = Math.min(1440, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / STEP));
		for (let k = 1; k < m; k++) out.push(p[2 * i] + dx * k / m, p[2 * i + 1] + dy * k / m);
	}
	return out.length === p.length ? p : new Float64Array(out);
}
/** 小さい地物（1 km ほどまで）は、3 点から決めた 1 次式で移す＝1 点ずつの三角関数が要らない（ずれは 0.3 m まで）。面の境と、式の替わる緯度 41.8 度の近くは使わない */
function flat(ll: Float64Array[]): { face: number; at(lon: number, lat: number, f: { face: number; x: number; y: number }): void } | null {
	let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity, count = 0; for (const p of ll) { count += p.length / 2; for (let i = 0; i < p.length; i += 2) { w = Math.min(w, p[i]); e = Math.max(e, p[i]); s = Math.min(s, p[i + 1]); n = Math.max(n, p[i + 1]); } }
	const D = 0.01; if (count < 6 || e - w > D || n - s > D || n > 80 || s < -80 || Math.abs(Math.abs(s) - 41.85) < 0.1) return null;
	const u = (w + e) / 2, v = (s + n) / 2, o = lonLatToXYF(u, v, { face: 0, x: 0, y: 0 }), a = lonLatToXYF(u + D, v, { face: 0, x: 0, y: 0 }), b = lonLatToXYF(u, v + D, { face: 0, x: 0, y: 0 }), c = lonLatToXYF(u - D, v, { face: 0, x: 0, y: 0 }), d = lonLatToXYF(u, v - D, { face: 0, x: 0, y: 0 });
	if ([a, b, c, d].some(q => q.face !== o.face)) return null;
	const xx = (a.x - c.x) / (2 * D), xy = (b.x - d.x) / (2 * D), yx = (a.y - c.y) / (2 * D), yy = (b.y - d.y) / (2 * D);
	return { face: o.face, at(lon, lat, f) { f.face = o.face; f.x = o.x + (lon - u) * xx + (lat - v) * xy; f.y = o.y + (lon - u) * yx + (lat - v) * yy; } };
}
const pick = (style: OverlayStyle, order: string[], props: Shape["props"]): { rank: number; color: string | null } => {
	const v = style.by === undefined ? "" : String(props[style.by]), rank = style.by === undefined ? -1 : order.indexOf(v); return { rank, color: rank >= 0 ? style.colors![v] : style.color === undefined ? COLOR : style.color };
};
/** CSS の色 → 赤・緑・青 */
function rgbOf(color: string): Cells["rgb"] { const g = new OffscreenCanvas(1, 1).getContext("2d")!; g.fillStyle = color; g.fillRect(0, 0, 1, 1); const [r, b, c] = g.getImageData(0, 0, 1, 1).data; return [r, b, c]; }
export function items(shapes: Shape[], style: OverlayStyle): Item[] {
	const order = Object.keys(style.colors ?? {}), f = { face: 0, x: 0, y: 0 };
	return shapes.map(({ type, parts, props }) => {
		const { rank, color } = pick(style, order, props);
		let face = -1, one = true; const box: Item["box"] = [Infinity, Infinity, -Infinity, -Infinity], ll = type ? parts.map(p => cut(p, type === 2)) : parts;
		const near = type ? flat(ll) : null; if (near) face = near.face;
		const xy = ll.map(p => { const q = new Float64Array(p.length); for (let i = 0; i < p.length; i += 2) { if (near) near.at(p[i], p[i + 1], f); else lonLatToXYF(p[i], p[i + 1], f); if (face < 0) face = f.face; else if (face !== f.face) one = false; q[i] = f.x; q[i + 1] = f.y; box[0] = Math.min(box[0], f.x); box[1] = Math.min(box[1], f.y); box[2] = Math.max(box[2], f.x); box[3] = Math.max(box[3], f.y); } return q; });
		return { type, ll: one ? null : ll, xy: one ? xy : null, face, rank, color, box };
	});
}
/** 経緯度 → 段 order のタイルの中の位置（0〜1）。別の面の点は、縁の外へまっすぐ延ばした所 */
export function unfold(order: number, npix: number): (lon: number, lat: number) => [number, number] {
	const c = cellOf(order, npix), n = 2 ** order, at = tilePoint(order, npix), clip = (v: number) => Math.min(0.999, Math.max(0.001, v)), J = new Map<string, number[]>();
	return (lon, lat) => {
		const f = lonLatToXYF(lon, lat); if (f.face === c.face) return [f.x * n - c.ix, f.y * n - c.iy];
		let u = 0.5, v = 0.5; const p = ecef(lon, lat);
		for (let i = 0; i < 4; i++) {
			const a = clip(u), b = clip(v), o = at(a, b), { e, n: north } = frameAt(...o), d = sub(p, ecef(...o)), x = dot(d, e), y = dot(d, north), key = Math.round(a * 8) + "," + Math.round(b * 8);
			let j = J.get(key); if (!j) J.set(key, j = jacobian(order, npix, Math.min(0.94, Math.round(a * 8) / 8), Math.min(0.94, Math.round(b * 8) / 8)));
			const det = j[0] * j[3] - j[1] * j[2]; u = a + (x * j[3] - y * j[2]) / det; v = b + (y * j[0] - x * j[1]) / det;
		}
		return [u, v];
	};
}

/** 重ねる物 1 つの読み手 */
class Reader {
	readonly index: Index; private url: string; private get: typeof fetch; private style: OverlayStyle; private kept = new Lru<Item[]>(48); private there: Map<string, number | undefined>; private orders: number[];
	constructor(o: Overlay, index: Index, get: typeof fetch) { this.url = o.url; this.get = get; this.index = index; this.style = o.style ?? index.style ?? {}; this.there = new Map(index.tiles.map(([o, n, , , reach]) => [has(o, n), reach])); this.orders = [...new Set(index.tiles.map(t => t[0]))].sort((a, b) => a - b); }
	private async bytes(file: string): Promise<Uint8Array> {
		const r = await this.get(this.url + file); if (!r.ok) throw new Error(`HTTP ${r.status} for ${file}`);
		let b = new Uint8Array(await r.arrayBuffer()); if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
		return b;
	}
	private async read(key: string): Promise<Item[]> { return items(readGeoPBF(await this.bytes(key + ".geopbf"), this.style.by ?? ""), this.style); }
	private far: Promise<Cells[]> | null = null;
	/** タイルを読まずに、集計で描く段か（引いた時） */
	coarse(order: number): boolean { return !!this.index.overview && order < this.index.maxOrder - AHEAD; }
	/** 集計（初めて引いた時に 1 度だけ読む） */
	cells(): Promise<Cells[]> {
		const { style } = this, order = Object.keys(style.colors ?? {}), { file, order: finest } = this.index.overview!;
		return this.far ??= this.bytes(file).then(b => readCells(readGeoPBF(b), finest, p => { const { rank, color } = pick(style, order, p); return color ? { rank, rgb: rgbOf(color) } : null; })).catch(e => { this.far = null; throw e; });
	}
	/** 絵に掛かり得る地物を、描く順に。lost＝読めなかったタイルが在る */
	async around(order: number, npix: number): Promise<{ list: Item[]; lost: boolean }> {
		let lost = false; const keys = this.orders.filter(o => o <= order + AHEAD).flatMap(o => homes(order, npix, o).filter(n => { const k = has(o, n); return this.there.has(k) && touches(order, npix, o, n, this.there.get(k)); }).map(n => has(o, n)));
		const got = await Promise.all(keys.map(k => this.kept.get(k, () => this.read(k)).catch(() => { lost = true; return NONE; })));
		return { list: got.flat().filter(i => i.color).sort((a, b) => a.rank - b.rank), lost };
	}
	paint(g: OffscreenCanvasRenderingContext2D, list: Item[], order: number, npix: number, dpr: number): boolean {
		const { fill = 0.4, width = 1.2, radius = 4 } = this.style, c = cellOf(order, npix), n = 2 ** order, m = PAD, side = tileSide(order), [ja, jb, jc, jd] = jacobian(order, npix).map(v => v / side), det = ja * jd - jb * jc, z = unfold(order, npix); let any = false;
		// ペン先と点の丸だけ、升の歪みの逆に変える（地面の上で丸くなる）
		const pen = (): void => g.setTransform(jd / det, -jb / det, -jc / det, ja / det, 0, 0); g.lineCap = g.lineJoin = "round";
		for (const it of list) {
			let parts: Float64Array[];
			if (it.xy && it.face === c.face) {
				const [x0, y0, x1, y1] = it.box; if (x0 * n - c.ix > 1 + m || x1 * n - c.ix < -m || y0 * n - c.iy > 1 + m || y1 * n - c.iy < -m) continue;
				// 引いて数画素になった物は、箱で塗る（1 つずつ縁を引くと遅い）
				if (it.type === 2 && (x1 - x0) * n * TEX < SMALL && (y1 - y0) * n * TEX < SMALL) { any = true; g.fillStyle = it.color!; g.globalAlpha = Math.min(1, fill * 1.7); g.fillRect((x0 * n - c.ix) * TEX, (y0 * n - c.iy) * TEX, Math.max(1, (x1 - x0) * n * TEX), Math.max(1, (y1 - y0) * n * TEX)); g.globalAlpha = 1; continue; }
				parts = it.xy.map(p => p.map((v, i) => (v * n - (i % 2 ? c.iy : c.ix)) * TEX));
			} else {
				let a = Infinity, b = Infinity, d = -Infinity, e = -Infinity;
				const ll = it.ll ?? it.xy!.map(p => { const q = new Float64Array(p.length); for (let i = 0; i < p.length; i += 2) [q[i], q[i + 1]] = xyfToLonLat(it.face, p[i], p[i + 1]) as LonLat; return q; });
				parts = ll.map(p => { const q = new Float64Array(p.length); for (let i = 0; i < p.length; i += 2) { const [u, v] = z(p[i], p[i + 1]); q[i] = u * TEX; q[i + 1] = v * TEX; a = Math.min(a, u); b = Math.min(b, v); d = Math.max(d, u); e = Math.max(e, v); } return q; });
				if (a > 1 + m || d < -m || b > 1 + m || e < -m) continue;
			}
			any = true; g.beginPath(); g.fillStyle = g.strokeStyle = it.color!;
			if (it.type === 0) {
				for (const p of parts) for (let i = 0; i < p.length; i += 2) { g.save(); g.translate(p[i], p[i + 1]); g.transform(jd / det, -jb / det, -jc / det, ja / det, 0, 0); g.beginPath(); g.arc(0, 0, radius * dpr, 0, 7); g.fill(); g.strokeStyle = "#fff"; g.lineWidth = dpr; g.stroke(); g.restore(); }
				continue;
			}
			for (const p of parts) { for (let i = 0; i < p.length; i += 2) if (i) g.lineTo(p[i], p[i + 1]); else g.moveTo(p[i], p[i + 1]); if (it.type === 2) g.closePath(); }
			if (it.type === 2 && fill > 0) { g.globalAlpha = fill; g.fill("evenodd"); g.globalAlpha = 1; }
			if (width > 0) { g.save(); pen(); g.lineWidth = width * dpr; g.stroke(); g.restore(); }
		}
		return any;
	}
}
/** 重ねる物の全部 */
export class Overlays {
	private list: Reader[] = [];
	/** 目録を読む。読めない物は無い物として続け、わけを problems に足す */
	async open(from: Overlay[], problems: string[]): Promise<{ names: string[]; attribution: string[]; notes: string[] }> {
		const got = await Promise.all(from.map(async o => {
			try {
				const net = versioned((u, q) => again(() => fetch(u, q))), r = await net.fetch(o.url + "index.json"); if (!r.ok) throw new Error(`HTTP ${r.status}`);
				const index = await r.json() as Index; if (index.kind !== "geopbf-tiles") throw new Error(`kind is ${index.kind}, not geopbf-tiles`); return new Reader(o, index, net.fetch);
			} catch (e) { problems.push(`${o.url}: ${(e as Error).message}`); return null; }
		}));
		this.list = got.filter(r => !!r);
		return { names: this.list.map(r => r.index.name ?? ""), attribution: this.list.flatMap(r => r.index.attribution ? [r.index.attribution] : []), notes: this.list.flatMap(r => r.index.notes ? [r.index.notes] : []) };
	}
	/** 地面の 1 枚に貼る絵。何も掛からなければ null */
	async picture(order: number, npix: number, dpr: number): Promise<{ image: ImageBitmap | null; lost: boolean }> {
		if (!this.list.length) return { image: null, lost: false };
		const all = await Promise.all(this.list.map(async r => r.coarse(order) ? { list: NONE, ...await r.cells().then(cells => ({ cells, lost: false }), () => ({ cells: [], lost: true })) } : { cells: [], ...await r.around(order, npix) })), lost = all.some(a => a.lost); if (!all.some(a => a.list.length || a.cells.length)) return { image: null, lost };
		const cv = new OffscreenCanvas(TEX, TEX), g = cv.getContext("2d")!; let any = false;
		this.list.forEach((r, i) => { if (all[i].cells.length ? paintCells(g, all[i].cells, r.index.overview!.order, order, npix, TEX) : r.paint(g, all[i].list, order, npix, dpr)) any = true; });
		return { image: any ? cv.transferToImageBitmap() : null, lost };
	}
}
