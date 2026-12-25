// 鉄塔と電線の形（2026-12-25・Kenji「鉄塔と高圧線は日本の原風景」→ 設計「鉄塔と高圧線の 3D：全国に出す作り」）。依存なし＝焼く側（bake-healpix-osm.mjs）と描く側（buildings.ts）が同じ物を読む。
// 束には鉄塔 1 基 1 点（高さ h・腕の向き az・型 t・電線の本数 n・地面 gnd・張るかの印 wire）と径間 1 本 1 線（両端の h・az・t・gnd と n・voltage）だけ。形はここで組む（木の treeshape.ts と同じ作り）。
// 形は試作（towers3d.mjs）の通り：輪郭の足 4 本＋各面の X の筋＋腕 3 段と碍子＋頂の地線の腕。細い角柱（4 面・蓋なし）の三角形。色の情報は持たない（Kenji 2026-12-25「色の情報は要らない」）。

/** 型：0＝2 回線・縦 3 段（275 kV 以上）・1＝2 回線・小型（154 kV 以下）・2＝1 回線（電線 3 本）・3＝大型 500 kV（まず型 0 を大きくした物） */
export const TOWER_TYPES = 4;
/** 鉄塔の高さの刻み（m） */
export const TOWER_H_STEP = 0.25;
/** 径間のたるみ（径間の長さに対する割合） */
export const WIRE_SAG = 0.035;
/** 電線 1 本の分割の数 */
export const WIRE_SEG = 16;
/** 径間の上限（m）：これより長い径間は張らない（北海道などの鉄塔の抜けで空中に長い線が出ないように） */
export const SPAN_MAX_M = 1200;

interface Shape { w0: number; wW: number; wT: number; zW: number; zTop: number; levels: { z: number; L: number; side: number }[]; earth: number[] }
/** 型ごとの寸法（高さ 1 の割合）。levels＝腕（z・長さ・side＝0 両側／±1 片側）・earth＝地線の腕の先の横位置 */
const SHAPES: Shape[] = [
	{ w0: 0.075, wW: 0.032, wT: 0.022, zW: 0.6, zTop: 0.94, levels: [{ z: 0.64, L: 0.15, side: 0 }, { z: 0.76, L: 0.138, side: 0 }, { z: 0.88, L: 0.126, side: 0 }], earth: [-0.06, 0.06] },
	{ w0: 0.065, wW: 0.028, wT: 0.02, zW: 0.6, zTop: 0.94, levels: [{ z: 0.64, L: 0.115, side: 0 }, { z: 0.76, L: 0.105, side: 0 }, { z: 0.88, L: 0.095, side: 0 }], earth: [-0.05, 0.05] },
	{ w0: 0.06, wW: 0.026, wT: 0.018, zW: 0.6, zTop: 0.94, levels: [{ z: 0.64, L: 0.12, side: 1 }, { z: 0.76, L: 0.12, side: -1 }, { z: 0.88, L: 0.12, side: 1 }], earth: [0] },
	{ w0: 0.085, wW: 0.036, wT: 0.024, zW: 0.6, zTop: 0.94, levels: [{ z: 0.64, L: 0.17, side: 0 }, { z: 0.76, L: 0.157, side: 0 }, { z: 0.88, L: 0.144, side: 0 }], earth: [-0.065, 0.065] },
];
/** 型の番号を 0〜3 に */
export const towerType = (t: number): number => Math.min(TOWER_TYPES - 1, Math.max(0, Math.round(+t || 0)));
/** 電圧（kV）と電線の本数から型を決める（焼く側） */
export function towerTypeOf(kv: number, n: number): number { if (n <= 3) return 2; if (kv >= 500) return 3; if (kv >= 275) return 0; return 1; }
/** 電圧から鉄塔の高さ（m・OSM の height が無い時） */
export function towerHeightOf(kv: number): number { return kv >= 500 ? 80 : kv >= 275 ? 60 : kv >= 154 ? 45 : 30; }

/** 電線を吊る点（高さ 1 の割合・[a＝腕の向き, z]）。phases＝電線の本数（3 か 6）。地線は earthPoints */
export function wirePoints(t: number, n: number): number[][] {
	const S = SHAPES[towerType(t)], out: number[][] = [];
	for (const lv of S.levels) {
		if (lv.side) out.push([lv.side * lv.L, lv.z - 0.05]);
		else for (const s of [-1, 1]) out.push([s * lv.L, lv.z - 0.05]);
	}
	return n > 3 || S.levels.every(l => l.side) ? out : out.filter((_, i) => i % 2 === 1).slice(0, 3);
}
export const earthPoints = (t: number): number[][] => SHAPES[towerType(t)].earth.map(a => [a, 1]);

/** 細い角柱（A→B・太さ s）の 4 面＝8 三角形を out に足す（点は [a, b, z]） */
function beam(out: number[], A: number[], B: number[], s: number): void {
	const d = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], L = Math.hypot(d[0], d[1], d[2]) || 1, t = d.map(c => c / L);
	const a = Math.abs(t[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
	const n1 = [t[1] * a[2] - t[2] * a[1], t[2] * a[0] - t[0] * a[2], t[0] * a[1] - t[1] * a[0]], l1 = Math.hypot(n1[0], n1[1], n1[2]);
	for (let i = 0; i < 3; i++) n1[i] *= s / 2 / l1;
	const n2 = [t[1] * n1[2] - t[2] * n1[1], t[2] * n1[0] - t[0] * n1[2], t[0] * n1[1] - t[1] * n1[0]];
	const c = (P: number[], p: number, q: number): number[] => [P[0] + p * n1[0] + q * n2[0], P[1] + p * n1[1] + q * n2[1], P[2] + p * n1[2] + q * n2[2]];
	const sq = [[1, 1], [-1, 1], [-1, -1], [1, -1]], a4 = sq.map(([p, q]) => c(A, p, q)), b4 = sq.map(([p, q]) => c(B, p, q));
	for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; out.push(...a4[i], ...a4[j], ...b4[j], ...a4[i], ...b4[j], ...b4[i]); }
}
/** 型（高さ 1・向き 0＝腕が東・線が北）の三角形の頂点 [a, b, z] の列 */
export function towerTris(t: number): number[] {
	const S = SHAPES[towerType(t)], o: number[] = [], s = 1 / 160;
	const corner = (w: number, z: number, i: number): number[] => [(i & 1 ? 1 : -1) * w, (i & 2 ? 1 : -1) * w, z];
	for (let i = 0; i < 4; i++) { beam(o, corner(S.w0, 0, i), corner(S.wW, S.zW, i), s * 1.4); beam(o, corner(S.wW, S.zW, i), corner(S.wT, S.zTop, i), s * 1.2); }
	const ring = [[0, 1], [1, 3], [3, 2], [2, 0]];
	for (const [za, zb, wa, wb, n] of [[0, S.zW, S.w0, S.wW, 4], [S.zW, S.zTop, S.wW, S.wT, 3]]) for (let k = 0; k < n; k++) {
		const z1 = za + (zb - za) * k / n, z2 = za + (zb - za) * (k + 1) / n, w1 = wa + (wb - wa) * k / n, w2 = wa + (wb - wa) * (k + 1) / n;
		for (const [i, j] of ring) { beam(o, corner(w1, z1, i), corner(w2, z2, j), s * 0.7); beam(o, corner(w1, z1, j), corner(w2, z2, i), s * 0.7); beam(o, corner(w2, z2, i), corner(w2, z2, j), s * 0.7); }
	}
	for (const lv of S.levels) {
		const a0 = lv.side > 0 ? 0 : -lv.L, a1 = lv.side < 0 ? 0 : lv.L;
		beam(o, [a0, 0, lv.z], [a1, 0, lv.z], s * 1.6);
		for (const sd of lv.side ? [lv.side] : [-1, 1]) beam(o, [sd * lv.L, 0, lv.z], [sd * lv.L, 0, lv.z - 0.05], s * 0.9);   // 碍子
	}
	const e = S.earth; if (e.length > 1) beam(o, [e[0], 0, 1], [e[e.length - 1], 0, 1], s * 1.1);
	beam(o, [0, 0, S.zTop], [0, 0, 1], s * 1.1);   // 頂の地線の腕
	return o;
}
/** 型ごとの三角形（高さ 1・向き 0）と三角形ごとの法線（[nx, ny, nz]・回す前） */
export const TOWER_TPL: number[][] = Array.from({ length: TOWER_TYPES }, (_, t) => towerTris(t));
export const TOWER_NRM: number[][] = TOWER_TPL.map(T => {
	const o: number[] = [];
	for (let a = 0; a + 8 < T.length; a += 9) {
		const ux = T[a + 3] - T[a], uy = T[a + 4] - T[a + 1], uz = T[a + 5] - T[a + 2], wx = T[a + 6] - T[a], wy = T[a + 7] - T[a + 1], wz = T[a + 8] - T[a + 2];
		const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx, l = Math.hypot(nx, ny, nz) || 1;
		o.push(nx / l, ny / l, nz / l);
	}
	return o;
});
/** 鉄塔の頂点の印：7 ＋ 明るさ（0〜1）×0.49。シェーダが 7 以上 7.5 未満で見分け、鉄骨の灰色 1 色で塗る */
export const towerShade = (bright: number): number => 7 + Math.min(1, Math.max(0, bright)) * 0.49;
/** 電線の頂点の印：7.5 ＋ 側（＋1＝0.25）＋ 電線の向き（東から反時計回り・0〜1 周）×0.249。シェーダが画面の画素で幅を広げる（2 つの頂点は同じ位置） */
export const wireShade = (side: number, ang: number): number => 7.5 + (side > 0 ? 0.25 : 0) + ((ang / (Math.PI * 2)) % 1 + 1) % 1 * 0.249;
/** 面の向き（回した後の法線）→ 明るさ（建物と同じ考え：上向きほど明るく・南西の光） */
export function towerBright(nx: number, ny: number, nz: number): number {
	const hh = Math.hypot(nx, ny);
	return 0.78 + 0.22 * Math.abs(nz) + (hh > 1e-6 ? 0.1 * Math.abs(-(nx + ny) * Math.SQRT1_2 / hh) : 0) - 0.05;
}
/** 1 基の頂点の数 */
export const towerVertCount = (t: number): number => TOWER_TPL[towerType(t)].length / 3;
