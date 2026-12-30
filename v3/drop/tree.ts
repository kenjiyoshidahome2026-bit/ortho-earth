// 3D Tiles・I3S の木（worker の中）。頁の側（tileset.ts）が選ぶのに要る見出しだけを渡し、頼まれた枝と中身を読む。
import { along, ecef, toLonLat, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Geoid } from "../src/geoid.ts";
import { childIndex, expandUri, indexIn, kidOf, readSubtree, tilingOf, volumeAt } from "./implicit.ts";
import type { Coord, Tiling } from "./implicit.ts";
import { decode } from "./tile3d.ts";
import type { Tile3D } from "./tile3d.ts";
import { lifted } from "./grid.ts";
import type { Said } from "./tile-grid.ts";
import { entity } from "./traits.ts";
import type { Props } from "./traits.ts";
import { bulkOf, mul, ONE } from "./volume.ts";
import type { Bulk, M4, Volume } from "./volume.ts";

/** 頁の番号で枝を読む束（I3S の層・EqualTiles の円盤の束）の節。at＝経緯度と高さ */
export interface Knot {
	index: number;
	at: V3;
	r: number;
	/** この直径（画素）より大きく見えたら、子に替える */ px: number;
	more: boolean;
	mesh: boolean;
}
export interface Source {
	readonly name: string;
	readonly credit: string | undefined;
	/** 高さが、楕円体から測った物 */ readonly ellipsoidal: boolean;
	knot(i: number): Promise<Knot>;
	kids(i: number): Promise<number[]>;
	/** lift＝足す高さ（m） */ mesh(i: number, lift: (lon: number, lat: number) => number): Promise<Tile3D>;
}
/** タイルの見出し。ge＝粗さ（m）・px＝I3S と円盤の束の替え時（直径の画素。3D Tiles は null）・add＝子と一緒に描く・has＝中身が在る・more＝この先は、頼まれてから読む */
export interface Sheet {
	id: number;
	parent: number;
	c: V3;
	r: number;
	axes: V3[] | null;
	ge: number;
	px: number | null;
	add: boolean;
	has: boolean;
	more: boolean;
}
export interface TreeInfo {
	name: string;
	credit: string | null;
	bounds: [number, number, number, number] | null;
}
/** lift＝足す高さ（m）。null＝書いてある高さを見て、楕円体の高さなら標高に直す */
export interface TreeAsk {
	tree: string;
	kind: "3dtiles" | "i3s" | "surfels";
	lift: number | null;
	/** 全体を動かす行列（縦の並び） */ base?: number[];
	/** 同じ置き場に頼む時に付ける見出し */ headers?: Record<string, string>;
	/** 円盤の束の、樹木も描く（既定 true） */ trees?: boolean;
	/** 格子の、描く値の名前と、値の幅 */ grid?: { variable: string | null; range: [number, number] | null };
}
interface Branch {
	json?: any;
	m: M4;
	base: string;
	add: boolean;
	upZ: boolean;
	bulk: Bulk;
	/** 書いてあった範囲 */ v?: Volume;
	contents: string[];
	/** 中身ごとの、JSON に書いてある値 */ about?: Props[];
	ge: number;
	outside?: string;
	deep: number;
	buds?: { tiling: Tiling; root: any; at: Coord };
	knot?: number;
}

const kidUrl = (uri: string, base: string): string => {
	// 親の URL に付いた鍵は、同じ置き場の子にも付ける（子が自分で書いていれば、そちら）
	const u = new URL(uri, base),
		b = new URL(base);
	if (!/^(https?|data|blob):$/.test(u.protocol)) throw new Error("bad address");
	if (u.origin === b.origin && u.protocol !== "data:")
		for (const [k, v] of b.searchParams) if (!u.searchParams.has(k)) u.searchParams.set(k, v);
	return u.href;
};
let extra: { origin: string; headers: Record<string, string> } | null = null;
const get = async (url: string, signal?: AbortSignal): Promise<Uint8Array> => {
	const r = await fetch(url, {
		credentials: "omit",
		referrerPolicy: "no-referrer",
		signal,
		...(extra && new URL(url).origin === extra.origin ? { headers: extra.headers } : {}),
	});
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return new Uint8Array(await r.arrayBuffer());
};
const listOf = (t: any): any[] =>
		(t.contents ?? t.extensions?.["3DTILES_multiple_contents"]?.content ?? (t.content ? [t.content] : [])).filter(
			(c: any) => typeof (c?.uri ?? c?.url) === "string",
		),
	uriOf = (c: any): string => c.uri ?? c.url,
	contentsOf = (t: any): string[] => listOf(t).map(uriOf);
/** 中身に効く値：tileset・組・タイル・中身の順に、後の物が勝つ */
const aboutOf = (J: any, t: any, c: any): Props => {
	const s = J?.schema;
	return { ...entity(J?.metadata, s), ...entity(J?.groups?.[c.group], s), ...entity(t.metadata, s), ...entity(c.metadata, s) };
};
const isTree = (u: string): boolean => /\.json$/i.test(u.split(/[?#]/)[0]),
	parse = (b: Uint8Array): any => JSON.parse(new TextDecoder().decode(b));

export class Tree {
	readonly info: TreeInfo;
	readonly first: Sheet[];
	private all = new Map<number, Branch>();
	private next = 1;
	private geoid: Geoid | null;
	private lift: number;
	private layer: Source | null;
	/** 格子の升の数（根に書いてあれば） */ private said: Said | null = null;
	private want: string | null = null;
	/** 開いた tileset の JSON（場所ごと） */ private heads = new Map<string, any>();
	private constructor(
		name: string,
		credit: string | null,
		geoid: Geoid | null,
		lift: number,
		layer: Source | null,
		root: (t: Tree) => Sheet[],
	) {
		this.geoid = geoid;
		this.lift = lift;
		this.layer = layer;
		this.first = root(this);
		const { c, r } = this.first[0],
			[lon, lat] = toLonLat(c),
			d = r / 111320,
			w = d / Math.max(0.05, Math.cos((lat * Math.PI) / 180));
		this.info = { name, credit, bounds: r > 1e6 || Math.hypot(...c) < 6e6 ? null : [lon - w, lat - d, lon + w, lat + d] };
	}
	/** geoid＝格子の読み方（要る時だけ呼ぶ） */
	static async open({ tree: url, kind, lift, grid, base, headers, trees = true }: TreeAsk, geoid: () => Promise<Geoid>): Promise<Tree> {
		const last = (u: string): string => {
			const l = new URL(u).pathname.split("/").filter(Boolean);
			if (/\.json$/i.test(l.at(-1) ?? "")) l.pop();
			return decodeURIComponent(l.at(-1) ?? new URL(u).host);
		};
		extra = headers ? { origin: new URL(url).origin, headers } : null;
		if (kind === "surfels") {
			const { Surfels } = await import("./surfels.ts"),
				layer = await Surfels.open(url, trees),
				k = await layer.knot(0);
			return new Tree(layer.name, layer.credit ?? null, null, lift ?? 0, layer, (t) => [t.knot(k, 0)]);
		}
		if (kind === "i3s") {
			const u = new URL(url),
				{ search } = u;
			let path = u.origin + u.pathname.replace(/\/+$/, "");
			if (!/\/layers\/\d+$/.test(path)) path += "/layers/0";
			const { Layer } = await import("./i3s.ts");
			const layer = await Layer.open((p) => {
					const q = new URL(`${path}${p.startsWith("?") ? p : "/" + p}`);
					for (const [k, v] of new URLSearchParams(search)) if (!q.searchParams.has(k)) q.searchParams.set(k, v);
					return get(q.href);
				}),
				g = lift === null && layer.ellipsoidal ? await geoid() : null,
				k = await layer.knot(0);
			return new Tree(layer.name, layer.credit ?? null, g, lift ?? 0, layer, (t) => [t.knot(k, 0)]);
		}
		const J = parse(await get(url));
		if (!J?.root || !J.asset) throw new Error("not a 3D Tiles tileset");
		const voxels = J.root.content?.extensions?.["3DTILES_content_voxels"] ?? null,
			g = lift === null ? await geoid() : null;
		return new Tree(last(url), J.asset.copyright ?? null, g, lift ?? 0, null, (t) => {
			t.said = voxels || grid?.range ? { ...voxels, range: grid?.range } : null;
			t.want = grid?.variable ?? null;
			t.heads.set(url, J);
			return t.grow(J.root, 0, base ?? ONE, url, false, J.asset.gltfUpAxis === "Z", null, 0);
		});
	}
	private up(c: V3): number {
		if (!this.geoid) return this.lift;
		const [lon, lat] = toLonLat(c);
		return this.lift - this.geoid(lon, lat);
	}
	private raised(c: V3): V3 {
		return Math.hypot(...c) < 6e6 ? c : along(c, unit(c), this.up(c));
	}
	private sheet(parent: number, b: Branch): Sheet {
		const id = this.next++;
		this.all.set(id, b);
		return {
			id,
			parent,
			c: this.raised(b.bulk.c),
			r: b.bulk.r,
			axes: b.bulk.axes,
			ge: b.ge,
			px: null,
			add: b.add,
			has: b.contents.length > 0,
			more: !!(b.outside || b.buds),
		};
	}
	private knot(k: Knot, parent: number): Sheet {
		const id = this.next++,
			bulk: Bulk = { c: ecef(...k.at), r: k.r, axes: null };
		this.all.set(id, { m: ONE, base: "", add: false, upZ: false, bulk, contents: [], ge: 0, deep: 0, knot: k.index });
		return {
			id,
			parent,
			c: this.raised(bulk.c),
			r: k.r,
			axes: null,
			ge: 0,
			px: k.px,
			add: false,
			has: k.mesh,
			more: k.more,
		};
	}
	/** タイルの JSON から下を、見出しの並びに。外の tileset と subtree の手前で止まる */
	private grow(root: any, parent: number, m: M4, base: string, add: boolean, upZ: boolean, around: Bulk | null, deep: number): Sheet[] {
		const out: Sheet[] = [],
			stack: { t: any; parent: number; m: M4; add: boolean; around: Bulk | null }[] = [{ t: root, parent, m, add, around }];
		while (stack.length) {
			const { t, parent, m: M, add, around } = stack.pop()!,
				m = t.transform ? mul(M, t.transform) : M,
				own = t.refine ? String(t.refine).toUpperCase() === "ADD" : add,
				bulk = bulkOf(t.boundingVolume, m) ?? around ?? { c: [0, 0, 0], r: 6.5e6, axes: null },
				ge = Number(t.geometricError) || 0,
				tiling = tilingOf(t),
				b: Branch = { m, base, add: own, upZ, bulk, v: t.boundingVolume, contents: [], ge, deep };
			if (tiling) {
				out.push(this.sheet(parent, { ...b, buds: { tiling, root: t, at: { level: 0, x: 0, y: 0, z: 0 } } }));
				continue;
			}
			const uris = contentsOf(t),
				trees = uris.filter(isTree);
			b.contents = uris.filter((u) => !isTree(u));
			b.about = listOf(t)
				.filter((c) => !isTree(uriOf(c)))
				.map((c) => aboutOf(this.heads.get(base), t, c));
			if (trees.length === 1 && !b.contents.length) {
				out.push(this.sheet(parent, { ...b, outside: trees[0] }));
				continue;
			}
			const s = this.sheet(parent, b);
			out.push(s);
			for (const u of trees) out.push(this.sheet(s.id, { ...b, contents: [], outside: u }));
			for (const c of t.children ?? []) stack.push({ t: c, parent: s.id, m, add: own, around: bulk });
		}
		return out;
	}
	private async outside(b: Branch, id: number, url: string, J: any): Promise<Sheet[]> {
		if (b.deep > 64) throw new Error("the tilesets are nested too deep");
		if (!J?.root) throw new Error("not a 3D Tiles tileset");
		this.heads.set(url, J);
		return this.grow(J.root, id, b.m, url, b.add, J.asset?.gltfUpAxis === "Z", b.bulk, b.deep + 1);
	}
	/** この先の枝 */
	async more(id: number): Promise<Sheet[]> {
		const b = this.all.get(id)!;
		if (b.knot !== undefined) {
			const kids = await this.layer!.kids(b.knot);
			return (await Promise.all(kids.map((k) => this.layer!.knot(k)))).map((k) => this.knot(k, id));
		}
		if (b.outside) {
			const url = kidUrl(b.outside, b.base);
			return this.outside(b, id, url, parse(await get(url)));
		}
		const { tiling: t, root, at } = b.buds!,
			url = kidUrl(expandUri(t.subtree, at), b.base),
			s = await readSubtree(await get(url), t, (u) => get(kidUrl(u, url))),
			out: Sheet[] = [],
			uris = contentsOf(root),
			ge = Number(root.geometricError) || 0;
		const add = (c: Coord, parent: number): void => {
			const deep = c.level - at.level,
				v = volumeAt(root.boundingVolume as Volume, c, t.n) ?? undefined,
				bulk = bulkOf(v, b.m) ?? b.bulk,
				own: Branch = { ...b, bulk, v, contents: [], ge: ge / 2 ** c.level, buds: undefined };
			if (deep === t.levels) {
				if (s.child(childIndex(at, c, t.n))) out.push(this.sheet(parent, { ...own, buds: { tiling: t, root, at: c } }));
				return;
			}
			const i = indexIn(at, c, t.n);
			if (!s.tile(i)) return;
			own.contents = uris.filter((_, k) => s.contents[k]?.(i)).map((u) => expandUri(u, c));
			own.about = listOf(root)
				.filter((_, k) => s.contents[k]?.(i))
				.map((q) => aboutOf(this.heads.get(b.base), root, q));
			const sheet = this.sheet(parent, own);
			out.push(sheet);
			for (let k = 0; k < t.n; k++) add(kidOf(c, k), sheet.id);
		};
		add(at, id);
		return out;
	}
	/** 中身。拡張子の無い外の tileset は、読んでから分かる＝枝が返る */
	async tile(id: number, signal: AbortSignal): Promise<Tile3D | Sheet[]> {
		const b = this.all.get(id)!;
		if (b.knot !== undefined) {
			const l = this.lift,
				g = this.geoid;
			return this.layer!.mesh(b.knot, (lon, lat) => (g ? l - g(lon, lat) : l));
		}
		const out: Tile3D = { solids: [], dots: [], splats: [], grids: [], credits: [] },
			got = await Promise.allSettled(
				b.contents.map(async (uri, k) => {
					const url = kidUrl(uri, b.base),
						bytes = await get(url, signal);
					if (bytes[0] === 0x7b) {
						const J = parse(bytes);
						if (J.root && !J.meshes) return this.outside(b, id, url, J);
					}
					return decode(bytes, b.m, b.upZ, async (u) => get(kidUrl(u, url), signal), {
						said: this.said,
						volume: b.v ? { v: b.v, m: b.m } : null,
						want: this.want,
						about: b.about?.[k],
					});
				}),
			);
		const twigs: Sheet[] = [];
		for (const r of got)
			if (r.status === "fulfilled") {
				if (Array.isArray(r.value)) twigs.push(...r.value);
				else {
					out.solids.push(...r.value.solids);
					out.dots.push(...r.value.dots);
					out.splats.push(...r.value.splats);
					out.grids.push(...r.value.grids);
					out.credits.push(...r.value.credits);
				}
			}
		if (twigs.length) return twigs;
		const bad = got.find((r) => r.status === "rejected");
		if (bad && !out.solids.length && !out.dots.length && !out.splats.length && !out.grids.length) throw bad.reason;
		for (const s of [...out.solids, ...out.dots, ...out.splats]) s.center = this.raised(s.center);
		for (const g of out.grids) lifted(g, this.up(g.center));
		return out;
	}
}
