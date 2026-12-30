// ボクセル（3 次元の格子データ）の形と、下ごしらえ。値は 1 セル 1 バイト（0＝空・1〜255＝値の幅の中の位置）か、RGBA の 4 バイトにする。
// 並びは x が最も速い。x・y・z は、箱なら行列の 3 本の軸、経緯度の格子なら東・北・上、円柱なら半径・角度・高さ。決まりは V2 の @ortho-earth/voxel（sdk/voxel）と同じ。
import { along, ecef, len, sub, toLonLat, unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { moved } from "./volume.ts";
import type { M4 } from "./volume.ts";

export type Dims = [number, number, number];
/** m＝箱は 0〜1 の立方体から、円柱は軸を z とした m から、地球の中心から測った座標へ。角度は度 */
export type Place =
	| { type: "box"; m: number[] }
	| { type: "region"; west: number; south: number; wide: number; tall: number; low: number; high: number }
	| { type: "cylinder"; m: number[]; radius: [number, number]; from: number; turn: number; low: number; high: number };
export interface Grid {
	name: string;
	dims: Dims;
	place: Place;
	/** 値でなく、色そのもの */ rgba: boolean;
	frames: Uint8Array<ArrayBuffer>[];
	/** コマの時刻（ms） */ times: number[] | null;
	range: [number, number];
	/** 描いた変数と単位 */ what: string;
	units: string;
	/** 選べる変数 */ vars: string[];
	/** 読まなかった残りも数えた、元のコマの数 */ all: number;
	center: V3;
	r: number;
	bounds: [number, number, number, number];
	credit?: string;
}
/** 見せ方。clip＝各軸の残す範囲 0〜1 [x0, x1, y0, y1, z0, z1]・least＝これより小さい値は空（面なら、その値の面） */
export type Mode = "volume" | "blocks" | "iso";
export interface Look {
	mode: Mode;
	opacity: number | null;
	colors: string;
	clip: number[] | null;
	least: number | null;
}
export interface GridWish {
	variable: string | null;
	frames: [number, number] | null;
	range: [number, number] | null;
	heights: [number, number] | null;
}

// 名前のある色の並び（値の小さい順・等間隔）
export const COLORS: Record<string, string[]> = {
	viridis: ["440154", "482878", "3e4a89", "31688e", "26828e", "1f9e89", "35b779", "6ece58", "b5de2b", "fde725"],
	magma: ["000004", "1c1044", "4f127b", "812581", "b5367a", "e55c30", "fb8761", "fec287", "fcfdbf"],
	inferno: ["000004", "1b0c41", "4a0c6b", "781c6d", "a52c60", "cf4446", "ed6925", "fb9b06", "f7d13d", "fcffa4"],
	plasma: ["0d0887", "46039f", "7201a8", "9c179e", "bd3786", "d8576b", "ed7953", "fb9f3a", "fdca26", "f0f921"],
	turbo: ["30123b", "4662d7", "36aaf9", "1ae4b6", "72fe5e", "c8ef34", "faba39", "f66b19", "ca2a04", "7a0403"],
	grey: ["000000", "ffffff"],
	heat: ["000000", "8b0000", "ff4500", "ffd700", "ffffff"],
	cool: ["00ffff", "ff00ff"],
	blues: ["f7fbff", "c6dbef", "6baed6", "2171b5", "08306b"],
	reds: ["fff5f0", "fcbba1", "fb6a4a", "cb181d", "67000d"],
};
/** 256 段の RGBA。透け方は、値の大きい所ほど濃い */
export function ramp(name: string): Uint8Array<ArrayBuffer> {
	const l = (Object.hasOwn(COLORS, name) ? COLORS[name] : COLORS.viridis).map((h) =>
			[0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)),
		),
		out = new Uint8Array(1024);
	for (let i = 0; i < 256; i++) {
		const t = (i / 255) * (l.length - 1),
			k = Math.min(l.length - 2, Math.floor(t));
		for (let c = 0; c < 3; c++) out[4 * i + c] = Math.round(l[k][c] + (l[k + 1][c] - l[k][c]) * (t - k));
		out[4 * i + 3] = i;
	}
	return out;
}
const nums = (s: string | null, n: number): number[] | null => {
	const l = s?.split(",").map(Number);
	return l?.length === n && l.every(Number.isFinite) ? l : null;
};
const pair = (s: string | null): [number, number] | null => {
	const l = nums(s, 2);
	return l && l[0] < l[1] ? (l as [number, number]) : null;
};
/** 頁の URL の引数から */
export function lookOf(q: URLSearchParams): Look {
	const m = q.get("render"),
		o = Number(q.get("opacity") ?? NaN),
		c = nums(q.get("clip"), 6),
		v = Number(q.get("threshold") ?? NaN);
	return {
		mode: m === "blocks" || m === "iso" ? m : "volume",
		opacity: o > 0 && o <= 1 ? o : null,
		colors: q.get("colormap") ?? "viridis",
		clip: c && [0, 2, 4].every((i) => c[i] >= 0 && c[i] < c[i + 1] && c[i + 1] <= 1) ? c : null,
		least: Number.isFinite(v) ? v : null,
	};
}
export const gridWishOf = (q: URLSearchParams): GridWish => ({
	variable: q.get("variable"),
	frames: pair(q.get("frames")),
	range: pair(q.get("range")),
	heights: pair(q.get("heights")),
});

/** 値の小さい方と大きい方（空は除く） */
export function spanOf(l: ArrayLike<number>[], none?: number): [number, number] {
	let lo = Infinity,
		hi = -Infinity;
	for (const a of l)
		for (let i = 0; i < a.length; i++) {
			const v = a[i];
			if (v === none || !Number.isFinite(v)) continue;
			if (v < lo) lo = v;
			if (v > hi) hi = v;
		}
	return lo > hi ? [0, 1] : lo < hi ? [lo, hi] : [lo, lo + 1];
}
/** 値 → 1 バイト。幅の外は端に寄せる */
export function squeeze(a: ArrayLike<number>, [lo, hi]: [number, number], none?: number): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(a.length),
		k = 254 / (hi - lo);
	for (let i = 0; i < a.length; i++) {
		const v = a[i];
		if (v === none || v !== v) continue;
		out[i] = 1 + Math.round(Math.min(254, Math.max(0, (v - lo) * k)));
	}
	return out;
}
/** 1 つの軸を半分に（空でない値の平均）。端数は、最後の 1 つだけの升になる */
export function halve(a: Float32Array, d: Dims, axis: number): { a: Float32Array; d: Dims } {
	const n = [...d] as Dims;
	n[axis] = Math.ceil(d[axis] / 2);
	const out = new Float32Array(n[0] * n[1] * n[2]),
		step = axis === 0 ? 1 : axis === 1 ? d[0] : d[0] * d[1];
	for (let z = 0, o = 0; z < n[2]; z++)
		for (let y = 0; y < n[1]; y++)
			for (let x = 0; x < n[0]; x++, o++) {
				const p = [x, y, z];
				p[axis] *= 2;
				const i = p[0] + d[0] * (p[1] + d[1] * p[2]),
					v = a[i],
					w = p[axis] + 1 < d[axis] ? a[i + step] : NaN;
				out[o] = v !== v ? w : w !== w ? v : (v + w) / 2;
			}
	return { a: out, d: n };
}

/** 囲む球と、地図の上の範囲 */
export function around(p: Place): Pick<Grid, "center" | "r" | "bounds"> {
	const at: V3[] = [];
	let big = false;
	if (p.type === "region") {
		big = p.wide > 90 || p.tall > 90;
		for (let i = 0; i <= 8; i++)
			for (let j = 0; j <= 8; j++)
				for (const h of [p.low, p.high]) at.push(ecef(p.west + (p.wide * i) / 8, p.south + (p.tall * j) / 8, h));
	} else if (p.type === "box") for (let i = 0; i < 8; i++) at.push(moved(p.m, i & 1, (i >> 1) & 1, i >> 2));
	else
		for (let i = 0; i <= 24; i++)
			for (const h of [p.low, p.high]) {
				const a = ((p.from + (p.turn * i) / 24) * Math.PI) / 180;
				at.push(
					moved(p.m, p.radius[1] * Math.cos(a), p.radius[1] * Math.sin(a), h),
					moved(p.m, p.radius[0] * Math.cos(a), p.radius[0] * Math.sin(a), h),
				);
			}
	const center: V3 = big ? [0, 0, 0] : ([0, 1, 2].map((k) => at.reduce((s, q) => s + q[k], 0) / at.length) as V3),
		r = big
			? 6378137 + Math.max(0, (p as { high: number }).high) + 1000
			: at.reduce((r, q) => Math.max(r, len(sub(q, center))), 0) * 1.02; // 升目の間の膨らみの分だけ、少し大きく
	if (p.type === "region") return { center, r, bounds: [p.west, p.south, p.west + p.wide, p.south + p.tall] };
	const l = at.map(toLonLat),
		lon0 = l[0][0],
		x = l.map((q) => lon0 + ((((q[0] - lon0 + 540) % 360) + 360) % 360) - 180);
	return { center, r, bounds: [Math.min(...x), Math.min(...l.map((q) => q[1])), Math.max(...x), Math.max(...l.map((q) => q[1]))] };
}
/** 真上へ up(m) だけ動かす */
export function lifted(g: Grid, up: number): Grid {
	if (!up) return g;
	const { place: p } = g;
	if (p.type === "region") ((p.low += up), (p.high += up));
	else {
		const c = along(g.center, unit(g.center), up),
			d = sub(c, g.center);
		for (let k = 0; k < 3; k++) p.m[12 + k] += d[k];
	}
	return Object.assign(g, around(p));
}
export type M9 = [number, number, number, number, number, number, number, number, number];
/** 4×4（縦の並び）の、向きの逆（横の並び） */
export function inverse(m: M4): M9 {
	const [a, d, g, , b, e, h, , c, f, i] = Array.from(m),
		A = e * i - f * h,
		B = f * g - d * i,
		C = d * h - e * g,
		k = 1 / (a * A + b * B + c * C);
	if (!Number.isFinite(k)) throw new Error("the grid is flat");
	return [
		A * k,
		(c * h - b * i) * k,
		(b * f - c * e) * k,
		B * k,
		(a * i - c * g) * k,
		(c * d - a * f) * k,
		C * k,
		(b * g - a * h) * k,
		(a * e - b * d) * k,
	];
}
export const by = (m: M9, v: ArrayLike<number>): V3 => [
	m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
	m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
	m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
/** 地球の点が、どの升の中か（0〜dims の端数つき） */
export function cellOf(p: Place, d: Dims, inv: M9 | null, q: V3): V3 {
	const around360 = (x: number): number => ((x % 360) + 360) % 360;
	if (p.type === "region") {
		const [lon, lat, h] = toLonLat(q);
		return [(around360(lon - p.west) / p.wide) * d[0], ((lat - p.south) / p.tall) * d[1], ((h - p.low) / (p.high - p.low)) * d[2]];
	}
	const l = by(inv!, [q[0] - p.m[12], q[1] - p.m[13], q[2] - p.m[14]]);
	if (p.type === "box") return [l[0] * d[0], l[1] * d[1], l[2] * d[2]];
	return [
		((Math.hypot(l[0], l[1]) - p.radius[0]) / (p.radius[1] - p.radius[0])) * d[0],
		(around360((Math.atan2(l[1], l[0]) * 180) / Math.PI - p.from) / p.turn) * d[1],
		((l[2] - p.low) / (p.high - p.low)) * d[2],
	];
}
/** 1 升の大きさ（m） */
export function cellSize(p: Place, d: Dims): V3 {
	const D = Math.PI / 180,
		l = p.type === "region" ? 0 : 1,
		side = (i: number): number => l && Math.hypot(...(p as { m: number[] }).m.slice(4 * i, 4 * i + 3));
	return p.type === "region"
		? [
				(p.wide * D * 6378137 * Math.max(0.05, Math.cos((p.south + p.tall / 2) * D))) / d[0],
				(p.tall * D * 6378137) / d[1],
				(p.high - p.low) / d[2],
			]
		: p.type === "box"
			? [side(0) / d[0], side(1) / d[1], side(2) / d[2]]
			: [
					((p.radius[1] - p.radius[0]) * side(0)) / d[0],
					(p.radius[1] * p.turn * D * side(0)) / d[1],
					((p.high - p.low) * side(2)) / d[2],
				];
}
