// v3 の口。createGlobe() が地球儀を 1 つ作る。描くのは WebGPU だけ・地図は EqualTiles だけ。
import { asset } from "./home.ts";
import { CutShape } from "./cut.ts";
import type { Cut } from "./cut.ts";
import { missing } from "./missed.ts";
import { CHART_MAX, chartSpan, torn } from "./chart.ts";
import { Camera, FOV, MAX_PITCH, flight, hitAt, metersPerPixel, rayAt, toScreen, voyage } from "./camera.ts";
import type { Eye, View } from "./camera.ts";
import { ALL, EARTH, FIGURES, NAMES, SKY_CREDIT, STARS, byId } from "./bodies.ts";
import type { BodyInfo, Terrain } from "./bodies.ts";
import { GROW_MS, Gpu, NoWebGPU } from "./gpu.ts";
import type { Dress, Finish, ModelMesh, Paint, PointMesh, Posed, Quat, Scene, Speck, Veil } from "./gpu.ts";
import type { Model } from "./glb.ts";
import { Input } from "./input.ts";
import type { Place } from "./worker.ts";
import { Labels } from "./labels.ts";
import { Streets } from "./streets.ts";
import {
	A,
	D2R,
	F,
	R2D,
	along,
	apply,
	clamp,
	dot,
	ecef,
	frameAt,
	len,
	rayEllipsoid,
	smoothstep,
	sub,
	tileSide,
	toLonLat,
	unit,
	useBody,
	wholeZoom,
	wrapLon,
} from "./math.ts";
import type { LonLat, V3 } from "./math.ts";
import type { Relief } from "./relief.ts";
import { DEFAULT, WORLD, cloudCredit, credits } from "./sources.ts";
import type { Credit, Sources } from "./sources.ts";
import { NAMED, bodyNames } from "./names.ts";
import { bodyPos } from "./ephem.ts";
import type { Houses, SourceNote } from "./data.ts";
import { hitSphere, overhead } from "./pick.ts";
import { sunStrength, windowsLit } from "./shadow.ts";
import { Sight } from "./sight.ts";
import type { Building } from "./pick.ts";
import { Figures, Space, readStars } from "./space.ts";
import type { Sky } from "./space.ts";
import type { FigureFile } from "./space.ts";
import {
	BUILDINGS,
	CLOUDS,
	GRATICULE,
	GREENS,
	LABEL_TILT_FADE,
	LIGHT,
	LITE,
	NIGHT,
	PHOTO,
	RIDGE,
	SATELLITE,
	SIGHT,
	TALL,
	TREES,
	WIRES,
	riseFrom,
	standing,
	PLACES,
} from "./style.ts";
import { Models } from "./models.ts";
import { Tiles, lastZoom } from "./tiles.ts";
import type { Weather } from "./weather.ts";
import type { Picked, Tile } from "./tiles.ts";

export { DEFAULT, folder } from "./sources.ts";
export { buildHash, parseHash } from "./camera.ts";
export { NoWebGPU };
import type { Mercator } from "./mercator.ts";
import { SHOWN, THEMES } from "./themes.ts";
import type { Shown, ThemeName } from "./themes.ts";
export { layersToText, parseLayers, themeOf } from "./themes.ts";
import { layersToText } from "./themes.ts";
export type { Shown, ThemeName } from "./themes.ts";
import type { Feature, Local } from "./overlay.ts";
export type { Cut } from "./cut.ts";
export type { Mercator } from "./mercator.ts";
export type { Feature, Local, Overlay, OverlayStyle } from "./overlay.ts";
export type { Building, Credit, LonLat, SourceNote, Sources, View };

export interface GlobeOptions {
	target: HTMLElement;
	view?: Partial<View>;
	/** 最初に見る星（"moon"・"mars" など）。既定＝地球 */
	body?: string;
	/** 時刻（ms）。太陽・月・惑星・恒星の向きが決まる。既定＝今 */
	time?: number;
	/** 太陽光（昼と夜・月は地球光も）。false＝全体を一様に照らす。既定 true */
	light?: boolean;
	/** 低スペックモード（遠くの小さい建物と木を減らし、重い場面は 30 fps にそろえる）。既定＝端末の力を見て決める */
	lite?: boolean;
	/** 引いた地図に衛星の絵を使う（Sources.satellite が在る時）。既定 true */
	satellite?: boolean;
	/** 引いた地図に 10 度ごとの経緯線を引く（地球だけ）。既定 true */
	graticule?: boolean;
	/** 一番引いた時に、写真の地球（昼・夜・雲の絵）へ替わる。false＝どこまで引いても地図のまま（頁が敷いた面が、地球全体で見える）。既定 true */
	photo?: boolean;
	/** 太陽と月の他の天体と軌道も出す。既定 true */
	planets?: boolean;
	sources?: Sources;
	/** 地名の言語。"local"＝土地の名前。既定＝ブラウザの言語 */
	lang?: string;
	maxPitch?: number;
	pixelRatio?: number;
	/** false＝画面に出さず snapshot() だけ使う（画面の無い所での検定） */
	present?: boolean;
}
/** 頁のプログラムが足す層（`data/` など）。veil＝GPU で描く物（draw の時、地図の奥行きがそのまま使える）・hit＝画面の点に在る物 */
export interface Extra {
	veil?: Veil;
	/** 先に足した物よりも前に描く（下に敷く） */ under?: boolean;
	/** 地図が写真の地球に替わるほど引いても描く（衛星など、宙に在る物） */ aloft?: boolean;
	hit?(x: number, y: number, eye: Eye): Feature | null;
}
/** addDrawing に渡す物。draw＝CSS px で描く（still＝動きが止まった仕上げの絵）・hit＝画面の点に在る物 */
export interface Drawing {
	draw(g: CanvasRenderingContext2D, still: boolean): void;
	hit?(x: number, y: number): Feature | null;
	/** 地図を描く前に、その時刻の所へ物を動かす */ step?(ms: number): void;
}
/** 頁が足す字の組（組ごとに、中身を変えない）と、その出典 */
export interface Names {
	sets: Place[][];
	credit?: string[];
}
/** 立体の置き方。at＝地点と、地面からの高さ（細かい地面が届けば合わせ直す）か、center＝地球の中心から測った座標。turn＝向き（四元数・長さの 2 乗が倍率） */
export interface Pose {
	at?: LonLat;
	height?: number;
	center?: V3;
	turn?: Quat;
}
/** 地図に置いた立体。move(null)＝隠す */
export interface Solid {
	move(p: Pose | null): void;
	/** 頂点を入れ替える（数と並びは、足した時のまま） */ reshape(v: Float32Array): void;
	/** 色を替える・縁取る（null＝元のまま） */ dress(d: Dress | null): void;
	remove(): void;
}
/** 見えている所だけを読み続ける物（点群・3D Tiles）。pick＝この視点で描く点（地図を描くたびに呼ぶ）・posed＝pick の後、一緒に描く網・busy＝まだ読んでいる物がある */
export interface Swarm {
	pick(eye: Eye, now: number): Speck[];
	readonly posed?: Posed[];
	/** pick の後、地図に透かして重ねる物 */ readonly veil?: Veil;
	readonly busy: boolean;
	readonly credit?: string;
	/** 画面の点に在る物の札 */ hit?(x: number, y: number): Feature | null | Promise<Feature | null>;
	destroy(): void;
}
export interface GlobeEvents {
	/** 視点が動いた */ move: View;
	/** 別の星へ移った・出典が増えた（attribution が替わる） */ body: string;
	/** 時刻・太陽光・星座線・衛星の絵・雲を変えた */ sky: {
		time: number;
		live: boolean;
		light: boolean;
		figures: boolean;
		satellite: boolean;
		clouds: boolean;
		/** 平らな世界地図 */ flat: boolean;
		/** 低スペックモード */ lite: boolean;
		/** 配色（null＝標準） */ theme: ThemeName | null;
		shown: Shown;
	};
	/** 1 コマ描いた（上に重ねる物を、同じコマで描くため） */ frame: void;
	/** 建物を選んだ・選ぶのをやめた（null） */ pick: Building | null;
	/** 開いたファイルか重ねるデータの地物を選んだ・選ぶのをやめた（null） */ feature: Feature | null;
	/** 動きが止まり、見える物が全部届いた */ idle: View;
	/** 束が読めない・GPU を失った */ error: string;
}

/** 紙に刷る時の望遠の倍率 */
const PLAN_LENS = 6;
/** 道のりの標高を読む、一番細かい段 */
const FINEST = 14;
const HOME: View = { lon: 137, lat: 36, zoom: 2.6, pitch: 0, bearing: 0 };
/** 動きが止まってから、4x の仕上げの 1 枚を描くまで（ms） */
const REST_MS = 300;
/** 動いている間の描画の細かさ（画面の画素に対する倍率）。GPU が遅い時だけ下げ、止まれば必ず 1 に戻す */
const SCALES = [1, 0.75, 0.55] as const,
	SLOW_MS = 20,
	FAST_MS = 7;
/** きれいな影：止まった街のコマが ease ms で終わるか、街を動かして run コマの間 smooth ms の間隔を保てた端末で始める。始めてから遅れたら（late）、そのページではやめる（行き来して影がちらつかない）。
 * late＝コマの間隔（ms・ならし）がこれより長く、GPU も SLOW_MS を超えた時だけ、GPU が追い付いていないと見る：余力のある GPU は 60 fps を保ったまま遅く回るので、GPU の時間だけでは分からない（M5 Pro で 16 ms） */
const RICH = { ease: 10, run: 60, smooth: 18.5, late: 20 } as const;
/** 低スペックモードの速さ。judge ms の間、smooth fps に届かなければ「重い場面」＝30 fps にそろえる（gap＝その間隔から、画面の更新の揺れを引いた ms）。描く量が、重いと決めた時の lighter 倍より減るか、zoom が 1 変わるか、again ms たって動かし直したら、もう 1 度見る。watch ms の間、poor fps に届かない端末は低スペックと見る */
const PACE = {
	judge: 600,
	smooth: 45,
	gap: 29,
	lighter: 0.6,
	again: 5000,
	watch: 3000,
	poor: 26,
	/** これより寝かせない視点（度）は、真上の地図と見て、間を空けない */ tilt: 20,
} as const;
/** 地球の細かい絵を読み始める、引き具合 */
const FINE_BELOW = 8;
/** 端末の力の見立て：メモリが 4 GB 以下（分かるブラウザだけ）。分からない端末は、動かした時の速さで決める */
export const lowSpec = ({ deviceMemory: gb }: { deviceMemory?: number }): boolean => gb !== undefined && gb <= 4;
/** 目は地面からこれより下へ行かない（m） */
const MIN_CLEARANCE = 20;
/** 目の置き方を、そのまま決める（look）。height＝注視点の、楕円体からの高さ・distance＝目までの m・pitch＝真上が 0、90 で水平、それより上は空・roll と fov は度 */
export interface Gaze {
	lon: number;
	lat: number;
	height: number;
	distance: number;
	bearing: number;
	pitch: number;
	roll?: number;
	fov?: number;
}
/** look の時に寄れる深さ（注視点まで 1 m ほど） */
const NEAREST = 27;
/** 立っている時の、目から注視点まで（m） */
const REACH = 30;
/** 立つ所と向き。look＝見下ろす度（負は見上げる）・eye＝地面からの目の高さ m */
export interface Stance {
	lon: number;
	lat: number;
	bearing: number;
	look: number;
	eye: number;
}
/** 地球が開いて平らになるまで */
const FOLD_MS = 1300,
	/** 開く前に、引いた地球の絵から地図の絵へ替わる時間。その間の開き具合 0〜PEEL は、見た目には球のまま */ PEEL_MS = 250,
	PEEL = 1e-4;
/** これより高い所から見れば、恒星と天体が見える（m） */
const SPACE_FROM = 3e5,
	NONE: Picked = {
		ground: [],
		backs: [],
		buildings: [],
		trees: [],
		power: [],
		solids: [],
		places: [],
		streets: [],
		missing: 0,
		bare: 0,
		deep: -1,
		fading: false,
	};
/** 表＝地球から見える面の星（他は太陽直下） */
const FROM_EARTH = new Set(["moon", "mercury", "venus"]);
/** 星ごとの持ち物。tiles＝null なら絵だけの星（か、束をまだ開いていない） */
interface Site {
	body: BodyInfo;
	tiles: Tiles | null;
	credit: Credit[];
	/** 前に見ていた所 */ last: View | null;
}

export async function createGlobe(o: GlobeOptions): Promise<Globe> {
	const canvas = document.createElement("canvas"),
		text = document.createElement("canvas");
	let globe: Globe | null = null;
	const gpu = await Gpu.create(o.present === false ? null : canvas, (why) => globe?.fail(why));
	globe = new Globe(o, gpu, canvas, text);
	try {
		await globe.open(o.sources ?? DEFAULT, o.body, o.view);
	} catch (e) {
		globe.destroy();
		throw e;
	}
	return globe;
}

export class Globe {
	/** 出典（Sources.credit と束の目録から）。画面に出す */
	get attribution(): Credit[] {
		const own = this.site.credit,
			more =
				this.body === "earth"
					? [this.local_?.credit, this.mercator_?.credit, this.swarm_?.credit, ...(this.names_?.credit ?? [])].flatMap((c) =>
							c ? [c] : [],
						)
					: [];
		return [
			...(more.length ? credits(own, more) : own),
			...((this.clouds_ || this.airy) && this.body === "earth"
				? cloudCredit(new Date(this.weather?.read.times?.[1] ?? this.time).getUTCFullYear())
				: []),
			...SKY_CREDIT,
		];
	}
	/** 天体の名前（id → 名前）。宇宙が 1 度見えるか names() を呼ぶと揃う */
	private words: Record<string, string> = {};
	private wordsReady: Promise<Record<string, string>> | null = null;
	private lang: string;
	private site: Site;
	private sites = new Map<string, Site>();
	private terrains: Record<string, Terrain> = {};
	private space = new Space();
	private opening = false;
	private figuresOn = false;
	private marks: Figures | null = null;
	private high = false;
	private satellite_: boolean;
	private hasSatellite = false;
	private time_: number | null;
	private light_: boolean;
	private lists = new Map<string, Pick<Tile, "places">>();
	private clock: ReturnType<typeof setTimeout> | 0 = 0;
	private trip: { t0: number; f: ReturnType<typeof voyage>; to: View; done(): void } | null = null;
	private cam: Camera;
	private gpu: Gpu;
	private labels: Labels;
	private streets: Streets;
	private input: Input;
	private el: HTMLElement;
	private canvas: HTMLCanvasElement;
	private text: HTMLCanvasElement;
	private g: CanvasRenderingContext2D;
	private dpr: number;
	private picked: Picked = NONE;
	private sight = new Sight();
	private on_: { [K in keyof GlobeEvents]: Set<(v: GlobeEvents[K]) => void> } = {
		move: new Set(),
		body: new Set(),
		sky: new Set(),
		frame: new Set(),
		pick: new Set(),
		feature: new Set(),
		idle: new Set(),
		error: new Set(),
	};
	private raf = 0;
	private last = 0;
	private movedAt = 0;
	private rest: ReturnType<typeof setTimeout> | 0 = 0;
	private scale = 0;
	private gpuMs = 10;
	/** 街の影を描くコマの GPU の ms（ならし。測るまでは遅いと見る）・きれいな影：null＝まだ決めていない・false＝やめた */
	private ease = 20;
	private rich: boolean | null = null;
	/** 動かしている間のコマの間隔（ms・ならし）と、続けて描いたコマの数 */
	private gap = 1000 / 60;
	private streak = 0;
	private lastPaint = 0;
	private timing = false;
	private frames = 0;
	private lastView = "";
	private fly: { t0: number; f: ReturnType<typeof flight>; done(): void } | null = null;
	/** true＝注視点の高さを地面に合わせ続ける（開いた時・飛んだ時）。手で動かしたら止める */
	private settle = true;
	private idle = false;
	private dead = false;
	private watch: ResizeObserver;

	/** @internal createGlobe から作る */
	constructor(o: GlobeOptions, gpu: Gpu, canvas: HTMLCanvasElement, text: HTMLCanvasElement) {
		useBody(EARTH);
		this.time_ = o.time ?? null;
		this.light_ = o.light !== false;
		this.satellite_ = o.satellite !== false;
		this.graticule = o.graticule !== false;
		this.mapOnly = o.photo === false;
		this.planets = o.planets !== false;
		this.lite_ = o.lite ?? null;
		gpu.changed = () => this.wake();
		this.el = o.target;
		this.gpu = gpu;
		this.canvas = canvas;
		this.text = text;
		this.g = text.getContext("2d")!;
		if (getComputedStyle(this.el).position === "static") this.el.style.position = "relative";
		for (const c of [canvas, text]) {
			c.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";
			this.el.prepend(c);
		}
		canvas.after(text);
		text.style.pointerEvents = "none";
		this.dpr = o.pixelRatio ?? Math.min(devicePixelRatio || 1, 2);
		this.cam = new Camera({ ...HOME, ...o.view }, (this.steepest = o.maxPitch ?? MAX_PITCH));
		this.labels = new Labels((this.lang = o.lang ?? navigator.language.split("-")[0]));
		this.streets = new Streets(this.lang);
		this.site = this.addSite(EARTH, this.makeTiles(EARTH));
		// 計算の相手の星はモジュールに 1 つ＝1 頁に 2 つ地球儀が在っても混ざらないよう、手が触れた時にも決め直す
		for (const t of ["pointerdown", "pointermove", "pointerup", "wheel", "dblclick", "keydown"])
			this.el.addEventListener(t, this.use, { capture: true, passive: true });
		this.input = new Input({
			cam: this.cam,
			el: this.el,
			start: () => {
				this.stopFlight();
				this.settle = false;
			},
			moved: () => this.wake(),
			fly: (v) => void this.flyTo(v),
			tap: (x, y) => {
				if (this.claimed) {
					this.claimed(x, y);
					return false;
				}
				const id = this.sky && !this.flat && this.space.hit(this.cam.eye(), this.home, x, y);
				if (id) void this.goTo(id);
				else void this.pick(x, y);
				return !!id;
			},
		});
		this.watch = new ResizeObserver(() => this.resize());
		this.watch.observe(this.el);
		this.resize();
	}
	private models: Models | null = null;
	private graticule: boolean;
	private mapOnly: boolean;
	private planets: boolean;
	private theme_: ThemeName | null = null;
	private shown_: Shown = { ...SHOWN };
	/** 地図の配色（null＝標準）。標準でない間は、引いた所でも衛星の絵を使わない。一番引いた地球の写真は、そのまま */
	get theme(): ThemeName | null {
		return this.theme_;
	}
	setTheme(t: ThemeName | null): void {
		this.theme_ = t;
		this.gpu.dress(t && THEMES[t], this.shown_);
		this.sites.get("earth")!.tiles!.setSatellite(this.satellite);
		this.told();
	}
	/** 地名・道路・鉄道・等高線・道路番号の標識の、入り切り（地球だけ） */
	get shown(): Shown {
		return { ...this.shown_ };
	}
	setShown(s: Partial<Shown>): void {
		this.shown_ = { ...this.shown_, ...s };
		this.gpu.dress(this.theme_ && THEMES[this.theme_], this.shown_);
		this.told();
	}
	/** 建物・木・鉄塔を立てるか（地球だけ）。開いたファイルの立体には関わらない */
	get buildings(): boolean {
		return this.sites.get("earth")!.tiles!.standing;
	}
	setBuildings(on: boolean): void {
		if (on === this.buildings) return;
		this.unpick();
		this.sites.get("earth")!.tiles!.standing = on;
		this.told();
	}
	private cut_: { spec: Cut | Cut[]; shape: CutShape } | null = null;
	/** 切り抜き（地球だけ・平らな世界地図では効かない） */
	get cut(): Cut | Cut[] | null {
		return this.cut_?.spec ?? null;
	}
	/** 地図を切り抜く：多角形の内側だけを残すか、内側を消す（面で切ることも、いくつか重ねることもできる）。地面・道・建物・木・模型・地名に効く。点群と、頁が足した層には効かない。切っている間、太陽の影は出さない。null＝やめる */
	setCut(c: Cut | Cut[] | null): void {
		if (c === this.cut) return;
		this.cut_ = c && { spec: c, shape: new CutShape(c) };
		if (c) this.gpu.openCut();
		this.unpick();
		this.told();
	}
	private get cutter(): CutShape | undefined {
		return this.home === EARTH && !this.flat_ ? this.cut_?.shape : undefined;
	}
	private use = (): void => useBody(this.site.body);
	/** どこまで引いても、頁が敷いた地図のまま（写真の地球を出さない） */
	private get dressed(): boolean {
		return this.home === EARTH && (this.mapOnly || (this.overlays_ && !!this.mercator_?.sheet?.whole));
	}
	/** 引いた地球の絵へ替わる zoom */
	private get ball(): [number, number] {
		return this.satellite ? SATELLITE.ball : PHOTO;
	}
	/** 衛星の絵の上に居る＝字は明るく */
	private get dark(): boolean {
		return this.satellite && this.home === EARTH && !this.dressed && this.cam.view.zoom < (SATELLITE.fade[0] + SATELLITE.fade[1]) / 2;
	}
	private get home(): BodyInfo {
		return this.site.body;
	}
	private get tiles(): Tiles | null {
		return this.site.tiles;
	}
	private addSite(body: BodyInfo, tiles: Tiles | null): Site {
		const s: Site = { body, tiles, credit: [], last: null };
		this.sites.set(body.id, s);
		return s;
	}
	private small = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 || matchMedia("(pointer: coarse)").matches;
	private makeTiles(body: BodyInfo): Tiles {
		const { small } = this,
			earth = body === EARTH;
		return new Tiles({
			gpu: this.gpu,
			dpr: this.dpr,
			workers: small || !earth ? 2 : clamp((navigator.hardwareConcurrency || 4) - 1, 2, 4),
			budget: small ? 256e6 : 700e6,
			maxOrder: earth ? 18 : 14,
			whole: earth ? 2 : wholeZoom(body.a) - 1,
			changed: () => this.wake(),
			failed: (w) => this.emit("error", w),
			close: () => void this.openHouses(),
		});
	}
	private openTiles(tiles: Tiles, body: BodyInfo, sources: Sources, color?: string) {
		return Promise.all(
			Array.from({ length: tiles.pool.size }, (_, i) => tiles.pool.ask(i, "open", { body: body.id, sources, dpr: this.dpr, color })),
		).then((l) => l[0]);
	}
	private asking = false;
	private patience = 10000;
	private askHouses(tiles: Tiles): Promise<Houses> {
		return tiles.pool.ask(0, "houses", null).catch((e: Error) => ({ order: -1, sources: {}, attribution: [], problems: [e.message] }));
	}
	/** 寄った所から開いた時に、地図の目録と並べて頼んだ物 */
	private headStart: Promise<Houses> | null = null;
	/** 建物の束の目録を読む。読めなければ建物なしで続け、間を置いて（10 秒から倍々）、また寄っていれば読み直す */
	private async openHouses(): Promise<void> {
		const earth = this.sites.get("earth")!,
			tiles = earth.tiles!;
		if (this.asking) return;
		this.asking = true;
		const h = await (this.headStart ?? this.askHouses(tiles));
		this.headStart = null;
		if (this.dead) return;
		tiles.unread = false;
		tiles.buildingOrder = h.order;
		this.buildingSources = h.sources;
		earth.credit = credits(earth.credit, h.attribution);
		if (h.order < 0) {
			setTimeout(() => {
				this.asking = false;
				tiles.unread = true;
			}, this.patience);
			this.patience *= 2;
		}
		for (const p of h.problems) this.emit("error", p);
		if (h.attribution.length && this.home === EARTH) this.emit("body", "earth");
		this.wake();
	}
	/** @internal */
	async open(sources: Sources, body?: string, view?: Partial<View>): Promise<void> {
		this.relief = sources.relief ?? null;
		const abs = (u: string) => new URL(u, document.baseURI).href,
			{ tiles } = this.site;
		const s: Sources = {
			map: sources.map.map(abs),
			coast: sources.coast && abs(sources.coast),
			dem: sources.dem && abs(sources.dem),
			relief: sources.relief,
			places: sources.places && abs(sources.places),
			buildings: sources.buildings.map(abs),
			far: sources.far && abs(sources.far),
			models: null,
			power: sources.power && abs(sources.power),
			world: sources.world === WORLD ? asset(WORLD) : sources.world && abs(sources.world),
			satellite: sources.satellite && abs(sources.satellite),
			overlays: sources.overlays?.map((o) => ({ ...o, url: abs(o.url.replace(/\/?$/, "/")) })),
		};
		this.server = sources.clouds ? abs(sources.clouds) : null;
		this.wordsAt = sources.words ? abs(sources.words.replace(/\/?$/, "/")) : null;
		for (const [id, t] of Object.entries(sources.bodies ?? {})) this.terrains[id] = { ...t, dem: abs(t.dem), color: abs(t.color) };
		const opening = this.openTiles(tiles!, EARTH, s);
		if (s.buildings.length && this.cam.view.zoom >= riseFrom(this.lite) - 1 && (body ?? "earth") === "earth")
			this.headStart = this.askHouses(tiles!);
		const first = await opening;
		this.site.credit = credits(sources.credit ?? [], first.attribution);
		tiles!.placeOrders = first.placeOrders;
		tiles!.mapOrders = first.mapOrders;
		tiles!.world = first.world;
		this.hasSatellite = first.satellite;
		tiles!.satellite = this.satellite;
		this.overlayNames = first.overlays;
		this.overlayNotes = first.overlayNotes;
		tiles!.over = this.overlays;
		tiles!.unread = s.buildings.length > 0;
		tiles!.powerOrder = first.powerOrder;
		// 建物の細かい形は、力の足りない端末では出さない
		if (sources.models && !this.small)
			this.models = new Models({
				base: abs(sources.models),
				gpu: this.gpu,
				pool: tiles!.pool,
				changed: () => this.wake(),
				failed: (w) => this.emit("error", w),
				found: (l) => {
					const e = this.sites.get("earth")!,
						had = new Set(e.credit.map((c) => c.text));
					e.credit = [...e.credit, ...l.filter((t) => !had.has(t)).map((text) => ({ text }))];
					if (this.home === EARTH) this.emit("body", "earth");
				},
			});
		if (body && body !== "earth" && byId.has(body)) {
			this.enter(body);
			this.jumpTo({ ...this.arrival(), ...view });
		}
		// 作ってすぐ on("error") を付けた呼び手にも届くように 1 拍おく
		if (first.problems.length)
			setTimeout(() => {
				for (const p of first.problems) this.emit("error", p);
			});
		this.wake();
	}

	// ───────── 星から星へ ─────────

	/** 今見ている星 */
	get body(): string {
		return this.site.body.id;
	}
	/** 太陽・月・惑星の時刻（ms）。null を入れると今に戻る */
	get time(): number {
		return this.time_ ?? Date.now();
	}
	setTime(t: number | null): void {
		this.time_ = t;
		if (t === null) this.rate_ = 0;
		this.told();
	}
	private rate_ = 0;
	private span: { start: number; end: number; loop: boolean } | null = null;
	private paintedAt = 0;
	private dirty = true;
	private stepped = 0;
	/** 時刻の進む速さ（実時間の何倍か）。0＝進めていない */
	get rate(): number {
		return this.rate_;
	}
	/** 時刻を進める・止める（0）。span＝動かす範囲：終わりまで来たら、loop なら頭へ戻り、そうでなければ止まる */
	setRate(rate: number, span: { start: number; end: number; loop: boolean } | null = null): void {
		this.time_ = this.time;
		this.rate_ = rate;
		this.span = span;
		this.stepped = performance.now();
		this.told();
	}
	private advance(): void {
		const now = performance.now(),
			ms = Math.min(now - this.stepped, 250);
		this.stepped = now;
		if (!this.rate_ || this.time_ === null) return;
		this.time_ += ms * this.rate_;
		const { span } = this;
		if (!span || this.time_ <= span.end) return;
		if (span.loop && span.end > span.start) this.time_ = span.start + ((this.time_ - span.start) % (span.end - span.start));
		else {
			this.time_ = span.end;
			this.rate_ = 0;
			this.told();
		}
	}
	private drawings = new Set<Drawing>();
	/** 地図の字の上に、毎コマ自分で描く物（時刻で動く軌跡など。地球だけ・後の物ほど上）を足す。戻り値＝外す */
	addDrawing(d: Drawing): () => void {
		this.unpick();
		this.drawings.add(d);
		this.wake();
		return () => {
			if (!this.drawings.delete(d) || this.dead) return;
			this.unpick();
			this.wake();
		};
	}
	/** 時刻を決めずに、実時間で追っているか */
	get live(): boolean {
		return this.time_ === null;
	}
	/** 太陽光（昼と夜・月は地球光も）の入り切り */
	get light(): boolean {
		return this.light_;
	}
	setLight(on: boolean): void {
		this.light_ = on;
		this.told();
	}
	/** 引いた地図に衛星の絵を使っているか（束が無ければ、いつも false） */
	/** 低スペックモード。null を渡すと、端末の力を見て決める */
	get lite(): boolean {
		return this.lite_ ?? this.weak;
	}
	setLite(on: boolean | null): void {
		this.lite_ = on;
		this.heavy = false;
		this.told();
	}
	/** 端末の力を見て決めた値（選んでいない時の値） */
	get liteDefault(): boolean {
		return this.weak;
	}
	private lite_: boolean | null;
	private weak = lowSpec(navigator as { deviceMemory?: number });
	private heavy = false;
	private drawnAt = 0;
	private run = { from: 0, last: 0, n: 0, load: 0, at: 0, zoom: 0 };
	/** 低スペックモードの重い場面：前のコマから 1/30 秒を空ける＝コマの間隔がそろい、GPU に仕事を溜めない */
	private early(now: number): boolean {
		return this.lite && this.heavy && now - this.drawnAt < PACE.gap;
	}
	/** 動く間のコマの速さを見る。低スペックモードなら、60 fps に届かない場面を 30 fps にそろえ、描く量が減ったら（引いた・真上に戻した）戻す。選んでいなければ、絵を一番粗くしても遅い状態が続いた時に、低スペックモードにする */
	private watchPace(now: number, busy: boolean): void {
		const {
				run,
				gpu: { load },
			} = this,
			rested = !busy || now - run.last > 400;
		run.last = now;
		if (this.heavy) {
			if (
				this.cam.view.pitch >= PACE.tilt &&
				load > PACE.lighter * run.load &&
				Math.abs(this.cam.view.zoom - run.zoom) < 1 &&
				!(rested && now - run.at > PACE.again)
			)
				return;
			this.heavy = false;
			run.n = 0;
		}
		if (rested || !run.n) {
			run.from = now;
			run.n = 0;
		}
		const ms = now - run.from,
			fps = (run.n++ * 1000) / ms;
		if (ms < (this.lite ? PACE.judge : PACE.watch)) return;
		if (this.lite) {
			if (fps < PACE.smooth && this.cam.view.pitch >= PACE.tilt) {
				this.heavy = true;
				run.load = load;
				run.at = now;
				run.zoom = this.cam.view.zoom;
			}
		} else if (this.lite_ === null && this.scale === SCALES.length - 1 && fps < PACE.poor) {
			this.weak = true;
			this.told();
		}
		run.n = 0;
	}
	get satellite(): boolean {
		return this.hasSatellite && this.satellite_ && !this.theme_;
	}
	setSatellite(on: boolean): void {
		this.satellite_ = on;
		this.sites.get("earth")!.tiles!.setSatellite(this.satellite);
		this.told();
	}
	/** 重ねるデータ（Sources.overlays）の名前。無ければ空 */
	overlayNames: string[] = [];
	private overlays_ = true;
	/** 重ねるデータの利用の条件や注意（目録の notes）。画面のどこかで読めるようにする */
	overlayNotes: string[] = [];
	/** 重ねるデータを見せているか */
	get overlays(): boolean {
		return this.overlays_ && (this.overlayNames.length > 0 || !!this.local_ || !!this.mercator_ || this.sheets.size > 0);
	}
	/** 開いたファイルを見せているか（ファイルが模型だけの時も） */
	get showing(): boolean {
		return this.overlays_;
	}
	setOverlays(on: boolean): void {
		this.overlays_ = on;
		if (!on) this.unpick();
		this.sites.get("earth")!.tiles!.setOver(this.overlays);
		this.told();
	}
	private local_: Local | null = null;
	/** 頁で開いたファイル（1 つだけ・前の物と入れ替わる。`drop/` が作る）。null＝外す */
	get local(): Local | null {
		return this.local_;
	}
	setLocal(l: Local | null): void {
		this.unpick();
		const said = this.local_?.credit;
		this.local_ = l;
		if (said !== l?.credit && this.home === EARTH) this.emit("body", this.body);
		if (l) this.overlays_ = true;
		if (l?.raise) void this.gpu.openModels().then(() => this.wake());
		const tiles = this.sites.get("earth")!.tiles!;
		tiles.setLocal(l);
		tiles.setOver(this.overlays);
		this.told();
	}
	private lead: Globe | null = null;
	/** 別の地球儀と、同じコマで同じ視点・時刻を見せ続ける（2 枚を並べて比べる時）。配色・出す物・太陽光・開いたファイルも合わせる。自分の手の動きは受けない。戻り値＝やめる */
	accompany(lead: Globe): () => void {
		const same = (): void => {
				if (this.dead) return;
				if (this.theme_ !== lead.theme_) this.setTheme(lead.theme_);
				if (layersToText(this.shown_) !== layersToText(lead.shown_)) this.setShown(lead.shown_);
				if (this.light_ !== lead.light_) this.setLight(lead.light_);
				if (this.satellite_ !== lead.satellite_) this.setSatellite(lead.satellite_);
				if (this.clouds_ !== lead.clouds_) this.setClouds(lead.clouds_);
				if (this.windows_ !== lead.windows_) this.setWindows(lead.windows_);
				if (this.ridges_ !== lead.ridges_) this.setRidges(lead.ridges_);
				this.setBuildings(lead.buildings);
				this.setCut(lead.cut);
				if (this.polish !== lead.polish) this.setFinish(lead.polish);
				if (this.lite !== lead.lite) this.setLite(lead.lite);
				if (this.local_ !== lead.local_) this.setLocal(lead.local_);
				this.flat_ = lead.flat_;
				this.wake();
			},
			step = (): void => {
				if (
					this.dead ||
					(JSON.stringify(lead.cam.view) === this.lastView &&
						lead.cam.height === this.cam.height &&
						lead.cam.flat === this.cam.flat)
				)
					return;
				cancelAnimationFrame(this.raf);
				this.dirty = true;
				this.tick(performance.now());
			};
		this.stopFlight();
		this.lead = lead;
		this.input.locked = true;
		same();
		const undo = [lead.on("sky", same), lead.on("frame", step)];
		return () => {
			undo.forEach((f) => f());
			this.lead = null;
			this.input.locked = false;
		};
	}
	private solids = new Set<{ mesh: ModelMesh; pose: Pose | null; key: string; flat: boolean; dress: Dress | null }>();
	/** 模型や、広い面を立てた物を置く（地球だけ。重ねるデータを隠せば、一緒に消える）。flat＝影を落とさない */
	addSolid(m: Model, pose: Pose | null, flat = false): Solid {
		void this.gpu.openModels().then(() => this.wake());
		const one = {
			mesh: this.gpu.addModel(pose?.center ?? [0, 0, 0], m),
			pose,
			key: JSON.stringify(pose),
			flat,
			dress: null as Dress | null,
		};
		this.solids.add(one);
		this.wake();
		return {
			move: (p) => {
				const key = JSON.stringify(p);
				if (key === one.key) return;
				one.pose = p;
				one.key = key;
				this.wake();
			},
			reshape: (v) => {
				if (this.dead || !this.solids.has(one)) return;
				this.gpu.bend(one.mesh, v);
				this.wake();
			},
			dress: (d) => {
				one.dress = d;
				if (d?.tint || d?.rim) this.gpu.sew();
				this.wake();
			},
			remove: () => {
				if (this.solids.delete(one) && !this.dead) {
					one.mesh.destroy();
					this.wake();
				}
			},
		};
	}
	private posed(): Posed[] {
		return !this.overlays_
			? []
			: [...this.solids].flatMap(({ mesh, pose: p, flat, dress }) =>
					p
						? [
								{
									mesh,
									flat,
									dress,
									chosen: false,
									turn: p.turn,
									center: p.at
										? ecef(p.at[0], p.at[1], (this.heightAt(p.at) ?? 0) + (p.height ?? 0))
										: (p.center ?? mesh.center),
								},
							]
						: [],
				);
	}
	private ahead = false;
	/** 模型と点群を、いつも地形の前に描く（地球の裏側だけ隠す）。地面の高さちょうどに置く薄い面が、地面と混ざらない */
	setAhead(on: boolean): void {
		if (on === this.ahead) return;
		this.ahead = on;
		this.told();
		this.wake();
	}
	private windows_ = false;
	private finish_: Finish | null = null;
	private polish: ((p: Paint) => Finish) | null = null;
	/** 夜、建物の壁に窓の明かりを点ける（太陽光を入れている時だけ） */
	get windows(): boolean {
		return this.windows_;
	}
	setWindows(on: boolean): void {
		if (on === this.windows_) return;
		this.windows_ = on;
		this.told();
	}
	private ridges_ = true;
	/** 山の影を落とす（太陽光を入れている時だけ。低スペックモードと力の足りない端末では、入でも落とさない） */
	get ridges(): boolean {
		return this.ridges_;
	}
	setRidges(on: boolean): void {
		if (on === this.ridges_) return;
		this.ridges_ = on;
		this.told();
	}
	/** 今、山の影を落とせるか（地球で、太陽光が入で、端末の力が足りる） */
	get ridgeable(): boolean {
		return this.body === "earth" && this.light_ && !this.flat && !this.small && !this.lite;
	}
	/** 描き終えた地図の絵に掛ける仕上げ（kit/finish.ts など）。字と印には掛からない。null＝外す */
	setFinish(make: ((p: Paint) => Finish) | null): void {
		this.finish_?.destroy();
		this.finish_ = make && make(this.gpu);
		this.polish = make;
		this.told();
	}
	private veil_: Veil | null = null;
	/** 地図に透かして重ねる、道具の絵（日影図など）。開いたデータの物とは別に、いつも一番上 */
	setVeil(v: Veil | null): void {
		this.veil_ = v;
		this.wake();
	}
	private extras = new Set<Extra>();
	/** 層の名前 → 番号から属性を引く口 */ private sheets = new Map<string, (index: number) => Feature["props"]>();
	/** 頁のプログラムが GPU で描く層を足す（後の物ほど上。平らな世界地図では描かない）。戻り値＝外す */
	addExtra(e: Extra): () => void {
		this.extras.add(e);
		this.overlays_ = true;
		this.told();
		return () => {
			if (this.extras.delete(e) && !this.dead) this.wake();
		};
	}
	/** 頁のプログラムが、地面に貼る層を置く（同じ名前なら入れ替え・null＝外す）。propsOf＝押した物の番号 → 属性 */
	setSheet(id: string, l: Local | null, propsOf: (index: number) => Feature["props"] = () => ({})): void {
		if (this.dead) return;
		this.unpick();
		if (l) this.sheets.set(id, propsOf);
		else if (!this.sheets.delete(id)) return;
		if (l) this.overlays_ = true;
		const tiles = this.sites.get("earth")!.tiles!;
		tiles.setSheet(id, l);
		tiles.setOver(this.overlays);
		this.told();
	}
	/** 足した層の、物ごとの色だけを替える（形は渡し直さない）。colors＝番号の順に、塗りと線の色を 2 つずつ（赤が下の桁の RGBA）。null＝元の色 */
	paintSheet(id: string, colors: Uint32Array | null): void {
		if (this.dead || !this.sheets.has(id)) return;
		const tiles = this.sites.get("earth")!.tiles!;
		tiles.setDye(id, colors);
		tiles.setOver(this.overlays);
		this.wake();
	}
	/** 重ねる物。far＝引いて写真の地球だけになった時：宙に在る物だけ */
	private veils(far: boolean): Veil | undefined {
		const extras = [...this.extras].filter((e) => !far || e.aloft).sort((a, b) => +!!b.under - +!!a.under),
			all = [
				...(this.overlays_ ? [far ? null : this.swarm_?.veil, ...extras.map((e) => e.veil)] : []),
				far ? null : this.veil_,
			].filter((v) => !!v);
		if (all.length < 2) return all[0];
		const over = all.filter((v) => v.over);
		return {
			prepare: (...q) => all.forEach((v) => v.prepare(...q)),
			draw: (...q) => all.forEach((v) => v.draw(...q)),
			...(over.length
				? {
						over: (...q: Parameters<NonNullable<Veil["over"]>>) => over.forEach((v) => v.over!(...q)),
						apart: over.some((v) => v.apart),
					}
				: {}),
		};
	}
	private swarm_: Swarm | null = null;
	/** 点群（1 つだけ。前の物は片付ける）。null＝外す */
	get swarm(): Swarm | null {
		return this.swarm_;
	}
	setSwarm(s: Swarm | null): void {
		if (s === this.swarm_) return;
		this.swarm_?.destroy();
		this.swarm_ = s;
		if (s) this.overlays_ = true;
		this.told();
		if (this.home === EARTH) this.emit("body", this.body);
	}
	addPoints(center: V3, data: ArrayBuffer, count: number, gap: number): PointMesh {
		return this.gpu.addPoints(center, data, count, gap);
	}
	/** pick の posed に入れる網を、GPU に送る */
	addMesh(center: V3, m: Model): ModelMesh {
		void this.gpu.openModels().then(() => this.wake());
		return this.gpu.addModel(center, m);
	}
	/** その網の頂点を入れ替える（数と並びは同じ） */
	bendMesh(m: ModelMesh, v: Float32Array): void {
		if (!this.dead) {
			this.gpu.bend(m, v);
			this.wake();
		}
	}
	/** 本体の外で Veil を作るための GPU */
	get brush(): Paint {
		const { device, format, depthFormat } = this.gpu;
		return { device, format, depthFormat };
	}
	/** swarm の出典が替わった */
	credited(): void {
		if (!this.dead && this.home === EARTH) this.emit("body", this.body);
	}
	/** 地図を入れた要素 */
	get element(): HTMLElement {
		return this.el;
	}
	/** 今の視点の、目の位置と向き */
	get eye(): Eye {
		this.use();
		return this.cam.eye();
	}
	/** 物が届いたので、描き直す */
	redraw(): void {
		this.wake();
	}
	private mercator_: Mercator | null = null;
	/** メルカトルのタイル（XYZ・PMTiles・MBTiles。1 つだけ・開いたファイルの下に敷く）。null＝外す */
	get mercator(): Mercator | null {
		return this.mercator_;
	}
	/** 開いた時の、別の標高データ */ private relief: Relief | null = null;
	/** 別の標高データに替える（null＝開いた時の標高に戻す）。読めなければ投げ、前のまま */
	async setRelief(r: Relief | null): Promise<void> {
		await this.sites.get("earth")!.tiles!.setRelief(r ?? this.relief ?? null);
		this.gpu.setRidge(null);
		this.wake();
	}
	setMercator(m: Mercator | null): void {
		this.unpick();
		this.mercator_ = m;
		if (m) this.overlays_ = true;
		const s = m?.sheet?.sprite;
		this.labels.sprite = null;
		if (s)
			void createImageBitmap(s.image).then(
				(image) => {
					if (this.mercator_ === m) {
						this.labels.sprite = { image, index: s.index };
						this.wake();
					}
				},
				() => {},
			);
		const e = this.sites.get("earth")!;
		e.tiles!.setMercator(m);
		e.tiles!.setOver(this.overlays);
		this.told();
		if (this.home === EARTH) this.emit("body", this.body); // 出典が替わる
	}
	/** 星座線・星座の名前・メシエ天体の入り切り（初めて入れた時に読む） */
	get figures(): boolean {
		return this.figuresOn;
	}
	setFigures(on: boolean): void {
		if (on === this.figuresOn) return;
		this.figuresOn = on;
		const show = (): void => {
			this.gpu.setFigures(this.figuresOn && this.marks ? this.marks.segments : null);
			this.wake();
		};
		if (on && !this.marks)
			fetch(asset(FIGURES))
				.then((r) => {
					if (!r.ok) throw new Error(`HTTP ${r.status} for ${FIGURES}`);
					return r.json();
				})
				.then(
					(f: FigureFile) => {
						if (this.dead) return;
						this.marks = new Figures(f, this.lang);
						show();
					},
					(e) => {
						this.figuresOn = false;
						this.emit("error", `constellations: ${e.message}`);
						this.told();
					},
				);
		show();
		this.told();
	}
	/** 寄った地図の本物の雲（気象衛星の観測。時刻に従う）の入り切り。引いた地球の雲は、これに関わらず、いつも在る（実時間なら今の観測、時刻を動かした時は決まった絵） */
	get clouds(): boolean {
		return this.clouds_;
	}
	setClouds(on: boolean): void {
		if (on === this.clouds_) return;
		this.clouds_ = on;
		if (!on && !this.server) this.calm();
		this.told();
		if (this.home === EARTH) this.emit("body", this.body);
	}
	private clouds_ = false;
	private weather: { read: Weather; sheet: { destroy(): void } } | null = null;
	private seen = "";
	/** 画面の雲の観測の時刻（古い方, 新しい方）。null＝まだ読めていないか、この時刻の観測が無い */
	get cloudTimes(): [number, number] | null {
		return (this.overcast && this.weather?.read.times) || null;
	}
	/** 画面の雲を読み終えた（times が null なら、観測が無い） */
	get cloudsSettled(): boolean {
		return this.overcast && !!this.weather?.read.settled;
	}
	private calm(): void {
		this.weather?.read.destroy();
		this.weather?.sheet.destroy();
		this.weather = null;
		this.seen = "";
	}
	/** 雲の見え方 0〜1。初めて見える時に、読み始める */
	private cloudy(eye: Eye, far: boolean): number {
		if (!this.weather) {
			// 読む手は、初めて雲が要る時に読み込む
			this.reader ??= import("./weather.ts").then((m) => {
				this.reader = m.Weather;
				this.wake();
			}, console.warn);
			if (typeof this.reader !== "function") return 0;
			const sheet = this.gpu.cloudSheet();
			this.weather = { sheet, read: new this.reader(sheet, this.server, () => this.wake()) };
		}
		const { read } = this.weather,
			share = read.view(eye, this.time_, far);
		this.gathering = share > 0 && share < 1;
		this.airy = far && share > 0;
		const now = read.times ? String(read.times) : read.settled ? "none" : "";
		if (now !== this.seen) {
			this.seen = now;
			queueMicrotask(() => {
				if (!this.dead) this.told();
			});
		}
		return share;
	}
	private gathering = false;
	private reader: typeof Weather | Promise<void> | null = null;
	/** 雲のサーバーのフォルダ */ private server: string | null = null;
	/** 今の画面に、雲の絵が要る */ private awaited = false;
	/** 引いた地球に、今の雲が出ている */ private airy = false;
	/** 今の画面に、寄った地図の雲が要る */ private overcast = false;
	/** 平らな世界地図（Equal Earth）を見ているか */
	get flat(): boolean {
		return this.flat_;
	}
	/** 平らな世界地図の入り切り（地球だけ）。今の視点のまま、地球が開いて平らになる・畳んで球へ戻る。still＝動きを省く */
	async setFlat(on: boolean, still = matchMedia("(prefers-reduced-motion: reduce)").matches): Promise<void> {
		if (on === this.flat_ || this.input.locked || (on && this.home !== EARTH)) return;
		this.use();
		this.stopFlight();
		this.unpick();
		this.flat_ = on;
		this.told();
		if (still) {
			this.open_(+on);
			return;
		}
		this.input.locked = true;
		try {
			if (on) {
				const v = this.cam.view,
					to = this.cam.fix(v, true);
				this.settle = true;
				if (Math.abs(to.lat - v.lat) + Math.abs(to.zoom - v.zoom) + v.pitch + Math.abs(v.bearing) > 0.01) await this.flyTo(to);
				if (this.dead || !this.flat_) return;
				// 裏側のタイルが届くのを少し待つ（まだ地球の絵のまま）
				this.open_(1e-6);
				for (const end = performance.now() + 1500; performance.now() < end && !this.dead;) {
					await new Promise((r) => setTimeout(r, 50));
					if (!this.picked.missing) break;
				}
			}
			if (!this.dead)
				await new Promise<void>((done) => {
					this.fold = { t0: performance.now(), to: +on, done };
					this.wake();
				});
		} finally {
			this.input.locked = false;
		}
	}
	private flat_ = false;
	private fold: { t0: number; to: number; done(): void } | null = null;
	/** 開き具合をすぐに決める（0＝地球儀・1＝平ら） */
	private open_(t: number): void {
		this.cam.flat = t;
		if (t === 0 && this.flat_) {
			this.flat_ = false;
			this.told();
		}
		this.cam.view = this.cam.fix(this.cam.view);
		this.wake();
	}
	private told(): void {
		this.emit("sky", {
			time: this.time,
			live: this.live,
			light: this.light_,
			figures: this.figuresOn,
			satellite: this.satellite,
			clouds: this.clouds_,
			flat: this.flat_,
			lite: this.lite,
			theme: this.theme_,
			shown: this.shown,
		});
		this.wake();
	}
	/** 表へ飛ぶ：月・水星・金星＝今、地球から見える面（満ち欠けの円盤）・他＝太陽直下の昼の面。far＝その反対側 */
	showFace(far = false): Promise<void> {
		this.use();
		const { lon, lat, zoom } = this.arrival(true);
		return this.flyTo({ zoom, pitch: 0, bearing: 0, ...(far ? { lon: wrapLon(lon + 180), lat: -lat } : { lon, lat }) });
	}
	/** 天体の名前の表（id → 名前） */
	names(): Promise<Record<string, string>> {
		return (this.wordsReady ??= fetch(asset(NAMES))
			.then((r) => r.json())
			.then((all: Record<string, Record<string, string>>) => {
				this.words = { ...all.en, ...all[this.lang] };
				this.wake();
				return this.words;
			})
			.catch(() => (this.words = Object.fromEntries(ALL.map((b) => [b.id, b.name])))));
	}
	/** 計算と持ち物を、その星へ切り替える */
	private enter(id: string): void {
		const old = this.site,
			body = byId.get(id)!;
		if (old.body === body) return;
		old.last = { ...this.cam.view };
		old.tiles?.rest();
		this.site = this.sites.get(id) ?? this.addSite(body, null);
		this.use();
		this.loadNames();
		this.cam.maxZoom = body.maxZoom;
		this.cam.height = 0;
		this.picked = NONE;
		const t = this.terrains[id];
		if (t && !this.site.tiles && !this.site.credit.length) {
			const site = this.site,
				tiles = this.makeTiles(body);
			site.credit = t.credit;
			void this.openTiles(tiles, body, { map: [], dem: t.dem, places: null, buildings: [] }, t.color).then(
				(o) => {
					if (this.dead) {
						tiles.destroy();
						return;
					}
					site.tiles = tiles;
					for (const p of o.problems) this.emit("error", p);
					this.wake();
				},
				(e) => {
					tiles.destroy();
					site.credit = [];
					this.emit("error", `${id}: ${e.message}`);
				},
			); // 束が読めなければ、絵だけの星として続ける
		}
		this.unpick();
		this.emit("body", id);
	}
	/** 着く時の視点：円盤が短辺の 8 割。前に来た星なら同じ場所、初めてなら（face なら、いつも）表の真ん中 */
	private arrival(face = false): View {
		this.space.place(this.home.id, this.time);
		const r = 0.4 * Math.min(this.cam.w, this.cam.h),
			{ focal } = this.cam.eye(),
			{ last } = this.site,
			dist = A * (Math.sqrt(1 + (focal / r) ** 2) - 1);
		const v: View = { lon: 0, lat: 0, zoom: Math.log2((metersPerPixel(0) * focal) / dist), pitch: 0, bearing: 0 };
		if (last && !face) return { ...v, lon: last.lon, lat: last.lat };
		if (this.home.id === "sun") return v;
		const u = unit(this.space.find(FROM_EARTH.has(this.home.id) ? "earth" : "sun").at),
			[lon, lat] = toLonLat([u[0] * A, u[1] * A, u[2] * A]);
		return { ...v, lon, lat };
	}
	/** 別の星へ飛ぶ（"moon"・"mars"・"jupiter"・"earth" など） */
	async goTo(id: string, view: Partial<View> = {}): Promise<void> {
		this.stand(null);
		if (!byId.has(id)) throw new Error(`unknown body: ${id}`);
		this.use();
		this.stopFlight();
		if (id === this.body) {
			if (this.input.locked) {
				this.voyages++;
				this.input.locked = false;
			}
			const { last } = this.site;
			this.site.last = this.view;
			const v = { ...this.arrival(), ...view };
			this.site.last = last;
			return this.flyTo(v);
		}
		const turnOf = ++this.voyages; // 飛ぶ途中で別の星が選ばれたら、前の分はそこでやめる
		if (this.flat) await this.setFlat(false);
		if (turnOf !== this.voyages) return;
		this.input.locked = true;
		try {
			// 星が小さく見える所まで、まず引く（大きいまま替わると、地図が急に写真になる）
			const whole = wholeZoom(this.home.a);
			if (this.cam.view.zoom > whole + 0.6) await this.flyTo({ zoom: whole + 0.3, pitch: 0 });
			if (this.dead || turnOf !== this.voyages) return;
			this.use();
			this.space.place(this.body, this.time);
			const eye = this.cam.eye(),
				p = this.space.find(id),
				turn = (v: V3): V3 => apply(p.axes, v),
				from: Eye = { ...eye, pos: turn(sub(eye.pos, p.at)), fwd: turn(eye.fwd), up: turn(eye.up), right: turn(eye.right) };
			this.enter(id);
			const to = (this.cam.view = this.cam.fix({ ...this.arrival(), ...view }));
			this.settle = true;
			if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
				this.wake();
				return;
			}
			const f = voyage(from, this.cam.eye());
			this.cam.free = from;
			await new Promise<void>((done) => {
				this.trip = { t0: performance.now(), f, to, done };
				this.wake();
			});
		} finally {
			if (turnOf === this.voyages) this.input.locked = false;
		}
	}
	private voyages = 0;
	private loadNames(): void {
		const { body } = this;
		if (!NAMED.has(body) || this.lists.has(body)) return;
		const m: Pick<Tile, "places"> = { places: undefined };
		this.lists.set(body, m);
		bodyNames(body, this.lang).then(
			(p) => {
				m.places = p;
				this.wake();
			},
			(e) => this.emit("error", `${body} names: ${e.message}`),
		);
	}
	/** 地名：地球はタイルから・他の星は 1 つの表から */
	private get named(): Pick<Tile, "places">[] {
		const l = this.lists.get(this.body);
		return l
			? [l]
			: this.names_ && this.body === "earth"
				? [...this.picked.places, ...this.names_.sets.map((places) => ({ places }))]
				: this.picked.places;
	}
	private names_: Names | null = null;
	/** 地球の地図に足す字（それぞれが見た目 look を持つ）。null＝外す */
	setNames(n: Names | null): void {
		const said = this.names_?.credit?.join();
		this.names_ = n;
		if (said !== n?.credit?.join() && this.home === EARTH) this.emit("body", this.body);
		this.wake();
	}
	/** 初めて宇宙が見えた時に、恒星と描き手を用意する */
	private openSky(): void {
		if (this.opening) return;
		this.opening = true;
		void this.names();
		fetch(asset(STARS))
			.then((r) => {
				if (!r.ok) throw new Error(`HTTP ${r.status} for ${STARS}`);
				return r.arrayBuffer();
			})
			.then((b) => this.gpu.openSpace({ stars: readStars(b) }))
			.then(
				() => {
					if (!this.dead) this.wake();
				},
				(e) => this.emit("error", `sky: ${e.message}`),
			);
	}
	/** 恒星や天体が見える所に居るか */
	private get sky(): boolean {
		return this.gpu.hasSpace && (this.home !== EARTH || this.cam.eye().alt > SPACE_FROM);
	}

	on<K extends keyof GlobeEvents>(type: K, fn: (v: GlobeEvents[K]) => void): () => void {
		this.on_[type].add(fn);
		return () => {
			this.on_[type].delete(fn);
		};
	}
	private emit<K extends keyof GlobeEvents>(type: K, v: GlobeEvents[K]): void {
		for (const fn of this.on_[type]) fn(v);
	}
	/** @internal */
	fail(why: string): void {
		this.dead = true;
		this.finish_?.destroy();
		cancelAnimationFrame(this.raf);
		clearTimeout(this.rest);
		this.emit("error", why);
	}

	get view(): View {
		return { ...this.cam.view };
	}
	/** look で決めた視点。人が動かすと、いつもの決まり（地面に寄せる・傾きの上限）に戻る */ private posed_: View | null = null;
	/** 目を、その場所と向きに置く（地球だけ）。地面に合わせて高さを直さず、傾きの上限も掛けない。ほかの地図のプログラムのカメラを写す時に。null＝画角も傾きも、いつもの決まりに戻す */
	look(g: Gaze | null): void {
		if (!g) {
			const { cam } = this;
			cam.fov = FOV;
			cam.roll = 0;
			cam.maxZoom = byId.get(this.body)!.maxZoom;
			cam.view = cam.fix(cam.view);
			this.settle = true;
			return this.wake();
		}
		if (this.home !== EARTH || this.flat || this.trip) throw new Error("look needs the globe of the Earth");
		this.stand(null);
		this.stopFlight();
		this.settle = false;
		const { cam } = this;
		if (g.fov) cam.fov = clamp(g.fov, 1, 150) * D2R;
		cam.maxZoom = NEAREST;
		cam.roll = (g.roll ?? 0) * D2R;
		cam.height = g.height;
		cam.view = this.posed_ = {
			lon: wrapLon(g.lon),
			lat: clamp(g.lat, -90, 90),
			zoom: Math.log2((metersPerPixel(0) * (cam.h / 2 / Math.tan(cam.fov / 2))) / Math.max(1, g.distance)),
			pitch: clamp(g.pitch, 0, 179),
			bearing: wrapLon(g.bearing),
		};
		this.wake();
	}
	/** 今の目の置き方（look に渡せる形） */
	get gaze(): Required<Gaze> {
		this.use();
		const { cam } = this,
			{ lon, lat, bearing, pitch } = cam.view;
		return {
			lon,
			lat,
			bearing,
			pitch,
			height: cam.height,
			distance: cam.eye().dist,
			roll: cam.roll / D2R,
			fov: cam.fov / D2R,
		};
	}
	/** すぐに移る */
	jumpTo(v: Partial<View>, body = this.body): void {
		this.stand(null);
		this.use();
		this.stopFlight();
		if (this.flat && (body !== "earth" || (v.zoom ?? 0) > CHART_MAX)) this.open_(0);
		if (body !== this.body && byId.has(body)) {
			this.enter(body);
			this.cam.view = this.cam.fix(this.arrival());
		}
		this.cam.roll = 0;
		this.cam.view = this.cam.fix({ ...this.cam.view, ...v });
		this.settle = true;
		this.wake();
	}
	/** 飛んで行く。着いたら（または途中で止められたら）解決する */
	flyTo(v: Partial<View>): Promise<void> {
		this.stand(null);
		if (this.flat && (v.zoom ?? 0) > CHART_MAX + 0.01) return this.setFlat(false).then(() => this.flyTo(v)); // 平らな地図より寄る所へは、地球儀で行く
		this.use();
		this.stopFlight();
		const to = this.cam.fix({ ...this.cam.view, ...v });
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
			this.jumpTo(to);
			return Promise.resolve();
		}
		return new Promise((done) => {
			this.fly = { t0: performance.now(), f: flight(this.cam.view, to, this.cam.h), done };
			this.settle = true;
			this.expect(to);
			this.wake();
		});
	}
	/** これから行く所のタイルを先に読む（jumpTo を続けて動かす時に。flyTo は自分でする）。その間、今の所は粗いタイルしか読まない。null＝やめる */
	expect(v: View | null): void {
		this.wake();
		if (!v) {
			this.dest = null;
			this.tiles?.aim(null);
			return;
		}
		const to = this.cam.fix(v),
			c = new Camera(to, this.cam.maxPitch);
		c.maxZoom = this.cam.maxZoom;
		c.view = to;
		c.w = this.cam.w;
		c.h = this.cam.h;
		c.flat = this.cam.flat;
		c.height = this.tiles?.heightAt(to.lon, to.lat) ?? 0;
		this.dest = c;
	}
	private dest: Camera | null = null;
	private stopFlight(): void {
		const f = this.fly;
		this.fly = this.dest = null;
		this.tiles?.aim(null);
		f?.done();
		const t = this.trip;
		if (t) {
			this.trip = null;
			this.cam.free = null;
			this.cam.view = t.to;
			t.done();
		}
	}
	/** 言語ごとの地名の表：置き場・読んだ言語・読んでいる最中か */
	private wordsAt: string | null = null;
	private worded = "";
	private wording = false;
	/** 引いた時の地名（束が全部の言語を持つ）より寄ったら、その言語の表を 1 度だけ読む。来るまでと、読めない時は、束の名前だけで出す */
	private readWords(): void {
		const { lang, wordsAt } = this;
		if (!wordsAt || this.worded === lang || this.home !== EARTH || this.cam.view.zoom < PLACES.city.from - 0.5) return;
		this.worded = lang;
		this.wording = true;
		void import("./words.ts")
			.then((m) => m.loadWords(wordsAt, lang))
			.then(
				(w) => w && this.lang === lang && this.labels.setLang(lang, w),
				(e) => this.emit("error", `place names (${lang}): ${e.message}`),
			)
			.finally(() => {
				if (this.lang === lang) this.wording = false;
				this.wake();
			});
	}
	setLang(lang: string): void {
		this.labels.setLang((this.lang = lang));
		this.worded = "";
		this.wording = false;
		this.streets.setLang(lang);
		this.lists.clear();
		this.loadNames();
		if (this.wordsReady) {
			this.wordsReady = null;
			void this.names();
		}
		this.wake();
	}
	/** 地面の高さ（m・読み込んだ一番細かいタイルから）。まだ無ければ null */
	heightAt(p: LonLat): number | null {
		this.use();
		return this.tiles?.heightAt(p[0], p[1]) ?? null;
	}
	private steepest: number;
	/** 傾きの上限（度）。null＝いつもの上限 */
	setMaxPitch(d: number | null): void {
		this.stopFlight();
		this.cam.maxPitch = d ?? this.steepest;
		this.cam.view = this.cam.fix(this.cam.view);
		this.wake();
	}
	private claimed: ((x: number, y: number) => void) | null = null;
	/** 押した点を、星・建物・地物を選ぶ代わりに受け取る（道具が使っている間）。null＝元に戻す */
	claim(f: ((x: number, y: number) => void) | null): void {
		this.claimed = f;
		if (f) this.unpick();
	}
	/** 地点の並びの標高（m）。画面の細かさによらず、点の間隔 step（m）に見合う段を読む。標高の無い星では 0 */
	elevations(points: LonLat[], step: number): Promise<Float32Array> {
		this.use();
		if (!this.tiles || !points.length) return Promise.resolve(new Float32Array(points.length));
		let order = 0;
		while (order < FINEST && tileSide(order) / 512 > step / 4) order++;
		const { pool } = this.tiles;
		return pool.ask(this.turn_++ % pool.size, "along", { order, points: new Float64Array(points.flat()) });
	}
	private turn_ = 0;
	/** 地点 → 画面（CSS px）。目の後ろは null */
	project(p: LonLat, h = this.heightAt(p) ?? 0): [number, number] | null {
		const s = toScreen(this.cam.eye(), ecef(p[0], p[1], h));
		return s && [s[0], s[1]];
	}
	/** 今の 1 コマの間使う、速い project：place() で作った点 → 画面（CSS px）。地球の裏側と目の後ろは null。tear＝平らな地図の左右の端をまたぐ線の見分け（2 点の x がこれより離れたら、またいでいる）。ring＝塗る輪：裏側の点は地球の縁へ寄せ、目の後ろは切る */
	projector(): { at(p: V3): [number, number] | null; ring(l: V3[]): [number, number][]; tear: number } {
		const eye = this.cam.eye(),
			k = 1 / (1 - F),
			e: V3 = [eye.pos[0], eye.pos[1], eye.pos[2] * k]; // 楕円体を球へ伸ばして、面が目を向いているかを見る
		const at = (p: V3): [number, number] | null => {
				if (!eye.flat) {
					const z = p[2] * k,
						a = p[0] - e[0],
						b = p[1] - e[1],
						c = z - e[2],
						l = a * a + b * b + c * c,
						t = -(e[0] * a + e[1] * b + e[2] * c) / l;
					if (t > 0 && t < 1 && (e[0] + a * t) ** 2 + (e[1] + b * t) ** 2 + (e[2] + c * t) ** 2 < A * A) return null;
				} // 目からの線が、先に地球へ入る（高い所の物は、縁の外にも見える）
				const s = toScreen(eye, p);
				return s && [s[0], s[1]];
			},
			tear = eye.flat ? ((Math.PI * A * 0.8) / eye.dist) * eye.focal : Infinity;
		return {
			tear,
			at,
			ring: (l) => {
				if (eye.flat) {
					const s = l.flatMap((p) => at(p) ?? []),
						q: [number, number][] = [];
					for (let i = 0; i < s.length; i += 2) q.push([s[i], s[i + 1]]);
					return q.some((p, i) => i && Math.abs(p[0] - q[i - 1][0]) > tear) ? [] : q;
				}
				const d2 = dot(e, e);
				let any = false;
				const c = l.map((p): V3 => {
						// 目の座標（右・上・前）
						const s: V3 = [p[0], p[1], p[2] * k],
							m = dot(s, e) / d2,
							near = (A * A) / d2,
							r = s.map((v, i) => v - e[i] * m) as V3,
							w = (A * Math.sqrt(Math.max(0, 1 - near))) / (len(r) || 1);
						const o =
								m >= near
									? ((any = true), p)
									: ([e[0] * near + r[0] * w, e[1] * near + r[1] * w, (e[2] * near + r[2] * w) / k] as V3),
							v = sub(o, eye.pos);
						return [dot(v, eye.right), dot(v, eye.up), dot(v, eye.fwd)];
					}),
					z0 = eye.dist * 1e-3,
					out: [number, number][] = [],
					put = (q: V3): void => {
						out.push([eye.w / 2 + (q[0] / q[2]) * eye.focal, eye.h / 2 - (q[1] / q[2]) * eye.focal]);
					};
				if (any)
					c.forEach((b, i) => {
						const a = c[(i || c.length) - 1];
						if (a[2] < z0 !== b[2] < z0) {
							const t = (z0 - a[2]) / (b[2] - a[2]);
							put([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, z0]);
						}
						if (b[2] >= z0) put(b);
					});
				return out;
			},
		};
	}
	/** 地点 → projector に渡す点 */
	place(p: LonLat, h = 0): V3 {
		this.use();
		return ecef(p[0], p[1], h);
	}
	/** もう 1 コマ描く */
	repaint(): void {
		this.wake();
	}
	/** 目の高さ（その星の楕円体から・m）。平らな世界地図では null */
	get altitude(): number | null {
		this.use();
		return this.flat ? null : this.cam.eye().alt;
	}
	/** 注視点から見た太陽の高さ（度・大気の曲がりは入れない）。太陽の上では null */
	get sunAltitude(): number | null {
		if (this.body === "sun") return null;
		this.use();
		this.space.place(this.body, this.time);
		return Math.asin(clamp(dot(unit(this.space.find("sun").at), frameAt(this.cam.view.lon, this.cam.view.lat).u), -1, 1)) * R2D;
	}
	/** 次のコマも続けて描く所か（"frame" の知らせの後に見る。false＝止まった） */
	get running(): boolean {
		return this.raf !== 0;
	}
	/** 画面 → 地点 [経度, 緯度, 高さ]。空は null */
	unproject(x: number, y: number): [number, number, number] | null {
		this.use();
		const p = this.march(x, y);
		return p && toLonLat(p);
	}
	get stats(): {
		tiles: number;
		megabytes: number;
		loading: number;
		drawn: number;
		/** GPU の 1 コマ（ms・ならし） */ gpuMs: number;
		scale: number;
		/** 影をきれいに描いているか（力のある端末） */ rich: boolean;
		frames: number;
		/** 黙って諦めた読み込みの数（今まで）と、最後の 1 件 */ missed: number;
		missedLast: string;
	} {
		const lost = missing();
		return {
			tiles: 0,
			megabytes: 0,
			loading: 0,
			...this.tiles?.stats,
			drawn: this.picked.ground.length,
			gpuMs: +this.gpuMs.toFixed(1),
			scale: SCALES[this.scale],
			rich: this.rich === true && !this.small && !this.lite,
			frames: this.frames,
			missed: lost.count,
			missedLast: lost.last,
		};
	}

	/** 建物の出どころの符号（Building.props.source）→ 名前とライセンス */
	buildingSources: Record<string, SourceNote> = {};
	private chosen: { order: number; npix: number; first: number; count: number; make: number; shape: Float64Array } | null = null;
	private seeking = false;
	private asked = 0;
	private touched: { feature: Feature; /** 印の頂点（地面の上） */ lines: { type: number; at: V3[] }[]; when: number } | null = null;
	/** 画面の点に見えている物を選ぶ：開いたファイルと重ねるデータの地物が先（"feature" が届く）、無ければ建物（色が変わり、"pick" が届く）。何も無ければ選ぶのをやめる */
	async pick(x: number, y: number): Promise<Building | null> {
		const mine = ++this.asked,
			spot = this.cutter && this.march(x, y),
			f = spot && this.cutter!.gone(spot) ? null : await this.touch(x, y);
		if (mine !== this.asked || this.dead) return null;
		if (f) {
			this.unpick();
			this.touched = { feature: f, lines: [], when: -Infinity };
			this.emit("feature", f);
			this.wake();
			return null;
		}
		const { tiles } = this,
			near = this.picked.buildings;
		if (!tiles || !near.length) {
			this.unpick();
			return null;
		}
		this.use();
		const eye = this.cam.eye(),
			dir = rayAt(eye, x, y),
			land = this.march(x, y),
			stand = this.least,
			far = land ? len(sub(land, eye.pos)) + 5 / Math.max(-dot(dir, unit(land)), 0.1) : 1e6; // 足形は地面と数 m ずれる
		const asks = near
			.filter((t) => {
				const s = t.sphere();
				return hitSphere(eye.pos, dir, s.c, s.r + BUILDINGS.highest) < far;
			})
			.map(async (t) => {
				const { make } = t,
					ask = (skip: number) =>
						tiles.pool.ask(tiles.pool.home(t), "pick", {
							order: t.order,
							npix: t.npix,
							eye: along(eye.pos, dir, skip),
							dir,
							stand,
							far: far - skip,
							make,
						});
				let skip = 0,
					h = await ask(0);
				// 切り抜かれて見えない所に当たったら、その先から探し直す
				for (let n = 0; h && n < 40 && this.cutter?.gone(along(eye.pos, dir, skip + h.t)); n++) {
					skip += h.t + 0.5;
					h = await ask(skip);
				}
				if (h) h.t += skip;
				if (h && this.cutter?.gone(along(eye.pos, dir, h.t))) return null;
				return h && { ...h, order: t.order, npix: t.npix, make };
			});
		const hits = (
			await Promise.all(asks).catch((e: Error) => {
				this.emit("error", `pick: ${e.message}`);
				return [];
			})
		)
			.flatMap((h) => (h ? [h] : []))
			.sort((a, b) => a.t - b.t);
		if (mine !== this.asked || this.dead) return null;
		if (!hits.length) {
			this.unpick();
			return null;
		}
		this.unpick();
		const { building, ...at } = hits[0];
		this.chosen = { ...at, shape: building.shape };
		this.emit("pick", building);
		this.wake();
		return building;
	}
	/** 開いたファイルか重ねるデータの、画面の点に在る地物（指先から 8 px まで） */
	private async touch(x: number, y: number): Promise<Feature | null> {
		if (this.body === "earth" && this.overlays_ && !this.flat_)
			for (const e of [...this.extras].reverse()) {
				const f = e.hit?.(x, y, this.cam.eye());
				if (f) return f;
			}
		if (this.body === "earth")
			for (const d of [...this.drawings].reverse()) {
				const f = d.hit?.(x, y);
				if (f) return f;
			}
		const own = this.body === "earth" && this.overlays_ ? await this.swarm_?.hit?.(x, y) : null;
		if (own) return own;
		if (
			(!this.local_ && !this.sheets.size && !this.overlayNames.length && this.mercator_?.type !== "vector") ||
			!this.overlays ||
			this.body !== "earth" ||
			!this.tiles
		)
			return null;
		this.use();
		const a = this.march(x, y),
			b = this.march(x + 6, y),
			sight = this.sightline(x, y, a) ?? undefined;
		if (!a && !sight) return null;
		const [lon, lat] = a ? toLonLat(a) : [NaN, NaN],
			reach = 8 * Math.min(a && b ? len(sub(b, a)) / 6 : Infinity, metersPerPixel(this.cam.view.zoom) * 4);
		return this.tiles.pool
			.ask(0, "touch", { lon, lat, reach, order: this.picked.ground.reduce((o, t) => Math.max(o, t.order), 0), sight })
			.then((f) => (f?.index === undefined ? f : { ...f, props: this.sheets.get(f.from!)?.(f.index) ?? {} }))
			.catch((e: Error) => {
				this.emit("error", `touch: ${e.message}`);
				return null;
			});
	}
	/** 立てた面を押すための、目からの線の上の点。end＝地面に当たった所（null＝空） */
	private sightline(x: number, y: number, end: V3 | null): Float64Array | null {
		const r = this.local_?.raise,
			eye = this.cam.eye();
		if (!r || eye.flat) return null;
		const dir = rayAt(eye, x, y),
			over = r.mode === "ground",
			ground = end ? toLonLat(end)[2] : (this.heightAt([this.cam.view.lon, this.cam.view.lat]) ?? 0);
		const top = r.high + r.lift + (over ? ground + 300 : 0),
			from = eye.alt < top ? 0 : rayEllipsoid(eye.pos, dir, top);
		if (from === null) return null;
		const to = end ? len(sub(end, eye.pos)) : from + Math.sqrt(2 * A * top),
			n = 600,
			out = new Float64Array(3 * n + 3);
		if (to <= from) return null;
		for (let i = 0; i <= n; i++) {
			const p = toLonLat(along(eye.pos, dir, from + ((to - from) * i) / n));
			out.set([p[0], p[1], over ? p[2] - (this.tiles?.heightAt(p[0], p[1]) ?? 0) : p[2]], 3 * i);
		}
		return out;
	}
	/** 選んだ地物の印：白い縁の青い線。頂点の高さは、細かい地面が届くので 0.5 秒ごとに読み直す */
	private mark(g: CanvasRenderingContext2D, still: boolean): void {
		const t = this.touched;
		if (!t || this.body !== "earth") return;
		const now = performance.now();
		if (still || now - t.when > 500) {
			t.when = now;
			const { roof } = t.feature;
			t.lines = t.feature.shapes.flatMap((s) =>
				s.parts.map((p) => {
					const at: V3[] = [],
						n = p.length / 2;
					for (let i = 0; i < n + (s.type === 2 ? 1 : 0); i++) {
						const q: LonLat = [p[2 * (i % n)], p[2 * (i % n) + 1]];
						at.push(this.place(q, roof ? roof.h + (roof.over ? (this.heightAt(q) ?? 0) : 0) : (this.heightAt(q) ?? 0)));
					}
					return { type: s.type, at };
				}),
			);
		}
		const { at, tear } = this.projector();
		g.save();
		g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
		g.lineCap = g.lineJoin = "round";
		g.beginPath();
		for (const l of t.lines) {
			let last: [number, number] | null = null;
			for (const p of l.at) {
				const s = at(p);
				if (s && l.type === 0) {
					g.moveTo(s[0] + 9, s[1]);
					g.arc(s[0], s[1], 9, 0, 7);
				} else if (s && last && Math.abs(s[0] - last[0]) < tear) g.lineTo(s[0], s[1]);
				else if (s) g.moveTo(s[0], s[1]);
				last = s;
			}
		}
		for (const [color, width] of [
			["#fff", 5],
			["#1f6fe5", 2.5],
		] as const) {
			g.strokeStyle = color;
			g.lineWidth = width;
			g.stroke();
		}
		g.restore();
	}
	/** 選んだ棟のタイルが、軽い箱と細かい形の間で替わった：同じ棟を、新しい網の中で探す */
	private seek(t: Tile): void {
		const c = this.chosen,
			{ make } = t,
			q = c && overhead(c.shape, { order: t.order, npix: t.npix, make });
		if (!c || !q || this.seeking || !this.tiles) return;
		this.seeking = true;
		void this.tiles.pool
			.ask(this.tiles.pool.home(t), "pick", q)
			.then(
				(h) => {
					if (this.chosen !== c) return;
					if (h) this.chosen = { ...c, first: h.first, count: h.count, make };
					else this.chosen = make & TALL ? { ...c, first: 0, count: 0, make } : null; // 引いた所の網には、低い棟が無い＝寄るまで色を付けない
				},
				() => {},
			)
			.finally(() => {
				this.seeking = false;
				this.wake();
			});
	}
	private chosenMesh(): Scene["chosen"] {
		const c = this.chosen,
			t = c && this.picked.buildings.find((t) => t.order === c.order && t.npix === c.npix);
		if (t && t.make !== c.make) {
			this.seek(t);
			return null;
		}
		return t && c.count ? { mesh: t.buildings!, first: c.first, count: c.count } : null;
	}
	/** 選ぶのをやめる */
	unpick(): void {
		this.asked++;
		if (this.touched) {
			this.touched = null;
			this.emit("feature", null);
			this.wake();
		}
		if (!this.chosen) return;
		this.chosen = null;
		this.emit("pick", null);
		this.wake();
	}
	/** 立つ棟の下限（m・style.ts の standing） */
	private get least(): number {
		return standing(this.cam.view.zoom, this.lite);
	}

	/** 半直線が地形に当たる所：楕円体までの間を刻み、下をくぐったら二分する */
	private march(x: number, y: number): V3 | null {
		const eye = this.cam.eye();
		if (eye.flat) return hitAt(eye, x, y);
		const d = rayAt(eye, x, y),
			at = (t: number) => along(eye.pos, d, t);
		const under = (t: number) => {
			const [lon, lat, h] = toLonLat(at(t));
			return h - (this.tiles?.heightAt(lon, lat) ?? 0);
		};
		const sea = hitAt(eye, x, y, -this.home.low),
			end = sea
				? Math.hypot(sea[0] - eye.pos[0], sea[1] - eye.pos[1], sea[2] - eye.pos[2])
				: Math.sqrt(2 * A * Math.max(eye.alt, 1)) * 1.5;
		let a = Math.max(0, Math.min(end, eye.alt - this.home.high)),
			b = a;
		if (under(a) < 0) a = 0;
		for (let i = 1; i <= 200; i++) {
			b = a + (end - a) * (i / 200) ** 2;
			if (under(b) <= 0) {
				let lo = a + (end - a) * ((i - 1) / 200) ** 2;
				for (let k = 0; k < 30; k++) {
					const m = (lo + b) / 2;
					if (under(m) > 0) lo = m;
					else b = m;
				}
				return at(b);
			}
		}
		return null;
	}
	private foot: (Stance & { ground: number }) | null = null;
	/** 人の目の高さに立つ（地球の街を歩く）。呼ぶたびに居場所と向きを替える。その間、地図の手と飛行は受けない。null＝立つのをやめ、少し上から見る */
	stand(s: Stance | null): void {
		const { foot, cam } = this;
		if (s && (this.flat || this.trip || this.fold || this.posing || !this.tiles)) throw new Error("the map is moving");
		if (!s && !foot) return;
		if (s) {
			if (!foot) {
				this.stopFlight();
				this.unpick();
				cam.maxPitch = 150;
				cam.maxZoom = 24;
				this.input.locked = true;
			}
			this.foot = { ...s, look: clamp(s.look, -60, 80), ground: foot?.ground ?? this.tiles!.heightAt(s.lon, s.lat) ?? cam.height };
		} else {
			this.foot = null;
			cam.maxPitch = this.steepest;
			cam.maxZoom = byId.get(this.body)!.maxZoom;
			this.input.locked = false;
			cam.view = cam.fix({ lon: foot!.lon, lat: foot!.lat, zoom: 18, pitch: 60, bearing: foot!.bearing });
			cam.height = foot!.ground;
			this.settle = true;
		}
		this.wake();
	}
	get standing(): boolean {
		return !!this.foot;
	}
	/** 地点の、地面から up m の所から、方位 bearing へ水平に進んで建物に当たるまでの m（無ければ Infinity）。描いてある建物だけを見る */
	async wall(at: LonLat, up: number, bearing: number): Promise<number> {
		const { tiles } = this,
			near = this.picked.buildings;
		if (!tiles || !near.length) return Infinity;
		this.use();
		const eye = ecef(at[0], at[1], (this.heightAt(at) ?? 0) + up),
			{ e, n } = frameAt(at[0], at[1]),
			b = bearing * D2R,
			dir = along([e[0] * Math.sin(b), e[1] * Math.sin(b), e[2] * Math.sin(b)], n, Math.cos(b)),
			far = 50;
		const hits = await Promise.all(
			near
				.filter((t) => {
					const s = t.sphere();
					return hitSphere(eye, dir, s.c, s.r + BUILDINGS.highest) < far;
				})
				.map((t) =>
					tiles.pool.ask(tiles.pool.home(t), "pick", {
						order: t.order,
						npix: t.npix,
						eye,
						dir,
						stand: this.least,
						far,
						make: t.make,
					}),
				),
		);
		return Math.min(Infinity, ...hits.map((h) => (h ? h.t : Infinity)));
	}
	private clearance(): number {
		const e = this.cam.eye(),
			[lon, lat, h] = toLonLat(e.pos);
		return h - (this.tiles?.heightAt(lon, lat) ?? 0);
	}

	private resize(): void {
		if (this.posing) return; // 刷り終えてから
		const w = Math.max(1, this.el.clientWidth),
			h = Math.max(1, this.el.clientHeight);
		this.cam.w = w;
		this.cam.h = h;
		this.text.width = Math.round(w * this.dpr);
		this.text.height = Math.round(h * this.dpr);
		this.wake();
	}
	private wake(): void {
		this.idle = false;
		this.dirty = true;
		if (!this.raf && !this.dead && !this.posing) this.raf = requestAnimationFrame((t) => this.tick(t));
	}

	private tick(now: number): void {
		this.raf = 0;
		if (this.early(now)) {
			this.raf = requestAnimationFrame((t) => this.tick(t));
			return;
		}
		this.drawnAt = now;
		this.use();
		const ms = clamp(now - this.last, 1, 50);
		this.last = now;
		if (this.fly) {
			const { t0, f } = this.fly,
				t = clamp((performance.now() - t0) / f.ms, 0, 1),
				ease = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
			this.cam.view = this.cam.fix(f.at(ease));
			if (t >= 1) this.stopFlight();
		}
		if (this.trip) {
			const { t0, f, to } = this.trip,
				t = clamp((performance.now() - t0) / f.ms, 0, 1),
				e = (this.cam.free = f.at(t)),
				[lon, lat] = toLonLat(e.pos);
			this.cam.view = { ...to, lon, lat, zoom: Math.log2((metersPerPixel(0) * e.focal) / e.dist) };
			if (t >= 1) this.stopFlight();
		}
		if (this.fold) {
			const { t0, to, done } = this.fold,
				all = FOLD_MS + PEEL_MS,
				ms = clamp(performance.now() - t0, 0, all),
				at = to ? ms : all - ms,
				k = Math.max(0, at - PEEL_MS) / FOLD_MS;
			this.cam.flat = Math.max(1e-6, Math.min(at / PEEL_MS, 1) * PEEL) + (1 - PEEL) * k * k * k * (k * (6 * k - 15) + 10);
			if (ms >= all) {
				this.fold = null;
				this.cam.flat = to;
				this.settle = true;
				done();
			}
		}
		this.advance();
		const dirty = this.dirty;
		this.dirty = false;
		this.input.tick(ms);
		this.follow(ms);
		const v = this.cam.view,
			key = JSON.stringify(v),
			moved = key !== this.lastView;
		this.lastView = key;
		if (moved) this.movedAt = now;
		const busy = !!this.fly || !!this.trip || !!this.fold || this.input.active || now - this.movedAt < REST_MS;
		const { eye, scene } = this.compose();
		// 時刻だけが進む間は、地図の絵はそのまま残し、上に描く物だけを描き直す。日の向きは、1 分進むごとに直す
		const still = !dirty && !moved && !busy && !this.dirty && Math.abs(this.time - this.paintedAt) < 60000;
		scene.keep = !still && !this.sight.busy && this.sight.on;
		if (!still) {
			this.paint(eye, scene, busy);
			this.paintedAt = this.time;
			this.watchPace(now, busy);
		}
		const fading = this.write(this.g, eye, scene, false);
		if (scene.keep)
			this.sight
				.send((a) => this.gpu.behind(a))
				.then(
					(again) => {
						if (again && !this.dead) this.wake();
					},
					(e) => {
						if (!this.dead) this.emit("error", `sight: ${(e as Error).message}`);
					},
				);
		clearTimeout(this.clock);
		if ((scene.sky || (this.home === EARTH && this.light_)) && this.time_ === null) this.clock = setTimeout(() => this.wake(), 30000); // 実時間：自転の分だけ空が回る
		this.emit("frame", undefined);
		if (moved) this.emit("move", this.view);
		clearTimeout(this.rest);
		if (busy) this.rest = setTimeout(() => this.wake(), REST_MS + 10);
		if (
			this.fly ||
			this.trip ||
			this.fold ||
			this.input.active ||
			fading ||
			moved ||
			this.picked.fading ||
			this.growing(scene) ||
			this.gpu.stale
		)
			this.wake();
		else if (!busy && !this.picked.missing && !this.stats.loading && !this.swarm_?.busy && !this.idle) {
			this.idle = true;
			if (this.finer) void this.gpu.refine();
			this.emit("idle", this.view);
		}
		if (this.rate_ && !this.raf && !this.dead) this.raf = requestAnimationFrame((t) => this.tick(t)); // 時刻が進む間
	}
	private paint(eye: Eye, scene: Scene, busy: boolean): void {
		const k = this.dpr * (busy ? SCALES[this.scale] : 1),
			w = Math.max(1, Math.round(this.cam.w * k)),
			h = Math.max(1, Math.round(this.cam.h * k));
		if (this.canvas.width !== w || this.canvas.height !== h) {
			this.canvas.width = w;
			this.canvas.height = h;
		}
		this.gpu.render(eye, scene, w, h, busy ? 1 : 4);
		this.frames++;
		const town = scene.shade > 0 && scene.buildings.length > 0 && !this.small && !this.lite,
			at = performance.now(),
			since = at - this.lastPaint;
		this.lastPaint = at;
		if (!busy || since > 400) this.streak = 0;
		else {
			this.streak++;
			this.gap += (since - this.gap) * 0.05;
		}
		if (town && this.rich === null && this.scale === 0 && this.streak > RICH.run && this.gap < RICH.smooth) this.rich = true;
		if ((!busy && !(town && this.rich === null)) || this.timing) return;
		// GPU が 1 コマを終えるまでを測る（画面の更新の間隔では、30 Hz の画面と遅い GPU を見分けられない）
		this.timing = true;
		const t = performance.now();
		void this.gpu.done().then(
			() => {
				this.timing = false;
				const ms = performance.now() - t;
				if (town && this.rich === null) {
					this.ease += (ms - this.ease) * 0.15;
					if (this.ease < RICH.ease) {
						this.rich = true;
						this.wake();
					}
				}
				if (!busy) return;
				this.gpuMs += (ms - this.gpuMs) * 0.15;
				const slow = this.gpuMs > SLOW_MS && this.gap > RICH.late;
				if (slow && town && this.rich) {
					this.rich = false; // 絵を粗くする前に、影を元に戻す
					this.gpuMs = (SLOW_MS + FAST_MS) / 2;
					return;
				}
				const to = clamp(this.scale + (slow ? 1 : this.gpuMs < FAST_MS ? -1 : 0), 0, SCALES.length - 1);
				if (to !== this.scale) {
					this.scale = to;
					this.gpuMs = (SLOW_MS + FAST_MS) / 2;
				}
			},
			() => {},
		);
	}
	/** 注視点の高さ：開いた時・飛ぶ時は地面へなめらかに寄せる。手で動かす間は据え置き、止まったら見えている地面へ付け直す（目は動かない） */
	private follow(ms: number): void {
		const { lead } = this;
		if (lead) {
			const { view, height, flat, maxZoom, roll, fov } = lead.cam;
			Object.assign(this.cam, { view, height, flat, maxZoom, roll, fov });
			this.time_ = lead.time_;
			return;
		}
		if (this.trip || this.flat || (this.posed_ && this.posed_ === this.cam.view)) return;
		const { cam } = this,
			v = cam.view,
			{ foot } = this;
		if (foot) {
			// 目から REACH m 先を注視点にする。見下ろす向きが負＝見上げる
			const { lon, lat, bearing, look, eye } = foot,
				g = this.tiles?.heightAt(lon, lat) ?? foot.ground,
				near = Math.abs(g - foot.ground) < 0.01;
			foot.ground = near ? g : foot.ground + (g - foot.ground) * (1 - Math.exp(-ms / 120));
			if (!near) this.wake();
			const o = ecef(lon, lat),
				{ e, n } = frameAt(lon, lat),
				b = bearing * D2R,
				p = look * D2R,
				far = REACH * Math.cos(p),
				to = toLonLat(along(along(o, e, Math.sin(b) * far), n, Math.cos(b) * far));
			cam.view = cam.fix({
				lon: to[0],
				lat: to[1],
				zoom: Math.log2((metersPerPixel(0) * cam.eye().focal) / REACH),
				pitch: 90 - look,
				bearing,
			});
			cam.height = foot.ground + eye - REACH * Math.sin(p);
			return;
		}
		if (this.settle) {
			const g = this.tiles?.heightAt(v.lon, v.lat) ?? null;
			if (g !== null && Math.abs(g - cam.height) > 0.05) {
				cam.height += (g - cam.height) * (this.fly ? 1 - Math.exp(-ms / 150) : 1);
				this.wake();
			}
		} else if (!this.input.active && this.tiles && this.cam.radius > 60) {
			const p = this.march(cam.w / 2, cam.h / 2);
			if (p && Math.abs(toLonLat(p)[2] - cam.height) > Math.max(1, cam.eye().dist * 0.002)) cam.aimAt(p);
		}
		const c = this.clearance();
		if (c < MIN_CLEARANCE) cam.height += MIN_CLEARANCE - c;
	}
	/** 地球の細かい絵を使うか：引いた地球と、広い範囲の夜の灯だけに効く。低スペックモードと、通信を節約する設定では読まない */
	private get finer(): boolean {
		const net = (navigator as { connection?: { saveData?: boolean } }).connection;
		return this.body === "earth" && this.cam.view.zoom < FINE_BELOW && !this.lite && !net?.saveData;
	}
	/** 空の材料が届き、星の束が開いているか */
	private backdrop(s: Scene): boolean {
		return (
			(!this.high || (!!s.sky && this.gpu.settled(s.sky))) && (!this.terrains[this.body] || !!this.tiles || !this.site.credit.length)
		);
	}
	/** 今の視点の絵が、見せられるまで揃うのを待つ：地面と空は全部、建物や字は、その後 extra ms まで。3 秒の間なにも届かなければ（通信が無い時など）、在る物で始める。長くても wait ms で終わる。progress＝揃った割合（減らない） */
	async ready(progress: (share: number) => void = () => {}, wait = 10000, extra = 1500): Promise<void> {
		const t0 = performance.now();
		let most = 1,
			share = 0,
			since = 0,
			before = -1,
			came = t0;
		for (;;) {
			const { scene } = this.compose(),
				{ missing, bare } = this.picked,
				back = this.backdrop(scene),
				now = performance.now(),
				left = missing + (back ? 0 : 4);
			if (left !== before) {
				before = left;
				came = now;
			}
			most = Math.max(most, left);
			progress((share = Math.max(share, 1 - left / most)));
			if (back && !bare) since ||= now;
			if (this.dead || !left || (since && now - since > extra) || (this.picked.ground.length && now - came > 3000) || now - t0 > wait)
				break;
			await new Promise((r) => setTimeout(r, 50));
		}
		progress(1);
		this.wake();
	}
	/** 届いたばかりの物が、まだ伸びている */
	private growing(s: Scene): boolean {
		return this.gathering || [...s.buildings, ...s.props].some((d) => s.now - d.born < GROW_MS);
	}
	private raising = false;
	/** 山の影：要る所と太陽の向きで作り直しを頼み、今在る物の効き（0〜1）を返す。できるまでは前の物のまま。力の足りない端末では使わない */
	private crests(eye: Eye, sun: V3, day: boolean): number {
		const { gpu, tiles } = this,
			on =
				day && this.ridges_ && !this.small && !this.lite && tiles
					? smoothstep(RIDGE.show[0], RIDGE.show[1], this.cam.view.zoom) * +(sunStrength(sun, eye.ground) > 0)
					: 0;
		if (!on) return 0;
		const need = eye.dist * Math.max(0.9, (0.55 * eye.w) / eye.focal),
			half = Math.max(RIDGE.least, 2 ** Math.ceil(Math.log2(need * 1.5))),
			old = gpu.ridge,
			at = along(eye.pos, eye.fwd, eye.dist);
		if (
			!this.raising &&
			!(old?.half === half && len(sub(at, ecef(old.lon, old.lat))) < half * 0.35 && dot(old.sun, sun) > Math.cos(RIDGE.turn * D2R))
		) {
			// 太陽だけが動いた時は、真ん中を変えない＝標高の格子を使い回す
			const stay = old?.half === half && len(sub(at, ecef(old.lon, old.lat))) < half * 0.35,
				[lon, lat] = stay ? [old.lon, old.lat] : toLonLat(at);
			this.raising = true;
			tiles!
				.ridge({ lon, lat, half, sun })
				.then(
					(r) => {
						if (!this.dead) gpu.setRidge(r);
					},
					(e: Error) => {
						// 読めなければ、この所の分は影なしで済ませる（毎コマ頼み直さない）
						const none: V3 = [0, 0, 0];
						gpu.setRidge({ lon, lat, half, sun, any: false, data: new Uint16Array(0), x: none, y: none, u: none, fall: 0 });
						this.emit("error", `ridge: ${e.message}`);
					},
				)
				.finally(() => {
					this.raising = false;
					if (!this.dead) this.wake();
				});
		}
		return on;
	}
	private compose(now = performance.now()): { eye: Eye; scene: Scene } {
		const eye = this.cam.eye(),
			clearance = Math.max(this.clearance(), 1),
			{ zoom: z, pitch } = this.cam.view,
			tilt = smoothstep(1, 8, pitch);
		const { home, tiles } = this,
			earth = home === EARTH;
		this.space.place(home.id, this.time);
		if (earth) for (const d of this.drawings) d.step?.(this.time);
		// 地図の夜は、空に恒星が出る。引いた時と同じ支度が要る
		const sun = home.id === "sun" ? ([0, 0, 1] as V3) : unit(this.space.find("sun").at),
			low = dot(sun, unit(eye.pos)),
			stars = earth && this.light_ ? 1 - smoothstep(...(NIGHT.dusk as [number, number]), low) : 0,
			high = (this.high = !earth || eye.alt > SPACE_FROM || stars > 0);
		if (high) this.openSky();
		// 引いた地球は写真（昼・夜・雲）。写真だけの間は、地図のタイルを選びも頼みもしない（替わる少し手前からは、先に読んでおく）
		const spread = eye.flat?.t ?? 0,
			photo =
				(1 - smoothstep(0, PEEL, spread)) *
				(earth && high && this.gpu.hasPhoto && !this.dressed
					? 1 - clamp((z - this.ball[0]) / (this.ball[1] - this.ball[0]), 0, 1)
					: 0),
			sat = earth && this.satellite && !this.dressed ? 1 - smoothstep(...SATELLITE.fade, z) : 0;
		this.gathering = false;
		this.overcast = earth && this.clouds_ && !spread && photo < 1;
		// 写真の地球の雲も、サーバーの 1 枚が在れば今の雲（実時間の時だけ）
		this.awaited = this.overcast || (photo > 0 && !!this.server);
		if (!this.awaited) this.airy = false;
		const share = this.awaited ? this.cloudy(eye, !this.overcast) : 0,
			air = photo > 0 && this.weather?.read.global ? share : 0;
		if (tiles && (photo < 1 || spread > 0 || z > this.ball[0] - 0.4 || this.dressed) && this.cam.radius > 1.5) {
			if (this.dest) tiles.aim(this.dest.eye(), this.dest.view.zoom);
			tiles.lite = this.lite;
			tiles.setPave(earth && this.lite && !this.theme_ && this.shown_.road && this.shown_.rail); // 配色と、道・鉄道の入り切りは、線で描く時だけ効く
			const picked = tiles.pick(eye, z, clearance, now);
			tiles.pump();
			this.picked = photo < 1 || spread > 0 ? picked : NONE;
		} else {
			this.picked = NONE;
			if (tiles) tiles.off = true;
			if (tiles?.stats.loading) tiles.land();
		} // 着地を済ませないと、止まった事にならない（URL が書かれない）
		// 下敷きが在る間は、細かい段を先に描き、その画素に粗い段を重ねない（それより粗い地面も同じ列に入れる＝下敷きを突き抜けない）。奥行きは変えない＝建物の埋めた足元が地面の上に出ない
		const { backs, deep } = this.picked,
			ground = [...this.picked.ground, ...backs]
				.map((t, i) => ({
					mesh: t.mesh!,
					back: i >= this.picked.ground.length,
					fade: t.fade,
					rank: t.order <= deep ? t.order + 1 : 255,
					copy: false,
					coarse: this.lite && t.order >= LITE.flat[0] && t.relief < LITE.flat[1] * tileSide(t.order),
					r: t.sphere().r,
					zooms: this.zooms(eye, t),
					t,
				}))
				.flatMap((g) => (eye.flat && torn(chartSpan(eye.flat, g.t.sphere())) ? [g, { ...g, copy: true }] : [g]))
				.sort((a, b) => b.rank - a.rank);
		const chosen = this.chosenMesh(),
			fine = earth && this.models?.view(this.cam.view, this.picked.buildings, now),
			mark = fine && chosen ? fine.owner(chosen.mesh, chosen.first) : null;
		const models: Posed[] = fine ? fine.models.map((mesh) => ({ mesh, chosen: mesh === mark })) : [],
			holes: Scene["holes"] = new Map(fine ? fine.holes : []);
		const specks = (earth && !spread && photo < 1 && this.overlays_ && this.swarm_?.pick(eye, now)) || [];
		if (earth && !spread && photo < 1) {
			models.push(...this.posed());
			if (this.overlays_) models.push(...(this.swarm_?.posed ?? []));
			for (const { solids: q, buildings } of this.picked.solids) {
				if (q!.mesh) models.push({ mesh: q!.mesh, chosen: false });
				if (buildings && q!.cover.length) holes.set(buildings, [...(holes.get(buildings) ?? []), ...q!.cover]);
			}
		}
		this.sight.on =
			earth &&
			!eye.flat &&
			z >= riseFrom(this.lite) &&
			pitch > SIGHT.pitch &&
			(z < BUILDINGS.feet || pitch < LABEL_TILT_FADE[1]) &&
			this.picked.buildings.length > 0;
		const standing = [...this.picked.buildings, ...this.picked.trees, ...this.picked.power, ...this.picked.solids];
		return {
			eye,
			scene: {
				finish: spread ? undefined : (this.finish_ ?? undefined),
				windows: +(earth && this.windows_),
				windowsLit: windowsLit(sun, eye.ground),
				ahead: this.ahead && !spread,
				small: this.small,
				rich: this.rich === true,
				ridge: this.crests(eye, sun, earth && this.light_ && !spread && !this.cutter && photo < 1),
				lite: this.lite,
				cut: spread ? undefined : this.cutter,
				shade: earth && this.light_ && !spread && !this.cutter ? sunStrength(sun, eye.ground) : 0,
				reach: standing.reduce((r, t) => Math.max(r, t.sphere().r), 0),
				over: earth && this.overlays,
				lineless: earth && this.overlays && !!this.mercator_?.sheet?.covers,
				keep: this.sight.on,
				clouds:
					this.overcast && this.gpu.openClouds()
						? share * (CLOUDS.alpha[0] + (CLOUDS.alpha[1] - CLOUDS.alpha[0]) * smoothstep(...CLOUDS.thin, z)) * (1 - photo)
						: 0,
				specks,
				veil: earth && !spread ? this.veils(photo >= 1) : undefined,
				graticule:
					earth && this.graticule
						? GRATICULE.alpha *
							smoothstep(...GRATICULE.from, z) *
							(1 - smoothstep(...GRATICULE.to, z)) *
							(spread < 0.5 ? 1 - smoothstep(0, PEEL, spread) : smoothstep(0.995, 1, spread))
						: 0,
				models,
				holes,
				ground,
				green: lastZoom(GREENS.order - 1, this.dpr),
				buildings: this.picked.buildings.map((t) => t.buildings!),
				chosen,
				props: [...this.picked.trees.map((t) => t.trees!), ...this.picked.power.map((t) => t.power!)],
				now,
				grow: [smoothstep(...TREES.grow, z) * tilt, smoothstep(...WIRES.rise, z) * tilt, smoothstep(...WIRES.show, z)],
				bare: !earth,
				satellite: sat,
				photo,
				air,
				light: sun,
				sunlit: this.light_ ? 1 : 0,
				lamps: 1 - smoothstep(...(NIGHT.lamps as [number, number]), z),
				night: home.id === "moon" ? LIGHT.earthshine * this.earthPhase() : LIGHT.night,
				sky:
					high && this.gpu.hasSpace
						? this.alone(
								this.space.view(
									eye,
									home,
									photo,
									!!tiles && ground.length > 0 && !this.picked.missing,
									earth ? Math.max(smoothstep(SPACE_FROM, SPACE_FROM * 10, eye.alt), stars) : 1,
									this.light_,
								),
								spread,
							)
						: null,
				stand: this.least,
				clearance: this.posed_ === this.cam.view ? Math.min(clearance, eye.dist) : clearance, // 空の高い所の物のすぐ傍に、目を置ける
			},
		};
	}

	/** タイルの一番遠い所と近い所の zoom（shaders.ts の F.more.x − log2(距離) と同じ）。開きかけの平らな地図では絞らない */
	private zooms(eye: Eye, t: Tile): [number, number] {
		if (eye.flat) return [-Infinity, Infinity];
		const { c, r } = t.sphere(),
			d = len(sub(c, eye.pos)),
			x = Math.log2(metersPerPixel(0) * eye.focal),
			// 遠くの道を細くする分（shaders.ts の ROAD と同じ式）
			thin = (z: number): number => (this.lite ? z - LITE.slim * Math.max(0, x - Math.log2(1.3 * eye.dist) - z) : z);
		return [thin(x - Math.log2(d + r)), d > r ? thin(x - Math.log2(d - r)) : Infinity];
	}
	/** 平らな世界地図に宇宙は要らない：開き始めたら天体と軌道を外し、恒星と星座線は開くにつれて消す */
	private alone(s: Sky, spread: number): Sky {
		if (!this.planets) {
			const near = ({ body: { id } }: { body: BodyInfo }): boolean => id === "sun" || id === "moon" || id === this.home.id;
			s = { ...s, balls: s.balls.filter(near), dots: [], orbits: [] };
		}
		return spread
			? {
					...s,
					balls: s.balls.filter((b) => b.body === EARTH),
					dots: [],
					orbits: [],
					stars: s.stars * (1 - smoothstep(0, 0.6, spread)),
				}
			: s;
	}

	/** 月から見た地球の満ち具合（0＝新・1＝満） */
	private earthPhase(): number {
		const d = new Date(this.time),
			m = bodyPos("moon", d),
			e = bodyPos("earth", d),
			g: V3 = [m[0] - e[0], m[1] - e[1], m[2] - e[2]];
		return (1 - dot(unit(e), unit(g))) / 2;
	}
	/** 字を描く（地名・線の名前・空）。まだ現れる途中の字が在れば true */
	private write(g: CanvasRenderingContext2D, eye: Eye, scene: Scene, still: boolean): boolean {
		const { zoom, pitch } = this.cam.view,
			sun = this.home === EARTH && this.light_ && (this.flat || zoom > this.ball[0]) ? scene.light : undefined,
			dim = this.dark,
			dusk = NIGHT.words;
		const earth = this.home === EARTH,
			shown = earth ? this.shown_ : undefined,
			theme = earth && this.theme_ ? THEMES[this.theme_] : null;
		this.readWords();
		this.sight.begin();
		const cut = this.cutter;
		const a = this.labels.draw(
			g,
			eye,
			zoom,
			pitch,
			this.named,
			this.dpr,
			still,
			(a, b) => this.tiles?.heightAt(a, b) ?? null,
			sun,
			dim,
			this.sight,
			shown,
			theme,
			cut && ((p) => cut.gone(p)),
		);
		this.mark(g, still);
		const b =
			!eye.flat &&
			this.streets.draw(
				g,
				eye,
				zoom,
				pitch,
				this.picked.streets.map((t) => t.streets!),
				this.dpr,
				this.labels.boxes,
				this.labels.veil,
				still,
				(p) => dim || (!!sun && dot(unit(p), sun) < dusk),
				this.sight,
				shown,
				theme,
				cut && ((p) => cut.gone(p)),
				this.tiles?.pave ? 1.6 : undefined,
			);
		if (this.home === EARTH)
			for (const d of this.drawings) {
				g.save();
				g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
				d.draw(g, still);
				g.restore();
			}
		this.skyNames(g, eye, scene);
		return a || b;
	}
	private skyNames(g: CanvasRenderingContext2D, eye: Eye, s: Scene): void {
		const a = this.home === EARTH ? 1 - smoothstep(1, 2, this.cam.view.zoom) : 1;
		if (!s.sky || eye.flat) return;
		const boxes = a > 0 && this.planets ? this.space.names(g, eye, this.home, (id) => this.words[id] ?? byId.get(id)!.name, a) : [];
		if (this.figuresOn) this.marks?.draw(g, eye, s.sky, (x, y) => this.space.covers(x, y), boxes);
	}
	/** 今の視点を 1 枚の絵にする。wait＝見える物が全部届くまで待つ（ms・既定 30 秒まで） */
	async snapshot({ labels = true, wait = 30000 }: { labels?: boolean; wait?: number } = {}): Promise<HTMLCanvasElement> {
		const end = performance.now() + wait;
		for (;;) {
			this.use();
			this.follow(1000);
			const { scene } = this.compose();
			if (
				(this.backdrop(scene) &&
					(!this.figuresOn || !!this.marks) &&
					(!NAMED.has(this.body) || !!this.lists.get(this.body)?.places) &&
					!this.picked.missing &&
					!this.wording &&
					!this.stats.loading &&
					!this.models?.busy &&
					!this.gpu.sewing &&
					!this.gpu.molding &&
					(!this.awaited || (!!this.weather?.read.settled && !this.gathering))) ||
				performance.now() > end
			)
				break;
			await new Promise((r) => setTimeout(r, 30));
		}
		const { eye, scene } = this.compose(Infinity),
			w = Math.round(this.cam.w * this.dpr),
			h = Math.round(this.cam.h * this.dpr),
			im = await this.gpu.snapshot(eye, scene, w, h);
		const out = document.createElement("canvas"),
			over = document.createElement("canvas");
		out.width = over.width = w;
		out.height = over.height = h;
		const g = out.getContext("2d")!;
		g.putImageData(im, 0, 0);
		if (labels && scene.keep) {
			const { sight, gpu } = this;
			for (let i = 0; i < 3; i++) {
				this.write(over.getContext("2d")!, eye, scene, true);
				if (!(await sight.send((a) => gpu.behind(a)))) break;
			}
		}
		if (labels) {
			this.write(over.getContext("2d")!, eye, scene, true);
			g.drawImage(over, 0, 0);
		}
		for (const f of this.stamps) {
			g.save();
			g.scale(this.dpr, this.dpr);
			f(g);
			g.restore();
		}
		return out;
	}
	/** 画面とは別の大きさで、視点を替えながら何枚も写す（動画）。写す間、画面は前の絵のまま止まる。frame の wait＝見える物が届くのを待つ上限（ms） */
	studio<T>(
		{ w, h, ratio }: { w: number; h: number; ratio: number },
		f: (frame: (v: View, wait: number) => Promise<HTMLCanvasElement>) => Promise<T>,
	): Promise<T> {
		return this.pose({ zoom: this.cam.view.zoom, w, h, ratio, light: this.light_ }, (cam) =>
			f((v, wait) => {
				cam.view = cam.fix(v);
				this.settle = true;
				return this.snapshot({ wait });
			}),
		);
	}
	private stamps = new Set<(g: CanvasRenderingContext2D) => void>();
	private posing = false;
	/** 写し（snapshot・plan）の上に、道具の線などを描き足す（CSS px）。戻り値＝やめる */
	stamp(f: (g: CanvasRenderingContext2D) => void): () => void {
		this.stamps.add(f);
		return () => {
			this.stamps.delete(f);
		};
	}
	/** 画面とは別の大きさで、今の中心を真上から北を上に写す（紙に刷る絵）。w・h＝CSS px、ratio＝1 CSS px の画素の数。写す間、画面は前の絵のまま止まる。corners＝左上・右上・左下・右下の [経度, 緯度] */
	async plan({
		zoom,
		w,
		h,
		ratio,
	}: {
		zoom: number;
		w: number;
		h: number;
		ratio: number;
	}): Promise<{ canvas: HTMLCanvasElement; corners: (LonLat | null)[] }> {
		return this.pose({ zoom, w, h, ratio, lens: PLAN_LENS }, async (cam) => {
			const canvas = await this.snapshot({ wait: 40000 }),
				eye = cam.eye();
			return {
				canvas,
				corners: [
					[0, 0],
					[w, 0],
					[0, h],
					[w, h],
				].map(([x, y]) => {
					const p = hitAt(eye, x, y, cam.height);
					if (!p) return null;
					const [lon, lat] = toLonLat(p);
					return [lon, lat];
				}),
			};
		});
	}
	/** 画面を前の絵のまま止めて、真上からの別の視点で f をする。終われば元の視点に戻す */
	private async pose<T>(
		{
			zoom,
			w,
			h,
			ratio,
			lens,
			at,
			light = false,
		}: { zoom: number; w: number; h: number; ratio: number; lens?: number; at?: LonLat; light?: boolean },
		f: (cam: Camera) => Promise<T>,
	): Promise<T> {
		if (this.posing || this.trip || this.fold || this.flat || this.foot) throw new Error("the map is moving");
		this.use();
		this.stopFlight();
		const { cam } = this,
			was = { view: cam.view, w: cam.w, h: cam.h, height: cam.height, lens: cam.lens },
			{ dpr, light_, settle } = this;
		this.posing = this.input.locked = true;
		cancelAnimationFrame(this.raf);
		this.raf = 0;
		try {
			Object.assign(cam, { w, h, ...(lens && { lens }) });
			cam.view = cam.fix({ ...cam.view, ...(at && { lon: at[0], lat: at[1] }), zoom, pitch: 0, bearing: 0 });
			this.dpr = ratio;
			this.light_ = light;
			this.settle = true;
			return await f(cam);
		} finally {
			Object.assign(cam, was);
			this.dpr = dpr;
			this.light_ = light_;
			this.settle = settle;
			this.posing = this.input.locked = false;
			this.resize();
		}
	}
	/** 地点の周り half m 四方の、建物と開いた立体のてっぺんの標高（m・size × size・行 0 が北・何も無い升は NaN）。地形は入らない。読む間、画面は前の絵のまま止まる */
	async tops({ at, half, size, wait = 25000 }: { at: LonLat; half: number; size: number; wait?: number }): Promise<Float32Array> {
		if (this.home !== EARTH) throw new Error("only on the Earth");
		const zoom = BUILDINGS.feet + 0.05,
			side = Math.ceil((2.1 * half) / metersPerPixel(zoom)),
			tiles = this.tiles!,
			end = performance.now() + wait;
		return this.pose({ zoom, w: side, h: side, ratio: 1, at }, async () => {
			tiles.whole = true;
			try {
				for (;;) {
					this.use();
					this.follow(1000);
					this.compose();
					if (
						(!this.picked.missing && !this.stats.loading && !this.models?.busy && !this.swarm_?.busy) ||
						performance.now() > end ||
						this.dead
					)
						break;
					await new Promise((r) => setTimeout(r, 30));
				}
			} finally {
				tiles.whole = false;
			}
			const { eye, scene } = this.compose(Infinity),
				o = ecef(at[0], at[1]),
				out = await this.gpu.tops(eye, scene, o, frameAt(at[0], at[1]), half, size),
				k = (2 * half) / size;
			for (let y = 0; y < size; y++)
				for (let x = 0; x < size; x++) out[y * size + x] += (((x + 0.5) * k - half) ** 2 + ((y + 0.5) * k - half) ** 2) / (2 * A); // 地球の丸みの分、端ほど面から下がっている
			return out;
		});
	}
	destroy(): void {
		this.dead = true;
		cancelAnimationFrame(this.raf);
		clearTimeout(this.rest);
		clearTimeout(this.clock);
		this.stopFlight();
		this.watch.disconnect();
		this.input.destroy();
		this.models?.destroy();
		this.calm();
		for (const o of this.solids) o.mesh.destroy();
		this.solids.clear();
		this.swarm_?.destroy();
		for (const s of this.sites.values()) s.tiles?.destroy();
		for (const t of ["pointerdown", "pointermove", "pointerup", "wheel", "dblclick", "keydown"])
			this.el.removeEventListener(t, this.use, { capture: true });
		this.gpu.destroy();
		this.canvas.remove();
		this.text.remove();
	}
}
