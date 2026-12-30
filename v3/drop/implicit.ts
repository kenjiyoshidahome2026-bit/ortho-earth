// 3D Tiles の implicit tiling（1.1 と、1.0 の拡張 3DTILES_implicit_tiling）：subtree に書かれた在り無しから、タイルの木を起こす。
import { DRUM, cylinderOf } from "./volume.ts";
import type { Volume } from "./volume.ts";

export interface Tiling {
	n: 4 | 8;
	levels: number;
	subtree: string;
}
export interface Coord {
	level: number;
	x: number;
	y: number;
	z: number;
}
/** 在り無し：全部同じか、ビットの並び（バイトの中は下の桁から） */
type Bits = (i: number) => boolean;
export interface Subtree {
	tile: Bits;
	contents: Bits[];
	child: Bits;
}

export function tilingOf(tile: any): Tiling | null {
	const j = tile.implicitTiling ?? tile.extensions?.["3DTILES_implicit_tiling"];
	if (!j) return null;
	const n = j.subdivisionScheme === "QUADTREE" ? 4 : j.subdivisionScheme === "OCTREE" ? 8 : 0;
	if (!n || !(j.subtreeLevels >= 1 && j.subtreeLevels <= 12) || typeof j.subtrees?.uri !== "string") throw new Error("implicit tiling");
	return { n, levels: j.subtreeLevels, subtree: j.subtrees.uri };
}
export const expandUri = (t: string, c: Coord): string => t.replace(/\{(level|x|y|z)\}/g, (_, k: keyof Coord) => String(c[k]));
/** 並びの番号（x・y・z の桁を交互に） */
export function morton({ x, y, z }: Coord, n: 4 | 8): number {
	let m = 0,
		b = 1;
	while (x || y || z) {
		m += (x & 1) * b + (y & 1) * 2 * b;
		if (n === 8) m += (z & 1) * 4 * b;
		b *= n;
		x >>>= 1;
		y >>>= 1;
		z >>>= 1;
	}
	return m;
}
export const kidOf = (c: Coord, k: number): Coord => ({
	level: c.level + 1,
	x: c.x * 2 + (k & 1),
	y: c.y * 2 + ((k >> 1) & 1),
	z: c.z * 2 + (k >> 2),
});
const within = (c: Coord, root: Coord): Coord => {
	const f = 2 ** (c.level - root.level);
	return { level: c.level - root.level, x: c.x - root.x * f, y: c.y - root.y * f, z: c.z - root.z * f };
};
/** root から始まる subtree の中の番号 */
export const indexIn = (root: Coord, c: Coord, n: 4 | 8): number => {
	const w = within(c, root);
	return (n ** w.level - 1) / (n - 1) + morton(w, n);
};
export const childIndex = (root: Coord, c: Coord, n: 4 | 8): number => morton(within(c, root), n);

/** 根の範囲を割る（四分木は、高さを割らない）。丸い範囲は、割り方が決められていない */
export function volumeAt(v: Volume, c: Coord, n: 4 | 8): Volume | null {
	const f = 2 ** c.level,
		h = n === 8 ? f : 1,
		z = n === 8 ? c.z : 0;
	if (v.box) {
		const b = v.box,
			o = b.slice(0, 3),
			s = [(2 * c.x + 1) / f - 1, (2 * c.y + 1) / f - 1, (2 * z + 1) / h - 1],
			k = [f, f, h];
		for (let a = 0; a < 3; a++)
			for (let i = 0; i < 3; i++) {
				o[i] += b[3 + a * 3 + i] * s[a];
				o.push(b[3 + a * 3 + i] / k[a]);
			}
		return { box: o };
	}
	if (v.region) {
		const [w, s, e, t, lo, hi] = v.region,
			dx = (e >= w ? e - w : e - w + 2 * Math.PI) / f,
			dy = (t - s) / f,
			dh = (hi - lo) / h,
			wrap = (a: number) => (a > Math.PI ? a - 2 * Math.PI : a);
		return { region: [wrap(w + dx * c.x), s + dy * c.y, wrap(w + dx * (c.x + 1)), s + dy * (c.y + 1), lo + dh * z, lo + dh * (z + 1)] };
	}
	const d = cylinderOf(v);
	if (d) {
		const at = ([a, b]: [number, number], i: number, k: number): [number, number] => [
				a + ((b - a) * i) / k,
				a + ((b - a) * (i + 1)) / k,
			],
			[r0, r1] = at(d.radius, c.x, f),
			[a0, a1] = at(d.angle, c.y, f),
			[h0, h1] = at(d.height, z, h);
		return {
			extensions: {
				[DRUM]: { ...v.extensions![DRUM], minRadius: r0, maxRadius: r1, minAngle: a0, maxAngle: a1, minHeight: h0, maxHeight: h1 },
			},
		};
	}
	return null;
}
export async function readSubtree(b: Uint8Array, t: Tiling, load: (uri: string) => Promise<Uint8Array>): Promise<Subtree> {
	const text = (a: Uint8Array): any => JSON.parse(new TextDecoder().decode(a));
	let J: any,
		own = new Uint8Array(0) as Uint8Array;
	if (b.length >= 24 && String.fromCharCode(...b.subarray(0, 4)) === "subt") {
		const v = new DataView(b.buffer, b.byteOffset, b.byteLength),
			n = Number(v.getBigUint64(8, true));
		J = text(b.subarray(24, 24 + n));
		own = b.subarray(24 + n);
	} else J = text(b);
	const buffers: Uint8Array[] = await Promise.all((J.buffers ?? []).map((q: { uri?: string }) => (q.uri ? load(q.uri) : own)));
	const bits = (a: any, need: number): Bits => {
		const view = a?.bitstream ?? a?.bufferView;
		if (view === undefined) {
			if (a?.constant !== 0 && a?.constant !== 1) throw new Error("subtree");
			return () => a.constant === 1;
		}
		const { buffer, byteOffset: o = 0, byteLength: n } = J.bufferViews[view],
			u = buffers[buffer].subarray(o, o + n);
		if (u.length * 8 < need) throw new Error("the subtree is cut short");
		return (i) => !!((u[i >> 3] >> (i & 7)) & 1);
	};
	const all = (t.n ** t.levels - 1) / (t.n - 1),
		c = J.extensions?.["3DTILES_multiple_contents"]?.contentAvailability ?? J.contentAvailability ?? [];
	return {
		tile: bits(J.tileAvailability, all),
		contents: (Array.isArray(c) ? c : [c]).map((a: unknown) => bits(a, all)),
		child: bits(J.childSubtreeAvailability, t.n ** t.levels),
	};
}
