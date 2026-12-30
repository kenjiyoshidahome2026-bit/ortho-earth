// 都市の頁の地図：V2 のデジタルツイン（packages/citytwin の twin.ts）が地図に頼む事を、V3 の MapLibre 風の口と道具（kit/）で受ける薄いつなぎ。
// 違いは 2 つ：寄りの数え方（V2 と V3 の z は MapLibre より 1 と少し大きい）と、飛ぶ・収める命令が「着いたら解決する」約束を返すこと。
import type { Layer, MapEvent, SourceSpec } from "../../maplibre/index.ts";
import { Map as Ground, LngLat, Marker, Popup } from "../../maplibre/index.ts";
import { fromGlobeZoom, toGlobeZoom } from "../../maplibre/geo.ts";
import { compose } from "../../data/pictures.ts";
import { showCredit, showScale } from "../../app/hud.ts";
import { sayIn } from "../../kit/say.ts";
import { Drape } from "../../kit/drape.ts";
import { addShade, paintShade, solstice, viewshed } from "../../kit/field.ts";
import type { Painted } from "../../kit/field.ts";
import { measure } from "../../kit/measure.ts";
import { profile } from "../../kit/profile.ts";
import { fieldOf, offset } from "../../kit/surface.ts";
import { walk } from "../../kit/walk.ts";
import type { Words } from "../../kit/words.ts";
import { DEFAULT, buildHash, folder, make, parseHash } from "../../part/index.ts";
import type { Globe } from "../../part/index.ts";
import { metersPerPixel } from "../../src/camera.ts";
import type { Mercator } from "../../src/mercator.ts";

export { Marker, Popup };
export type LonLat = [number, number];
export type Box = [number, number, number, number];
export interface Feature {
	type: "Feature";
	geometry: { type: string; coordinates: unknown } | null;
	properties: Record<string, any>;
}
export interface Shot {
	center: LonLat;
	zoom: number;
	pitch?: number;
	bearing?: number;
}
export interface LayerEvent {
	point: { x: number; y: number };
	lngLat: LonLat | null;
	features?: Feature[];
	originalEvent?: Event;
}
type Pad = { top: number; right: number; bottom: number; left: number };
/** 出典は HTML（リンク）で受ける。書くのはこの頁だけで、外の字は入らない */
type Source = SourceSpec & { attribution?: string };
type Spec = { id: string; source: string; type: string; minzoom?: number; maxzoom?: number; [k: string]: unknown };
type Tool = { destroy(): void };

const Q = new URLSearchParams(location.search);
export class CityMap {
	readonly mapEl: HTMLElement;
	readonly globe: Globe;
	readonly ground: Ground;
	/** 道具の言葉（kit.json） */
	readonly t: Words;
	/** 視点（#）の付いた URL で開いたか */
	readonly linked: boolean;
	/** V2 の z − MapLibre の z（この街の緯度で） */
	private readonly gap: number;
	private readonly credits = new Set<string>();
	private readonly credit = make("div", { id: "credit" });
	private tool: Tool | null = null;
	private readonly drapes = new Map<string, Drape>();
	private readonly hazards = new Map<string, { m: Mercator; opacity: number }>();
	private constructor(el: HTMLElement, ground: Ground, lat: number, t: Words, linked: boolean) {
		this.linked = linked;
		this.mapEl = el;
		this.ground = ground;
		this.globe = ground.globe!;
		this.t = t;
		this.gap = toGlobeZoom(0, lat);
		const scale = make("div", { id: "scale" }),
			drawScale = (): void => showScale(scale, metersPerPixel(this.getZoom()), this.getZoom());
		document.body.append(scale, this.credit);
		this.on("move", drawScale);
		for (const type of ["pointerdown", "wheel"]) el.addEventListener(type, () => void this.easing++, { capture: true, passive: true });
		drawScale();
		this.showCredits();
	}
	/** 地図を開く。view＝V2 の z */
	static async open(el: HTMLElement, view: { lon: number; lat: number; zoom: number }, lang: string, t: Words): Promise<CityMap> {
		const src = Q.get("src"),
			linked = !!location.hash,
			at = { bearing: 0, pitch: 0, ...view, ...parseHash(location.hash) },
			ground = new Ground({
				container: el,
				center: [at.lon, at.lat],
				zoom: fromGlobeZoom(at.zoom, at.lat),
				bearing: at.bearing,
				pitch: at.pitch,
				lang,
				attributionControl: false,
				...(src && { sources: { ...folder(src), world: DEFAULT.world } }),
				/* 画面の無い所での検定 */ present: !Q.has("test"),
			});
		await new Promise<void>((done, fail) => {
			ground.once("load", () => done());
			ground.on("error", (e: { error: Error }) => {
				if (ground.globe) console.warn(e.error);
				else fail(e.error);
			});
		});
		// 視点は、ほかの頁と同じ形で # に残す（ground の hash は MapLibre の z になる）
		const globe = ground.globe!;
		globe.on("idle", (v) => history.replaceState(null, "", buildHash(v, globe.body)));
		addEventListener("hashchange", () => {
			const v = parseHash(location.hash);
			if (v) globe.jumpTo(v);
		});
		return new CityMap(el, ground, view.lat, t, linked);
	}

	// ───────── 視点 ─────────
	getZoom(): number {
		return this.globe.view.zoom;
	}
	getCenter(): LonLat {
		return [this.globe.view.lon, this.globe.view.lat];
	}
	getBearing(): number {
		return this.globe.view.bearing;
	}
	getPitch(): number {
		return this.globe.view.pitch;
	}
	isMoving(): boolean {
		return this.ground.isMoving();
	}
	/** 画面に見えている範囲（西・南・東・北） */
	getBounds(): Box {
		const b = this.ground.getBounds();
		return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
	}
	/** ゆっくり動かしている間の番号（新しく動かすか、手が触れたら替わる） */
	private easing = 0;
	flyTo({ center, ...o }: Partial<Shot>): Promise<void> {
		this.easing++;
		return this.globe.flyTo({ ...(center && { lon: center[0], lat: center[1] }), ...o });
	}
	/** ms かけて、まっすぐ動かす。手が触れたら、そこで終わる */
	easeTo({ center, duration = 400, ...o }: Partial<Shot> & { duration?: number }): Promise<void> {
		const me = ++this.easing,
			a = this.globe.view,
			b = { ...a, ...(center && { lon: center[0], lat: center[1] }), ...o },
			turn = ((b.bearing - a.bearing + 540) % 360) - 180,
			t0 = performance.now();
		return new Promise((done) => {
			const step = (now: number): void => {
				if (me !== this.easing) return done();
				const p = Math.min(1, Math.max(0, now - t0) / duration),
					k = p * p * (3 - 2 * p),
					mix = (u: number, v: number): number => u + (v - u) * k;
				this.globe.jumpTo({
					lon: mix(a.lon, b.lon),
					lat: mix(a.lat, b.lat),
					zoom: mix(a.zoom, b.zoom),
					pitch: mix(a.pitch, b.pitch),
					bearing: a.bearing + turn * k,
				});
				if (p < 1) requestAnimationFrame(step);
				else done();
			};
			requestAnimationFrame(step);
		});
	}
	private frame(box: Box, o: { padding: Pad; maxZoom?: number }): { center: LonLat; zoom: number } {
		const c = this.ground.cameraForBounds(box, { padding: o.padding, maxZoom: o.maxZoom && o.maxZoom - this.gap }),
			{ lng, lat } = LngLat.convert(c.center);
		return { center: [lng, lat], zoom: toGlobeZoom(c.zoom, lat) };
	}
	cameraForBounds(box: Box, o: { padding: Pad; maxZoom?: number }): { zoom: number } {
		return this.frame(box, o);
	}
	fitBounds(box: Box, o: { pitch: number; bearing: number; padding: Pad; maxZoom?: number }): Promise<void> {
		return this.flyTo({ ...this.frame(box, o), pitch: o.pitch, bearing: o.bearing });
	}
	project(p: LonLat): { x: number; y: number } {
		return this.ground.project(p);
	}
	unproject(p: [number, number]): LonLat | null {
		const at = this.ground.unproject(p);
		return at && [at.lng, at.lat];
	}
	/** 地面の標高 m（画面の外でも読む） */
	async getHeight(lon: number, lat: number): Promise<number> {
		return (await this.globe.elevations([[lon, lat]], 10))[0];
	}

	// ───────── 源と層 ─────────
	/** 式の中の z を、V2 の数え方に直す */
	private zoomed(v: unknown): unknown {
		if (Array.isArray(v)) return v.length === 1 && v[0] === "zoom" ? ["+", ["zoom"], this.gap] : v.map((x) => this.zoomed(x));
		if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.zoomed(x)]));
		return v;
	}
	addSource(id: string, { attribution, ...s }: Source): void {
		this.ground.addSource(id, s as SourceSpec);
		if (attribution) this.cite(attribution);
	}
	setData(id: string, data: unknown): void {
		this.ground.getSource(id)?.setData(data);
	}
	addLayer(l: Spec): void {
		const { minzoom, maxzoom, paint, layout, filter, ...rest } = l;
		this.ground.addLayer({
			...rest,
			...(minzoom !== undefined && { minzoom: minzoom - this.gap }),
			...(maxzoom !== undefined && { maxzoom: maxzoom - this.gap }),
			...(filter ? { filter: this.zoomed(filter) } : {}),
			paint: this.zoomed(paint ?? {}),
			layout: this.zoomed(layout ?? {}),
		} as Layer & { source: string });
	}
	show(id: string, on: boolean): void {
		this.ground.setLayoutProperty(id, "visibility", on ? "visible" : "none");
	}
	setFilter(id: string, f: unknown): void {
		this.ground.setFilter(id, this.zoomed(f));
	}
	queryRenderedFeatures(p: [number, number]): { layer: { id: string }; properties: Record<string, any> }[] {
		return this.ground.queryRenderedFeatures(p) as never;
	}
	on(type: string, fn: (e: LayerEvent) => void): void;
	on(type: string, layer: string, fn: (e: LayerEvent) => void): void;
	on(type: string, a: string | ((e: LayerEvent) => void), b?: (e: LayerEvent) => void): void {
		const tell =
			(fn: (e: LayerEvent) => void) =>
			(e: MapEvent): void =>
				fn({
					point: e.point ?? { x: 0, y: 0 },
					lngLat: e.lngLat ? [e.lngLat.lng, e.lngLat.lat] : null,
					features: e.features as Feature[] | undefined,
					originalEvent: e.originalEvent,
				});
		if (typeof a === "string") this.ground.on(type, a, tell(b!));
		else this.ground.on(type, tell(a));
	}

	// ───────── 地図の見え方 ─────────
	cite(html: string): void {
		if (this.credits.has(html)) return;
		this.credits.add(html);
		this.showCredits();
	}
	/** いつも出すのは 1 行の銘だけ。足した出典は、押すと開く全文の並びに続ける */
	private showCredits(): void {
		showCredit(this.credit, this.globe.attribution, sayIn(document.documentElement.lang));
		const end = this.credit.querySelector("#sources br")!;
		for (const innerHTML of this.credits) end.before(" · ", make("span", { innerHTML }));
	}
	/** 建物を立てるか */
	setBuildings(on: boolean): void {
		if (this.globe.buildings !== on) this.globe.setBuildings(on);
	}
	/** その時刻の日差しと建物の影。null＝やめる */
	setShadows(time: Date | null): void {
		this.globe.setLight(!!time);
		this.globe.setTime(time && +time);
	}
	/** 真ん中から size m 四方だけを残す。null＝やめる */
	setClip(size: number | null): void {
		const h = (size ?? 0) / 2,
			at = this.getCenter();
		this.globe.setCut(
			size === null
				? null
				: {
						polygon: [
							[-h, -h],
							[h, -h],
							[h, h],
							[-h, h],
						].map(([x, y]) => offset(at, x, y)),
					},
		);
	}

	// ───────── 重ねるハザードマップ ─────────
	setHazard(id: string, o: { url: string; maxZoom: number; name: string; credit: string; opacity: number } | null): void {
		if (o)
			this.hazards.set(id, {
				m: {
					name: o.name,
					type: "image",
					url: o.url,
					minZoom: 2,
					maxZoom: o.maxZoom,
					bounds: [122, 20, 154, 46],
					credit: o.credit,
				} as Mercator,
				opacity: o.opacity,
			});
		else this.hazards.delete(id);
		this.lay();
	}
	setHazardOpacity(opacity: number): void {
		for (const h of this.hazards.values()) h.opacity = opacity;
		this.lay();
	}
	private asked = false;
	private lay(): void {
		if (this.asked) return;
		this.asked = true;
		queueMicrotask(() => {
			this.asked = false;
			this.globe.setMercator(compose([...this.hazards.values()].map((h) => ({ ...h, visible: true }))));
			this.showCredits();
		});
	}

	// ───────── 解析 ─────────
	private async drape(id: string, half: number, paint: (size: number) => Promise<Painted>, size: number, at: LonLat): Promise<void> {
		const p = await paint(size);
		this.undrape(id);
		const d = new Drape(this.globe, at, half, size, p);
		this.drapes.set(id, d);
		await d.ready;
	}
	undrape(id: string): void {
		this.drapes.get(id)?.destroy();
		this.drapes.delete(id);
	}
	/** 真ん中の人の目から見える範囲。戻り値＝見える割合 */
	async viewshed(radius: number, eye: number): Promise<number> {
		const at = this.getCenter(),
			half = radius * 1.02;
		let share = 0;
		this.undrape("sun");
		await this.drape(
			"view",
			half,
			async (size) => {
				const v = viewshed(await fieldOf(this.globe, at, half, size), eye, radius);
				share = v.share;
				return v;
			},
			Math.min(2048, Math.ceil(2 * half)),
			at,
		);
		return share;
	}
	/** 冬至の 8〜16 時に影になる時間。戻り値＝いちばん長い時間 */
	async sunMap(): Promise<number> {
		const at = this.getCenter(),
			STEP = 0.25,
			inner = Math.min(1000, (Math.max(this.mapEl.clientWidth, this.mapEl.clientHeight) / 2) * metersPerPixel(this.getZoom())),
			half = inner + 300;
		let most = 0;
		this.undrape("view");
		await this.drape(
			"sun",
			half,
			async (size) => {
				const f = await fieldOf(this.globe, at, half, size),
					count = new Uint16Array(size * size);
				for (const s of solstice(at[1], STEP)) {
					addShade(f, 0, s, count);
					await new Promise((r) => setTimeout(r));
				}
				const p = paintShade(f, count, STEP, 0, inner);
				most = p.most;
				return p;
			},
			Math.min(2048, Math.ceil(2 * half)),
			at,
		);
		return most;
	}
	/** 歩く・測る・断面。1 つずつ使う（もう一度押すと閉じる） */
	private using = "";
	use(name: "walk" | "measure" | "profile", say: (text: string) => void): void {
		const again = this.using === name;
		this.tool?.destroy();
		this.tool = null;
		this.using = "";
		if (again) return;
		const close = (): void => {
			this.tool?.destroy();
			this.tool = null;
			this.using = "";
		};
		this.using = name;
		this.tool =
			name === "walk"
				? walk(this.globe, this.mapEl, this.t, close, this.getCenter())
				: (name === "measure" ? measure : profile)(this.globe, this.mapEl, this.t, say, close);
	}
	/** 手元に付いて来る札。null＝消す */
	readonly tip = ((): ((html: string | null) => void) => {
		const el = make("div", { id: "tip", hidden: true });
		document.body.append(el);
		addEventListener("pointermove", (e) => {
			el.style.left = `${Math.min(e.clientX + 14, innerWidth - 200)}px`;
			el.style.top = `${e.clientY + 14}px`;
		});
		return (html) => {
			el.hidden = !html;
			el.innerHTML = html ?? "";
		};
	})();
}
