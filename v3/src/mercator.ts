// メルカトルのタイル（worker の中）：XYZ・PMTiles・MBTiles を読み、地面の 1 枚（HEALPix の升）ごとに投影し直して貼る。EqualTiles の読み手（data.ts）とは別の口。
// 絵のタイルは画素を引き直す。ベクトルタイル（MVT）は経緯度に戻して、重ねるデータと同じ筆（overlay.ts）で描く。
import { decodeTile, zxyToTileId } from "geopbf/convert";
import { metersPerPixel } from "./camera.ts";
import { again, bunched, Lru } from "./data.ts";
import { pull } from "./pull.ts";
import { TEX } from "./ground.ts";
import { clamp, tilePoint, tileSide } from "./math.ts";
import { distance, items, paintItems, unfold } from "./overlay.ts";
import type { Feature, Item, Look } from "./overlay.ts";
import type { BrowserCog } from "geopbf/cog";
import type { Chart, Charts } from "./georef.ts";
import type { Pieces, Quilt } from "./quilt.ts";
import type { Sheet } from "./sheet.ts";

export interface Mercator {
	name: string;
	/** style＝外の地図の style（sheet.ts） */ type: "image" | "vector" | "style";
	sheet?: Sheet;
	/** ベクトルタイルの中身が MVT でなく MLT（MapLibre Tile） */ mlt?: boolean;
	minZoom: number;
	maxZoom: number;
	/** 西・南・東・北 */ bounds?: [number, number, number, number];
	credit?: string;
	/** 絵のタイルの 1 辺（画素・既定 256） */ size?: number;
	/** どれか 1 つ：{z} {x} {y}（下から数えるなら {-y}。{quadkey}・{s}・WMS の {bbox-epsg-3857}・WMTS の {TileMatrix} {TileRow} {TileCol} も）の URL・PMTiles の URL か中身・番地の順に並べた中身（MBTiles から作る） */
	url?: string;
	pmtiles?: string | Blob;
	packed?: Packed;
	/** 位置を付けた IIIF の絵 */ charts?: Chart[];
	/** WMTS の段の名前（段の番号で引く） */ ids?: string[];
	/** above より細かい段は、GeoTIFF から要る所だけを読んで作る（絵だけ） */
	cog?: {
		from: string | Blob;
		above: number;
		stretch?: Awaited<ReturnType<BrowserCog["ensureStretch"]>>;
		look?: {
			/** 値の範囲 → 色 */ stretch?: [number, number];
			colormap?: string;
			/** "dualpol"＝2 つの偏波から色を作る */ composite?: string;
		};
		/** 署名の付いた URL が切れた時に、新しい物を作ってもらう口 */ renew?: string;
	};
	/** above より細かい段は、掛かる絵だけを開いて作る（KML の SuperOverlay） */ quilt?: Pieces;
	/** 濃さ（絵だけ・既定 1） */ alpha?: number;
	/** 無い所が多い束：無いタイルの代わりに、粗い段を読みに行かない */ sparse?: boolean;
	/** この上に重ねる絵 */ upon?: Mercator[];
}
/** 署名の付いた URL を読む。切れて 403 になったら、新しい URL を 1 度だけ作ってもらって読み直す。from が無ければ、初めに作ってもらう */
export function renewing(renew: string, from?: string): typeof fetch {
	let url = from,
		asking: Promise<void> | null = null;
	const fresh = (): Promise<void> =>
		(asking ??= fetch(renew, { credentials: "omit" })
			.then(async (r) => {
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				url = new URL("/proxy?url=" + encodeURIComponent(((await r.json()) as { download_url: string }).download_url), renew).href;
			})
			.finally(() => {
				asking = null;
			}));
	return async (_, init) => {
		if (!url) await fresh();
		const r = await fetch(url!, init);
		if (r.status !== 403) return r;
		await fresh();
		return fetch(url!, init);
	};
}
/** keys＝tileKey の小さい順・at＝その [始まり, 長さ] の並び */
export interface Packed {
	keys: Float64Array;
	at: Float64Array;
	body: Blob;
}
type Ctx = OffscreenCanvasRenderingContext2D;
type Read = (z: number, x: number, y: number) => Promise<Uint8Array | null>;

export const tileKey = (z: number, x: number, y: number): number => (4 ** z - 1) / 3 + y * 2 ** z + x;
export const mercX = (lon: number): number => lon / 360 + 0.5;
export const mercY = (lat: number): number => 0.5 - Math.asinh(Math.tan((clamp(lat, -89.9, 89.9) * Math.PI) / 180)) / (2 * Math.PI);
export const lonOf = (x: number): number => (x - 0.5) * 360,
	latOf = (y: number): number => (Math.atan(Math.sinh((0.5 - y) * 2 * Math.PI)) * 180) / Math.PI;

export const gunzip = async (b: Uint8Array): Promise<Uint8Array> =>
	b[0] === 0x1f && b[1] === 0x8b
		? new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer())
		: b;
interface Entry {
	tileId: number;
	offset: number;
	length: number;
	/** 0＝下の目録 */ runLength: number;
}
/** PMTiles の目録：番地の差・続く数・長さ・始まり、の 4 列 */
export function directory(b: Uint8Array): Entry[] {
	let at = 0;
	const next = (): number => {
		let v = 0,
			k = 1;
		for (;;) {
			if (at >= b.length) throw new Error("the PMTiles directory is cut short");
			const c = b[at++];
			v += (c & 127) * k;
			if (c < 128) return v;
			k *= 128;
		}
	};
	const out: Entry[] = [],
		n = next();
	let id = 0;
	for (let i = 0; i < n; i++) out.push({ tileId: (id += next()), offset: 0, length: 0, runLength: 0 });
	for (const e of out) e.runLength = next();
	for (const e of out) e.length = next();
	out.forEach((e, i) => {
		const v = next();
		e.offset = v ? v - 1 : out[i - 1].offset + out[i - 1].length;
	});
	return out;
}
/** 隣り合うタイルは 1 本にまとめる（配り手には、頼みの数に上限の在る物が在る）。同じ URL への Range は控えを通さずに並べて取る */
const net = bunched((u, o) => again(() => fetch(u, o)));
/** PMTiles（v3）の頭と読み口。要る所だけを Range で（手元の Blob は切り出しで）読む */
export async function openPMTiles(from: string | Blob): Promise<{
	type: "image" | "vector" | null;
	mlt: boolean;
	minZoom: number;
	maxZoom: number;
	bounds: [number, number, number, number];
	metadata: Record<string, unknown>;
	read: Read;
}> {
	const range = async (at: number, n: number): Promise<Uint8Array> => {
		if (from instanceof Blob) return new Uint8Array(await from.slice(at, at + n).arrayBuffer());
		const r = await net(from, { headers: { Range: `bytes=${at}-${at + n - 1}` }, cache: "no-store" });
		if (r.status !== 206) {
			void r.body?.cancel();
			throw new Error(r.ok ? "the server does not answer range requests" : `HTTP ${r.status}`);
		}
		return new Uint8Array(await r.arrayBuffer());
	};
	const h = await range(0, 16384),
		v = new DataView(h.buffer, h.byteOffset, h.length),
		n = (at: number) => Number(v.getBigUint64(at, true)),
		deg = (at: number) => v.getInt32(at, true) / 1e7;
	if (h.length < 127 || new TextDecoder().decode(h.subarray(0, 7)) !== "PMTiles" || h[7] !== 3)
		throw new Error("this is not a PMTiles (v3) file");
	if (h[97] > 2 || h[98] > 2) throw new Error("this PMTiles uses a compression that a browser cannot read");
	const part = async (at: number, len: number) => gunzip(at + len <= h.length ? h.subarray(at, at + len) : await range(at, len)),
		root = directory(await part(n(8), n(16))),
		leaves = new Lru<typeof root>(32),
		leafAt = n(40),
		dataAt = n(56);
	const find = (l: typeof root, id: number) => {
		let a = 0,
			b = l.length - 1;
		while (a <= b) {
			const m = (a + b) >> 1;
			if (l[m].tileId <= id) a = m + 1;
			else b = m - 1;
		}
		const e = l[b];
		return e && (!e.runLength || id < e.tileId + e.runLength) ? e : null;
	};
	const metadata = await part(n(24), n(32))
		.then((b) => JSON.parse(new TextDecoder().decode(b)) as Record<string, unknown>)
		.catch(() => ({}));
	return {
		mlt: h[99] === 6,
		type: h[99] === 1 || h[99] === 6 ? "vector" : h[99] >= 2 && h[99] <= 5 ? "image" : null,
		minZoom: h[100],
		maxZoom: h[101],
		bounds: [deg(102), deg(106), deg(110), deg(114)],
		metadata,
		async read(z, x, y) {
			const id = zxyToTileId(z, x, y);
			let e = find(root, id);
			for (let i = 0; e && !e.runLength && i < 3; i++) {
				const { offset, length } = e;
				e = find(await leaves.get(String(offset), async () => directory(await part(leafAt + offset, length))), id);
			}
			return e && e.runLength ? range(dataAt + e.offset, e.length) : null;
		},
	};
}
function openPacked({ keys, at, body }: Packed): Read {
	return async (z, x, y) => {
		const k = tileKey(z, x, y);
		let a = 0,
			b = keys.length - 1;
		while (a < b) {
			const m = (a + b) >> 1;
			if (keys[m] < k) a = m + 1;
			else b = m;
		}
		return keys[a] === k ? new Uint8Array(await body.slice(at[2 * a], at[2 * a] + at[2 * a + 1]).arrayBuffer()) : null;
	};
}
/** 型紙に番地を入れる */
export function address(url: string, z: number, x: number, y: number, ids?: string[]): string {
	const n = 2 ** z,
		half = 6378137 * Math.PI,
		w = (2 * half) / n,
		box = () => [x * w - half, half - (y + 1) * w, (x + 1) * w - half, half - y * w].join(","),
		quad = () => {
			let q = "";
			for (let i = z - 1; i >= 0; i--) q += ((y >> i) & 1) * 2 + ((x >> i) & 1);
			return q || "0";
		};
	return url.replace(/\{(z|x|y|-y|s|q|quadkey|bbox-epsg-3857|TileMatrix|TileRow|TileCol|width|height)\}/g, (_, k: string) =>
		String(
			k === "z"
				? z
				: k === "x" || k === "TileCol"
					? x
					: k === "y" || k === "TileRow"
						? y
						: k === "-y"
							? n - 1 - y
							: k === "s"
								? "abc"[(x + y) % 3]
								: k === "TileMatrix"
									? encodeURIComponent(ids?.[z] ?? z)
									: k === "width" || k === "height"
										? 256
										: k === "bbox-epsg-3857"
											? box()
											: quad(),
		),
	);
}
const openUrl =
	(url: string, ids?: string[]): Read =>
	async (z, x, y) => {
		const r = await again(() => pull(address(url, z, x, y, ids)));
		if (r.status === 404 || r.status === 204 || r.status === 410) return null;
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return new Uint8Array(await r.arrayBuffer());
	};

/** ベクトルタイルの色：層の名前から。分からない層は、名前ごとに決まった色 */
const KINDS: [RegExp, string][] = [
		[/water|ocean|river|lake|sea|coast|水|海|河/i, "#2f7fd0"],
		[/build|建物/i, "#8a6a55"],
		[/road|street|highway|transport|rail|path|道|鉄/i, "#d9822b"],
		[/bound|admin|border|境界/i, "#8b5fbf"],
		[/wood|forest|park|green|veg|land|earth|natural|緑/i, "#4f9d57"],
	],
	OTHERS = ["#d1495b", "#00798c", "#edae49", "#30638e", "#9b5de5", "#5a8f29", "#c8553d", "#3d5a80"];
export const colorOf = (layer: string): string =>
	KINDS.find(([r]) => r.test(layer))?.[1] ?? OTHERS[[...layer].reduce((n, c) => (n * 31 + c.codePointAt(0)!) >>> 0, 7) % OTHERS.length];
const lookFor = (layer: string): Look => {
	const c = colorOf(layer);
	return { fill: c, alpha: 0.3, line: c, lineAlpha: 0.75, width: 1, dot: c };
};

export interface Drawn {
	item: Item;
	layer: string;
	props: Record<string, unknown>;
	id?: unknown;
	shape: Feature["shapes"][number];
}
/** 絵を引き直す時、メルカトルの位置を正しく出す間隔（画素）。間は 1 次で埋める */
const STEP = 8,
	N = TEX / STEP;
/** 地面の 1 枚のために読むタイルの数の上限。これより多く要る＝束の一番粗い段でも細かすぎる所は、描かない */
const MOST = 64;

/** 地面の 1 枚の格子の、メルカトルの位置（x は日付変更線の向こうへ続く）と、真ん中の緯度 */
export function grid(order: number, npix: number): { X: Float64Array; Y: Float64Array; lat: number } {
	const at = tilePoint(order, npix),
		[lon0, lat0] = at(0.5, 0.5),
		X = new Float64Array((N + 1) ** 2),
		Y = new Float64Array((N + 1) ** 2);
	for (let r = 0, i = 0; r <= N; r++)
		for (let c = 0; c <= N; c++, i++) {
			const [lon, lat] = at(c / N, r / N);
			X[i] = mercX(lon0 + ((((lon - lon0 + 540) % 360) + 360) % 360) - 180);
			Y[i] = mercY(lat);
		}
	return { X, Y, lat: lat0 };
}
const CAP = 1 / 512;
/** メルカトルの絵の端（緯度 85.05 度）より極の側は、端の画素を極まで引き伸ばす */
const capped = (y: number): number => (y < CAP ? CAP * Math.exp((y - CAP) / 0.3) : y);
export class MercatorReader {
	private m: Mercator;
	private read: Promise<Read>;
	private images = new Lru<ImageBitmap | null>(96);
	private shapes = new Lru<Drawn[]>(48);
	private upon: MercatorReader[];
	constructor(m: Mercator) {
		this.m = m;
		this.upon = m.upon?.map((u) => new MercatorReader(u)) ?? [];
		this.read = m.packed
			? Promise.resolve(openPacked(m.packed))
			: m.pmtiles
				? openPMTiles(m.pmtiles).then((p) => p.read)
				: Promise.resolve(m.url ? openUrl(m.url, m.ids) : async () => null);
		this.read.catch(() => {});
	}
	private outside(z: number, x: number, y: number): boolean {
		const b = this.m.bounds,
			n = 2 ** z;
		return (
			y < 0 ||
			y >= n ||
			(!!b && (lonOf((x + 1) / n) < b[0] || lonOf(x / n) > b[2] || latOf(y / n) < b[1] || latOf((y + 1) / n) > b[3]))
		);
	}
	private charts: Promise<Charts> | null = null;
	private quilt: Promise<Quilt> | null = null;
	private tiff: Promise<BrowserCog> | null = null;
	private source(): Promise<BrowserCog> {
		const { from, stretch, look, renew } = this.m.cog!;
		return (this.tiff ??= import("geopbf/cog")
			.then((k) =>
				k.openCog(from, {
					worker: false,
					memBudget: 3.2e7,
					...look,
					...(stretch && { stretch }),
					...(renew && { fetch: renewing(renew) }),
				}),
			)
			.catch((e) => {
				this.tiff = null;
				throw e;
			}));
	}
	private image(z: number, x: number, y: number): Promise<ImageBitmap | null> {
		return this.images.get(z + "/" + x + "/" + y, async () => {
			const { cog, charts, quilt, size = 256 } = this.m;
			if (charts)
				return this.outside(z, x, y)
					? null
					: (await (this.charts ??= import("./georef.ts").then((k) => new k.Charts(charts)))).tile(z, x, y);
			if (cog && z > cog.above)
				return this.outside(z, x, y)
					? null
					: ((await this.source()).renderXYZ(z, x, y, { size: 256, format: "bitmap" }) as Promise<ImageBitmap | null>);
			if (quilt && z > quilt.above)
				return this.outside(z, x, y)
					? null
					: (await (this.quilt ??= import("./quilt.ts").then((k) => new k.Quilt(quilt.list)))).tile(z, x, y, size);
			const b = this.outside(z, x, y) ? null : await (await this.read)(z, x, y);
			return b?.length ? createImageBitmap(new Blob([b as BlobPart])) : null;
		});
	}

	/** order/npix の絵に描く口。何も無ければ draw は無い。lost＝読めなかったタイルが在る */
	async picture(order: number, npix: number, dpr: number): Promise<{ draw?: (g: Ctx) => boolean; lost: boolean }> {
		const {
			m: { alpha },
			upon,
		} = this;
		if (!upon.length && alpha === undefined) return this.one(order, npix, dpr);
		const [own, ...more] = await Promise.all([this.one(order, npix, dpr), ...upon.map((r) => r.picture(order, npix, dpr))]),
			all = [own, ...more].flatMap((p) => (p.draw ? [p.draw] : [])),
			thin = own.draw;
		return {
			lost: own.lost || more.some((p) => p.lost),
			...(all.length && {
				draw: (g: Ctx) =>
					all
						.map((d) => {
							g.save();
							if (d === thin) g.globalAlpha = alpha ?? 1;
							const any = d(g);
							g.restore();
							return any;
						})
						.some(Boolean),
			}),
		};
	}
	/** 絵のタイルが極まで続く時に、端の画素を極まで引き伸ばした Y */
	poles(Y: Float64Array): Float64Array {
		const { type, bounds } = this.m,
			[w, s, e, n] = bounds ?? [-180, -90, 180, 90];
		if (type === "vector" || e - w < 359.9) return Y;
		return Y.map((y) => (y > 0.5 ? (s < -85 ? 1 - capped(1 - y) : y) : n > 85 ? capped(y) : y));
	}
	private async one(order: number, npix: number, dpr: number): Promise<{ draw?: (g: Ctx) => boolean; lost: boolean }> {
		const { m } = this,
			{ X, Y: flat, lat } = grid(order, npix),
			Y = this.poles(flat),
			round = metersPerPixel(0) * 256 * Math.cos((lat * Math.PI) / 180),
			pixel = tileSide(order) / TEX,
			vector = m.type === "vector";
		const need = this.around(X, Y, Math.round(Math.log2(round / pixel / (vector ? 512 * dpr : (m.size ?? 256))) - (vector ? 0.2 : 0)));
		if (!need) return { lost: false };
		return vector ? this.vectors(need.list, need.z, order, npix, dpr) : this.pixels(need.list, need.z, X, Y);
	}
	/** 絵に掛かるタイル。want＝欲しい段（束に無ければ近い段・数が多すぎれば粗い段）。無ければ null */
	around(X: Float64Array, Y: Float64Array, want: number): { z: number; list: [number, number][] } | null {
		const { m } = this;
		let z = clamp(want, m.minZoom, m.maxZoom),
			need = this.need(X, Y, z);
		while (need.size > MOST && z > m.minZoom) need = this.need(X, Y, --z);
		return !need.size || need.size > MOST ? null : { z, list: [...need.values()] };
	}
	/** 絵に掛かる、段 z のタイル（x は日付変更線の向こうへ続く数） */
	private need(X: Float64Array, Y: Float64Array, z: number): Map<string, [number, number]> {
		const n = 2 ** z,
			out = new Map<string, [number, number]>(),
			W = N + 1,
			b = this.m.bounds,
			w = b ? mercX(b[0]) : 0,
			e = b ? mercX(b[2]) : 0,
			top = b ? mercY(b[3]) : 0,
			low = b ? mercY(b[1]) : 1;
		for (let r = 0; r < N; r++)
			for (let c = 0; c < N; c++) {
				const i = r * W + c,
					k = [i, i + 1, i + W, i + W + 1],
					x0 = Math.min(...k.map((j) => X[j])),
					x1 = Math.max(...k.map((j) => X[j])),
					y0 = Math.min(...k.map((j) => Y[j])),
					y1 = Math.max(...k.map((j) => Y[j]));
				if (y1 < top || y0 > low || x1 - x0 > 0.1) continue;
				const t = b ? Math.ceil(x0 - e) : 0,
					l = b ? Math.max(x0, w + t) : x0,
					r1 = b ? Math.min(x1, e + t) : x1; // 範囲の外は数えない（升がタイルよりずっと大きい時に、回りすぎない）
				for (let y = Math.floor(Math.max(y0, top) * n); y <= Math.floor(Math.min(y1, low) * n); y++)
					for (let x = Math.floor(l * n); x <= Math.floor(r1 * n); x++) {
						if (!this.outside(z, ((x % n) + n) % n, y)) out.set(x + "/" + y, [x, y]);
						if (out.size > MOST) return out;
					}
			}
		return out;
	}
	async pixels(
		need: [number, number][],
		z: number,
		X: Float64Array,
		Y: Float64Array,
	): Promise<{ draw?: (g: Ctx) => boolean; lost: boolean }> {
		let lost = false;
		const n = 2 ** z,
			x0 = Math.min(...need.map((t) => t[0])),
			y0 = Math.min(...need.map((t) => t[1])),
			w = Math.max(...need.map((t) => t[0])) - x0 + 1,
			h = Math.max(...need.map((t) => t[1])) - y0 + 1;
		const got = await Promise.all(
				need.map(async ([x, y]) => {
					// 無いタイルは、粗い段の同じ所を引き伸ばす
					const u = ((x % n) + n) % n;
					for (let d = 0; d <= (this.m.sparse ? 0 : Math.min(4, z - this.m.minZoom)); d++) {
						const im = await this.image(z - d, u >> d, y >> d).catch(() => {
							lost = true;
							return null;
						});
						if (im) return { x, y, d, im, u };
					}
					return null;
				}),
			),
			there = got.filter((g) => !!g);
		if (!there.length) return { lost };
		const S = Math.min(Math.max(...there.map((t) => t.im.width)), Math.floor(4096 / Math.max(w, h))),
			cv = new OffscreenCanvas(w * S, h * S),
			g = cv.getContext("2d", { willReadFrequently: true })!;
		for (const { x, y, d, im, u } of there) {
			const k = 2 ** d;
			g.drawImage(
				im,
				((u % k) * im.width) / k,
				((y % k) * im.height) / k,
				im.width / k,
				im.height / k,
				(x - x0) * S,
				(y - y0) * S,
				S,
				S,
			);
		}
		const out = redraw(g.getImageData(0, 0, w * S, h * S), X, Y, n * S, x0 * S, y0 * S);
		return {
			lost,
			draw(t) {
				const c = new OffscreenCanvas(TEX, TEX);
				c.getContext("2d")!.putImageData(out, 0, 0);
				t.drawImage(c, 0, 0);
				return true;
			},
		};
	}
	tile(z: number, x: number, y: number): Promise<Drawn[]> {
		return this.shapes.get(z + "/" + x + "/" + y, async () => {
			const b = await (await this.read)(z, x, y),
				n = 2 ** z;
			if (!b?.length) return [];
			return (this.m.mlt ? await fromMlt(await gunzip(b)) : decodeTile(await gunzip(b))).flatMap((l) => {
				const look = lookFor(l.name),
					shapes = l.features.flatMap((f) => {
						if (f.type < 1 || f.type > 3) return [];
						let rings = f.geometry;
						if (f.type === 1)
							rings = [
								rings.flat().filter((_, i, a) => {
									const j = i & ~1;
									return a[j] >= 0 && a[j] < l.extent && a[j + 1] >= 0 && a[j + 1] < l.extent;
								}),
							]; // 点は、余白の物を隣のタイルに任せる
						const parts = rings
							.filter((p) => p.length >= [2, 4, 6][f.type - 1])
							.map((p) => {
								const q = new Float64Array(p.length);
								for (let i = 0; i < p.length; i += 2) {
									q[i] = lonOf((x + p[i] / l.extent) / n);
									q[i + 1] = latOf((y + p[i + 1] / l.extent) / n);
								}
								return q;
							});
						return parts.length
							? [{ type: (f.type - 1) as 0 | 1 | 2, parts, props: f.props as Record<string, unknown>, id: f.id }]
							: [];
					});
				return items(shapes, {}).map((item, i): Drawn => ({
					item: { ...item, look },
					layer: l.name,
					props: shapes[i].props,
					id: shapes[i].id,
					shape: { type: shapes[i].type, parts: shapes[i].parts },
				}));
			});
		});
	}
	private async vectors(
		need: [number, number][],
		z: number,
		order: number,
		npix: number,
		dpr: number,
	): Promise<{ draw?: (g: Ctx) => boolean; lost: boolean }> {
		let lost = false;
		const n = 2 ** z,
			got = await Promise.all(
				need.map(async ([x, y]) => ({
					x: ((x % n) + n) % n,
					y,
					list: await this.tile(z, ((x % n) + n) % n, y).catch((): Drawn[] => {
						lost = true;
						return [];
					}),
				})),
			);
		if (!got.some((t) => t.list.length)) return { lost };
		const draw = (g: Ctx): boolean => {
			const uv = unfold(order, npix);
			let any = false;
			for (const { x, y, list } of got) {
				if (!list.length) continue;
				const style = { radius: 3 };
				g.save();
				if (need.length > 1) {
					// タイルは余白を持つ＝自分の枠で切る。切り口の線は余白の側に在るので出ない
					g.beginPath();
					const M = 24;
					for (const [a, b, c, d] of [
						[0, 0, 1, 0],
						[1, 0, 0, 1],
						[1, 1, -1, 0],
						[0, 1, 0, -1],
					])
						for (let i = 0; i < M; i++) {
							const [u, v] = uv(lonOf((x + a + (c * i) / M) / n), latOf((y + b + (d * i) / M) / n));
							if (!a && !b && !i) g.moveTo(u * TEX, v * TEX);
							else g.lineTo(u * TEX, v * TEX);
						}
					g.closePath();
					g.clip();
				}
				if (
					paintItems(
						g,
						list.flatMap((d) => (d.item.type ? [d.item] : [])),
						style,
						order,
						npix,
						dpr,
					)
				)
					any = true;
				g.restore();
				if (
					paintItems(
						g,
						list.flatMap((d) => (d.item.type ? [] : [d.item])),
						style,
						order,
						npix,
						dpr,
					)
				)
					any = true;
			}
			return any;
		};
		return { draw, lost };
	}
	/** 押した所の地物（ベクトルタイルだけ）。点・線・面の順、面は上の物 */
	async touch(lon: number, lat: number, reach: number): Promise<Feature | null> {
		const { m } = this;
		if (m.type !== "vector") return null;
		const z = clamp(
				Math.round(Math.log2((metersPerPixel(0) * Math.cos((lat * Math.PI) / 180)) / 2 / (reach / 8)) - 0.2),
				m.minZoom,
				m.maxZoom,
			),
			n = 2 ** z,
			x = Math.floor(mercX(lon) * n),
			y = Math.floor(mercY(lat) * n);
		if (this.outside(z, ((x % n) + n) % n, y)) return null;
		let best: { d: number; it: Drawn } | null = null;
		for (const it of await this.tile(z, ((x % n) + n) % n, y)) {
			const d = distance(it.shape, lon, lat);
			if (d <= reach && (!best || it.shape.type < best.it.shape.type || (it.shape.type === best.it.shape.type && d <= best.d)))
				best = { d, it };
		}
		return best && { layer: best.it.layer, props: best.it.props, shapes: [best.it.shape] };
	}
}
/** MLT を、MVT を解いた物と同じ形に */
async function fromMlt(b: Uint8Array): Promise<Pick<ReturnType<typeof decodeTile>[number], "name" | "extent" | "features">[]> {
	const { decodeMLT } = await import("@ortho-earth/tile-formats/decode");
	return Object.entries(decodeMLT(b)).map(([name, l]) => ({
		name,
		extent: l.extent,
		features: l.features.map(({ type, props, id, geom: { coords, ends } }) => ({
			id,
			type: { Point: 1, LineString: 2, Polygon: 3 }[type],
			props,
			geometry: ends.map((e, i) => Array.from(coords.subarray(ends[i - 1] ?? 0, e))),
		})),
	})) as never;
}
/** 絵を引き直す。X・Y＝間隔 STEP の格子の、メルカトルの位置（0〜1）。k＝世界の 1 辺の画素・ox, oy＝元の絵の左上 */
export function redraw(from: ImageData, X: Float64Array, Y: Float64Array, k: number, ox: number, oy: number): ImageData {
	const out = new ImageData(TEX, TEX),
		{ data: s, width: w, height: h } = from,
		t = out.data,
		W = N + 1;
	for (let r = 0; r < N; r++)
		for (let c = 0; c < N; c++) {
			const i = r * W + c,
				a = X[i],
				b = X[i + 1],
				d = X[i + W],
				e = X[i + W + 1],
				A = Y[i],
				B = Y[i + 1],
				D = Y[i + W],
				E = Y[i + W + 1];
			if (Math.max(a, b, d, e) - Math.min(a, b, d, e) > 0.1) continue;
			for (let v = 0; v < STEP; v++)
				for (let u = 0; u < STEP; u++) {
					const p = (u + 0.5) / STEP,
						q = (v + 0.5) / STEP,
						y = (A + (B - A) * p) * (1 - q) + (D + (E - D) * p) * q;
					if (y < 0 || y >= 1) continue;
					const sx = ((a + (b - a) * p) * (1 - q) + (d + (e - d) * p) * q) * k - ox - 0.5,
						sy = y * k - oy - 0.5;
					if (sx < -0.5 || sy < -0.5 || sx >= w - 0.5 || sy >= h - 0.5) continue;
					const x0 = Math.floor(sx),
						y0 = Math.floor(sy),
						fx = sx - x0,
						fy = sy - y0,
						l = x0 < 0 ? 0 : x0,
						m = x0 + 1 >= w ? w - 1 : x0 + 1,
						n = (y0 < 0 ? 0 : y0) * w,
						o = (y0 + 1 >= h ? h - 1 : y0 + 1) * w,
						i0 = (n + l) * 4,
						i1 = (n + m) * 4,
						i2 = (o + l) * 4,
						i3 = (o + m) * 4;
					// 透けた画素の色が混ざらないよう、濃さで重みを付ける
					const w0 = (1 - fx) * (1 - fy) * s[i0 + 3],
						w1 = fx * (1 - fy) * s[i1 + 3],
						w2 = (1 - fx) * fy * s[i2 + 3],
						w3 = fx * fy * s[i3 + 3],
						sum = w0 + w1 + w2 + w3;
					if (sum < 0.5) continue;
					const j = ((r * STEP + v) * TEX + c * STEP + u) * 4;
					for (let z = 0; z < 3; z++) t[j + z] = (s[i0 + z] * w0 + s[i1 + z] * w1 + s[i2 + z] * w2 + s[i3 + z] * w3) / sum;
					t[j + 3] = sum;
				}
		}
	return out;
}
