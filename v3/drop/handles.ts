// 置いた写真と模型を、つまんで直す取っ手：真ん中＝動かす・輪の丸＝回す・輪の四角＝大きさ・写真の四隅＝形を合わせる・✓＝終わる。形と動きは V2（packages/globe の gadgets/model-gizmo.ts）と同じ。
import "./zone.css";
import { cornersIn, drawImageQuad } from "./quad.ts";
import type { Corners, QuadImage } from "./quad.ts";
import type { Globe, Solid } from "../src/globe.ts";
import type { Mercator } from "../src/mercator.ts";
import type { LonLat, V3 } from "../src/math.ts";
import type { Placed } from "./solid.ts";
import type { Ask, Report } from "./worker.ts";
import { around, sized, stand, times } from "./turn.ts";
import type { Quat } from "./turn.ts";

/** つまむ物。at＝真ん中・radius＝輪の半径 m・heading＝向き（度・右回り） */
export interface Held {
	at: LonLat;
	radius: number;
	heading: number;
	corners?: Corners;
	/** 指の動きに合わせて */ set(at: LonLat, heading: number, scale: number, corners?: Corners): void;
	/** 指を離した */ done?(): void;
	/** 取っ手の下に描く物 */ paint?(g: CanvasRenderingContext2D, to: (lon: number, lat: number) => [number, number] | null): void;
}
const SVG = "http://www.w3.org/2000/svg",
	el = <K extends keyof SVGElementTagNameMap>(tag: K, more: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
		const e = document.createElementNS(SVG, tag);
		for (const [k, v] of Object.entries(more)) e.setAttribute(k, String(v));
		return e;
	};
const LAT = 110950,
	lonM = (lat: number): number => Math.max(1e-3, 111320 * Math.cos((lat * Math.PI) / 180)),
	RING = 48,
	LEAST = 44;
/** 真ん中から東へ e・北へ n（m）の地点 */
export const beside = (at: LonLat, e: number, n: number): LonLat => [at[0] + e / lonM(at[1]), at[1] + n / LAT];
export const toward = (at: LonLat, p: LonLat): { bearing: number; far: number } => {
	const e = (p[0] - at[0]) * lonM(at[1]),
		n = (p[1] - at[1]) * LAT;
	return { bearing: (Math.atan2(e, n) * 180) / Math.PI, far: Math.hypot(e, n) };
};
/** 四隅を、真ん中のまわりに回し、大きさを変え、動かす */
export const shifted = (c: Corners, from: LonLat, to: LonLat, turn: number, k: number): Corners =>
	c.map((p): LonLat => {
		const { bearing, far } = toward(from, p as LonLat),
			a = ((bearing + turn) * Math.PI) / 180;
		return beside(to, far * k * Math.sin(a), far * k * Math.cos(a));
	});

export class Handles {
	private box = document.createElement("div");
	private canvas = document.createElement("canvas");
	private svg = el("svg");
	private ring = el("path", { class: "ring" });
	private knobs: SVGElement[] = [];
	private off: (() => void)[] = [];
	private live = true;
	private globe: Globe;
	private held: Held;
	constructor(globe: Globe, held: Held, label: (s: string) => string, closed: () => void) {
		this.globe = globe;
		this.held = held;
		this.box.className = "handles";
		this.svg.append(this.ring);
		const knob = (
			e: SVGElement,
			name: string,
			change: (
				from: LonLat,
				to: LonLat,
				was: { at: LonLat; heading: number; corners?: Corners },
			) => [LonLat, number, number, Corners?],
		): void => {
			e.setAttribute("aria-label", label(name));
			const tip = el("title");
			tip.textContent = label(name);
			e.append(tip);
			this.svg.append(e);
			this.knobs.push(e);
			e.addEventListener("pointerdown", (d) => {
				d.stopPropagation();
				d.preventDefault();
				const from = this.ground(d);
				if (!from) return;
				const was = {
					at: [...held.at] as LonLat,
					heading: held.heading,
					corners: held.corners?.map((c) => [...c] as LonLat),
					radius: held.radius,
				};
				try {
					e.setPointerCapture(d.pointerId);
				} catch {
					/* 作り物の指 */
				}
				const move = (m: PointerEvent): void => {
					const to = this.ground(m);
					if (!to) return;
					const [at, heading, k, corners] = change(from, to, was);
					held.at = at;
					held.heading = heading;
					held.radius = was.radius * k;
					held.corners = corners ?? (was.corners && shifted(was.corners, was.at, at, heading - was.heading, k));
					held.set(at, heading, k, held.corners);
					this.place();
				};
				const up = (): void => {
					e.removeEventListener("pointermove", move);
					e.removeEventListener("pointerup", up);
					e.removeEventListener("pointercancel", up);
					held.done?.();
				};
				e.addEventListener("pointermove", move);
				e.addEventListener("pointerup", up);
				e.addEventListener("pointercancel", up);
			});
		};
		knob(el("rect", { width: 14, height: 14, x: -7, y: -7, rx: 2, class: "size" }), "Resize", (a, b, w) => {
			const d = toward(w.at, a).far;
			return [w.at, w.heading, d > 1e-6 ? Math.max(0.01, toward(w.at, b).far / d) : 1];
		});
		knob(el("circle", { r: 8, class: "turn" }), "Rotate", (a, b, w) => [
			w.at,
			w.heading + toward(w.at, b).bearing - toward(w.at, a).bearing,
			1,
		]);
		held.corners?.forEach((_, i) =>
			knob(el("circle", { r: 7, class: "corner" }), "Move this corner", (a, b, w) => {
				const c = w.corners!.map((p, j): LonLat => (j === i ? [p[0] + b[0] - a[0], p[1] + b[1] - a[1]] : (p as LonLat)));
				return cornersIn(c) ? [w.at, w.heading, 1, c] : [w.at, w.heading, 1, held.corners];
			}),
		);
		knob(el("circle", { r: 9, class: "move" }), "Move", (a, b, w) => [
			[w.at[0] + b[0] - a[0], Math.max(-85, Math.min(85, w.at[1] + b[1] - a[1]))],
			w.heading,
			1,
		]);
		const ok = document.createElement("button");
		ok.type = "button";
		ok.textContent = "✓";
		ok.title = label("Done");
		ok.setAttribute("aria-label", label("Done"));
		ok.onclick = () => {
			this.close();
			closed();
		};
		this.box.append(this.canvas, this.svg, ok);
		document.body.append(this.box);
		this.ok = ok;
		this.off = [globe.on("frame", () => this.place())];
		this.place();
	}
	private ok: HTMLButtonElement;
	private ground(e: PointerEvent): LonLat | null {
		const p = this.globe.unproject(e.clientX, e.clientY);
		return p && [p[0], p[1]];
	}
	/** 今の視点に合わせる */ place(): void {
		if (!this.live) return;
		const { globe, held } = this,
			dot = globe.body === "earth" && !globe.flat ? globe.project(held.at) : null;
		this.box.hidden = !dot || !globe.showing;
		if (this.box.hidden || !dot) return;
		const a = (held.heading * Math.PI) / 180,
			on = (m: number, b: number): [number, number] | null => globe.project(beside(held.at, m * Math.sin(b), m * Math.cos(b)));
		let m = held.radius,
			k = on(m, a);
		const px = k ? Math.hypot(k[0] - dot[0], k[1] - dot[1]) : 0;
		if (px < LEAST) {
			m *= LEAST / Math.max(px, 1e-3);
			k = on(m, a);
		} // 遠くからでもつまめる大きさに
		let d = "";
		for (let i = 0; i <= RING; i++) {
			const p = on(m, (i / RING) * 2 * Math.PI);
			if (p) d += (d ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1);
		}
		if (k) d += `M${dot[0]} ${dot[1]}L${k[0]} ${k[1]}`;
		this.ring.setAttribute("d", d);
		const spots = [on(m, a + Math.PI / 2), k, ...(held.corners ?? []).map((c) => globe.project(c as LonLat)), dot];
		this.knobs.forEach((e, i) => {
			const s = spots[i];
			e.setAttribute("transform", s ? `translate(${s[0].toFixed(1)} ${s[1].toFixed(1)})` : "translate(-99 -99)");
		});
		this.ok.style.transform = `translate(${dot[0] + 14}px, ${dot[1] - 46}px)`;
		const { canvas } = this,
			ratio = Math.min(2, devicePixelRatio);
		if (held.paint) {
			const w = Math.round(innerWidth * ratio),
				h = Math.round(innerHeight * ratio);
			if (canvas.width !== w || canvas.height !== h) {
				canvas.width = w;
				canvas.height = h;
			}
			const g = canvas.getContext("2d")!;
			g.setTransform(1, 0, 0, 1, 0, 0);
			g.clearRect(0, 0, w, h);
			g.scale(ratio, ratio);
			held.paint(g, (lon, lat) => globe.project([lon, lat]));
		}
	}
	close(): void {
		if (!this.live) return;
		this.live = false;
		for (const f of this.off) f();
		this.box.remove();
	}
}

const flip = ([x, y, z, w]: Quat): Quat => [-x, -y, -z, w];
/** 模型を持つ。at の中身を書き換える（動きの方も、同じ並びを見ている） */
export function holdModel(solid: Solid, q: Placed): Held {
	const first = times(flip(stand(...q.at)), q.turn),
		from = { size: q.size, height: q.height };
	let grown = 1,
		now = 1;
	return {
		at: [...q.at],
		radius: 0.6 * q.size,
		heading: 0,
		set(at, heading, k) {
			now = grown * k;
			q.at[0] = at[0];
			q.at[1] = at[1];
			const up: V3 = [0, 0, 1];
			solid.move({
				at: [...at],
				height: from.height * now,
				turn: sized(times(stand(...at), times(around(up, -heading), first)), now),
			});
		},
		done() {
			grown = now;
		},
	};
}
/** 写真を持つ。指の動きの間は、画面に直に描き、離したら地図に焼き直す。stop＝焼きかけを捨てる */
export async function holdPhoto(
	globe: Globe,
	photo: Blob,
	name: string,
	corners: Corners,
	redraw: () => void,
): Promise<Held & { stop(): void }> {
	const image = await createImageBitmap(photo, { resizeWidth: 1024, resizeQuality: "medium" }),
		at: LonLat = [0, 1].map((k) => corners.reduce((s, p) => s + p[k], 0) / 4) as LonLat,
		up = toward(at, [(corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[1][1]) / 2]);
	let drawn = false,
		worker: Worker | null = null,
		turn = 0,
		now = corners,
		old: Mercator | null = null;
	const stop = (): void => {
		turn++;
		worker?.terminate();
		worker = null;
	};
	return {
		at,
		radius: up.far * 1.35,
		heading: up.bearing,
		corners,
		stop() {
			stop();
			drawn = false;
		},
		set(_at, _heading, _scale, c) {
			stop();
			now = c!;
			if (!drawn) {
				drawn = true;
				old = globe.mercator;
				globe.setMercator(null);
			}
		},
		paint(g, to) {
			if (drawn) drawImageQuad(g, image as QuadImage, now, to, { alpha: 0.9 });
		},
		done() {
			if (!drawn) return;
			stop();
			const mine = turn,
				w = (worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })),
				end = (m: Mercator | null): void => {
					if (mine !== turn) return;
					w.terminate();
					worker = null;
					globe.setMercator(m);
					setTimeout(() => {
						if (mine === turn) {
							drawn = false;
							redraw();
						}
					}, 700);
				}; // 焼けた絵が地図に出るまで、描いたまま
			w.onerror = () => end(old);
			w.onmessage = ({ data }: MessageEvent<Report>) => {
				if (data.type === "tiles") end(data.tiles);
				else if (data.type === "error") end(old);
			};
			w.postMessage({ photo, name, corners: now } satisfies Ask);
		},
	};
}
