// 3D Tiles の、属性の在る中身の控え（worker の中）：押した所の地物を探し、色分けと選んだ印を頂点の色に塗る。塗った頂点は、頁へ送って入れ替える。
// 控えるのは属性の在る中身だけ（頂点と番号の写し＝GPU に置く分と、ほぼ同じ大きさのメモリを使う）。
import { MODEL_STRIDE } from "../src/glb.ts";
import { cross, dot, sub } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import type { Tile3D } from "./tile3d.ts";
import { NONE } from "./traits.ts";
import type { Props, Traits } from "./traits.ts";
import type { Paint, Range, Tint } from "./tint.ts";

/** 色分け：null＝元の色・by＝属性 1 つ・style＝Cesium のスタイル（JSON） */
export type Scheme = null | { by: string } | { style: unknown };
/** 塗り直した中身 1 つ。i＝solids か dots の何番目か */
export type Painted = { id: number; i: number } & ({ vertices: ArrayBuffer } | { dots: ArrayBuffer; count: number });
/** 色の説明：選べる属性の名前と、いま塗っている数の幅 */
export interface Legend {
	names: string[];
	range: [number, number] | null;
}
export interface Spot {
	id: number;
	i: number;
	row: number;
}
/** 1 つの地物に、色分けより強く効く色と、出すかどうか */
export interface State {
	color?: Paint;
	show?: boolean;
}
interface Shape {
	i: number;
	center: V3;
	r: number;
	traits: Traits;
	rows: Uint32Array;
	vertices: ArrayBuffer;
	indices: Uint32Array | null;
}
const N = MODEL_STRIDE / 4,
	MARK: Paint = [92, 158, 245];
const usable = (k: string): boolean => !k.startsWith("__");

export class Kept {
	private all = new Map<number, Shape[]>();
	private ranges = new Map<string, Range>();
	private scheme: Scheme = null;
	private tint: Tint | null = null;
	private mark: Spot | null = null;
	private states = new Map<string, State>();
	/** 色分けの言葉が増えたか、幅が変わった */ fresh = false;
	get legend(): Legend {
		const r = this.scheme && "by" in this.scheme ? this.ranges.get(this.scheme.by) : undefined;
		return {
			names: [...this.ranges.keys()].sort((a, b) => a.localeCompare(b)),
			range: r && !r.words && r.hi >= r.lo ? [r.lo, r.hi] : null,
		};
	}
	/** 届いた中身から、属性の在る物を控える。色分けの間は、塗ってから返す。戻り＝幅が変わって、ほかも塗り直す */
	take(id: number, t: Tile3D): boolean {
		const l: Shape[] = [],
			seen = new Set<Traits>();
		t.solids.forEach((s, i) => {
			const { traits, rows } = s;
			delete s.traits;
			delete s.rows;
			if (!traits || !rows) return;
			const { vertices, indices } = s.model;
			l.push({ i, center: s.center, r: reach(vertices), traits, rows, vertices: vertices.slice(0), indices: indices.slice() });
			seen.add(traits);
		});
		t.dots.forEach((d, i) => {
			const { traits, rows } = d;
			delete d.traits;
			delete d.rows;
			if (!traits || !rows) return;
			l.push({ i, center: d.center, r: 0, traits, rows, vertices: d.data.slice(0), indices: null });
			seen.add(traits);
		});
		if (!l.length) return false;
		this.all.set(id, l);
		const wide = this.learn(seen);
		if (this.tint)
			for (const s of l) {
				const p = this.paint(id, s);
				if ("vertices" in p) t.solids[s.i].model.vertices = p.vertices;
				else {
					t.dots[s.i].data = p.dots;
					t.dots[s.i].count = p.count;
				}
			}
		return wide;
	}
	free(id: number): void {
		this.all.delete(id);
		if (this.mark?.id === id) this.mark = null;
	}
	private learn(seen: Iterable<Traits>): boolean {
		let wide = false;
		const by = this.scheme && "by" in this.scheme ? this.scheme.by : null,
			one = (k: string, l: Iterable<unknown>): void => {
				if (!usable(k)) return;
				let r = this.ranges.get(k);
				if (!r) {
					r = { lo: Infinity, hi: -Infinity, words: false };
					this.ranges.set(k, r);
					this.fresh = true;
				}
				const { lo, hi, words } = r;
				for (const v of l)
					if (typeof v === "number") {
						if (v < r.lo) r.lo = v;
						if (v > r.hi) r.hi = v;
					} else if (v !== null && v !== undefined && v !== "") r.words = true;
				if (k === by && (lo !== r.lo || hi !== r.hi || words !== r.words)) wide = this.fresh = true;
			};
		for (const t of seen) {
			for (const [k, v] of Object.entries(t.about)) one(k, [v]);
			for (const { columns } of t.tables) for (const [k, l] of Object.entries(columns)) one(k, l);
		}
		return wide;
	}
	/** 色分けを替える。戻り＝塗り直した全部 */
	async use(s: Scheme): Promise<Painted[]> {
		const { byName, fromCesium } = await import("./tint.ts"),
			tint =
				s === null ? null : "by" in s ? byName(s.by, this.ranges.get(s.by) ?? { lo: 0, hi: 0, words: true }) : fromCesium(s.style);
		this.scheme = s;
		this.tint = tint;
		this.fresh = true;
		return this.repaint();
	}
	repaint(): Painted[] {
		return [...this.all].flatMap(([id, l]) => l.map((s) => this.paint(id, s)));
	}
	/** 選んだ印を移す。戻り＝塗り直した物（前の所と、今の所） */
	choose(to: Spot | null): Painted[] {
		const was = this.mark;
		this.mark = to;
		return [was, to].flatMap((m, k, l) => {
			const s = m && !(k && l[0]?.id === m.id && l[0].i === m.i) && this.all.get(m.id)?.find((s) => s.i === m.i && s.indices);
			return s ? [this.paint(m.id, s)] : [];
		});
	}
	/** 1 つの地物の色と、出すかどうか。書かなかった方は、前のまま */
	state(at: Spot, to: State): Painted[] {
		const key = `${at.id}/${at.i}/${at.row}`;
		this.states.set(key, { ...this.states.get(key), ...to });
		const s = this.all.get(at.id)?.find((s) => s.i === at.i);
		return s ? [this.paint(at.id, s)] : [];
	}
	private paint(id: number, s: Shape): Painted {
		const { tint, mark } = this,
			made = new Map<number, Paint>(),
			chosen = mark?.id === id && mark.i === s.i && s.indices ? mark.row : NONE,
			of = (row: number): Paint => {
				if (row === NONE) return null;
				let c = made.get(row);
				if (c === undefined) {
					c = tint ? tint(s.traits.props(row)) : null;
					const own = this.states.size ? this.states.get(`${id}/${s.i}/${row}`) : undefined;
					if (own?.show === false) c = false;
					else if (own?.color) c = own.color;
					if (row === chosen && c !== false) c = MARK;
					made.set(row, c);
				}
				return c;
			};
		if (!s.indices) {
			const from = new Uint8Array(s.vertices),
				out = new Uint8Array(from.length);
			let n = 0;
			for (let i = 0; i < s.rows.length; i++) {
				const c = of(s.rows[i]);
				if (c === false) continue;
				out.set(from.subarray(16 * i, 16 * i + 16), 16 * n);
				if (c) out.set(c, 16 * n + 12);
				n++;
			}
			return { id, i: s.i, dots: out.buffer.slice(0, Math.max(1, n) * 16), count: n };
		}
		const vertices = s.vertices.slice(0),
			b = new Uint8Array(vertices),
			f = new Float32Array(vertices);
		for (let i = 0; i < s.rows.length; i++) {
			const c = of(s.rows[i]);
			if (c) b.set(c, i * MODEL_STRIDE + 32);
			else if (c === false) f.fill(0, i * N, i * N + 3);
		} // 出さない地物は、1 点に潰す＝影も落とさない
		return { id, i: s.i, vertices };
	}
	/** 目からの線が最初に当たる地物。ids＝描いているタイル・far＝地面まで。何かの陰なら null */
	hit(eye: V3, dir: V3, ids: number[], far: number): { spot: Spot; props: Props } | null {
		let best: { t: number; id: number; s: Shape; row: number } | null = null,
			end = far;
		for (const id of ids)
			for (const s of this.all.get(id) ?? []) {
				if (!s.indices) continue;
				const o = sub(eye, s.center),
					b = dot(o, dir),
					h = b * b - dot(o, o) + s.r * s.r;
				if (h < 0 || -b - Math.sqrt(h) > end || -b + Math.sqrt(h) < 0) continue;
				const v = new Float32Array(s.vertices),
					q = s.indices;
				for (let i = 0; i + 2 < q.length; i += 3) {
					const row = s.rows[q[i]],
						t = through(o, dir, v, q[i] * N, q[i + 1] * N, q[i + 2] * N);
					if (t === null || t >= end || (this.tint && row !== NONE && this.tint(s.traits.props(row)) === false)) continue;
					end = t;
					best = { t, id, s, row };
				}
			}
		if (!best || best.row === NONE) return null;
		const { id, s, row } = best,
			props: Props = {};
		for (const [k, v] of Object.entries(s.traits.props(row))) if (usable(k)) props[k] = v;
		return { spot: { id, i: s.i, row }, props };
	}
}
const reach = (b: ArrayBuffer): number => {
	const v = new Float32Array(b);
	let r = 0;
	for (let i = 0; i < v.length; i += N) r = Math.max(r, v[i] ** 2 + v[i + 1] ** 2 + v[i + 2] ** 2);
	return Math.sqrt(r);
};
/** 線と三角形（裏からも当たる） */
export function through(o: V3, d: V3, v: Float32Array, a: number, b: number, c: number): number | null {
	const A: V3 = [v[a], v[a + 1], v[a + 2]],
		e: V3 = [v[b] - A[0], v[b + 1] - A[1], v[b + 2] - A[2]],
		f: V3 = [v[c] - A[0], v[c + 1] - A[1], v[c + 2] - A[2]],
		p = cross(d, f),
		det = dot(e, p);
	if (Math.abs(det) < 1e-12) return null;
	const s = sub(o, A),
		u = dot(s, p) / det;
	if (u < 0 || u > 1) return null;
	const q = cross(s, e),
		w = dot(d, q) / det;
	if (w < 0 || u + w > 1) return null;
	const t = dot(f, q) / det;
	return t > 0 ? t : null;
}
