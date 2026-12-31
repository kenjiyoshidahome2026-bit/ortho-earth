// 断面図の経路を切り口にした、地形の塊の形：経路を手前の辺にして、片側へ奥行きを付けた多角形。描くのは data/cut.ts。
import type { LonLat } from "../src/math.ts";
import { arc, distance } from "./geodesic.ts";
import { offset } from "./surface.ts";

/** src/cut.ts の CUT_POINTS と同じ。読み込むと、起動に読む部品が割れて増えるので、写しを持つ */
const CUT_POINTS = 64;
export interface Block {
	polygon: LonLat[];
	/** 経路の両端の真ん中 */ center: LonLat;
	/** 切り口を正面に見る向き（度） */ bearing: number;
	/** 切り口の幅と、壁を下へ伸ばす長さ（m） */ width: number;
	depth: number;
}
/** side＝残す側（1＝経路の進む向きの左・-1＝右）。輪になった経路は、その内側をそのまま残す */
export function block(path: LonLat[], side: 1 | -1): Block {
	const verts = path.filter((p, i) => !i || distance(p, path[i - 1]) > 0.5),
		legs = verts.slice(1).map((p, i) => distance(verts[i], p)),
		total = legs.reduce((a, b) => a + b, 0),
		// 長い辺は、丸い地面に沿うように刻む。奥の 2 つの角の分を空けておく
		room = CUT_POINTS - 2 - verts.length,
		line =
			verts.length > CUT_POINTS - 2
				? Array.from({ length: CUT_POINTS - 2 }, (_, i) => verts[Math.round((i * (verts.length - 1)) / (CUT_POINTS - 3))])
				: [
						verts[0],
						...legs.flatMap((l, i) =>
							arc(verts[i], verts[i + 1], 1 + Math.floor((room * Math.min(l, total)) / total)).slice(1),
						),
					],
		a = line[0],
		east = 111320 * Math.cos((a[1] * Math.PI) / 180),
		near = (lon: number): number => a[0] + ((((lon - a[0] + 180) % 360) + 360) % 360) - 180, // 日付変更線をまたいでも続いた経度
		flat = line.map((p) => [(near(p[0]) - a[0]) * east, (p[1] - a[1]) * 110950]),
		[x, y] = flat[flat.length - 1],
		chord = Math.hypot(x, y),
		loop = chord < total * 0.05,
		// 進む向き u と、残す側への向き v
		u = loop ? [side, 0] : [x / chord, y / chord],
		v = [-u[1] * side, u[0] * side],
		on = (d: number[]): number[] => flat.map((p) => p[0] * d[0] + p[1] * d[1]),
		us = on(u),
		vs = on(v),
		lo = Math.min(...us),
		hi = Math.max(...us),
		back = Math.max(...vs) + 0.6 * (hi - lo),
		at = (s: number, w: number): LonLat => offset(a, u[0] * s + v[0] * w, u[1] * s + v[1] * w);
	return {
		polygon: (loop ? line.slice(0, -1) : [...line, at(hi, back), at(lo, back)]).map((p) => [near(p[0]), p[1]]),
		center: at((lo + hi) / 2, loop ? (Math.min(...vs) + back) / 2 : 0),
		bearing: ((Math.atan2(v[0], v[1]) * 180) / Math.PI + 360) % 360,
		width: hi - lo,
		depth: 0.08 * (hi - lo),
	};
}
