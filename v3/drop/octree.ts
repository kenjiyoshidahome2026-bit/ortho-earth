// 普通の LAS/LAZ は、読んだ点からその場で八分木を作る（作り方は v2 と同じ）：根から順に、節を 128³ の升に割り、空いている升に入る点はその節、入れない点は子の節へ。
// 親と子を足して描く＝COPC と同じ形になる。点は動かさず、番号の並び（order）だけを持つ。
import type { NodeKey } from "@ortho-earth/tile-formats/las";

const G = 128,
	DEEPEST = 20,
	/** 余りがこれより少なければ、子を作らない */ FEW = 256;
/** 全部の点。位置は記録のままの整数（scale を掛けて offset を足すと、元の座標） */
export interface Points {
	n: number;
	scale: number[];
	offset: number[];
	X: Int32Array;
	Y: Int32Array;
	Z: Int32Array;
	intensity: Uint16Array;
	kind: Uint8Array;
	rgb: Uint8Array | null;
	min: number[];
	max: number[];
}
export interface Tree {
	center: number[];
	half: number;
	spacing: number;
	nodes: { key: NodeKey; start: number; count: number }[];
	order: Uint32Array;
}

export function octree(p: Points): Tree {
	const { n, X, Y, Z, scale, offset } = p,
		center = p.min.map((v, i) => (v + p.max[i]) / 2),
		half = Math.max(...p.min.map((v, i) => ((p.max[i] - v) / 2) * (1 + 1e-6)), 1e-3),
		side = half * 2;
	const order = Uint32Array.from({ length: n }, (_, i) => i),
		rest = new Uint32Array(n),
		child = new Uint8Array(n),
		taken = new Uint32Array(G ** 3 / 32),
		nodes: Tree["nodes"] = [],
		todo: { key: NodeKey; a: number; b: number }[] = [{ key: [0, 0, 0, 0], a: 0, b: n }];
	while (todo.length) {
		const { key, a, b } = todo.pop()!,
			[d, ...at] = key;
		if (d >= DEEPEST) {
			nodes.push({ key, start: a, count: b - a });
			continue;
		}
		// 升の番号＝整数 × k ＋ s
		const k = scale.map((s) => (s * 2 ** d * G) / side),
			s = offset.map((o, i) => ((o - center[i] + half) * 2 ** d * G) / side - at[i] * G),
			cell = (v: number, i: number): number => {
				const f = v * k[i] + s[i];
				return f <= 0 ? 0 : f >= G - 1 ? G - 1 : f | 0;
			};
		let kept = 0,
			left = 0;
		const many = b - a > 4096;
		for (let i = a; i < b; i++) {
			const q = order[i],
				x = cell(X[q], 0),
				y = cell(Y[q], 1),
				z = cell(Z[q], 2),
				c = (z * G + y) * G + x,
				bit = 1 << (c & 31);
			if (taken[c >>> 5] & bit) {
				rest[a + left++] = q;
				child[q] = +(x >= G / 2) | (+(y >= G / 2) << 1) | (+(z >= G / 2) << 2);
			} else {
				taken[c >>> 5] |= bit;
				order[a + kept++] = q;
			}
		}
		if (many) taken.fill(0);
		else
			for (let i = a; i < a + kept; i++) {
				const q = order[i];
				taken[((cell(Z[q], 2) * G + cell(Y[q], 1)) * G + cell(X[q], 0)) >>> 5] = 0;
			}
		if (left < FEW) {
			order.set(rest.subarray(a, a + left), a + kept);
			nodes.push({ key, start: a, count: b - a });
			continue;
		}
		nodes.push({ key, start: a, count: kept });
		const from = new Uint32Array(9);
		for (let i = 0; i < left; i++) from[child[rest[a + i]] + 1]++;
		for (let c = 1; c < 9; c++) from[c] += from[c - 1];
		const next = from.slice();
		for (let i = 0; i < left; i++) {
			const q = rest[a + i];
			order[a + kept + next[child[q]]++] = q;
		}
		for (let c = 7; c >= 0; c--)
			if (from[c + 1] > from[c])
				todo.push({
					key: [d + 1, 2 * at[0] + (c & 1), 2 * at[1] + ((c >> 1) & 1), 2 * at[2] + (c >> 2)],
					a: a + kept + from[c],
					b: a + kept + from[c + 1],
				});
	}
	return { center, half, spacing: side / G, nodes, order };
}
