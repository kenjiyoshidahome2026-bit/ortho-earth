// 1 つの形を指す：周りを暗く覆う（spotlight）・縁を引く（outline）。国や公園を選んだ印や、マウスを乗せた合図に使う。名前と読み方は v2 の map.gadget.spotlight・outline と同じ。
// 地図の字と同じ 2D の canvas に描くので、引いた地球から街まで、いつでもすぐに出て、すぐに消せる。
import type { Globe } from "../src/globe.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { V3 } from "../src/math.ts";

type Ring = number[][];
/** GeoJSON の面。Feature・FeatureCollection・Polygon・MultiPolygon（outline は線も） */
export interface FocusShape {
	type: string;
	features?: readonly FocusShape[];
	geometry?: FocusShape | null;
	geometries?: readonly FocusShape[];
	coordinates?: unknown;
}
export interface FocusStyle {
	/** CSS の色。spotlight は既定が黒・outline は白 */ color?: string;
	/** 覆いの濃さ（0〜1・既定 0.55） */ opacity?: number;
	/** 線の太さ（px・既定 1.6） */ width?: number;
}
/** 形の中の輪と線。closed＝面の輪 */
export function linesOf(s: FocusShape | null | undefined): { closed: boolean; at: Ring }[] {
	if (!s) return [];
	if (s.type === "FeatureCollection") return (s.features ?? []).flatMap(linesOf);
	if (s.type === "Feature") return linesOf(s.geometry);
	if (s.type === "GeometryCollection") return (s.geometries ?? []).flatMap(linesOf);
	const c = s.coordinates;
	if (s.type === "Polygon") return (c as Ring[]).map((at) => ({ closed: true, at }));
	if (s.type === "MultiPolygon") return (c as Ring[][]).flat().map((at) => ({ closed: true, at }));
	if (s.type === "LineString") return [{ closed: false, at: c as Ring }];
	if (s.type === "MultiLineString") return (c as Ring[]).map((at) => ({ closed: false, at }));
	return [];
}
/** 西・南・東・北。日付変更線をまたぐ形は、東が 180 を超える。何も無ければ null */
export function boundsOf(s: FocusShape): [number, number, number, number] | null {
	const lines = linesOf(s).filter((l) => l.at.length);
	if (!lines.length) return null;
	let south = 90,
		north = -90;
	// 経度の帯を並べ、一番広い隙間の外側を取る
	const spans = lines
		.map(({ at }): [number, number] => {
			let last = at[0][0],
				a = last,
				b = last;
			for (const [lon, lat] of at) {
				last = lon + 360 * Math.round((last - lon) / 360);
				a = Math.min(a, last);
				b = Math.max(b, last);
				south = Math.min(south, lat);
				north = Math.max(north, lat);
			}
			const turn = 360 * Math.floor((a + 180) / 360);
			return [a - turn, b - turn];
		})
		.sort((p, q) => p[0] - q[0]);
	let end = spans[0][1],
		gap = -Infinity,
		west = spans[0][0],
		east = end;
	for (const [a, b] of spans.slice(1)) {
		if (a - end > gap) {
			gap = a - end;
			west = a;
			east = end + 360;
		}
		end = Math.max(end, b);
	}
	const seam = spans[0][0] + 360 - end;
	return seam >= gap ? [spans[0][0], south, end, north] : [west, south, east, north];
}
/** 粗さ step（度）で間引き、長い辺は刻む。終わりの点は残す */
export function thin(at: Ring, step: number, long = 2): Ring {
	const out: Ring = [];
	for (const [i, p] of at.entries()) {
		const q = out.at(-1);
		if (q) {
			const turn = 360 * Math.round((q[0] - p[0]) / 360),
				dx = p[0] + turn - q[0],
				dy = p[1] - q[1],
				d = Math.hypot(dx * Math.cos((p[1] * Math.PI) / 180), dy);
			if (d < step && i < at.length - 1) continue;
			const n = Math.ceil(Math.hypot(dx, dy) / long);
			for (let k = 1; k < n; k++) out.push([q[0] + (dx * k) / n, q[1] + (dy * k) / n]);
		}
		out.push(p);
	}
	return out;
}
interface Shape {
	lines: { closed: boolean; at: Ring }[];
	/** 粗さの段 → 間引いた形と、描く所の点 */ cuts: Map<number, { closed: boolean; ll: Ring; at: V3[] }[]>;
	/** 高さを読んだ時刻 */ when: number;
	style: FocusStyle;
}
export interface Focus {
	/** 形の外側を覆う。null＝やめる。戻り値＝形の範囲 [西, 南, 東, 北] */
	spotlight(shape: FocusShape | null, style?: FocusStyle): [number, number, number, number] | null;
	/** 形の縁を引く。null＝やめる */
	outline(shape: FocusShape | null, style?: FocusStyle): void;
	remove(): void;
}
export function focusOn(globe: Globe): Focus {
	let spot: Shape | null = null,
		edge: Shape | null = null,
		off: (() => void) | null = null;
	const make = (s: FocusShape | null, style: FocusStyle): Shape | null => {
		const lines = linesOf(s);
		return lines.length ? { lines, cuts: new Map(), when: 0, style } : null;
	};
	const cut = (s: Shape, still: boolean): { closed: boolean; at: V3[] }[] => {
		const { zoom } = globe.view,
			level = Math.ceil(zoom),
			now = performance.now();
		let c = s.cuts.get(level);
		if (!c) {
			const step = (metersPerPixel(level) * 0.7) / 111000;
			c = s.lines.map((l) => ({ closed: l.closed, ll: thin(l.at, step), at: [] }));
			s.cuts.clear();
			s.cuts.set(level, c);
			s.when = 0;
		}
		// 引いた時は地形が見えない。寄った時は、細かい地面が届くと高さが変わる
		if (!s.when || (zoom > 8 && (still || now - s.when > 500))) {
			s.when = now;
			for (const l of c) l.at = l.ll.map(([lon, lat]) => globe.place([lon, lat], zoom > 8 ? (globe.heightAt([lon, lat]) ?? 0) : 0));
		}
		return c;
	};
	const draw = (g: CanvasRenderingContext2D, still: boolean): void => {
		const { ring, at, tear } = globe.projector();
		if (spot) {
			const { w, h } = globe.eye;
			g.beginPath();
			g.rect(-1, -1, w + 2, h + 2);
			for (const l of cut(spot, still)) {
				if (!l.closed) continue;
				ring(l.at).forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
				g.closePath();
			}
			g.globalAlpha = spot.style.opacity ?? 0.55;
			g.fillStyle = spot.style.color ?? "#000";
			g.fill("evenodd");
			g.globalAlpha = 1;
		}
		if (edge) {
			g.beginPath();
			for (const l of cut(edge, still)) {
				let last: [number, number] | null = null;
				for (const p of l.at) {
					const s = at(p);
					if (s) {
						if (last && Math.abs(s[0] - last[0]) < tear) g.lineTo(s[0], s[1]);
						else g.moveTo(s[0], s[1]);
					}
					last = s;
				}
			}
			g.lineJoin = g.lineCap = "round";
			g.lineWidth = edge.style.width ?? 1.6;
			g.strokeStyle = edge.style.color ?? "#fff";
			g.stroke();
		}
	};
	const put = (): void => {
		if ((spot || edge) && !off) off = globe.addDrawing({ draw });
		else if (!spot && !edge) {
			off?.();
			off = null;
		}
		globe.repaint();
	};
	return {
		spotlight(shape, style = {}) {
			spot = make(shape, style);
			put();
			return shape && spot && boundsOf(shape);
		},
		outline(shape, style = {}) {
			edge = make(shape, style);
			put();
		},
		remove() {
			spot = edge = null;
			put();
		},
	};
}
