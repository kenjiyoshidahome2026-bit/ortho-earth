// Cesium の entity の点・絵・字・軌跡と、高さのある線を、地図の字の上に描く。置き方と色の決まりは V2（packages/globe の czml-draw.ts）と同じ。
import type { Drawing, Globe } from "../src/globe.ts";
import { sub, len } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { inside, numberAt, rawAt, shownAt } from "../drop/track.ts";
import type { Interval } from "../drop/track.ts";

type Near = ArrayLike<number> | null | undefined;
interface Mark {
	show?: unknown;
	/** 目からの距離で変える：大きさ（scaleByDistance）と濃さ（translucencyByDistance） */ sbd?: Near;
	tbd?: Near;
}
interface Look {
	point?: (Mark & { size: number; color: string; outline?: string | null; outlineWidth?: number }) | null;
	image?: (Mark & { src: string; scale: number; offset: [number, number] }) | null;
	label?:
		| (Mark & {
				text: string | null;
				color: string;
				outline?: string | null;
				px: number;
				offset: [number, number];
				align: string;
				bg?: string | null;
				bgPad?: [number, number];
		  })
		| null;
	path?: {
		show?: unknown;
		width: number;
		color: string;
		lead?: unknown;
		trail?: unknown;
		resolution?: unknown;
		outline?: { color: string; width: number } | null;
		glow?: number | null;
	} | null;
}
export interface Trail {
	id: string;
	name?: string | null;
	/** 時刻（ms）と、地球の中心から測った座標（m） */ t: Float64Array;
	p: Float64Array;
	degree: number;
	avail: Interval[] | null;
	style: Look;
}
export interface Wire {
	p: number[];
	color: string;
	width: number;
	avail: Interval[] | null;
	show: unknown;
	dash?: { len: number; pattern: number } | null;
	arrow?: boolean;
}
type Spot = [number, number];

/** NearFarScalar：距離の 2 乗で割合をとり、0.2 乗して補う（BillboardCollectionVS と同じ） */
export function nearFar(nf: ArrayLike<number>, d: number): number {
	const n2 = nf[0] ** 2,
		f2 = nf[2] ** 2,
		t = Math.min(1, Math.max(0, (d * d - n2) / (f2 - n2 || 1))) ** 0.2;
	return nf[1] + (nf[3] - nf[1]) * t;
}
/** 16 ビットの模様（下位から）→ setLineDash の並びと、始める所。線の無い模様は null */
export function dashOf({ len: l, pattern }: { len: number; pattern: number }): { dash: number[]; from: number } | null {
	const on = (i: number): boolean => ((pattern >> (i & 15)) & 1) === 1,
		first = [...Array(16).keys()].find((i) => on(i) && !on(i + 15));
	if (first === undefined) return on(0) ? { dash: [], from: 0 } : null;
	const dash: number[] = [];
	let run = 0;
	for (let i = 0; i < 16; i++) {
		run++;
		if (i === 15 || on(first + i) !== on(first + i + 1)) {
			dash.push((run * l) / 16);
			run = 0;
		}
	}
	return { dash, from: ((16 - first) % 16) * (l / 16) };
}
const FONT = '"Noto Sans",system-ui,sans-serif';
export class Strokes implements Drawing {
	private trails: Trail[] = [];
	private wires: Wire[] = [];
	private images = new Map<string, ImageBitmap | null>();
	/** 最後に描いた印 */ private spots: { x: number; y: number; r: number; id: string }[] = [];
	private globe: Globe;
	private off: () => void;
	constructor(globe: Globe) {
		this.globe = globe;
		this.off = globe.addDrawing(this);
	}
	post(m: { type: "tracks"; tracks?: Trail[] } | { type: "lines"; lines?: Wire[] } | { type: "clear" }): void {
		if (m.type === "tracks") {
			this.trails = m.tracks ?? [];
			for (const { style } of this.trails) if (style?.image) this.load(style.image.src);
		} else if (m.type === "lines") this.wires = m.lines ?? [];
		else this.trails = this.wires = [];
		this.globe.repaint();
	}
	private load(src: string): void {
		if (this.images.has(src)) return;
		this.images.set(src, null);
		if (!/^(data:|blob:|https?:)/.test(src)) return;
		fetch(src, { credentials: "omit" })
			.then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))))
			.then((b) => createImageBitmap(b))
			.then(
				(im) => {
					this.images.set(src, im);
					this.globe.repaint();
				},
				() => {}, // 読めない絵は、点で描く
			);
	}
	/** 見える所ごとに切った、画面の線。地球の縁に掛かる所は、縁まで引く */
	private runs(pts: V3[], at: (p: V3) => Spot | null): Spot[][] {
		const out: Spot[][] = [],
			edge = (a: V3, b: V3): Spot | null => {
				let lo = 0,
					hi = 1,
					s: Spot | null = null;
				for (let i = 0; i < 20; i++) {
					const m = (lo + hi) / 2,
						q = at([0, 1, 2].map((k) => a[k] + (b[k] - a[k]) * m) as V3);
					if (q) {
						lo = m;
						s = q;
					} else hi = m;
				}
				return s;
			};
		let run: Spot[] = [],
			was: V3 | null = null,
			seen = false;
		for (const p of pts) {
			const s = at(p);
			if (s) {
				if (!seen && was) run.push(...(edge(p, was) ? [edge(p, was)!] : []));
				run.push(s);
			} else if (seen && was) {
				const e = edge(was, p);
				if (e) run.push(e);
				out.push(run);
				run = [];
			}
			was = p;
			seen = !!s;
		}
		if (run.length) out.push(run);
		return out.filter((r) => r.length > 1);
	}
	private line(g: CanvasRenderingContext2D, runs: Spot[][], color: string, width: number): void {
		g.beginPath();
		for (const r of runs) r.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
		g.strokeStyle = color;
		g.lineWidth = width;
		g.stroke();
	}
	/** 終わりの点が先の矢：軸は幅の 1/3、先は幅の 1.5 倍の三角 */
	private arrow(g: CanvasRenderingContext2D, r: Spot[], color: string, width: number): void {
		const [a, b] = r.slice(-2),
			l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1,
			u = (b[0] - a[0]) / l,
			v = (b[1] - a[1]) / l,
			head = Math.min(l, width * 1.5),
			foot: Spot = [b[0] - u * head, b[1] - v * head];
		this.line(g, [[...r.slice(0, -1), foot]], color, Math.max(1, width / 3));
		g.beginPath();
		g.moveTo(b[0], b[1]);
		g.lineTo(foot[0] - (v * width) / 2, foot[1] + (u * width) / 2);
		g.lineTo(foot[0] + (v * width) / 2, foot[1] - (u * width) / 2);
		g.fillStyle = color;
		g.fill();
	}
	/** その時刻の所。標本が 1 つなら、いつもそこ */
	private at(k: Trail, ms: number): V3 | null {
		if (!inside(k.avail, ms)) return null;
		return k.t.length === 1 ? [k.p[0], k.p[1], k.p[2]] : rawAt(k, ms);
	}
	draw(g: CanvasRenderingContext2D): void {
		const { globe } = this,
			{ at } = globe.projector(),
			ms = globe.time,
			eye = globe.eye.pos;
		this.spots = [];
		g.save();
		g.lineCap = "butt";
		g.lineJoin = "round";
		for (const w of this.wires) {
			if (!inside(w.avail, ms) || !shownAt(w.show, ms)) continue;
			const pts: V3[] = [];
			for (let i = 0; i + 2 < w.p.length; i += 3) pts.push([w.p[i], w.p[i + 1], w.p[i + 2]]);
			const runs = this.runs(pts, at);
			if (w.arrow) for (const r of runs) this.arrow(g, r, w.color, w.width);
			else {
				const d = w.dash && dashOf(w.dash);
				if (w.dash && !d) continue;
				if (d) {
					g.setLineDash(d.dash);
					g.lineDashOffset = d.from;
				}
				this.line(g, runs, w.color, w.width);
				g.setLineDash([]);
			}
		}
		const marks: { s: Spot; far: number; k: Trail }[] = [];
		for (const k of this.trails) {
			if (!inside(k.avail, ms)) continue;
			const h = k.style.path;
			if (h && k.t.length > 1 && shownAt(h.show, ms)) {
				const lead = numberAt(h.lead, ms),
					trail = numberAt(h.trail, ms),
					from = Math.max(k.t[0], trail === null ? -Infinity : ms - trail * 1000),
					to = Math.min(k.t[k.t.length - 1], lead === null ? Infinity : ms + lead * 1000),
					step = Math.max((numberAt(h.resolution, ms) ?? 60) * 1000, (to - from) / 4000);
				if (to > from) {
					const when = [from, ...[...k.t].filter((t) => t > from && t < to), to],
						pts: V3[] = [];
					when.forEach((t, i) => {
						const next = when[i + 1];
						for (let x = t; x === t || x < next - 1; x += step) {
							const q = rawAt(k, x);
							if (q) pts.push(q);
							if (next === undefined) break;
						}
					});
					const runs = this.runs(pts, at),
						rim = h.outline?.width ? h.outline : null;
					if (rim) this.line(g, runs, rim.color, h.width);
					if (typeof h.glow === "number") {
						// 細い芯と、薄い光
						g.save();
						g.globalAlpha = 0.25;
						this.line(g, runs, h.color, h.width);
						g.globalAlpha = 0.5;
						this.line(g, runs, h.color, h.width / 2);
						g.restore();
						this.line(g, runs, h.color, Math.max(1, h.width * h.glow));
					} else this.line(g, runs, h.color, rim ? Math.max(1, h.width - rim.width) : h.width);
				}
			}
			const q = this.at(k, ms),
				s = q && at(q);
			if (s) marks.push({ s, far: len(sub(q, eye)), k });
		}
		// 目に近い物ほど上
		marks.sort((a, b) => b.far - a.far);
		for (const { s, far, k } of marks) this.mark(g, s, far, k, ms);
		g.restore();
	}
	private mark(g: CanvasRenderingContext2D, [x, y]: Spot, far: number, { id, style }: Trail, ms: number): void {
		const { point, image, label } = style,
			im = image && shownAt(image.show, ms) ? this.images.get(image.src) : null,
			near = (v: Near): number => (v ? nearFar(v, far) : 1);
		let r = 4;
		if (image && im) {
			const k = near(image.sbd),
				w = im.width * image.scale * k,
				h = im.height * image.scale * k;
			g.globalAlpha = near(image.tbd);
			g.drawImage(im, x + image.offset[0] * k - w / 2, y + image.offset[1] * k - h / 2, w, h);
			g.globalAlpha = 1;
			r = Math.max(r, Math.min(w, h) / 2);
		} else if (point && shownAt(point.show, ms)) {
			const k = near(point.sbd),
				rim = point.outline ? (point.outlineWidth ?? 0) : 0;
			g.globalAlpha = near(point.tbd);
			if (rim) {
				g.beginPath();
				g.arc(x, y, (point.size * k) / 2 + rim, 0, 7);
				g.fillStyle = point.outline!;
				g.fill();
			}
			g.beginPath();
			g.arc(x, y, (point.size * k) / 2, 0, 7);
			g.fillStyle = point.color;
			g.fill();
			g.globalAlpha = 1;
			r = Math.max(r, (point.size * k) / 2 + rim);
		}
		this.spots.push({ x, y, r, id });
		if (!label?.text || !shownAt(label.show, ms)) return;
		const k = near(label.sbd),
			px = label.px * k,
			rows = label.text.split("\n");
		g.globalAlpha = near(label.tbd);
		g.font = `${px}px ${FONT}`;
		g.textBaseline = "middle";
		g.textAlign = "left";
		const wide = rows.map((t) => g.measureText(t).width),
			all = Math.max(...wide),
			x0 = x + label.offset[0] * k - (label.align === "left" ? 0 : label.align === "right" ? all : all / 2),
			y0 = y + label.offset[1] * k - (px * 1.2 * (rows.length - 1)) / 2;
		if (label.bg) {
			const [px1, py] = label.bgPad ?? [7, 5];
			g.fillStyle = label.bg;
			g.fillRect(x0 - px1, y0 - px * 0.6 - py, all + 2 * px1, px * 1.2 * rows.length + 2 * py);
		}
		rows.forEach((t, i) => {
			const left = x0 + (label.align === "right" ? all - wide[i] : label.align === "left" ? 0 : (all - wide[i]) / 2),
				mid = y0 + px * 1.2 * i;
			g.lineWidth = 3;
			g.strokeStyle = label.outline || "rgba(0,0,0,0.85)";
			g.strokeText(t, left, mid);
			g.fillStyle = label.color;
			g.fillText(t, left, mid);
		});
		g.globalAlpha = 1;
	}
	/** 画面の点に一番近い印 */
	pick(x: number, y: number, within = 3): { id: string; distance: number } | null {
		let best: { id: string; distance: number } | null = null;
		for (const m of this.spots) {
			const distance = Math.hypot(m.x - x, m.y - y);
			if (distance - m.r <= within && (!best || distance <= best.distance)) best = { id: m.id, distance };
		}
		return best;
	}
	remove(): void {
		this.off();
		for (const i of this.images.values()) i?.close();
		this.images.clear();
	}
}
