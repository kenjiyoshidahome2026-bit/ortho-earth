// MapLibre GL JS の形をした口。地図そのものは v3 が描き、その上に GeoJSON の層・目印・吹き出しを足せる。
import { createGlobe } from "../src/globe.ts";
import type { Globe, Sources, View } from "../src/globe.ts";
import { LngLat, LngLatBounds, fit, fromGlobeZoom, toGlobeZoom } from "./geo.ts";
import type { BoundsLike, LngLatLike } from "./geo.ts";
import { Base, laid, own, readStyle } from "./base.ts";
import type { StyleDoc } from "./base.ts";
import { KINDS, Layers } from "./layers.ts";
import type { Layer, Rendered } from "./layers.ts";
import type { Marker, Popup } from "./marker.ts";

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
	fitBoundsOptions?: { padding?: number; maxZoom?: number };
	maxPitch?: number;
	pixelRatio?: number;
	/** MapLibre の style（URL か物）。無い時と、GeoJSON の源だけの時は、下に V3 の地図を描く */ style?: string | StyleDoc;
	/** v3 のデータの源と地名の言語 */ sources?: Sources;
	lang?: string;
	/** false＝画面に出さない（検定） */ present?: boolean;
}
export type MapImage =
	HTMLCanvasElement | OffscreenCanvas | HTMLImageElement | ImageBitmap | { width: number; height: number; data: ArrayLike<number> };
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
}
export interface IControl {
	onAdd(map: Map): HTMLElement;
	onRemove(map: Map): void;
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
const POINTER = ["click", "dblclick", "mousedown", "mouseup", "mousemove", "contextmenu"] as const;
const xy = (p: PointLike): [number, number] => (Array.isArray(p) ? p : [p.x, p.y]);
const quiet = (v: MoveOptions): boolean => v.animate === false || v.duration === 0;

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
		void this.start(o);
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
			});
			if (this.gone) {
				globe.destroy();
				return;
			}
			this.globe = globe;
			if (this.pending) globe.jumpTo(this.pending);
			this.before = globe.view;
			const layers = (this.layers = new Layers(globe, (e) => this.fail(e)));
			this.box.querySelectorAll(":scope > canvas").item(1).after(layers.canvas);
			const credit = document.createElement("div");
			credit.className = "maplibregl-ctrl maplibregl-ctrl-attrib";
			credit.style.cssText =
				"pointer-events:auto;font:11px/1.5 system-ui,sans-serif;background:rgba(255,255,255,.75);color:#222;padding:0 6px;border-radius:3px;max-width:60ch";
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
			this.corners["bottom-right"].append(credit);
			show();
			globe.on("body", show);
			globe.on("frame", () => this.frame());
			globe.on("move", () => this.moving());
			globe.on("idle", () => this.fire("idle"));
			globe.on("error", (e) => this.fail(new Error(e)));
			this.listen();
			if (o.style) await this.dress(o.style, !o.center && !o.bounds, o.zoom === undefined).catch((e) => this.fail(e));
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
	private async dress(style: string | StyleDoc, look = false, near = false): Promise<void> {
		const mine = ++this.turn,
			{ doc, url } = await readStyle(style);
		if (this.gone || mine !== this.turn) return;
		const { sources = {}, layers = [] } = doc;
		if (look && doc.center)
			this.jumpTo({ center: doc.center, ...(near && { zoom: doc.zoom }), bearing: doc.bearing, pitch: doc.pitch });
		if (typeof style === "string" || Object.values(sources).some(laid) || layers.some((l) => (l.type as string) === "background")) {
			// 住所の style は、丸ごと敷く。物の style の GeoJSON は、後から書き換えられるように、上の層の側へ
			const top = (id?: string): boolean => typeof style !== "string" && sources[id ?? ""]?.type === "geojson";
			this.base = new Base(
				this.globe!,
				(e) => this.fail(e),
				{
					...doc,
					sources: Object.fromEntries(Object.entries(sources).filter(([id]) => !top(id))),
					layers: layers.filter((l) => !top(l.source)),
				},
				url,
			);
			for (const [id, s] of Object.entries(sources)) if (top(id)) this.addSource(id, s);
			for (const l of layers) if (top(l.source)) this.addLayer(l);
			await this.base.change();
			return;
		}
		for (const [id, s] of Object.entries(sources)) this.addSource(id, s);
		for (const l of layers) this.addLayer(l);
	}
	/** 地図を着せ替える。足した源と層は無くなる */
	setStyle(style: string | StyleDoc | null): this {
		const l = this.ready;
		l.list = [];
		for (const id of this.specs.keys()) l.sources.delete(id);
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
		if (style) void this.dress(style).then(done, (e) => this.fail(e));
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
	private fail(error: Error): void {
		if (this.hooks.some((h) => h.type === "error")) this.fire("error", { error });
		else console.error(error);
	}
	private get ready(): Layers {
		if (!this.layers) throw new Error("Style is not done loading");
		return this.layers;
	}
	private frame(): void {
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
	private listen(): void {
		let from: { x: number; y: number } | null = null;
		const el = this.box,
			o = { signal: this.abort.signal };
		const make = (type: string, ev: MouseEvent): MapEvent | null => {
			const r = el.getBoundingClientRect(),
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
						ev.preventDefault();
					},
				}
			);
		};
		el.addEventListener(
			"pointerdown",
			(e) => {
				from = { x: e.clientX, y: e.clientY };
			},
			{ ...o, capture: true },
		);
		for (const type of POINTER)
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
					const e = make(type, ev);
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
	cameraForBounds(b: BoundsLike, o: { padding?: number; maxZoom?: number } = {}): { center: LngLat; zoom: number; bearing: number } {
		return { ...fit(LngLatBounds.convert(b), this.box.clientWidth, this.box.clientHeight, o.padding, o.maxZoom), bearing: 0 };
	}
	fitBounds(b: BoundsLike, o: MoveOptions & { padding?: number; maxZoom?: number } = {}): this {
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
	private flat = false;
	private turned: Promise<void> = Promise.resolve();
	/** 球（globe）か、平らな世界地図（equalEarth）。V3 にメルカトルの図法は無いので、mercator は球のまま */
	setProjection(p: { type: string } | string | null): this {
		const type = (typeof p === "string" ? p : p?.type) ?? "globe";
		if (type !== "globe" && type !== "equalEarth") this.lacks(`projection "${type}" (the globe is drawn)`);
		// 続けて頼まれても、頼まれた順に替える
		const flat = (this.flat = type === "equalEarth");
		this.turned = this.turned.then(() => (this.gone ? undefined : this.globe?.setFlat(flat)));
		this.fire("projectiontransition");
		return this;
	}
	getProjection(): { type: string } {
		return { type: this.flat ? "equalEarth" : "globe" };
	}
	private relief: { source?: string; exaggeration?: number } | null = null;
	/** 地形はいつも実の高さで立っている。高さの強調と、別の標高の源は、この口からは効かない */
	setTerrain(t: { source?: string; exaggeration?: number } | null): this {
		this.relief = t;
		if (!t || (t.exaggeration ?? 1) !== 1) this.lacks("setTerrain (the terrain always stands at its true height)");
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
		if (laid(s)) {
			if (!["vector", "raster", "raster-dem"].includes(s.type))
				throw new Error(`Source "${id}": the type "${s.type}" is not supported here. Use geojson, vector, raster or raster-dem.`);
			(this.base ??= new Base(this.globe!, (e) => this.fail(e), {})).sources[id] = s;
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
			this.ready.load(id, d, s.promoteId);
			this.fire("sourcedata");
		};
		if (typeof data !== "string") {
			if (data) put(data);
			return;
		}
		fetch(data)
			.then((r) => {
				if (!r.ok) throw new Error(`HTTP ${r.status} for ${data}`);
				return r.json();
			})
			.then(put)
			.catch((e) => this.fail(new Error(`source ${id}: ${e.message}`)));
	}
	getSource(id: string): GeoJSONSource | undefined {
		const under = this.base?.sources[id],
			s = this.specs.get(id);
		if (under) {
			const me: GeoJSONSource = {
				type: under.type,
				id,
				setData: (d) => {
					under.data = d;
					void this.base?.change();
					return me;
				},
				getData: async () => under.data,
			};
			return me;
		}
		if (!s) return undefined;
		const me: GeoJSONSource = {
			type: "geojson",
			id,
			setData: (d) => {
				this.fill(id, s, d);
				return me;
			},
			getData: async () => this.ready.sources.get(id)!.data,
		};
		return me;
	}
	removeSource(id: string): this {
		const used = [...this.ready.list, ...(this.base?.layers ?? [])].find((l) => l.source === id);
		if (used) throw new Error(`Source "${id}" cannot be removed while layer "${used.id}" is using it.`);
		this.specs.delete(id);
		this.ready.sources.delete(id);
		delete this.base?.sources[id];
		return this;
	}
	addLayer(l: Omit<Layer, "source"> & { source: string | SourceSpec }, before?: string): this {
		const { list } = this.ready;
		if (this.getLayer(l.id)) throw new Error(`Layer "${l.id}" already exists on this map.`);
		const under = this.base?.layers.findIndex((x) => x.id === before) ?? -1,
			spec = typeof l.source === "string" ? this.base?.sources[l.source] : l.source;
		if (
			(l.type as string) === "background" ||
			(spec && spec !== this.specs.get(l.id) && (laid(spec) || typeof l.source === "string"))
		) {
			if (typeof l.source === "object") this.addSource(l.id, l.source);
			this.base ??= new Base(this.globe!, (e) => this.fail(e), {});
			if (before && under < 0 && !list.some((x) => x.id === before))
				throw new Error(`Cannot add layer "${l.id}" before non-existing layer "${before}".`);
			this.base.layers.splice(
				under < 0 ? this.base.layers.length : under,
				0,
				own({ ...l, source: typeof l.source === "object" ? l.id : l.source } as Layer),
			);
			void this.base.change();
			return this;
		}
		if (!KINDS.includes(l.type))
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
		list.splice(at, 0, { ...l, source, paint: { ...l.paint }, layout: { ...l.layout } });
		this.globe!.repaint();
		return this;
	}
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
		return this.layers?.list.find((l) => l.id === id) ?? this.base?.layers.find((l) => l.id === id);
	}
	removeLayer(id: string): this {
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
	addImage(id: string, image: MapImage, { pixelRatio = 1 }: { pixelRatio?: number } = {}): this {
		const { images } = this.ready;
		if (images.has(id)) throw new Error(`An image named "${id}" already exists.`);
		let source: CanvasImageSource, w: number, h: number;
		if ("data" in image) {
			const c = new OffscreenCanvas((w = image.width), (h = image.height));
			c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(image.data), w, h), 0, 0);
			source = c;
		} else {
			source = image;
			w = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
			h = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
		}
		images.set(id, { source, wide: w / pixelRatio, tall: h / pixelRatio });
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

	addControl(c: IControl, at = "top-right"): this {
		const el = c.onAdd(this),
			into = this.corners[at];
		el.style.pointerEvents = "auto";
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
		return this.box.querySelector("canvas") ?? this.box;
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
		this.layers?.remove();
		this.layers?.canvas.remove();
		for (const c of Object.values(this.corners)) c.remove();
		this.globe?.destroy();
		this.globe = null;
		this.fire("remove");
		this.hooks = [];
	}
}
