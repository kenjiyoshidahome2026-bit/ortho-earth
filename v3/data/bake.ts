// 配列と読み方（accessor）→ 描ける形。読み方は V2 の map.addData（deck.gl の Layer props）と同じ＝(d, i) → 値 か、定数。色は [r, g, b, a?]（0〜255）か CSS の色。
import { buildGeoPBF, keysHead, writeShape } from "../src/geopbf.ts";
import type { Prism } from "../src/extrude.ts";
import { STYLES } from "../src/overlay.ts";
import type { Local } from "../src/overlay.ts";
import { parseColor } from "../maplibre/expr.ts";
import type { Geometry } from "../maplibre/expr.ts";

type Datum = any;
export type Accessor<T> = T | ((d: Datum, i: number) => T);
export type Color = ArrayLike<number> | string | null | undefined;
type RGBA = [number, number, number, number];
export const read = <T>(a: Accessor<T> | undefined, or: T): ((d: Datum, i: number) => T) =>
	typeof a === "function" ? (a as (d: Datum, i: number) => T) : () => (a === undefined ? or : a);
/** 配列・GeoJSON の FeatureCollection・並べられる物 */
export const rows = (data: unknown): Datum[] =>
	Array.isArray(data) ? data : ((data as { features?: Datum[] } | null)?.features ?? Array.from((data ?? []) as Iterable<Datum>));
/** 0〜255 の 4 つ */
export function rgba(c: Color, or: RGBA): RGBA {
	if (c === null || c === undefined) return or;
	if (typeof c === "string") {
		const p = parseColor(c);
		return p ? [p[0], p[1], p[2], p[3] * 255] : or;
	}
	return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 255];
}
export const packed = (c: RGBA): number => {
	const b = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
	return (b(c[0]) | (b(c[1]) << 8) | (b(c[2]) << 16) | (b(c[3]) << 24)) >>> 0;
};
const spot = (p: unknown): number[] | null =>
	p &&
	typeof (p as number[]).length === "number" &&
	(p as number[]).length >= 2 &&
	Number.isFinite(+(p as number[])[0]) &&
	Number.isFinite(+(p as number[])[1])
		? Array.from(p as number[], Number)
		: null;
const pointOf = (d: Datum): unknown => (d?.geometry?.type === "Point" ? d.geometry.coordinates : null);

/** GPU で描く層の中身。nodes＝点（経度・緯度・高さ・時刻）・items＝1 つずつの見た目・segments＝軌跡の線分（始めの点, 物の番号） */
export interface Baked {
	kind: "points" | "arcs" | "trips";
	n: number;
	nodes: Float64Array;
	first: Uint32Array;
	color: Uint32Array;
	color2: Uint32Array;
	size: Float32Array;
	height: Float32Array;
	value: Float32Array;
	index: Uint32Array;
	segments: Uint32Array;
	time: [number, number];
}
export interface Accessors {
	getPosition?: Accessor<unknown>;
	getColor?: Accessor<Color>;
	getRadius?: Accessor<number>;
	getFilterValue?: Accessor<number>;
	getSourcePosition?: Accessor<unknown>;
	getTargetPosition?: Accessor<unknown>;
	getSourceColor?: Accessor<Color>;
	getTargetColor?: Accessor<Color>;
	getWidth?: Accessor<number>;
	getHeight?: Accessor<number>;
	getPath?: Accessor<unknown>;
	getTimestamps?: Accessor<unknown>;
	getPolygon?: Accessor<unknown>;
	getFillColor?: Accessor<Color>;
	getLineColor?: Accessor<Color>;
	getLineWidth?: Accessor<number>;
	getElevation?: Accessor<number>;
	getProperties?: Accessor<Record<string, unknown> | null>;
	/** 読み方の無い時の、層で 1 つの値 */ color?: Color;
	radius?: number;
	width?: number;
	height?: number;
	lineWidth?: number;
	elevation?: number;
	diskResolution?: number;
}
const DOT: RGBA = [230, 77, 51, 217],
	ARC: RGBA = [51, 153, 255, 230],
	TRIP: RGBA = [255, 153, 26, 230];
export function bake(kind: Baked["kind"], data: unknown, o: Accessors): Baked {
	const list = rows(data),
		nodes: number[] = [],
		first: number[] = [],
		color: number[] = [],
		color2: number[] = [],
		size: number[] = [],
		height: number[] = [],
		value: number[] = [],
		index: number[] = [],
		segments: number[] = [],
		time: [number, number] = [Infinity, -Infinity],
		base = rgba(o.color, kind === "points" ? DOT : kind === "arcs" ? ARC : TRIP),
		one = read<Color>(o.getColor, null),
		from = read<Color>(o.getSourceColor ?? o.getColor, null),
		to = read<Color>(o.getTargetColor, null),
		v = read(o.getFilterValue, 0),
		at = read(o.getPosition, null),
		a = read(o.getSourcePosition, null),
		b = read(o.getTargetPosition, null),
		path = read(o.getPath, null),
		when = read(o.getTimestamps, null),
		wide = read(o.getWidth, o.width ?? 2),
		up = read(o.getHeight, o.height ?? 0.3),
		radius = read(o.getRadius, o.radius ?? 3);
	const node = (p: number[], t = 0): void => {
			nodes.push(p[0], p[1], p[2] || 0, t);
		},
		item = (i: number, c: RGBA, c2: RGBA, s: number, h: number, d: Datum): void => {
			color.push(packed(c));
			color2.push(packed(c2));
			size.push(Math.max(0, +s || 0));
			height.push(+h || 0);
			value.push(+v(d, i) || 0);
			index.push(i);
		};
	list.forEach((d, i) => {
		const start = nodes.length / 4;
		if (kind === "points") {
			const p = spot(at(d, i) ?? pointOf(d));
			if (!p) return;
			node(p);
			const c = rgba(one(d, i), base);
			item(i, c, c, radius(d, i), 0, d);
		} else if (kind === "arcs") {
			const p = spot(a(d, i)),
				q = spot(b(d, i));
			if (!p || !q) return;
			node(p);
			node(q);
			const c = rgba(from(d, i), base);
			item(i, c, rgba(to(d, i), c), wide(d, i), up(d, i), d);
		} else {
			const l = ((path(d, i) ?? (d?.geometry?.type === "LineString" ? d.geometry.coordinates : null)) as unknown[] | null)
				?.map(spot)
				.filter((p) => !!p);
			if (!l || l.length < 2) return;
			const t = (when(d, i) ?? d?.properties?.timestamps) as ArrayLike<number> | null | undefined,
				own = t && t.length === l.length;
			l.forEach((p, k) => {
				const s = own ? +t[k] : k;
				time[0] = Math.min(time[0], s);
				time[1] = Math.max(time[1], s);
				node(p, s);
				if (k) segments.push(start + k - 1, color.length);
			});
			const c = rgba(one(d, i), base);
			item(i, c, c, wide(d, i), 0, d);
		}
		first.push(start);
	});
	return {
		kind,
		n: color.length,
		nodes: Float64Array.from(nodes),
		first: Uint32Array.from(first),
		color: Uint32Array.from(color),
		color2: Uint32Array.from(color2),
		size: Float32Array.from(size),
		height: Float32Array.from(height),
		value: Float32Array.from(value),
		index: Uint32Array.from(index),
		segments: Uint32Array.from(segments),
		time: time[0] <= time[1] ? time : [0, 0],
	};
}

/** 面か線の 1 つ。look＝見た目・top＝立てる高さ（m・無ければ地面に貼る） */
export interface Piece {
	index: number;
	type: 1 | 2;
	/** 面なら [外の輪, 穴…] の並び。線なら線の並び */ rings: Float64Array[][];
	fill: RGBA | null;
	line: RGBA | null;
	width: number;
	top: number;
	base: number;
}
const flat = (r: number[][]): Float64Array => {
	const out = new Float64Array(r.length * 2);
	r.forEach((p, i) => {
		out[2 * i] = +p[0];
		out[2 * i + 1] = +p[1];
	});
	return out;
};
const open = (r: number[][]): number[][] => {
	const a = r[0],
		z = r[r.length - 1];
	return r.length > 1 && a[0] === z[0] && a[1] === z[1] ? r.slice(0, -1) : r;
};
export function ringsOf(g: Geometry): { type: 1 | 2; rings: Float64Array[][] } | null {
	switch (g.type) {
		case "Polygon":
			return { type: 2, rings: [(g.coordinates as number[][][]).map((r) => flat(open(r)))] };
		case "MultiPolygon":
			return { type: 2, rings: (g.coordinates as number[][][][]).map((p) => p.map((r) => flat(open(r)))) };
		case "LineString":
			return { type: 1, rings: [[flat(g.coordinates)]] };
		case "MultiLineString":
			return { type: 1, rings: [(g.coordinates as number[][][]).map(flat)] };
		default:
			return null;
	}
}
/** 半径 r（m）の丸。k＝角の数 */
export function disk(lon: number, lat: number, r: number, k = 20): number[][] {
	const dLat = ((r / 6378137) * 180) / Math.PI,
		dLon = dLat / Math.max(1e-6, Math.cos((lat * Math.PI) / 180));
	return Array.from({ length: k }, (_, i) => {
		const a = (i / k) * 2 * Math.PI;
		return [lon + dLon * Math.cos(a), lat + dLat * Math.sin(a)];
	});
}
const BLUE: RGBA = [49, 130, 189, 153],
	NAVY: RGBA = [31, 59, 115, 255];
export function pieces(kind: "polygons" | "paths" | "columns", data: unknown, o: Accessors): Piece[] {
	const fill = read<Color>(o.getFillColor, null),
		line = read<Color>(o.getLineColor, null),
		wide = read(o.getLineWidth, o.lineWidth ?? 1.5),
		high = read(o.getElevation, o.elevation ?? 100),
		up = kind === "columns" || (o.getElevation !== undefined && kind === "polygons"),
		poly = read(o.getPolygon, null),
		path = read(o.getPath, null),
		at = read(o.getPosition, null),
		radius = read(o.getRadius, 100),
		out: Piece[] = [];
	rows(data).forEach((d, index) => {
		let g: { type: string; coordinates: unknown } | null = null;
		const kindOf = d?.geometry?.type as string | undefined;
		if (kind === "columns") {
			const p = spot(at(d, index) ?? pointOf(d)),
				r = +radius(d, index);
			if (p && r > 0) g = { type: "Polygon", coordinates: [disk(p[0], p[1], r, o.diskResolution ?? 20)] };
		} else {
			const v =
				((kind === "polygons" ? poly : path)(d, index) as any) ??
				(kindOf?.endsWith(kind === "polygons" ? "Polygon" : "LineString") ? d.geometry : null);
			if (v)
				g = v.type
					? v
					: kind === "paths"
						? { type: "LineString", coordinates: v }
						: { type: "Polygon", coordinates: typeof v[0]?.[0] === "number" ? [v] : v };
		}
		const s = g && ringsOf(g as Geometry);
		if (!s) return;
		out.push({
			index,
			...s,
			fill: s.type === 2 ? rgba(fill(d, index), BLUE) : null,
			line: kind === "paths" || o.getLineColor !== undefined ? rgba(line(d, index), NAVY) : null,
			width: Math.max(0, +wide(d, index) || 0),
			top: up ? +high(d, index) || 0 : 0,
			base: 0,
		});
	});
	return out;
}
const css = (c: RGBA): string =>
		`rgb(${c
			.slice(0, 3)
			.map((v) => Math.round(v))
			.join(",")})`,
	NAMES = [...STYLES, "@i"];
/** 地面に貼る層（GeoPBF）。bytes を 1 つの並びのまま返す */
export function sheet(list: Piece[], name: string): { bytes: Uint8Array<ArrayBuffer>; local: Local } | null {
	const parts: Uint8Array[] = [],
		b: Local["bounds"] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const p of list) {
		const rings = p.rings.flat().filter((r) => r.length >= (p.type === 2 ? 6 : 4));
		if (!rings.length) continue;
		for (const r of rings)
			for (let i = 0; i < r.length; i += 2) {
				b[0] = Math.min(b[0], r[i]);
				b[1] = Math.min(b[1], r[i + 1]);
				b[2] = Math.max(b[2], r[i]);
				b[3] = Math.max(b[3], r[i + 1]);
			}
		parts.push(
			writeShape(
				{
					type: p.type,
					parts: rings,
					props: {
						"@i": p.index,
						...(p.fill ? { fill: css(p.fill), "fill-opacity": p.fill[3] / 255 } : {}),
						...(p.line
							? { stroke: css(p.line), "stroke-opacity": p.line[3] / 255, "stroke-width": p.width }
							: { "stroke-width": 0 }),
					},
				},
				NAMES,
			),
		);
	}
	if (!parts.length) return null;
	const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.length;
	}
	const bytes = buildGeoPBF(keysHead(NAMES), all) as Uint8Array<ArrayBuffer>;
	return { bytes, local: { name, count: parts.length, bounds: b, levels: [{ upTo: Infinity, file: new Blob([bytes]) }] } };
}
/** 面と線の色の表（globe.paintSheet に渡す形） */
export function dyes(list: Datum[], o: Accessors, paths: boolean): Uint32Array {
	const fill = read<Color>(o.getFillColor, null),
		line = read<Color>(o.getLineColor, null),
		out = new Uint32Array(list.length * 2);
	list.forEach((d, i) => {
		if (!paths) out[2 * i] = packed(rgba(fill(d, i), BLUE));
		if (paths || o.getLineColor !== undefined) out[2 * i + 1] = packed(rgba(line(d, i), NAVY));
	});
	return out;
}
/** 立てる層の柱 */
export const prisms = (list: Piece[]): Prism[] =>
	list.flatMap((p) =>
		p.type === 2 && p.top > p.base
			? p.rings.flatMap((rings) => {
					const r = rings[0];
					if (!r || r.length < 6) return [];
					const box: Prism["box"] = [Infinity, Infinity, -Infinity, -Infinity];
					for (let i = 0; i < r.length; i += 2) {
						box[0] = Math.min(box[0], r[i]);
						box[1] = Math.min(box[1], r[i + 1]);
						box[2] = Math.max(box[2], r[i]);
						box[3] = Math.max(box[3], r[i + 1]);
					}
					const c = p.fill ?? BLUE;
					return [
						{
							rings: rings.filter((q) => q.length >= 6),
							base: p.base,
							top: p.top,
							rgb: [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])] as Prism["rgb"],
							box,
							mid: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] as [number, number],
							piece: p.index,
						},
					];
				})
			: [],
	);
/** 点が面の中に在るか。polygon＝輪・輪の並び・GeoJSON の面。穴と離れた島は、偶奇で決める */
export function inside(polygon: any): (lon: number, lat: number) => boolean {
	const g = polygon?.type === "Feature" ? polygon.geometry : polygon,
		rings: number[][][] =
			g?.type === "Polygon"
				? g.coordinates
				: g?.type === "MultiPolygon"
					? g.coordinates.flat()
					: typeof g?.[0]?.[0] === "number"
						? [g]
						: (g ?? []);
	return (x, y) => {
		let c = false;
		for (const r of rings)
			for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
				const [a, b] = r[i],
					[d, e] = r[j];
				if (b > y !== e > y && x < ((d - a) * (y - b)) / (e - b) + a) c = !c;
			}
		return c;
	};
}
