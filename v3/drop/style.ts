// 外の MapLibre style.json を開く口（?style=<URL>）：供給元の住所を調べて、worker が描ける形にそろえる。読んで描くのは src/sheet.ts。
import { DRAWN, Rule } from "../src/sheet.ts";
import type { GeoJson, Sheet, Sprite, StyleLayer } from "../src/sheet.ts";
import type { Mercator } from "../src/mercator.ts";
import type { Encoding, Relief } from "../src/relief.ts";
import { remote } from "./remote.ts";
import { boundsOf, fromPMTiles, plain } from "./tiles.ts";

interface Source {
	type?: string;
	url?: string;
	tiles?: string[];
	scheme?: string;
	minzoom?: number;
	maxzoom?: number;
	bounds?: number[];
	attribution?: string;
	encoding?: string;
	/** WMTS の段の名（{TileMatrix} に入れる） */ matrixIds?: string[];
	tileSize?: number;
	data?: string | GeoJson;
}
interface Style {
	name?: string;
	layers?: StyleLayer[];
	sources?: Record<string, Source>;
	sprite?: string | { id: string; url: string }[];
	center?: [number, number];
	zoom?: number;
}
export interface Opened {
	tiles: Mercator;
	/** 描かない層と、そのわけ */ skipped: { id: string; type: string; why: string }[];
	/** style が決めた最初の視点（V3 の zoom で） */ view: { lon: number; lat: number; zoom: number } | null;
}

const braces = (u: string): string => u.replace(/%7B/gi, "{").replace(/%7D/gi, "}");
const get = async (u: string): Promise<Response> => {
	const r = await fetch(u, { credentials: "omit" });
	if (!r.ok) throw new Error(`HTTP ${r.status}: ${new URL(u).host}`);
	return r;
};
const open = (u: string, base: string): string => {
	if (/^mapbox:/.test(u)) throw new Error("mapbox:// needs a Mapbox access token");
	return u.startsWith("page:") ? u : braces(remote(u, base).href);
};

/** 1 つの供給元 → タイルの束 */
async function tilesOf(id: string, s: Source, base: string): Promise<Mercator> {
	const type = s.type === "raster" ? "image" : "vector";
	let at = base,
		t: Source = s;
	if (s.url?.startsWith("pmtiles://")) {
		const m = await fromPMTiles(open(s.url.slice(10), base), id);
		if (m.type !== type) throw new Error("the archive holds another kind of tiles");
		return { ...m, credit: plain(s.attribution) ?? m.credit };
	}
	if (!s.tiles && s.url) {
		at = open(s.url, base);
		t = { ...((await (await get(at)).json()) as Source), ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== "url")) };
	}
	if (!t.tiles?.length) throw new Error("the source has no tiles");
	const url = open(t.tiles[0], at),
		minZoom = t.minzoom ?? 0;
	return {
		name: id,
		type,
		mlt: t.encoding === "mlt",
		minZoom,
		maxZoom: Math.max(minZoom, Math.min(24, t.maxzoom ?? 22)),
		bounds: boundsOf(t.bounds),
		credit: plain(t.attribution),
		size: t.tileSize ?? 512,
		ids: t.matrixIds,
		url: t.scheme === "tms" ? url.replace("{y}", "{-y}") : url,
	};
}
/** raster-dem の源 → 地面の標高 */
export async function reliefOf(s: Source, base: string, stretch = 1): Promise<Relief> {
	let at = base,
		t = s;
	const own = { type: "raster" as const, stretch };
	if (s.url?.startsWith("pmtiles://"))
		return {
			...own,
			url: open(s.url.slice(10), base),
			encoding: (s.encoding ?? "mapbox") as Encoding,
			size: s.tileSize ?? 512,
			credit: plain(s.attribution),
		};
	if (!s.tiles && s.url) {
		at = open(s.url, base);
		t = { ...((await (await get(at)).json()) as Source), ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== "url")) };
	}
	if (!t.tiles?.length) throw new Error("the source has no tiles");
	const how = t.encoding ?? "mapbox";
	if (how !== "mapbox" && how !== "terrarium") throw new Error(`elevation in the encoding "${how}" is not read`);
	const url = open(t.tiles[0], at);
	return {
		...own,
		url: t.scheme === "tms" ? url.replace("{y}", "{-y}") : url,
		encoding: how,
		size: t.tileSize ?? 512,
		credit: plain(t.attribution),
		minZoom: t.minzoom ?? 0,
		maxZoom: Math.min(24, t.maxzoom ?? 22),
	};
}
async function spriteOf(spec: Style["sprite"], base: string): Promise<Sprite | undefined> {
	const first = typeof spec === "string" ? spec : (spec?.find((s) => s.id === "default") ?? spec?.[0])?.url;
	if (!first) return undefined;
	const u = new URL(open(first, base)),
		at = (end: string): string => {
			const v = new URL(u);
			v.pathname += end;
			return v.href;
		};
	for (const x of (globalThis.devicePixelRatio ?? 1) > 1 ? ["@2x", ""] : ["", "@2x"])
		try {
			const [index, image] = await Promise.all([
				get(at(x + ".json")).then((r) => r.json()),
				get(at(x + ".png")).then((r) => r.blob()),
			]);
			return { index, image };
		} catch {
			/* もう一方の大きさを試す */
		}
	return undefined;
}
/** 開く。供給元が 1 つ読めなくても、他の層は描く */
export async function fromStyle(spec: string, here: string): Promise<Opened> {
	const base = open(spec, here),
		style = (await (await get(base)).json()) as Style;
	return fromDoc(style, base);
}
/** 読み終えた style から。whole＝地図の代わり（背景の層が無くても V3 の地図を出さない・描く物が無くても断らない） */
export async function fromDoc(style: Style, base: string, whole = false): Promise<Opened> {
	if (!style || !Array.isArray(style.layers)) throw new Error("this is not a MapLibre style (it has no layers)");
	const sources = style.sources ?? {},
		skipped: Opened["skipped"] = [],
		layers: StyleLayer[] = [],
		shown = style.layers.filter((l) => l.layout?.visibility !== "none"),
		kinds: Record<string, RegExp> = {
			vector: /^(fill|line|circle|symbol|heatmap)$/,
			geojson: /^(fill|line|circle|symbol|heatmap)$/,
			raster: /^raster$/,
			"raster-dem": /^(hillshade|color-relief)$/,
		};
	for (const l of shown) {
		const s = sources[l.source ?? ""],
			skip = (why: string): void => {
				skipped.push({ id: l.id, type: l.type, why });
			};
		if (l.type === "fill-extrusion") continue;
		if (!DRAWN.has(l.type)) {
			skip("this kind of layer is not drawn");
			continue;
		}
		if (l.type !== "background" && !kinds[s?.type ?? ""]?.test(l.type)) {
			skip(s ? `a source of the kind ${s.type}` : "the source is missing");
			continue;
		}
		try {
			new Rule(l);
			layers.push(l);
		} catch (e) {
			skip((e as Error).message);
		}
	}
	const tiles: Sheet["tiles"] = {},
		geojson: Sheet["geojson"] = {},
		broken: string[] = [],
		land = (l: StyleLayer): boolean => sources[l.source ?? ""]?.type === "raster-dem",
		used = [...new Set(layers.flatMap((l) => (land(l) ? [] : (l.source ?? []))))];
	const [sprite] = await Promise.all([
		spriteOf(style.sprite, base).catch(() => undefined),
		...used.map(async (id) => {
			const s = sources[id];
			try {
				if (s.type === "geojson")
					geojson[id] = typeof s.data === "string" ? ((await (await get(open(s.data, base))).json()) as GeoJson) : s.data!;
				else tiles[id] = await tilesOf(id, s, base);
			} catch (e) {
				broken.push((e as Error).message);
				for (const l of layers) if (l.source === id) skipped.push({ id: l.id, type: l.type, why: (e as Error).message });
			}
		}),
	]);
	const left = layers.filter((l) => !l.source || land(l) || tiles[l.source] || geojson[l.source]);
	if (!left.some((l) => l.source) && (!whole || broken.length)) throw new Error(broken[0] ?? "nothing in the style can be drawn");
	const credit = [
			...new Set(
				[...Object.values(tiles).map((t) => t.credit), ...Object.keys(geojson).map((id) => plain(sources[id].attribution))].filter(
					(c) => !!c,
				),
			),
		].join(" · "),
		{ center: c, zoom } = style,
		lat = c?.[1] ?? 0;
	return {
		tiles: {
			name: style.name || new URL(base).host,
			type: "style",
			minZoom: 0,
			maxZoom: 22,
			credit: credit || new URL(base).host,
			sheet: {
				layers: left,
				tiles,
				geojson,
				sprite,
				whole,
				covers: whole || left.some((l) => l.type === "background"),
				buildings: shown.some((l) => l.type === "fill-extrusion"),
			},
		},
		skipped,
		view:
			c && c.every(Number.isFinite) && Math.abs(lat) < 85 && zoom !== undefined && Number.isFinite(zoom)
				? { lon: c[0], lat, zoom: zoom + 1 - Math.log2(Math.cos((lat * Math.PI) / 180)) }
				: null,
	};
}
