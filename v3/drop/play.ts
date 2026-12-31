// 時刻で動く軌跡を描き、時計を操る棒を出す。棒が出るのは、時刻の付いたファイルを開いている間だけ。
import "./play.css";
import { make } from "../kit/make.ts";
import { sayIn } from "../kit/say.ts";
import type { Drawing, Globe, Pose, Solid } from "../src/globe.ts";
import { toLonLat } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { inside, pathSpan, pathTimes, positionAt, rawAt, shownAt, spin, turn, turnOf } from "./track.ts";
import type { Shape3, Still, Timed, Track } from "./track.ts";
import { Dance } from "./dance.ts";
import { compose, outAt } from "./moments.ts";
import type { Moments } from "./moments.ts";
import type { Ask, Report } from "./worker.ts";

/** これより低い所は、地面の下に潜らないよう、地面の高さまで上げる（m） */
const LOW = 9000;
/** 選べる速さ（実時間の何倍か） */
const RATES = [1, 2, 5, 10, 30, 60, 120, 300, 600, 1800, 3600, 21600, 86400, 604800, 2592000];
export const nearRate = (r: number): number =>
	RATES.reduce((a, b) =>
		Math.abs(Math.log(b / Math.max(Math.abs(r), 0.1))) < Math.abs(Math.log(a / Math.max(Math.abs(r), 0.1))) ? b : a,
	);

/** 同時に読む CZML の模型の上限 */
const MODELS = 60;
/** 線の点。low＝地面に合わせる点の、番号と経緯度と高さ */
interface Path {
	t: Float64Array;
	at: V3[];
	low: [number, number, number, number][];
	when: number;
}
export class Player {
	timed: Timed | null = null;
	private paths: (Path | null)[] = [];
	private spots: { x: number; y: number; r: number; k: Track }[] = [];
	private images = new Map<string, ImageBitmap | null>();
	private bar = make("div", { id: "player", className: "player", hidden: true });
	private play = make("button", { type: "button" });
	private slide = make("input", { type: "range", min: "0", max: "1000", step: "any" });
	private when = make("output");
	private speed = make("select");
	private before: number | null = null;
	private rate = 1;
	private shown = 0;
	private globe: Globe;
	private lang: string;
	private t: (s: string) => string;
	constructor(globe: Globe, lang: string, /** × を押した */ closed: () => void) {
		this.globe = globe;
		this.lang = lang;
		const t = (this.t = sayIn(lang)),
			shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") });
		this.slide.ariaLabel = t("Time");
		this.speed.ariaLabel = this.speed.title = t("Speed");
		this.speed.replaceChildren(...RATES.map((r) => make("option", { value: String(r), textContent: `×${r.toLocaleString(lang)}` })));
		this.bar.replaceChildren(this.play, this.slide, this.when, this.speed, shut);
		document.body.append(this.bar);
		this.play.onclick = () => this.run(!globe.rate);
		this.speed.onchange = () => {
			this.rate = Number(this.speed.value);
			if (globe.rate) this.run(true);
		};
		shut.onclick = () => {
			this.show(null);
			closed();
		};
		this.slide.oninput = () => {
			const c = this.timed!.clock;
			globe.setTime(c.start + ((c.end - c.start) * Number(this.slide.value)) / 1000);
		};
		globe.on("frame", () => {
			const now = performance.now();
			if (this.runs && now - this.shown > 100) {
				this.shown = now;
				this.tell();
			}
		});
		globe.on("sky", () => {
			if (this.runs) this.tell();
		});
		globe.on("body", () => {
			this.bar.hidden = !this.runs || globe.body !== "earth";
		});
	}
	private shut = (): void => {};
	/** 出す・入れ替える・片付ける（null）。片付けると、時刻は開く前に戻る */
	show(timed: Timed | null, moments: Moments | null = null): void {
		const { globe } = this,
			had = !!this.timed;
		if (!timed && !had) return;
		if (!had) this.before = globe.live ? null : globe.time;
		this.shut();
		this.shut = () => {};
		for (const i of this.images.values()) i?.close();
		this.images.clear();
		this.worker?.terminate();
		this.worker = null;
		for (const f of this.figures) {
			f.dance?.close();
			f.solid?.remove();
		}
		clearTimeout(this.late);
		this.moments = moments;
		this.out = moments && timed ? outAt(moments, timed.clock.current).join() : "";
		this.figures = [];
		this.timed = timed;
		this.spots = [];
		document.body.classList.toggle("playing", this.runs);
		this.bar.hidden = !this.runs || (globe.body !== "earth" && had);
		if (!timed) {
			this.paths = [];
			globe.setRate(0);
			globe.setTime(this.before);
			return;
		}
		this.paths = timed.tracks.map((k) => this.path(k));
		for (const k of timed.tracks) if (k.look.image) void this.load(k.look.image.src);
		for (const k of timed.tracks) if (k.model) this.figures.push({ track: k, model: k.model, solid: null });
		for (const k of timed.stills) this.figures.push({ still: k, model: k.model, solid: null });
		if (this.figures.length) void this.fetch(this.figures.slice(0, MODELS), timed);
		const drawing: Drawing = { draw: (g, still) => this.draw(g, still), hit: (x, y) => this.hit(x, y), step: (ms) => this.step(ms) };
		this.shut = globe.addDrawing(drawing);
		if (!this.runs) return;
		const c = timed.clock;
		this.rate = nearRate(c.rate);
		this.speed.value = String(this.rate);
		globe.setTime(c.current);
		this.run(!matchMedia("(prefers-reduced-motion: reduce)").matches);
	}
	/** 動く時刻が在る（動かない模型だけのファイルには、時計の棒を出さない） */
	private get runs(): boolean {
		return !!this.timed && this.timed.clock.end > this.timed.clock.start;
	}
	private figures: { track?: Track; still?: Still; model: Shape3; solid: Solid | null; dance?: Dance }[] = [];
	private moments: Moments | null = null;
	/** 今出ている図形 */ private out = "";
	private swapped = 0;
	private late: ReturnType<typeof setTimeout> | undefined;
	private worker: Worker | null = null;
	/** 模型を順に読む。読めない物は、無いまま続ける */
	private async fetch(list: Player["figures"], mine: Timed): Promise<void> {
		for (const f of list) {
			const w = (this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
			const m = await new Promise<Report>((ok) => {
				w.onmessage = (e) => ok(e.data);
				w.onerror = (e) => ok({ type: "error", message: e.message });
				w.postMessage({ url: f.model.url } satisfies Ask);
			});
			w.terminate();
			if (this.timed !== mine) return;
			if (m.type === "model") {
				f.solid = this.globe.addSolid(m.model.model, null);
				this.globe.repaint();
				const { rig, size } = m.model;
				if (!rig) continue;
				f.dance = new Dance(this.globe, f.solid, rig, size * f.model.scale, () => {
					const p = this.pose(f, this.globe.time);
					if (!p) return null;
					const [lon, lat] = p.at ?? toLonLat(p.center!);
					return [lon, lat];
				});
				f.dance.seek(0);
				f.dance.play(f.model.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches);
			} else if (m.type === "error") console.warn("[czml] model", f.model.url.slice(0, 200), m.message);
		}
		this.worker = null;
	}
	private step(ms: number): void {
		this.swap(ms);
		for (const f of this.figures) f.solid?.move(this.pose(f, ms));
	}
	/** 出入りがあれば、地図に貼る図形を組み直す。速く進めている間は、1 秒に 4 回まで */
	private swap(ms: number): void {
		const { moments: m, globe } = this;
		if (!m) return;
		const l = outAt(m, ms),
			key = l.join();
		if (key === this.out) return;
		const wait = 250 - (performance.now() - this.swapped);
		clearTimeout(this.late);
		if (wait > 0) {
			this.late = setTimeout(() => globe.repaint(), wait);
			return;
		}
		this.swapped = performance.now();
		this.out = key;
		const on = globe.showing;
		globe.setLocal(compose(m, l));
		if (!on) globe.setOverlays(false);
	}
	private pose({ track: k, still, model: m }: Player["figures"][number], ms: number): Pose | null {
		const q = k ? positionAt(k, ms) : inside(still!.avail, ms) ? still!.at : null;
		if (!q || !shownAt(m.show, ms)) return null;
		const turn = turnOf(m, q, ms, k && ((t) => positionAt(k, t))),
			[lon, lat, h] = toLonLat(q);
		return m.ground
			? { at: [lon, lat], height: m.ground === "clamp" ? 0 : h, turn }
			: { center: h < LOW ? this.ground(lon, lat, h) : q, turn };
	}
	private run(on: boolean): void {
		const c = this.timed!.clock,
			{ globe } = this;
		if (on && (globe.time >= c.end || globe.time < c.start)) globe.setTime(c.start);
		globe.setRate(on ? this.rate : 0, { start: c.start, end: c.end, loop: c.loop });
	}
	private tell(): void {
		const c = this.timed!.clock,
			{ globe } = this,
			on = globe.rate !== 0;
		this.play.textContent = on ? "❚❚" : "▶";
		this.play.ariaLabel = this.play.title = this.t(on ? "Pause" : "Play");
		if (document.activeElement !== this.slide || on)
			this.slide.value = String(((globe.time - c.start) / Math.max(1, c.end - c.start)) * 1000);
		this.when.textContent = this.slide.ariaValueText = new Date(globe.time).toLocaleString(this.lang, {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
		});
	}
	/** 絵は、CORS で読める物だけ。読めなければ点で描く */
	private async load(src: string): Promise<void> {
		if (this.images.has(src)) return;
		this.images.set(src, null);
		const mine = this.timed;
		if (!/^(data:image\/|https:\/\/)/i.test(src)) return;
		const im = await fetch(src, { credentials: "omit", referrerPolicy: "no-referrer" })
			.then((r) => (r.ok ? r.blob() : Promise.reject()))
			.then((b) => createImageBitmap(b))
			.catch(() => null);
		if (im && this.timed === mine) {
			this.images.set(src, im);
			this.globe.repaint();
		} else im?.close();
	}
	private path(k: Track): Path | null {
		if (!k.look.path) return null;
		const t = pathTimes(k),
			at: V3[] = [],
			low: Path["low"] = [];
		for (const ms of t) {
			const q = rawAt(k, ms)!;
			if (!k.inertial) {
				const [lon, lat, h] = toLonLat(q);
				if (h < LOW || k.over) low.push([at.length, lon, lat, h]);
			}
			at.push(q);
		}
		return { t, at, low, when: -Infinity };
	}
	private ground(lon: number, lat: number, h: number, over = false): V3 {
		const g = this.globe.heightAt([lon, lat]) ?? 0;
		return this.globe.place([lon, lat], over ? g + Math.max(h, 1) : Math.max(h, g + 1));
	}
	private at(k: Track, ms: number): V3 | null {
		const q = positionAt(k, ms);
		if (!q) return null;
		const [lon, lat, h] = toLonLat(q);
		return h < LOW || k.over ? this.ground(lon, lat, h, k.over) : q;
	}
	private draw(g: CanvasRenderingContext2D, still: boolean): void {
		const { globe } = this,
			ms = globe.time,
			now = performance.now(),
			{ at, tear } = globe.projector(),
			turned = this.timed!.tracks.some((k) => k.inertial) ? spin(ms) : null;
		g.lineCap = g.lineJoin = "round";
		this.spots = [];
		this.timed!.tracks.forEach((k, i) => {
			const h = k.look.path,
				p = this.paths[i],
				span = pathSpan(k, ms);
			if (!h || !p || !span) return;
			if (p.low.length && (still || now - p.when > 500)) {
				p.when = now;
				for (const [j, lon, lat, up] of p.low) p.at[j] = this.ground(lon, lat, up, k.over);
			} // 細かい地面が届くと、高さが変わる
			let a = 0,
				b = p.t.length;
			while (a < b) {
				const m = (a + b) >> 1;
				if (p.t[m] <= span[0]) a = m + 1;
				else b = m;
			}
			let last: [number, number] | null = null;
			const step = (q: V3 | null, turn1 = true): void => {
					const s = q && at(turn1 && k.inertial ? turn(turned!, ...q) : q);
					if (s && last && Math.abs(s[0] - last[0]) < tear) {
						if (Math.abs(s[0] - last[0]) + Math.abs(s[1] - last[1]) < 0.7) return;
						g.lineTo(s[0], s[1]);
					} else if (s) g.moveTo(s[0], s[1]);
					last = s;
				},
				end = (x: number): V3 | null => (k.inertial ? rawAt(k, x) : this.at(k, x));
			g.beginPath();
			step(end(span[0]));
			for (let j = a; j < p.t.length && p.t[j] < span[1]; j++) {
				if (j && k.gaps?.some((t) => t >= p.t[j - 1] && t < p.t[j])) last = null;
				step(p.at[j]);
			}
			const tail = end(span[1]),
				s = tail && at(k.inertial ? turn(turned!, ...tail) : tail);
			if (s && last && Math.abs(s[0] - last[0]) < tear) g.lineTo(s[0], s[1]);
			g.strokeStyle = h.color;
			g.lineWidth = h.width;
			g.stroke();
		});
		for (const a of this.timed!.arcs) {
			if (!inside(a.avail, ms) || !shownAt(a.show, ms)) continue;
			let last: [number, number] | null = null;
			g.beginPath();
			for (const p of a.at) {
				const s = at(p);
				if (s)
					if (last && Math.abs(s[0] - last[0]) < tear) g.lineTo(s[0], s[1]);
					else g.moveTo(s[0], s[1]);
				last = s;
			}
			g.strokeStyle = a.color;
			g.lineWidth = a.width;
			g.stroke();
		}
		for (const k of this.timed!.tracks) {
			const q = this.at(k, ms),
				s = q && at(q);
			if (!s) continue;
			const { point, image, label } = k.look,
				[x, y] = s,
				im = image && shownAt(image.show, ms) ? this.images.get(image.src) : null;
			let r = 4;
			if (im) {
				const w = im.width * image!.scale,
					h = im.height * image!.scale;
				g.drawImage(im, x + image!.offset[0] - w / 2, y + image!.offset[1] - h / 2, w, h);
				r = Math.max(r, Math.min(w, h) / 2);
			} else if (point ? shownAt(point.show, ms) : image && shownAt(image.show, ms)) {
				const p = point ?? { size: 8, color: "#fff", outline: "#000", outlineWidth: 1 };
				r = Math.max(r, p.size / 2);
				g.beginPath();
				g.arc(x, y, p.size / 2 + (p.outline ? p.outlineWidth : 0), 0, 7);
				if (p.outline && p.outlineWidth) {
					g.fillStyle = p.outline;
					g.fill();
					g.beginPath();
					g.arc(x, y, p.size / 2, 0, 7);
				}
				g.fillStyle = p.color;
				g.fill();
			}
			this.spots.push({ x, y, r, k });
			if (label && shownAt(label.show, ms)) {
				g.font = `600 ${label.px}px system-ui, sans-serif`;
				g.textAlign = label.align;
				g.textBaseline = "middle";
				g.lineWidth = 3;
				g.strokeStyle = label.outline;
				g.fillStyle = label.color;
				label.text.split("\n").forEach((l, i, all) => {
					const u = x + label.offset[0],
						v = y + label.offset[1] + (i - (all.length - 1) / 2) * label.px * 1.2;
					g.strokeText(l, u, v);
					g.fillText(l, u, v);
				});
			}
		}
	}
	private hit(x: number, y: number): ReturnType<NonNullable<Drawing["hit"]>> {
		let best: Track | null = null,
			near = 12;
		for (const s of this.spots) {
			const d = Math.hypot(s.x - x, s.y - y) - s.r;
			if (d <= near) {
				near = d;
				best = s.k;
			}
		}
		return best && { from: this.timed!.name, props: best.props as never, shapes: [] };
	}
}
