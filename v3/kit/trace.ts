// 地図を押して線を引く：計測と断面図の、手と絵の共通の所。押す＝点・続けて 2 度押す＝終わり・Esc＝終わり、もう一度で消す、もう一度で閉じる。
import "./panel.css";
import type { Globe } from "../src/globe.ts";
import type { LonLat, V3 } from "../src/math.ts";
import { arc } from "./geodesic.ts";

type Px = [number, number];
/** 続けて押したと見る間（ms）と離れ（CSS px） */
const TWICE = 400,
	NEAR = 24;
/** 1 本の辺を描く時の分け方。地面の起伏に沿わせる */
const CUTS = 64;
export interface Look {
	line: string;
	fill?: string;
	dot: string;
}
/** 描く時に渡す道具 */
export interface Pen {
	g: CanvasRenderingContext2D;
	/** 地点 → 画面 */ at(p: LonLat): Px | null;
	dot(p: LonLat, r: number, color: string): void;
	text(p: LonLat, s: string): void;
}
export interface TraceHost {
	look: Look;
	/** 3 点から、閉じた輪として塗る */ closed?: boolean;
	/** この数の点で終わる（次に押すと、始めから） */ most?: number;
	/** 点か終わりが変わった */ changed(): void;
	/** 線の上に足す絵 */ over?(pen: Pen): void;
	close(): void;
}

export class Trace {
	verts: LonLat[] = [];
	done = false;
	/** 今の点と、次に押す所（終わっていれば点だけ） */
	get shown(): LonLat[] {
		return this.done || !this.next || !this.verts.length ? this.verts : [...this.verts, this.next];
	}
	readonly canvas = document.createElement("canvas");
	/** この数の点で終わる（次に押すと、始めから） */ most: number | undefined;
	private next: LonLat | null = null;
	private last = { t: -1e9, x: 0, y: 0 };
	private off = new AbortController();
	private undo: (() => void)[];
	private globe: Globe;
	private host: TraceHost;
	private cuts = new Map<string, LonLat[]>();
	constructor(globe: Globe, el: HTMLElement, host: TraceHost) {
		this.globe = globe;
		this.host = host;
		this.most = host.most;
		const { signal } = this.off,
			{ canvas } = this;
		canvas.className = "trace";
		el.append(canvas);
		el.classList.add("tracing");
		globe.claim((x, y) => this.tap(x, y));
		this.undo = [
			globe.on("frame", () => this.draw()),
			globe.on("body", () => {
				this.clear();
				host.changed();
			}),
			globe.stamp((g) => this.paint(g)),
		];
		// 2 度押しで寄る動きは、線を引いている間は止める
		el.addEventListener(
			"dblclick",
			(e) => {
				e.stopImmediatePropagation();
				e.preventDefault();
			},
			{ signal, capture: true },
		);
		el.addEventListener(
			"pointermove",
			(e) => {
				if (e.pointerType === "touch" || this.done || !this.verts.length) return;
				const r = el.getBoundingClientRect(),
					p = globe.unproject(e.clientX - r.left, e.clientY - r.top);
				this.next = p && [p[0], p[1]];
				this.draw();
				host.changed();
			},
			{ signal },
		);
		el.addEventListener(
			"pointerleave",
			() => {
				if (this.next) {
					this.next = null;
					this.draw();
					host.changed();
				}
			},
			{ signal },
		);
		addEventListener(
			"keydown",
			(e) => {
				if (
					e.key !== "Escape" ||
					e.defaultPrevented ||
					e.repeat ||
					e.isComposing ||
					document.querySelector("dialog[open], .kit-menu") ||
					(e.target as Element).closest?.("input, textarea, select")
				)
					return;
				e.preventDefault();
				if (!this.verts.length) {
					host.close();
					return;
				}
				if (this.done || this.verts.length < 2) this.clear();
				else this.finish();
				host.changed();
			},
			{ signal, capture: true },
		);
	}
	private tap(x: number, y: number): void {
		const t = performance.now(),
			{ last } = this,
			twice = t - last.t < TWICE && Math.hypot(x - last.x, y - last.y) < NEAR;
		this.last = { t: twice ? -1e9 : t, x, y };
		if (twice && !this.most) {
			if (!this.done && this.verts.length > 1) this.finish();
			this.host.changed();
			return;
		}
		const p = this.globe.unproject(x, y);
		if (!p) return;
		if (this.done) this.clear();
		this.verts.push([p[0], p[1]]);
		this.next = null;
		if (this.verts.length === this.most) this.done = true;
		this.draw();
		this.host.changed();
	}
	private finish(): void {
		this.done = true;
		this.next = null;
		this.draw();
	}
	clear(): void {
		this.verts = [];
		this.done = false;
		this.next = null;
		this.cuts.clear();
		this.draw();
	}
	/** 辺の途中の点 */
	private edge(a: LonLat, b: LonLat): LonLat[] {
		const k = a + "/" + b;
		let l = this.cuts.get(k);
		if (!l) {
			if (this.cuts.size > 400) this.cuts.clear();
			this.cuts.set(k, (l = arc(a, b, CUTS)));
		}
		return l;
	}
	changed(): void {
		this.host.changed();
	}
	draw(): void {
		const { canvas: c } = this,
			w = c.clientWidth,
			h = c.clientHeight,
			dpr = Math.min(devicePixelRatio || 1, 2);
		if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
			c.width = Math.round(w * dpr);
			c.height = Math.round(h * dpr);
		}
		const g = c.getContext("2d")!;
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, w, h);
		this.paint(g);
	}
	/** 今の視点で描く（CSS px）。画面の保存と印刷の絵にも、同じ物を描く */
	private paint(g: CanvasRenderingContext2D): void {
		const { globe, host, shown, verts } = this;
		if (!shown.length) return;
		const eye = globe.projector(),
			put = (p: LonLat): V3 => globe.place(p, globe.heightAt(p) ?? 0),
			at = (p: LonLat): Px | null => eye.at(put(p)),
			closed = !!host.closed && shown.length > 2;
		g.lineJoin = g.lineCap = "round";
		g.lineWidth = 2;
		g.strokeStyle = host.look.line;
		const edges = shown.flatMap((a, i): LonLat[][] => {
			const b = shown[i + 1] ?? (closed ? shown[0] : null);
			return b ? [this.edge(a, b)] : [];
		});
		if (closed && host.look.fill) {
			const ring = eye.ring(edges.flatMap((e) => e.slice(1).map(put)));
			g.beginPath();
			for (const [x, y] of ring) g.lineTo(x, y);
			g.closePath();
			g.fillStyle = host.look.fill;
			g.fill();
		}
		g.beginPath();
		for (const e of edges) {
			let was: Px | null = null;
			for (const p of e) {
				const q = at(p);
				if (q && was && Math.abs(q[0] - was[0]) < eye.tear) g.lineTo(q[0], q[1]);
				else if (q) g.moveTo(q[0], q[1]);
				was = q;
			}
		}
		g.lineWidth = 5;
		g.strokeStyle = "rgba(255,255,255,.7)";
		g.stroke();
		g.lineWidth = 2;
		g.strokeStyle = host.look.line;
		g.stroke(); // 夜の地図や写真の上でも見えるよう、白い縁を付ける
		const dot = (p: LonLat, r: number, color: string): void => {
			const q = at(p);
			if (!q) return;
			g.beginPath();
			g.arc(q[0], q[1], r, 0, 2 * Math.PI);
			g.fillStyle = color;
			g.fill();
			g.lineWidth = 1.5;
			g.strokeStyle = host.look.line;
			g.stroke();
		};
		for (const p of verts) dot(p, 4, host.look.dot);
		host.over?.({
			g,
			at,
			dot,
			text: (p, s) => {
				const q = at(p);
				if (!q) return;
				g.font = "600 12px system-ui, sans-serif";
				g.textAlign = "center";
				g.textBaseline = "middle";
				g.lineWidth = 4;
				g.strokeStyle = "rgba(255,255,255,.92)";
				g.strokeText(s, q[0], q[1]);
				g.fillStyle = host.look.line;
				g.fillText(s, q[0], q[1]);
			},
		});
	}
	destroy(): void {
		this.off.abort();
		for (const f of this.undo) f();
		this.globe.claim(null);
		this.canvas.parentElement?.classList.remove("tracing");
		this.canvas.remove();
	}
}
