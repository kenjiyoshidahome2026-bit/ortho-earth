// 束を読む（worker の中）：地図の層・標高・建物を、「この番地のタイル」に要る形で渡す。
import { missed } from "./missed.ts";
import { decodeTile } from "@maplibre/mlt";
import { decodeHpxDemDiff, hpxDemDiffDiv, hpxDemDiffV3, hpxDemDiffWidth, hpxUpsampleQuadrant, hpxUpsampleSub } from "equaltiles/hpxd";
import { cellOf } from "equaltiles";
import { PMTiles, openBundle } from "equaltiles/reader";
import type { Bundle } from "equaltiles/reader";
import { COARSE_BODY, keepCoarse } from "./coarse.ts";
import { clamp } from "./math.ts";
import { decodeMvt } from "./mvt.ts";
import type { Relief, ReliefReader } from "./relief.ts";
import type { Sources } from "./sources.ts";

/** 地物：座標はタイルの中の 0〜1（y は上向き） */
export interface Feature {
	/** 0 点・1 線・2 面 */ type: number;
	props: Record<string, any>;
	/** 点の列・線・環。x, y, x, y … */ parts: Float32Array[];
	box: [number, number, number, number];
}
/** 三角形のメッシュの建物。xy＝タイルの中の 0〜1・z＝足元からの m */
export interface Mesh {
	xy: Float32Array;
	z: Float32Array;
	tris: Uint32Array;
	ground: number | null;
	/** 属性（要る時だけ読む） */ props(): Record<string, unknown>;
}
export interface Layer {
	features: Feature[];
	meshes: Mesh[];
}
type Tile = Map<string, Layer>;
/** 祖先のタイルと、その中でこのタイルが占める窓 */
export interface Found<T> {
	order: number;
	data: T;
}

/** 使った順に古い物から捨てる控え。失敗した物は残さない */
export class Lru<T> {
	private m = new Map<string, Promise<T>>();
	private max: number;
	constructor(max: number) {
		this.max = max;
	}
	get(key: string, make: () => Promise<T>): Promise<T> {
		let p = this.m.get(key);
		if (p) this.m.delete(key);
		else {
			p = make();
			p.catch(() => this.m.delete(key));
		}
		this.m.set(key, p);
		if (this.m.size > this.max) this.m.delete(this.m.keys().next().value!);
		return p;
	}
	drop(key: string): void {
		this.m.delete(key);
	}
}
/** タイルを取る fetch。Chrome は同じ URL への Range を 1 本ずつしか送らない（HTTP の控えの鍵が同じ）＝控えを通さずに並べて取る。
 *  v2 の実測：16 本同時が 3.8 秒 → 0.3〜0.4 秒（docs/design/healpix.md 6 節） */
const parallel: typeof fetch = (u, o) => again(() => fetch(u, o?.headers && "Range" in o.headers ? { ...o, cache: "no-store" } : o));
/** 同じ時に頼まれた、同じ書庫の隣り合う Range を 1 本にまとめる（子のタイルは書庫の中で並んでいる）。まとめて取れなければ（オフラインの控えは 1 枚ずつ）、元の形で頼む */
export const bunched = (get: typeof fetch, gap = 32768, most = 2 ** 20): typeof fetch => {
	interface Ask {
		from: number;
		to: number;
		o?: RequestInit;
		ok: (r: Response | Promise<Response>) => void;
	}
	const waiting = new Map<string, Ask[]>();
	const flush = (url: string): void => {
		const list = waiting.get(url)!.sort((a, b) => a.from - b.from);
		waiting.delete(url);
		for (let i = 0; i < list.length;) {
			const first = list[i],
				group = [first];
			let end = first.to;
			while (++i < list.length && list[i].from - end <= gap && Math.max(end, list[i].to) - first.from < most) {
				group.push(list[i]);
				end = Math.max(end, list[i].to);
			}
			const alone = (a: Ask) => a.ok(get(url, a.o));
			if (group.length === 1) {
				alone(first);
				continue;
			}
			void get(url, { ...first.o, headers: { Range: `bytes=${first.from}-${end}` } })
				.then(async (r) => {
					if (r.status === 403) {
						for (const a of group) a.ok(new Response(null, { status: 403 }));
						return;
					}
					if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
					const b = await r.arrayBuffer();
					for (const a of group) a.ok(new Response(b.slice(a.from - first.from, a.to - first.from + 1), { status: 206 }));
				})
				.catch(() => group.forEach(alone));
		}
	};
	return (u, o) => {
		const url = String(u),
			m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(o?.headers).get("range") ?? "");
		if (!m) return get(u, o);
		return new Promise((ok) => {
			const l = waiting.get(url),
				a = { from: +m[1], to: +m[2], o, ok };
			if (l) l.push(a);
			else {
				waiting.set(url, [a]);
				setTimeout(flush, 4, url);
			}
		});
	};
};
/** 途切れた・混んでいる（429・5xx）なら、少し待って 1 度だけ取り直す */
export const again = async (get: () => Promise<Response>, wait = 600): Promise<Response> => {
	const r = await get().catch(missed(null, "catalog"));
	if (r && r.status !== 429 && r.status < 500) return r;
	await new Promise((done) => setTimeout(done, wait * (1 + Math.random())));
	return get();
};
interface Kept {
	file: string;
	bytes?: number;
}
const nameOf = (url: string): string => url.slice(url.lastIndexOf("/") + 1);
/** 版の印を URL に付ける fetch：上げ直した束を、配信の途中やブラウザーに残った前の版で読まない（同じ URL の写しは約 4 時間残る）。
 *  目録＝5 分ごとに変わる印・中身＝焼いた時刻と大きさ（unmap-equaltiles と同じ形＝エッジの控えも共に使う） */
export const versioned = (
	get: typeof fetch,
): { fetch: typeof fetch; know(catalog: { made?: string; faces?: (number | Kept)[]; parts?: { files: Kept[] } }): void } => {
	let made = "",
		bytes = new Map<string, number>(),
		known = false;
	return {
		fetch: (u, o) => {
			const url = String(u),
				file = nameOf(url);
			if (/^index[^/]*\.json$/.test(file)) return get(`${url}?t=${Math.floor(Date.now() / 300e3)}`, o);
			return get(known ? `${url}?v=${encodeURIComponent(`${made}-${bytes.get(file) ?? 0}`)}` : url, o);
		},
		know(c) {
			known = true;
			made = c.made ?? "";
			bytes = new Map(
				[...(c.faces ?? []), ...(c.parts?.files ?? [])].flatMap((f) =>
					typeof f === "number" ? [] : [[nameOf(f.file), f.bytes ?? 0] as [string, number]],
				),
			);
		},
	};
};
/** 束を開く。equaltiles の読み手は、書庫の頭を読み損ねるとその失敗を持ち続ける＝1 度途切れた所が二度と出ない。失敗したら開き直した物に替える */
const openFast = async (url: string, get?: typeof fetch): Promise<Bundle> => {
	const b = await openOnce(url, get);
	let read = b.tile.bind(b),
		opening = false;
	b.tile = (order, npix) =>
		read(order, npix).catch((e) => {
			if (!opening) {
				opening = true;
				void openOnce(url, get)
					.then(
						(n) => {
							read = n.tile.bind(n);
						},
						() => {},
					)
					.finally(() => {
						opening = false;
					});
			}
			throw e;
		});
	return b;
};
/** 束を、控えも開き直しも無しに開く（保存の側も使う＝同じ頼み方になる） */
export const openOnce = async (url: string, get: typeof fetch = parallel): Promise<Bundle> => {
	const net = versioned(get),
		b = await openBundle(url, { fetch: net.fetch }),
		parts = b.catalog.parts;
	net.know(b.catalog as Parameters<typeof net.know>[0]);
	if (!parts) return b;
	// 小分けの束（parts）は数万個のファイル＝並びを毎回なめずに番地で引く
	const {
		order: P,
		minOrder,
		files,
	} = parts as { order: number; minOrder: number; files: { face: number; ix: number; iy: number; file: string }[] };
	const key = (f: number, x: number, y: number) => (f * 2 ** P + x) * 2 ** P + y,
		at = new Map(files.map((f) => [key(f.face, f.ix, f.iy), f.file])),
		open = new Map<string, PMTiles>(),
		plain = b.tile.bind(b);
	b.tile = async (order, npix) => {
		if (order < minOrder) return plain(order, npix);
		const { face, ix, iy } = cellOf(order, npix),
			file = at.get(key(face, ix >> (order - P), iy >> (order - P)));
		if (!file) return null;
		let a = open.get(file);
		if (!a) open.set(file, (a = new PMTiles(b.base + file, { fetch: net.fetch })));
		return a.tile(order, ix, iy);
	};
	return b;
};
const up = (npix: number, d: number): number => Math.floor(npix / 4 ** d);

class Vectors {
	readonly bundle: Bundle;
	private tiles: Lru<Tile | null>;
	constructor(bundle: Bundle, keep: number) {
		this.bundle = bundle;
		this.tiles = new Lru(keep);
	}
	tile(order: number, npix: number): Promise<Tile | null> {
		return this.tiles.get(order + "/" + npix, async () => {
			const b = await this.bundle.tile(order, npix);
			return b && decode(b, this.bundle.catalog.format === "mvt");
		});
	}
	/** order 以下で束が持つ段（細かい順） */
	orders(order: number): number[] {
		return this.bundle.orders.filter((k) => k <= order).reverse();
	}
}

/** 建物の出どころの符号（属性 source）の意味。束の目録の sources */
export interface SourceNote {
	name?: string;
	license?: string;
}
/** 建物の束の目録から要る物 */
export interface Houses {
	/** 束の段。-1＝読めない */ order: number;
	/** 出どころの符号の意味 */ sources: Record<string, SourceNote>;
	attribution: string[];
	problems: string[];
}
export interface DemTile {
	W: number;
	h: Float32Array;
}
export class Data {
	private map: Vectors[] = [];
	private blds: Vectors[] = [];
	private place: Vectors | null = null;
	private wires: Vectors | null = null;
	private shore: Vectors | null = null;
	private world: Vectors | null = null;
	private demBundle: Bundle | null = null;
	private dems = new Lru<DemTile | null>(48);
	private src: Sources;
	/** 別の標高データ（使う時だけ読む・relief.ts） */ private relief: ReliefReader | null = null;
	/** 色の束（地球の他の星）の 1 枚を開く口と、束の一番細かい段 */
	private paint: { bundle: Bundle; tiles: Lru<ImageBitmap | null> } | null = null;
	private color?: string;
	private satellite: { bundle: Bundle; tiles: Lru<ImageBitmap | null> } | null = null;
	constructor(src: Sources, color?: string) {
		this.src = src;
		this.color = color;
	}
	/** 地図の無い球の色 */
	get plain(): string | undefined {
		return this.src.map.length ? undefined : this.src.plain;
	}
	/** 地球の他の星か（地図は無く、色の絵を貼る） */
	get bare(): boolean {
		return this.color !== undefined;
	}
	/** 色の絵：束に在る一番近い祖先と、その段 */
	async picture(order: number, npix: number): Promise<Found<ImageBitmap> | null> {
		for (let k = Math.min(order, this.paint?.bundle.maxOrder ?? -1); k >= 0; k--) {
			const { bundle, tiles } = this.paint!,
				id = up(npix, order - k),
				data = await tiles.get(k + "/" + id, async () => {
					const b = await bundle.tile(k, id);
					return b && createImageBitmap(new Blob([b as BlobPart]));
				});
			if (data) return { order: k, data };
		}
		return null;
	}

	/** 衛星の絵を size 画素の 1 枚に組む。束の 1 枚は小さいので、細かい段の子を並べる。陸の外は透明・何も無ければ null。lost＝読めなかった絵が在る（その所は透明） */
	async photo(order: number, npix: number, size: number): Promise<{ image: OffscreenCanvas | null; lost: boolean }> {
		if (!this.satellite) return { image: null, lost: false };
		const { bundle, tiles } = this.satellite,
			k = Math.min(bundle.maxOrder, order + Math.max(0, Math.round(Math.log2(size / (bundle.catalog.width ?? 256))))),
			d = k - order,
			m = 2 ** Math.max(0, d),
			cv = new OffscreenCanvas(size, size),
			g = cv.getContext("2d")!;
		let any = false,
			lost = false;
		const read = (o: number, id: number) =>
			tiles.get(o + "/" + id, async () => {
				const b = await bundle.tile(o, id);
				return b && createImageBitmap(new Blob([b as BlobPart]));
			});
		g.imageSmoothingQuality = "high";
		await Promise.all(
			Array.from({ length: m * m }, async (_, i) => {
				const id = d < 0 ? up(npix, -d) : npix * m * m + i,
					[x, y] = d < 0 ? cell(npix % 4 ** -d, -d) : cell(i, d),
					s = d < 0 ? size * 2 ** -d : size / m,
					left = d < 0 ? -x * size : x * s,
					top = d < 0 ? -y * size : y * s;
				// 読めなければ、粗い段の同じ所を引き伸ばして埋める（後で作り直すまで、そこだけ色が違って見えないように）
				for (let o = k, q = id; o >= 0; o--, q = up(q, 1)) {
					const im = await read(o, q).catch(() => {
						lost = true;
						return undefined;
					});
					if (im === undefined) continue;
					if (!im) return;
					any = true;
					const n = 2 ** (k - o),
						[u, v] = cell(id % 4 ** (k - o), k - o);
					g.drawImage(im, (u * im.width) / n, (v * im.height) / n, im.width / n, im.height / n, left, top, s, s);
					return;
				}
			}),
		);
		return { image: any ? cv : null, lost };
	}

	/** 束を 1 つ開く口。読めなければ null を返し、わけを problems に足す */
	private opener(problems: string[]) {
		return async (url: string | null, kind: string, get?: typeof fetch): Promise<Bundle | null> => {
			if (!url) return null;
			try {
				const b = await openFast(url, get);
				if (b.kind !== kind) throw new Error(`kind is ${b.kind}, not ${kind}`);
				return keepCoarse(b, url, undefined, this.bare ? COARSE_BODY : undefined);
			} catch (e) {
				problems.push(`${url}: ${(e as Error).message}`);
				return null;
			}
		};
	}
	private opened: Promise<Houses> | null = null;
	private far: Vectors | null = null;
	/** 建物の束の目録を読む。大きい（圧縮して約 0.8 MB）ので、開いた時ではなく、建物が要る所まで寄って初めて呼ばれる。元の束が読めなければ、次に呼ばれた時に読み直す */
	houses(): Promise<Houses> {
		return (this.opened ??= (async () => {
			const problems: string[] = [],
				open = this.opener(problems),
				[far, ...l] = await Promise.all([
					this.opener([])(this.src.far ?? null, "vector"),
					...(this.src.buildings ?? []).map((u) => open(u, "vector")),
				]);
			this.far = far && new Vectors(far, 24);
			if (l[0]) this.blds = l.filter((b) => !!b).map((b) => new Vectors(b, 6));
			else if (l.length) this.opened = null;
			return {
				order: l[0]?.maxOrder ?? -1,
				sources: Object.assign({}, ...l.map((b) => (b?.catalog as { sources?: unknown } | undefined)?.sources)),
				attribution: l.flatMap((b) => (b?.attribution ? [b.attribution] : [])),
				problems,
			};
		})());
	}

	/** 目録を読む（建物の束は houses）。読めない束は無い物として続け、わけを返す（地図の束だけは必須） */
	async open(): Promise<{
		attribution: string[];
		placeOrders: number[];
		mapOrders: number[];
		world: boolean;
		satellite: boolean;
		powerOrder: number;
		problems: string[];
	}> {
		const problems: string[] = [],
			s = this.src,
			open = this.opener(problems);
		const [map, place, dem, power, world, coast] = await Promise.all([
			Promise.all(s.map.map((u) => open(u, "vector"))),
			open(s.places, "vector"),
			open(s.dem, "raster-dem"),
			open(s.power ?? null, "vector"),
			open(s.world ?? null, "vector"),
			open(s.coast ?? null, "vector"),
		]);
		if (this.color) {
			const b = await open(this.color, "raster");
			this.paint = b && { bundle: b, tiles: new Lru(32) };
		}
		if (s.satellite) {
			const b = await open(s.satellite, "raster", bunched(parallel));
			this.satellite = b && { bundle: b, tiles: new Lru(64) };
		}
		if (this.bare) {
			if (!dem && !this.paint) throw new Error(problems.join("; "));
		} else if (s.map.length && !map[0]) throw new Error(`the map bundle cannot be read (${problems.join("; ")})`);
		const live = (l: (Bundle | null)[], keep: number) => (l[0] ? l.filter((b) => !!b).map((b) => new Vectors(b, keep)) : []);
		this.map = live(map, 40);
		this.place = place && new Vectors(place, 40);
		this.demBundle = dem;
		this.wires = power && new Vectors(power, 24);
		this.world = world && new Vectors(world, 24);
		this.shore = coast && new Vectors(coast, 40);
		const attribution = [...new Set([...map, place, dem, power, world, coast].flatMap((b) => (b?.attribution ? [b.attribution] : [])))];
		if (s.relief && !this.bare)
			try {
				const credit = await this.setRelief(s.relief);
				if (credit) attribution.push(credit);
			} catch (e) {
				problems.push(`elevation: ${(e as Error).message}`);
			}
		return {
			attribution,
			placeOrders: place?.orders ?? [],
			mapOrders: map[0]?.orders ?? [],
			world: !!world,
			satellite: !!this.satellite,
			powerOrder: power?.maxOrder ?? -1,
			problems,
		};
	}

	/** 地図の層。道は一番細かいタイルから、面（陸・緑・水）は持っているタイルが見つかるまで粗い段へさかのぼる */
	async layers(order: number, npix: number): Promise<Map<string, Found<Layer>>> {
		const out = new Map<string, Found<Layer>>(),
			[base, ...patches] = this.map,
			coast = this.coast(order, npix);
		let first = true;
		for (const k of base?.orders(order) ?? []) {
			const id = up(npix, order - k),
				t = await base.tile(k, id);
			if (!t) continue;
			for (const [name, data] of t) if (!out.has(name) && (first || name !== "roads")) out.set(name, { order: k, data });
			if (first)
				for (const p of patches) {
					const q = p.bundle.orders.includes(k) ? await p.tile(k, id) : null;
					if (q) for (const [name, data] of q) out.set(name, { order: k, data });
				}
			first = false;
			if (out.has("earth")) break;
		}
		const c = await coast;
		if (c) out.set("earth", c);
		// 国境・川・湖：一番細かい段だけを見る（そこに無ければ、線も湖も無い）
		const k = this.world?.orders(order)[0],
			t = k ? await this.world!.tile(k, up(npix, order - k)) : null;
		if (t) for (const [name, data] of t) out.set(name, { order: k!, data });
		// 索道：送電線と同じ束の一番細かい段。読めなくても地図は出す
		const w = this.wires?.orders(order)[0],
			ways = w ? (await this.wires!.tile(w, up(npix, order - w)).catch(missed(null, "wires")))?.get("aerialways") : null;
		if (ways) out.set("aerialways", { order: w!, data: ways });
		return out;
	}
	/** 細かい陸：番地に在る一番細かい段の物。海岸から離れた所には無い（地図の束の陸で足りる）。読めなくても地図は出す */
	private async coast(order: number, npix: number): Promise<Found<Layer> | null> {
		for (const k of this.shore?.orders(order) ?? []) {
			const l = (await this.shore!.tile(k, up(npix, order - k)).catch(missed(null, "coast")))?.get("earth");
			if (l) return { order: k, data: l };
		}
		return null;
	}
	/** 遠い建物用の軽いタイル。束が無い・タイルが無い・読めない時は null＝元のタイルを使う */
	async farBuildings(order: number, npix: number): Promise<Tile | null> {
		await this.houses();
		return this.far?.bundle.maxOrder === order ? this.far.tile(order, npix).catch(missed(null, "far buildings")) : null;
	}
	async buildings(order: number, npix: number): Promise<Tile | null> {
		if (!this.blds.length) await this.houses();
		for (const b of this.blds.slice(1).reverse()) {
			const t = b.bundle.maxOrder === order ? await b.tile(order, npix) : null;
			if (!t) continue;
			const trees = t.has("trees") ? null : (await this.blds[0].tile(order, npix))?.get("trees"); // 直しが持つのは建物＝木は元の束から
			return trees ? new Map([...t, ["trees", trees]]) : t;
		}
		return this.blds[0]?.tile(order, npix) ?? null;
	}
	async power(order: number, npix: number): Promise<Feature[]> {
		return (await this.wires?.tile(order, npix))?.get("power")?.features ?? [];
	}
	async places(order: number, npix: number): Promise<Feature[]> {
		const from = await Promise.all(
			[this.place, order ? null : this.world].map((b) => (b?.bundle.orders.includes(order) ? b.tile(order, npix) : null)),
		);
		return from.flatMap((t) => t?.get("places")?.features ?? []);
	}

	/** 線の名前を持つ層。直しではなく元の束から＝直しは形だけを替える（v2 と同じ） */
	async named(order: number, npix: number): Promise<[string, Layer][]> {
		const t = await this.map[0]?.tile(order, npix);
		return (["roads", "water"] as const).flatMap((n) => {
			const l = t?.get(n);
			return l ? [[n, l] as [string, Layer]] : [];
		});
	}

	/** 標高のタイル（hpxd＝祖先からの差をほどく・HPXD.md） */
	private dem(order: number, npix: number): Promise<DemTile | null> {
		const b = this.demBundle!,
			root: number = b.catalog.rootOrder ?? b.minOrder;
		return this.dems.get(order + "/" + npix, async () => {
			let bytes = await b.tile(order, npix);
			if (!bytes) return null;
			if (bytes[0] !== 72 || bytes[1] !== 68)
				bytes = new Uint8Array(
					await new Response(
						new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")),
					).arrayBuffer(),
				);
			const W = hpxDemDiffWidth(bytes);
			if (order <= root) return { W, h: decodeHpxDemDiff(bytes, null) };
			const v3 = hpxDemDiffV3(bytes),
				gap = v3?.gap ?? 1,
				anc = await this.dem(order - gap, up(npix, gap));
			return {
				W,
				h: decodeHpxDemDiff(
					bytes,
					v3
						? hpxUpsampleSub(anc?.h, npix % 4 ** gap, gap, W, v3.unit)
						: hpxUpsampleQuadrant(anc?.h, npix % 4, W, hpxDemDiffDiv(bytes)),
				),
			};
		});
	}
	/** このタイルの上の標高の読み手 */
	/** 引き伸ばす窓が標高のタイルの縁に掛かる時だけ、同じ面の隣のタイル（縁の画素を滑らかにつなぐ） */
	private async beside(k: number, d: number, npix: number): Promise<Map<string, DemTile>> {
		const out = new Map<string, DemTile>();
		if (!d) return out;
		const n = 2 ** k,
			m = 2 ** d,
			base = up(npix, d),
			face = Math.floor(base / 4 ** k),
			[x, y] = cell(npix % 4 ** d, d),
			[bx, by] = cell(base % 4 ** k, k);
		const sides = (i: number) => [0, ...(i === 0 ? [-1] : []), ...(i === m - 1 ? [1] : [])];
		await Promise.all(
			sides(x).flatMap((dx) =>
				sides(y).map(async (dy) => {
					const nx = bx + dx,
						ny = by + dy;
					if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= n || ny >= n) return;
					const t = await this.dem(k, face * 4 ** k + zorder(nx, ny, k)).catch(missed(null, "dem"));
					if (t) out.set(dx + "," + dy, t);
				}),
			),
		);
		return out;
	}
	/** 別の標高データに替える（null＝いつもの標高）。読めなければ投げ、前のまま。返り＝出典 */
	async setRelief(to: Relief | null): Promise<string | undefined> {
		if (!to) {
			this.relief = null;
			return undefined;
		}
		const { ReliefReader } = await import("./relief.ts"),
			r = new ReliefReader(to),
			credit = await r.open();
		this.relief = r;
		return credit;
	}
	async heights(order: number, npix: number): Promise<Heights> {
		const own = (): Promise<Heights> => this.bundled(order, npix);
		return this.relief ? this.relief.heights(order, npix, own) : own();
	}
	private async bundled(order: number, npix: number): Promise<Heights> {
		for (const k of this.demBundle ? this.demBundle.orders.filter((k) => k <= order).reverse() : []) {
			const t = await this.dem(k, up(npix, order - k));
			if (t) return new Heights(t, order - k, npix, await this.beside(k, order - k, npix));
		}
		return new Heights(null, 0, 0);
	}
}

/** 面の中の番地 ⇄ 升（ix, iy） */
const cell = (p: number, k: number): [number, number] => {
	let x = 0,
		y = 0;
	for (let j = 0; j < k; j++) {
		const q = up(p, j) % 4;
		x += (q & 1) * 2 ** j;
		y += (q >> 1) * 2 ** j;
	}
	return [x, y];
};
const zorder = (x: number, y: number, k: number): number => {
	let p = 0;
	for (let j = 0; j < k; j++) p += (((x >> j) & 1) + 2 * ((y >> j) & 1)) * 4 ** j;
	return p;
};
/** 標高のタイルの、ある子孫のタイルの窓。(u, v)＝そのタイルの中の 0〜1（少しはみ出してもよい） */
export class Heights {
	private t: DemTile | null;
	private s: number;
	private ox = 0;
	private oy = 0;
	/** この窓に入る標高の画素の数（1 辺） */
	readonly pixels: number;
	private around: Map<string, DemTile>;
	constructor(t: DemTile | null, d: number, npix: number, around = new Map<string, DemTile>()) {
		this.t = t;
		this.around = around;
		this.s = 2 ** -d;
		for (let j = 0; j < d; j++) {
			const q = up(npix, j) % 4;
			this.ox += (q & 1) * 2 ** (j - d);
			this.oy += (q >> 1) * 2 ** (j - d);
		}
		this.pixels = t ? t.W * this.s : 0;
	}
	/** 標高を持つ範囲へ丸めた座標（タイルの縁では外側を持たない） */
	clampU(u: number): number {
		return this.t && this.s === 1
			? (clamp((this.ox + u * this.s) * this.t.W - 0.5, 0, this.t.W - 1) + 0.5 - this.ox * this.t.W) / (this.s * this.t.W)
			: u;
	}
	clampV(v: number): number {
		return this.t && this.s === 1
			? (clamp((this.oy + v * this.s) * this.t.W - 0.5, 0, this.t.W - 1) + 0.5 - this.oy * this.t.W) / (this.s * this.t.W)
			: v;
	}
	/** 束の段そのもの＝双一次。引き伸ばす時＝2 次の B スプライン：双一次のままだと、寄った時に標高の画素が折れ面に見える。値の無い所は 0（海面） */
	at(u: number, v: number): number {
		if (!this.t) return 0;
		const { W } = this.t,
			x = (this.ox + u * this.s) * W - 0.5,
			y = (this.oy + v * this.s) * W - 0.5;
		if (this.s < 1) {
			const i = Math.round(x),
				j = Math.round(y),
				p = weights(x - i),
				q = weights(y - j);
			let sum = 0;
			for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) sum += p[c] * q[r] * this.pixel(i + c - 1, j + r - 1);
			return sum;
		}
		const cx = clamp(x, 0, W - 1),
			cy = clamp(y, 0, W - 1),
			i = Math.min(W - 2, cx | 0),
			j = Math.min(W - 2, cy | 0),
			fx = cx - i,
			fy = cy - j;
		return (
			(this.pixel(i, j) * (1 - fx) + this.pixel(i + 1, j) * fx) * (1 - fy) +
			(this.pixel(i, j + 1) * (1 - fx) + this.pixel(i + 1, j + 1) * fx) * fy
		);
	}
	/** 画素。タイルの外は隣のタイルから。隣が無ければ縁の値 */
	private pixel(i: number, j: number): number {
		const { W, h } = this.t!,
			dx = i < 0 ? -1 : i >= W ? 1 : 0,
			dy = j < 0 ? -1 : j >= W ? 1 : 0;
		if (dx || dy) {
			const n = this.around.get(dx + "," + dy);
			if (n && n.W === W) return n.h[(j - dy * W) * W + i - dx * W] || 0;
		}
		return h[clamp(j, 0, W - 1) * W + clamp(i, 0, W - 1)] || 0; // NaN（値なし）→ 0
	}
}
const weights = (f: number): [number, number, number] => [(0.5 - f) ** 2 / 2, 0.75 - f * f, (0.5 + f) ** 2 / 2];

/** タイル（MLT。mvt＝目録が MVT と書く束）→ 層 */
export function decode(bytes: Uint8Array, mvt = false): Tile {
	const out: Tile = new Map();
	for (const table of mvt ? decodeMvt(bytes) : decodeTile(bytes, undefined, true, true)) {
		const ext = table.extent || 4096,
			layer: Layer = { features: [], meshes: [] };
		if (mvt || !readMeshes(table, ext, layer.meshes))
			for (const f of table.getFeatures()) {
				const parts: Float32Array[] = [],
					box: Feature["box"] = [Infinity, Infinity, -Infinity, -Infinity];
				for (const ring of f.geometry.coordinates as { x: number; y: number }[][]) {
					const a = new Float32Array(ring.length * 2);
					ring.forEach((p, i) => {
						const x = (a[2 * i] = p.x / ext),
							y = (a[2 * i + 1] = p.y / ext);
						if (x < box[0]) box[0] = x;
						if (y < box[1]) box[1] = y;
						if (x > box[2]) box[2] = x;
						if (y > box[3]) box[3] = y;
					});
					parts.push(a);
				}
				layer.features.push({ type: f.geometry.type % 3, props: f.properties ?? {}, parts, box });
			}
		if (layer.features.length || layer.meshes.length) out.set(table.name, layer);
	}
	return out;
}
const reader = (columns: any[]) => (i: number) => (): Record<string, unknown> =>
	Object.fromEntries(
		columns.flatMap((c) => {
			const v = c?.getValue(i);
			return v == null ? [] : [[c.name, typeof v === "bigint" ? Number(v) : v]];
		}),
	);
/** 3D のメッシュの層（EqualTiles SPEC 5 節：頂点の列＝全部の (x, y) の後ろに z・cm）。違う形の層なら false */
function readMeshes(table: any, ext: number, out: Mesh[]): boolean {
	const g = table.geometryVector,
		tri: ArrayLike<number> | undefined = g.triangleOffsets,
		ring: ArrayLike<number> | undefined = g.topologyVector?.ringOffsets,
		n: number = g.numGeometries;
	if (!tri || !ring || !g.indexBuffer || ring.length !== n + 1) return false;
	const N = ring[n],
		vb: ArrayLike<number> = g.vertexBuffer;
	if (!N || vb.length !== 2 * N + 2 * Math.ceil(N / 2)) return false;
	const ground = table.propertyVectors?.find((v: any) => v?.name === "ground"),
		props = reader(table.propertyVectors ?? []);
	for (let i = 0; i < n; i++) {
		const a = ring[i],
			m = ring[i + 1] - a,
			xy = new Float32Array(m * 2),
			z = new Float32Array(m),
			gr = ground?.getValue(i);
		for (let k = 0; k < m; k++) {
			xy[2 * k] = vb[2 * (a + k)] / ext;
			xy[2 * k + 1] = vb[2 * (a + k) + 1] / ext;
			z[k] = vb[2 * N + a + k] / 100;
		}
		out.push({ xy, z, tris: g.indexBuffer.slice(tri[i] * 3, tri[i + 1] * 3), ground: gr == null ? null : Number(gr), props: props(i) });
	}
	return true;
}
