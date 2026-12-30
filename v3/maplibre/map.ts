// MapLibre GL JS の形をした口。地図そのものは v3 が描き、その上に GeoJSON の層・目印・吹き出しを足せる。
import { createGlobe } from "../src/globe.ts";
import type { Globe, Sources, View } from "../src/globe.ts";
import { LngLat, LngLatBounds, MercatorCoordinate, fit, fromGlobeZoom, toGlobeZoom } from "./geo.ts";
import type { BoundsLike, LngLatLike } from "./geo.ts";
import { FOV } from "../src/camera.ts";
import { Base, laid, own } from "./base.ts";
import type { StyleDoc } from "./base.ts";
import { KINDS, Layers } from "./layers.ts";
import type { Layer, Rendered } from "./layers.ts";
import type { Marker, Popup } from "./marker.ts";
import type { Clusters, ClusterSpec } from "./cluster.ts";
import { FRAMED } from "./frames.ts";
import type { Frames } from "./frames.ts";
import { hands } from "./hands.ts";
import type { HandName, TurnHand } from "./hands.ts";
import { Desk } from "./protocol.ts";
import type { TransformRequest } from "./protocol.ts";
import { Customs } from "./custom.ts";
import type { CustomLayer } from "./custom.ts";
import { GRANULARITY_GLOBE } from "./tilemesh.ts";
import { sketch } from "./images.ts";
import type { StyleImage } from "./images.ts";
import { matches } from "./expr.ts";
import type { Feature } from "./expr.ts";

export type Padding = number | { top?: number; bottom?: number; left?: number; right?: number };
export type PointLike = [number, number] | { x: number; y: number };
export interface CameraOptions {
	center?: LngLatLike;
	zoom?: number;
	bearing?: number;
	pitch?: number;
}
export interface MoveOptions extends CameraOptions {
	/** false＝すぐに移る。長さと曲線は v3 が決める */ animate?: boolean;
	duration?: number;
}
export interface MapOptions extends CameraOptions {
	container: string | HTMLElement;
	bounds?: BoundsLike;
	fitBoundsOptions?: { padding?: Padding; maxZoom?: number };
	maxPitch?: number;
	pixelRatio?: number;
	minZoom?: number;
	maxZoom?: number;
	maxBounds?: BoundsLike;
	/** 視点を住所の # に書く（true か、名前） */ hash?: boolean | string;
	interactive?: boolean;
	attributionControl?: unknown;
	projection?: { type: string };
	transformRequest?: TransformRequest;
	scrollZoom?: unknown;
	boxZoom?: unknown;
	dragRotate?: unknown;
	dragPan?: unknown;
	keyboard?: unknown;
	doubleClickZoom?: unknown;
	touchZoomRotate?: unknown;
	touchPitch?: unknown;
	cooperativeGestures?: unknown;
	/** ほかの指定（canvasContextAttributes など）は、読み飛ばす */ [key: string]: unknown;
	/** MapLibre の style（URL か物）。無い時と、GeoJSON の源だけの時は、下に V3 の地図を描く */ style?: string | StyleDoc;
	/** v3 のデータの源と地名の言語 */ sources?: Sources;
	lang?: string;
	/** 太陽と月の他の天体も出す（既定 true） */ planets?: boolean;
	/** false＝画面に出さない（検定） */ present?: boolean;
}
export type MapImage =
	| HTMLCanvasElement
	| OffscreenCanvas
	| HTMLImageElement
	| ImageBitmap
	| StyleImage
	| { width: number; height: number; data: ArrayLike<number> };
export interface ImageOptions {
	pixelRatio?: number;
	/** 伸びてよい所（画素） */ stretchX?: [number, number][];
	stretchY?: [number, number][];
	/** 字を入れる所（画素） */ content?: [number, number, number, number];
}
export interface SourceSpec {
	type: string;
	data?: unknown;
	promoteId?: string;
	[key: string]: unknown;
}
export interface GeoJSONSource {
	type: string;
	id: string;
	setData(data: unknown): GeoJSONSource;
	getData(): Promise<unknown>;
	updateData(d: DataChange): GeoJSONSource;
	getClusterExpansionZoom(id: number): Promise<number>;
	getClusterChildren(id: number): Promise<Feature[]>;
	getClusterLeaves(id: number, limit: number, offset: number): Promise<Feature[]>;
	/** image・canvas・video の源 */ setCoordinates(c: [number, number][]): GeoJSONSource;
	updateImage(o: { url: string; coordinates?: [number, number][] }): GeoJSONSource;
	getCanvas(): HTMLCanvasElement;
	getVideo(): HTMLVideoElement;
	play(): void;
	pause(): void;
	setTiles(tiles: string[]): GeoJSONSource;
	setUrl(url: string): GeoJSONSource;
}
/** GeoJSON の源の一部だけを替える */
export interface DataChange {
	removeAll?: boolean;
	remove?: (string | number)[];
	add?: Feature[];
	update?: {
		id: string | number;
		newGeometry?: unknown;
		removeAllProperties?: boolean;
		removeProperties?: string[];
		addOrUpdateProperties?: { key: string; value: unknown }[];
	}[];
}
export interface IControl {
	onAdd(map: Map): HTMLElement;
	onRemove(map: Map): void;
	/** 置く隅を頼まれない時の場所 */ getDefaultPosition?(): string;
}
export interface MapEvent {
	type: string;
	target: Map;
	originalEvent?: Event;
	point?: { x: number; y: number };
	lngLat?: LngLat;
	features?: Rendered[];
	error?: Error;
	preventDefault?(): void;
	defaultPrevented?: boolean;
}
type Listener = (e: any) => void;
interface Hook {
	type: string;
	layers: string[] | null;
	fn: Listener;
	once: boolean;
	/** 層の上に居る（mouseenter・mouseleave） */ inside: boolean;
}
type StyleChange = [style: string | StyleDoc | null, o: { transformStyle?: (was: StyleDoc | undefined, next: StyleDoc) => StyleDoc }];
const POINTER = ["click", "dblclick", "mousedown", "mouseup", "mousemove", "contextmenu", "wheel"] as const;
const xy = (p: PointLike): [number, number] => (Array.isArray(p) ? p : [p.x, p.y]);
const quiet = (v: MoveOptions): boolean => v.animate === false || v.duration === 0;

/** updateData の差し引き */
function changed(data: unknown, o: DataChange, promote?: string): unknown {
	const d = data as { type?: string; features?: Feature[] } | null,
		idOf = (f: Feature): string | number => (promote ? f.properties?.[promote] : f.id) as string | number,
		all = new globalThis.Map(
			o.removeAll ? [] : (d?.features ?? (d?.type === "Feature" ? [d as Feature] : [])).map((f, i) => [idOf(f) ?? `#${i}`, f]),
		);
	for (const id of o.remove ?? []) all.delete(id);
	for (const f of o.add ?? []) all.set(idOf(f), f);
	for (const u of o.update ?? []) {
		const f = all.get(u.id);
		if (!f) continue;
		const properties = u.removeAllProperties ? {} : { ...f.properties };
		for (const k of u.removeProperties ?? []) delete properties[k];
		for (const { key, value } of u.addOrUpdateProperties ?? []) properties[key] = value;
		all.set(u.id, { ...f, properties, geometry: (u.newGeometry as Feature["geometry"]) ?? f.geometry });
	}
	return { type: "FeatureCollection", features: [...all.values()] };
}
export class Map {
	/** v3 の地球儀（"load" の後。時刻・天体・平らな地図など、この口に無い事はここから） */
	globe: Globe | null = null;
	private box: HTMLElement;
	private corners: Record<string, HTMLElement> = {};
	private hooks: Hook[] = [];
	private layers: Layers | null = null;
	/** 地面に敷いた style。null＝V3 の地図 */ private base: Base | null = null;
	private controls = new globalThis.Map<IControl, HTMLElement>();
	private specs = new globalThis.Map<string, SourceSpec>();
	private camera: { center: LngLat; zoom: number; bearing: number; pitch: number };
	private pending: View | null = null;
	private before: View | null = null;
	private rest: ReturnType<typeof setTimeout> | 0 = 0;
	private trips = 0;
	private gone = false;
	private open = false;
	private abort = new AbortController();
	private desk = new Desk();
	private limits: { min: number; max: number; bounds: LngLatBounds | null } = { min: -2, max: 22, bounds: null };
	private spare: StyleChange | null = null;
	declare scrollZoom: TurnHand;
	declare boxZoom: TurnHand;
	declare dragRotate: TurnHand;
	declare dragPan: TurnHand;
	declare keyboard: TurnHand;
	declare doubleClickZoom: TurnHand;
	declare touchZoomRotate: TurnHand;
	declare touchPitch: TurnHand;
	declare cooperativeGestures: TurnHand;
	/** @internal */ pins = new Set<Marker | Popup>();
	constructor(o: MapOptions) {
		const box = typeof o.container === "string" ? document.getElementById(o.container) : o.container;
		if (!box) throw new Error(`Container '${o.container}' not found.`);
		this.box = box;
		box.classList.add("maplibregl-map");
		if (getComputedStyle(box).position === "static") box.style.position = "relative";
		box.style.overflow = "hidden";
		const start = o.bounds
			? fit(
					LngLatBounds.convert(o.bounds),
					box.clientWidth,
					box.clientHeight,
					o.fitBoundsOptions?.padding,
					o.fitBoundsOptions?.maxZoom,
				)
			: { center: LngLat.convert(o.center ?? [0, 0]), zoom: o.zoom ?? 0 };
		this.camera = { ...start, bearing: o.bearing ?? 0, pitch: o.pitch ?? 0 };
		for (const k of ["top-left", "top-right", "bottom-left", "bottom-right"]) {
			const [v, h] = k.split("-"),
				el = document.createElement("div");
			el.className = `maplibregl-ctrl-${k}`;
			el.style.cssText = `position:absolute;${v}:0;${h}:0;z-index:2;pointer-events:none;display:flex;flex-direction:column;align-items:${h === "left" ? "flex-start" : "flex-end"};gap:10px;padding:10px`;
			box.append(el);
			this.corners[k] = el;
		}
		Object.assign(
			this,
			hands(box, o as Partial<Record<HandName, unknown>>, this.abort.signal, (e) => this.pressed(e)),
		);
		this.desk.transform = o.transformRequest ?? null;
		this.limits = {
			min: o.minZoom ?? -2,
			max: o.maxZoom ?? 22,
			bounds: o.maxBounds ? LngLatBounds.convert(o.maxBounds) : null,
		};
		if (o.hash) this.hash(o.hash);
		if (o.projection) this.setProjection(o.projection);
		void this.start(o);
	}
	/** 住所の #寄り/緯度/経度/向き/傾き（名前が在れば #名前=…）と、視点を合わせる */
	private hash(name: boolean | string): void {
		const key = typeof name === "string" ? name : "",
			read = (): number[] | null => {
				const s = location.hash.slice(1),
					v = key ? new URLSearchParams(s).get(key) : s,
					n = v?.split("/").map(Number);
				return n && n.length >= 3 && n.every(Number.isFinite) && Math.abs(n[1]) <= 90 ? n : null;
			},
			go = (): void => {
				const n = read();
				if (n) this.jumpTo({ zoom: n[0], center: [n[2], n[1]], bearing: n[3] ?? 0, pitch: n[4] ?? 0 });
			};
		go();
		this.on("moveend", () => {
			const { center: c, zoom, bearing, pitch } = this.now(),
				round = (v: number, d: number): number => +v.toFixed(d),
				d = Math.max(2, Math.ceil((zoom * Math.LN2 + Math.log(512 / 360 / 0.5)) / Math.LN10)),
				text = [
					round(zoom, 2),
					round(c.lat, d),
					round(c.lng, d),
					...(bearing || pitch ? [round(bearing, 1)] : []),
					...(pitch ? [Math.round(pitch)] : []),
				].join("/");
			let all = text;
			if (key) {
				const p = new URLSearchParams(location.hash.slice(1));
				p.set(key, text);
				all = decodeURIComponent(p.toString());
			}
			history.replaceState(history.state, "", "#" + all);
		});
		addEventListener("hashchange", go, { signal: this.abort.signal });
	}
	private async start(o: MapOptions): Promise<void> {
		try {
			const globe = await createGlobe({
				target: this.box,
				view: this.view(this.camera),
				maxPitch: o.maxPitch,
				pixelRatio: o.pixelRatio,
				sources: o.sources,
				lang: o.lang,
				present: o.present,
				graticule: false,
				light: false, // MapLibre の地図に昼夜は無い。入れると、塗った色が時刻で暗くなる
				planets: o.planets,
			});
			if (this.gone) {
				globe.destroy();
				return;
			}
			this.globe = globe;
			if (this.pending) globe.jumpTo(this.pending);
			this.before = globe.view;
			const layers = (this.layers = new Layers(
				globe,
				(e) => this.fail(e),
				(what) => this.lacks(what),
				(id) => this.wanting(id),
			));
			this.box.querySelectorAll(":scope > canvas").item(1).after(layers.canvas);
			const credit = document.createElement("div");
			credit.className = "maplibregl-ctrl maplibregl-ctrl-attrib";
			credit.style.cssText =
				"pointer-events:auto;font:11px/1.5 system-ui,sans-serif;background:rgba(255,255,255,.75);color:#222;padding:0 6px;border-radius:3px;max-width:min(60ch,100%);box-sizing:border-box;cursor:pointer";
			// 狭い地図では 1 行に畳む。押すと開く
			const fold = (on: boolean): void => {
				Object.assign(credit.style, { whiteSpace: on ? "nowrap" : "", overflow: "hidden", textOverflow: "ellipsis" });
			};
			let folded = this.box.clientWidth <= 640;
			fold(folded);
			credit.onclick = (e) => {
				if (!(e.target instanceof HTMLAnchorElement)) fold((folded = !folded));
			};
			const show = () =>
				credit.replaceChildren(
					...globe.attribution.flatMap((c, i) => {
						const el = document.createElement(c.href ? "a" : "span");
						el.textContent = c.text;
						if (c.href) {
							(el as HTMLAnchorElement).href = c.href;
							el.style.color = "inherit";
						}
						return i ? [" · ", el] : [el];
					}),
				);
			if (o.attributionControl !== false) this.corners["bottom-right"].append(credit);
			show();
			globe.on("body", show);
			globe.on("frame", () => this.frame());
			globe.on("move", () => this.moving());
			globe.on("idle", () => this.fire("idle"));
			globe.on("error", (e) => this.fail(new Error(e)));
			this.listen();
			const [style, change] = this.spare ?? [o.style, {}];
			this.spare = null;
			if (style) await this.dress(style, !o.center && !o.bounds, o.zoom === undefined, change).catch((e) => this.fail(e));
			if (this.gone) return;
			this.open = true;
			this.fire("style.load");
			this.fire("load");
			globe.repaint();
		} catch (e) {
			this.fail(e as Error);
		}
	}
	private turn = 0;
	/** style を読んで着せる。look・near＝視点・寄りを style の値から決める */
	private async dress(style: string | StyleDoc, look = false, near = false, o: StyleChange[1] = {}, was?: StyleDoc): Promise<void> {
		const mine = ++this.turn,
			url = typeof style === "string" ? new URL(style, location.href).href : location.href,
			read = typeof style === "string" ? await this.desk.json<StyleDoc>(url, "Style") : style,
			doc = o.transformStyle?.(was, read) ?? read;
		if (this.gone || mine !== this.turn) return;
		const { sources = {}, layers = [] } = doc;
		if (look && doc.center)
			this.jumpTo({ center: doc.center, ...(near && { zoom: doc.zoom }), bearing: doc.bearing, pitch: doc.pitch });
		if (typeof style === "string" || Object.values(sources).some(laid) || layers.some((l) => (l.type as string) === "background")) {
			// 住所の style は、丸ごと敷く。物の style の GeoJSON は、後から書き換えられるように、上の層の側へ
			const top = (id?: string): boolean => {
				const type = sources[id ?? ""]?.type ?? "";
				return FRAMED.includes(type) || (typeof style !== "string" && type === "geojson");
			};
			this.base = new Base(
				this.globe!,
				(e) => this.fail(e),
				{
					...doc,
					sources: Object.fromEntries(Object.entries(sources).filter(([id]) => !top(id))),
					layers: layers.filter((l) => !top(l.source)),
				},
				url,
				this.desk,
			);
			this.base.global = this.ready.global;
			this.stocked(this.base);
			this.relief = this.base.terrain = (doc.terrain as typeof this.relief) ?? null;
			for (const [id, s] of Object.entries(sources)) if (top(id)) this.addSource(id, s);
			for (const l of layers) if (top(l.source)) this.addLayer(l);
			await this.base.change();
			return;
		}
		for (const [id, s] of Object.entries(sources)) this.addSource(id, s);
		for (const l of layers) this.addLayer(l);
	}
	/** 地図を着せ替える。足した源と層は無くなる */
	setStyle(style: string | StyleDoc | null, o: StyleChange[1] = {}): this {
		if (!this.layers) {
			this.spare = [style, o]; // まだ始まっていない＝最初の style の代わりに
			return this;
		}
		const l = this.ready,
			was = o.transformStyle && this.getStyle();
		l.list = [];
		for (const c of [...(this.customs?.list ?? [])]) this.customs!.remove(c);
		for (const id of this.specs.keys()) this.drop(id);
		this.specs.clear();
		this.base?.destroy();
		this.base = null;
		this.globe!.repaint();
		const done = (): void => {
			this.open = true;
			this.fire("styledata");
			this.fire("style.load");
		};
		this.open = false;
		if (style) void this.dress(style, false, false, o, was).then(done, (e) => this.fail(e));
		else {
			this.turn++;
			setTimeout(done);
		}
		return this;
	}
	getStyle(): StyleDoc {
		const b = this.base?.doc;
		return structuredClone({
			version: 8,
			...b,
			sources: { ...b?.sources, ...Object.fromEntries(this.specs) },
			layers: [...(b?.layers ?? []), ...(this.layers?.list ?? [])],
		});
	}
	private wanted: ((id: string) => unknown) | null = null;
	/** 層が頼んだ絵が無い時に、呼ぶ（中で addImage するか、絵を返す） */
	setMissingStyleImageResolver(fn: ((id: string) => unknown) | null): this {
		this.wanted = fn;
		return this;
	}
	private wanting(id: string): void {
		setTimeout(async () => {
			if (this.gone) return;
			this.fire("styleimagemissing", { id } as never);
			try {
				const im = (await this.wanted?.(id)) as MapImage | undefined;
				if (im && !this.hasImage(id)) this.addImage(id, im);
			} catch (e) {
				this.fail(e as Error);
			}
		});
	}
	setGlobalStateProperty(k: string, v: unknown): this {
		this.ready.global = { ...this.ready.global, [k]: v };
		if (this.base) {
			this.base.global = this.ready.global;
			if (JSON.stringify(this.base.layers).includes('"global-state"')) void this.base.change();
		}
		this.globe!.repaint();
		return this;
	}
	getGlobalState(): Record<string, unknown> {
		return { ...this.layers?.global };
	}
	setTransformRequest(fn: TransformRequest | null): this {
		this.desk.transform = fn;
		return this;
	}
	private fail(error: Error): void {
		if (this.hooks.some((h) => h.type === "error")) this.fire("error", { error });
		else console.error(error);
	}
	private get ready(): Layers {
		if (!this.layers) throw new Error("Style is not done loading");
		return this.layers;
	}
	private frame(): void {
		this.customs?.draw(this.getZoom());
		this.layers!.draw(this.getZoom());
		for (const p of this.pins) p.update();
		this.fire("render");
	}

	// ───────── 出来事 ─────────

	on(type: string, a: string | string[] | Listener, b?: Listener): { unsubscribe(): void } {
		const h = this.hook(type, a, b, false);
		return {
			unsubscribe: () => {
				this.hooks = this.hooks.filter((x) => x !== h);
			},
		};
	}
	once(type: string, a?: string | string[] | Listener, b?: Listener): this | Promise<MapEvent> {
		if (!a) return new Promise((done) => this.hook(type, done, undefined, true));
		this.hook(type, a, b, true);
		return this;
	}
	off(type: string, a: string | string[] | Listener, b?: Listener): this {
		const fn = b ?? a,
			ids = b ? [a as string | string[]].flat().join() : null;
		this.hooks = this.hooks.filter((h) => !(h.type === type && h.fn === fn && (h.layers?.join() ?? null) === ids));
		return this;
	}
	private hook(type: string, a: string | string[] | Listener, b: Listener | undefined, once: boolean): Hook {
		const h: Hook = { type, layers: b ? [a as string | string[]].flat() : null, fn: (b ?? a) as Listener, once, inside: false };
		this.hooks.push(h);
		return h;
	}
	/** 出来事を届ける */
	fire(type: string, more: Partial<MapEvent> = {}): this {
		const e: MapEvent = { type, target: this, ...more };
		for (const h of [...this.hooks]) if (h.type === type && !h.layers) this.call(h, e);
		return this;
	}
	private call(h: Hook, e: MapEvent): void {
		if (h.once) this.hooks = this.hooks.filter((x) => x !== h);
		h.fn.call(this, e);
	}
	/** 押した事を、地図より先に知らせる。true＝preventDefault された（地図は動かない） */
	private pressed(ev: PointerEvent): boolean {
		if (!this.globe || (ev.target instanceof Element && ev.target.closest(".maplibregl-ctrl, .maplibregl-marker, .maplibregl-popup")))
			return false;
		return this.pointer(ev.pointerType === "touch" ? "touchstart" : "mousedown", ev);
	}
	/** 画面の点の出来事を、聞いている人へ */
	private pointer(type: string, ev: MouseEvent): boolean {
		const wants = this.hooks.filter((h) => h.type === type);
		if (!wants.length) return false;
		const e = this.about(type, ev);
		if (!e) return false;
		for (const h of wants) {
			const features = h.layers && this.queryRenderedFeatures(e.point!, { layers: h.layers });
			if (!features) this.call(h, e);
			else if (features.length) this.call(h, Object.assign(e, { features }));
		}
		return !!e.defaultPrevented;
	}
	private about(type: string, ev: MouseEvent): MapEvent | null {
		const r = this.box.getBoundingClientRect(),
			x = ev.clientX - r.left,
			y = ev.clientY - r.top,
			at = this.globe!.unproject(x, y);
		return (
			at && {
				type,
				target: this,
				originalEvent: ev,
				point: { x, y },
				lngLat: new LngLat(at[0], at[1]),
				defaultPrevented: false,
				preventDefault() {
					this.defaultPrevented = true;
				},
			}
		);
	}
	private listen(): void {
		let from: { x: number; y: number } | null = null;
		const el = this.box,
			o = { signal: this.abort.signal };
		// 指とドラッグ
		let dragging = false;
		for (const t of ["pointermove", "pointerup"] as const)
			el.addEventListener(
				t,
				(ev) => {
					const up = t === "pointerup";
					if (ev.pointerType === "touch") this.pointer(up ? "touchend" : "touchmove", ev);
					if (up ? dragging : ev.buttons && from && this.live.size && !this.trips) {
						if (!dragging) this.fire("dragstart", { originalEvent: ev });
						dragging = !up;
						this.fire(up ? "dragend" : "drag", { originalEvent: ev });
					}
				},
				o,
			);
		el.addEventListener(
			"pointerdown",
			(e) => {
				from = { x: e.clientX, y: e.clientY };
			},
			{ ...o, capture: true },
		);
		for (const type of POINTER.filter((t) => t !== "mousedown"))
			el.addEventListener(
				type,
				(ev) => {
					if (ev.target instanceof Element && ev.target.closest(".maplibregl-ctrl, .maplibregl-marker, .maplibregl-popup"))
						return;
					if (type === "click" && from && Math.hypot(ev.clientX - from.x, ev.clientY - from.y) > 5) return; // 動かした後の click は、押したことにしない
					const wants = this.hooks.filter(
						(h) =>
							h.type === type ||
							(type === "mousemove" &&
								(h.type === "mouseenter" || h.type === "mouseleave" || h.type === "mouseover" || h.type === "mouseout")),
					);
					if (!wants.length && !(type === "click" && this.pins.size)) return;
					const e = this.about(type, ev);
					if (!e) return;
					if (type === "click") for (const p of [...this.pins]) p.clicked?.();
					for (const h of wants) {
						if (!h.layers) {
							if (h.type === type) this.call(h, e);
							continue;
						}
						const features = this.queryRenderedFeatures(e.point!, { layers: h.layers }),
							on = features.length > 0;
						if (h.type === type) {
							if (on) this.call(h, { ...e, features });
							continue;
						}
						if (on !== h.inside) {
							h.inside = on;
							if (on === (h.type === "mouseenter" || h.type === "mouseover")) this.call(h, { ...e, type: h.type, features });
						}
					}
				},
				o,
			);
	}
	private moving(): void {
		const v = this.globe!.view,
			b = this.before ?? v;
		this.before = v;
		this.pending = null;
		const to = this.held();
		if (to) {
			this.globe!.jumpTo(this.view(to));
			return;
		}
		const kinds = [
			"move",
			...(v.zoom !== b.zoom ? ["zoom"] : []),
			...(v.bearing !== b.bearing ? ["rotate"] : []),
			...(v.pitch !== b.pitch ? ["pitch"] : []),
		];
		for (const k of kinds) {
			if (!this.live.has(k)) {
				this.live.add(k);
				this.fire(k + "start");
			}
			this.fire(k);
		}
		clearTimeout(this.rest);
		if (!this.trips) this.rest = setTimeout(() => this.ended(), 120);
	}
	/** 決めた範囲（maxBounds・minZoom・maxZoom）を出ていたら、戻す所 */
	private held(): { center: LngLat; zoom: number; bearing: number; pitch: number } | null {
		const c = this.now(),
			{ min, max, bounds: b } = this.limits,
			zoom = Math.max(min, Math.min(max, c.zoom));
		let { center } = c;
		if (b) {
			const { lng, lat } = center,
				x = Math.max(b.getWest(), Math.min(b.getEast(), lng)),
				y = Math.max(b.getSouth(), Math.min(b.getNorth(), lat));
			if (Math.abs(x - lng) + Math.abs(y - lat) > 1e-9) center = new LngLat(x, y);
		}
		return Math.abs(zoom - c.zoom) > 1e-6 || center !== c.center ? { ...c, zoom, center } : null;
	}
	private limit(o: Partial<Map["limits"]>): this {
		Object.assign(this.limits, o);
		const to = this.held();
		return to ? this.jumpTo(to) : this;
	}
	setMinZoom(z?: number | null): this {
		return this.limit({ min: z ?? -2 });
	}
	setMaxZoom(z?: number | null): this {
		return this.limit({ max: z ?? 22 });
	}
	getMinZoom(): number {
		return this.limits.min;
	}
	getMaxZoom(): number {
		return this.limits.max;
	}
	setMaxBounds(b?: BoundsLike | null): this {
		return this.limit({ bounds: b ? LngLatBounds.convert(b) : null });
	}
	getMaxBounds(): LngLatBounds | null {
		return this.limits.bounds;
	}
	private live = new Set<string>();
	private ended(): void {
		clearTimeout(this.rest);
		const l = [...this.live];
		this.live.clear();
		for (const k of l.reverse()) this.fire(k + "end");
	}
	isMoving(): boolean {
		return this.live.size > 0;
	}
	loaded(): boolean {
		return this.open;
	}
	isStyleLoaded(): boolean {
		return this.open;
	}

	// ───────── 視点 ─────────

	private view(c: { center: LngLat; zoom: number; bearing: number; pitch: number }): View {
		return { lon: c.center.lng, lat: c.center.lat, zoom: toGlobeZoom(c.zoom, c.center.lat), bearing: c.bearing, pitch: c.pitch };
	}
	private now(): { center: LngLat; zoom: number; bearing: number; pitch: number } {
		const v = this.pending ?? this.globe?.view;
		return v
			? { center: new LngLat(v.lon, v.lat), zoom: fromGlobeZoom(v.zoom, v.lat), bearing: v.bearing, pitch: v.pitch }
			: this.camera;
	}
	private go(o: MoveOptions, fly: boolean): this {
		const c = this.now(),
			next = {
				center: o.center ? LngLat.convert(o.center) : c.center,
				zoom: o.zoom ?? c.zoom,
				bearing: o.bearing ?? c.bearing,
				pitch: o.pitch ?? c.pitch,
			},
			v = this.view(next);
		if (!this.globe) {
			this.camera = next;
			this.pending = v;
			return this;
		}
		if (!fly || quiet(o)) {
			this.globe.jumpTo(v);
			this.pending = this.globe.view;
			return this;
		} // pending＝次のコマまでの間も、移った先を答える
		this.pending = null;
		this.trips++;
		void this.globe.flyTo(v).then(() => {
			this.trips--;
			if (!this.trips) this.rest = setTimeout(() => this.ended(), 40);
		});
		return this;
	}
	getCenter(): LngLat {
		return this.now().center;
	}
	getZoom(): number {
		return this.now().zoom;
	}
	getBearing(): number {
		return this.now().bearing;
	}
	getPitch(): number {
		return this.now().pitch;
	}
	jumpTo(o: CameraOptions): this {
		return this.go(o, false);
	}
	flyTo(o: MoveOptions): this {
		return this.go(o, true);
	}
	easeTo(o: MoveOptions): this {
		return this.go(o, true);
	}
	setCenter(center: LngLatLike): this {
		return this.jumpTo({ center });
	}
	setZoom(zoom: number): this {
		return this.jumpTo({ zoom });
	}
	setBearing(bearing: number): this {
		return this.jumpTo({ bearing });
	}
	setPitch(pitch: number): this {
		return this.jumpTo({ pitch });
	}
	panTo(center: LngLatLike, o: MoveOptions = {}): this {
		return this.easeTo({ ...o, center });
	}
	zoomTo(zoom: number, o: MoveOptions = {}): this {
		return this.easeTo({ ...o, zoom });
	}
	zoomIn(o: MoveOptions = {}): this {
		return this.zoomTo(this.getZoom() + 1, o);
	}
	zoomOut(o: MoveOptions = {}): this {
		return this.zoomTo(this.getZoom() - 1, o);
	}
	rotateTo(bearing: number, o: MoveOptions = {}): this {
		return this.easeTo({ ...o, bearing });
	}
	resetNorth(o: MoveOptions = {}): this {
		return this.easeTo({ ...o, bearing: 0 });
	}
	resetNorthPitch(o: MoveOptions = {}): this {
		return this.easeTo({ ...o, bearing: 0, pitch: 0 });
	}
	cameraForBounds(b: BoundsLike, o: { padding?: Padding; maxZoom?: number } = {}): { center: LngLat; zoom: number; bearing: number } {
		return { ...fit(LngLatBounds.convert(b), this.box.clientWidth, this.box.clientHeight, o.padding, o.maxZoom), bearing: 0 };
	}
	fitScreenCoordinates(a: PointLike, b: PointLike, bearing: number, o: MoveOptions = {}): this {
		const p = this.unproject(a),
			q = this.unproject(b);
		return p && q ? this.fitBounds(new LngLatBounds(p, p).extend(q), { ...o, bearing }) : this;
	}
	/** 余白で消失点をずらす事はできない。いつも 0 */
	getPadding(): Required<Exclude<Padding, number>> {
		return { top: 0, bottom: 0, left: 0, right: 0 };
	}
	setPadding(): this {
		this.lacks("setPadding (the vanishing point stays in the middle)");
		return this;
	}
	getRoll(): number {
		return 0;
	}
	getVerticalFieldOfView(): number {
		return (FOV * 180) / Math.PI;
	}
	/** 目の地点と高さから、見る地点と高さへ向いた視点 */
	calculateCameraOptionsFromTo(
		from: LngLatLike,
		high: number,
		to: LngLatLike,
		low = 0,
	): { center: LngLat; zoom: number; pitch: number; bearing: number } {
		const a = MercatorCoordinate.fromLngLat(from, high),
			b = MercatorCoordinate.fromLngLat(to, low),
			[dx, dy, dz] = [b.x - a.x, b.y - a.y, b.z - a.z],
			flat = Math.hypot(dx, dy),
			far = Math.hypot(flat, dz);
		if (!far) throw new Error("Can't calculate camera options with same From and To");
		return {
			center: b.toLngLat(),
			zoom: Math.log2(this.box.clientHeight / 2 / Math.tan(FOV / 2) / far / 512),
			pitch: flat ? (Math.acos(-dz / far) * 180) / Math.PI : 0,
			bearing: (Math.atan2(dx, -dy) * 180) / Math.PI,
		};
	}
	fitBounds(b: BoundsLike, o: MoveOptions & { padding?: Padding; maxZoom?: number } = {}): this {
		return this.go({ ...o, ...this.cameraForBounds(b, o), bearing: o.bearing ?? 0, pitch: o.pitch ?? 0 }, true);
	}
	/** 見えている範囲（画面の縁の点から）。空が見える時は、見える地面の分だけ */
	getBounds(): LngLatBounds {
		const b = new LngLatBounds(),
			{ clientWidth: w, clientHeight: h } = this.box,
			{ lng } = this.getCenter();
		b.extend(this.getCenter());
		if (!this.globe) return b;
		for (let i = 0; i <= 8; i++)
			for (const [x, y] of [
				[(w * i) / 8, 0],
				[(w * i) / 8, h],
				[0, (h * i) / 8],
				[w, (h * i) / 8],
			]) {
				const p = this.globe.unproject(x, y);
				if (p) b.extend([lng + ((((p[0] - lng + 540) % 360) + 360) % 360) - 180, p[1]]);
			}
		return b;
	}
	project(p: LngLatLike): { x: number; y: number } {
		const { lng, lat } = LngLat.convert(p),
			s = this.globe?.project([lng, lat]);
		return s ? { x: s[0], y: s[1] } : { x: NaN, y: NaN };
	}
	/** 空なら null */
	unproject(p: PointLike): LngLat | null {
		const s = this.globe?.unproject(...xy(p));
		return s ? new LngLat(s[0], s[1]) : null;
	}
	/** 地球の裏側に居れば null */
	visible(p: LngLat): { x: number; y: number } | null {
		const g = this.globe;
		if (!g || g.body !== "earth") return null;
		const s = g.projector().at(g.place([p.lng, p.lat], g.heightAt([p.lng, p.lat]) ?? 0));
		return s && { x: s[0], y: s[1] };
	}
	queryTerrainElevation(p: LngLatLike): number | null {
		const { lng, lat } = LngLat.convert(p);
		return this.globe?.heightAt([lng, lat]) ?? null;
	}

	panBy([x, y]: [number, number], o: MoveOptions = {}): this {
		const p = this.unproject([this.box.clientWidth / 2 + x, this.box.clientHeight / 2 + y]);
		return p ? this.panTo(p, o) : this;
	}
	/** 球を頼まれた（custom 層へ渡す行列が、球の物になる） */ wantsGlobe = false;
	/** custom 層の例が読む */
	get style(): { projection: { type: string; subdivisionGranularity: typeof GRANULARITY_GLOBE } } {
		return { projection: { type: this.wantsGlobe ? "globe" : "mercator", subdivisionGranularity: GRANULARITY_GLOBE } };
	}
	private flat = false;
	private turned: Promise<void> = Promise.resolve();
	/** 球（globe）か、平らな世界地図（equalEarth）。V3 にメルカトルの図法は無いので、mercator は球のまま */
	setProjection(p: { type: string } | string | null): this {
		const type = (typeof p === "string" ? p : p?.type) ?? "globe";
		if (!["globe", "mercator", "vertical-perspective", "equalEarth"].includes(type))
			this.lacks(`projection "${type}" (the globe is drawn)`);
		this.wantsGlobe = type === "globe";
		// 続けて頼まれても、頼まれた順に替える
		const flat = (this.flat = type === "equalEarth");
		this.turned = this.turned.then(() => (this.gone ? undefined : this.globe?.setFlat(flat)));
		this.fire("projectiontransition");
		return this;
	}
	getProjection(): { type: string } {
		return { type: this.flat ? "equalEarth" : this.wantsGlobe ? "globe" : "mercator" };
	}
	private relief: { source?: string; exaggeration?: number } | null = null;
	/** raster-dem の源を、地面の高さに使う。地形はいつも立っているので、null でも平らにはならない（いつもの標高に戻る） */
	setTerrain(t: { source?: string; exaggeration?: number } | null): this {
		this.relief = t ?? null;
		if (this.base) {
			this.base.terrain = this.relief;
			void this.base.stand();
		} else if (t && (t.exaggeration ?? 1) !== 1) this.lacks("setTerrain without a raster-dem source");
		this.fire("terrain");
		return this;
	}
	getTerrain(): { source?: string; exaggeration?: number } | null {
		return this.relief;
	}
	/** 空と光は V3 が時刻から決める */
	setSky(): this {
		this.lacks("setSky");
		return this;
	}
	setLight(): this {
		this.lacks("setLight");
		return this;
	}
	/** 地球は 1 つなので、繰り返しは無い */
	setRenderWorldCopies(): this {
		return this;
	}
	getRenderWorldCopies(): boolean {
		return false;
	}
	/** タイルの細かさは V3 が決める */
	setSourceTileLodParams(): this {
		this.lacks("setSourceTileLodParams");
		return this;
	}
	areTilesLoaded(): boolean {
		return this.open && !this.isMoving();
	}
	private told = new Set<string>();
	/** 効かない頼みは、1 度だけ知らせて、先へ進む */
	private lacks(what: string): void {
		if (this.told.has(what)) return;
		this.told.add(what);
		console.warn(`[maplibre] not supported: ${what}`);
	}

	// ───────── 源と層 ─────────

	addSource(id: string, s: SourceSpec): this {
		const l = this.ready;
		if (this.specs.has(id) || this.base?.sources[id]) throw new Error(`Source "${id}" already exists.`);
		if (FRAMED.includes(s.type)) {
			this.specs.set(id, s);
			l.frames.add(id, s, (e) => this.fail(e));
			return this;
		}
		if (laid(s)) {
			if (!["vector", "raster", "raster-dem"].includes(s.type))
				throw new Error(
					`Source "${id}": the type "${s.type}" is not supported here. Use geojson, vector, raster, raster-dem, image, canvas or video.`,
				);
			this.under.sources[id] = s;
			return this;
		}
		this.specs.set(id, s);
		l.sources.set(id, { data: null, shapes: [], states: new globalThis.Map(), lifted: 0, turn: 0, points: 0, version: 0, loaded: 0 });
		this.fill(id, s, s.data);
		return this;
	}
	private fill(id: string, s: SourceSpec, data: unknown): void {
		s.data = data;
		const put = (d: unknown) => {
			if (this.specs.get(id) !== s || s.data !== data || this.gone) return;
			this.ready.load(id, d, s.promoteId, s as ClusterSpec);
			// ヒートマップは、同じデータを地面へも敷いている
			const down = this.base?.sources[id];
			if (down) {
				down.data = d;
				void this.base!.change();
			}
			this.fire("sourcedata");
		};
		if (typeof data !== "string") {
			if (data) put(data);
			return;
		}
		this.desk
			.json(new URL(data, location.href).href, "Source")
			.then(put)
			.catch((e) => this.fail(new Error(`source ${id}: ${e.message}`)));
	}
	getSource(id: string): GeoJSONSource | undefined {
		const s = this.specs.get(id) ?? this.base?.sources[id],
			own = this.specs.has(id),
			tree = (): Clusters => {
				const t = this.ready.sources.get(id)?.tree;
				if (!t) throw new Error(`Source "${id}" has no clusters.`);
				return t;
			},
			frame = (): NonNullable<ReturnType<Frames["list"]["get"]>> => {
				const f = this.ready.frames.list.get(id);
				if (!f) throw new Error(`Source "${id}" is not an image, a canvas or a video.`);
				return f;
			},
			move = (c?: [number, number][]): void => {
				const f = frame();
				if (c) f.corners = f.spec.coordinates = c as never;
				f.net = null;
				this.globe!.repaint();
			},
			alter = (o: Record<string, unknown>): GeoJSONSource => {
				Object.assign(s!, o);
				void this.base?.change();
				return me;
			};
		if (!s) return undefined;
		const me: GeoJSONSource = {
			type: s.type,
			id,
			setData: (d) => {
				if (!own) return alter({ data: d });
				this.fill(id, s, d);
				return me;
			},
			getData: async () => (own ? this.ready.sources.get(id)!.data : s.data),
			updateData: (d) => me.setData(changed(own ? this.ready.sources.get(id)!.data : s.data, d, s.promoteId)),
			getClusterExpansionZoom: async (k) => tree().expansion(k),
			getClusterChildren: async (k) => tree().children(k),
			getClusterLeaves: async (k, limit, offset) => tree().leaves(k, limit, offset),
			setCoordinates: (c) => (move(c), me),
			updateImage: ({ url, coordinates }) => {
				const { im } = frame();
				if (im instanceof HTMLImageElement) im.src = url;
				move(coordinates);
				return me;
			},
			getCanvas: () => frame().im as HTMLCanvasElement,
			getVideo: () => frame().im as HTMLVideoElement,
			play: () => {
				const f = frame();
				f.playing = true;
				if (f.im instanceof HTMLVideoElement) void f.im.play().catch(() => {});
				this.globe!.repaint();
			},
			pause: () => {
				const f = frame();
				f.playing = false;
				if (f.im instanceof HTMLVideoElement) f.im.pause();
			},
			setTiles: (tiles) => alter({ tiles, url: undefined }),
			setUrl: (url) => alter({ url, tiles: undefined }),
		};
		return me;
	}
	/** 読んである物の全部（画面の外も） */
	querySourceFeatures(id: string, o: { filter?: unknown } = {}): Feature[] {
		const s = this.layers?.sources.get(id);
		return (s?.shapes ?? [])
			.map((q) => q.feature)
			.filter((f) => !o.filter || matches(o.filter, { zoom: this.getZoom(), feature: f, global: this.layers!.global }));
	}
	private get under(): Base {
		if (!this.base) {
			this.base = new Base(this.globe!, (e) => this.fail(e), {}, location.href, this.desk);
			this.base.global = this.ready.global;
		}
		return this.base;
	}
	/** style に入っている絵の印を、上に描く層でも使えるようにする */
	private stocked(b: Base): void {
		const l = this.ready;
		l.stock = null;
		b.onsprite = (look) => {
			if (this.base !== b) return;
			l.stock = look;
			this.globe?.repaint();
		};
	}
	private drop(id: string): void {
		this.layers!.sources.delete(id);
		this.layers!.frames.remove(id);
	}
	removeSource(id: string): this {
		const used = [...this.ready.list, ...(this.base?.layers ?? [])].find((l) => l.source === id);
		if (used) throw new Error(`Source "${id}" cannot be removed while layer "${used.id}" is using it.`);
		this.specs.delete(id);
		this.drop(id);
		delete this.base?.sources[id];
		return this;
	}
	addLayer(l: (Omit<Layer, "source"> & { source: string | SourceSpec }) | CustomLayer, before?: string): this {
		const { list } = this.ready;
		if (this.getLayer(l.id)) throw new Error(`Layer "${l.id}" already exists on this map.`);
		if ("render" in l) {
			this.customs ??= new Customs(this, this.globe!, this.ready.canvas, (e) => this.fail(e));
			const at = this.customs.list.findIndex((x) => x.id === before);
			this.customs.add(l, at < 0 ? undefined : at);
			return this;
		}
		const under = this.base?.layers.findIndex((x) => x.id === before) ?? -1,
			spec = typeof l.source === "string" ? this.base?.sources[l.source] : l.source,
			heat = (l.type as string) === "heatmap";
		// ヒートマップは、地面に敷く側が描く
		if (heat && typeof l.source === "string" && this.specs.has(l.source))
			this.under.sources[l.source] ??= { ...this.specs.get(l.source)!, cluster: undefined };
		if (
			heat ||
			(l.type as string) === "background" ||
			(spec &&
				!(typeof l.source === "string" && this.specs.has(l.source)) &&
				!FRAMED.includes(spec.type) &&
				(laid(spec) || typeof l.source === "string"))
		) {
			if (typeof l.source === "object") this.addSource(l.id, l.source);
			const base = this.under;
			if (heat && typeof l.source === "object") base.sources[l.id] ??= this.specs.get(l.id)!;
			if (before && under < 0 && !list.some((x) => x.id === before))
				throw new Error(`Cannot add layer "${l.id}" before non-existing layer "${before}".`);
			base.layers.splice(
				under < 0 ? base.layers.length : under,
				0,
				own({ ...l, source: typeof l.source === "object" ? l.id : l.source } as Layer),
			);
			void base.change();
			return this;
		}
		if (l.type !== "raster" && !KINDS.includes(l.type))
			throw new Error(`Layer "${l.id}": the type "${l.type}" is not supported here. Use one of ${KINDS.join(", ")}.`);
		let { source } = l;
		if (typeof source !== "string") {
			this.addSource(l.id, source);
			source = l.id;
		}
		if (!this.specs.has(source)) throw new Error(`Source "${source}" not found.`);
		// 敷いた style の層より下を頼まれた時は、上に描く物の一番下へ（敷いた物の下には描けない）
		const at = under >= 0 ? 0 : before ? list.findIndex((x) => x.id === before) : list.length;
		if (at < 0) throw new Error(`Cannot add layer "${l.id}" before non-existing layer "${before}".`);
		this.ready.check(l as Layer);
		list.splice(at, 0, { ...l, source, paint: { ...l.paint }, layout: { ...l.layout } });
		this.globe!.repaint();
		return this;
	}
	private customs: Customs | null = null;
	private layer(id: string): Layer {
		const under = this.base?.layers.find((x) => x.id === id);
		if (under) {
			void this.base!.change();
			return under;
		}
		const l = this.ready.list.find((x) => x.id === id);
		if (!l) throw new Error(`The layer '${id}' does not exist in the map's style.`);
		this.ready.retry(id);
		return l;
	}
	getLayer(id: string): Layer | undefined {
		return (this.layers?.list.find((l) => l.id === id) ??
			this.base?.layers.find((l) => l.id === id) ??
			this.customs?.list.find((l) => l.id === id)) as Layer | undefined;
	}
	removeLayer(id: string): this {
		const mine = this.customs?.list.find((l) => l.id === id);
		if (mine) {
			this.customs!.remove(mine);
			return this;
		}
		const l = this.layer(id);
		this.ready.list = this.ready.list.filter((x) => x !== l);
		if (this.base) this.base.doc.layers = this.base.layers.filter((x) => x !== l);
		return this;
	}
	moveLayer(id: string, before?: string): this {
		const l = this.layer(id),
			under = this.base?.layers.includes(l);
		this.removeLayer(id);
		const list = under ? this.base!.layers : this.ready.list,
			at = before ? list.findIndex((x) => x.id === before) : -1;
		list.splice(at < 0 ? list.length : at, 0, l);
		return this;
	}
	setPaintProperty(id: string, k: string, v: unknown): this {
		this.layer(id).paint![k] = v;
		return this;
	}
	getPaintProperty(id: string, k: string): unknown {
		return this.getLayer(id)?.paint?.[k];
	}
	setLayoutProperty(id: string, k: string, v: unknown): this {
		this.layer(id).layout![k] = v;
		return this;
	}
	getLayoutProperty(id: string, k: string): unknown {
		return this.getLayer(id)?.layout?.[k];
	}
	setFilter(id: string, f?: unknown): this {
		this.layer(id).filter = f;
		return this;
	}
	getFilter(id: string): unknown {
		return this.getLayer(id)?.filter;
	}
	setLayerZoomRange(id: string, min: number, max: number): this {
		Object.assign(this.layer(id), { minzoom: min, maxzoom: max });
		return this;
	}
	setFeatureState(f: { source: string; id: string | number }, state: Record<string, unknown>): this {
		const s = this.ready.sources.get(f.source);
		if (!s) throw new Error(`The source '${f.source}' does not exist in the map's style.`);
		s.states.set(f.id, { ...s.states.get(f.id), ...state });
		s.version++;
		this.globe!.repaint();
		return this;
	}
	getFeatureState(f: { source: string; id: string | number }): Record<string, unknown> {
		return { ...this.ready.sources.get(f.source)?.states.get(f.id) };
	}
	removeFeatureState(f: { source: string; id?: string | number }): this {
		const s = this.ready.sources.get(f.source);
		if (f.id === undefined) s?.states.clear();
		else s?.states.delete(f.id);
		if (s) s.version++;
		this.globe!.repaint();
		return this;
	}
	/** symbol の icon-image が使う絵。pixelRatio＝CSS 1 px に何画素 */
	addImage(id: string, image: MapImage, o: ImageOptions = {}): this {
		const { pixelRatio = 1, stretchX, stretchY, content } = o;
		const { images } = this.ready;
		if (images.has(id)) throw new Error(`An image named "${id}" already exists.`);
		let source: CanvasImageSource, w: number, h: number;
		if ("render" in image || "onAdd" in image) {
			images.set(id, sketch(this, id, image as StyleImage, pixelRatio));
			this.globe!.repaint();
			return this;
		}
		if ("data" in image) {
			const c = new OffscreenCanvas((w = image.width), (h = image.height));
			c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(image.data), w, h), 0, 0);
			source = c;
		} else {
			source = image;
			w = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
			h = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
		}
		const own = (l?: [number, number][]): [number, number][] => (l ?? []).map(([a, b]) => [a / pixelRatio, b / pixelRatio]);
		images.set(id, {
			source,
			wide: w / pixelRatio,
			tall: h / pixelRatio,
			...((stretchX || stretchY || content) && {
				stretch: {
					x: own(stretchX),
					y: own(stretchY),
					content: (content ?? [0, 0, w, h]).map((v) => v / pixelRatio) as [number, number, number, number],
				},
			}),
		});
		this.globe!.repaint();
		return this;
	}
	/** 絵を読む（addImage に渡す） */
	async loadImage(url: string): Promise<{ data: ImageBitmap }> {
		const r = await fetch(url);
		if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
		return { data: await createImageBitmap(await r.blob()) };
	}
	updateImage(id: string, image: MapImage): this {
		const was = this.ready.images.get(id);
		if (!was) throw new Error(`The map has no image with id "${id}".`);
		const wide = "naturalWidth" in image ? image.naturalWidth : image.width;
		this.ready.images.delete(id);
		return this.addImage(id, image, { pixelRatio: wide / was.wide });
	}
	hasImage(id: string): boolean {
		return !!this.layers?.images.has(id);
	}
	removeImage(id: string): this {
		this.ready.images.delete(id);
		this.globe!.repaint();
		return this;
	}
	listImages(): string[] {
		return [...this.ready.images.keys()];
	}
	/** 描いた層から（下の地図の道や建物は、ここには出ない） */
	queryRenderedFeatures(
		at?: PointLike | [PointLike, PointLike] | { layers?: string[]; filter?: unknown },
		o: { layers?: string[]; filter?: unknown } = {},
	): Rendered[] {
		if (at && !Array.isArray(at) && !("x" in at)) {
			o = at;
			at = undefined;
		}
		const p = at as PointLike | [PointLike, PointLike] | undefined;
		return (
			this.layers?.query(
				!p ? undefined : Array.isArray(p) && typeof p[0] === "object" ? [xy(p[0]), xy(p[1] as PointLike)] : xy(p as PointLike),
				o.layers,
				o.filter,
				this.getZoom(),
			) ?? []
		);
	}

	// ───────── 器 ─────────

	addControl(c: IControl, at = c.getDefaultPosition?.() ?? "top-right"): this {
		const el = c.onAdd(this),
			into = this.corners[at];
		// 地図の全面を覆う部品（deck.gl の重ね）は、自分で操作を素通しにしている
		el.style.pointerEvents ||= "auto";
		if (at.startsWith("bottom")) into.prepend(el);
		else into.append(el);
		this.controls.set(c, el);
		return this;
	}
	removeControl(c: IControl): this {
		this.controls.delete(c);
		c.onRemove(this);
		return this;
	}
	hasControl(c: IControl): boolean {
		return this.controls.has(c);
	}
	getContainer(): HTMLElement {
		return this.box;
	}
	getCanvasContainer(): HTMLElement {
		return this.box;
	}
	getCanvas(): HTMLElement {
		return (this.customs?.busy && this.customs.surface) || (this.box.querySelector("canvas") ?? this.box);
	}
	resize(): this {
		return this;
	}
	triggerRepaint(): void {
		this.globe?.repaint();
	}
	remove(): void {
		this.gone = true;
		clearTimeout(this.rest);
		this.abort.abort();
		for (const p of [...this.pins]) p.remove();
		for (const c of [...this.controls.keys()]) this.removeControl(c);
		this.desk.close();
		this.customs?.destroy();
		this.customs = null;
		this.layers?.remove();
		this.layers?.canvas.remove();
		for (const c of Object.values(this.corners)) c.remove();
		this.globe?.destroy();
		this.globe = null;
		this.fire("remove");
		this.hooks = [];
	}
}
