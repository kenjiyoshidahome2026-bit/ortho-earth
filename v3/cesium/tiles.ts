// 3D Tiles と I3S：Cesium の側が足した物を、V3 の Tileset（drop/）でいくつでも一緒に描く。高さは書いてある通り（Cesium と同じ、楕円体から）に置く。
import { Tileset } from "../drop/tileset.ts";
import type { TreeReport } from "../drop/tileset.ts";
import type { State, Spot } from "../drop/kept.ts";
import type { TreeAsk } from "../drop/tree.ts";
import type { Ask, Report } from "../drop/worker.ts";
import { lookOf } from "../drop/grid.ts";
import type { Eye } from "../src/camera.ts";
import type { Globe, Swarm } from "../src/globe.ts";
import type { Posed, Speck, Veil } from "../src/gpu.ts";

export interface TilesOptions {
	maxSSE?: number;
	modelMatrix?: number[];
	style?: unknown;
	pickable?: boolean;
	token?: string;
	/** 頼む前に、URL と見出しを替える */ requestTransform?(url: string): { url: string; headers?: Record<string, string> } | null;
	[more: string]: unknown;
}
/** Cesium の側に渡す、押した所の地物 */
export interface TilePick {
	featureId: number;
	tile: number;
	properties: Record<string, unknown>;
}
export interface TilesHandle {
	id: number;
	remove(): void;
	setVisible(on: boolean): void;
	setStyle(s: unknown): void;
	setOptions(o: Record<string, unknown>): void;
	setFeatureState(id: number, s: { color?: string | null; show?: boolean }, tile?: number): void;
	pick(x: number, y: number): TilePick | null;
	tileSphere(id: number): { center: number[]; radius: number } | null;
	readonly tileIds: number[];
	readonly shownTileIds: number[];
	readonly stats: { complete: boolean; inflight: number; bytes: number; loaded: number; shown: number };
}
interface Member {
	set: Tileset;
	on: boolean;
	h?: TilesHandle;
}
/** 描けない指定（値が在る時だけ、1 度知らせる） */
const UNSEEN: Record<string, string> = {
	customShader: "custom shaders on 3D tiles",
	classificationType: "classification by 3D tiles",
	splitDirection: "splitting 3D tiles",
	edges: "edges of 3D tiles",
	pointShading: "point cloud shading",
	debugColorize: "3D tiles in debug colours",
};
/** 1 つの中身の中の番号。中身が 2 つ以上のタイルは、番号に積む */
const STEP = 2 ** 32,
	idOf = (s: Spot): number => s.i * STEP + s.row,
	spotOf = (tile: number, id: number): Spot => ({ id: tile, i: Math.floor(id / STEP), row: id % STEP });
const rgb = (css: string): [number, number, number] => {
	const g = new OffscreenCanvas(1, 1).getContext("2d")!;
	g.fillStyle = css;
	g.fillRect(0, 0, 1, 1);
	const [r, a, b] = g.getImageData(0, 0, 1, 1).data;
	return [r, a, b];
};

export class Fleet implements Swarm {
	private all = new Set<Member>();
	private globe: Globe;
	private say: (what: string) => void;
	private next = 1;
	posed: Posed[] = [];
	constructor(globe: Globe, say: (what: string) => void) {
		this.globe = globe;
		this.say = say;
	}
	private get shown(): Tileset[] {
		return [...this.all].filter((m) => m.on).map((m) => m.set);
	}
	pick(eye: Eye): Speck[] {
		const l = this.shown,
			out = l.flatMap((t) => t.pick(eye));
		this.posed = l.flatMap((t) => t.posed);
		return out;
	}
	get veil(): Veil | undefined {
		const l = this.shown.flatMap((t) => t.veil ?? []),
			over = l.filter((v) => v.over);
		if (l.length < 2) return l[0];
		return {
			prepare: (...a) => l.forEach((v) => v.prepare(...a)),
			draw: (...a) => l.forEach((v) => v.draw(...a)),
			...(over.length ? { over: (...a: Parameters<NonNullable<Veil["over"]>>) => over.forEach((v) => v.over!(...a)) } : {}),
		};
	}
	get busy(): boolean {
		return this.shown.some((t) => t.busy);
	}
	get credit(): string {
		return [...new Set(this.shown.map((t) => t.credit).filter(Boolean))].join("; ");
	}
	async add(kind: TreeAsk["kind"], from: string, o: TilesOptions): Promise<TilesHandle> {
		const to = o.requestTransform?.(from) ?? { url: from },
			url = new URL(to.url, location.href);
		if (o.token) url.searchParams.set("token", o.token);
		const w = new Worker(new URL("../drop/worker.ts", import.meta.url), { type: "module" }),
			set = await new Promise<Tileset>((ok, no) => {
				w.onmessage = ({ data: m }: MessageEvent<Report>) => {
					if (m.type === "tree")
						ok(new Tileset(this.globe, w, m.info, m.first, false, lookOf(new URLSearchParams()), "en", url.host));
					else if (m.type === "error") no(new Error(m.message));
				};
				w.onerror = (e) => no(new Error(e.message));
				w.postMessage({ tree: url.href, kind, lift: 0, base: o.modelMatrix, headers: to.headers } satisfies Ask);
			}).catch((e) => {
				w.terminate();
				throw e;
			}),
			m: Member = { set, on: true };
		w.onmessage = ({ data }: MessageEvent<TreeReport>) => set.heard(data);
		w.onerror = (e) => console.warn(e.message);
		set.told = (why) => why && console.warn(`[cesium] the 3D tiles style cannot be used: ${why}`);
		set.sse = o.maxSSE ?? 16;
		this.all.add(m);
		if (this.globe.swarm !== this) this.globe.setSwarm(this);
		this.globe.redraw();
		this.options(o);
		const h = (m.h = this.handle(m));
		if (o.style) h.setStyle(o.style);
		return h;
	}
	private options(o: Record<string, unknown>): void {
		for (const [k, what] of Object.entries(UNSEEN)) if (o[k]) this.say(what);
	}
	private handle(m: Member): TilesHandle {
		const { set } = m,
			dressed = (s: unknown): boolean =>
				!s || !Object.values(s).some((v) => typeof v === "function") || (this.say("3D tiles styles written as functions"), false);
		let last: { x: number; y: number; got: TilePick | null } | null = null,
			asking = false;
		return {
			id: this.next++,
			remove: () => {
				if (!this.all.delete(m)) return;
				set.destroy();
				this.globe.redraw();
			},
			setVisible: (on) => {
				m.on = on;
				this.globe.redraw();
			},
			setStyle: (s) => {
				if (dressed(s)) set.paint(s ? { style: s } : null);
			},
			setOptions: (o) => this.options(o),
			setFeatureState: (id, s, tile) => {
				if (tile === undefined) return;
				const to: State = {};
				if ("color" in s) to.color = s.color ? rgb(s.color) : null;
				if ("show" in s) to.show = s.show !== false;
				set.dress(spotOf(tile, id), to);
			},
			/** 探すのは worker なので、その点の答えは少し後に届く。それまでは前の答え（host がカーソルの下を先に聞いておく） */
			pick: (x, y) => {
				if ((!last || last.x !== x || last.y !== y) && !asking && m.on) {
					asking = true;
					void Promise.resolve(set.hit(x, y)).then((f) => {
						const spot = f && set.spotOf(f);
						last = { x, y, got: spot ? { featureId: idOf(spot), tile: spot.id, properties: { ...f.props } } : null };
						asking = false;
					});
				}
				return last && Math.hypot(last.x - x, last.y - y) < 4 ? last.got : null;
			},
			tileSphere: (id) => set.here.find((t) => t.id === id) ?? null,
			get tileIds() {
				return set.here.map((t) => t.id);
			},
			get shownTileIds() {
				return set.here.filter((t) => t.shown).map((t) => t.id);
			},
			get stats() {
				return {
					complete: set.settled,
					inflight: +set.busy,
					bytes: set.bytes,
					loaded: set.here.length,
					shown: set.tiles,
				};
			},
		};
	}
	/** カーソルの下の地物を、先に聞いておく */
	peek(x: number, y: number): void {
		for (const m of this.all) m.h?.pick(x, y);
	}
	destroy(): void {
		for (const { set } of this.all) set.destroy();
		this.all.clear();
	}
}
