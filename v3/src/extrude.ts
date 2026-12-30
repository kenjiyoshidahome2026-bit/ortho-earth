// 高さの属性を持つ面 → 立てた立体（worker の中）。高さの読み方・床・色の決まりは V2 の押し出し（packages/globe の gadgets/model.ts）と同じ。
import earcut from "earcut";
import { MODEL_STRIDE } from "./glb.ts";
import type { Model } from "./glb.ts";
import type { Shape } from "./geopbf.ts";
import { ecef, frameAt, sub } from "./math.ts";
import type { V3 } from "./math.ts";

/** 高さの属性（V2 の extrude-keys.ts と同じ）。階数だけなら 1 階 3 m */
const HEIGHTS = [
		"height",
		"building:height",
		"measuredHeight",
		"measured_height",
		"bldg_height",
		"HEIGHT",
		"Height",
		"建物高さ",
		"高さ",
		"計測高さ",
	],
	LEVELS = ["building:levels", "levels", "floors", "storeys", "階数", "地上階数"];
const BASES = ["min_height", "base_height", "building:min_height", "base"],
	COLORS = ["fill", "@fill", "color", "building:colour"];
/** 立てるのに読む属性 */
export const RAISE_KEYS: readonly string[] = [...HEIGHTS, ...LEVELS, ...BASES, ...COLORS];
/** 立て方。ground＝建物らしい大きさ：地面に立てる。plane＝市区町村のような広い面：高さ lift m の平面に浮かせる（山が突き抜けない）。high＝一番高い所（m） */
export interface Raise {
	mode: "ground" | "plane";
	key?: string;
	scale: number;
	lift: number;
	high: number;
}
/** 1 つの柱。mid＝置く所を決める点・box＝西南東北・piece＝元の地物の番号 */
export interface Prism {
	rings: Float64Array[];
	base: number;
	top: number;
	rgb: [number, number, number];
	box: [number, number, number, number];
	mid: [number, number];
	piece: number;
}

/** "12m"・"約 12.5" も数に */
const num = (v: unknown): number => {
	if (typeof v === "number") return v;
	const m = v === null || v === undefined ? null : String(v).match(/-?\d+(?:\.\d+)?/);
	return m ? Number(m[0]) : NaN;
};
export function heightOf(p: Shape["props"], key?: string): number {
	if (key) return num(p[key]);
	for (const k of HEIGHTS) {
		const h = num(p[k]);
		if (h > 0) return h;
	}
	for (const k of LEVELS) {
		const n = num(p[k]);
		if (n > 0) return n * 3;
	}
	return NaN;
}
/** 低い＝明るい砂色 → 高い＝群青 */
const RAMP: [number, [number, number, number]][] = [
	[0, [236, 226, 204]],
	[15, [214, 196, 160]],
	[40, [150, 170, 196]],
	[100, [86, 118, 170]],
	[250, [44, 62, 120]],
];
function rampOf(h: number): Prism["rgb"] {
	for (let i = 1; i < RAMP.length; i++)
		if (h <= RAMP[i][0]) {
			const [a, p] = RAMP[i - 1],
				[b, q] = RAMP[i],
				t = (h - a) / (b - a);
			return p.map((v, k) => Math.round(v + (q[k] - v) * t)) as Prism["rgb"];
		}
	return RAMP[RAMP.length - 1][1];
}
let g: OffscreenCanvasRenderingContext2D | null = null;
const known = new Map<string, Prism["rgb"] | null>();
/** CSS の色。濃さは捨てる＝壁は透けない。読めなければ null */
function rgbOf(v: unknown): Prism["rgb"] | null {
	if (typeof v !== "string" || !v.trim()) return null;
	const c = v.trim(),
		hex = /^#?([\da-f]{6}|[\da-f]{3})$/i.exec(c)?.[1];
	if (hex) {
		const h = hex.length === 3 ? [...hex].map((x) => x + x).join("") : hex;
		return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Prism["rgb"];
	}
	let q = known.get(c);
	if (q !== undefined || typeof OffscreenCanvas === "undefined") return q ?? null;
	g ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
	g.fillStyle = "#010203";
	g.fillStyle = c;
	if (g.fillStyle === "#010203") q = null;
	else {
		g.clearRect(0, 0, 1, 1);
		g.fillRect(0, 0, 1, 1);
		const d = g.getImageData(0, 0, 1, 1).data;
		q = d[3] ? [d[0], d[1], d[2]] : null;
	}
	if (known.size > 5000) known.clear();
	known.set(c, q);
	return q;
}
/** 面 1 つ（穴も）ずつの柱。高さの無い面は無し。床（plane の lift）は足さない */
export function prismsOf(shapes: Shape[], raise: Pick<Raise, "key" | "scale">, piece = 0): Prism[] {
	const out: Prism[] = [];
	for (const { type, parts, props, outer } of shapes) {
		if (type !== 2) continue;
		const top = heightOf(props, raise.key) * raise.scale;
		if (!(top > 0)) continue;
		let base = 0;
		for (const k of BASES) {
			const v = num(props[k]);
			if (v > 0) {
				base = v * raise.scale;
				break;
			}
		}
		if (!(top > base)) continue;
		let rgb: Prism["rgb"] | null = null;
		for (const k of COLORS) if ((rgb = rgbOf(props[k]))) break;
		rgb ??= rampOf(top);
		(outer ?? [0]).forEach((from, i, all) => {
			// 閉じる点の写しと、続けて同じ点は落とす
			const rings = parts.slice(from, all[i + 1]).map((p) => {
				const q: number[] = [];
				for (let k = 0; k < p.length; k += 2) if (p[k] !== q.at(-2) || p[k + 1] !== q.at(-1)) q.push(p[k], p[k + 1]);
				while (q.length > 2 && q[0] === q.at(-2) && q[1] === q.at(-1)) q.length -= 2;
				return Float64Array.from(q);
			});
			if (!rings.length || rings[0].length < 6) return;
			const box: Prism["box"] = [Infinity, Infinity, -Infinity, -Infinity],
				r = rings[0];
			for (let k = 0; k < r.length; k += 2) {
				box[0] = Math.min(box[0], r[k]);
				box[1] = Math.min(box[1], r[k + 1]);
				box[2] = Math.max(box[2], r[k]);
				box[3] = Math.max(box[3], r[k + 1]);
			}
			out.push({
				rings: rings.filter((r) => r.length >= 6),
				base,
				top,
				rgb: rgb!,
				box,
				mid: [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2],
				piece,
			});
		});
	}
	return out;
}
/** 点が面の中に在るか（穴は外） */
export function covers({ rings, box }: Pick<Prism, "rings" | "box">, lon: number, lat: number): boolean {
	if (lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3]) return false;
	let inside = false;
	for (const r of rings)
		for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
			if (r[i + 1] > lat !== r[j + 1] > lat && lon < ((r[j] - r[i]) * (lat - r[i + 1])) / (r[j + 1] - r[i + 1]) + r[i])
				inside = !inside;
	return inside;
}
const KY = 111320,
	kx = (lat: number): number => KY * Math.cos((lat * Math.PI) / 180);
/** 面の対角の長さ（m）の中央値 */
export function usual(boxes: Prism["box"][]): number {
	const l = boxes.map(([w, s, e, n]) => Math.hypot((e - w) * kx((s + n) / 2), (n - s) * KY)).sort((a, b) => a - b);
	return l[l.length >> 1] ?? 0;
}

/** 屋根の三角形を、全部の辺が most m 以下になるまで二つに割る。割った点は隣と共有する。chain＝辺 a → b の上の点の並び（b は入れない） */
function refine(xy: number[], tris: number[], most: number): { tris: number[]; chain(a: number, b: number): number[] } {
	const mids = new Map<string, number>(),
		out: number[] = [],
		todo = [...tris],
		key = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`),
		size = (a: number, b: number) => Math.hypot(xy[2 * a] - xy[2 * b], xy[2 * a + 1] - xy[2 * b + 1]);
	const mid = (a: number, b: number): number => {
		const k = key(a, b);
		let m = mids.get(k);
		if (m === undefined) {
			m = xy.length / 2;
			xy.push((xy[2 * a] + xy[2 * b]) / 2, (xy[2 * a + 1] + xy[2 * b + 1]) / 2);
			mids.set(k, m);
		}
		return m;
	};
	while (todo.length) {
		const c = todo.pop()!,
			b = todo.pop()!,
			a = todo.pop()!,
			ab = size(a, b),
			bc = size(b, c),
			ca = size(c, a),
			l = Math.max(ab, bc, ca);
		if (l <= most) {
			out.push(a, b, c);
			continue;
		}
		if (l === ab) {
			const m = mid(a, b);
			todo.push(a, m, c, m, b, c);
		} else if (l === bc) {
			const m = mid(b, c);
			todo.push(a, b, m, a, m, c);
		} else {
			const m = mid(c, a);
			todo.push(a, b, m, m, b, c);
		}
	}
	const chain = (a: number, b: number): number[] => {
		const m = mids.get(key(a, b));
		return m === undefined ? [a] : [...chain(a, m), ...chain(m, b)];
	};
	return { tris: out, chain };
}
/** 柱を 1 つの網にする。center＝原点。foot＝足元の高さ（m）・under＝その点の壁の下の端（足元から m） */
export function extrude(
	list: Prism[],
	center: V3,
	at: { foot(p: Prism): number; under(p: Prism, foot: number, lon: number, lat: number): number },
): Model {
	const plans = list.map((p) => {
		const [lon0, lat0] = p.mid,
			sx = kx(lat0),
			xy: number[] = [],
			holes: number[] = [];
		for (const r of p.rings) {
			if (xy.length) holes.push(xy.length / 2);
			for (let i = 0; i < r.length; i += 2) xy.push((r[i] - lon0) * sx, (r[i + 1] - lat0) * KY);
		}
		// 大きい面の屋根は、地球の丸みに沿うよう割る（20 km で弦のずれは約 8 m）。1 つの面で増えすぎないよう、広いほど粗く
		const most = Math.max(20000, Math.sqrt(((p.box[2] - p.box[0]) * sx * (p.box[3] - p.box[1]) * KY) / 5000)),
			roof = refine(xy, earcut(xy, holes), most),
			walls: { l: number[]; out: number }[] = [];
		let from = 0;
		p.rings.forEach((r, k) => {
			const n = r.length / 2,
				l: number[] = [];
			let area = 0;
			for (let i = 0; i < n; i++) {
				const a = from + i,
					b = from + ((i + 1) % n);
				l.push(...roof.chain(a, b));
				area += xy[2 * a] * xy[2 * b + 1] - xy[2 * b] * xy[2 * a + 1];
			}
			walls.push({ l, out: (area > 0 ? 1 : -1) * (k ? -1 : 1) });
			from += n;
		});
		return { p, xy, sx, tris: roof.tris, walls };
	});
	const nv = plans.reduce((s, { xy, walls }) => s + xy.length / 2 + walls.reduce((n, w) => n + 4 * w.l.length, 0), 0),
		ni = plans.reduce((s, { tris, walls }) => s + tris.length + walls.reduce((n, w) => n + 6 * w.l.length, 0), 0);
	const out = new DataView(new ArrayBuffer(nv * MODEL_STRIDE)),
		indices = new Uint32Array(ni);
	let v = 0,
		i = 0;
	const put = (q: V3, n: V3, rgb: Prism["rgb"]): void => {
		const o = v++ * MODEL_STRIDE;
		for (let k = 0; k < 3; k++) {
			out.setFloat32(o + 4 * k, q[k], true);
			out.setFloat32(o + 12 + 4 * k, n[k], true);
			out.setUint8(o + 32 + k, rgb[k]);
		}
		out.setUint8(o + 35, 255);
	};
	for (const { p, xy, sx, tris, walls } of plans) {
		const foot = at.foot(p),
			{ e, n, u } = frameAt(...p.mid),
			ll = (k: number): [number, number] => [p.mid[0] + xy[2 * k] / sx, p.mid[1] + xy[2 * k + 1] / KY],
			first = v,
			tops: V3[] = [];
		for (let k = 0; k < xy.length / 2; k++) {
			const q = sub(ecef(...ll(k), foot + p.top), center);
			tops.push(q);
			put(q, u, p.rgb);
		}
		for (const t of tris) indices[i++] = first + t;
		for (const { l, out: side } of walls) {
			const low = l.map((k) => {
				const [lon, lat] = ll(k);
				return sub(ecef(lon, lat, foot + (p.base > 0 ? p.base : at.under(p, foot, lon, lat))), center);
			});
			l.forEach((a, j) => {
				const j1 = (j + 1) % l.length,
					b = l[j1],
					dx = xy[2 * b] - xy[2 * a],
					dy = xy[2 * b + 1] - xy[2 * a + 1],
					d = (Math.hypot(dx, dy) || 1) * side,
					w: V3 = [0, 1, 2].map((k) => (e[k] * dy - n[k] * dx) / d) as V3,
					s = v;
				put(low[j], w, p.rgb);
				put(low[j1], w, p.rgb);
				put(tops[b], w, p.rgb);
				put(tops[a], w, p.rgb);
				indices.set([s, s + 1, s + 2, s, s + 2, s + 3], i);
				i += 6;
			});
		}
	}
	return { vertices: out.buffer as ArrayBuffer, indices, parts: [{ first: 0, count: ni, image: -1 }], images: [] };
}
