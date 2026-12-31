// GeoJSON の層：地図の上に重ねた 1 枚の canvas へ、地図と同じコマで描く（他の種類は、名前を言って止める）。形の多い面と線・立体は、地面に貼る（ground.ts）。
import type { Globe } from "../src/globe.ts";
import { evaluate, matches } from "./expr.ts";
import type { Context, Feature, Geometry } from "./expr.ts";
import { wrap } from "../src/wrap.ts";
import { lay, Rich } from "./rich.ts";
import type { Part as Bit } from "./rich.ts";
import { fromGlobeZoom } from "./geo.ts";
import { Laid, laid } from "./ground.ts";
import { Taken, drawIcon, place } from "./symbols.ts";
import type { Box, Image } from "./symbols.ts";
import { Clusters } from "./cluster.ts";
import type { ClusterSpec } from "./cluster.ts";
import { Frames } from "./frames.ts";

export const KINDS = ["fill", "line", "circle", "symbol", "fill-extrusion"] as const;
/** GeoJSON の層で効く指定。他は、知らせて先へ進む */
const READ =
	/^(fill-(color|opacity|outline-color|pattern|antialias|sort-key)|line-(color|opacity|width|cap|join|dasharray|gradient|sort-key)|circle-(color|radius|opacity|stroke-(color|width|opacity))|fill-extrusion-(color|height|base|opacity)|(icon|text)-(opacity|size|offset|anchor|rotate|overlap|allow-overlap|ignore-placement|optional|rotation-alignment|pitch-alignment|padding)|icon-(image|text-fit|text-fit-padding)|text-(field|font|color|halo-color|halo-width|max-width|line-height|justify|transform|variable-anchor|radial-offset)|symbol-(placement|sort-key|spacing|avoid-edges|z-order)|visibility|raster-(opacity|fade-duration))$/;
export interface Layer {
	id: string;
	type: (typeof KINDS)[number] | "raster";
	source: string;
	minzoom?: number;
	maxzoom?: number;
	filter?: unknown;
	paint?: Record<string, unknown>;
	layout?: Record<string, unknown>;
}
type P3 = [number, number, number];
const NOBODY: Feature = { type: "Feature", properties: {}, geometry: null };
/** 1 つの線か輪。at＝projector に渡す点・ll＝経緯度 */
interface Part {
	ll: [number, number][];
	at: P3[];
	point: boolean;
	ring: boolean;
	/** 同じ面の外の輪と穴 */ group: number;
}
interface Shape {
	feature: Feature;
	parts: Part[];
	box: [number, number, number, number];
}
export interface Source {
	data: unknown;
	shapes: Shape[];
	states: Map<string | number, Record<string, unknown>>;
	/** 高さを読んだ時刻 */ lifted: number;
	turn: number;
	/** 頂点の数 */ points: number;
	/** データか feature-state を替えた回数・データを替えた時の数 */ version: number;
	loaded: number;
	/** 点をまとめる源 */ tree?: Clusters;
	level?: number;
	promote?: string;
}
export interface Rendered extends Feature {
	layer: Layer;
	source: string;
	state: Record<string, unknown>;
}
interface Drawn {
	layer: Layer;
	feature: Feature;
	source: string;
	/** 当たりを見る形。無ければ box の丸 */ path: Path2D | null;
	fill: boolean;
	/** 線の太さ（当たりを見る幅） */ width: number;
	box: [number, number, number, number];
	/** 重なった所も中と見る */ solid?: boolean;
}

/** 線は、経緯度でまっすぐに 2 度ごとに刻む（粗い線が地面に潜らない） */
function cut(l: number[][]): [number, number][] {
	const out: [number, number][] = [];
	l.forEach((p, i) => {
		const a = l[i - 1];
		if (a) {
			const n = Math.ceil(Math.max(Math.abs(p[0] - a[0]), Math.abs(p[1] - a[1])) / 2);
			for (let k = 1; k < n; k++) out.push([a[0] + ((p[0] - a[0]) * k) / n, a[1] + ((p[1] - a[1]) * k) / n]);
		}
		out.push([p[0], p[1]]);
	});
	return out;
}
/** GeoJSON → 形の列 */
export function read(data: unknown, promote?: string, place: (p: [number, number], h?: number) => P3 = (p) => [p[0], p[1], 0]): Shape[] {
	const d = data as { type?: string; features?: Feature[] },
		list: Feature[] =
			d?.type === "FeatureCollection"
				? d.features!
				: d?.type === "Feature"
					? [d as Feature]
					: d?.type
						? [{ type: "Feature", properties: {}, geometry: d as Geometry }]
						: [];
	if (!d?.type) throw new Error("the data is not GeoJSON");
	return list
		.filter((f) => f.geometry)
		.map((f) => {
			const parts: Part[] = [];
			let group = 0;
			const box: Shape["box"] = [Infinity, Infinity, -Infinity, -Infinity];
			const add = (l: number[][], point: boolean, ring: boolean) => {
				const ll = point ? l.map((p) => [p[0], p[1]] as [number, number]) : cut(l);
				for (const [x, y] of ll) {
					box[0] = Math.min(box[0], x);
					box[1] = Math.min(box[1], y);
					box[2] = Math.max(box[2], x);
					box[3] = Math.max(box[3], y);
				}
				parts.push({ ll, at: ll.map((p) => place(p)), point, ring, group });
			};
			const walk = (g: Geometry): void => {
				if (g.type === "GeometryCollection") {
					g.geometries.forEach(walk);
					return;
				}
				const c = g.coordinates;
				if (g.type === "Point") add([c], true, false);
				else if (g.type === "MultiPoint") for (const p of c) add([p], true, false);
				else if (g.type === "LineString") add(c, false, false);
				else if (g.type === "MultiLineString") for (const l of c) add(l, false, false);
				else
					for (const q of g.type === "Polygon" ? [c] : c) {
						group++;
						for (const r of q) add(r, false, true);
					}
			};
			walk(f.geometry!);
			return { feature: promote ? { ...f, id: f.properties?.[promote] as string } : f, parts, box };
		});
}
export class Layers {
	readonly canvas = document.createElement("canvas");
	readonly sources = new Map<string, Source>();
	list: Layer[] = [];
	private g = this.canvas.getContext("2d")!;
	private drawn: Drawn[] = [];
	readonly images = new Map<string, Image>();
	/** 敷いた style に入っている絵。null＝まだ読んでいる */ stock: ((name: string) => Image | undefined) | null = () => undefined;
	private picture(name: string): Image | null {
		const im = this.images.get(name) ?? this.stock?.(name) ?? null;
		if (!im && this.stock && !this.asked.has(name)) {
			this.asked.add(name);
			this.missing(name);
		}
		return im;
	}
	private bad = new Set<string>();
	private down = new Map<string, Laid>();
	private widths = new Map<string, number>();
	/** 四隅で置いた絵・canvas・動画 */ readonly frames: Frames;
	/** 地図全体の値（global-state） */ global: Record<string, unknown> = {};
	private globe: Globe;
	private failed: (e: Error) => void;
	private lacks: (what: string) => void;
	private missing: (id: string) => void;
	private asked = new Set<string>();
	constructor(globe: Globe, failed: (e: Error) => void, lacks: (what: string) => void, missing: (id: string) => void) {
		this.globe = globe;
		this.failed = failed;
		this.lacks = lacks;
		this.missing = missing;
		this.frames = new Frames(globe);
		this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
	}
	/** 効かない指定を、層を足した時に知らせる */
	check(l: Layer): void {
		for (const k of [...Object.keys(l.paint ?? {}), ...Object.keys(l.layout ?? {})])
			if (!READ.test(k) && !k.endsWith("-transition")) this.lacks(`${k} on a GeoJSON layer`);
	}
	load(id: string, data: unknown, promote?: string, group?: ClusterSpec): void {
		const old = this.sources.get(id);
		let tree: Clusters | undefined, level: number | undefined;
		if (group?.cluster) {
			const l = read(data, promote).map((q) => q.feature);
			tree = new Clusters(
				l.filter((f) => f.geometry!.type === "Point"),
				group,
			);
			level = tree.level(fromGlobeZoom(this.globe.view.zoom, this.globe.view.lat));
		}
		const shapes = read(tree ? { type: "FeatureCollection", features: tree.at(level!) } : data, tree ? undefined : promote, (p, h) =>
			this.globe.place(p, h),
		);
		this.sources.set(id, {
			data,
			shapes,
			points: shapes.reduce((n, q) => n + q.parts.reduce((m, p) => m + p.ll.length, 0), 0),
			version: (old?.version ?? 0) + 1,
			loaded: (old?.version ?? 0) + 1,
			states: old?.states ?? new Map(),
			lifted: 0,
			turn: 0,
			tree,
			level,
			promote,
		});
		this.globe.repaint();
	}
	/** まとめた点を、今の段の物に替える */
	private regroup(s: Source, zoom: number): void {
		const level = s.tree!.level(zoom);
		if (level === s.level) return;
		s.level = level;
		s.shapes = read({ type: "FeatureCollection", features: s.tree!.at(level) }, undefined, (p, h) => this.globe.place(p, h));
		s.lifted = 0;
		s.version++;
		s.loaded++;
	}

	/** 寄った所では、線と点を地面の高さに載せる。画面に掛かる物だけを、少しずつ */
	private lift(s: Source, near: (b: Shape["box"]) => boolean): void {
		const now = performance.now();
		if (now - s.lifted < 400) return;
		s.lifted = now;
		let left = 4000;
		for (let i = 0; i < s.shapes.length && left > 0; i++) {
			const q = s.shapes[(s.turn = (s.turn + 1) % s.shapes.length)];
			if (near(q.box))
				for (const p of q.parts) {
					left -= p.ll.length;
					p.ll.forEach((ll, k) => {
						p.at[k] = this.globe.place(ll, this.globe.heightAt(ll) ?? 0);
					});
				}
		}
	}
	/** 1 コマ描く。zoom＝MapLibre の zoom */
	draw(zoom: number): void {
		const { canvas, g } = this,
			w = canvas.clientWidth,
			h = canvas.clientHeight,
			dpr = Math.min(devicePixelRatio || 1, 2),
			W = Math.round(w * dpr),
			H = Math.round(h * dpr);
		if (canvas.width !== W || canvas.height !== H) {
			canvas.width = W;
			canvas.height = H;
		}
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		this.drawn = [];
		for (const s of this.sources.values()) if (s.tree) this.regroup(s, zoom);
		for (const im of this.images.values()) im.render?.();
		this.settle(zoom);
		if (!this.list.length || this.globe.body !== "earth") return;
		const { at, ring, tear } = this.globe.projector(),
			v = this.globe.view,
			reach = 360 / 2 ** Math.max(0, v.zoom - 3),
			near = (b: Shape["box"]) => b[0] - reach < v.lon && b[2] + reach > v.lon && b[1] - reach < v.lat && b[3] + reach > v.lat;
		if (v.zoom > 8) for (const s of this.sources.values()) this.lift(s, near);
		const taken = new Taken();
		for (const layer of this.list) {
			if (
				this.bad.has(layer.id) ||
				layer.layout?.visibility === "none" ||
				zoom < (layer.minzoom ?? -99) ||
				zoom >= (layer.maxzoom ?? 99)
			)
				continue;
			if (layer.type === "raster") {
				const alpha = evaluate(layer.paint?.["raster-opacity"], { zoom, feature: NOBODY, global: this.global }) ?? 1;
				this.frames.draw(g, layer.source, +alpha, at, tear);
				continue;
			}
			const s = this.sources.get(layer.source);
			if (!s || laid(layer, s)) continue;
			try {
				const words: { key: number; run(): void }[] = [];
				for (const q of s.shapes) {
					if (v.zoom > 8 && !near(q.box)) continue;
					const c: Context = { zoom, feature: q.feature, state: s.states.get(q.feature.id!), global: this.global };
					if (!matches(layer.filter, c)) continue;
					const paint = (k: string, or: unknown) => evaluate(layer.paint?.[k], c) ?? or,
						layout = (k: string, or: unknown) => {
							const v = layer.layout?.[k];
							return (k === "text-variable-anchor" && Array.isArray(v) && v[0] !== "literal" ? v : evaluate(v, c)) ?? or; // 向きの名の並びは、式ではない
						};
					if (layer.type === "circle") {
						for (const part of q.parts) {
							const p = part.point ? at(part.at[0]) : null;
							if (p && p[0] > -200 && p[0] < w + 200 && p[1] > -200 && p[1] < h + 200)
								this.circle(layer, q.feature, p, paint);
						}
					} else if (layer.type === "symbol") {
						const along = String(layout("symbol-placement", "point")).startsWith("line");
						for (const part of q.parts) {
							const m = part.at.length >> 1,
								p = at(part.at[m]);
							if (!p || p[0] < -200 || p[0] > w + 200 || p[1] < -200 || p[1] > h + 200) continue;
							let turn = 0;
							const a = along && m ? at(part.at[m - 1]) : null;
							if (a) {
								turn = Math.atan2(p[1] - a[1], p[0] - a[0]);
								if (Math.abs(turn) > Math.PI / 2) turn -= Math.sign(turn) * Math.PI; // 字は、いつも左から読める向きに
							}
							words.push({
								key: +layout("symbol-sort-key", 0) || 0,
								run: () => this.word(layer, q.feature, p, paint, layout, taken, turn),
							});
						}
					} else this.path(layer, q, at, ring, tear, w, h, paint, layout);
				}
				words.sort((a, b) => a.key - b.key);
				for (const q of words) q.run();
			} catch (e) {
				this.bad.add(layer.id);
				this.failed(new Error(`layer ${layer.id}: ${(e as Error).message}`));
			} // 1 つの層の誤りで、他の層を止めない
		}
		g.globalAlpha = 1;
	}
	/** 地面に貼る層を、今の指定に合わせる */
	private settle(zoom: number): void {
		const live = new Set<string>();
		for (const l of this.list) {
			const s = this.sources.get(l.source);
			if (!s || !laid(l, s) || this.bad.has(l.id)) continue;
			live.add(l.id);
			let d = this.down.get(l.id);
			if (!d)
				this.down.set(l.id, (d = new Laid(this.globe, l, (i) => this.sources.get(l.source)?.shapes[i]?.feature.properties ?? {})));
			const failed = (e: Error): void => {
				this.bad.add(l.id);
				this.failed(new Error(`layer ${l.id}: ${e.message}`));
			};
			try {
				d.sync(
					l,
					s,
					zoom,
					this.globe.body === "earth" &&
						l.layout?.visibility !== "none" &&
						zoom >= (l.minzoom ?? -99) &&
						zoom < (l.maxzoom ?? 99),
					failed,
				);
			} catch (e) {
				failed(e as Error);
			}
		}
		for (const [id, d] of this.down)
			if (!live.has(id)) {
				d.remove();
				this.down.delete(id);
			}
	}
	remove(): void {
		for (const d of this.down.values()) d.remove();
		this.down.clear();
	}
	/** 層を直した＝もう 1 度試す */
	retry(id: string): void {
		this.bad.delete(id);
		this.globe.repaint();
	}
	private circle(layer: Layer, feature: Feature, [x, y]: [number, number], paint: (k: string, or: unknown) => any): void {
		const { g } = this,
			r = paint("circle-radius", 5),
			edge = paint("circle-stroke-width", 0),
			all = r + edge;
		g.beginPath();
		g.arc(x, y, r, 0, 2 * Math.PI);
		g.globalAlpha = paint("circle-opacity", 1);
		g.fillStyle = paint("circle-color", "#000000");
		g.fill();
		if (edge > 0) {
			g.beginPath();
			g.arc(x, y, r + edge / 2, 0, 2 * Math.PI);
			g.globalAlpha = paint("circle-stroke-opacity", 1);
			g.strokeStyle = paint("circle-stroke-color", "#000000");
			g.lineWidth = edge;
			g.setLineDash([]);
			g.stroke();
		}
		this.drawn.push({
			layer,
			feature,
			source: layer.source,
			path: null,
			fill: true,
			width: 0,
			box: [x - all, y - all, x + all, y + all],
		});
	}
	private word(
		layer: Layer,
		feature: Feature,
		[x, y]: [number, number],
		paint: (k: string, or: unknown) => any,
		layout: (k: string, or: unknown) => any,
		taken: Taken,
		turn: number,
	): void {
		const { g } = this,
			props = feature.properties ?? {},
			fill = (k: string) => String(layout(k, "") ?? "").replace(/\{([^}]+)\}/g, (_, n) => String(props[n] ?? "")),
			field = fill("text-field"),
			name = fill("icon-image"),
			image = name ? this.picture(name) : null;
		if (!field && !image) return;
		const size = layout("text-size", 16),
			caps = layout("text-transform", "none"),
			said = caps === "uppercase" ? field.toUpperCase() : caps === "lowercase" ? field.toLowerCase() : field,
			lines = said ? (turn ? said : wrap(said, layout("text-max-width", 10))).split("\n") : [],
			fontOf = (p?: Bit): string =>
				`${/bold/i.test(p?.font ?? String(layout("text-font", ""))) ? 700 : 500} ${size * (p?.scale ?? 1)}px system-ui, sans-serif`,
			font = fontOf(),
			raw = turn ? null : layout("text-field", ""),
			rich =
				raw instanceof Rich && raw.parts.some((p) => p.scale !== 1 || p.color || p.font || p.image !== undefined)
					? lay(
							raw.parts.map((p) => ({
								...p,
								text: caps === "uppercase" ? p.text.toUpperCase() : caps === "lowercase" ? p.text.toLowerCase() : p.text,
							})),
							layout("text-max-width", 10) * size,
							size,
							layout("text-line-height", 1.2),
							(t, p) => {
								g.font = fontOf(p);
								return g.measureText(t).width;
							},
							(n) => this.picture(n),
						)
					: undefined;
		if (rich?.length && !lines.length) lines.push(""); // 絵だけの札
		g.font = font;
		const measure = (l: string): number => {
				const k = font + l;
				let n = this.widths.get(k);
				if (n === undefined) {
					if (this.widths.size > 5000) this.widths.clear();
					this.widths.set(k, (n = g.measureText(l).width));
				}
				return n;
			},
			put = place(x, y, image, lines, measure, layout, taken, turn, rich);
		if (!put) return;
		const about = (a: number, f: () => void): void => {
				if (!a) return f();
				g.save();
				g.translate(x, y);
				g.rotate(a);
				g.translate(-x, -y);
				f();
				g.restore();
			},
			hit = new Path2D(),
			box: Box = [Infinity, Infinity, -Infinity, -Infinity],
			touch = (b: Box, a: number): void => {
				const c = Math.cos(a),
					s = Math.sin(a);
				[
					[b[0], b[1]],
					[b[2], b[1]],
					[b[2], b[3]],
					[b[0], b[3]],
				].forEach(([px, py], i) => {
					const qx = x + (px - x) * c - (py - y) * s,
						qy = y + (px - x) * s + (py - y) * c;
					if (i) hit.lineTo(qx, qy);
					else hit.moveTo(qx, qy);
					box[0] = Math.min(box[0], qx);
					box[1] = Math.min(box[1], qy);
					box[2] = Math.max(box[2], qx);
					box[3] = Math.max(box[3], qy);
				});
				hit.closePath();
			};
		const { icon, text } = put;
		if (icon) {
			g.globalAlpha = paint("icon-opacity", 1);
			about(icon.turn, () => drawIcon(g, icon.image, icon.box));
			touch(icon.box, icon.turn);
		}
		if (text) {
			g.globalAlpha = paint("text-opacity", 1);
			g.textAlign = text.align;
			g.textBaseline = "middle";
			g.lineJoin = "round";
			g.setLineDash([]);
			const halo = paint("text-halo-width", 0),
				[left, top, right, bottom] = text.box,
				cx = text.align === "left" ? left : text.align === "right" ? right : (left + right) / 2,
				step = (bottom - top) / text.lines.length;
			const letter = (l: string, x: number, y: number, color?: string): void => {
				if (halo > 0) {
					g.lineWidth = halo * 2;
					g.strokeStyle = paint("text-halo-color", "rgba(0,0,0,0)");
					g.strokeText(l, x, y);
				}
				g.fillStyle = color ?? paint("text-color", "#000000");
				g.fillText(l, x, y);
			};
			about(text.turn, () => {
				if (text.rich) {
					g.textAlign = "left";
					let at = top;
					for (const l of text.rich) {
						let from = text.align === "left" ? left : text.align === "right" ? right - l.wide : cx - l.wide / 2;
						for (const r of l.runs) {
							const cy = at + l.tall / 2;
							if (r.picture)
								drawIcon(g, r.picture, [
									from,
									cy - (r.picture.tall * r.scale) / 2,
									from + r.wide,
									cy + (r.picture.tall * r.scale) / 2,
								]);
							else {
								g.font = fontOf(r);
								letter(r.text, from, cy, r.color);
							}
							from += r.wide;
						}
						at += l.tall;
					}
					return;
				}
				text.lines.forEach((l, i) => {
					const cy = top + (i + 0.5) * step;
					letter(l, cx, cy);
				});
			});
			touch(text.box, text.turn);
		}
		// 絵と字の枠が重なっても、穴にしない
		this.drawn.push({ layer, feature, source: layer.source, path: hit, fill: true, width: 0, box, solid: true });
	}
	private path(
		layer: Layer,
		q: Shape,
		at: (p: P3) => [number, number] | null,
		ring: (l: P3[]) => [number, number][],
		tear: number,
		w: number,
		h: number,
		paint: (k: string, or: unknown) => any,
		layout: (k: string, or: unknown) => any,
	): void {
		const area = layer.type === "fill",
			path = new Path2D(),
			box: Drawn["box"] = [Infinity, Infinity, -Infinity, -Infinity];
		let any = false;
		for (const part of q.parts) {
			if (part.point || (area && !part.ring)) continue;
			let last: [number, number] | null = null;
			// 球の面は、目の後ろと地球の裏へ回った所を切り取って閉じる（角を飛ばすだけだと、傾けた時に形が崩れて、内と外が入れ替わる）
			const round = area && tear === Infinity;
			for (const p of round ? ring(part.at) : part.at.map(at)) {
				if (!p) {
					if (!area) last = null;
					continue;
				}
				if (last && Math.abs(p[0] - last[0]) < tear) path.lineTo(p[0], p[1]);
				else path.moveTo(p[0], p[1]);
				last = p;
				any = true;
				box[0] = Math.min(box[0], p[0]);
				box[1] = Math.min(box[1], p[1]);
				box[2] = Math.max(box[2], p[0]);
				box[3] = Math.max(box[3], p[1]);
			}
			if (area && last) path.closePath();
		}
		if (!any || box[2] < -20 || box[0] > w + 20 || box[3] < -20 || box[1] > h + 20) return;
		const { g } = this;
		let width = 1;
		if (area) {
			g.globalAlpha = paint("fill-opacity", 1);
			const tile = paint("fill-pattern", null),
				ink = tile ? this.images.get(tile) : null,
				weave = ink && g.createPattern(ink.source as CanvasImageSource, "repeat");
			if (weave) weave.setTransform(new DOMMatrix().scale(ink.wide / (ink.source as { width: number }).width));
			if (tile && !ink && !this.asked.has(tile)) {
				this.asked.add(tile);
				this.missing(tile);
			}
			g.fillStyle = weave ?? paint("fill-color", tile ? "rgba(0,0,0,0)" : "#000000");
			g.fill(path, "evenodd");
			const edge = paint("fill-outline-color", null);
			if (edge) {
				g.strokeStyle = edge;
				g.lineWidth = 1;
				g.setLineDash([]);
				g.stroke(path);
			}
		} else {
			width = paint("line-width", 1);
			g.globalAlpha = paint("line-opacity", 1);
			g.strokeStyle = paint("line-color", "#000000");
			g.lineWidth = width;
			g.lineCap = layout("line-cap", "butt");
			g.lineJoin = layout("line-join", "miter");
			g.setLineDash((paint("line-dasharray", []) as number[]).map((v) => v * width));
			const ramp = layer.paint?.["line-gradient"];
			if (width > 0 && ramp) this.ramp(ramp, q, at, tear);
			else if (width > 0) g.stroke(path);
		}
		this.drawn.push({ layer, feature: q.feature, source: layer.source, path, fill: area, width, box });
	}
	/** line-gradient：線の長さに沿って、短く切って色を替える */
	private ramp(e: unknown, q: Shape, at: (p: P3) => [number, number] | null, tear: number): void {
		const { g } = this,
			color = (p: number): string => evaluate(e, { zoom: 0, feature: NOBODY, progress: p, global: this.global });
		for (const part of q.parts) {
			if (part.point) continue;
			const long = part.ll.map((p, i) =>
					i ? Math.hypot((p[0] - part.ll[i - 1][0]) * Math.cos((p[1] * Math.PI) / 180), p[1] - part.ll[i - 1][1]) : 0,
				),
				all = long.reduce((a, b) => a + b, 0) || 1;
			let gone = 0;
			for (let i = 1; i < part.at.length; i++) {
				const a = at(part.at[i - 1]),
					b = at(part.at[i]),
					from = gone / all,
					to = (gone += long[i]) / all;
				if (!a || !b || Math.abs(a[0] - b[0]) >= tear) continue;
				const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 4));
				for (let k = 0; k < n; k++) {
					const p = (t: number): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
					g.strokeStyle = color(from + ((to - from) * (k + 0.5)) / n);
					g.beginPath();
					g.moveTo(...p(k / n));
					g.lineTo(...p(Math.min(1, (k + 1.15) / n))); // 継ぎ目を空けない
					g.stroke();
				}
			}
		}
	}
	/** 描いた物から、点か四角に掛かる物を上から順に。at＝無ければ画面の全部 */
	query(at?: [number, number] | [[number, number], [number, number]], ids?: string[], filter?: unknown, zoom = 0): Rendered[] {
		const { g } = this,
			out: Rendered[] = [],
			seen = new Set<string | Feature>(),
			dpr = this.canvas.width / Math.max(1, this.canvas.clientWidth),
			area = at && Array.isArray(at[0]) ? (at as [[number, number], [number, number]]) : null,
			p = at && !area ? (at as [number, number]) : null;
		const [x0, y0, x1, y1] = p
			? [p[0], p[1], p[0], p[1]]
			: area
				? [
						Math.min(area[0][0], area[1][0]),
						Math.min(area[0][1], area[1][1]),
						Math.max(area[0][0], area[1][0]),
						Math.max(area[0][1], area[1][1]),
					]
				: [-Infinity, -Infinity, Infinity, Infinity];
		const touch = (d: Drawn): boolean => {
			const m = d.width / 2;
			if (d.box[0] - m > x1 || d.box[2] + m < x0 || d.box[1] - m > y1 || d.box[3] + m < y0) return false;
			if (!at) return true;
			g.lineWidth = Math.max(1, d.width);
			g.setLineDash([]);
			const on = (x: number, y: number) =>
				!d.path
					? Math.hypot(x - (d.box[0] + d.box[2]) / 2, y - (d.box[1] + d.box[3]) / 2) <= (d.box[2] - d.box[0]) / 2
					: d.fill
						? g.isPointInPath(d.path, x * dpr, y * dpr, d.solid ? "nonzero" : "evenodd")
						: g.isPointInStroke(d.path, x * dpr, y * dpr);
			if (p) return on(p[0], p[1]);
			if (d.box[0] >= x0 && d.box[2] <= x1 && d.box[1] >= y0 && d.box[3] <= y1) return true;
			const n = 8;
			for (let i = 0; i <= n; i++)
				for (let j = 0; j <= n; j++) if (on(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * j) / n)) return true;
			return false; // 四角の中を 9×9 の点で見る
		};
		for (const d of [...this.drawn].reverse()) {
			if ((ids && !ids.includes(d.layer.id)) || (filter && !matches(filter, { zoom, feature: d.feature }))) continue;
			if (!touch(d)) continue;
			if (seen.has(d.feature) && out.some((o) => o.layer === d.layer && o.geometry === d.feature.geometry)) continue;
			seen.add(d.feature);
			out.push({
				...d.feature,
				properties: { ...d.feature.properties },
				layer: d.layer,
				source: d.source,
				state: this.sources.get(d.source)?.states.get(d.feature.id!) ?? {},
			});
		}
		// 地面に貼った層は、canvas に描いた物より下
		for (const layer of [...this.list].reverse()) {
			const d = this.down.get(layer.id),
				s = this.sources.get(layer.source);
			if (!d || !s || (ids && !ids.includes(layer.id)) || !d.shown) continue;
			for (const i of p
				? d.at(p[0], p[1])
				: d.within(s, area ? [x0, y0, x1, y1] : [0, 0, this.canvas.clientWidth, this.canvas.clientHeight])) {
				const { feature } = s.shapes[i] ?? {};
				if (!feature || (filter && !matches(filter, { zoom, feature }))) continue;
				out.push({
					...feature,
					properties: { ...feature.properties },
					layer,
					source: layer.source,
					state: s.states.get(feature.id!) ?? {},
				});
			}
		}
		return out;
	}
}
