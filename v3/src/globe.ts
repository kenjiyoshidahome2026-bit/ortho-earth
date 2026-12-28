// v3 の口。createGlobe() が地球儀を 1 つ作る。描くのは WebGPU だけ・地図は EqualTiles だけ。
import { Camera, MAX_PITCH, flight, hitAt, rayAt, toScreen } from "./camera.ts";
import type { View } from "./camera.ts";
import { GROW_MS, Gpu, NoWebGPU } from "./gpu.ts";
import type { Scene } from "./gpu.ts";
import { Input } from "./input.ts";
import { Labels } from "./labels.ts";
import { along, clamp, ecef, smoothstep, toLonLat } from "./math.ts";
import type { LonLat, V3 } from "./math.ts";
import { DEFAULT, credits } from "./sources.ts";
import type { Credit, Sources } from "./sources.ts";
import { BUILDINGS, GREENS, TREES, WIRES } from "./style.ts";
import { Tiles, lastZoom } from "./tiles.ts";
import type { Picked } from "./tiles.ts";

export { DEFAULT, PUBLIC, folder } from "./sources.ts";
export { buildHash, parseHash } from "./camera.ts";
export { NoWebGPU };
export type { Credit, LonLat, Sources, View };

export interface GlobeOptions {
	target: HTMLElement;
	view?: Partial<View>;
	sources?: Sources;
	/** 地名の言語。"local"＝土地の名前。既定＝ブラウザの言語 */
	lang?: string;
	maxPitch?: number;
	pixelRatio?: number;
	/** false＝画面に出さず snapshot() だけ使う（画面の無い所での検定） */
	present?: boolean;
}
export interface GlobeEvents { /** 視点が動いた */ move: View; /** 動きが止まり、見える物が全部届いた */ idle: View; /** 束が読めない・GPU を失った */ error: string }

const HOME: View = { lon: 137, lat: 36, zoom: 2.6, pitch: 0, bearing: 0 };
/** 動きが止まってから、4x の仕上げの 1 枚を描くまで（ms） */
const REST_MS = 300;
/** 動いている間の描画の細かさ（画面の画素に対する倍率）。GPU が遅い時だけ下げ、止まれば必ず 1 に戻す */
const SCALES = [1, 0.75, 0.55] as const, SLOW_MS = 20, FAST_MS = 7;
/** 目は地面からこれより下へ行かない（m） */
const MIN_CLEARANCE = 20;

export async function createGlobe(o: GlobeOptions): Promise<Globe> {
	const canvas = document.createElement("canvas"), text = document.createElement("canvas");
	let globe: Globe | null = null;
	const gpu = await Gpu.create(o.present === false ? null : canvas, why => globe?.fail(why));
	globe = new Globe(o, gpu, canvas, text);
	try { await globe.open(o.sources ?? DEFAULT); } catch (e) { globe.destroy(); throw e; }
	return globe;
}

export class Globe {
	/** 出典（Sources.credit と束の目録から）。画面に出す */
	attribution: Credit[] = [];
	private cam: Camera; private gpu: Gpu; private tiles: Tiles; private labels: Labels; private input: Input;
	private el: HTMLElement; private canvas: HTMLCanvasElement; private text: HTMLCanvasElement; private g: CanvasRenderingContext2D; private dpr: number;
	private picked: Picked = { ground: [], backs: [], buildings: [], trees: [], power: [], places: [], missing: 0 };
	private on_: { [K in keyof GlobeEvents]: Set<(v: GlobeEvents[K]) => void> } = { move: new Set(), idle: new Set(), error: new Set() };
	private raf = 0; private last = 0; private movedAt = 0; private rest: ReturnType<typeof setTimeout> | 0 = 0; private scale = 0; private gpuMs = 10; private timing = false; private frames = 0; private lastView = ""; private fly: { t0: number; f: ReturnType<typeof flight>; done(): void } | null = null;
	/** true＝注視点の高さを地面に合わせ続ける（開いた時・飛んだ時）。手で動かしたら止める */
	private settle = true; private idle = false; private dead = false; private watch: ResizeObserver;

	/** @internal createGlobe から作る */
	constructor(o: GlobeOptions, gpu: Gpu, canvas: HTMLCanvasElement, text: HTMLCanvasElement) {
		this.el = o.target; this.gpu = gpu; this.canvas = canvas; this.text = text; this.g = text.getContext("2d")!;
		if (getComputedStyle(this.el).position === "static") this.el.style.position = "relative";
		for (const c of [canvas, text]) { c.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block"; this.el.prepend(c); }
		canvas.after(text); text.style.pointerEvents = "none";
		this.dpr = o.pixelRatio ?? Math.min(devicePixelRatio || 1, 2);
		this.cam = new Camera({ ...HOME, ...o.view }, o.maxPitch ?? MAX_PITCH);
		this.labels = new Labels(o.lang ?? navigator.language.split("-")[0]);
		const small = ((navigator as { deviceMemory?: number }).deviceMemory ?? 8) <= 4 || matchMedia("(pointer: coarse)").matches;
		this.tiles = new Tiles({ gpu, dpr: this.dpr, workers: small ? 2 : clamp((navigator.hardwareConcurrency || 4) - 1, 2, 4), budget: small ? 256e6 : 700e6, maxOrder: 18, changed: () => this.wake(), failed: w => this.emit("error", w) });
		this.input = new Input({ cam: this.cam, el: this.el, start: () => { this.stopFlight(); this.settle = false; }, moved: () => this.wake(), fly: v => void this.flyTo(v) });
		this.watch = new ResizeObserver(() => this.resize()); this.watch.observe(this.el); this.resize();
	}
	/** @internal */
	async open(sources: Sources): Promise<void> {
		const abs = (u: string) => new URL(u, document.baseURI).href;
		const s: Sources = { map: sources.map.map(abs), dem: sources.dem && abs(sources.dem), places: sources.places && abs(sources.places), buildings: sources.buildings.map(abs), power: sources.power && abs(sources.power), world: sources.world && abs(sources.world) };
		const [first] = await Promise.all(Array.from({ length: this.tiles.pool.size }, (_, i) => this.tiles.pool.ask(i, "open", { sources: s, dpr: this.dpr })));
		this.attribution = credits(sources.credit ?? [], first.attribution); this.tiles.placeOrders = first.placeOrders; this.tiles.world = first.world; this.tiles.buildingOrder = first.buildingOrder; this.tiles.powerOrder = first.powerOrder;
		// 作ってすぐ on("error") を付けた呼び手にも届くように 1 拍おく
		if (first.problems.length) setTimeout(() => { for (const p of first.problems) this.emit("error", p); });
		this.wake();
	}

	on<K extends keyof GlobeEvents>(type: K, fn: (v: GlobeEvents[K]) => void): () => void { this.on_[type].add(fn); return () => { this.on_[type].delete(fn); }; }
	private emit<K extends keyof GlobeEvents>(type: K, v: GlobeEvents[K]): void { for (const fn of this.on_[type]) fn(v); }
	/** @internal */
	fail(why: string): void { this.dead = true; cancelAnimationFrame(this.raf); clearTimeout(this.rest); this.emit("error", why); }

	get view(): View { return { ...this.cam.view }; }
	/** すぐに移る */
	jumpTo(v: Partial<View>): void { this.stopFlight(); this.cam.view = this.cam.fix({ ...this.cam.view, ...v }); this.settle = true; this.wake(); }
	/** 飛んで行く。着いたら（または途中で止められたら）解決する */
	flyTo(v: Partial<View>): Promise<void> {
		this.stopFlight();
		const to = this.cam.fix({ ...this.cam.view, ...v });
		if (matchMedia("(prefers-reduced-motion: reduce)").matches) { this.jumpTo(to); return Promise.resolve(); }
		return new Promise(done => { this.fly = { t0: performance.now(), f: flight(this.cam.view, to, this.cam.h), done }; this.settle = true;
			const c = new Camera(to, this.cam.maxPitch); c.w = this.cam.w; c.h = this.cam.h; c.height = this.tiles.heightAt(to.lon, to.lat) ?? 0; this.dest = c;
			this.wake(); });
	}
	private dest: Camera | null = null;
	private stopFlight(): void { const f = this.fly; this.fly = this.dest = null; this.tiles.aim(null); f?.done(); }
	setLang(lang: string): void { this.labels.setLang(lang); this.wake(); }
	/** 地面の高さ（m・読み込んだ一番細かいタイルから）。まだ無ければ null */
	heightAt(p: LonLat): number | null { return this.tiles.heightAt(p[0], p[1]); }
	/** 地点 → 画面（CSS px）。目の後ろは null */
	project(p: LonLat, h = this.heightAt(p) ?? 0): [number, number] | null { const s = toScreen(this.cam.eye(), ecef(p[0], p[1], h)); return s && [s[0], s[1]]; }
	/** 画面 → 地点 [経度, 緯度, 高さ]。空は null */
	unproject(x: number, y: number): [number, number, number] | null { const p = this.march(x, y); return p && toLonLat(p); }
	get stats(): { tiles: number; megabytes: number; loading: number; drawn: number; /** GPU の 1 コマ（ms・ならし） */ gpuMs: number; scale: number; frames: number } { return { ...this.tiles.stats, drawn: this.picked.ground.length, gpuMs: +this.gpuMs.toFixed(1), scale: SCALES[this.scale], frames: this.frames }; }

	/** 半直線が地形に当たる所：楕円体までの間を刻み、下をくぐったら二分する */
	private march(x: number, y: number): V3 | null {
		const eye = this.cam.eye(), d = rayAt(eye, x, y), at = (t: number) => along(eye.pos, d, t);
		const under = (t: number) => { const [lon, lat, h] = toLonLat(at(t)); return h - (this.tiles.heightAt(lon, lat) ?? 0); };
		const sea = hitAt(eye, x, y, -500), end = sea ? Math.hypot(sea[0] - eye.pos[0], sea[1] - eye.pos[1], sea[2] - eye.pos[2]) : Math.sqrt(2 * 6.4e6 * Math.max(eye.alt, 1)) * 1.5;
		let a = Math.max(0, Math.min(end, eye.alt - 9000)), b = a;
		if (under(a) < 0) a = 0;
		for (let i = 1; i <= 200; i++) { b = a + (end - a) * (i / 200) ** 2; if (under(b) <= 0) { let lo = a + (end - a) * ((i - 1) / 200) ** 2; for (let k = 0; k < 30; k++) { const m = (lo + b) / 2; if (under(m) > 0) lo = m; else b = m; } return at(b); } }
		return null;
	}
	private clearance(): number { const e = this.cam.eye(), [lon, lat, h] = toLonLat(e.pos); return h - (this.tiles.heightAt(lon, lat) ?? 0); }

	private resize(): void {
		const w = Math.max(1, this.el.clientWidth), h = Math.max(1, this.el.clientHeight);
		this.cam.w = w; this.cam.h = h;
		this.text.width = Math.round(w * this.dpr); this.text.height = Math.round(h * this.dpr);
		this.wake();
	}
	private wake(): void { this.idle = false; if (!this.raf && !this.dead) this.raf = requestAnimationFrame(t => this.tick(t)); }

	private tick(now: number): void {
		this.raf = 0;
		const ms = clamp(now - this.last, 1, 50); this.last = now;
		if (this.fly) {
			const { t0, f } = this.fly, t = clamp((performance.now() - t0) / f.ms, 0, 1), ease = t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2;
			this.cam.view = this.cam.fix(f.at(ease)); if (t >= 1) this.stopFlight();
		}
		this.input.tick(ms);
		this.follow(ms);
		const v = this.cam.view, key = JSON.stringify(v), moved = key !== this.lastView; this.lastView = key;
		if (moved) this.movedAt = now;
		const busy = !!this.fly || this.input.active || now - this.movedAt < REST_MS;
		const { eye, scene } = this.compose();
		this.paint(eye, scene, busy);
		const fading = this.labels.draw(this.g, eye, v.zoom, v.pitch, this.picked.places, this.dpr);
		if (moved) this.emit("move", this.view);
		clearTimeout(this.rest);
		if (busy) this.rest = setTimeout(() => this.wake(), REST_MS + 10);
		if (this.fly || this.input.active || fading || moved || this.growing(scene)) this.wake();
		else if (!busy && !this.picked.missing && !this.tiles.stats.loading && !this.idle) { this.idle = true; this.emit("idle", this.view); }
	}
	private paint(eye: ReturnType<Camera["eye"]>, scene: Scene, busy: boolean): void {
		const k = this.dpr * (busy ? SCALES[this.scale] : 1), w = Math.max(1, Math.round(this.cam.w * k)), h = Math.max(1, Math.round(this.cam.h * k));
		if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
		this.gpu.render(eye, scene, w, h, busy ? 1 : 4); this.frames++;
		if (!busy || this.timing) return;
		// GPU が 1 コマを終えるまでを測る（画面の更新の間隔では、30 Hz の画面と遅い GPU を見分けられない）
		this.timing = true; const t = performance.now();
		void this.gpu.done().then(() => {
			this.timing = false; this.gpuMs += (performance.now() - t - this.gpuMs) * 0.15;
			const to = clamp(this.scale + (this.gpuMs > SLOW_MS ? 1 : this.gpuMs < FAST_MS ? -1 : 0), 0, SCALES.length - 1);
			if (to !== this.scale) { this.scale = to; this.gpuMs = (SLOW_MS + FAST_MS) / 2; }
		}, () => {});
	}
	/** 注視点の高さ：開いた時・飛ぶ時は地面へなめらかに寄せる。手で動かす間は据え置き、止まったら見えている地面へ付け直す（目は動かない） */
	private follow(ms: number): void {
		const { cam } = this, v = cam.view;
		if (this.settle) {
			const g = this.tiles.heightAt(v.lon, v.lat);
			if (g !== null && Math.abs(g - cam.height) > 0.05) { cam.height += (g - cam.height) * (this.fly ? 1 - Math.exp(-ms / 150) : 1); this.wake(); }
		} else if (!this.input.active) {
			const p = this.march(cam.w / 2, cam.h / 2);
			if (p && Math.abs(toLonLat(p)[2] - cam.height) > Math.max(1, cam.eye().dist * 0.002)) cam.aimAt(p);
		}
		const c = this.clearance(); if (c < MIN_CLEARANCE) cam.height += MIN_CLEARANCE - c;
	}
	/** 届いたばかりの物が、まだ伸びている */
	private growing(s: Scene): boolean { return [...s.buildings, ...s.props].some(d => s.now - d.born < GROW_MS); }
	private compose(now = performance.now()): { eye: ReturnType<Camera["eye"]>; scene: Scene } {
		const eye = this.cam.eye(), clearance = Math.max(this.clearance(), 1), { zoom: z, pitch } = this.cam.view, tilt = smoothstep(1, 8, pitch);
		if (this.dest) this.tiles.aim(this.dest.eye(), this.dest.view.zoom);
		this.picked = this.tiles.pick(eye, z, clearance); this.tiles.pump();
		// 下敷きが在る間は、細かい段を先に描き、その画素に粗い段を重ねない（それより粗い地面も同じ列に入れる＝下敷きを突き抜けない）。奥行きは変えない＝建物の埋めた足元が地面の上に出ない
		const { backs } = this.picked, deep = Math.max(-1, ...backs.map(t => t.order)), ground = [...this.picked.ground, ...backs].map(t => ({ mesh: t.mesh!, rank: t.order <= deep ? t.order + 1 : 255 })).sort((a, b) => b.rank - a.rank);
		return { eye, scene: { ground, green: lastZoom(GREENS.order - 1, this.dpr), buildings: this.picked.buildings.map(t => t.buildings!), props: [...this.picked.trees.map(t => t.trees!), ...this.picked.power.map(t => t.power!)], now, grow: [smoothstep(...TREES.grow, z) * tilt, smoothstep(...WIRES.rise, z) * tilt, smoothstep(...WIRES.show, z)], rise: clamp((z - BUILDINGS.rise[0]) / (BUILDINGS.rise[1] - BUILDINGS.rise[0]), 0, 1), clearance } };
	}

	/** 今の視点を 1 枚の絵にする。wait＝見える物が全部届くまで待つ（ms・既定 30 秒まで） */
	async snapshot({ labels = true, wait = 30000 }: { labels?: boolean; wait?: number } = {}): Promise<HTMLCanvasElement> {
		const end = performance.now() + wait;
		for (;;) { this.follow(1000); this.compose(); if ((!this.picked.missing && !this.tiles.stats.loading) || performance.now() > end) break; await new Promise(r => setTimeout(r, 30)); }
		const { eye, scene } = this.compose(Infinity), w = this.text.width, h = this.text.height, im = await this.gpu.snapshot(eye, scene, w, h);
		const out = document.createElement("canvas"), over = document.createElement("canvas"); out.width = over.width = w; out.height = over.height = h;
		const g = out.getContext("2d")!; g.putImageData(im, 0, 0);
		if (labels) { this.labels.draw(over.getContext("2d")!, eye, this.cam.view.zoom, this.cam.view.pitch, this.picked.places, this.dpr, true); g.drawImage(over, 0, 0); }
		return out;
	}
	destroy(): void {
		this.dead = true; cancelAnimationFrame(this.raf); clearTimeout(this.rest); this.stopFlight(); this.watch.disconnect(); this.input.destroy(); this.tiles.destroy(); this.gpu.destroy(); this.canvas.remove(); this.text.remove();
	}
}
