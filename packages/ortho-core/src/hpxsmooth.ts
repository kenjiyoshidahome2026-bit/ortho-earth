// 寄った時のカーブの角を丸める（2026-12-12・Kenji「Z=20でギザギザになりますよね」）。
// 元データの点がまばらな道・川は z17 から先で折れ線の角が見える。最も細かい段のタイル（z15〜z20 で引き伸ばして描く）だけ、組む前に角を切る（Chaikin を 2 回）。
// 束の大きさは変わらない（読み手の中で点を足す）。タイルの縁の上・外の点は動かさない＝隣のタイルとの継ぎ目が開かない。ほぼまっすぐな角（3° 未満）は切らない＝点を無駄に増やさない。
import type { DecodedTile } from "./tileformat.ts";

const COS_STRAIGHT = Math.cos(3 * Math.PI / 180);
export const SMOOTH_LAYERS: readonly string[] = ["roads", "roads2d", "water", "landuse", "earth"];   // 川・緑地・海岸（Kenji「ギザギザは川とか緑地等のデータです」）

/** 1 本の点列（閉じた輪なら最初と最後が同じ点）の角を 1 回切る。fixed(x, y)＝動かさない点 */
function cut(c: ArrayLike<number>, s: number, e: number, closed: boolean, fixed: (x: number, y: number) => boolean, out: number[]): void {
	const n = (e - s) / 2, m = closed ? n - 1 : n;   // 閉じた輪は最後の点（＝最初の点）を除いて回す
	if (m < 3 && !(closed && m >= 3)) { for (let i = s; i < e; i++) out.push(c[i]); return; }
	const X = (i: number): number => c[s + 2 * (((i % m) + m) % m)], Y = (i: number): number => c[s + 2 * (((i % m) + m) % m) + 1];
	const start = out.length;
	for (let i = 0; i < m; i++) {
		const x = X(i), y = Y(i);
		if (!closed && (i === 0 || i === m - 1)) { out.push(x, y); continue; }   // 線の両端はそのまま
		if (fixed(x, y)) { out.push(x, y); continue; }
		const ax = X(i - 1) - x, ay = Y(i - 1) - y, bx = X(i + 1) - x, by = Y(i + 1) - y, la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
		if (la === 0 || lb === 0 || -(ax * bx + ay * by) / (la * lb) > COS_STRAIGHT) { out.push(x, y); continue; }
		out.push(x + ax * 0.25, y + ay * 0.25, x + bx * 0.25, y + by * 0.25);   // 角を切る＝両隣の辺の 1/4 の所の 2 点で置き換える
	}
	if (closed) out.push(out[start], out[start + 1]);
}

/** タイルの道・水の線と面の角を丸める（passes 回）。座標はタイルの枠（0..extent）。メッシュの面は触らない */
export function smoothTile<T extends DecodedTile>(tile: T, layers: readonly string[] = SMOOTH_LAYERS, passes = 2): T {
	for (const name of layers) {
		const L = tile[name]; if (!L) continue;
		// 座標は整数＝extent 4096 の N12 で 1 目 0.4 m（z20 で 2〜3 px）。切った点が目に丸められて角がガタつかないよう、層の目を SCALE 倍に細かくしてから切る
		const SCALE = 8, E0 = L.extent;
		for (const f of L.features) { const g = f.geom; if (g) for (let i = 0; i < g.coords.length; i++) g.coords[i] *= SCALE; }
		L.extent = E0 * SCALE;
		// 交差点（2 本以上の線が同じ点を通る）と、隣り合う面の境の点は動かさない＝切ると交差点で線が離れ、面と面の間に隙間ができる
		const seen = new Set<number>(), shared = new Set<number>(), key = (x: number, y: number): number => x * 1048576 + y;
		for (const f of L.features) if ((f.type === "LineString" || f.type === "Polygon") && f.geom && !f.geom.mesh) { const c = f.geom.coords, own = new Set<number>(); for (let i = 0; i < c.length; i += 2) own.add(key(c[i], c[i + 1])); for (const k of own) (seen.has(k) ? shared : seen).add(k); }
		const E = L.extent, eps = SCALE * 0.5, fixed = (x: number, y: number): boolean => x <= eps || y <= eps || x >= E - eps || y >= E - eps || shared.has(key(x, y));
		for (const f of L.features) {
			const g = f.geom; if (!g || g.mesh || (f.type !== "LineString" && f.type !== "Polygon")) continue;
			const closed = f.type === "Polygon";
			let c: ArrayLike<number> = g.coords, ends: ArrayLike<number> = g.ends;
			for (let p = 0; p < passes; p++) {
				const out: number[] = [], ne: number[] = [];
				let s = 0;
				for (let k = 0; k < ends.length; k++) { cut(c, s, ends[k], closed, fixed, out); ne.push(out.length); s = ends[k]; }
				c = out; ends = ne;
			}
			g.coords = Int32Array.from(c, Math.round); g.ends = Array.from(ends);
			g.prog = undefined;   // 線の進み（geojson の line-gradient）は点が変わると合わない
		}
	}
	return tile;
}
