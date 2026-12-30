// 山の影（worker の中）：標高の格子から、太陽が山に隠れる高さを求める。
// 格子の横は太陽の方を向く＝1 行ずつ、太陽の側から順に「前の升の影の高さ − 光が下る分」と、その升の地面の高い方を送るだけで済む。
// 広い格子から順に解き、狭い格子の太陽側の縁は、広い格子の答えから始める＝画面の外の遠い山の影も入る。
import { lonLatToXYF, nestOf } from "equaltiles";
import type { Data, Heights } from "./data.ts";
import { half as toHalf } from "./ground.ts";
import { A, along, clamp, dot, ecef, frameAt, tileSide, toLonLat, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import { RIDGE } from "./style.ts";

export interface RidgeAsk {
	/** 真ん中 */ lon: number;
	lat: number;
	/** 手前の格子の半分の幅（m）。遠くの格子は RIDGE.step 倍 */ half: number;
	/** 太陽の向き（ECEF） */ sun: V3;
}
export interface Ridge extends RidgeAsk {
	/** 手前・遠くの順に、升ごとの [影の高さ − 地面, 地面]（m・half float）。行＝太陽の左へ・列＝太陽の方へ */
	data: Uint16Array<ArrayBuffer>;
	/** 影の中の升が在る */ any: boolean;
	/** 格子の横（太陽の方）・縦・上 */ x: V3;
	y: V3;
	u: V3;
	/** 手前の格子の 1 升で、光が下る高さ（m） */ fall: number;
}
/** 1 升ごとに影の高さを送る。ground＝地面（m）・fall(i)＝その列で光が 1 升に下る高さ・edge(j)＝太陽側の縁に届く影の高さ。返り＝影の高さ（自分の地面は含めない） */
export function sweep(ground: Float32Array, n: number, fall: (i: number, j: number) => number, edge: (j: number) => number): Float32Array {
	const out = new Float32Array(n * n);
	for (let j = 0; j < n; j++) {
		let top = edge(j);
		for (let i = n - 1; i >= 0; i--) {
			const k = j * n + i,
				h = ground[k],
				s = top - fall(i, j);
			out[k] = s;
			top = s > h ? s : h;
		}
	}
	return out;
}

/** 北を上にした標高の格子。太陽が動いても使い回す */
interface Field {
	key: string;
	n: number;
	half: number;
	h: Float32Array;
}
let kept: Field[] = [];
/** 標高のデータが替わった */
export const forgetRidges = (): void => void (kept = []);

async function field(data: Data, lon: number, lat: number, half: number, n: number): Promise<Field> {
	const key = [lon, lat, half, n].join(),
		had = kept.find((f) => f.key === key);
	if (had) return had;
	const { e, n: north, u } = frameAt(lon, lat),
		c = ecef(lon, lat),
		h = new Float32Array(n * n),
		order = Math.max(0, Math.ceil(Math.log2((tileSide(0) * n) / (2 * half * 256)))),
		size = 2 ** order;
	const at = (i: number, j: number): { face: number; x: number; y: number } => {
		const x = ((2 * (i + 0.5)) / n - 1) * half,
			y = ((2 * (j + 0.5)) / n - 1) * half,
			p = along(along(along(c, e, x), north, y), u, Math.sqrt(A * A - x * x - y * y) - A);
		return lonLatToXYF(...(toLonLat(p).slice(0, 2) as [number, number]));
	};
	// 番地は粗い目で求めて、間は線形（同じ面の中だけ）
	const STEP = 8,
		m = Math.ceil(n / STEP) + 1,
		knots = Array.from({ length: m * m }, (_, k) => at((k % m) * STEP, Math.floor(k / m) * STEP)),
		tiles = new Map<number, number[]>();
	for (let j = 0; j < n; j++)
		for (let i = 0; i < n; i++) {
			const a = Math.floor(j / STEP) * m + Math.floor(i / STEP),
				k = [knots[a], knots[a + 1], knots[a + m], knots[a + m + 1]],
				fx = (i % STEP) / STEP,
				fy = (j % STEP) / STEP;
			let { face, x, y } = k[0];
			if (k.every((q) => q.face === face)) {
				x = (k[0].x * (1 - fx) + k[1].x * fx) * (1 - fy) + (k[2].x * (1 - fx) + k[3].x * fx) * fy;
				y = (k[0].y * (1 - fx) + k[1].y * fx) * (1 - fy) + (k[2].y * (1 - fx) + k[3].y * fx) * fy;
			} else ({ face, x, y } = at(i, j));
			const ix = clamp(Math.floor(x * size), 0, size - 1),
				iy = clamp(Math.floor(y * size), 0, size - 1),
				t = nestOf(order, face, ix, iy);
			let l = tiles.get(t);
			if (!l) tiles.set(t, (l = []));
			l.push(j * n + i, x * size - ix, y * size - iy);
		}
	await Promise.all(
		[...tiles].map(async ([t, l]) => {
			const dem: Heights = await data.heights(order, t);
			for (let k = 0; k < l.length; k += 3) h[l[k]] = Math.max(0, dem.at(l[k + 1], l[k + 2]));
		}),
	);
	const f = { key, n, half, h };
	kept = [f, ...kept].slice(0, 6);
	return f;
}
/** 双線形。x, y＝−1〜1 */
function read(a: Float32Array, n: number, x: number, y: number): number {
	const u = clamp(((x + 1) / 2) * n - 0.5, 0, n - 1.001),
		v = clamp(((y + 1) / 2) * n - 0.5, 0, n - 1.001),
		i = u | 0,
		j = v | 0,
		fx = u - i,
		fy = v - j,
		k = j * n + i;
	return (a[k] * (1 - fx) + a[k + 1] * fx) * (1 - fy) + (a[k + n] * (1 - fx) + a[k + n + 1] * fx) * fy;
}

export async function buildRidge(data: Data, q: RidgeAsk): Promise<Ridge> {
	const { e, n: north, u } = frameAt(q.lon, q.lat),
		n = RIDGE.size,
		se = dot(q.sun, e),
		sn = dot(q.sun, north),
		up = dot(q.sun, u),
		flat = Math.hypot(se, sn) || 1,
		[a, b] = [se / flat, sn / flat],
		x = unit(along([e[0] * a, e[1] * a, e[2] * a], north, b)),
		y = unit(along([north[0] * a, north[1] * a, north[2] * a], e, -b));
	const halves = [q.half, q.half * RIDGE.step];
	while (halves.at(-1)! < RIDGE.reach) halves.push(halves.at(-1)! * RIDGE.step);
	const bases = await Promise.all(
		halves.map((half, k) => field(data, q.lon, q.lat, half * Math.SQRT2, k < 2 ? RIDGE.base : RIDGE.base / 2)),
	);
	const out = new Uint16Array(2 * n * n * 2);
	let wide: { s: Float32Array; half: number } | null = null,
		any = false,
		fall0 = 0;
	for (let k = halves.length - 1; k >= 0; k--) {
		const half = halves[k],
			f = bases[k],
			step = (2 * half) / n,
			ground = new Float32Array(n * n),
			outer = wide;
		for (let j = 0, i = 0; j < n; j++)
			for (let c = 0; c < n; c++, i++) {
				const px = (((2 * (c + 0.5)) / n - 1) * half) / f.half,
					py = (((2 * (j + 0.5)) / n - 1) * half) / f.half;
				ground[i] = read(f.h, f.n, px * a - py * b, px * b + py * a);
			}
		// 太陽の高さは場所で変わる：太陽から離れる側ほど低い＝地球の丸みの分も、これで入る
		const falls = Float64Array.from({ length: n }, (_, i) => {
			const s = clamp(up + ((((2 * (i + 0.5)) / n - 1) * half) / A) * flat, 0, 0.9999);
			return (step * s) / Math.sqrt(1 - s * s);
		});
		const s = sweep(
			ground,
			n,
			(i) => falls[i],
			(j) => (outer ? read(outer.s, n, half / outer.half, (((2 * (j + 0.5)) / n - 1) * half) / outer.half) : -1e4),
		);
		if (k < 2)
			for (let i = 0; i < n * n; i++) {
				const d = s[i] - ground[i];
				if (d > 0) any = true;
				out[(k * n * n + i) * 2] = toHalf(d);
				out[(k * n * n + i) * 2 + 1] = toHalf(ground[i]);
			}
		if (!k) fall0 = falls[n >> 1];
		wide = { s, half };
	}
	return { ...q, data: out, any, x, y, u, fall: fall0 };
}
