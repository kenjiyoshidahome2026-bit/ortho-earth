// 木と鉄塔の型、1 本ごとの置き方、電線（worker の中で並べ、gpu.ts が型を写して描く）。形と寸法は v2（ortho-core の treeshape.ts・towershape.ts）から。
import { lonLatToNest } from "equaltiles";
import type { Data, Feature } from "./data.ts";
import { tileCenter, windowOf } from "./ground.ts";
import { along, clamp, ecef, frameAt, len, sub, tilePoint, tileSide, toLonLat } from "./math.ts";
import type { LonLat, V3 } from "./math.ts";
import { TREES, WIRES } from "./style.ts";

/** 型の番号：0 針葉樹・1 広葉樹・2〜5 鉄塔（2 回線・2 回線の小型・1 回線・500 kV） */
export const TOWER = 2,
	MODELS = 6;
/** 1 本＝足元（f32×3・タイルの中心から）・高さ・横の伸び・向き（東から反時計回り rad）・色（rgba8・a＝木なら 1） */
export const PROP_STRIDE = 28;
/** 電線の 1 節＝両端の位置と、その下の足元からの高さ */
export const WIRE_STRIDE = 32;
/** 升ごとのまとまり：PLOT 個ずつ＝場所（始まり・本数）と包む球（中心・半径。タイルの中心から m）と型。升の中は順不同に混ぜてある＝先頭の何割かを描けば、まばらになる */
export const PLOT = 7;
/** タイルを縦横この数の升に分ける */
const CELLS = 8;
/** ranges＝型ごとの [始まり, 本数] */
export interface Props {
	items: ArrayBuffer;
	ranges: [number, number][];
	plots: Float64Array;
	wires: Float32Array | null;
}
interface Item {
	model: number;
	at: V3;
	height: number;
	wide: number;
	turn: number;
	color: number;
	/** 升の番号 */ cell?: number;
}

// ── 型（高さ 1・足元が原点・x＝腕の向き・y＝線の向き・z＝上）。1 頂点＝位置＋法線
type Shape = { foot: number; waist: number; top: number; arms: { z: number; reach: number; side: number }[]; earth: number[] };
const arms = (reach: number[], sides = [0, 0, 0]) => reach.map((r, i) => ({ z: 0.64 + i * 0.12, reach: r, side: sides[i] }));
const TOWERS: Shape[] = [
	{ foot: 0.075, waist: 0.032, top: 0.022, arms: arms([0.15, 0.138, 0.126]), earth: [-0.06, 0.06] },
	{ foot: 0.065, waist: 0.028, top: 0.02, arms: arms([0.115, 0.105, 0.095]), earth: [-0.05, 0.05] },
	{ foot: 0.06, waist: 0.026, top: 0.018, arms: arms([0.12, 0.12, 0.12], [1, -1, 1]), earth: [0] },
	{ foot: 0.085, waist: 0.036, top: 0.024, arms: arms([0.17, 0.157, 0.144]), earth: [-0.065, 0.065] },
];
const WAIST = 0.6,
	NECK = 0.94,
	DROP = 0.05;

function tower(s: Shape): number[] {
	const out: number[] = [],
		t = 1 / 160;
	/** 細い角柱（4 面） */
	const beam = (a: V3, b: V3, w: number): void => {
		const d = sub(b, a),
			l = len(d),
			u: V3 = [d[0] / l, d[1] / l, d[2] / l],
			k: V3 = Math.abs(u[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
		const c = (p: V3, q: V3): V3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]],
			n0 = c(u, k),
			m = len(n0),
			n1: V3 = [n0[0] / m, n0[1] / m, n0[2] / m],
			n2 = c(u, n1);
		const corner = (p: V3, i: number): V3 => along(along(p, n1, (i === 0 || i === 3 ? w : -w) / 2), n2, (i < 2 ? w : -w) / 2);
		for (let i = 0; i < 4; i++) {
			const j = (i + 1) % 4,
				n = [n2, [-n1[0], -n1[1], -n1[2]], [-n2[0], -n2[1], -n2[2]], n1][i];
			for (const p of [corner(a, i), corner(a, j), corner(b, j), corner(a, i), corner(b, j), corner(b, i)])
				out.push(...p, ...(n as V3));
		}
	};
	const leg = (w: number, z: number, i: number): V3 => [i & 1 ? w : -w, i & 2 ? w : -w, z];
	for (let i = 0; i < 4; i++) {
		beam(leg(s.foot, 0, i), leg(s.waist, WAIST, i), t * 1.4);
		beam(leg(s.waist, WAIST, i), leg(s.top, NECK, i), t * 1.2);
	}
	for (const [z0, z1, w0, w1, n] of [
		[0, WAIST, s.foot, s.waist, 4],
		[WAIST, NECK, s.waist, s.top, 3],
	])
		for (let k = 0; k < n; k++) {
			const at = (q: number, i: number): V3 => leg(w0 + ((w1 - w0) * q) / n, z0 + ((z1 - z0) * q) / n, i);
			for (const [i, j] of [
				[0, 1],
				[1, 3],
				[3, 2],
				[2, 0],
			]) {
				beam(at(k, i), at(k + 1, j), t * 0.7);
				beam(at(k, j), at(k + 1, i), t * 0.7);
				beam(at(k + 1, i), at(k + 1, j), t * 0.7);
			}
		}
	for (const a of s.arms) {
		beam([a.side > 0 ? 0 : -a.reach, 0, a.z], [a.side < 0 ? 0 : a.reach, 0, a.z], t * 1.6);
		for (const q of a.side ? [a.side] : [-1, 1]) beam([q * a.reach, 0, a.z], [q * a.reach, 0, a.z - DROP], t * 0.9); // 碍子
	}
	if (s.earth.length > 1) beam([s.earth[0], 0, 1], [s.earth[1], 0, 1], t * 1.1);
	beam([0, 0, NECK], [0, 0, 1], t * 1.1);
	return out;
}
/** 8 角の輪を [半径, 高さ] の順に積んだ木。法線は樹冠の芯から外向き＝角が目立たない */
function tree(rings: [number, number][], core: number, sides = 8): number[] {
	const out: number[] = [],
		p = (k: number, i: number): V3 => {
			const a = (i / sides) * Math.PI * 2;
			return [Math.cos(a) * rings[k][0], Math.sin(a) * rings[k][0], rings[k][1]];
		};
	const put = (q: V3): void => {
		const n: V3 = [q[0], q[1], (q[2] - core) * 0.7],
			l = len(n) || 1;
		out.push(...q, n[0] / l, n[1] / l, n[2] / l);
	};
	for (let k = 1; k < rings.length; k++)
		for (let i = 0; i < sides; i++) {
			if (rings[k][0]) for (const q of [p(k - 1, i), p(k, i + 1), p(k, i)]) put(q);
			if (rings[k - 1][0]) for (const q of [p(k - 1, i), p(k - 1, i + 1), p(k, i + 1)]) put(q);
		}
	return out;
}
const CROWN = [0.2, 0.38];
/** 全部の型の頂点と、型ごとの [始まり, 頂点の数]。MODELS の後ろの 2 つは、遠くの木（針葉樹・広葉樹）の粗い形 */
export function models(): { vertices: Float32Array; ranges: [number, number][] } {
	const all = [
		tree(
			[
				[0, 0.1],
				[CROWN[0], 0.1],
				[0, 1],
			],
			0.2,
		),
		tree(
			[
				[0, 0.2],
				[CROWN[1], 0.45],
				[0.36, 0.72],
				[0, 1],
			],
			0.5,
		),
		...TOWERS.map(tower),
		tree(
			[
				[CROWN[0], 0.1],
				[0, 1],
			],
			0.2,
			5,
		),
		tree(
			[
				[0, 0.17],
				[0.4, 0.55],
				[0, 1],
			],
			0.5,
			5,
		),
	];
	let n = 0;
	const ranges = all.map((v): [number, number] => {
		const r: [number, number] = [n, v.length / 6];
		n += r[1];
		return r;
	});
	return { vertices: new Float32Array(all.flat()), ranges };
}

function pack(items: Item[], wires: number[]): Props | null {
	if (!items.length && !wires.length) return null;
	const buf = new ArrayBuffer(items.length * PROP_STRIDE),
		f = new Float32Array(buf),
		u = new Uint32Array(buf),
		ranges: [number, number][] = [],
		plots: number[] = [];
	let k = 0;
	const order = (a: Item, b: Item): number => (a.cell ?? 0) - (b.cell ?? 0) || a.turn - b.turn; // 向きは番地から振った数＝場所と関わりなく混ざる
	for (let m = 0; m < MODELS; m++) {
		const first = k,
			own = items.filter((t) => t.model === m).sort(order);
		for (let i = 0; i < own.length;) {
			const from = i,
				lo = [Infinity, Infinity, Infinity],
				hi = [-Infinity, -Infinity, -Infinity];
			let tall = 0;
			for (; i < own.length && own[i].cell === own[from].cell; i++) {
				const t = own[i];
				f.set([...t.at, t.height, t.wide, t.turn], k * 7);
				u[k * 7 + 6] = t.color;
				k++;
				tall = Math.max(tall, t.height);
				for (let c = 0; c < 3; c++) {
					lo[c] = Math.min(lo[c], t.at[c]);
					hi[c] = Math.max(hi[c], t.at[c]);
				}
			}
			plots.push(
				first + from,
				i - from,
				(lo[0] + hi[0]) / 2,
				(lo[1] + hi[1]) / 2,
				(lo[2] + hi[2]) / 2,
				Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2 + tall * 1.3,
				m,
			);
		}
		ranges.push([first, k - first]);
	}
	return { items: buf, ranges, plots: new Float64Array(plots), wires: wires.length ? new Float32Array(wires) : null };
}
const rgba = (c: readonly number[], light: number, a: number): number =>
	(c.reduce((s, v, i) => s | (Math.round(clamp(v * light, 0, 1) * 255) << (i * 8)), 0) | (a << 24)) >>> 0;
/** 番地 → 0〜1。同じ木は、読み直しても同じ姿 */
const dice = (a: number, b: number, c: number): number => {
	let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35) ^ Math.imul(c ^ 0x27d4eb2f, 0x165667b1);
	h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
	h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
	return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
};

// ── 木：建物の束の層 trees の点（kind 0 針葉樹・h 樹高・d 樹冠の直径・ground 足元の標高＝点の順のカンマ区切り）
export async function buildTrees(data: Data, order: number, npix: number): Promise<Props | null> {
	const list = (await data.buildings(order, npix))?.get("trees")?.features;
	if (!list?.length) return null;
	const [layers, dem] = await Promise.all([data.layers(order, npix), data.heights(order, npix)]);
	const at = tilePoint(order, npix),
		center = tileCenter(order, npix),
		side = tileSide(order),
		out: Item[] = [],
		bin = (v: number): number => clamp(Math.floor((v / side) * CELLS), 0, CELLS - 1);
	/** 地図の層を、このタイルの中の m に直す */
	const metres = (name: string, type: number): { f: Feature; parts: Float32Array[] }[] => {
		const l = layers.get(name);
		if (!l) return [];
		const w = windowOf(order, npix, l.order, side);
		return l.data.features
			.filter(
				(f) =>
					f.type === type &&
					f.box[2] * w.s + w.x > -20 &&
					f.box[0] * w.s + w.x < side + 20 &&
					f.box[3] * w.s + w.y > -20 &&
					f.box[1] * w.s + w.y < side + 20,
			)
			.map((f) => ({ f, parts: f.parts.map((p) => p.map((v, i) => v * w.s + (i & 1 ? w.y : w.x))) }));
	};
	const off = keepOff(
			[...metres("roads", 1), ...metres("water", 1)].filter(({ f }) => !f.props.is_tunnel),
			side,
		),
		pools = metres("water", 2).map((w) => w.parts);
	for (const f of list)
		if (f.type === 0) {
			const conifer = +(f.props.kind ?? 1) === 0,
				h0 = +f.props.h || 0,
				d0 = +f.props.d || 0,
				g = f.props.ground,
				feet = typeof g === "string" ? g.split(",") : null;
			let k = -1;
			for (const p of f.parts)
				for (let i = 0; i < p.length; i += 2) {
					k++;
					let x = p[i] * side,
						y = p[i + 1] * side;
					const a = dice(npix, Math.round(x * 8), Math.round(y * 8)),
						b = dice(Math.round(y * 8), npix, Math.round(x * 8));
					const height = h0 > 1 && h0 < 60 ? h0 : conifer ? 8 + 6 * b : 6 + 5 * b,
						crown = height * CROWN[conifer ? 0 : 1],
						wide = d0 > 0.5 ? clamp(d0 / 2 / crown, 0.1, 1.95) : 1;
					// 道と水の上には立てない：道は端の外へずらす。樹冠の直径を知っている木（点群から＝本物の場所）は幹だけよけ、よけ切れなくても残す
					const q = off(x, y, d0 > 0.5 ? 1 : crown);
					if (q) [x, y] = q;
					else if (!(d0 > 0.5)) continue;
					if (pools.some((rings) => inside(rings, x, y))) continue;
					const foot = parseFloat(feet ? feet[k] : g),
						[lon, lat] = at(x / side, y / side);
					out.push({
						model: conifer ? 0 : 1,
						at: sub(ecef(lon, lat, Number.isFinite(foot) ? foot : dem.at(x / side, y / side)), center),
						height,
						wide,
						turn: a * Math.PI * 2,
						color: rgba(conifer ? TREES.conifer : TREES.broadleaf, 0.95 + 0.08 * a, 255),
						cell: bin(y) * CELLS + bin(x),
					});
				}
		}
	return pack(out, []);
}
function inside(rings: Float32Array[], x: number, y: number): boolean {
	let odd = false;
	for (const r of rings)
		for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2)
			if (r[i + 1] > y !== r[j + 1] > y && x < r[j] + ((y - r[j + 1]) / (r[i + 1] - r[j + 1])) * (r[i] - r[j])) odd = !odd;
	return odd;
}
/** 線から押し出す関数を作る。(x, y, 樹冠の半径) → 押し出した所。3 回で出切らなければ null */
function keepOff(
	lines: { f: Feature; parts: Float32Array[] }[],
	side: number,
): (x: number, y: number, r: number) => [number, number] | null {
	const N = 64,
		cell = side / N,
		bins = new Map<number, number[][]>(),
		REACH = 8,
		bin = (v: number) => clamp(Math.floor(v / cell), 0, N - 1);
	for (const { f, parts } of lines) {
		const half = TREES.clear[f.props.kind];
		if (!half) continue;
		for (const p of parts)
			for (let i = 2; i < p.length; i += 2) {
				const s = [p[i - 2], p[i - 1], p[i], p[i + 1], half],
					pad = half + REACH;
				if (
					Math.max(s[0], s[2]) < -pad ||
					Math.max(s[1], s[3]) < -pad ||
					Math.min(s[0], s[2]) > side + pad ||
					Math.min(s[1], s[3]) > side + pad
				)
					continue;
				for (let r = bin(Math.min(s[1], s[3]) - pad); r <= bin(Math.max(s[1], s[3]) + pad); r++)
					for (let c = bin(Math.min(s[0], s[2]) - pad); c <= bin(Math.max(s[0], s[2]) + pad); c++) {
						const k = r * N + c,
							b = bins.get(k);
						if (b) b.push(s);
						else bins.set(k, [s]);
					}
			}
	}
	return (x, y, r) => {
		for (let pass = 0; pass < 3; pass++) {
			let worst = 0,
				ux = 0,
				uy = 0;
			for (const [ax, ay, bx, by, half] of bins.get(bin(y) * N + bin(x)) ?? []) {
				const dx = bx - ax,
					dy = by - ay,
					l2 = dx * dx + dy * dy,
					t = l2 ? clamp(((x - ax) * dx + (y - ay) * dy) / l2, 0, 1) : 0,
					ex = x - ax - t * dx,
					ey = y - ay - t * dy,
					d = Math.hypot(ex, ey),
					deep = half + r - d;
				if (deep <= worst) continue;
				worst = deep;
				if (d > 1e-6) {
					ux = ex / d;
					uy = ey / d;
				} else {
					const l = Math.sqrt(l2) || 1;
					ux = -dy / l;
					uy = dx / l;
				}
			}
			if (!worst) return [x, y];
			x += ux * (worst + 0.5);
			y += uy * (worst + 0.5);
		}
		return null;
	};
}

// ── 鉄塔と電線：層 power（kind＝tower の点：h 高さ・az 腕の向き・t 型・gnd 足元／kind＝span の線：n 電線の本数・s たるみの千分率）
interface Pylon {
	ll: LonLat;
	at: V3;
	h: number;
	az: number;
	t: number;
}
/** 径間の端と鉄塔を同じと見る距離（m）と、電線 1 本の節の数 */
const SAME_M = 1.5,
	PIECES = 16;

export async function buildPower(data: Data, order: number, npix: number): Promise<Props | null> {
	const fs = await data.power(order, npix);
	if (!fs.length) return null;
	const center = tileCenter(order, npix),
		at = tilePoint(order, npix);
	const pylons = async (list: Feature[], id: number): Promise<Pylon[]> => {
		const place = tilePoint(order, id),
			dem = await data.heights(order, id);
		return list
			.filter((f) => f.type === 0 && f.props.kind === "tower" && +f.props.h > 0)
			.map((f) => {
				const [x, y] = f.parts[0],
					ll = place(x, y),
					g = parseFloat(f.props.gnd);
				return {
					ll,
					at: sub(ecef(ll[0], ll[1], Number.isFinite(g) ? g : dem.at(x, y)), center),
					h: +f.props.h,
					az: +f.props.az || 0,
					t: clamp(Math.round(+f.props.t || 0), 0, 3),
				};
			});
	};
	const own = await pylons(fs, npix),
		wires: number[] = [],
		near = new Map([[npix, own]]);
	/** 端の鉄塔。タイルの外（隣）に立つ事もある */
	const find = async (ll: LonLat): Promise<Pylon | null> => {
		const p = ecef(ll[0], ll[1]),
			{ e, n } = frameAt(ll[0], ll[1]);
		const hit = (l: Pylon[]) => l.find((t) => len(sub(ecef(t.ll[0], t.ll[1]), p)) < SAME_M),
			mine = hit(own);
		if (mine) return mine;
		const ids = [
			[0, 0],
			[1, 1],
			[-1, 1],
			[1, -1],
			[-1, -1],
		].map(([a, b]) => {
			const q = toLonLat(along(along(p, e, a * SAME_M), n, b * SAME_M));
			return lonLatToNest(q[0], q[1], order);
		});
		for (const id of new Set(ids)) {
			if (!near.has(id)) near.set(id, await pylons(await data.power(order, id), id));
			const t = hit(near.get(id)!);
			if (t) return t;
		}
		return null;
	};
	for (const f of fs)
		if (f.type === 1 && f.props.kind === "span") {
			const p = f.parts[0],
				[a, b] = await Promise.all([find(at(p[0], p[1])), find(at(p[p.length - 2], p[p.length - 1]))]);
			if (a && b) hang(a, b, +f.props.n || 3, typeof f.props.s === "number" ? f.props.s / 1000 : WIRES.sag, wires); // 端が分からない線は張らない
		}
	return pack(
		own.map((t) => ({ model: TOWER + t.t, at: t.at, height: t.h, wide: 1, turn: t.az, color: rgba(WIRES.pylon, 1, 0) })),
		wires,
	);
}
/** 2 基の腕の先を、たるんだ線で結ぶ */
function hang(a: Pylon, b: Pylon, n: number, sag: number, out: number[]): void {
	const span = len(sub(b.at, a.at));
	if (span < 1) return;
	const flip = Math.cos(a.az - b.az) < 0,
		fa = frameAt(...a.ll),
		fb = frameAt(...b.ll);
	const points = (t: number): [number, number][] => {
		const all = TOWERS[t].arms.flatMap((q) => (q.side ? [q.side] : [-1, 1]).map((s): [number, number] => [s * q.reach, q.z - DROP]));
		return n > 3 || all.length === 3 ? all : all.filter((_, i) => i % 2);
	};
	const tip = (t: Pylon, f: typeof fa, x: number): V3 => along(along(t.at, f.e, Math.cos(t.az) * x * t.h), f.n, Math.sin(t.az) * x * t.h);
	const string = (p: [number, number], q: [number, number]): void => {
		const A = tip(a, fa, p[0]),
			B = tip(b, fb, q[0]),
			at = (k: number): number[] => {
				const t = k / PIECES,
					h = p[1] * a.h * (1 - t) + q[1] * b.h * t - 4 * sag * span * t * (1 - t);
				return [...along(along(A, sub(B, A), t), fa.u, h), h];
			};
		for (let k = 0; k < PIECES; k++) out.push(...at(k), ...at(k + 1));
	};
	const pa = points(a.t),
		pb = points(b.t),
		ea = TOWERS[a.t].earth,
		eb = TOWERS[b.t].earth;
	for (let k = 0; k < Math.min(pa.length, pb.length); k++) string(pa[k], pb[flip && pa.length === 6 && pb.length === 6 ? k ^ 1 : k]);
	for (let k = 0; k < Math.min(ea.length, eb.length); k++) string([ea[k], 1], [eb[flip ? eb.length - 1 - k : k], 1]);
}
