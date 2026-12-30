// symbol の層の置き方：絵（addImage）と字の枠を決め、先に置いた物と重なる物を外す。描くのは layers.ts。
import type { Line } from "./rich.ts";

export type Box = [number, number, number, number];
type Read = (k: string, or: unknown) => any;

/** 登録した絵。wide・tall＝CSS px */
export interface Image {
	source: CanvasImageSource;
	wide: number;
	tall: number;
	/** 伸びる所と、字を入れる所（CSS px。icon-text-fit で使う） */ stretch?: {
		x: [number, number][];
		y: [number, number][];
		content: Box;
	};
	/** 毎コマ呼ぶ。絵を描き替えたら true */ render?(): void;
}
/** anchor＝その名の側が点に付く。[左から, 上から] の割合 */
const ANCHOR: Record<string, [number, number]> = {
	center: [0.5, 0.5],
	left: [0, 0.5],
	right: [1, 0.5],
	top: [0.5, 0],
	bottom: [0.5, 1],
	"top-left": [0, 0],
	"top-right": [1, 0],
	"bottom-left": [0, 1],
	"bottom-right": [1, 1],
};
const anchorOf = (k: string): [number, number] => ANCHOR[k] ?? ANCHOR.center;

/** 置いた枠の表。升に分けて、近い物だけと比べる */
export class Taken {
	private cells = new Map<number, Box[]>();
	private *near(b: Box): Generator<number> {
		for (let y = b[1] >> 6; y <= b[3] >> 6; y++) for (let x = b[0] >> 6; x <= b[2] >> 6; x++) yield y * 4096 + x;
	}
	free(b: Box): boolean {
		for (const k of this.near(b))
			for (const c of this.cells.get(k) ?? []) if (c[0] < b[2] && c[2] > b[0] && c[1] < b[3] && c[3] > b[1]) return false;
		return true;
	}
	add(b: Box): void {
		for (const k of this.near(b)) {
			const l = this.cells.get(k);
			if (l) l.push(b);
			else this.cells.set(k, [b]);
		}
	}
}
export interface Placed {
	icon: { image: Image; box: Box; turn: number } | null;
	text: {
		/** 大きさや色の混ざった字なら、行ごとの並び */ rich?: Line[];
		lines: string[];
		box: Box;
		size: number;
		align: "left" | "center" | "right";
		turn: number;
	} | null;
}
/** 回した四角を囲む枠 */
function around(b: Box, x: number, y: number, turn: number): Box {
	if (!turn) return b;
	const c = Math.cos(turn),
		s = Math.sin(turn),
		out: Box = [Infinity, Infinity, -Infinity, -Infinity];
	for (const px of [b[0], b[2]])
		for (const py of [b[1], b[3]]) {
			const qx = x + (px - x) * c - (py - y) * s,
				qy = y + (px - x) * s + (py - y) * c;
			out[0] = Math.min(out[0], qx);
			out[1] = Math.min(out[1], qy);
			out[2] = Math.max(out[2], qx);
			out[3] = Math.max(out[3], qy);
		}
	return out;
}
/** icon-text-fit：字の枠を囲む、絵の枠 */
function framed(im: Image, b: Box, fit: string, layout: Read): Box {
	const [t, r, d, l] = layout("icon-text-fit-padding", [0, 0, 0, 0]) as number[],
		k = layout("icon-size", 1) as number,
		c = im.stretch?.content ?? [0, 0, im.wide, im.tall],
		cx = (b[0] + b[2]) / 2,
		cy = (b[1] + b[3]) / 2,
		wide = fit !== "height",
		tall = fit !== "width";
	return [
		wide ? b[0] - l - c[0] * k : cx - (im.wide * k) / 2,
		tall ? b[1] - t - c[1] * k : cy - (im.tall * k) / 2,
		wide ? b[2] + r + (im.wide - c[2]) * k : cx + (im.wide * k) / 2,
		tall ? b[3] + d + (im.tall - c[3]) * k : cy + (im.tall * k) / 2,
	];
}
/** 絵を枠に描く。伸びる所が決まっていれば、そこだけを伸ばす */
export function drawIcon(g: CanvasRenderingContext2D, im: Image, b: Box): void {
	const w = b[2] - b[0],
		h = b[3] - b[1];
	if (!im.stretch) return g.drawImage(im.source, b[0], b[1], w, h);
	const { width, height } = im.source as { width: number; height: number },
		parts = (list: [number, number][], size: number, room: number): [from: number, to: number, at: number, end: number][] => {
			const cuts = [...new Set([0, ...list.flat(), size])].sort((p, q) => p - q),
				soft = list.reduce((s, [p, q]) => s + q - p, 0),
				k = soft ? Math.max(0, room - size + soft) / soft : room / size;
			let at = 0;
			return cuts.slice(1).map((to, i) => {
				const from = cuts[i],
					grows = !soft || list.some(([p, q]) => p <= from && to <= q),
					start = at;
				at += (to - from) * (grows ? k : 1);
				return [from, to, start, at];
			});
		},
		sx = width / im.wide,
		sy = height / im.tall;
	for (const [x0, x1, l, r] of parts(im.stretch.x, im.wide, w))
		for (const [y0, y1, t, d] of parts(im.stretch.y, im.tall, h))
			if (r > l && d > t)
				g.drawImage(im.source, x0 * sx, y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy, b[0] + l, b[1] + t, r - l + 0.3, d - t + 0.3);
}
/** 点 (x, y) に、絵と字を置く。置けなければ null。turn＝線の向き（ラジアン） */
export function place(
	x: number,
	y: number,
	image: Image | null,
	lines: string[],
	measure: (s: string) => number,
	layout: Read,
	taken: Taken,
	turn = 0,
	rich?: Line[],
): Placed | null {
	const always = (k: string): boolean => layout(`${k}-overlap`, null) === "always" || !!layout(`${k}-allow-overlap`, false);
	let icon: Placed["icon"] = null,
		text: Placed["text"] = null;
	// 字に合わせて伸びる絵は、字が決まってから
	const fit = image && lines.length ? (layout("icon-text-fit", "none") as string) : "none";
	if (image && fit === "none") {
		const k = layout("icon-size", 1),
			[ax, ay] = anchorOf(layout("icon-anchor", "center")),
			[ox, oy] = layout("icon-offset", [0, 0]),
			w = image.wide * k,
			h = image.tall * k,
			left = x + ox * k - w * ax,
			top = y + oy * k - h * ay,
			box: Box = [left, top, left + w, top + h],
			own = turn + (layout("icon-rotate", 0) * Math.PI) / 180;
		if (always("icon") || taken.free(around(box, x, y, own))) icon = { image, box, turn: own };
		else if (!lines.length || !layout("icon-optional", false)) return null;
	}
	if (lines.length) {
		const size = layout("text-size", 16),
			wide = Math.max(...(rich ? rich.map((l) => l.wide) : lines.map(measure))),
			tall = rich ? rich.reduce((n, l) => n + l.tall, 0) : lines.length * size * layout("text-line-height", 1.2),
			many = layout("text-variable-anchor", null) as string[] | null,
			radial = layout("text-radial-offset", 0) as number,
			[ox, oy] = layout("text-offset", [0, 0]) as [number, number],
			over = always("text"),
			own = turn + (layout("text-rotate", 0) * Math.PI) / 180;
		for (const name of many ?? [layout("text-anchor", "center") as string]) {
			const [ax, ay] = anchorOf(name),
				sx = 1 - 2 * ax,
				sy = 1 - 2 * ay,
				r = radial && (sx && sy ? radial * Math.SQRT1_2 : radial),
				// 向きを選ぶ字は、ずらしも向きに合わせる
				dx = radial ? sx * r : many ? sx * Math.abs(ox) : ox,
				dy = radial ? sy * r : many ? sy * Math.abs(oy) : oy,
				left = x + dx * size - wide * ax,
				top = y + dy * size - tall * ay,
				box: Box = [left, top, left + wide, top + tall];
			const all = image && fit !== "none" ? framed(image, box, fit, layout) : box;
			if (!over && !taken.free(around(all, x, y, own))) continue;
			const j = layout("text-justify", "center") as string;
			text = {
				...(rich && { rich }),
				lines,
				box,
				size,
				align: j === "auto" ? (ax === 0 ? "left" : ax === 1 ? "right" : "center") : (j as "left"),
				turn: own,
			};
			if (all !== box) icon = { image: image!, box: all, turn: own };
			break;
		}
		if (!text && !(icon && layout("text-optional", false))) return null;
	}
	if (icon && !layout("icon-ignore-placement", false)) taken.add(around(icon.box, x, y, icon.turn));
	if (text && !layout("text-ignore-placement", false)) taken.add(around(text.box, x, y, text.turn));
	return icon || text ? { icon, text } : null;
}
