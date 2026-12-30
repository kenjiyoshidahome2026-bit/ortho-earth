// 地図に重ねるデータ（worker の中）：`geopbf equalsplit` が書いた GeoPBF のタイルを、地面の 1 枚に貼る絵にする。
// 地物は切らずに、代表点のあるタイル 1 枚に丸ごと入っている（大きい物は粗い段）＝自分の祖先と、その隣まで読む。
import { cellOf, hpxNeighborsWrap, lonLatToNest, lonLatToXYF, xyfToLonLat } from "equaltiles";
import { around } from "./clip.ts";
import { covers, extrude, prismsOf, RAISE_KEYS } from "./extrude.ts";
import type { Prism, Raise } from "./extrude.ts";
import type { Model } from "./glb.ts";
import { again, Lru, versioned } from "./data.ts";
import { buildGeoPBF, headOf, readGeoPBF } from "./geopbf.ts";
import type { Shape } from "./geopbf.ts";
import { TEX, jacobian } from "./ground.ts";
import type { Land } from "./ground.ts";
import { dot, ecef, frameAt, sub, tilePoint, tileSide } from "./math.ts";
import type { LonLat } from "./math.ts";
import { arc } from "./arc.ts";
import type { Mercator, MercatorReader } from "./mercator.ts";
import type { SheetReader, Words } from "./sheet.ts";
import { paintCells, readCells } from "./overview.ts";
import type { Cells } from "./overview.ts";

export interface OverlayStyle {
	/** 塗りと線の色（CSS の色）。by が在れば、どれにも当たらない地物の色。null＝描かない */
	color?: string | null;
	/** 色を決める属性の名前と、その値 → 色。後ろに書いた値ほど上に描く（整数の値は、書いた順によらず大きいほど上） */
	by?: string;
	colors?: Record<string, string>;
	/** 塗りの濃さ 0〜1（既定 0.4）・線の太さ px（既定 1.2・0＝無し）・点の半径 px（既定 4） */
	fill?: number;
	width?: number;
	radius?: number;
}
/** 重ねる物 1 つ。url＝index.json の在るフォルダ。style が無ければ index.json の style */
export interface Overlay {
	url: string;
	style?: OverlayStyle;
}
/** 頁で開いたファイル（`drop/` が作る GeoPBF）。通信は無く、中身は Blob の中に在る */
export interface Local {
	name: string;
	count: number;
	/** 点だけのファイルの、点の数 */ points?: number;
	/** 押しても選ばない（選ぶのは、上に描く物が受け持つ） */ mute?: boolean;
	/** 出典（URL で開いた物） */ credit?: string;
	/** 編集（geoedit）が作った物：編集中と同じ色で、長い辺を大円に沿わせる */ drawn?: boolean;
	/** 描くために属性か形を替えた時だけ：元のままの GeoPBF（編集で使う） */ whole?: Blob;
	/** 西・南・東・北 */ bounds: [number, number, number, number];
	style?: OverlayStyle;
	/** 押した地物の札に出す属性（無ければ全部をそのまま） */ fields?: Field[];
	/** 高さの属性を持つ面を立てる */ raise?: Raise;
	/** 段 upTo までの絵に使う、全部入りの GeoPBF（引くほど間引いた形）。細かい順の最後＝残り全部なら upTo は Infinity */ levels: {
		upTo: number;
		file: Blob;
	}[];
	/** それより寄った時：頭と、地物を升ごとに並べた物・升 → [始まり, 終わり, はみ出す長さ]・"all"＝どの升でも読む大きい地物 */ head?: Uint8Array;
	body?: Blob;
	tiles?: [key: string, from: number, to: number, reach: number][];
}
interface Index {
	kind: string;
	name?: string;
	description?: string;
	license?: string;
	attribution?: string;
	/** 利用の条件や注意の全文（設定の画面に出す・改行と https の URL はそのまま効く） */ notes?: string;
	/** 押した地物の札に出す属性：[属性, 見出し, 値 → 見せる字]。並べた順で、初めの物は札の題。無ければ全部をそのまま */ fields?: Field[];
	style?: OverlayStyle;
	maxOrder: number;
	/** 引いた時に描く集計（overview.ts） */ overview?: { file: string; order: number };
	tiles: [
		order: number,
		npix: number,
		features: number,
		bytes: number,
		/** 地物が升の外へはみ出す長さ（升の 1 辺＝1）。無ければ 1 と見る */ reach?: number,
	][];
}
export type Field = [key: string, label: string, values?: Record<string, string>];
/** 地物。xy＝基底の面の中の 0〜1。面を跨ぐ物だけは null で、代わりに ll＝経緯度を持つ */
export interface Item {
	type: Shape["type"];
	ll: Float64Array[] | null;
	xy: Float64Array[] | null;
	face: number;
	rank: number;
	color: string | null;
	look?: Look;
	/** 頁が足した層の、渡した並びでの番号 */ index?: number;
	box: [number, number, number, number];
}

/** 地物が自分で持つ色（GeoJSON の simplestyle。KML の Style も、geopbf が同じ名前の属性にする）。v2 と同じ名前を読む */
export const STYLES = ["fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "marker-color"] as const;
/** 開いたファイルと足した層から読む属性。@i＝足した層の、渡した並びでの番号 */
export const KEYS: readonly string[] = [...STYLES, "@i"];
export interface Look {
	fill: string;
	alpha: number;
	line: string;
	lineAlpha: number;
	width: number;
	dot: string;
}
/** 番号 → 塗りと線の色（2 つずつ・赤が下の桁の RGBA）。形を渡し直さずに、色だけを替える */
export type Dye = Uint32Array;
const hue = (v: number): string => `rgb(${v & 255},${(v >> 8) & 255},${(v >> 16) & 255})`;
/** 色を替えた物。塗りも線も透けていれば null */
export function dyed(it: Item, dye: Dye): Item | null {
	const i = it.index;
	if (i === undefined || 2 * i + 1 >= dye.length) return it;
	const a = dye[2 * i],
		b = dye[2 * i + 1],
		alpha = (a >>> 24) / 255,
		lineAlpha = (b >>> 24) / 255;
	if (!alpha && !lineAlpha) return null;
	return { ...it, look: { fill: hue(a), alpha, line: hue(b), lineAlpha, width: lineAlpha ? (it.look?.width ?? 1.2) : 0, dot: hue(a) } };
}
/** 押した所の地物。shapes＝選んだ印に描く形（点は多くても数千に間引く） */
export interface Feature {
	/** 在った層（ベクトルタイルだけ） */ layer?: string;
	/** 頁が足した層（setSheet・addExtra）の物なら、渡した並びでの番号 */ index?: number;
	/** 出どころの名前（無ければ開いたファイル） */ from?: string;
	/** 札の題。無ければ props から選ぶ */ title?: string;
	props: Shape["props"];
	shapes: Pick<Shape, "type" | "parts">[];
	/** 立てた面の屋根の高さ（m）。over＝地面から・無ければ海面から */ roof?: { h: number; over: boolean };
}
/** 押した所の、目からの線：[経度, 緯度, 高さ] の並び。目に近い順。高さは、地面に立てた物なら地面から、浮かせた物なら海面から */
export type Sight = Float64Array;

/** 引いた時、この段数だけ細かい段のタイルまで読む（4 枚と、要る隣）。それより細かい物は、まだ点にしか見えない */
const AHEAD = 1;
/** 長い辺は、経緯度でこの角度（度）ごとに刻む（升の中では曲がるので） */
const STEP = 0.25;
/** 絵の縁の余り（線の太さと点の分・絵の 1 辺＝1） */
const PAD = 24 / TEX;
/** これより小さい面は箱で塗る（絵の画素） */
const SMALL = 4;
/** 立てた物を並べる升の段・壁を地面の下へ延ばす長さ（m・buildings.ts と同じ） */
const SORT = 13,
	SINK = 4;
interface Stood {
	file: Uint8Array;
	/** 地物の範囲 */ pieces: [number, number][];
	prisms: Prism[];
	cells: Map<number, Prism[]>;
}
const COLOR = "#e0452b",
	NONE: Item[] = [];

const has = (order: number, npix: number): string => order + "/" + npix;
/** order/npix の絵に掛かり得る、段 o のタイル */
export function homes(order: number, npix: number, o: number): number[] {
	const out = new Set<number>(),
		n = 4 ** Math.max(0, o - order),
		first = o <= order ? Math.floor(npix / 4 ** (order - o)) : npix * n;
	for (let i = 0; i < n; i++) {
		out.add(first + i);
		for (const k of hpxNeighborsWrap(o, first + i)) if (k >= 0) out.add(k);
	}
	return [...out];
}
/** 段 o のタイル n の地物が、order/npix の絵に掛かり得るか。reach＝その地物が升の外へはみ出す長さ */
export function touches(order: number, npix: number, o: number, n: number, reach = 1): boolean {
	const a = cellOf(order, npix),
		b = cellOf(o, n),
		s = 2 ** (o - order);
	if (reach >= 1 || a.face !== b.face) return reach >= 1;
	const gap = (i: number, j: number) => Math.max(j - (i + 1) * s, i * s - (j + 1));
	return Math.max(gap(a.ix, b.ix), gap(a.iy, b.iy)) <= reach + PAD * s;
}
/** round＝大円に沿わせる。360 度の辺と、極へ上がる辺は、経緯度のまま */
function cut(p: Float64Array, ring: boolean, round = false): Float64Array {
	const out: number[] = [],
		n = p.length / 2;
	for (let i = 0; i < n; i++) {
		out.push(p[2 * i], p[2 * i + 1]);
		if (i === n - 1 && !ring) break;
		const j = (i + 1) % n,
			dx = p[2 * j] - p[2 * i],
			dy = p[2 * j + 1] - p[2 * i + 1],
			m = Math.min(1440, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / STEP));
		if (round && m > 1 && dx && Math.abs(dx) < 180) {
			for (const [lon, lat] of arc([p[2 * i], p[2 * i + 1]], [p[2 * j], p[2 * j + 1]], m).slice(1, -1))
				out.push(lon + Math.round((p[2 * i] + dx / 2 - lon) / 360) * 360, lat);
			continue;
		}
		for (let k = 1; k < m; k++) out.push(p[2 * i] + (dx * k) / m, p[2 * i + 1] + (dy * k) / m);
	}
	return out.length === p.length ? p : new Float64Array(out);
}
/** 小さい地物（1 km ほどまで）は、3 点から決めた 1 次式で移す＝1 点ずつの三角関数が要らない（ずれは 0.3 m まで）。面の境と、式の替わる緯度 41.8 度の近くは使わない */
function flat(ll: Float64Array[]): { face: number; at(lon: number, lat: number, f: { face: number; x: number; y: number }): void } | null {
	let w = Infinity,
		s = Infinity,
		e = -Infinity,
		n = -Infinity,
		count = 0;
	for (const p of ll) {
		count += p.length / 2;
		for (let i = 0; i < p.length; i += 2) {
			w = Math.min(w, p[i]);
			e = Math.max(e, p[i]);
			s = Math.min(s, p[i + 1]);
			n = Math.max(n, p[i + 1]);
		}
	}
	const D = 0.01;
	if (count < 6 || e - w > D || n - s > D || n > 80 || s < -80 || Math.abs(Math.abs(s) - 41.85) < 0.1) return null;
	const u = (w + e) / 2,
		v = (s + n) / 2,
		o = lonLatToXYF(u, v, { face: 0, x: 0, y: 0 }),
		a = lonLatToXYF(u + D, v, { face: 0, x: 0, y: 0 }),
		b = lonLatToXYF(u, v + D, { face: 0, x: 0, y: 0 }),
		c = lonLatToXYF(u - D, v, { face: 0, x: 0, y: 0 }),
		d = lonLatToXYF(u, v - D, { face: 0, x: 0, y: 0 });
	if ([a, b, c, d].some((q) => q.face !== o.face)) return null;
	const xx = (a.x - c.x) / (2 * D),
		xy = (b.x - d.x) / (2 * D),
		yx = (a.y - c.y) / (2 * D),
		yy = (b.y - d.y) / (2 * D);
	return {
		face: o.face,
		at(lon, lat, f) {
			f.face = o.face;
			f.x = o.x + (lon - u) * xx + (lat - v) * xy;
			f.y = o.y + (lon - u) * yx + (lat - v) * yy;
		},
	};
}
const pick = (style: OverlayStyle, order: string[], props: Shape["props"]): { rank: number; color: string | null } => {
	const v = style.by === undefined ? "" : String(props[style.by]),
		rank = style.by === undefined ? -1 : order.indexOf(v);
	return { rank, color: rank >= 0 ? style.colors![v] : style.color === undefined ? COLOR : style.color };
};
/** 編集中の図形の色（geoedit の既定の色） */
export const DRAWN: Look = { fill: "rgb(120,170,221)", alpha: 0.25, line: "#2b5f8f", lineAlpha: 1, width: 1.5, dot: "#cc4444" };
/** 属性の色 → 描き方。色の属性が 1 つも無ければ undefined＝既定の見た目 */
export function lookOf(p: Shape["props"]): Look | undefined {
	if (!STYLES.some((k) => p[k] !== undefined && p[k] !== null && p[k] !== "")) return undefined;
	const css = (k: string): string | undefined => {
			const v = p[k];
			return typeof v !== "string" || !v.trim() ? undefined : /^([\da-f]{3}|[\da-f]{6})$/i.test(v.trim()) ? "#" + v.trim() : v.trim();
		},
		num = (k: string, or: number, most: number): number => {
			const v = p[k],
				n = v === null || v === undefined || v === "" ? NaN : Number(v);
			return n >= 0 ? Math.min(n, most) : or;
		};
	const fill = css("fill");
	return {
		fill: fill ?? COLOR,
		alpha: num("fill-opacity", fill ? 0.6 : 0.4, 1),
		line: css("stroke") ?? fill ?? COLOR,
		lineAlpha: num("stroke-opacity", 1, 1),
		width: num("stroke-width", 1.2, 20),
		dot: css("marker-color") ?? COLOR,
	};
}
/** 塗りと線の色を決める。読めない色は canvas が捨てる＝既定の色のまま */
const ink = (g: OffscreenCanvasRenderingContext2D, color: string): void => {
	g.fillStyle = g.strokeStyle = COLOR;
	g.fillStyle = g.strokeStyle = color;
};
/** 点（lon, lat）から形までの長さ（m）。面の中は 0 */
export function distance({ type, parts }: Pick<Shape, "type" | "parts">, lon: number, lat: number): number {
	const ky = 111320,
		kx = ky * Math.cos((lat * Math.PI) / 180);
	let best = Infinity;
	for (const turn of [-360, 0, 360]) {
		// 日付変更線の向こうへ続けて書いた形も
		let inside = false;
		for (const p of parts) {
			const n = p.length / 2,
				X = (i: number) => (p[2 * i] + turn - lon) * kx,
				Y = (i: number) => (p[2 * i + 1] - lat) * ky;
			if (type === 0) {
				for (let i = 0; i < n; i++) best = Math.min(best, Math.hypot(X(i), Y(i)));
				continue;
			}
			for (let i = type === 2 ? 0 : 1, j = type === 2 ? n - 1 : 0; i < n; j = i++) {
				const ax = X(j),
					ay = Y(j),
					bx = X(i),
					by = Y(i),
					dx = bx - ax,
					dy = by - ay,
					l = dx * dx + dy * dy,
					t = l ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / l)) : 0;
				best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
				if (type === 2 && ay > 0 !== by > 0 && ax - (ay * dx) / dy > 0) inside = !inside;
			}
		}
		if (inside) return 0;
	}
	return best;
}
function featureOf(file: Uint8Array, from: number, to: number, shapes: Pick<Shape, "type" | "parts">[], round = false): Feature {
	const total = shapes.reduce((n, s) => n + s.parts.reduce((m, p) => m + p.length / 2, 0), 0),
		every = Math.ceil(total / 4000);
	return {
		props: readGeoPBF(buildGeoPBF(headOf(file), file.slice(from, to)))[0].props,
		shapes: shapes.map(({ type, parts }) => ({
			type,
			parts: parts.map((p) => {
				const q = type && every > 1 ? p.filter((_, i) => !((i >> 1) % every) || i >= p.length - 2) : p;
				return type ? cut(q, type === 2, round) : q;
			}),
		})),
	};
}
/** 点（lon, lat）から reach（m）までに在る地物。点・線・面の順に選び、点と線は近い物、面は後に描いた（上の）物。形と by だけを見て、当たった 1 つの属性だけを読む。rankOf＝描く順（描かない物は null） */
export function nearest(
	files: Uint8Array[],
	lon: number,
	lat: number,
	reach: number,
	by = "",
	rankOf: (props: Shape["props"]) => number | null = () => 0,
	round = false,
): Feature | null {
	let best: { type: number; d: number; rank: number; file: Uint8Array; from: number; to: number; shapes: Shape[] } | null = null;
	for (const file of files)
		readGeoPBF(file, by, ({ from, to, shapes }) => {
			const rank = shapes.length ? rankOf(shapes[0].props) : null;
			if (rank === null) return;
			for (const s of shapes) {
				const d = distance(round && s.type ? { type: s.type, parts: s.parts.map((p) => cut(p, s.type === 2, true)) } : s, lon, lat);
				if (
					d <= reach &&
					(!best || s.type < best.type || (s.type === best.type && (d < best.d || (d === best.d && rank >= best.rank))))
				)
					best = { type: s.type, d, rank, file, from, to, shapes };
			}
		});
	const b = best as { file: Uint8Array; from: number; to: number; shapes: Shape[] } | null;
	if (!b) return null;
	return featureOf(b.file, b.from, b.to, b.shapes, round);
}
/** 目録の fields で、属性を札に出す形にする */
export function worded(props: Shape["props"], fields?: Field[]): Pick<Feature, "props" | "title"> {
	if (!fields?.length) return { props };
	const all = fields.map(([k, label, values]): [string, unknown] => {
			const v = props[k];
			return [label, values && Object.hasOwn(values, String(v)) ? values[String(v)] : v];
		}),
		[, top] = all[0],
		title = top === null || top === undefined ? "" : String(top).trim();
	return { ...(title && { title }), props: Object.fromEntries(all.slice(title ? 1 : 0)) };
}
/** CSS の色 → 赤・緑・青 */
function rgbOf(color: string): Cells["rgb"] {
	const g = new OffscreenCanvas(1, 1).getContext("2d")!;
	g.fillStyle = color;
	g.fillRect(0, 0, 1, 1);
	const [r, b, c] = g.getImageData(0, 0, 1, 1).data;
	return [r, b, c];
}
/** own＝地物が自分で持つ色で描く。drawn＝編集が作った物 */
export function items(shapes: Shape[], style: OverlayStyle, own = false, drawn = false): Item[] {
	const order = Object.keys(style.colors ?? {}),
		f = { face: 0, x: 0, y: 0 };
	return shapes.map(({ type, parts, props }) => {
		const { rank, color } = pick(style, order, props);
		let face = -1,
			one = true;
		const box: Item["box"] = [Infinity, Infinity, -Infinity, -Infinity],
			ll = type ? parts.map((p) => cut(p, type === 2, drawn)) : parts;
		const near = type ? flat(ll) : null;
		if (near) face = near.face;
		const xy = ll.map((p) => {
			const q = new Float64Array(p.length);
			for (let i = 0; i < p.length; i += 2) {
				if (near) near.at(p[i], p[i + 1], f);
				else lonLatToXYF(p[i], p[i + 1], f);
				if (face < 0) face = f.face;
				else if (face !== f.face) one = false;
				q[i] = f.x;
				q[i + 1] = f.y;
				box[0] = Math.min(box[0], f.x);
				box[1] = Math.min(box[1], f.y);
				box[2] = Math.max(box[2], f.x);
				box[3] = Math.max(box[3], f.y);
			}
			return q;
		});
		return {
			type,
			ll: one ? null : ll,
			xy: one ? xy : null,
			face,
			rank,
			color,
			look: own ? (lookOf(props) ?? (drawn ? DRAWN : undefined)) : undefined,
			index: props["@i"] as number | undefined,
			box,
		};
	});
}
/** 経緯度 → 段 order のタイルの中の位置（0〜1）。別の面の点は、縁の外へまっすぐ延ばした所 */
export function unfold(order: number, npix: number): (lon: number, lat: number) => [number, number] {
	const c = cellOf(order, npix),
		n = 2 ** order,
		at = tilePoint(order, npix),
		clip = (v: number) => Math.min(0.999, Math.max(0.001, v)),
		J = new Map<string, number[]>();
	return (lon, lat) => {
		const f = lonLatToXYF(lon, lat);
		if (f.face === c.face) return [f.x * n - c.ix, f.y * n - c.iy];
		let u = 0.5,
			v = 0.5;
		const p = ecef(lon, lat);
		for (let i = 0; i < 4; i++) {
			const a = clip(u),
				b = clip(v),
				o = at(a, b),
				{ e, n: north } = frameAt(...o),
				d = sub(p, ecef(...o)),
				x = dot(d, e),
				y = dot(d, north),
				key = Math.round(a * 8) + "," + Math.round(b * 8);
			let j = J.get(key);
			if (!j) J.set(key, (j = jacobian(order, npix, Math.min(0.94, Math.round(a * 8) / 8), Math.min(0.94, Math.round(b * 8) / 8))));
			const det = j[0] * j[3] - j[1] * j[2];
			u = a + (x * j[3] - y * j[2]) / det;
			v = b + (y * j[0] - x * j[1]) / det;
		}
		return [u, v];
	};
}

type Ctx = OffscreenCanvasRenderingContext2D;
/** 地物の形 → order/npix の絵の画素。掛からなければ null */
export function placer(order: number, npix: number): (it: Item) => Float64Array[] | null {
	const c = cellOf(order, npix),
		n = 2 ** order,
		m = PAD,
		z = unfold(order, npix),
		near = around(order, npix);
	return (it) => {
		if (it.xy && it.face === c.face) {
			const [x0, y0, x1, y1] = it.box;
			if (x0 * n - c.ix > 1 + m || x1 * n - c.ix < -m || y0 * n - c.iy > 1 + m || y1 * n - c.iy < -m) return null;
			return it.xy.map((p) => p.map((v, i) => (v * n - (i % 2 ? c.iy : c.ix)) * TEX));
		}
		let a = Infinity,
			b = Infinity,
			d = -Infinity,
			e = -Infinity;
		const ll =
			it.ll ??
			it.xy!.map((p) => {
				const q = new Float64Array(p.length);
				for (let i = 0; i < p.length; i += 2) [q[i], q[i + 1]] = xyfToLonLat(it.face, p[i], p[i + 1]) as LonLat;
				return q;
			});
		const parts = (it.type ? ll.flatMap((p) => near(p, it.type === 2)) : ll).map((p) => {
			const q = new Float64Array(p.length);
			for (let i = 0; i < p.length; i += 2) {
				const [u, v] = z(p[i], p[i + 1]);
				q[i] = u * TEX;
				q[i + 1] = v * TEX;
				a = Math.min(a, u);
				b = Math.min(b, v);
				d = Math.max(d, u);
				e = Math.max(e, v);
			}
			return q;
		});
		return !parts.length || a > 1 + m || d < -m || b > 1 + m || e < -m ? null : parts;
	};
}
/** 地物を、order/npix の絵に描く。何か描けば true */
export function paintItems(
	g: Ctx,
	list: Item[],
	{ fill: fills = 0.4, width: wide = 1.2, radius = 4 }: OverlayStyle,
	order: number,
	npix: number,
	dpr: number,
): boolean {
	const c = cellOf(order, npix),
		n = 2 ** order,
		m = PAD,
		side = tileSide(order),
		[ja, jb, jc, jd] = jacobian(order, npix).map((v) => v / side),
		det = ja * jd - jb * jc,
		place = placer(order, npix);
	let any = false;
	// ペン先と点の丸だけ、升の歪みの逆に変える（地面の上で丸くなる）
	const pen = (): void => g.setTransform(jd / det, -jb / det, -jc / det, ja / det, 0, 0);
	g.lineCap = g.lineJoin = "round";
	for (const it of list) {
		const { look } = it,
			fill = look?.alpha ?? fills,
			width = look?.width ?? wide,
			color = !look ? it.color! : it.type === 0 ? look.dot : it.type === 1 ? look.line : look.fill;
		if (it.xy && it.face === c.face) {
			const [x0, y0, x1, y1] = it.box;
			if (x0 * n - c.ix > 1 + m || x1 * n - c.ix < -m || y0 * n - c.iy > 1 + m || y1 * n - c.iy < -m) continue;
			// 引いて数画素になった物は、箱で塗る（1 つずつ縁を引くと遅い）
			if (it.type === 2 && (x1 - x0) * n * TEX < SMALL && (y1 - y0) * n * TEX < SMALL) {
				any = true;
				ink(g, look && !fill ? look.line : color);
				g.globalAlpha = Math.min(1, look && !fill ? look.lineAlpha * 0.5 : fill * 1.7);
				g.fillRect(
					(x0 * n - c.ix) * TEX,
					(y0 * n - c.iy) * TEX,
					Math.max(1, (x1 - x0) * n * TEX),
					Math.max(1, (y1 - y0) * n * TEX),
				);
				g.globalAlpha = 1;
				continue;
			}
		}
		const parts = place(it);
		if (!parts) continue;
		any = true;
		g.beginPath();
		ink(g, color);
		if (it.type === 0) {
			for (const p of parts)
				for (let i = 0; i < p.length; i += 2) {
					g.save();
					g.translate(p[i], p[i + 1]);
					g.transform(jd / det, -jb / det, -jc / det, ja / det, 0, 0);
					g.beginPath();
					g.arc(0, 0, radius * dpr, 0, 7);
					g.fill();
					g.strokeStyle = "#fff";
					g.lineWidth = dpr;
					g.stroke();
					g.restore();
				}
			continue;
		}
		for (const p of parts) {
			for (let i = 0; i < p.length; i += 2)
				if (i) g.lineTo(p[i], p[i + 1]);
				else g.moveTo(p[i], p[i + 1]);
			if (it.type === 2) g.closePath();
		}
		if (it.type === 2 && fill > 0) {
			g.globalAlpha = fill;
			g.fill("evenodd");
			g.globalAlpha = 1;
		}
		if (width > 0) {
			g.save();
			if (look) {
				ink(g, look.line);
				g.globalAlpha = look.lineAlpha;
			}
			pen();
			g.lineWidth = width * dpr;
			g.stroke();
			g.restore();
		}
	}
	return any;
}

/** 重ねる物 1 つの読み手 */
class Reader {
	readonly index: Index;
	private url: string;
	private get: typeof fetch;
	protected style: OverlayStyle;
	protected kept = new Lru<Item[]>(48);
	private there: Map<string, number | undefined>;
	private orders: number[];
	constructor(o: Overlay, index: Index, get: typeof fetch) {
		this.url = o.url;
		this.get = get;
		this.index = index;
		this.style = o.style ?? index.style ?? {};
		this.there = new Map(index.tiles.map(([o, n, , , reach]) => [has(o, n), reach]));
		this.orders = [...new Set(index.tiles.map((t) => t[0]))].sort((a, b) => a - b);
	}
	private async bytes(file: string): Promise<Uint8Array> {
		const r = await this.get(this.url + file);
		if (!r.ok) throw new Error(`HTTP ${r.status} for ${file}`);
		let b = new Uint8Array(await r.arrayBuffer());
		if (b[0] === 0x1f && b[1] === 0x8b)
			b = new Uint8Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
		return b;
	}
	private async read(key: string): Promise<Item[]> {
		return items(readGeoPBF(await this.bytes(key + ".geopbf"), this.style.by ?? ""), this.style);
	}
	private far: Promise<Cells[]> | null = null;
	/** タイルを読まずに、集計で描く段か（引いた時） */
	coarse(order: number): boolean {
		return !!this.index.overview && order < this.index.maxOrder - AHEAD;
	}
	/** 集計（初めて引いた時に 1 度だけ読む） */
	cells(): Promise<Cells[]> {
		const { style } = this,
			order = Object.keys(style.colors ?? {}),
			{ file, order: finest } = this.index.overview!;
		return (this.far ??= this.bytes(file)
			.then((b) =>
				readCells(readGeoPBF(b), finest, (p) => {
					const { rank, color } = pick(style, order, p);
					return color ? { rank, rgb: rgbOf(color) } : null;
				}),
			)
			.catch((e) => {
				this.far = null;
				throw e;
			}));
	}
	/** 段 order の絵に掛かり得るタイル */
	private near(order: number, npix: number): string[] {
		return this.orders
			.filter((o) => o <= order + AHEAD)
			.flatMap((o) =>
				homes(order, npix, o)
					.filter((n) => {
						const k = has(o, n);
						return this.there.has(k) && touches(order, npix, o, n, this.there.get(k));
					})
					.map((n) => has(o, n)),
			);
	}
	/** 押した所の地物（画面に出ている段が order の時）。集計で描いている間は、形が見えない＝選ばない */
	async touch(lon: number, lat: number, reach: number, order: number): Promise<Feature | null> {
		if (this.coarse(order)) return null;
		const { style } = this,
			ranks = Object.keys(style.colors ?? {});
		const f = nearest(
			await Promise.all(this.near(order, lonLatToNest(lon, lat, order)).map((k) => this.bytes(k + ".geopbf"))),
			lon,
			lat,
			reach,
			style.by ?? "",
			(p) => {
				const { rank, color } = pick(style, ranks, p);
				return color ? rank : null;
			},
		);
		return f && { ...f, from: this.index.name ?? "", ...worded(f.props, this.index.fields) };
	}
	/** 絵に掛かり得る地物を、描く順に。lost＝読めなかったタイルが在る */
	async around(order: number, npix: number): Promise<{ list: Item[]; lost: boolean }> {
		let lost = false;
		const keys = this.near(order, npix);
		const got = await Promise.all(
			keys.map((k) =>
				this.kept
					.get(k, () => this.read(k))
					.catch(() => {
						lost = true;
						return NONE;
					}),
			),
		);
		return {
			list: got
				.flat()
				.filter((i) => i.color)
				.sort((a, b) => a.rank - b.rank),
			lost,
		};
	}
	paint(g: Ctx, list: Item[], order: number, npix: number, dpr: number): boolean {
		return paintItems(g, list, this.style, order, npix, dpr);
	}
}
const bytesOf = async (b: Blob): Promise<Uint8Array> => new Uint8Array(await b.arrayBuffer());
/** 頁で開いたファイルの読み手。引いた所は間引いた全部、寄った所は升ごと */
class LocalReader extends Reader {
	dye: Dye | null = null;
	private l: Local;
	private at: Map<string, [number, number, number]>;
	private steps: number[];
	constructor(l: Local) {
		super({ url: "", style: l.style }, { kind: "geopbf-tiles", name: l.name, maxOrder: 0, tiles: [] }, fetch);
		this.l = l;
		this.at = new Map(l.tiles?.map(([k, a, b, r]) => [k, [a, b, r]]));
		this.steps = [...new Set([...this.at.keys()].filter((k) => k !== "all").map((k) => +k.split("/")[0]))];
	}
	private async open(b: Uint8Array): Promise<Item[]> {
		return items(readGeoPBF(b, this.style.by ? [...KEYS, this.style.by] : KEYS), this.style, true, this.l.drawn);
	}
	/** その絵に掛かり得る、寄った時の中身の並び */
	private keys(order: number, npix: number): string[] {
		return [
			...(this.at.has("all") ? ["all"] : []),
			...this.steps
				.filter((o) => o <= order + AHEAD)
				.flatMap((o) =>
					homes(order, npix, o)
						.filter((n) => {
							const t = this.at.get(has(o, n));
							return t && touches(order, npix, o, n, t[2]);
						})
						.map((n) => has(o, n)),
				),
		];
	}
	/** 並びの 1 つ（body の無い小さいファイルは、いつも全部） */
	private async part(k: string): Promise<Uint8Array> {
		const { l } = this;
		if (!l.body) return bytesOf(l.levels[0].file);
		const [from, to] = this.at.get(k)!;
		return buildGeoPBF(l.head!, await bytesOf(l.body.slice(from, to)));
	}
	async around(order: number, npix: number): Promise<{ list: Item[]; lost: boolean }> {
		const { l, dye } = this,
			level = l.levels.find((v) => order <= v.upTo);
		let got: Item[][];
		if (level) got = [await this.kept.get("level" + level.upTo, async () => this.open(await bytesOf(level.file)))];
		else got = await Promise.all(this.keys(order, npix).map((k) => this.kept.get(k, async () => this.open(await this.part(k)))));
		return {
			list: got
				.flatMap((l) => (dye ? l.map((i) => dyed(i, dye)) : l))
				.filter((i): i is Item => !!i?.color)
				.sort((a, b) => a.rank - b.rank),
			lost: false,
		};
	}
	private stood = new Lru<Stood>(12);
	/** 柱と、段 SORT の升ごとの索引 */
	private stand(k: string): Promise<Stood> {
		return this.stood.get(k, async () => {
			const file = await this.part(k),
				pieces: Stood["pieces"] = [],
				prisms: Prism[] = [],
				raise = this.l.raise!,
				cells = new Map<number, Prism[]>();
			readGeoPBF(file, raise.key ? [...RAISE_KEYS, raise.key] : RAISE_KEYS, ({ from, to, shapes }) => {
				const p = prismsOf(shapes, raise, pieces.length);
				if (p.length) {
					pieces.push([from, to]);
					for (const q of p) prisms.push(q);
				}
			});
			for (const p of prisms) {
				const n = lonLatToNest(...p.mid, SORT),
					c = cells.get(n);
				if (c) c.push(p);
				else cells.set(n, [p]);
			}
			return { file, pieces, prisms, cells };
		});
	}
	/** 段 order のタイル npix に立つ物の網と、その辺りの全部の柱（地図の建物を隠すため）。無ければ null */
	async raise(
		order: number,
		npix: number,
		heights: (order: number, npix: number) => Promise<{ at(x: number, y: number): number }>,
	): Promise<{ model: Model | null; near: Prism[] } | null> {
		if (this.l.raise?.mode !== "ground") return null;
		const { l } = this,
			sets = await Promise.all((l.body ? this.keys(order, npix) : ["all"]).map((k) => this.stand(k)));
		const of = (n: number): Prism[] =>
				sets.flatMap(({ cells }) =>
					order <= SORT
						? [...cells].flatMap(([c, p]) => (Math.floor(c / 4 ** (SORT - order)) === n ? p : []))
						: (cells.get(Math.floor(n / 4 ** (order - SORT))) ?? []).filter((p) => lonLatToNest(...p.mid, order) === n),
				),
			own = of(npix),
			near = [...own, ...hpxNeighborsWrap(order, npix).flatMap((n) => (n >= 0 ? of(n) : []))];
		if (!near.length) return null;
		if (!own.length) return { model: null, near };
		const dem = await heights(order, npix),
			at = unfold(order, npix),
			h = (lon: number, lat: number): number => dem.at(...at(lon, lat));
		return {
			near,
			model: extrude(own, ecef(...tilePoint(order, npix)(0.5, 0.5)), {
				foot: (p) => h(...p.mid),
				under: (_, foot, lon, lat) => Math.min(0, h(lon, lat) - foot) - SINK,
			}),
		};
	}
	/** 目からの線が、最初に入る柱の地物 */
	private async struck(sight: Sight): Promise<Feature | null> {
		const { l } = this,
			keys = new Set<string>(l.body ? (this.at.has("all") ? ["all"] : []) : ["all"]);
		if (l.body)
			for (const o of this.steps) {
				let last = -1;
				for (let i = 0; i < sight.length; i += 3) {
					const n = lonLatToNest(sight[i], sight[i + 1], o);
					if (n !== last) for (const m of homes(o, (last = n), o)) if (this.at.has(has(o, m))) keys.add(has(o, m));
				}
			}
		let best: { i: number; p: Prism; s: Stood } | null = null,
			end = sight.length;
		const lift = l.raise!.lift;
		for (const k of keys) {
			const s = await this.stand(k);
			for (const p of s.prisms)
				for (let i = 0; i < end; i += 3) {
					const h = sight[i + 2] - lift;
					if (h <= p.top && h >= p.base && covers(p, sight[i], sight[i + 1])) {
						best = { i, p, s };
						end = i;
						break;
					}
				}
		}
		if (!best) return null;
		const { p, s } = best as { p: Prism; s: Stood },
			[from, to] = s.pieces[p.piece],
			shapes: Pick<Shape, "type" | "parts">[] = [{ type: 2, parts: p.rings }];
		return { ...featureOf(s.file, from, to, shapes), roof: { h: p.top + lift, over: l.raise!.mode === "ground" } };
	}
	/** 点（lon, lat）から reach（m）までに在る地物。点・線・面の順に選び、点と線は近い物、面は後に描いた（上の）物。形だけを見て、当たった 1 つの属性だけを読む。立てた面は、見えている壁と屋根で先に当てる */
	async touch(lon: number, lat: number, reach: number, _order: number, sight?: Sight): Promise<Feature | null> {
		if (this.l.mute) return null;
		const { l } = this,
			files: Uint8Array[] = [],
			up = l.raise && sight ? await this.struck(sight) : null;
		if (up) return up;
		if (!Number.isFinite(lon)) return null;
		if (!l.body) files.push(await this.part("all"));
		else
			for (const k of ["all", ...this.steps.flatMap((o) => homes(o, lonLatToNest(lon, lat, o), o).map((n) => has(o, n)))])
				if (this.at.has(k)) files.push(await this.part(k));
		const f = nearest(files, lon, lat, reach, undefined, undefined, l.drawn);
		return f && l.fields ? { ...f, ...worded(f.props, l.fields) } : f;
	}
}
/** 重ねる物の全部 */
export class Overlays {
	private fixed: Reader[] = [];
	private local: LocalReader | null = null;
	/** 頁のプログラムが足した層。後の物ほど上 */ private sheets = new Map<string, LocalReader>();
	private merc: Promise<MercatorReader | SheetReader> | null = null;
	private get list(): Reader[] {
		return this.local || this.sheets.size ? [...this.fixed, ...(this.local ? [this.local] : []), ...this.sheets.values()] : this.fixed;
	}
	/** 頁で開いたファイル（1 つだけ・前の物と入れ替わる）。null＝外す */
	setLocal(l: Local | null): void {
		this.local = l && new LocalReader(l);
	}
	/** 頁のプログラムが足した層を、置く・入れ替える・外す */
	setSheet(id: string, l: Local | null): void {
		if (l) this.sheets.set(id, new LocalReader(l));
		else this.sheets.delete(id);
	}
	/** 足した層の色だけを替える（層を入れ替えるまで続く） */
	setDye(id: string, dye: Dye | null): void {
		const r = this.sheets.get(id);
		if (r) r.dye = dye;
	}
	/** メルカトルのタイル（1 つだけ・開いたファイルの下に敷く）。読み手は使う時だけ読み込む */
	setMercator(m: Mercator | null): void {
		this.merc =
			m &&
			(m.sheet
				? import("./sheet.ts").then((k) => new k.SheetReader(m.sheet!))
				: import("./mercator.ts").then((k) => new k.MercatorReader(m)));
	}
	/** 開いたファイルの、立てた面 */
	raise(...q: Parameters<LocalReader["raise"]>): ReturnType<LocalReader["raise"]> {
		return this.local?.raise(...q) ?? Promise.resolve(null);
	}
	/** 押した所の地物。上に描いた物から探す：開いたファイル・重ねるデータ・メルカトルのベクトルタイル */
	async touch(lon: number, lat: number, reach: number, order: number, sight?: Sight): Promise<Feature | null> {
		if (Number.isFinite(lon))
			for (const [id, r] of [...this.sheets].reverse()) {
				const f = await r.touch(lon, lat, reach, order);
				if (f) return { ...f, from: id, index: Number(f.props["@i"]) };
			}
		let f = (await this.local?.touch(lon, lat, reach, order, sight)) ?? null;
		if (f || !Number.isFinite(lon)) return f;
		for (const r of [...this.fixed].reverse()) f ??= await r.touch(lon, lat, reach, order);
		const m = await this.merc;
		return f ?? (m && "touch" in m ? await m.touch(lon, lat, reach) : null);
	}
	/** 目録を読む。読めない物は無い物として続け、わけを problems に足す */
	async open(from: Overlay[], problems: string[]): Promise<{ names: string[]; attribution: string[]; notes: string[] }> {
		const got = await Promise.all(
			from.map(async (o) => {
				try {
					const net = versioned((u, q) => again(() => fetch(u, q))),
						r = await net.fetch(o.url + "index.json");
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
					const index = (await r.json()) as Index;
					if (index.kind !== "geopbf-tiles") throw new Error(`kind is ${index.kind}, not geopbf-tiles`);
					return new Reader(o, index, net.fetch);
				} catch (e) {
					problems.push(`${o.url}: ${(e as Error).message}`);
					return null;
				}
			}),
		);
		this.fixed = got.filter((r) => !!r);
		return {
			names: this.list.map((r) => r.index.name ?? ""),
			attribution: this.list.flatMap((r) => (r.index.attribution ? [r.index.attribution] : [])),
			notes: this.list.flatMap((r) => (r.index.notes ? [r.index.notes] : [])),
		};
	}
	/** 地面の 1 枚に貼る絵。何も掛からなければ null */
	async picture(
		order: number,
		npix: number,
		dpr: number,
		land?: Land,
	): Promise<{
		image: ImageBitmap | null;
		lost: boolean;
		/** style の字 */ words?: (height: (u: number, v: number) => number) => Words;
	}> {
		const { list, merc } = this;
		if (!list.length && !merc) return { image: null, lost: false }; // 待つ間に入れ替わっても、同じ並びで描く
		const [under, all] = await Promise.all([
				merc?.then((m) => ("covers" in m ? m.picture(order, npix, dpr, land) : m.picture(order, npix, dpr))),
				Promise.all(
					list.map(async (r) =>
						r.coarse(order)
							? {
									list: NONE,
									...(await r.cells().then(
										(cells) => ({ cells, lost: false }),
										() => ({ cells: [], lost: true }),
									)),
								}
							: { cells: [], ...(await r.around(order, npix)) },
					),
				),
			]),
			lost = !!under?.lost || all.some((a) => a.lost);
		const words = under && "words" in under ? (under.words as Awaited<ReturnType<SheetReader["picture"]>>["words"]) : undefined;
		if (!under?.draw && !all.some((a) => a.list.length || a.cells.length)) return { image: null, lost };
		const cv = new OffscreenCanvas(TEX, TEX),
			g = cv.getContext("2d")!;
		let any = under?.draw?.(g) ?? false;
		list.forEach((r, i) => {
			if (
				all[i].cells.length
					? paintCells(g, all[i].cells, r.index.overview!.order, order, npix, TEX)
					: r.paint(g, all[i].list, order, npix, dpr)
			)
				any = true;
		});
		return { image: any ? cv.transferToImageBitmap() : null, lost, words };
	}
}
