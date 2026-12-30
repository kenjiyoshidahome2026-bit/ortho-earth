// @ortho-earth/cesium の下に敷く地図（createGlobe）を V3 で作る。中身は maplibre/ の Map に、Cesium の側が呼ぶ口を足した物。
// V3 に無い口は置かない：向こうは「在れば呼ぶ」書き方なので、その見た目だけが省かれる。
import { addProtocol, Map as Base } from "../maplibre/index.ts";
import type { LngLatLike, MapOptions, ProtocolHandler, SourceSpec, StyleDoc } from "../maplibre/index.ts";
import type { Globe, Sources } from "../src/globe.ts";
import { rayAt } from "../src/camera.ts";
import { CUT_PARTS, CUT_PLANES, CUT_POINTS } from "../src/cut.ts";
import type { Cut } from "../src/cut.ts";
import { along, ecef, len, sub, toLonLat, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { Shelf, place } from "./solids.ts";
import type { ModelHandle, Stance } from "./solids.ts";
import type { Fleet, TilesHandle, TilesOptions } from "./tiles.ts";
import { Sparks } from "./sparks.ts";
import type { Stage, Stages } from "./stages.ts";
import { Strokes } from "./strokes.ts";

/** 注視点（楕円体からの高さ height）と、そこからの距離・向き。pitch＝真下が 0 */
export interface GlobeCamera {
	lng: number;
	lat: number;
	height: number;
	distance: number;
	heading: number;
	pitch: number;
	roll: number;
}
export interface HostOptions {
	target: HTMLElement;
	style?: StyleDoc;
	/** Cesium の頁が選んだ、下地の解像度（起きる時に読む） */ pixelRatio?: number;
	maxPitch?: number;
	/** false＝画面に出さない（検定） */ present?: boolean;
	sources?: Sources;
	[key: string]: unknown;
}
/** V3 の地図は何も読まず、平らな楕円体から始める（地面の絵と標高は、Cesium の頁が選ぶ） */
const BARE: Sources = { map: [], plain: "rgb(0,0,128)", dem: null, places: null, buildings: [] };
/** 絵の層の、V3 が読まない指定 */
const OURS = /^raster-(split|sse|color-to-alpha|cutout)$/;
/** Cesium の globe.baseColor の始めの色。起きてすぐ塗り替えると、全部のタイルを 2 度作る */
const OCEAN = { "background-color": "rgb(0,0,128)" };
const DEM = "__cs-dem";
/** 線が当たった所 */
export interface Hit {
	lng: number;
	lat: number;
	height: number;
	distance: number;
	source: string;
	id: string;
}
interface Clip {
	/** 輪の列（縦の筒で切る） */ polygon?: [number, number][][];
	inverse?: boolean;
	/** 面の列（地球の中心からの座標） */ ecef?: [number, number, number, number][];
	targets?: string[];
	edge?: false | { width: number; color: V3 };
}
class Clock {
	private of: () => Globe;
	constructor(of: () => Globe) {
		this.of = of;
	}
	get time(): number {
		return this.of().time;
	}
	setTime(ms: number): void {
		this.of().setTime(ms);
	}
	/** V3 は、動きを刻まない */ setStep(): void {}
}
export class Host extends Base {
	private core!: Globe;
	private shelf = new Shelf();
	private strokes = new Set<Strokes>();
	private sparks = new Set<Sparks>();
	private slots = new globalThis.Map<string, ModelHandle>();
	private degrees: number | null = null;
	private ground: SourceSpec | null = null;
	private stretch = 1;
	private stop = new AbortController();
	readonly clock = new Clock(() => this.core);
	/** @internal 読み終えた後に 1 度 */
	wake(): void {
		this.core = this.globe!;
		this.core.setTime(this.core.time); // 時計は Cesium の頁が進める
		this.core.on("idle", () => (this.still = true));
		this.core.on("move", () => (this.still = false));
	}
	addProtocol(name: string, fn: ProtocolHandler): void {
		addProtocol(name, fn);
	}

	// ───────── 視点 ─────────

	getCamera(): GlobeCamera {
		const { lon: lng, lat, height, distance, bearing: heading, pitch, roll } = this.core.gaze;
		return { lng, lat, height, distance, heading: (heading + 360) % 360, pitch, roll };
	}
	setCamera(c: GlobeCamera): void {
		this.core.look({
			lon: c.lng,
			lat: c.lat,
			height: c.height,
			distance: c.distance,
			bearing: c.heading,
			pitch: c.pitch,
			roll: c.roll,
			fov: this.degrees ?? this.core.gaze.fov,
		});
	}
	setVerticalFieldOfView(deg: number): this {
		this.degrees = deg;
		this.core.look({ ...this.core.gaze, fov: deg });
		return this;
	}
	/** 操作の入り切り。名前は MapLibre と同じ */
	setHandler(name: string, on: boolean): void {
		const h = (this as unknown as Record<string, { enable?(): void; disable?(): void }>)[name];
		if (on) h?.enable?.();
		else h?.disable?.();
	}
	requestDraw(): void {
		this.core.repaint();
	}
	override areTilesLoaded(): boolean {
		return this.still;
	}
	/** 見える物が全部届いている */ private still = false;

	// ───────── 地面 ─────────

	override addSource(id: string, s: SourceSpec): this {
		this.still = false;
		return super.addSource(id, s);
	}
	override setPaintProperty(id: string, k: string, v: unknown): this {
		return OURS.test(k) || this.getPaintProperty(id, k) === v ? this : super.setPaintProperty(id, k, v);
	}
	override addLayer(l: Parameters<Base["addLayer"]>[0], before?: string): this {
		if ("paint" in l && l.paint) l = { ...l, paint: Object.fromEntries(Object.entries(l.paint).filter(([k]) => !OURS.test(k))) };
		return super.addLayer(l, before && this.getLayer(before) ? before : undefined);
	}
	/** source は、源の名でなく中身。戻り値を待つと、地面が立っている */
	override setTerrain(t: { source?: unknown; exaggeration?: number } | null): this {
		const s = (t?.source ?? null) as SourceSpec | null;
		this.ground = s;
		this.stretch = t?.exaggeration ?? 1;
		this.raised = this.raise(s).catch((e: Error) => console.warn(`[cesium] terrain: ${e.message}`));
		return this;
	}
	private raised: Promise<void> = Promise.resolve();
	/** scene.setTerrain(…).catch(…) と書かれるので、失敗を渡す口だけ持つ */
	catch(): this {
		return this;
	}
	private async raise(s: SourceSpec | null): Promise<void> {
		if (s?.type === "quantized-mesh") {
			if (s.ion) throw new Error("terrain of Cesium ion is not read yet");
			super.setTerrain(null);
			return this.core.setRelief({ type: "mesh", url: s.url as string, stretch: this.stretch });
		}
		super.setTerrain(null);
		if (this.getSource(DEM)) this.removeSource(DEM);
		if (!s) return this.core.setRelief(null);
		super.addSource(DEM, s);
		super.setTerrain({ source: DEM, exaggeration: this.stretch });
	}
	override getTerrain(): { source?: string; exaggeration?: number } | null {
		return this.ground && { source: DEM, exaggeration: this.stretch };
	}
	setTerrainExaggeration(k: number): void {
		if (k === this.stretch) return;
		this.stretch = k;
		if (this.ground) this.setTerrain({ source: this.ground, exaggeration: k });
	}
	getTerrainExaggeration(): number {
		return this.stretch;
	}
	override queryTerrainElevation(p: LngLatLike | number, lat?: number): number | null {
		return super.queryTerrainElevation(typeof p === "number" ? [p, lat ?? 0] : p);
	}
	async sampleTerrain(points: [number, number][]): Promise<{ lng: number; lat: number; height: number }[]> {
		await this.raised;
		const h = await this.core.elevations(points, 30);
		return points.map(([lng, lat], i) => ({ lng, lat, height: h[i] }));
	}

	// ───────── 点・線・模型 ─────────

	/** Cesium の側が使うのは czml（点・字・軌跡・線）と sprites（粒）。立体の雲は、まだ描かない */
	overlay({ builtin }: { builtin: string }): Pick<Strokes, "post" | "remove"> | Sparks {
		if (builtin !== "czml") {
			const s = new Sparks(this.core, () => this.say("volumetric cumulus clouds"));
			this.sparks.add(s);
			return s;
		}
		const s = new Strokes(this.core);
		this.strokes.add(s);
		return s;
	}
	readonly gadget = {
		model: async (from: string | File, o: Stance & { slot?: string; name?: string } = {}): Promise<ModelHandle> => {
			const m = await (typeof from === "string" ? this.shelf.read(from) : this.shelf.file(from)),
				h = place(this.core, m, o),
				slot = o.slot ?? "";
			if (this.stop.signal.aborted) {
				h.clear();
				return h;
			}
			this.slots.get(slot)?.clear();
			this.slots.set(slot, h);
			return {
				...h,
				clear: () => {
					if (this.slots.get(slot) === h) this.slots.delete(slot);
					h.clear();
				},
			};
		},
	};
	// ───────── 3D Tiles・I3S ─────────

	private fleet_: Promise<Fleet> | null = null;
	private fleet(): Promise<Fleet> {
		return (this.fleet_ ??= import("./tiles.ts").then(({ Fleet }) => {
			const f = new Fleet(this.core, (what) => this.say(what));
			this.getContainer().addEventListener(
				"pointermove",
				(e) => {
					const { left, top } = this.getContainer().getBoundingClientRect();
					if (!e.buttons) f.peek(e.clientX - left, e.clientY - top);
				},
				{ signal: this.stop.signal, passive: true },
			);
			return f;
		}));
	}
	async add3DTiles(url: string, o: TilesOptions = {}): Promise<TilesHandle> {
		this.still = false;
		return (await this.fleet()).add("3dtiles", url, o);
	}
	async addI3S(url: string, o: TilesOptions = {}): Promise<TilesHandle> {
		this.still = false;
		return (await this.fleet()).add("i3s", url, o);
	}
	/** from から to の向きへ伸ばした線が当たる模型（近い順）。3D Tiles の形は worker に在るので、当てない */
	raycast(from: number[], to: number[], { limit = 1 } = {}): Hit[] {
		const a = ecef(from[0], from[1], from[2] ?? 0);
		return this.struck(a, unit(sub(ecef(to[0], to[1], to[2] ?? 0), a))).slice(0, limit);
	}
	/** 画面の点に見えている模型の、当たった所 */
	pickPosition(x: number, y: number): Hit | null {
		const eye = this.core.eye,
			[hit] = this.struck(eye.pos, rayAt(eye, x, y)),
			g = hit && this.core.unproject(x, y);
		return hit && (!g || len(sub(ecef(...g), eye.pos)) > hit.distance) ? hit : null;
	}
	private struck(from: V3, dir: V3): Hit[] {
		return [...this.slots]
			.map(([id, h]) => ({ id, distance: h.strike(from, dir) }))
			.filter((h) => h.distance < Infinity)
			.sort((a, b) => a.distance - b.distance)
			.map(({ id, distance }) => {
				const [lng, lat, height] = toLonLat(along(from, dir, distance));
				return { lng, lat, height, distance, source: "model", id };
			});
	}

	// ───────── 見た目 ─────────

	private clear?: Promise<{ set(n: number): void }>;
	/** 地面の濃さ（1＝元のまま） */
	setGlobeOpacity(n: number): void {
		if (n >= 1 && !this.clear) return;
		this.clear ??= import("../data/clear.ts").then(({ seeThrough }) => seeThrough(this.core, 0));
		void this.clear.then((c) => c.set(1 - n));
	}
	/** Cesium の既定：地形は模型を隠さない */
	setMeshOverGround(on: boolean): void {
		this.core.setAhead(on);
	}
	setClipping(spec: false | Clip | Clip[]): void {
		const cuts = (spec ? [spec].flat() : []).flatMap((c): Cut[] => {
			const on = { models: !c.targets || c.targets.includes("models"), ground: !c.targets || c.targets.includes("terrain") };
			if (c.ecef) return [{ ...on, planes: c.ecef.slice(0, CUT_PLANES), edge: c.edge || undefined }];
			return (c.polygon ?? []).map((polygon) => ({ ...on, polygon, keep: c.inverse ? "inside" : "outside" }));
		});
		if (
			cuts.some((c) => (c.polygon?.length ?? 0) > CUT_POINTS) ||
			cuts.length > CUT_PARTS ||
			cuts.filter((c) => c.keep === "inside").length > 1
		) {
			this.say("clipping by so many planes or polygons");
			return this.core.setCut(null);
		}
		this.core.setCut(cuts.length ? cuts : null);
	}
	private stages: Promise<Stages> | null = null;
	private chain: Stage[] = [];
	/** scene.postProcessStages の中身（変わったコマだけ呼ばれる） */
	setPostChain(chain: { type: string }[] | null): void {
		if (!chain && !this.stages) return;
		if (chain?.some((s) => s.type === "glsl")) this.say("post-processing stages written in GLSL");
		void import("./stages.ts").then(({ Stages, drawable }) => {
			this.chain = (chain ?? []).filter(drawable);
			this.stages ??= new Promise((ok) =>
				this.core.setFinish((paint) => {
					const s = new Stages(paint, () => this.core.repaint());
					ok(s);
					return s;
				}),
			);
			void this.stages.then((s) => {
				s.set(this.chain);
				this.core.repaint();
			});
		});
	}
	setRenderFx({ ao }: { ao?: boolean }): void {
		if (ao) this.say("ambient occlusion");
	}
	addClassification(): { remove(): void } {
		this.say("classification primitives");
		return { remove: () => {} };
	}
	private said = new Set<string>();
	private say(what: string): void {
		if (this.said.has(what)) return;
		this.said.add(what);
		console.warn(`[cesium] not drawn by V3 yet: ${what}`);
	}
	destroy(): void {
		this.stop.abort();
		this.shelf.close();
		for (const s of [...this.strokes, ...this.sparks]) s.remove();
		this.remove();
	}
}
/** Cesium の頁の canvas#c は、V3 の絵の上に透かして残す（操作の事象を受け取るため） */
export async function createGlobe(o: HostOptions): Promise<Host> {
	const { target } = o,
		page = target.querySelector<HTMLCanvasElement>("canvas#c"),
		box = document.createElement("div");
	box.className = "ortho-earth-v3";
	box.style.cssText = "position:absolute;inset:0";
	target.prepend(box);
	const options: MapOptions = {
			container: box,
			style: o.style && {
				...o.style,
				layers: o.style.layers?.map((l) => ((l.type as string) === "background" ? { ...l, paint: OCEAN } : l)),
			},
			maxPitch: o.maxPitch,
			pixelRatio: o.pixelRatio,
			sources: o.sources ?? BARE,
			present: o.present,
			planets: false,
			attributionControl: false,
			maxZoom: 27,
			minZoom: -8,
		},
		map = new Host(options);
	await new Promise<void>((ok, no) => {
		map.on("load", () => ok());
		map.on("error", (e: { error?: Error }) => (map.loaded() ? undefined : no(e.error ?? new Error("the globe did not start"))));
	});
	if (page) {
		page.style.position = "absolute";
		page.style.inset = "0";
		page.style.zIndex = "1";
		box.append(page);
	}
	map.wake();
	return map;
}
