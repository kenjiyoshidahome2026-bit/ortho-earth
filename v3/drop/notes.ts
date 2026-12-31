// 注釈（anno.ts）のうち、画面の大きさで決まる物を描く：印・絵・字・3D のピン・帯・ぼかした面。形は V2 と geoedit と同じ geopbf/edit/draw。面と線の地は、地図に貼ってある。
import { BOTTOM_ANCHOR, PICTO, SHAPE_SCALE, buildLinePath } from "geopbf/edit/draw";
import { sanitizeHTML } from "geopbf/sanitize";
import { make } from "../kit/make.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { Drawing, Globe } from "../src/globe.ts";
import type { V3 } from "../src/math.ts";
import { DEF, size, word } from "./note.ts";
import type { Note } from "./note.ts";
import { inside } from "./track.ts";

type G = CanvasRenderingContext2D;
type Point = [number, number];
const FONT = '"Noto Sans JP", "Hiragino Sans", system-ui, sans-serif';
/** 指先の余り（px） */
const REACH = 8;
/** これより低い所は、地面の下に潜らないよう、地面まで上げる（m） */
const LOW = 9000;
const color = (n: Note, key: string, or: string): string => word(n.props[key]) || or;
/** 印の名前 → 真ん中が 0, 0・半径 1 の形（絵文字の形は 24×24 の枠を、足元か真ん中に合わせる） */
const shapes = new Map<string, Path2D>();
function shape(kind: string): Path2D {
	let p = shapes.get(kind);
	if (p) return p;
	shapes.set(kind, (p = new Path2D()));
	if (PICTO[kind]) p.addPath(new Path2D(PICTO[kind]), new DOMMatrix([1 / 12, 0, 0, 1 / 12, -1, BOTTOM_ANCHOR.has(kind) ? -2 : -1]));
	else if (kind === "square") p.rect(-1, -1, 2, 2);
	else {
		const l =
			kind === "triangle"
				? [
						[0, -1],
						[0.87, 0.5],
						[-0.87, 0.5],
					]
				: kind === "diamond"
					? [
							[0, -1],
							[1, 0],
							[0, 1],
							[-1, 0],
						]
					: kind === "star"
						? Array.from({ length: 10 }, (_, i) => {
								const a = (i / 5 - 0.5) * Math.PI,
									r = i % 2 ? 0.45 : 1;
								return [r * Math.cos(a), r * Math.sin(a)];
							})
						: null;
		if (l) {
			l.forEach(([x, y], i) => (i ? p!.lineTo(x, y) : p!.moveTo(x, y)));
			p.closePath();
		} else p.arc(0, 0, 1, 0, 7);
	}
	return p;
}
/** 白い縁の字。bottom＝下端を y に、違えば真ん中を y に合わせる。戻り＝字の箱 */
function letters(g: G, text: string, x: number, y: number, px: number, ink: string, bottom: boolean): [number, number, number, number] {
	g.font = `${px}px ${FONT}`;
	g.textAlign = "center";
	g.textBaseline = "alphabetic";
	g.lineJoin = "round";
	const l = text.split(/\\n|\n/),
		top = bottom ? y - (l.length - 1) * px * 1.2 : y + px * 0.35 - (l.length - 1) * px * 0.6;
	let w = 0;
	g.lineWidth = 3;
	g.strokeStyle = "rgba(255,255,255,.85)";
	g.fillStyle = "#223";
	g.fillStyle = ink;
	l.forEach((s, i) => {
		g.strokeText(s, x, top + i * px * 1.2);
		g.fillText(s, x, top + i * px * 1.2);
		w = Math.max(w, g.measureText(s).width);
	});
	return [x - w / 2, top - px, x + w / 2, top + (l.length - 1) * px * 1.2];
}

export class Notes {
	private at: V3[][][] = [];
	/** 空中の物の、真下の地面 */ private feet = new Map<Note, V3[][]>();
	private when = -Infinity;
	private seen: { n: Note; box: [number, number, number, number]; i: number }[] = [];
	private paths = new Map<Note, Path2D>();
	private key = "";
	private pen = document.createElement("canvas").getContext("2d")!;
	private tip = make("div", { id: "tip", hidden: true });
	private off = new AbortController();
	private shut: () => void;
	private said = "";
	private globe: Globe;
	private name: string;
	private notes: Note[];
	constructor(globe: Globe, name: string, notes: Note[]) {
		this.globe = globe;
		this.name = name;
		this.notes = notes;
		this.shut = globe.addDrawing({ draw: (g, still) => this.draw(g, still), hit: (x, y) => this.hit(x, y) });
		if (!notes.some((n) => word(n.props["@tip"]))) return;
		document.body.append(this.tip); // マウスを乗せた時の札。指では、押した時の札に出る
		addEventListener(
			"pointermove",
			(e) => {
				const over =
					e.pointerType === "mouse" && !e.buttons && e.target instanceof HTMLCanvasElement
						? this.find(e.offsetX, e.offsetY)
						: null;
				this.hover(over ? word(over.props["@tip"]) : "", e.clientX, e.clientY);
			},
			{ signal: this.off.signal, passive: true },
		);
		document.addEventListener("pointerleave", () => this.hover("", 0, 0), { signal: this.off.signal });
	}
	close(): void {
		this.off.abort();
		this.tip.remove();
		this.shut();
		for (const n of this.notes) n.icon?.close();
		this.notes = [];
	}
	private hover(html: string, x: number, y: number): void {
		const { tip } = this;
		if (html !== this.said) {
			this.said = html;
			tip.innerHTML = html && sanitizeHTML(html);
		}
		tip.hidden = !html;
		if (!html) return;
		tip.style.left = `${Math.max(8, Math.min(x + 14, innerWidth - tip.offsetWidth - 8))}px`;
		tip.style.top = `${y + 18 + tip.offsetHeight > innerHeight ? y - tip.offsetHeight - 10 : y + 18}px`;
	}
	/** 点の高さ。細かい地面が届くと変わるので、0.5 秒ごとに読み直す */
	private stand(still: boolean): void {
		const now = performance.now();
		if (!still && now - this.when < 500) return;
		this.when = now;
		const { globe } = this,
			up = (lon: number, lat: number): V3 => globe.place([lon, lat], globe.heightAt([lon, lat]) ?? 0);
		const each = (n: Note, f: (lon: number, lat: number, k: number, i: number) => V3): V3[][] =>
			n.parts.map((p, k) => Array.from({ length: p.length / 2 }, (_, i) => f(p[2 * i], p[2 * i + 1], k, i)));
		this.at = this.notes.map((n) => {
			const { air } = n;
			if (!air) return each(n, up);
			if (air.wall) this.feet.set(n, each(n, up));
			return each(n, (lon, lat, k, i) => {
				const h = air.h[k][i];
				if (!air.over && h >= LOW) return globe.place([lon, lat], h);
				const g = globe.heightAt([lon, lat]) ?? 0;
				return globe.place([lon, lat], air.over ? g + h : Math.max(g, h));
			});
		});
		this.key = "";
	}
	/** 線と面の、今の画面での形。描く時と、指先に在る物を探す時だけ作る */
	private path(i: number): Path2D {
		const n = this.notes[i],
			key = JSON.stringify([this.globe.view, innerWidth, innerHeight, this.globe.flat, this.when]);
		if (key !== this.key) {
			this.key = key;
			this.paths.clear();
		}
		let path = this.paths.get(n);
		if (path) return path;
		this.paths.set(n, (path = new Path2D()));
		const { at, ring, tear } = this.globe.projector();
		for (const l of this.at[i]) {
			if (n.type === 2) {
				ring(l).forEach(([x, y], k) => (k ? path!.lineTo(x, y) : path!.moveTo(x, y)));
				path.closePath();
				continue;
			}
			let run: Point[] = [];
			const p = n.props,
				end = (): void => {
					if (run.length > 1)
						if (n.flat || n.air) run.forEach(([x, y], k) => (k ? path!.lineTo(x, y) : path!.moveTo(x, y)));
						else
							buildLinePath(
								path!,
								run,
								size(p["@width"], 1.5),
								word(p["@start"]) || word(p["@cap0"]),
								word(p["@end"]) || word(p["@cap1"]),
							);
					run = [];
				};
			for (const q of l) {
				const s = at(q),
					last = run.at(-1);
				if (!s || (last && Math.abs(s[0] - last[0]) > tear)) end();
				if (s) run.push(s);
			}
			end();
		}
		return path;
	}
	private draw(g: G, still: boolean): void {
		this.seen = [];
		const { globe, notes } = this;
		if (!globe.overlays) return;
		this.stand(still);
		g.lineCap = g.lineJoin = "round";
		const k = g.getTransform().a,
			out = (n: Note): boolean => !!n.avail && !inside(n.avail, globe.time);
		notes.forEach((n, i) => {
			// ぼかした面：影だけを画面に残す（ctx.filter の無い Safari でも効く）
			if (n.type !== 2 || n.flat) return;
			const far = 1e5;
			g.save();
			g.translate(-far, 0);
			g.shadowOffsetX = far * k;
			g.shadowBlur = 2 * k * Math.min(size(n.props["@blur"], 0), 100);
			g.shadowColor = "rgba(120,170,221,.5)";
			g.shadowColor = color(n, "@fill", "rgba(120,170,221,.5)");
			g.fillStyle = "#000";
			g.fill(this.path(i), "evenodd");
			g.restore();
		});
		notes.forEach((n, i) => {
			if (n.type !== 1 || n.flat || out(n)) return;
			const p = this.path(i);
			if (n.air) {
				const l = this.feet.get(n);
				if (l) this.curtain(g, this.at[i], l, color(n, "@fill", DEF.fill));
				g.lineWidth = size(n.props["@width"], 1.5);
				g.strokeStyle = DEF.line;
				g.strokeStyle = color(n, "@stroke", DEF.line);
				g.stroke(p);
				return;
			}
			g.fillStyle = DEF.fill;
			g.fillStyle = color(n, "@fill", DEF.fill);
			g.fill(p);
			g.lineWidth = 1.5;
			g.strokeStyle = DEF.line;
			g.strokeStyle = color(n, "@stroke", DEF.line);
			g.stroke(p);
		});
		const { at } = globe.projector(),
			w = innerWidth,
			h = innerHeight;
		this.names = [];
		notes.forEach((n, i) => {
			if (n.type === 0 && !out(n))
				this.at[i][0].forEach((q, j) => {
					const s = at(q);
					if (s && s[0] > -60 && s[0] < w + 60 && s[1] > -60 && s[1] < h + 60) this.symbol(g, n, i, j, s, at);
				});
		});
	}
	private names: [number, number, number, number][] = [];
	/** 線から地面までの幕 */
	private curtain(g: G, top: V3[][], low: V3[][], ink: string): void {
		const { at, tear } = this.globe.projector();
		g.fillStyle = DEF.fill;
		g.fillStyle = ink;
		g.beginPath();
		top.forEach((l, k) => {
			for (let i = 1; i < l.length; i++) {
				const q = [at(l[i - 1]), at(l[i]), at(low[k][i]), at(low[k][i - 1])];
				if (q.some((s) => !s) || Math.abs(q[0]![0] - q[1]![0]) > tear) continue;
				// 隣と向きが逆でも塗りが抜けないよう、左回りに揃える
				const p = q as Point[],
					area = p.reduce((s, [x, y], j) => s + x * p[(j + 1) % 4][1] - p[(j + 1) % 4][0] * y, 0);
				(area < 0 ? p.reverse() : p).forEach(([x, y], j) => (j ? g.lineTo(x, y) : g.moveTo(x, y)));
				g.closePath();
			}
		});
		g.fill();
	}
	/** KML の印：絵を、決められた大きさ・向き・合わせる所で。名前は、先に描いた名前と重なれば出さない */
	private pin(g: G, n: Note, x: number, y: number, foot: Point | null): void {
		const p = n.pin!,
			name = p.px ? word(n.props.name) : "";
		if (foot) {
			g.beginPath();
			g.moveTo(...foot);
			g.lineTo(x, y);
			g.lineWidth = size(n.props["@width"], 1);
			g.strokeStyle = color(n, "@stroke", "#fff");
			g.stroke();
		}
		g.save();
		g.translate(x, y);
		g.rotate((p.turn * Math.PI) / 180);
		if (n.icon) {
			g.imageSmoothingQuality = "high";
			g.drawImage(n.icon, -p.x, -p.y, p.w, p.h);
		} else {
			g.beginPath();
			g.arc(0, 0, 4, 0, 7);
			g.fillStyle = color(n, "@fill", DEF.dot);
			g.fill();
			g.lineWidth = 1;
			g.strokeStyle = "#fff";
			g.stroke();
		}
		g.restore();
		this.seen.push({ n, box: [x - p.x, y - p.y, x - p.x + p.w, y - p.y + p.h], i: 0 });
		if (!name) return;
		g.font = `600 ${p.px}px ${FONT}`;
		const left = x - p.x + p.w + 4,
			mid = y - p.y + p.h / 2,
			box: [number, number, number, number] = [left, mid - p.px * 0.6, left + g.measureText(name).width, mid + p.px * 0.6];
		if (this.names.some((b) => b[0] < box[2] && b[2] > box[0] && b[1] < box[3] && b[3] > box[1])) return;
		this.names.push(box);
		g.textAlign = "left";
		g.textBaseline = "middle";
		g.lineWidth = 3;
		g.strokeStyle = "rgba(0,0,0,.75)";
		g.fillStyle = p.ink;
		g.strokeText(name, left, mid);
		g.fillText(name, left, mid);
	}
	private symbol(g: G, n: Note, i: number, j: number, [x, y]: Point, at: (p: V3) => Point | null): void {
		if (n.pin) {
			const f = this.feet.get(n)?.[0][j];
			return this.pin(g, n, x, y, f ? at(f) : null);
		}
		const kind = word(n.props["@shape"]),
			text = word(n.props["@text"]),
			px = size(n.props["@size"], 24),
			fill = color(n, "@fill", DEF.dot),
			see = (...box: [number, number, number, number]): void => {
				this.seen.push({ n, box, i: j });
			};
		const paint = (p: Path2D, cx: number, cy: number, r: number, edge: string, width: number): void => {
			g.save();
			g.translate(cx, cy);
			g.scale(r, r);
			g.fillStyle = DEF.dot;
			g.fillStyle = fill;
			g.fill(p, "evenodd");
			g.lineWidth = width / r;
			g.strokeStyle = edge;
			g.stroke(p);
			g.restore();
		};
		if (!n.icon && kind === "pin") {
			// 地面から、画面の大きさの 2 倍の高さに立てた棒と玉。真上からは円に見える
			const [lon, lat] = this.notes[i].parts[0].subarray(2 * j),
				top = at(
					this.globe.place([lon, lat], (this.globe.heightAt([lon, lat]) ?? 0) + 2 * px * metersPerPixel(this.globe.view.zoom)),
				);
			if (!top) return;
			const r = (px / 2) * SHAPE_SCALE.pin;
			g.fillStyle = "rgba(0,0,0,.35)";
			g.beginPath();
			g.arc(x, y, 2, 0, 7);
			g.fill();
			g.beginPath();
			g.moveTo(x, y);
			g.lineTo(...top);
			g.lineWidth = Math.max(1.5, px / 8);
			g.strokeStyle = color(n, "@stroke", "rgba(30,40,60,.6)");
			g.stroke();
			paint(shape("circle"), ...top, r, color(n, "@stroke", "rgba(0,0,0,.45)"), 1.5);
			see(top[0] - r, top[1] - r, top[0] + r, top[1] + r);
			if (text) letters(g, text, top[0], top[1] - r - 2, 12, color(n, "@stroke", "#223"), true);
			return;
		}
		if (!n.icon && !kind && text) return see(...letters(g, text, x, y, Math.max(11, px * 0.7), color(n, "@fill", "#223"), false));
		const foot = !n.icon && BOTTOM_ANCHOR.has(kind),
			half = n.icon || kind ? px / 2 : 4;
		if (n.icon) {
			g.imageSmoothingQuality = "high";
			g.drawImage(n.icon, x - half, y - half, px, px);
		} else if (kind)
			paint(
				shape(kind),
				x,
				y,
				half * (SHAPE_SCALE[kind] ?? 1),
				color(n, "@stroke", PICTO[kind] ? "rgba(0,0,0,.35)" : "rgba(0,0,0,.45)"),
				1.5,
			);
		else paint(shape("circle"), x, y, 4, "rgba(0,0,0,.4)", 1.5);
		if (foot) see(x - half, y - px * 1.1, x + px * (kind === "flag" ? 0.75 : 0.5), y);
		else see(x - half, y - half, x + half, y + half);
		if (text) letters(g, text, x, y - px * (foot ? 1.4 : 0.6) - 3, 12, color(n, "@stroke", "#223"), true);
	}
	/** 指先に在る注釈：印・線・面の順。後に描いた物が先 */
	private find(x: number, y: number): Note | null {
		if (!this.globe.overlays || !this.at.length || this.globe.body !== "earth") return null;
		for (const { n, box: b } of [...this.seen].reverse()) if (x > b[0] - 4 && x < b[2] + 4 && y > b[1] - 4 && y < b[3] + 4) return n;
		const { pen, notes } = this;
		for (const type of [1, 2])
			for (let i = notes.length - 1; i >= 0; i--) {
				const n = notes[i];
				if (n.type !== type || (n.avail && !inside(n.avail, this.globe.time))) continue;
				const p = this.path(i);
				pen.lineWidth = Math.max(n.flat ? size(n.props["@width"], 1.5) : 0, 2 * REACH);
				if (
					pen.isPointInStroke(p, x, y) ||
					((type === 2 || !(n.flat || n.air)) && pen.isPointInPath(p, x, y, type === 2 ? "evenodd" : "nonzero"))
				)
					return n;
			}
		return null;
	}
	private hit(x: number, y: number): ReturnType<NonNullable<Drawing["hit"]>> {
		const n = this.find(x, y);
		this.hover("", 0, 0);
		return n && { from: this.name, props: n.props, shapes: n.type ? [{ type: n.type, parts: n.parts }] : [] };
	}
}
