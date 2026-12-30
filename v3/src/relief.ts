// 別の標高データ（worker の中）：MapLibre の raster-dem（XYZ・PMTiles の絵に高さを書いた物）と quantized-mesh を、地面の 1 枚ごとに引き直す。値の無い所は、いつもの標高の束のまま。
// どちらも「段 z の世界に並んだ画素」として読む（quantized-mesh は、タイルごとに画素へ焼いてから）。
import { again, Heights, Lru } from "./data.ts";
import { geoidOf } from "./geoid.ts";
import type { Geoid } from "./geoid.ts";
import { clamp, EARTH_A, tilePoint, tileSide } from "./math.ts";
import { pull } from "./pull.ts";
import { address, gunzip, mercX, mercY, openPMTiles } from "./mercator.ts";
import { bakeMesh, decodeMesh, layerOf, stocked } from "./qmesh.ts";

export type Encoding = "terrarium" | "mapbox" | "gsi";
export interface Relief {
	/** raster＝{z}/{x}/{y} の URL か PMTiles・mesh＝quantized-mesh の layer.json */ type: "raster" | "mesh";
	url: string;
	credit?: string;
	encoding?: Encoding;
	/** 1 枚の画素（既定 256。読む段を決める） */ size?: number;
	/** 高さの強調（倍） */ stretch?: number;
	minZoom?: number;
	maxZoom?: number;
	/** 書いてある高さが楕円体からの物なら、ジオイド高の格子（EGM96）の URL */ geoid?: string;
}
interface Pixels {
	n: number;
	h: Float32Array;
}
interface Pyramid {
	minZoom: number;
	maxZoom: number;
	credit?: string;
	bounds: [number, number, number, number] | null;
	/** 段 0 の横の枚数 */ wide: 1 | 2;
	/** 1 枚の画素（読む前の見込み） */ size: number;
	lift: Geoid | null;
	tile(z: number, x: number, y: number): Promise<Pixels | null>;
}

/** 絵の画素 → 高さ（m）。透けた画素と、地理院の「無効」は NaN */
export function decodeHeights(px: ArrayLike<number>, how: Encoding): Float32Array {
	const out = new Float32Array(px.length / 4);
	for (let i = 0, j = 0; i < out.length; i++, j += 4) {
		const r = px[j],
			g = px[j + 1],
			b = px[j + 2],
			v = r * 65536 + g * 256 + b;
		out[i] = !px[j + 3]
			? NaN
			: how === "mapbox"
				? v * 0.1 - 10000
				: how === "gsi"
					? v === 8388608
						? NaN
						: (v < 8388608 ? v : v - 16777216) * 0.01
					: v / 256 - 32768;
	}
	return out;
}
/** 絵 → RGBA。canvas は色を触ることがある（V2 で、まれに 256 m ずれた）ので、在れば ImageDecoder で読む */
async function rgba(b: Uint8Array): Promise<{ n: number; px: Uint8Array | Uint8ClampedArray }> {
	const type = b[0] === 0x89 ? "image/png" : b[0] === 0x52 ? "image/webp" : null,
		D = (globalThis as { ImageDecoder?: new (o: object) => { decode(): Promise<{ image: VideoFrame }>; close(): void } }).ImageDecoder;
	if (type && D)
		try {
			const d = new D({ data: b, type, colorSpaceConversion: "none", premultiplyAlpha: "none" }),
				{ image } = await d.decode();
			try {
				const n = image.codedWidth,
					px = new Uint8Array(n * image.codedHeight * 4);
				await image.copyTo(px, { format: "RGBA", layout: [{ offset: 0, stride: n * 4 }] });
				return { n, px };
			} finally {
				image.close();
				d.close();
			}
		} catch {
			/* canvas で */
		}
	const im = await createImageBitmap(new Blob([b as BlobPart]), { premultiplyAlpha: "none", colorSpaceConversion: "none" }),
		n = im.width,
		g = new OffscreenCanvas(n, im.height).getContext("2d", { willReadFrequently: true })!;
	g.drawImage(im, 0, 0);
	im.close();
	return { n, px: g.getImageData(0, 0, n, n).data };
}
const get = (url: string, headers?: Record<string, string>): Promise<Uint8Array | null> =>
	again(() => pull(url, { credentials: "omit", ...(headers && { headers }) })).then(async (r) => {
		if (r.ok && r.status !== 204) return new Uint8Array(await r.arrayBuffer());
		if (r.status < 500 && r.status !== 429) return null;
		throw new Error(`HTTP ${r.status}`);
	});
/** quantized-mesh の 1 枚を焼く画素の数 */
const BAKED = 128;
async function open(r: Relief): Promise<Pyramid> {
	const [own, geoid] = await Promise.all([
		r.type === "mesh" ? mesh(r) : raster(r),
		r.geoid
			? get(r.geoid).then((b) => {
					if (!b) throw new Error("the geoid grid cannot be read");
					return geoidOf(b as BlobPart);
				})
			: null,
	]);
	return { ...own, lift: geoid, credit: r.credit ?? own.credit };
}
async function raster(r: Relief): Promise<Omit<Pyramid, "lift">> {
	const pm = /\.pmtiles(\?|$)/i.test(r.url) ? await openPMTiles(r.url) : null,
		minZoom = pm?.minZoom ?? r.minZoom ?? 0;
	return {
		minZoom,
		maxZoom: Math.max(minZoom, pm?.maxZoom ?? r.maxZoom ?? 14),
		bounds: pm?.bounds ?? null,
		wide: 1,
		size: r.size ?? 256,
		async tile(z, x, y) {
			const b = await (pm ? pm.read(z, x, y) : get(address(r.url, z, x, y)));
			if (!b?.length) return null;
			const { n, px } = await rgba(b);
			return { n, h: decodeHeights(px, r.encoding ?? "terrarium") };
		},
	};
}
async function mesh(r: Relief): Promise<Omit<Pyramid, "lift">> {
	const b = await get(r.url);
	if (!b) throw new Error("layer.json cannot be read");
	const l = layerOf(JSON.parse(new TextDecoder().decode(b)), r.url);
	return {
		minZoom: l.minZoom,
		maxZoom: Math.min(l.maxZoom, r.maxZoom ?? 99),
		credit: l.attribution || undefined,
		bounds: l.bounds,
		wide: 2,
		size: BAKED,
		async tile(z, x, north) {
			const y = 2 ** z - 1 - north;
			if (!stocked(l, z, x, y)) return null;
			const d = await get(
					l.tiles[(x + y) % l.tiles.length].replace(/\{(z|x|y|version)\}/g, (_, k: string) =>
						String({ z, x, y, version: l.version }[k]),
					),
					{ Accept: "application/vnd.quantized-mesh,application/octet-stream;q=0.9,*/*;q=0.01" },
				),
				m = d && decodeMesh(await gunzip(d));
			return m && { n: BAKED, h: bakeMesh(m, BAKED) };
		},
	};
}

/** 地面の 1 枚を何画素の格子で持つか・1 枚のために読むタイルの上限・無い所を何段粗くまでさかのぼるか */
const N = 128,
	MOST = 24,
	BACK = 3;
export class ReliefReader {
	private from: Promise<Pyramid>;
	private stretch: number;
	private tiles = new Lru<Pixels | null>(32);
	private made = new Lru<Heights>(48);
	constructor(r: Relief) {
		this.stretch = r.stretch ?? 1;
		this.from = open(r);
		this.from.catch(() => {});
	}
	/** 目録を読み終える（読めなければ投げる）。返り＝出典 */
	async open(): Promise<string | undefined> {
		return (await this.from).credit;
	}
	/** own＝いつもの標高 */
	async heights(order: number, npix: number, own: () => Promise<Heights>): Promise<Heights> {
		let p: Pyramid;
		try {
			p = await this.from;
		} catch {
			return own();
		}
		const key = order + "/" + npix;
		let lost = false;
		const h = await this.made.get(key, async () => {
			const r = await this.draw(p, order, npix, own);
			lost = r.lost;
			return r.h;
		});
		if (lost) this.made.drop(key);
		return h;
	}
	private async draw(p: Pyramid, order: number, npix: number, own: () => Promise<Heights>): Promise<{ h: Heights; lost: boolean }> {
		const W = N + 1,
			at = tilePoint(order, npix),
			X = new Float64Array(W * W),
			Y = new Float64Array(W * W),
			out = new Float32Array(W * W).fill(NaN),
			spots = new Float64Array(2 * W * W),
			[, lat0] = at(0.5, 0.5),
			b = p.bounds;
		let left: number[] = [],
			lost = false;
		for (let r = 0, i = 0; r < W; r++)
			for (let c = 0; c < W; c++, i++) {
				const [lon, lat] = at(c / N, r / N);
				spots[2 * i] = lon;
				spots[2 * i + 1] = lat;
				X[i] = p.wide === 1 ? mercX(lon) : lon / 360 + 0.5;
				Y[i] = p.wide === 1 ? mercY(lat) : 0.5 - lat / 180;
				if (
					Y[i] >= 0 &&
					Y[i] < 1 &&
					!(p.wide === 1 && Math.abs(lat) > 85.06) &&
					!(b && (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]))
				)
					left.push(i);
			}
		const cell = tileSide(order) / N,
			round = (2 * Math.PI * EARTH_A * (p.wide === 1 ? Math.cos((lat0 * Math.PI) / 180) : 1)) / p.wide / p.size,
			best = clamp(Math.round(Math.log2(round / cell)), p.minZoom, p.maxZoom);
		let fine = 0;
		for (let z = best; left.length && z >= Math.max(p.minZoom, best - BACK); z--) {
			const nx = p.wide * 2 ** z,
				ny = 2 ** z,
				need = new Map<number, [number, number]>(),
				reach = 1.5 / p.size;
			for (const i of left) {
				const x = X[i] * nx,
					y = Y[i] * ny;
				for (let v = Math.max(0, Math.floor(y - reach)); v <= Math.min(ny - 1, Math.floor(y + reach)); v++)
					for (let u = Math.floor(x - reach); u <= Math.floor(x + reach); u++) {
						const m = ((u % nx) + nx) % nx;
						need.set(v * nx + m, [m, v]);
					}
				if (need.size > MOST) break;
			}
			if (need.size > MOST) continue;
			const got = new Map<number, Pixels>();
			await Promise.all(
				[...need].map(async ([k, [x, y]]) => {
					const t = await this.tiles
						.get(z + "/" + k, () => p.tile(z, x, y))
						.catch(() => {
							lost = true;
							return null;
						});
					if (t) got.set(k, t);
				}),
			);
			if (!got.size) continue;
			const S = [...got.values()][0].n,
				gx = nx * S,
				gy = ny * S,
				soft = (round * p.size) / S / 2 ** z > cell;
			fine ||= tileSide(order) / ((round * p.size) / S / 2 ** z);
			const pixel = (x: number, y: number): number => {
				if (y < 0 || y >= gy) return NaN;
				const u = ((x % gx) + gx) % gx,
					a = Math.floor(u / S),
					c = Math.floor(y / S),
					t = got.get(c * nx + a);
				return t && t.n === S ? t.h[(y - c * S) * S + u - a * S] : NaN;
			};
			left = left.filter((i) => {
				const v = blend(pixel, X[i] * gx - 0.5, Y[i] * gy - 0.5, soft);
				if (Number.isNaN(v)) return true;
				out[i] = v;
				return false;
			});
		}
		const filled = out.some((v) => !Number.isNaN(v));
		if (!filled) return { h: await own(), lost };
		if (p.lift) for (let i = 0; i < out.length; i++) out[i] -= p.lift(spots[2 * i], spots[2 * i + 1]);
		if (out.some(Number.isNaN)) {
			const o = await own();
			for (let i = 0; i < out.length; i++) if (Number.isNaN(out[i])) out[i] = o.at((i % W) / N, Math.floor(i / W) / N);
		}
		if (this.stretch !== 1) for (let i = 0; i < out.length; i++) out[i] *= this.stretch;
		return { h: new Sheet(out, clamp(Math.round(fine), 16, N)), lost };
	}
}
/** 画素の間の値：細かい方へ引く時は双一次、引き伸ばす時は 2 次の B スプライン（data.ts と同じ）。真ん中の画素に値が無ければ NaN、隣だけが無ければ在る物で */
export function blend(pixel: (x: number, y: number) => number, x: number, y: number, soft: boolean): number {
	const i = Math.round(x),
		j = Math.round(y);
	if (Number.isNaN(pixel(i, j))) return NaN;
	let sum = 0,
		all = 0;
	const add = (px: number, py: number, w: number): void => {
		const v = w ? pixel(px, py) : NaN;
		if (!Number.isNaN(v)) {
			sum += v * w;
			all += w;
		}
	};
	if (soft) {
		const w = (f: number) => [(0.5 - f) ** 2 / 2, 0.75 - f * f, (0.5 + f) ** 2 / 2],
			p = w(x - i),
			q = w(y - j);
		for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) add(i + c - 1, j + r - 1, p[c] * q[r]);
	} else {
		const a = Math.floor(x),
			b = Math.floor(y),
			u = x - a,
			v = y - b;
		add(a, b, (1 - u) * (1 - v));
		add(a + 1, b, u * (1 - v));
		add(a, b + 1, (1 - u) * v);
		add(a + 1, b + 1, u * v);
	}
	return sum / all;
}
/** 地面の 1 枚ぶんの高さ（縁の点まで持つ＝隣のタイルと、縁で同じ値になる） */
class Sheet extends Heights {
	private h: Float32Array;
	override readonly pixels: number;
	constructor(h: Float32Array, pixels: number) {
		super(null, 0, 0);
		this.h = h;
		this.pixels = pixels;
	}
	override clampU(u: number): number {
		return clamp(u, 0, 1);
	}
	override clampV(v: number): number {
		return clamp(v, 0, 1);
	}
	override at(u: number, v: number): number {
		const x = clamp(u, 0, 1) * N,
			y = clamp(v, 0, 1) * N,
			i = Math.min(N - 1, x | 0),
			j = Math.min(N - 1, y | 0),
			a = x - i,
			b = y - j,
			k = j * (N + 1) + i,
			{ h } = this;
		return (h[k] * (1 - a) + h[k + 1] * a) * (1 - b) + (h[k + N + 1] * (1 - a) + h[k + N + 2] * a) * b;
	}
}
