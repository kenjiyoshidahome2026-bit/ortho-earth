// 点のまとめ（計算だけ）：近い点を、段ごとに 1 つの丸へ束ねる。決まりは V2（packages/globe の aggregate-core.ts）と同じ＝半径 50 px、段 14 より寄ればばらばら。
import { buildGeoPBF, headOf, readGeoPBF } from "../src/geopbf.ts";
import type { Shape } from "../src/geopbf.ts";
import { mercX, mercY } from "../src/mercator.ts";
import type { Local } from "../src/overlay.ts";

/** x・y＝世界を 0〜1 にしたメルカトル・n＝束ねた数・i＝1 つだけの時の、点の番号・until＝この段まで寄ると、ばらける */
export interface Group {
	x: number;
	y: number;
	n: number;
	i: number;
	until: number;
}
export const RADIUS = 50,
	DEEPEST = 14;
/** 段 0〜DEEPEST+1 の束。最後の段は、元の点のまま */
export function groups(at: Float64Array, radius = RADIUS, deepest = DEEPEST): Group[][] {
	let l: Group[] = Array.from({ length: at.length / 2 }, (_, i) => ({
		x: mercX(at[2 * i]),
		y: mercY(at[2 * i + 1]),
		n: 1,
		i,
		until: deepest + 1,
	}));
	const out: Group[][] = [];
	out[deepest + 1] = l;
	for (let z = deepest; z >= 0; z--) {
		const r = radius / (256 * 2 ** z),
			cells = new Map<number, number[]>(),
			used = new Uint8Array(l.length),
			next: Group[] = [],
			cell = (x: number, y: number): number => x * 1e7 + y;
		l.forEach((g, k) => {
			const c = cell(Math.floor(g.x / r), Math.floor(g.y / r)),
				a = cells.get(c);
			if (a) a.push(k);
			else cells.set(c, [k]);
		});
		l.forEach((g, k) => {
			if (used[k]) return;
			used[k] = 1;
			const cx = Math.floor(g.x / r),
				cy = Math.floor(g.y / r);
			let x = g.x * g.n,
				y = g.y * g.n,
				{ n } = g;
			for (let a = cx - 1; a <= cx + 1; a++)
				for (let b = cy - 1; b <= cy + 1; b++)
					for (const j of cells.get(cell(a, b)) ?? []) {
						const o = l[j];
						if (used[j] || Math.hypot(o.x - g.x, o.y - g.y) > r) continue;
						used[j] = 1;
						x += o.x * o.n;
						y += o.y * o.n;
						n += o.n;
					}
			next.push(n === g.n ? g : { x: x / n, y: y / n, n, i: -1, until: z + 1 });
		});
		out[z] = l = next;
	}
	return out;
}
/** 混み具合の濃さ：一番混んだ束（段ごとの点の数 most）が、ちょうど赤に届くように。level＝小数の段 */
export function strength(most: number[], level: number): number {
	const z = Math.max(0, Math.min(most.length - 1, level)),
		i = Math.floor(z),
		k = z - i,
		n = Math.exp(Math.log(most[i]) * (1 - k) + Math.log(most[Math.min(i + 1, most.length - 1)]) * k);
	return Math.min(1, 1 / (0.05 * n));
}
export const short = (n: number): string =>
	n < 1000
		? String(n)
		: n < 1e4
			? (n / 1000).toFixed(1).replace(/\.0$/, "") + "k"
			: n < 1e6
				? Math.round(n / 1000) + "k"
				: (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";

/** 開いたファイルの点の並び（経度, 緯度…）と、点の番号 → 属性 */
export async function pointsIn(l: Local): Promise<{ at: Float64Array; props(i: number): Shape["props"] }> {
	const whole = l.body && l.head ? null : new Uint8Array(await l.levels.at(-1)!.file.arrayBuffer()),
		head = whole ? headOf(whole) : l.head!,
		b = whole ?? buildGeoPBF(head, new Uint8Array(await l.body!.arrayBuffer())),
		at: number[] = [],
		from: [number, number][] = [];
	readGeoPBF(b, [], (p) => {
		for (const s of p.shapes)
			if (s.type === 0)
				for (const q of s.parts)
					for (let i = 0; i < q.length; i += 2) {
						at.push(q[i], q[i + 1]);
						from.push([p.from, p.to]);
					}
	});
	return { at: Float64Array.from(at), props: (i) => readGeoPBF(buildGeoPBF(head, b.subarray(...from[i])))[0]?.props ?? {} };
}
