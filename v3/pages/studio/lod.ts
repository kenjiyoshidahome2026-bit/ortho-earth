// 建物の細かさ（LoD）の見分け。決まりは v2 の packages/bldgedit/src/lod.ts と同じ：
//   LoD0＝足形だけ（層 buildings。高さの属性で立てて見せる）・LoD1＝屋根が 1 つの高さの箱・LoD2＝屋根に傾きか段がある立体。屋上に立体が載る箱も LoD2
// 形だけで決めるので、本物の平らな屋根の LoD2 は、LoD1 と見分けられない（束に LoD の欄は無い）。
import { BUILDING_STRIDE } from "../../src/buildings.ts";
import type { Span } from "../../src/buildings.ts";

/** 0〜2＝LoD・3＝橋など、建物でない立体 */
export type Kind = 0 | 1 | 2 | 3;
export interface Item {
	kind: Kind;
	/** 下の建物の番号（屋上の立体は、その建物の一部。無ければ自分） */ owner: number;
}
/** 同じ高さとみなす幅（m）・箱とみなす割合・屋上の立体とみなす高さ（m）と広さ（m²） */
const BAND = 0.3,
	SHARE = 0.95,
	RAISED = 2,
	ROOFTOP = 2;

/** 網の 1 棟。at(i)＝i 番目の頂点の、東・北・足元からの高さ（m） */
export function shapeOf(n: number, at: (i: number) => [number, number, number]): { kind: 1 | 2; raised: boolean } {
	const p = Array.from({ length: n }, (_, i) => at(i));
	let lo = Infinity,
		hi = -Infinity;
	for (const [, , z] of p) {
		lo = Math.min(lo, z);
		hi = Math.max(hi, z);
	}
	const raised = lo > RAISED;
	if (!(hi > lo)) return { kind: 1, raised };
	const floor = lo + Math.min(1, (hi - lo) * 0.3),
		roof: { mid: number; size: number }[] = [];
	let area = 0,
		tilted = 0;
	for (let i = 0; i + 2 < n; i += 3) {
		const [a, b, c] = [p[i], p[i + 1], p[i + 2]],
			u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
			v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
			size = Math.abs(u[0] * v[1] - v[0] * u[1]) / 2,
			z0 = Math.min(a[2], b[2], c[2]),
			z1 = Math.max(a[2], b[2], c[2]);
		// 小さい面・床・座標の丸めで少しだけ寝た壁は、屋根に数えない
		if (size < 0.05 || z1 < floor) continue;
		if (size < (Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], 2 * size) / 2) * 0.1) continue;
		roof.push({ mid: (z0 + z1) / 2, size });
		area += size;
		if (z1 - z0 > BAND) tilted += size;
	}
	if (!area) return { kind: 1, raised };
	roof.sort((a, b) => a.mid - b.mid);
	let best = 0,
		main = 0;
	for (let i = 0, j = 0, w = 0; j < roof.length; j++) {
		w += roof[j].size;
		while (roof[j].mid - roof[i].mid > BAND) w -= roof[i++].size;
		if (w > best) {
			best = w;
			main = roof[j].mid;
		}
	}
	const above = roof.reduce((s, r) => s + (r.mid > main + RAISED ? r.size : 0), 0);
	return { kind: Math.min(best, area - tilted) / area >= SHARE && above < ROOFTOP ? 1 : 2, raised };
}
const inside = (x: number, y: number, t: number[]): boolean => {
	const s = (i: number, j: number) => (t[j] - t[i]) * (y - t[i + 1]) - (t[j + 1] - t[i + 1]) * (x - t[i]),
		a = s(0, 2),
		b = s(2, 4),
		c = s(4, 0);
	return (a >= 0 && b >= 0 && c >= 0) || (a <= 0 && b <= 0 && c <= 0);
};

/** タイルの網（buildings.ts）の棟を、全部見分ける。east・north＝タイルの真ん中の、東と北の向き */
export function sortOut(vertices: Float32Array, indices: Uint32Array, spans: Span[], east: number[], north: number[]): Item[] {
	const W = BUILDING_STRIDE / 4,
		at = (k: number): [number, number, number] => {
			const o = indices[k] * W,
				[x, y, z] = [vertices[o], vertices[o + 1], vertices[o + 2]];
			// 壁は地面の下まで延ばしてある（SINK）＝足元で止める
			return [x * east[0] + y * east[1] + z * east[2], x * north[0] + y * north[1] + z * north[2], Math.max(0, vertices[o + 3])];
		};
	const raised: number[] = [],
		items = spans.map((s, i): Item => {
			if (s.layer === "buildings") return { kind: 0, owner: i };
			if (s.layer !== "buildings3d") return { kind: 3, owner: i };
			const r = shapeOf(s.count, (k) => at(s.first + k));
			if (r.raised) raised.push(i);
			return { kind: r.kind, owner: i };
		});
	if (!raised.length) return items;
	// 宙に在る立体（屋上の部品）の下に在る建物を探す：真ん中が、上から見た三角形の中に入る棟
	const STEP = 40,
		floats = new Set(raised),
		bins = new Map<string, { host: number; t: number[] }[]>();
	spans.forEach((s, i) => {
		if (floats.has(i) || items[i].kind === 3) return;
		for (let k = s.first; k < s.first + s.count; k += 3) {
			const t = [at(k), at(k + 1), at(k + 2)].flatMap((p) => [p[0], p[1]]);
			if (Math.abs((t[2] - t[0]) * (t[5] - t[1]) - (t[4] - t[0]) * (t[3] - t[1])) < 0.1) continue; // 壁
			const lo = (a: number) => Math.floor(Math.min(t[a], t[a + 2], t[a + 4]) / STEP),
				hi = (a: number) => Math.floor(Math.max(t[a], t[a + 2], t[a + 4]) / STEP);
			for (let x = lo(0); x <= hi(0); x++)
				for (let y = lo(1); y <= hi(1); y++) {
					const key = x + "," + y,
						l = bins.get(key);
					l ? l.push({ host: i, t }) : bins.set(key, [{ host: i, t }]);
				}
		}
	});
	for (const i of raised) {
		const s = spans[i];
		let x = 0,
			y = 0;
		for (let k = 0; k < s.count; k++) {
			const p = at(s.first + k);
			x += p[0] / s.count;
			y += p[1] / s.count;
		}
		const under = bins.get(Math.floor(x / STEP) + "," + Math.floor(y / STEP))?.find((b) => inside(x, y, b.t));
		if (!under) continue;
		items[i] = { kind: 2, owner: under.host };
		items[under.host].kind = 2;
	}
	return items;
}
