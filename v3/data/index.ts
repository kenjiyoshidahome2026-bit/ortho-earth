// プログラムからデータを足す口（オプション）。`const data = dataLayers(globe)` で作り、V2 の map.addData・addCells・addH3・addContour・addScreenGrid・addAggregate と同じ名前と読み方で足す。
// 点・弧・軌跡・画面の升は GPU で上に描き、面・線・升目・等高線は地面に貼る。高さのある面と柱は、立体を置く。
import { toScreen } from "../src/camera.ts";
import type { Eye } from "../src/camera.ts";
import { extrude } from "../src/extrude.ts";
import type { Prism } from "../src/extrude.ts";
import type { Globe, Solid } from "../src/globe.ts";
import { ecef, len, sub } from "../src/math.ts";
import type { LonLat } from "../src/math.ts";
import type { Feature, Local } from "../src/overlay.ts";
import { evaluate, parseColor } from "../maplibre/expr.ts";
import type { Feature as GeoFeature } from "../maplibre/expr.ts";
import { bake, dyes, inside, pieces, prisms, rgba, ringsOf, rows, sheet } from "./bake.ts";
import type { Accessors, Baked, Piece } from "./bake.ts";
import { KINDS, binPoints, cellsToGeoJSON, resForZoom } from "./cells.ts";
import type { CellKind, CellRes, CellWeight, PointSrc } from "./cells.ts";
import { autoThresholds, contourGeoJSON, gridField, smooth as smoothed } from "./contour.ts";
import type { ContourField } from "./contour.ts";
import { Stroke } from "./draw.ts";
import { ScreenGrid } from "./screen.ts";
import type { ScreenStyle } from "./screen.ts";

export type Kind = "points" | "arcs" | "trips" | "polygons" | "paths" | "columns";
export interface DataOptions extends Accessors {
	kind?: Kind | (string & {});
	id?: string;
	/** 高さ：relative＝地面から（既定）・absolute＝楕円体から */ altitude?: "relative" | "absolute";
	/** 地形と建物の後ろに隠す（点・弧・軌跡。既定は隠さない） */ depthTest?: boolean;
	visible?: boolean;
	/** 点が、前の場所から動く時間（ms） */ transition?: number | { duration: number };
	filterRange?: [number, number];
	brush?: boolean;
	/** CSS px */ brushRadius?: number;
	/** この面の中に始点の在る物だけ */ mask?: unknown;
	/** 軌跡 */ currentTime?: number;
	trailLength?: number;
	fadeTrail?: boolean;
	/** 地図の時計に合わせる（時刻は 1970 年からのミリ秒） */ clock?: boolean;
}
/** 画面の点に在る物。object＝渡したデータの 1 つ */
export interface Picked {
	layer: string;
	index: number;
	object: unknown;
	properties: Record<string, unknown>;
	lngLat: LonLat | null;
	/** px */ distance: number;
}
export interface Layer {
	readonly id: string;
	readonly kind: string;
	readonly n: number;
	/** 描く用意ができた */ ready: Promise<unknown>;
	setVisible(on: boolean): Layer;
	pick(x: number, y: number, radius?: number): Promise<Picked[]>;
	remove(): void;
}
export interface DataLayer extends Layer {
	setData(data: unknown): Promise<unknown>;
	setProps(o: DataOptions): Promise<unknown>;
}
export interface ShapeLayer extends DataLayer {
	/** 地面に貼った面と線の、色だけを替える（形を焼き直さないので速い。立てた物と点は、作り直す） */
	setColors(o: Pick<DataOptions, "getFillColor" | "getLineColor">): Promise<unknown>;
}
export interface StrokeLayer extends DataLayer {
	setFilter(range: [number, number] | null): StrokeLayer;
	setBrush(x: number | null, y?: number, r?: number): StrokeLayer;
	brush(on?: boolean, r?: number): StrokeLayer;
	setMask(polygon: unknown): StrokeLayer;
}
export interface TripsLayer extends StrokeLayer {
	readonly timeRange: [number, number];
	setCurrentTime(t: number): TripsLayer;
	setTrail(length: number, fade?: boolean): TripsLayer;
	animate(o?: false | { on?: boolean; from?: number; to?: number; /** 時刻の単位 / 秒 */ speed?: number; loop?: boolean }): TripsLayer;
	useClock(on?: boolean): TripsLayer;
}
type Paint = Record<string, any>;
export interface CellsOptions {
	id?: string;
	kind?: string;
	res?: CellRes | "auto";
	weight?: CellWeight;
	/** MapLibre の名前と式：fill-color・fill-opacity */ paint?: Paint | null;
	/** 立てる：高さと床（m か式）。bottom＝足元の高さを、地面でなくこの標高（m）にそろえる */ extrude?: {
		height?: any;
		base?: any;
		bottom?: number;
	} | null;
	outline?: Paint | false | null;
	props?: Record<string, unknown> | ((id: string, i: number, p: unknown) => Record<string, unknown> | null | undefined) | null;
	minzoom?: number;
	maxzoom?: number;
}
export interface CellsLayer extends Layer {
	readonly cells: Map<string, any>;
	readonly geojson: { features: GeoFeature[] };
	readonly res: CellRes;
	setData(src: unknown): Promise<CellsLayer>;
	setPaint(p: Paint): CellsLayer;
	setRes(r: CellRes | "auto"): Promise<CellsLayer>;
}
export interface ContourOptions {
	id?: string;
	/** m か度 */ cellSize?: number | { dLon?: number; dLat?: number };
	thresholds?: number[] | "auto" | null;
	bands?: [number, number][] | null;
	weight?: CellWeight;
	agg?: "count" | "sum" | "mean" | "min" | "max";
	smooth?: number;
	paint?: Paint | null;
	linePaint?: Paint | null;
	props?: Record<string, unknown> | null;
	bbox?: ArrayLike<number> | null;
}
export interface ContourLayer extends Layer {
	readonly field: ContourField;
	readonly geojson: { features: GeoFeature[] };
	setData(src: unknown): Promise<ContourLayer>;
	setThresholds(t?: number[] | "auto" | null, bands?: [number, number][] | null): Promise<ContourLayer>;
}
export interface ScreenLayer extends Layer {
	setData(src: PointSrc): ScreenLayer;
	setStyle(s: ScreenStyle): ScreenLayer;
}

/** これより大きい物は、升ごとに分けて渡す（バイト） */
const BIG = 1.5e6;
/** 立体 1 つにまとめる範囲（m）。原点から遠いと、32 ビットの数では震える */
const REACH = 400000;

/** 地面に貼るか、立てる層の、置く・外す・選ぶ */
export class Ground {
	private globe: Globe;
	private id: string;
	private propsOf: (i: number) => Record<string, unknown>;
	private local: Local | null = null;
	private solids: Solid[] = [];
	private stood: { p: Prism; foot: number }[] = [];
	private turn = 0;
	private off: () => void;
	private bottom: number | undefined;
	private on = true;
	private laid: { flat: Piece[]; up: Prism[] } = { flat: [], up: [] };
	constructor(globe: Globe, id: string, propsOf: (i: number) => Record<string, unknown>, bottom?: number) {
		this.globe = globe;
		this.id = id;
		this.propsOf = propsOf;
		this.bottom = bottom;
		this.off = globe.addExtra({ hit: (x, y, eye) => this.hit(x, y, eye) });
	}
	async set(list: Piece[]): Promise<void> {
		const turn = ++this.turn,
			{ globe, id } = this,
			up = prisms(list),
			flat = list.filter((p) => !(p.type === 2 && p.top > p.base));
		this.laid = { flat, up };
		const s = flat.length ? sheet(flat, id) : null;
		let local = s?.local ?? null;
		if (s && s.bytes.length > BIG)
			local = { ...(await import("../drop/pack.ts")).pack(s.bytes, id, undefined, { off: true }), name: id };
		if (turn !== this.turn) return;
		const feet = new Float32Array(up.length).fill(this.bottom ?? 0);
		if (up.length && this.bottom === undefined) {
			const wide = up.map((p) => (p.box[3] - p.box[1]) * 111320).sort((a, b) => a - b)[up.length >> 1];
			await globe
				.elevations(
					up.map((p) => p.mid),
					Math.max(30, wide),
				)
				.then(
					(h) => feet.set(h),
					(e: Error) => console.warn(`${id}: no elevations (${e.message})`),
				);
			if (turn !== this.turn) return;
		}
		const groups: { center: ReturnType<typeof ecef>; list: Prism[] }[] = [];
		for (const p of up) {
			const c = ecef(...p.mid);
			let g = groups.find((q) => len(sub(q.center, c)) < REACH);
			if (!g) groups.push((g = { center: c, list: [] }));
			g.list.push(p);
		}
		const foot = new Map(up.map((p, i) => [p, feet[i]]));
		for (const x of this.solids) x.remove();
		this.stood = up.map((p, i) => ({ p, foot: feet[i] }));
		// 広い物は影を落とさない。壁は、傾いた地面で浮かないよう下へ延ばす
		this.solids = groups.map((g) => {
			const wide = g.list.some((p) => (p.box[3] - p.box[1]) * 111320 > 1000);
			return globe.addSolid(
				extrude(g.list, g.center, {
					foot: (p) => foot.get(p)!,
					under: (p) =>
						p.base > 0 ? 0 : this.bottom !== undefined ? 0 : -Math.min(1500, 4 + (p.box[3] - p.box[1]) * 111320 * 0.5),
				}),
				this.on ? { center: g.center } : null,
				wide,
			);
		});
		this.centers = groups.map((g) => g.center);
		this.local = local;
		this.dye = null;
		this.lay();
	}
	/** 色だけを替える。立てた物が在れば false＝作り直しが要る */
	paint(colors: Uint32Array): boolean {
		if (this.laid.up.length) return false;
		this.dye = colors;
		if (this.on && this.local) this.globe.paintSheet(this.id, colors);
		return true;
	}
	private dye: Uint32Array | null = null;
	private lay(): void {
		this.globe.setSheet(this.id, this.on ? this.local : null, this.propsOf);
		if (this.on && this.local && this.dye) this.globe.paintSheet(this.id, this.dye);
	}
	private centers: ReturnType<typeof ecef>[] = [];
	show(on: boolean): void {
		if (on === this.on) return;
		this.on = on;
		this.lay();
		this.solids.forEach((s, i) => s.move(on ? { center: this.centers[i] } : null));
	}
	/** 立てた物：屋根か壁が画面の点に掛かる中で、一番手前 */
	private hit(x: number, y: number, eye: Eye): Feature | null {
		if (!this.on) return null;
		let best: { p: Prism; foot: number; d: number } | null = null;
		for (const { p, foot } of this.stood) {
			const m = ecef(...p.mid, foot + p.top),
				d = len(sub(m, eye.pos));
			if ((best && d >= best.d) || m[0] * (eye.pos[0] - m[0]) + m[1] * (eye.pos[1] - m[1]) + m[2] * (eye.pos[2] - m[2]) < 0) continue;
			const q = toScreen(eye, m),
				size = (p.box[3] - p.box[1]) * 111320 + p.top;
			if (!q || Math.hypot(q[0] - x, q[1] - y) > (size * eye.focal) / Math.max(1, q[2] - size) + 2) continue;
			const r = p.rings[0],
				n = r.length / 2,
				at = (h: number) => Array.from({ length: n }, (_, i) => toScreen(eye, ecef(r[2 * i], r[2 * i + 1], foot + h))),
				roof = at(p.top),
				low = at(p.base);
			if ([...roof, ...low].some((v) => !v)) continue;
			const test = (l: (number[] | null)[]) => inside(l as number[][])(x, y);
			if (test(roof) || roof.some((_, i) => test([roof[i], roof[(i + 1) % n], low[(i + 1) % n], low[i]]))) best = { p, foot, d };
		}
		return (
			best && {
				from: this.id,
				index: best.p.piece,
				props: this.propsOf(best.p.piece),
				shapes: [{ type: 2, parts: best.p.rings }],
				roof: { h: best.p.top + (this.bottom ?? 0), over: this.bottom === undefined },
			}
		);
	}
	pick(x: number, y: number, reach: number): Omit<Picked, "layer" | "object" | "properties"> | null {
		const f = this.hit(x, y, this.globe.eye),
			at = this.globe.unproject(x, y);
		if (f) return { index: f.index!, distance: 0, lngLat: at && [at[0], at[1]] };
		if (!at || !this.on) return null;
		let best: { index: number; distance: number } | null = null;
		for (const p of this.laid.flat) {
			// 後の物ほど上
			if (p.type === 2) {
				if (
					p.rings.some((rings) =>
						inside(rings.map((r) => Array.from({ length: r.length / 2 }, (_, i) => [r[2 * i], r[2 * i + 1]])))(at[0], at[1]),
					) &&
					(!best || best.distance >= 0)
				)
					best = { index: p.index, distance: 0 };
				continue;
			}
			for (const l of p.rings.flat())
				for (let i = 2; i < l.length; i += 2) {
					const a = this.globe.project([l[i - 2], l[i - 1]]),
						b = this.globe.project([l[i], l[i + 1]]);
					if (!a || !b) continue;
					const dx = b[0] - a[0],
						dy = b[1] - a[1],
						q = dx * dx + dy * dy,
						t = q ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / q)) : 0,
						d = Math.max(0, Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y) - p.width / 2);
					if (d <= reach && (!best || d <= best.distance)) best = { index: p.index, distance: d };
				}
		}
		return best && { ...(best as { index: number; distance: number }), lngLat: [at[0], at[1]] };
	}
	remove(): void {
		this.turn++;
		this.off();
		for (const s of this.solids) s.remove();
		this.solids = [];
		this.stood = [];
		this.globe.setSheet(this.id, null);
	}
}

/** その行の属性：getProperties か、GeoJSON の properties */
export const propertiesOf = (get: Accessors["getProperties"], d: any, i: number): Record<string, unknown> =>
	(typeof get === "function" ? get(d, i) : get) ?? (d?.type === "Feature" ? d.properties : null) ?? {};
export type Data = ReturnType<typeof make>;
const known = new WeakMap<Globe, Data>();
export const dataLayers = (globe: Globe): Data => {
	let d = known.get(globe);
	if (!d) known.set(globe, (d = make(globe)));
	return d;
};
function make(globe: Globe) {
	let seq = 0;
	const layers = new Map<string, Layer>(),
		name = (id: string | undefined, kind: string): string => {
			const s = id ?? `${kind}${++seq}`;
			if (layers.has(s)) throw new Error(`there is already a layer "${s}"`);
			return s;
		},
		redraw = () => globe.redraw();
	/** 自分で足す種類：名前 → 作り方（addData の kind に書ける） */
	const kinds = new Map<string, (globe: Globe, data: unknown, o: DataOptions & { id: string }) => Layer>();
	const propsIn = propertiesOf;

	function addData(data: unknown, options: DataOptions & { kind: "trips" }): TripsLayer;
	function addData(data: unknown, options?: DataOptions & { kind?: "points" | "arcs" }): StrokeLayer;
	function addData(data: unknown, options: DataOptions & { kind: "polygons" | "paths" | "columns" }): ShapeLayer;
	function addData(data: unknown, options: DataOptions): Layer;
	function addData(data: unknown, options: DataOptions = {}): Layer {
		const { kind = "points" } = options,
			make = kinds.get(kind),
			id = name(options.id, kind);
		if (make) {
			const l = make(globe, data, { ...options, id }),
				remove = l.remove.bind(l);
			l.remove = () => {
				remove();
				layers.delete(id);
			};
			layers.set(id, l);
			return l;
		}
		if (kind === "points" || kind === "arcs" || kind === "trips") return stroke(id, kind as Baked["kind"], data, options);
		if (kind !== "polygons" && kind !== "paths" && kind !== "columns")
			throw new Error(
				`addData: unknown kind "${kind}" (points, arcs, trips, polygons, paths, columns${[...kinds.keys()].map((k) => ", " + k).join("")})`,
			);
		let list = rows(data),
			o = options;
		const g = new Ground(globe, id, (i) => propsIn(o.getProperties, list[i], i)),
			put = (): Promise<void> => g.set(pieces(kind as "polygons" | "paths" | "columns", list, o)),
			l: ShapeLayer = {
				id,
				kind,
				get n() {
					return list.length;
				},
				ready: Promise.resolve(),
				setVisible(on) {
					g.show(on);
					return l;
				},
				setData(d) {
					list = rows(d);
					return (l.ready = put());
				},
				setProps(p) {
					o = { ...o, ...p };
					return (l.ready = put());
				},
				async setColors(p) {
					o = { ...o, ...p };
					await l.ready;
					if (!g.paint(dyes(list, o, kind === "paths"))) await (l.ready = put());
				},
				async pick(x, y, r = 5) {
					const f = g.pick(x, y, r);
					return f
						? [{ layer: id, ...f, object: list[f.index], properties: propsIn(o.getProperties, list[f.index], f.index) }]
						: [];
				},
				remove() {
					g.remove();
					layers.delete(id);
				},
			};
		layers.set(id, l);
		if (o.visible === false) g.show(false);
		l.ready = put();
		return l;
	}
	function stroke(id: string, kind: Baked["kind"], data: unknown, options: DataOptions): TripsLayer {
		let list = rows(data),
			o = options,
			off: (() => void) | null = null,
			clock = !!o.clock,
			run: { from: number; to: number; speed: number; loop: boolean; start: number } | null = null,
			n = 0,
			range: [number, number] = [0, 0];
		const s = new Stroke(
				id,
				kind,
				globe.brush,
				{ depthTest: o.depthTest, absolute: o.altitude === "absolute" },
				(p) => globe.heightAt(p),
				redraw,
				(i) => propsIn(o.getProperties, list[i], i),
			),
			out = globe.addExtra(s);
		const put = (): Promise<void> => {
			const b = bake(kind, list, o),
				t = o.transition;
			n = b.n;
			range = b.time;
			s.set(b, kind === "points" ? (typeof t === "object" ? t.duration : (t ?? 0)) : 0);
			return Promise.resolve();
		};
		s.tick = () => {
			if (clock) s.time = globe.time;
			else if (run) {
				const d = run.to - run.from,
					t = ((performance.now() - run.start) / 1000) * run.speed;
				s.time = d > 0 && run.loop ? run.from + (t % d) : Math.min(run.to, run.from + t);
				if (s.on && (run.loop || t < d)) requestAnimationFrame(redraw);
			}
		};
		const l: TripsLayer = {
			id,
			kind,
			get n() {
				return n;
			},
			get timeRange() {
				return range;
			},
			ready: Promise.resolve(),
			setVisible(on) {
				s.on = on;
				redraw();
				return l;
			},
			setData(d) {
				list = rows(d);
				return (l.ready = put());
			},
			setProps(p) {
				o = { ...o, ...p };
				return (l.ready = put());
			},
			async pick(x, y, r = 5) {
				const g = s.near(x, y, globe.eye, r);
				if (!g) return [];
				const index = s.b!.index[g.i];
				return [
					{
						layer: id,
						index,
						object: list[index],
						properties: propsIn(o.getProperties, list[index], index),
						lngLat: g.at,
						distance: g.d,
					},
				];
			},
			setFilter(r) {
				s.range = r;
				redraw();
				return l;
			},
			setBrush(x, y = 0, r = o.brushRadius ?? 60) {
				s.brush = x === null ? null : [x, y, r];
				redraw();
				return l;
			},
			setMask(p) {
				s.mask = p ? inside(p) : null;
				s.looks();
				return l;
			},
			brush(on = true, r) {
				off?.();
				off = null;
				l.setBrush(null);
				if (!on) return l;
				const target = globe.element,
					move = (e: PointerEvent): void => {
						const b = target.getBoundingClientRect();
						l.setBrush(e.clientX - b.left, e.clientY - b.top, r);
					},
					leave = (): void => {
						l.setBrush(null);
					};
				target.addEventListener("pointermove", move, { passive: true });
				target.addEventListener("pointerleave", leave);
				off = () => {
					target.removeEventListener("pointermove", move);
					target.removeEventListener("pointerleave", leave);
				};
				return l;
			},
			setCurrentTime(t) {
				clock = false;
				run = null;
				s.time = t;
				redraw();
				return l;
			},
			setTrail(length, fade = s.fade) {
				s.trail = length;
				s.fade = fade;
				redraw();
				return l;
			},
			useClock(on = true) {
				clock = on;
				run = null;
				redraw();
				return l;
			},
			animate(a = {}) {
				clock = false;
				run =
					a === false || a.on === false
						? null
						: {
								from: a.from ?? range[0],
								to: a.to ?? range[1],
								speed: a.speed ?? 1,
								loop: a.loop !== false,
								start: performance.now(),
							};
				redraw();
				return l;
			},
			remove() {
				off?.();
				out();
				s.destroy();
				layers.delete(id);
			},
		};
		layers.set(id, l);
		s.on = o.visible !== false;
		void put();
		s.time = o.currentTime ?? range[0];
		s.trail = o.trailLength ?? 1;
		s.fade = o.fadeTrail ?? true;
		s.range = o.filterRange ?? null;
		if (o.mask) l.setMask(o.mask);
		if (o.brush) l.brush(true, o.brushRadius);
		return l;
	}

	/** GeoJSON と、MapLibre の塗りの式 → 貼る物。立てる時は extrude の式で高さを決める */
	const styled = (features: GeoFeature[], paint: Paint, line: Paint | null, up?: CellsOptions["extrude"]): Piece[] =>
		features.flatMap((feature, index) => {
			const s = feature.geometry && ringsOf(feature.geometry);
			if (!s) return [];
			const c = { zoom: globe.view.zoom, feature },
				color = (v: unknown, alpha: unknown): Piece["fill"] => {
					const p = parseColor(evaluate(v, c)),
						a = evaluate(alpha, c);
					return p && [p[0], p[1], p[2], p[3] * 255 * (typeof a === "number" ? a : 1)];
				};
			return [
				{
					index,
					...s,
					fill: s.type === 2 ? color(paint["fill-color"], paint["fill-opacity"]) : null,
					line: line && color(line["line-color"], line["line-opacity"] ?? 1),
					width: line ? Number(evaluate(line["line-width"], c)) || 0 : 0,
					top: up && s.type === 2 ? Number(evaluate(up.height ?? ["*", ["get", "count"], 100], c)) || 0 : 0,
					base: up ? Number(evaluate(up.base ?? 0, c)) || 0 : 0,
				},
			];
		});
	const isIds = (src: unknown): src is string[] => Array.isArray(src) && typeof src[0] === "string",
		isMap = (src: unknown): boolean =>
			src instanceof Map || (!!src && typeof src === "object" && !Array.isArray(src) && !("type" in src) && !("lon" in src));
	async function addCells(src: unknown, o: CellsOptions = {}): Promise<CellsLayer> {
		const kind = o.kind ?? "grid",
			id = name(o.id, kind);
		if (kind === "h3") {
			const m = await import("./h3.ts");
			(KINDS as Record<string, CellKind>).h3 = m.h3;
		}
		if (!(KINDS as Record<string, unknown>)[kind]) throw new Error(`addCells: unknown kind "${kind}"`);
		let data = src,
			want: CellRes | "auto" = o.res ?? ({ grid: 1000, mesh: 3, s2: 10, quadkey: 12, h3: 7 } as Record<string, number>)[kind] ?? 6,
			res: CellRes = 0,
			cells = new Map<string, any>(),
			features: GeoFeature[] = [],
			paint: Paint = { "fill-color": "#3182bd", "fill-opacity": 0.6, ...o.paint },
			shown = true,
			wait = 0;
		const line =
			o.outline === false || o.outline === null || o.extrude
				? null
				: { "line-color": "rgba(0,0,0,0.35)", "line-width": 0.5, ...o.outline };
		const g = new Ground(globe, id, (i) => features[i]?.properties ?? {}, o.extrude?.bottom),
			now = (): CellRes =>
				want !== "auto"
					? want
					: kind === "h3"
						? ((KINDS as any).h3 as { zoom(z: number): number }).zoom(globe.view.zoom)
						: resForZoom(kind, globe.view.zoom, { lat: globe.view.lat }),
			own = () => isIds(data) || isMap(data);
		const put = async (): Promise<void> => {
			res = now();
			if (own()) {
				const list: Map<string, unknown> =
					data instanceof Map
						? data
						: isIds(data)
							? new Map(data.map((c) => [c, null]))
							: new Map(Object.entries(data as object));
				cells = new Map([...list].map(([c, p]) => [c, { id: c, kind, ...(p && typeof p === "object" ? p : {}) }]));
			} else cells = binPoints(data as PointSrc, kind, res, { weight: o.weight });
			features = cellsToGeoJSON(cells, kind, res, o.props ?? null).features as GeoFeature[];
			if (kind === "h3") for (const f of features) f.properties!.h3 = f.properties!.cell;
			await g.set(styled(features, paint, line, o.extrude));
		};
		const seen = (): void => {
				const z = globe.view.zoom;
				g.show(shown && z >= (o.minzoom ?? -Infinity) && z < (o.maxzoom ?? Infinity));
			},
			moved = globe.on("move", () => {
				seen();
				if (want === "auto" && !own()) {
					clearTimeout(wait);
					wait = window.setTimeout(() => {
						if (JSON.stringify(now()) !== JSON.stringify(res)) l.ready = put();
					}, 300);
				}
			});
		const l: CellsLayer = {
			id,
			kind,
			get n() {
				return cells.size;
			},
			get cells() {
				return cells;
			},
			get geojson() {
				return { type: "FeatureCollection", features };
			},
			get res() {
				return res;
			},
			ready: Promise.resolve(),
			setVisible(on) {
				shown = on;
				seen();
				return l;
			},
			async setData(d) {
				data = d;
				await (l.ready = put());
				return l;
			},
			setPaint(p) {
				paint = { ...paint, ...p };
				l.ready = g.set(styled(features, paint, line, o.extrude));
				return l;
			},
			async setRes(r) {
				want = r;
				await (l.ready = put());
				return l;
			},
			async pick(x, y, r = 5) {
				const f = g.pick(x, y, r);
				return f ? [{ layer: id, ...f, object: features[f.index], properties: features[f.index].properties ?? {} }] : [];
			},
			remove() {
				clearTimeout(wait);
				moved();
				g.remove();
				layers.delete(id);
			},
		};
		layers.set(id, l);
		seen();
		await (l.ready = put());
		return l;
	}
	async function addContour(src: unknown, o: ContourOptions = {}): Promise<ContourLayer> {
		const id = name(o.id, "contour");
		let data = src,
			thresholds = o.thresholds,
			bands = o.bands,
			field!: ContourField,
			features: GeoFeature[] = [];
		const g = new Ground(globe, id, (i) => features[i]?.properties ?? {}),
			put = async (): Promise<void> => {
				field = gridField(data as PointSrc, { cellSize: o.cellSize, weight: o.weight, agg: o.agg, bbox: o.bbox });
				if (o.smooth) field = smoothed(field, o.smooth);
				const t =
					thresholds === "auto" || (!thresholds && !bands)
						? autoThresholds(field, 5)
						: (thresholds as number[] | null | undefined);
				features = contourGeoJSON(field, { thresholds: t, bands, props: o.props }).features as GeoFeature[];
				const area = {
						"fill-color": [
							"interpolate",
							["linear"],
							["get", "index"],
							0,
							"#ffffb2",
							Math.max(1, (bands?.length ?? 1) - 1),
							"#bd0026",
						],
						"fill-opacity": 0.6,
						...o.paint,
					},
					line = { "line-color": "#333", "line-width": 1, ...(o.linePaint ?? (bands ? {} : o.paint)) };
				const list = styled(features, area, line);
				for (const p of list) if (p.type === 2) p.line = null;
				await g.set([...list.filter((p) => p.type === 2), ...list.filter((p) => p.type === 1)]);
			};
		const l: ContourLayer = {
			id,
			kind: "contour",
			get n() {
				return features.length;
			},
			get field() {
				return field;
			},
			get geojson() {
				return { type: "FeatureCollection", features };
			},
			ready: Promise.resolve(),
			setVisible(on) {
				g.show(on);
				return l;
			},
			async setData(d) {
				data = d;
				await (l.ready = put());
				return l;
			},
			async setThresholds(t, b) {
				if (t !== undefined) thresholds = t;
				if (b !== undefined) bands = b;
				await (l.ready = put());
				return l;
			},
			async pick(x, y, r = 5) {
				const f = g.pick(x, y, r);
				return f ? [{ layer: id, ...f, object: features[f.index], properties: features[f.index].properties ?? {} }] : [];
			},
			remove() {
				g.remove();
				layers.delete(id);
			},
		};
		layers.set(id, l);
		await (l.ready = put());
		return l;
	}
	function addScreenGrid(src: PointSrc, { id: given, ...style }: ScreenStyle & { id?: string } = {}): ScreenLayer {
		let data = src;
		const id = name(given, "screen"),
			s = new ScreenGrid(id, globe.brush, redraw),
			out = globe.addExtra(s);
		s.style(style);
		s.set(data);
		const l: ScreenLayer = {
			id,
			kind: "screen",
			get n() {
				return s.n;
			},
			ready: Promise.resolve(),
			setVisible(on) {
				s.on = on;
				redraw();
				return l;
			},
			setData(d) {
				s.set((data = d));
				return l;
			},
			setStyle(v) {
				s.style(v);
				if ("weight" in v) s.set(data);
				return l;
			},
			async pick(x, y) {
				const c = s.cell(x, y);
				if (!c) return [];
				const { index, ...properties } = c;
				return [{ layer: id, index, object: null, properties, lngLat: null, distance: 0 }];
			},
			remove() {
				out();
				s.destroy();
				layers.delete(id);
			},
		};
		layers.set(id, l);
		return l;
	}
	return {
		addData,
		addCells,
		addContour,
		addScreenGrid,
		kinds,
		layers: layers as ReadonlyMap<string, Layer>,
		addH3: (src: unknown, o: Omit<CellsOptions, "kind"> = {}): Promise<CellsLayer> => addCells(src, { ...o, kind: "h3" }),
		/** kind で振り分ける：h3・grid・mesh・geohash・quadkey・s2・screen・contour */
		addAggregate: async (src: unknown, { kind = "grid", ...o }: Record<string, any> = {}): Promise<Layer> =>
			kind === "screen" ? addScreenGrid(src as PointSrc, o) : kind === "contour" ? addContour(src, o) : addCells(src, { ...o, kind }),
		/** 画面の点に在る物を、上の層から順に */
		pick: async (x: number, y: number, radius?: number): Promise<Picked[]> =>
			(await Promise.all([...layers.values()].reverse().map((l) => l.pick(x, y, radius)))).flat(),
	};
}
export { rgba };
