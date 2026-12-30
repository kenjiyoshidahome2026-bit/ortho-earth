// 外の style の、絵の画素を計算する層：陰影（hillshade）・標高の色（color-relief）・混み具合（heatmap）と、色を塗り替えるアイコン（SDF）。式は MapLibre（V2 の relief-pure.ts・heatmap-gl.ts）と同じ。
import type { Slope } from "./ground.ts";

/** 事前に濃さを掛けた色 0〜1 */
export interface Ink {
	r: number;
	g: number;
	b: number;
	a: number;
}
export interface Shade {
	method: string;
	exaggeration: number;
	directions: number[];
	altitudes: number[];
	shadows: Ink[];
	highlights: Ink[];
	accent: Ink;
}

/** half float → 数 */
export function whole(h: number): number {
	const e = (h >> 10) & 31,
		m = h & 1023,
		s = h & 0x8000 ? -1 : 1;
	return e ? s * 2 ** (e - 15) * (1 + m / 1024) : s * m * 2 ** -24;
}
const PI = Math.PI,
	rgba = (out: Uint8ClampedArray, o: number, r: number, g: number, b: number, a: number): void => {
		const k = Math.max(0, Math.min(1, a));
		if (k > 1e-6) {
			out[o] = (r / k) * 255;
			out[o + 1] = (g / k) * 255;
			out[o + 2] = (b / k) * 255;
			out[o + 3] = k * 255;
		}
	};
/** 傾きの絵（東・北へ 1 m ごとの上がり）→ 陰影。z＝style の zoom（引くほど強める） */
export function hillshade({ size, data }: Slope, p: Shade, z: number): Uint8ClampedArray<ArrayBuffer> {
	const out = new Uint8ClampedArray(size * size * 4),
		I = p.exaggeration,
		boost = 2 ** (z < 15 ? (15 - z) * (z < 2 ? 0.4 : z < 4.5 ? 0.35 : 0.3) : 0),
		base = 1.875 - I * 1.75,
		top = base ** (PI / 2) - 1,
		k = Math.min(1, I * 2),
		{ method } = p;
	const az = p.directions.map((d) => (d * PI) / 180),
		alt = p.altitudes.map((d) => (d * PI) / 180),
		last = <T>(l: T[], i: number): T => l[Math.min(i, l.length - 1)],
		L = Math.max(p.shadows.length, p.highlights.length, az.length, alt.length),
		cap = (v: number): number => Math.max(-4, Math.min(4, v));
	const side = (dx: number, dy: number): number => {
		const a = (dx ? Math.atan2(dy, -dx) : (PI / 2) * (dy > 0 ? 1 : -1)) + az[0] + PI,
			u = a / PI + 0.5;
		return Math.abs(u - 2 * Math.floor(u / 2) - 1);
	}; // 1＝光の方を向く
	for (let i = 0; i < size * size; i++) {
		let dx = cap(whole(data[2 * i]) * boost),
			dy = cap(-whole(data[2 * i + 1]) * boost);
		const c = [0, 0, 0, 0],
			add = (q: Ink, w: number): void => {
				c[0] += q.r * w;
				c[1] += q.g * w;
				c[2] += q.b * w;
				c[3] += q.a * w;
			};
		if (method === "standard") {
			const slope = Math.atan(0.625 * Math.hypot(dx, dy)),
				a = I === 0.5 ? slope : (((base ** slope - 1) / top) * PI) / 2,
				sin = Math.sin(a) * k,
				t = side(dx, dy);
			add(p.shadows[0], (1 - t) * sin);
			add(p.highlights[0], t * sin);
			add(p.accent, (1 - Math.cos(a)) * k * (1 - c[3]));
		} else {
			dx *= I * 2;
			dy *= I * 2;
			const steep = Math.atan(Math.hypot(dx, dy)),
				long = Math.sqrt(1 + dx * dx + dy * dy),
				lit = (a: number, h: number): number => (Math.sin(h) - (dy * Math.cos(a) - dx * Math.sin(a)) * Math.cos(h)) / long;
			if (method === "igor") {
				const s = (steep * 2) / PI,
					t = side(dx, dy);
				add(p.shadows[0], s * (1 - t));
				add(p.highlights[0], s * t);
			} else if (method === "combined") {
				const a = Math.max(0, Math.min(PI / 2, Math.acos(Math.max(-1, Math.min(1, lit(az[0] + PI, alt[0]))))));
				add(p.shadows[0], (a * steep * 4) / PI / PI);
				add(p.highlights[0], ((PI / 2 - a) * steep * 4) / PI / PI);
			} else
				for (let l = 0, n = method === "multidirectional" ? L : 1; l < n; l++) {
					const s = Math.max(0, Math.min(1, lit(last(az, l) + PI, last(alt, l))));
					if (s > 0.5) add(last(p.highlights, l), (2 * s - 1) / n);
					else add(last(p.shadows, l), (1 - 2 * s) / n);
				}
		}
		rgba(out, i * 4, c[0], c[1], c[2], c[3]);
	}
	return out;
}
/** 数の並び → 色。from〜to を 256 段の表で引く */
export function ramped(v: Float32Array, from: number, to: number, color: (v: number) => Ink): Uint8ClampedArray<ArrayBuffer> {
	const N = 255,
		step = (to - from) / N || 1,
		table = new Uint8ClampedArray((N + 1) * 4),
		out = new Uint8ClampedArray(v.length * 4);
	for (let i = 0; i <= N; i++) {
		const c = color(from + step * i);
		rgba(table, i * 4, c.r, c.g, c.b, c.a);
	}
	for (let i = 0; i < v.length; i++) {
		const k = Math.round(Math.max(0, Math.min(N, (v[i] - from) / step))) * 4;
		for (let c = 0; c < 4; c++) out[i * 4 + c] = table[k + c];
	}
	return out;
}
/** 点の混み具合を足し込む。n＝絵の 1 辺・spots＝[x, y, 半径, 重さ]（絵の画素）・J＝絵の画素 → 地面の向きの 2×2 */
export function density(n: number, spots: [number, number, number, number][], [a, b, c, d]: number[]): Float32Array {
	const out = new Float32Array(n * n),
		det = Math.abs(a * d - b * c),
		wx = Math.hypot(d, c) / det,
		wy = Math.hypot(a, b) / det;
	for (const [x, y, r, w] of spots) {
		if (!(r > 0) || !(w > 0)) continue;
		for (let j = Math.max(0, Math.ceil(y - r * wy - 0.5)); j < Math.min(n, y + r * wy); j++)
			for (let i = Math.max(0, Math.ceil(x - r * wx - 0.5)); i < Math.min(n, x + r * wx); i++) {
				const u = i + 0.5 - x,
					v = j + 0.5 - y,
					q = ((u * a + v * c) ** 2 + (u * b + v * d) ** 2) / (r * r);
				if (q < 1) out[j * n + i] += w * 0.3989423 * Math.exp(-4.5 * q);
			}
	}
	return out;
}
/** 形だけを持つ絵（濃さ＝縁からの近さ・192 が縁・1 画素で 32）を、色と縁取りで塗る。halo は絵の画素 */
export function tinted(px: Uint8ClampedArray, color: number[], halo: number[], wide: number): Uint8ClampedArray<ArrayBuffer> {
	const out = new Uint8ClampedArray(px.length),
		edge = (v: number, at: number): number => Math.max(0, Math.min(1, (v - at) / 32 + 0.5));
	for (let i = 0; i < px.length; i += 4) {
		const v = px[i + 3],
			f = edge(v, 192) * color[3],
			h = wide > 0 ? edge(v, 192 - 32 * Math.min(wide, 5.5)) * halo[3] * (1 - f) : 0;
		rgba(out, i, color[0] * f + halo[0] * h, color[1] * f + halo[1] * h, color[2] * f + halo[2] * h, f + h);
	}
	return out;
}
