// 市区町村の境（topojson）から、県・政令指定都市・振興局などのまとまりの形を作る。隣と共に使う線を消すと、外の縁だけが残る。
import type { FocusShape } from "../../data/focus.ts";
import type { Topology } from "../../japan/data.ts";

type Ring = number[][];
export type Box = [number, number, number, number];
const boxOf = (l: Ring[]): Box => {
	const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
	for (const r of l)
		for (const [x, y] of r) {
			b[0] = Math.min(b[0], x);
			b[1] = Math.min(b[1], y);
			b[2] = Math.max(b[2], x);
			b[3] = Math.max(b[3], y);
		}
	return b;
};
const size = (b: Box): number => (b[2] - b[0]) * (b[3] - b[1]);
export interface Shapes {
	/** 市区町村の面（GeoJSON） */ features: {
		type: "Feature";
		properties: { code: string };
		geometry: { type: string; coordinates: Ring[][] };
	}[];
	/** その市区町村をまとめた縁 */ around(has: (code: string) => boolean): FocusShape | null;
	/** 範囲。main＝市区町村の数がいちばん多い島（本土）だけ。離れた島が無く、全体とほぼ同じなら null */
	box(has: (code: string) => boolean): { all: Box | null; main: Box | null };
}
export function shapesOf(t: Topology): Shapes {
	const {
			scale: [sx, sy],
			translate: [tx, ty],
		} = t.transform,
		arcs = t.arcs.map((a) => {
			let x = 0,
				y = 0;
			return a.map(([u, v]) => [(x += u) * sx + tx, (y += v) * sy + ty]);
		}),
		at = (i: number): Ring => (i < 0 ? [...arcs[~i]].reverse() : arcs[i]),
		ring = (l: number[]): Ring => l.flatMap((i, k) => (k ? at(i).slice(1) : at(i))),
		all = t.objects.cities.geometries.map((g) => ({
			code: g.properties.code,
			arcs: g.arcs as unknown as number[][] | number[][][],
		})),
		polygons = (g: (typeof all)[number]): number[][][] =>
			(typeof (g.arcs[0]?.[0] as unknown) === "number" ? [g.arcs] : g.arcs) as number[][][];
	const features = all.map((g) => ({
		type: "Feature" as const,
		properties: { code: g.code },
		geometry: { type: "MultiPolygon", coordinates: polygons(g).map((p) => p.map(ring)) },
	}));
	return {
		features,
		around(has) {
			const left = new Set<number>();
			for (const g of all) if (has(g.code)) for (const i of polygons(g).flat(2)) if (!left.delete(~i)) left.add(i);
			// 端と端をつなぐ
			const key = (p: number[]): string => p.join(),
				from = new Map<string, number[]>();
			for (const i of left) {
				const k = key(at(i)[0]);
				from.set(k, [...(from.get(k) ?? []), i]);
			}
			const rings: Ring[] = [];
			for (const first of left) {
				if (!left.has(first)) continue;
				const out: Ring = [];
				for (let i: number | undefined = first; i !== undefined;) {
					left.delete(i);
					const p = at(i);
					out.push(...(out.length ? p.slice(1) : p));
					i = from.get(key(p[p.length - 1]))?.find((j) => left.has(j));
				}
				if (out.length > 3) rings.push(out);
			}
			return rings.length ? { type: "MultiPolygon", coordinates: rings.map((r) => [r]) } : null;
		},
		box(has) {
			const l = features
				.filter((f) => has(f.properties.code))
				.flatMap((f) => f.geometry.coordinates.map((p) => ({ code: f.properties.code, b: boxOf([p[0]]) })));
			if (!l.length) return { all: null, main: null };
			const join = (m: typeof l): Box => boxOf(m.map(({ b }) => [b.slice(0, 2), b.slice(2)])),
				full = join(l),
				near = 0.05;
			let best = l,
				most = 0;
			for (const left = new Set(l); left.size;) {
				const group: typeof l = [];
				const next = [left.values().next().value!];
				left.delete(next[0]);
				for (let a = next.pop(); a; a = next.pop()) {
					group.push(a);
					for (const o of left)
						if (o.b[0] <= a.b[2] + near && o.b[2] + near >= a.b[0] && o.b[1] <= a.b[3] + near && o.b[3] + near >= a.b[1]) {
							left.delete(o);
							next.push(o);
						}
				}
				const n = new Set(group.map((g) => g.code)).size;
				if (n > most) {
					most = n;
					best = group;
				}
			}
			const main = join(best);
			return { all: full, main: size(main) < size(full) * 0.6 ? main : null };
		},
	};
}
