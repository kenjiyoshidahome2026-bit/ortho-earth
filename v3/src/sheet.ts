// 外の MapLibre style.json で地図を描く（worker の中・?style= を使う人だけが読む）。式は MapLibre の本家の評価器（style-spec）に任せ、面・線・円・画像は地面の 1 枚の絵に、字は地名と線の名前と同じ 2D の canvas に渡す。
// style の zoom は 512 画素の世界の数で、しかも緯度で縮尺が変わる：style の z ＝ V3 の zoom − 1 ＋ log2(cos 緯度)。
import { featureFilter, isExpression, latest, normalizePropertyExpression } from "@maplibre/maplibre-gl-style-spec";
import { TEX, jacobian, tileZoom } from "./ground.ts";
import type { Land } from "./ground.ts";
import { density, hillshade, ramped } from "./shading.ts";
import type { Ink } from "./shading.ts";
import { clamp, ecef, tileSide } from "./math.ts";
import { MercatorReader, grid, latOf, lonOf, mercX, mercY } from "./mercator.ts";
import type { Drawn, Mercator } from "./mercator.ts";
import { items, placer, unfold } from "./overlay.ts";
import { chain } from "./streets.ts";
import type { Street } from "./streets.ts";
import type { PlaceStyle } from "./style.ts";
import type { Place } from "./worker.ts";

/** style の層（使う欄だけ） */
export interface StyleLayer {
	id: string;
	type: string;
	source?: string;
	"source-layer"?: string;
	filter?: unknown;
	minzoom?: number;
	maxzoom?: number;
	paint?: Record<string, unknown>;
	layout?: Record<string, unknown>;
}
export interface Sprite {
	image: Blob;
	index: Record<string, { x: number; y: number; width: number; height: number; pixelRatio?: number; sdf?: boolean }>;
}
export interface GeoJson {
	type: string;
	features?: GeoJson[];
	geometry?: GeoJson | null;
	geometries?: GeoJson[];
	coordinates?: unknown;
	properties?: Record<string, unknown> | null;
	id?: string | number;
}
export interface Sheet {
	layers: StyleLayer[];
	tiles: Record<string, Mercator>;
	geojson: Record<string, GeoJson>;
	sprite?: Sprite;
	/** 地の色を持つ＝V3 の道・地名の代わりになる（無ければ、V3 の地図に重ねる） */ covers: boolean;
	/** 立体の建物の層を持つ＝V3 の建物・木・鉄塔を残す */ buildings: boolean;
}
export interface Words {
	places: Place[];
	streets: Street[];
}
type Ctx = OffscreenCanvasRenderingContext2D;

/** 描ける種類 */
export const DRAWN = new Set(["background", "fill", "line", "circle", "raster", "symbol", "hillshade", "color-relief", "heatmap"]);
interface Fact {
	type: 1 | 2 | 3;
	id?: unknown;
	properties: Record<string, unknown>;
}
type Value = {
	evaluate(
		g: { zoom: number; elevation?: number; heatmapDensity?: number; lineProgress?: number },
		f?: Fact,
		state?: object,
		tile?: undefined,
		images?: string[],
	): unknown;
};
/** 読み解いた層。式の間違いは、作る時に投げる */
export class Rule {
	readonly l: StyleLayer;
	readonly min: number;
	readonly max: number;
	private values = new Map<string, Value>();
	private pass: (z: number, f: Fact) => boolean;
	private tokens: boolean;
	constructor(l: StyleLayer) {
		this.l = l;
		this.min = l.minzoom ?? -Infinity;
		this.max = l.maxzoom ?? Infinity;
		const spec = latest as unknown as Record<string, Record<string, never>>;
		for (const part of ["paint", "layout"] as const)
			for (const [k, s] of Object.entries(spec[`${part}_${l.type}`] ?? {})) {
				const v = l[part]?.[k] ?? (s as { default?: unknown }).default;
				if (v === undefined || k === "visibility") continue;
				if (
					Array.isArray(v) &&
					typeof v[0] === "string" &&
					!isExpression(v) &&
					!/rray|padding|Collection/.test((s as { type: string }).type)
				)
					throw new Error(`${k}: unknown expression "${v[0]}"`);
				this.values.set(k, normalizePropertyExpression(v as never, `${l.id}.${k}`, s) as Value);
			}
		const f = featureFilter(l.filter as never, l.id);
		this.pass = (zoom, q) => f.filter({ zoom }, q as never);
		this.tokens = !isExpression(l.layout?.["text-field"]);
	}
	/** 書いてあるか（既定の値ではなく） */
	has(k: string): boolean {
		return (this.l.paint?.[k] ?? this.l.layout?.[k]) !== undefined;
	}
	on(z: number, f: Fact): boolean {
		return this.pass(z, f);
	}
	at<T>(k: string, z: number, f?: Fact, images?: string[]): T {
		return this.values.get(k)?.evaluate({ zoom: z }, f, {}, undefined, images) as T;
	}
	/** 標高・混み具合・線の上の割合で決まる色 */
	ink(k: string, z: number, more: { elevation?: number; heatmapDensity?: number; lineProgress?: number }): Ink {
		return (this.values.get(k)?.evaluate({ zoom: z, ...more }) ?? { r: 0, g: 0, b: 0, a: 0 }) as Ink;
	}
	/** 1 つでも並びでも */
	list<T>(k: string, z: number): T[] {
		const v = this.at<{ values?: T[] } | T>(k, z);
		return (v as { values?: T[] })?.values ?? [v as T];
	}
	num(k: string, z: number, f?: Fact): number {
		return Number(this.at(k, z, f)) || 0;
	}
	css(k: string, z: number, f?: Fact): string {
		return String(this.at(k, z, f) ?? "rgba(0,0,0,0)");
	}
	/** 字（"{name}" の古い書き方も） */
	text(k: string, z: number, f: Fact): string {
		const s = String(this.at(k, z, f) ?? "");
		return this.tokens || k !== "text-field" ? s.replace(/\{([^{}]+)\}/g, (_, p: string) => String(f.properties[p] ?? "")) : s;
	}
}
/** 標高から作る層 */
const LAND = /^(hillshade|color-relief)$/;
/** 混み具合の絵の粗さ（絵の何画素を 1 画素に）と、周りの点を集める幅（タイルの辺の倍） */
const HEAT = 4,
	PAD = 0.12;
/** 模様の高さ（px） */
const tall = new WeakMap<CanvasPattern, number>();
const sheetOf = (px: Uint8ClampedArray<ArrayBuffer>, n: number): OffscreenCanvas => {
	const cv = new OffscreenCanvas(n, n);
	cv.getContext("2d")!.putImageData(new ImageData(px, n, n), 0, 0);
	return cv;
};
/** 陰影か標高の色の 1 枚。標高は V3 が地面に使っている物（style の標高タイルは取りに行かない） */
function landscape(r: Rule, { at, slope }: Awaited<ReturnType<Land>>, z: number): (g: Ctx) => boolean {
	const m = slope.size,
		n = m - 2;
	let px: Uint8ClampedArray<ArrayBuffer>;
	if (r.l.type === "hillshade")
		px = hillshade(
			slope,
			{
				method: r.at("hillshade-method", z),
				exaggeration: clamp(r.num("hillshade-exaggeration", z), 0, 1),
				directions: r.list("hillshade-illumination-direction", z),
				altitudes: r.list("hillshade-illumination-altitude", z),
				shadows: r.list("hillshade-shadow-color", z),
				highlights: r.list("hillshade-highlight-color", z),
				accent: r.at("hillshade-accent-color", z),
			},
			z,
		);
	else {
		const h = new Float32Array(m * m);
		let lo = Infinity,
			hi = -Infinity;
		for (let i = 0; i < h.length; i++) {
			h[i] = at(((i % m) - 0.5) / n, (((i / m) | 0) - 0.5) / n);
			lo = Math.min(lo, h[i]);
			hi = Math.max(hi, h[i]);
		}
		px = ramped(h, lo, hi, (elevation) => r.ink("color-relief-color", z, { elevation }));
	}
	const cv = sheetOf(px, m);
	return (g) => {
		g.imageSmoothingQuality = "high";
		g.drawImage(cv, -TEX / n, -TEX / n, (TEX * m) / n, (TEX * m) / n);
		return true;
	}; // 縁の外の 1 画素も引き伸ばす＝隣のタイルとつながる
}
const clear = (css: string): boolean => /^rgba\(.*,\s*0\)$/.test(css);

/** GeoJSON → タイルを解いた物と同じ形 */
export function shapesOf(g: GeoJson): Drawn[] {
	const out: { type: 0 | 1 | 2; parts: Float64Array[]; props: Record<string, unknown>; id?: unknown }[] = [],
		line = (c: unknown): Float64Array => new Float64Array((c as number[][]).flatMap((p) => [p[0], p[1]]));
	const put = (q: GeoJson | null | undefined, props: Record<string, unknown>, id: unknown): void => {
		if (!q) return;
		const c = q.coordinates as never[],
			many = /^Multi/.test(q.type),
			add = (type: 0 | 1 | 2, parts: Float64Array[]): void => {
				if (parts.length) out.push({ type, parts, props, id });
			};
		if (q.type === "FeatureCollection") for (const f of q.features ?? []) put(f, {}, undefined);
		else if (q.type === "Feature") put(q.geometry, q.properties ?? {}, q.id);
		else if (q.type === "GeometryCollection") for (const f of q.geometries ?? []) put(f, props, id);
		else if (/Point$/.test(q.type)) add(0, [line(many ? c : [c])]);
		else if (/LineString$/.test(q.type)) add(1, (many ? c : [c]).map(line));
		else if (/Polygon$/.test(q.type)) for (const p of (many ? c : [c]) as unknown[][]) add(2, p.map(line));
	};
	put(g, {}, undefined);
	return items(out as never, {}).map((item, i) => ({
		item,
		layer: "",
		props: out[i].props,
		id: out[i].id,
		shape: { type: out[i].type, parts: out[i].parts },
	}));
}
/** 面の一番大きい輪の重心（字を置く所） */
function middle(parts: Float64Array[]): [number, number] {
	let best = 0,
		at: [number, number] = [parts[0][0], parts[0][1]];
	for (const p of parts) {
		let a = 0,
			x = 0,
			y = 0;
		const ox = p[0],
			oy = p[1];
		for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
			const k = (p[j] - ox) * (p[i + 1] - oy) - (p[i] - ox) * (p[j + 1] - oy);
			a += k;
			x += (p[i] + p[j] - 2 * ox) * k;
			y += (p[i + 1] + p[j + 1] - 2 * oy) * k;
		}
		if (Math.abs(a) > best) {
			best = Math.abs(a);
			at = [ox + x / (3 * a), oy + y / (3 * a)];
		}
	}
	return at;
}
/** 長い字を折る（1 行の長さは em。漢字とかなは 1 em、他は半分と見る） */
export function wrap(s: string, most: number): string {
	const wide = (t: string): number => [...t].reduce((n, c) => n + (c > "\u2e7f" ? 1 : 0.55), 0);
	return s
		.split("\n")
		.map((row) => {
			const all = wide(row);
			if (all <= most * 1.2 || !(most > 0)) return row;
			const count = Math.ceil(all / most),
				words = row.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+\s*|\s+/g) ?? [];
			for (let goal = (all / count) * 1.05; ; goal *= 1.1) {
				// どの行も同じくらいの長さに
				const out: string[] = [];
				let line = "";
				for (const w of words) {
					if (line && wide(line + w.trimEnd()) > goal) {
						out.push(line.trimEnd());
						line = "";
					}
					line += w;
				}
				if (line) out.push(line.trimEnd());
				if (out.length <= count || goal > most) return out.join("\n");
			}
		})
		.join("\n");
}
/** 線を、地面の上で右へ d（画素）ずらす。m＝絵の座標 → 地面の向きの 2×2 */
function beside(p: Float64Array, d: number, [a, b, c, e]: number[]): Float64Array {
	const n = p.length / 2,
		q = new Float64Array(p.length),
		X = (i: number) => p[2 * i] * a + p[2 * i + 1] * c,
		Y = (i: number) => -(p[2 * i] * b + p[2 * i + 1] * e),
		det = a * e - b * c;
	for (let i = 0; i < n; i++) {
		const l = Math.max(0, i - 1),
			r = Math.min(n - 1, i + 1),
			dx = X(r) - X(l),
			dy = Y(r) - Y(l),
			k = Math.hypot(dx, dy) || 1,
			gx = (-dy / k) * d,
			gy = -((dx / k) * d); // 地面の座標は北が上
		q[2 * i] = p[2 * i] + (gx * e - gy * c) / det;
		q[2 * i + 1] = p[2 * i + 1] + (gy * a - gx * b) / det;
	}
	return q;
}
const ANCHOR: Record<string, [number, number]> = {
	center: [0, 0],
	left: [0.5, 0],
	right: [-0.5, 0],
	top: [0, 0.5],
	bottom: [0, -0.5],
	"top-left": [0.5, 0.5],
	"top-right": [-0.5, 0.5],
	"bottom-left": [0.5, -0.5],
	"bottom-right": [-0.5, -0.5],
};
/** 地面の 1 枚に載せる字の数の上限 */
const MOST_WORDS = 400;

/** 1 つの供給元の、この絵に掛かるタイル。edge＝自分の枠（無ければ切らない） */
interface Part {
	list: Map<string, Drawn[]>;
	edge: Path2D | null;
	/** このタイルの受け持ち（隣のタイルにも入っている点を、2 度数えない） */ own?(lon: number, lat: number): boolean;
}
/** この絵に掛かる地物だけ（p＝絵の画素）。同じ層の表を、style の何十もの層が見る＝初めに 1 度だけ選ぶ */
type Near = (part: Part, layer: string | undefined) => { d: Drawn; f: Fact; p: Float64Array[] }[];
export class SheetReader {
	readonly covers = true;
	private rules: Rule[];
	private readers = new Map<string, MercatorReader>();
	private fixed = new Map<string, Drawn[]>();
	private sheet: Sheet;
	private images: string[];
	private sprite: Promise<ImageBitmap> | null = null;
	constructor(s: Sheet) {
		this.sheet = s;
		this.images = Object.keys(s.sprite?.index ?? {});
		this.rules = s.layers.flatMap((l) => {
			try {
				return [new Rule(l)];
			} catch {
				return [];
			}
		}); // 開く時に確かめて、数えてある（drop/style.ts）
		for (const [k, m] of Object.entries(s.tiles)) this.readers.set(k, new MercatorReader(m));
		for (const [k, g] of Object.entries(s.geojson)) this.fixed.set(k, shapesOf(g));
	}
	private async pattern(g: Ctx, name: string): Promise<CanvasPattern | null> {
		const { sprite } = this.sheet,
			i = sprite?.index[name];
		if (!sprite || !i) return null;
		const im = await (this.sprite ??= createImageBitmap(sprite.image)),
			k = i.pixelRatio ?? 1,
			cv = new OffscreenCanvas(Math.max(1, Math.round(i.width / k)), Math.max(1, Math.round(i.height / k)));
		cv.getContext("2d")!.drawImage(im, i.x, i.y, i.width, i.height, 0, 0, cv.width, cv.height);
		const p = g.createPattern(cv, "repeat");
		if (p) tall.set(p, cv.height);
		return p;
	}
	async picture(
		order: number,
		npix: number,
		dpr: number,
		land?: Land,
	): Promise<{ draw?: (g: Ctx) => boolean; lost: boolean; words?: (height: (u: number, v: number) => number) => Words }> {
		const { X, Y, lat } = grid(order, npix),
			shift = 1 - Math.log2(Math.cos((clamp(lat, -85, 85) * Math.PI) / 180)),
			z = tileZoom(order, dpr) - shift,
			uv = unfold(order, npix);
		const live = this.rules.filter((r) => (r.l.type === "symbol" ? z > r.min - 1.5 && z < r.max + 1 : z >= r.min && z < r.max)),
			used = new Set(live.map((r) => r.l.source)),
			vectors = new Map<string, Part[]>(),
			pictures = new Map<string, (g: Ctx) => boolean>();
		let lost = false;
		await Promise.all(
			[...used].map(async (id) => {
				if (id === undefined) return;
				const own = this.fixed.get(id),
					reader = this.readers.get(id),
					m = this.sheet.tiles[id];
				if (own) {
					vectors.set(id, [{ list: new Map([["", own]]), edge: null }]);
					return;
				}
				if (!reader) return;
				const image = m.type === "image",
					at = image ? Math.round(z + Math.log2((512 / (m.size ?? 256)) * dpr)) : Math.floor(z + 0.01),
					far = live.some((r) => r.l.type === "heatmap" && r.l.source === id) ? 1 + 2 * PAD : 1,
					wide = (a: Float64Array): Float64Array => {
						const c = (Math.min(...a) + Math.max(...a)) / 2;
						return far > 1 ? a.map((v) => c + (v - c) * far) : a;
					},
					need = reader.around(wide(X), wide(Y), at);
				if (!need) return;
				if (image) {
					const p = await reader.pixels(need.list, need.z, X, Y);
					if (p.lost) lost = true;
					if (p.draw) pictures.set(id, p.draw);
					return;
				}
				const n = 2 ** need.z,
					grow = 0.6 / (n && (40075017 * Math.cos((lat * Math.PI) / 180)) / n / (tileSide(order) / TEX)); // 切り口に地の色の筋が出ないよう、隣へ少しだけはみ出す
				vectors.set(
					id,
					await Promise.all(
						need.list.map(async ([x, y]): Promise<Part> => {
							const list = new Map<string, Drawn[]>();
							for (const d of await reader.tile(need.z, ((x % n) + n) % n, y).catch((): Drawn[] => {
								lost = true;
								return [];
							})) {
								const l = list.get(d.layer);
								if (l) l.push(d);
								else list.set(d.layer, [d]);
							}
							const edge = new Path2D(),
								M = 24,
								k = 1 + 2 * grow;
							for (const [a, b, c, d] of [
								[0, 0, 1, 0],
								[1, 0, 0, 1],
								[1, 1, -1, 0],
								[0, 1, 0, -1],
							])
								for (let i = 0; i < M; i++) {
									const [u, v] = uv(
										lonOf((x - grow + (a + (c * i) / M) * k) / n),
										latOf(clamp((y - grow + (b + (d * i) / M) * k) / n, 0, 1)),
									);
									if (!a && !b && !i) edge.moveTo(u * TEX, v * TEX);
									else edge.lineTo(u * TEX, v * TEX);
								}
							edge.closePath();
							return {
								list,
								edge,
								own: (lon, lat) => {
									const u = mercX(lon) * n - (((x % n) + n) % n),
										v = mercY(lat) * n - y;
									return u >= 0 && u < 1 && v >= 0 && v < 1;
								},
							};
						}),
					),
				);
			}),
		);
		const patterns = new Map<string, CanvasPattern | null>(),
			scratch = new OffscreenCanvas(1, 1).getContext("2d")!;
		for (const r of live)
			for (const k of ["fill-pattern", "background-pattern", "line-pattern"])
				if (r.has(k) && r.l.type + "-pattern" === k)
					for (const f of [
						undefined,
						...(vectors.get(r.l.source ?? "") ?? []).flatMap((p) => p.list.get(r.l["source-layer"] ?? "") ?? []).map(factOf),
					]) {
						let name = "";
						try {
							name = String(r.at(k, z, f, this.images) ?? "");
						} catch {
							/* 地物が要る式 */
						}
						if (name && !patterns.has(name)) patterns.set(name, await this.pattern(scratch, name));
					}
		const ready = land && live.some((r) => LAND.test(r.l.type)) ? await land() : null;
		for (const r of live) if (ready && LAND.test(r.l.type)) pictures.set(r.l.id, landscape(r, ready, z));
		const place = placer(order, npix),
			kept = new Map<Drawn[], ReturnType<Near>>(),
			near: Near = ({ list }, layer = "") => {
				const l = list.get(layer);
				if (!l) return [];
				let k = kept.get(l);
				if (!k)
					kept.set(
						l,
						(k = l.flatMap((d) => {
							const p = place(d.item);
							return p ? [{ d, f: factOf(d), p }] : [];
						})),
					);
				return k;
			};
		return {
			lost,
			draw: (g) =>
				this.draw(
					g,
					live.filter((r) => r.l.type !== "symbol"),
					vectors,
					near,
					pictures,
					patterns,
					z,
					order,
					npix,
					dpr,
				),
			words: (h) =>
				this.words(
					live.filter((r) => r.l.type === "symbol"),
					vectors,
					near,
					z,
					shift,
					order,
					npix,
					h,
				),
		};
	}
	/** 混み具合の絵 */
	private heat(g: Ctx, r: Rule, parts: Part[], z: number, order: number, npix: number, dpr: number, J: number[]): boolean {
		const S = TEX / HEAT,
			uv = unfold(order, npix),
			spots: [number, number, number, number][] = [],
			strong = r.num("heatmap-intensity", z),
			k = HEAT / dpr;
		for (const { list, own } of parts)
			for (const d of list.get(r.l["source-layer"] ?? "") ?? []) {
				const f = factOf(d);
				if (d.shape.type !== 0 || !r.on(z, f)) continue;
				const w = r.num("heatmap-weight", z, f) * strong,
					R = r.num("heatmap-radius", z, f) / k;
				for (const p of d.shape.parts)
					for (let i = 0; i < p.length; i += 2) {
						if (own && !own(p[i], p[i + 1])) continue;
						const [u, v] = uv(p[i], p[i + 1]);
						if (u > -0.5 && u < 1.5 && v > -0.5 && v < 1.5) spots.push([u * S, v * S, R, w]);
					}
			}
		if (!spots.length) return false;
		const im = sheetOf(
			ramped(density(S, spots, J), 0, 1, (v) => r.ink("heatmap-color", z, { heatmapDensity: v })),
			S,
		);
		g.globalAlpha = r.num("heatmap-opacity", z);
		g.imageSmoothingQuality = "high";
		g.drawImage(im, 0, 0, TEX, TEX);
		return true;
	}
	/** 模様か、始まりから終わりへ色の変わる線：短く切って 1 本ずつ引く */
	private ribbon(
		g: Ctx,
		r: Rule,
		l: { f: Fact; p: Float64Array[] }[],
		patterns: Map<string, CanvasPattern | null>,
		z: number,
		dpr: number,
		m: DOMMatrix,
	): boolean {
		const back = m.inverse(),
			graded = r.has("line-gradient");
		let any = false;
		g.save();
		g.transform(m.a, m.b, m.c, m.d, 0, 0);
		g.lineCap = "round";
		for (const { f, p } of l) {
			const paint = graded ? null : patterns.get(String(r.at("line-pattern", z, f, this.images) ?? "")),
				wide = r.num("line-width", z, f) * dpr;
			if ((!graded && !paint) || !(wide > 0)) continue;
			g.globalAlpha = r.num("line-opacity", z, f);
			g.lineWidth = wide;
			any = true;
			for (const q of p) {
				const at = (i: number): [number, number] => [back.a * q[i] + back.c * q[i + 1], back.b * q[i] + back.d * q[i + 1]];
				let all = 0,
					run = 0;
				for (let i = 2; i < q.length; i += 2) {
					const [a, b] = at(i - 2),
						[c, d] = at(i);
					all += Math.hypot(c - a, d - b);
				}
				for (let i = 2; i < q.length; i += 2) {
					const [a, b] = at(i - 2),
						[c, d] = at(i),
						long = Math.hypot(c - a, d - b);
					if (!long) continue;
					const n = graded ? Math.min(256, Math.ceil((long / all) * 64)) : 1;
					for (let k = 0; k < n; k++) {
						g.beginPath();
						g.moveTo(a + ((c - a) * k) / n, b + ((d - b) * k) / n);
						g.lineTo(a + ((c - a) * (k + 1)) / n, b + ((d - b) * (k + 1)) / n);
						if (graded)
							g.strokeStyle = String(r.ink("line-gradient", z, { lineProgress: (run + (long * (k + 0.5)) / n) / all }));
						else {
							paint!.setTransform(
								new DOMMatrix()
									.translate(a, b)
									.rotate((Math.atan2(d - b, c - a) * 180) / Math.PI)
									.translate(-run, -wide / 2)
									.scale(wide / (tall.get(paint!) ?? wide)),
							);
							g.strokeStyle = paint!;
						}
						g.stroke();
					}
					run += long;
				}
			}
		}
		g.restore();
		return any;
	}
	private draw(
		g: Ctx,
		rules: Rule[],
		vectors: Map<string, Part[]>,
		near: Near,
		pictures: Map<string, (g: Ctx) => boolean>,
		patterns: Map<string, CanvasPattern | null>,
		z: number,
		order: number,
		npix: number,
		dpr: number,
	): boolean {
		const side = tileSide(order),
			J = jacobian(order, npix).map((v) => v / side),
			[ja, jb, jc, jd] = J,
			det = ja * jd - jb * jc;
		let any = false;
		/** ペン先を、地面の上で丸くする */
		const pen = (): void => g.setTransform(jd / det, -jb / det, -jc / det, ja / det, 0, 0),
			trace = (t: Ctx | Path2D, p: Float64Array, close: boolean): void => {
				for (let i = 0; i < p.length; i += 2)
					if (i) t.lineTo(p[i], p[i + 1]);
					else t.moveTo(p[i], p[i + 1]);
				if (close) t.closePath();
			};
		for (const r of rules) {
			const { type, source = "" } = r.l;
			g.save();
			if (type === "background") {
				const p = r.has("background-pattern") && patterns.get(String(r.at("background-pattern", z, undefined, this.images)));
				g.globalAlpha = r.num("background-opacity", z);
				g.fillStyle = p || r.css("background-color", z);
				g.fillRect(0, 0, TEX, TEX);
				any = true;
			} else if (type === "raster") {
				g.globalAlpha = r.num("raster-opacity", z);
				if (g.globalAlpha > 0 && pictures.get(source)?.(g)) any = true;
			} else if (LAND.test(type)) {
				g.globalAlpha = type === "color-relief" ? r.num("color-relief-opacity", z) : 1;
				if (pictures.get(r.l.id)?.(g)) any = true;
			} else if (type === "heatmap") {
				if (this.heat(g, r, vectors.get(source) ?? [], z, order, npix, dpr, J)) any = true;
			} else
				for (const part of vectors.get(source) ?? []) {
					const { edge } = part;
					let found = near(part, r.l["source-layer"]).filter(
						({ d, f }) =>
							(type === "circle" ? d.item.type === 0 : type === "line" ? d.item.type > 0 : d.item.type === 2) && r.on(z, f),
					);
					if (!found.length) continue;
					if (r.has(type + "-sort-key"))
						found = found.map((q) => ({ ...q, k: r.num(type + "-sort-key", z, q.f) })).sort((a, b) => a.k - b.k);
					g.save();
					if (edge && type !== "circle") g.clip(edge);
					if (type === "fill")
						for (const { f, p } of found) {
							const alpha = r.num("fill-opacity", z, f);
							if (alpha <= 0) continue;
							const pattern = r.has("fill-pattern")
									? patterns.get(String(r.at("fill-pattern", z, f, this.images) ?? ""))
									: null,
								color = r.css("fill-color", z, f);
							if (r.has("fill-pattern") && !pattern) continue;
							g.beginPath();
							for (const q of p) trace(g, q, true);
							g.globalAlpha = alpha;
							g.fillStyle = pattern || color;
							g.fill("evenodd");
							any = true;
							if (r.has("fill-outline-color") && !pattern) {
								g.save();
								pen();
								g.lineWidth = 1;
								g.strokeStyle = r.css("fill-outline-color", z, f);
								g.stroke();
								g.restore();
							}
						}
					else if (type === "circle")
						for (const { f, p } of found) {
							const radius = r.num("circle-radius", z, f) * dpr,
								w = r.num("circle-stroke-width", z, f) * dpr;
							for (const q of p)
								for (let i = 0; i < q.length; i += 2) {
									g.save();
									g.translate(q[i], q[i + 1]);
									g.transform(jd / det, -jb / det, -jc / det, ja / det, 0, 0);
									g.beginPath();
									g.arc(0, 0, radius, 0, 7);
									g.globalAlpha = r.num("circle-opacity", z, f);
									g.fillStyle = r.css("circle-color", z, f);
									g.fill();
									if (w > 0) {
										g.beginPath();
										g.arc(0, 0, radius + w / 2, 0, 7);
										g.globalAlpha = r.num("circle-stroke-opacity", z, f);
										g.lineWidth = w;
										g.strokeStyle = r.css("circle-stroke-color", z, f);
										g.stroke();
									}
									g.restore();
									any = true;
								}
						}
					else if (r.has("line-pattern") || r.has("line-gradient")) {
						if (this.ribbon(g, r, found, patterns, z, dpr, new DOMMatrix([jd / det, -jb / det, -jc / det, ja / det, 0, 0])))
							any = true;
					} else {
						// 同じ見た目の線は 1 筆で引く（透ける線が、継ぎ目で濃くならない）
						const strokes = new Map<string, { path: Path2D; color: string; alpha: number; width: number; dash: number[] }>(),
							cap = r.at<CanvasLineCap>("line-cap", z),
							dash = r.has("line-dasharray") ? Array.from(r.at<ArrayLike<number>>("line-dasharray", z) ?? [], Number) : [];
						for (const { d, f, p } of found) {
							const alpha = r.num("line-opacity", z, f),
								width = r.num("line-width", z, f),
								color = r.css("line-color", z, f);
							if (alpha <= 0 || width <= 0 || clear(color)) continue;
							const gap = r.num("line-gap-width", z, f),
								off = r.num("line-offset", z, f),
								key = [color, alpha, width].join("|");
							let s = strokes.get(key);
							if (!s) strokes.set(key, (s = { path: new Path2D(), color, alpha, width, dash }));
							for (const q of p)
								for (const o of gap > 0 ? [off - (gap + width) / 2, off + (gap + width) / 2] : [off])
									trace(s.path, o ? beside(q, o * dpr, J) : q, d.item.type === 2 && !d.item.ll);
						}
						g.lineCap = cap ?? "butt";
						g.lineJoin = r.at<CanvasLineJoin>("line-join", z) ?? "miter";
						g.miterLimit = 2;
						for (const s of strokes.values()) {
							const m = new DOMMatrix([jd / det, -jb / det, -jc / det, ja / det, 0, 0]),
								local = new Path2D();
							local.addPath(s.path, m.inverse());
							g.save();
							g.transform(m.a, m.b, m.c, m.d, 0, 0);
							g.globalAlpha = s.alpha;
							g.strokeStyle = s.color;
							g.lineWidth = Math.max(s.width * dpr, 0.4);
							g.setLineDash(s.dash.some((v) => v > 0) ? s.dash.map((v) => v * s.width * dpr) : []);
							g.stroke(local);
							g.restore();
							any = true;
						}
					}
					g.restore();
				}
			g.restore();
		}
		return any;
	}
	/** この 1 枚に載る字。height＝絵の位置の標高 */
	private words(
		rules: Rule[],
		vectors: Map<string, Part[]>,
		close: Near,
		z: number,
		shift: number,
		order: number,
		npix: number,
		height: (u: number, v: number) => number,
	): Words {
		const uv = unfold(order, npix),
			n = 2 ** Math.max(0, Math.round(z)),
			places: Place[] = [],
			roads = new Map<string, { kind: number; text: string; look: Street["look"]; lines: number[][] }>(),
			seen = new Set<string>(),
			high = (u: number, v: number) => Math.max(0, height(clamp(u, 0, 1), clamp(v, 0, 1)));
		const inside = ([u, v]: [number, number]): boolean => u >= 0 && u < 1 && v >= 0 && v < 1;
		// 後に書いた層ほど大事
		[...rules].reverse().forEach((r, kind) => {
			const from = r.min + shift,
				to = r.max + shift,
				near = clamp(z, r.min, Math.max(r.min, r.max - 0.01));
			for (const part of vectors.get(r.l.source ?? "") ?? [])
				for (const { d, f } of close(part, r.l["source-layer"])) {
					if (!r.on(near, f)) continue;
					const along = d.shape.type > 0 && r.at("symbol-placement", near, f) !== "point";
					let text = r.text("text-field", near, f).trim();
					const how = r.at("text-transform", near, f),
						name = r.has("icon-image") ? r.text("icon-image", near, f) : "",
						pic = this.sheet.sprite?.index[name],
						fit = r.at<string>("icon-text-fit", near, f);
					if (how === "uppercase") text = text.toUpperCase();
					else if (how === "lowercase") text = text.toLowerCase();
					if (!text && !pic) continue;
					if (r.num("text-opacity", near, f) <= 0 && r.num("text-opacity", near + 1, f) <= 0 && !pic) continue;
					const size = (k: string, scale = 1): [number, number][] => {
						const l = [-1, 0, 1, 2].map((q): [number, number] => [near + q + shift, r.num(k, near + q, f) * scale]);
						return l.every((q) => q[1] === l[0][1]) ? [l[0]] : l;
					};
					const color = r.css("text-color", near, f),
						halo = r.num("text-halo-width", near, f) > 0 ? r.css("text-halo-color", near, f) : "rgba(0,0,0,0)";
					if (along && !pic) {
						text = text.replace(/\s*\n\s*/g, " ");
						const k = kind + "|" + text;
						let q = roads.get(k);
						if (!q)
							roads.set(
								k,
								(q = {
									kind,
									text,
									look: { from, to, size: Math.round(r.num("text-size", near, f) * 2) / 2, color, halo },
									lines: [],
								}),
							);
						for (const p of d.shape.parts)
							if (p.length > 3) q.lines.push(Array.from(p, (v, i) => (i % 2 ? mercY(v) : mercX(v)) * n));
						continue;
					}
					// 線の上の絵（道の番号の札など）は、線の真ん中に 1 つ
					const spots: [number, number][] =
						d.shape.type === 0
							? d.shape.parts.flatMap((p) =>
									Array.from({ length: p.length / 2 }, (_, i): [number, number] => [p[2 * i], p[2 * i + 1]]),
								)
							: d.shape.type === 1
								? d.shape.parts.map((p): [number, number] => {
										const i = (p.length >> 2) * 2;
										return [p[i], p[i + 1]];
									})
								: [middle(d.shape.parts)];
					for (const s of spots) {
						const q = uv(...s);
						if (!inside(q)) continue;
						const once = `${kind}|${text}|${name}|${along ? "" : q.map((v) => Math.round(v * 200))}`;
						if (seen.has(once)) continue;
						seen.add(once);
						const variable = r.at<{ values?: unknown[] } | string[] | undefined>("text-variable-anchor", near, f),
							first = Array.isArray(variable) ? variable[0] : undefined,
							a = ANCHOR[first ?? r.at<string>("text-anchor", near, f)] ?? ANCHOR.center,
							off =
								first && r.has("text-radial-offset")
									? a.map((v) => Math.sign(v) * r.num("text-radial-offset", near, f))
									: Array.from(r.at<ArrayLike<number>>("text-offset", near, f) ?? [0, 0]),
							ia = ANCHOR[r.at<string>("icon-anchor", near, f)] ?? ANCHOR.center,
							io = Array.from(r.at<ArrayLike<number>>("icon-offset", near, f) ?? [0, 0]);
						const bold = /bold|semibold|black|heavy/i.test(JSON.stringify(r.l.layout?.["text-font"] ?? "")),
							italic = /italic|oblique/i.test(JSON.stringify(r.l.layout?.["text-font"] ?? ""));
						const look: PlaceStyle = {
							rank: kind,
							from,
							to,
							size: size("text-size"),
							color,
							halo,
							bold,
							italic,
							shift: [a[0], a[1], off[0], off[1]],
							...(pic && {
								icon: {
									name,
									...(pic.sdf && {
										tint: {
											color: r.css("icon-color", near, f),
											halo: r.css("icon-halo-color", near, f),
											wide: r.num("icon-halo-width", near, f),
										},
									}),
									scale: size("icon-size"),
									at: [ia[0], ia[1], io[0], io[1]],
									...(text &&
										fit !== "none" && {
											fit: Array.from(
												r.at<{ values?: number[] }>("icon-text-fit-padding", near, f)?.values ?? [0, 0, 0, 0],
											),
										}),
								},
							}),
						};
						if (!text && !look.icon) continue;
						places.push({
							lon: s[0],
							lat: s[1],
							h: high(...q),
							props: {
								kind: r.l.id,
								name: wrap(text, r.num("text-max-width", near, f)),
								order: r.has("symbol-sort-key") ? clamp(r.num("symbol-sort-key", near, f) / 1e6, -0.49, 0.49) : 0,
							},
							look,
						});
					}
				}
		});
		const streets = [...roads.values()].flatMap(({ kind, text, look, lines }) =>
			chain(lines).flatMap((l): Street[] => {
				const m = (l.length >> 2) * 2,
					ll = (i: number): [number, number] => [lonOf(l[i] / n), latOf(l[i + 1] / n)];
				if (!inside(uv(...ll(m)))) return []; // 真ん中の在る 1 枚だけが持つ
				const line = new Float64Array((l.length / 2) * 3);
				for (let i = 0; i < l.length; i += 2) {
					const p = ll(i);
					line.set(ecef(...p, high(...uv(...p))), (i / 2) * 3);
				}
				return [{ kind, names: { name: text }, line, look }];
			}),
		);
		return { places: places.slice(0, MOST_WORDS), streets: streets.slice(0, MOST_WORDS) };
	}
}
const factOf = (d: Drawn): Fact => ({ type: (d.shape.type + 1) as 1 | 2 | 3, id: d.id, properties: d.props });
