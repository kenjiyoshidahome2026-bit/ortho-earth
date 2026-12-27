// 鉄塔と電線の形（2026-12-25・Kenji「鉄塔と高圧線は日本の原風景」→ 設計「鉄塔と高圧線の 3D：全国に出す作り」）。依存なし＝焼く側（bake-healpix-osm.mjs）と描く側（buildings.ts）が同じ物を読む。
// 束には鉄塔 1 基 1 点（高さ h・腕の向き az・型 t・電線の本数 n・地面 gnd・張るかの印 wire）と径間 1 本 1 線（両端の h・az・t・gnd と n・voltage）だけ。形はここで組む（木の treeshape.ts と同じ作り）。
import type { BuildingsGeom } from "./scene.ts";
// 形は試作（towers3d.mjs）の通り：輪郭の足 4 本＋各面の X の筋＋腕 3 段と碍子＋頂の地線の腕。細い角柱（4 面・蓋なし）の三角形。色の情報は持たない（Kenji 2026-12-25「色の情報は要らない」）。

/** 型：0＝2 回線・縦 3 段（275 kV 以上）・1＝2 回線・小型（154 kV 以下）・2＝1 回線（電線 3 本）・3＝大型 500 kV（まず型 0 を大きくした物） */
export const TOWER_TYPES = 4;
/** 鉄塔の高さの刻み（m） */
export const TOWER_H_STEP = 0.25;
/** 径間のたるみ（径間の長さに対する割合） */
export const WIRE_SAG = 0.035;
/** 径間のたるみ（割合）：束の径間の s（千分率・焼く側が「地面に潜らない」ように決めた値・2026-12-26）。無ければ WIRE_SAG */
export const sagOf = (s: unknown): number => typeof s === "number" && s >= 0 && s < 1000 ? s / 1000 : WIRE_SAG;
/** 径間の 2 語目：下 16 ビット＝電線の本数・上 16 ビット＝たるみの千分率＋1（0＝WIRE_SAG） */
export const packSpanWord = (n: number, s: unknown): number => ((Math.min(65535, Math.max(1, Math.round(n))) | (typeof s === "number" && s >= 0 && s < 1000 ? (Math.round(s) + 1) << 16 : 0)) >>> 0);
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
/** 鉄塔の足元と腕の大きさ（高さ 1 の割合）：base＝足の間の半分・arm＝いちばん長い腕の先まで・low＝いちばん下の腕の碍子の下端 */
export function towerExtent(t: number): { base: number; arm: number; low: number } { const S = SHAPES[towerType(t)]; return { base: S.w0, arm: Math.max(...S.levels.map(l => l.L)), low: Math.min(...S.levels.map(l => l.z)) - 0.05 }; }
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

// ── GPU で広げる（2026-12-25 Kenji「GPU使うべき」・木の treeshape.ts の treeExpandWgsl と同じ道）──
// worker は鉄塔 1 基 POWER_TW 語（12 B）・径間 1 本 POWER_SW 語（8 B）を詰めるだけ（buildings.ts の packPower）。届いた時に GPU が 1 回だけ建物の頂点（20 B）へ広げる。
// 鉄塔＝型ごとに TOWER_MAXV 頂点（少ない型は余りを潰れた三角形で埋める）・径間＝POWER_PAIRS 本 × WIRE_SEG 分割 × 6 頂点（張らない分は潰れた三角形）。
/** 鉄塔 1 基の語：[タイルの中の座標（quantTileLocal）, 高さ÷TOWER_H_STEP（10 bit）| 型（2 bit）<<10 | 腕の向き（東から反時計回り・1 周を 65536）<<16, 焼いた足元（f32＝標高 m＋HAB_BIAS・0＝無し）] */
export const POWER_TW = 3;
/** 径間 1 本の語：[端 A の鉄塔の番号 | 端 B の番号 <<16, 電線の本数（n）] */
export const POWER_SW = 2;
/** 1 基の頂点の数の上限（型の中で一番多い物） */
export const TOWER_MAXV = Math.max(...TOWER_TPL.map(T => T.length / 3));
/** 1 径間の電線の上限（電線 6＋地線 2） */
export const POWER_PAIRS = 8;
export const SPAN_V = POWER_PAIRS * WIRE_SEG * 6;
/** GPU で広げた頂点の数（描く鉄塔 nT 基・径間 nS 本） */
export const powerVertCount = (nT: number, nS: number): number => nT * TOWER_MAXV + nS * SPAN_V;
/** 型の頂点（vec4：x, y, z, 0）と三角形の法線（vec4：nx, ny, nz, 0）を交互に・型ごとに TOWER_MAXV 頂点（GPU のバッファへ 1 回だけ） */
export function towerTplData(): Float32Array {
	const o = new Float32Array(TOWER_TYPES * TOWER_MAXV * 8);
	for (let t = 0; t < TOWER_TYPES; t++) {
		const T = TOWER_TPL[t], N = TOWER_NRM[t];
		for (let v = 0; v < T.length / 3; v++) { const b = (t * TOWER_MAXV + v) * 8, k = Math.floor(v / 3) * 3; o[b] = T[v * 3]; o[b + 1] = T[v * 3 + 1]; o[b + 2] = T[v * 3 + 2]; o[b + 4] = N[k]; o[b + 5] = N[k + 1]; o[b + 6] = N[k + 2]; }
	}
	return o;
}
/** 吊る点の表：[型 × (n≤3, n>3)] の電線（最大 6）と、型ごとの地線（最大 2） */
const WIRE_TAB = Array.from({ length: TOWER_TYPES * 2 }, (_, i) => wirePoints(i >> 1, i & 1 ? 6 : 3));
const EARTH_TAB = Array.from({ length: TOWER_TYPES }, (_, t) => earthPoints(t));
const wireTab = (t: number, n: number): number[][] => WIRE_TAB[t * 2 + (n > 3 ? 1 : 0)];
/** 鉄塔の語を読む */
export function towerWord(w: Uint32Array, wf: Float32Array, i: number): { q: number; H: number; t: number; az: number; g: number } {
	const w1 = w[i * POWER_TW + 1], g = wf[i * POWER_TW + 2];
	return { q: w[i * POWER_TW], H: (w1 & 1023) * TOWER_H_STEP, t: (w1 >> 10) & 3, az: (w1 >>> 16) / 65536 * Math.PI * 2, g: g > 1 ? g : 0 };
}
export function packTowerWord(w: Uint32Array, wf: Float32Array, i: number, q: number, H: number, t: number, az: number, g: number): void {
	w[i * POWER_TW] = q;
	w[i * POWER_TW + 1] = (Math.min(1023, Math.max(1, Math.round(H / TOWER_H_STEP))) | (towerType(t) << 10) | ((Math.round((((az / (Math.PI * 2)) % 1 + 1) % 1) * 65536) & 65535) << 16)) >>> 0;
	wf[i * POWER_TW + 2] = g > 1 ? g : 0;
}
const qx = (q: number): number => (q & 0xffff) / 16384 - 1, qy = (q: number): number => (q >>> 16) / 16384 - 1;
/** 一つの径間の電線の組（吊る点 [横, 高さ] の A 側・B 側）＝buildings.ts の三角形の経路と同じ決め方 */
function wirePairs(ta: number, tb: number, n: number, flip: boolean): number[][][] {
	const wa = wireTab(ta, n), wb = wireTab(tb, n), ea = EARTH_TAB[ta], eb = EARTH_TAB[tb], pairs: number[][][] = [];
	for (let k = 0; k < Math.min(wa.length, wb.length); k++) pairs.push([wa[k], wb[flip && (k ^ 1) < wb.length && wa.length === 6 ? k ^ 1 : k]]);
	for (let k = 0; k < Math.min(ea.length, eb.length); k++) pairs.push([ea[k], eb[flip ? eb.length - 1 - k : k]]);
	return pairs;
}
/** 詰めた鉄塔と径間（BuildingsGeom.power）を三角形の頂点へ（GPU で広げられない描き手＝WebGL・CPU で結合する経路の分・試験の物差し）。GPU と同じ式・潰れた三角形は書かない。power は外す */
export function expandPower(g: BuildingsGeom): BuildingsGeom {
	const PW = g.power; if (!PW || !g.ctl) return g;
	const { w, s, nT, j } = PW, wf = new Float32Array(w.buffer, w.byteOffset, w.length), nS = s.length / POWER_SW, ez = j[4];
	const det = j[0] * j[3] - j[1] * j[2], m00 = j[3] / det, m01 = -j[1] / det, m10 = -j[2] / det, m11 = j[0] / det;   // タイルの中の座標の差 → m
	const P: number[] = [], S: number[] = [], A: number[] = [], B: number[] = [];
	const put = (u: number, v: number, z: number, sh: number, q: number, gb: number): void => { P.push(u, v, z); S.push(sh); A.push(qx(q), qy(q)); B.push(gb); };
	for (let i = 0; i < nT; i++) {
		const o = towerWord(w, wf, i), T = TOWER_TPL[o.t], N = TOWER_NRM[o.t], ca = Math.cos(o.az), sa = Math.sin(o.az), cx = qx(o.q), cy = qy(o.q);
		for (let v = 0; v < T.length / 3; v++) {
			const k = Math.floor(v / 3) * 3, nx = N[k] * ca - N[k + 1] * sa, ny = N[k] * sa + N[k + 1] * ca;
			const e = (T[v * 3] * ca - T[v * 3 + 1] * sa) * o.H, n = (T[v * 3] * sa + T[v * 3 + 1] * ca) * o.H;
			put(cx + j[0] * e + j[1] * n, cy + j[2] * e + j[3] * n, T[v * 3 + 2] * o.H * ez, towerShade(towerBright(nx, ny, N[k + 2])), o.q, o.g);
		}
	}
	for (let i = 0; i < nS; i++) {
		const a = towerWord(w, wf, s[i * POWER_SW] & 0xffff), b = towerWord(w, wf, s[i * POWER_SW] >>> 16), n = s[i * POWER_SW + 1] & 0xffff, sq = s[i * POWER_SW + 1] >>> 16;
		const ax = qx(a.q), ay = qy(a.q), dx = qx(b.q) - ax, dy = qy(b.q) - ay, DE = m00 * dx + m01 * dy, DN = m10 * dx + m11 * dy, span = Math.hypot(DE, DN);
		if (!(span > 1)) continue;
		const dz = a.g && b.g ? b.g - a.g : 0, sag = (sq ? (sq - 1) / 1000 : WIRE_SAG) * span, ua = [Math.cos(a.az), Math.sin(a.az)], ub = [Math.cos(b.az), Math.sin(b.az)];
		for (const [pa, pb] of wirePairs(a.t, b.t, n, ua[0] * ub[0] + ua[1] * ub[1] < 0)) {
			const e0 = ua[0] * pa[0] * a.H, n0 = ua[1] * pa[0] * a.H, z0 = pa[1] * a.H, e1 = DE + ub[0] * pb[0] * b.H, n1 = DN + ub[1] * pb[0] * b.H, z1 = pb[1] * b.H;
			const ang = Math.atan2(n1 - n0, e1 - e0), sm = wireShade(-1, ang), sp = wireShade(1, ang);
			const at = (k: number): number[] => { const t = k / WIRE_SEG, e = e0 + (e1 - e0) * t, nn = n0 + (n1 - n0) * t; return [ax + j[0] * e + j[1] * nn, ay + j[2] * e + j[3] * nn, (z0 + (z1 - z0) * t - 4 * sag * t * (1 - t)) * ez, t]; };   // 高さは足元どうしを結ぶ直線から（足元は頂点ごと＝真上の平面図で高さを 0 にできる・2026-12-26）
			for (let k = 0; k < WIRE_SEG; k++) {
				const p = at(k), c = at(k + 1);
				for (const [q, sh] of [[p, sm], [c, sm], [c, sp], [p, sm], [c, sp], [p, sp]] as [number[], number][]) put(q[0], q[1], q[2], sh, a.q, a.g ? a.g + dz * q[3] : 0);
			}
		}
	}
	const n0 = g.shade.length, add = S.length, pos = new Float32Array((n0 + add) * 3), shade = new Float32Array(n0 + add), anchor = new Float32Array((n0 + add) * 2);
	const gnd = B.some(x => x > 1), base = g.base || gnd ? new Float32Array(n0 + add) : null;
	pos.set(g.pos.subarray(0, n0 * 3)); shade.set(g.shade.subarray(0, n0)); anchor.set(g.anchor.subarray(0, n0 * 2)); if (base && g.base) base.set(g.base.subarray(0, n0));
	pos.set(P, n0 * 3); shade.set(S, n0); anchor.set(A, n0 * 2); if (base) base.set(B, n0);
	const { power: _p, ...rest } = g;
	return base ? { ...rest, pos, shade, anchor, base } : { ...rest, pos, shade, anchor };
}
/** 届いた時に GPU で 1 回だけ鉄塔と電線を建物の頂点（20 B＝[タイルの中の座標 u16×2, 高さ, 陰影, 基準点 u16×2, 焼いた足元]）へ広げる計算（renderer.ts の powerExpand）。expandPower と同じ式。
 *  P.p＝[描く鉄塔の数, 径間の数, 頂点の数, 0]・P.j＝(m → タイルの中の座標の差) の 2×2・P.z.x＝m → 高さの単位。TPL＝towerTplData() */
export function powerExpandWgsl(): string {
	const f = (x: number): string => { const s = (Math.round(x * 1e6) / 1e6).toString(); return s.includes(".") || s.includes("e") ? s : s + ".0"; };
	const v2 = (p: number[] | undefined): string => p ? `vec2f(${f(p[0])}, ${f(p[1])})` : "vec2f(0.0, 0.0)";
	const ww: string[] = [], wn: number[] = [], ew: string[] = [], en: number[] = [];
	for (let i = 0; i < TOWER_TYPES * 2; i++) { const L = WIRE_TAB[i]; wn.push(L.length); for (let k = 0; k < 6; k++) ww.push(v2(L[k])); }
	for (let t = 0; t < TOWER_TYPES; t++) { const L = EARTH_TAB[t]; en.push(L.length); for (let k = 0; k < 2; k++) ew.push(v2(L[k])); }
	const tc = TOWER_TPL.map(T => `${T.length / 3}u`).join(", ");
	return `struct PP { p: vec4u, j: vec4f, z: vec4f };
@group(0) @binding(0) var<uniform> P: PP;
@group(0) @binding(1) var<storage, read> TW: array<u32>;
@group(0) @binding(2) var<storage, read> SW: array<u32>;
@group(0) @binding(3) var<storage, read> TPL: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> OUT: array<u32>;
var<private> TC: array<u32, ${TOWER_TYPES}> = array<u32, ${TOWER_TYPES}>(${tc});
var<private> WW: array<vec2f, ${ww.length}> = array<vec2f, ${ww.length}>(${ww.join(", ")});
var<private> WN: array<u32, ${wn.length}> = array<u32, ${wn.length}>(${wn.map(x => x + "u").join(", ")});
var<private> EW: array<vec2f, ${ew.length}> = array<vec2f, ${ew.length}>(${ew.join(", ")});
var<private> EN: array<u32, ${en.length}> = array<u32, ${en.length}>(${en.map(x => x + "u").join(", ")});
fn q16(x: f32) -> u32 { return u32(clamp(round((x + 1.0) * 16384.0), 0.0, 65535.0)); }
fn qxy(q: u32) -> vec2f { return vec2f(f32(q & 0xffffu), f32(q >> 16u)) * (1.0 / 16384.0) - 1.0; }
fn put(o: u32, u: vec2f, z: f32, sh: f32, q: u32, g: f32) {
	OUT[o] = q16(u.x) | (q16(u.y) << 16u); OUT[o + 1u] = bitcast<u32>(z); OUT[o + 2u] = bitcast<u32>(sh); OUT[o + 3u] = q; OUT[o + 4u] = bitcast<u32>(g);
}
struct Tw { q: u32, c: vec2f, H: f32, t: u32, az: f32, g: f32 };
fn tower(i: u32) -> Tw {
	let w1 = TW[i * ${POWER_TW}u + 1u]; let g = bitcast<f32>(TW[i * ${POWER_TW}u + 2u]);
	return Tw(TW[i * ${POWER_TW}u], qxy(TW[i * ${POWER_TW}u]), f32(w1 & 1023u) * ${f(TOWER_H_STEP)}, (w1 >> 10u) & 3u, f32(w1 >> 16u) * (6.283185307 / 65536.0), select(0.0, g, g > 1.0));
}
@compute @workgroup_size(64) fn cs(@builtin(global_invocation_id) gid: vec3u) {
	let i = gid.x + gid.y * 4194240u; if (i >= P.p.z) { return; }
	let o = i * 5u; let J = P.j; let ez = P.z.x;
	if (i < P.p.x * ${TOWER_MAXV}u) {   // 鉄塔：型を高さで伸ばし腕の向きで回す（towerBright・towerShade と同じ）
		let a = tower(i / ${TOWER_MAXV}u); let v = i % ${TOWER_MAXV}u;
		if (v >= TC[a.t]) { put(o, a.c, 0.0, 7.0, a.q, a.g); return; }   // 余り＝潰れた三角形
		let p = TPL[(a.t * ${TOWER_MAXV}u + v) * 2u]; let nm = TPL[(a.t * ${TOWER_MAXV}u + v) * 2u + 1u];
		let ca = cos(a.az); let sa = sin(a.az);
		let e = (p.x * ca - p.y * sa) * a.H; let n = (p.x * sa + p.y * ca) * a.H;
		let nx = nm.x * ca - nm.y * sa; let ny = nm.x * sa + nm.y * ca; let hh = length(vec2f(nx, ny));
		let br = 0.78 + 0.22 * abs(nm.z) + select(0.0, 0.1 * abs(-(nx + ny) * 0.70710678 / hh), hh > 1e-6) - 0.05;
		put(o, a.c + vec2f(J.x * e + J.y * n, J.z * e + J.w * n), p.z * a.H * ez, 7.0 + clamp(br, 0.0, 1.0) * 0.49, a.q, a.g);
		return;
	}
	// wire: a ${WIRE_SEG}-segment ribbon on a parabola (sag ${WIRE_SAG}) between the cross-arm tips of the span's two end towers (each vertex pair shares a position; side and direction go to the shade)
	let k = i - P.p.x * ${TOWER_MAXV}u; let si = k / ${SPAN_V}u; let v = k % ${SPAN_V}u;
	let s0 = SW[si * ${POWER_SW}u]; let s1 = SW[si * ${POWER_SW}u + 1u]; let nc = s1 & 0xffffu; let sq = s1 >> 16u;
	let A = tower(s0 & 0xffffu); let B = tower(s0 >> 16u);
	let det = J.x * J.w - J.y * J.z; let d = B.c - A.c;
	let DE = (J.w * d.x - J.y * d.y) / det; let DN = (-J.z * d.x + J.x * d.y) / det; let span = length(vec2f(DE, DN));
	let ua = vec2f(cos(A.az), sin(A.az)); let ub = vec2f(cos(B.az), sin(B.az)); let flip = dot(ua, ub) < 0.0;
	let md = select(0u, 1u, nc > 3u); let nwa = WN[A.t * 2u + md]; let nwb = WN[B.t * 2u + md]; let npw = min(nwa, nwb); let npe = min(EN[A.t], EN[B.t]);
	let pr = v / ${WIRE_SEG * 6}u; let sg = (v % ${WIRE_SEG * 6}u) / 6u; let cr = v % 6u;
	if (span <= 1.0 || pr >= npw + npe) { put(o, A.c, 0.0, 7.5, A.q, A.g); return; }
	var pa: vec2f; var pb: vec2f;
	if (pr < npw) { pa = WW[(A.t * 2u + md) * 6u + pr]; let kb = select(pr, pr ^ 1u, flip && (pr ^ 1u) < nwb && nwa == 6u); pb = WW[(B.t * 2u + md) * 6u + kb]; }
	else { let ke = pr - npw; pa = EW[A.t * 2u + ke]; pb = EW[B.t * 2u + select(ke, EN[B.t] - 1u - ke, flip)]; }
	let dz = select(0.0, B.g - A.g, A.g > 0.0 && B.g > 0.0); let sag = select(${f(WIRE_SAG)}, (f32(sq) - 1.0) / 1000.0, sq > 0u) * span;
	let e0 = ua.x * pa.x * A.H; let n0 = ua.y * pa.x * A.H; let z0 = pa.y * A.H;
	let e1 = DE + ub.x * pb.x * B.H; let n1 = DN + ub.y * pb.x * B.H; let z1 = pb.y * B.H;
	let sm = 7.5 + fract(atan2(n1 - n0, e1 - e0) / 6.283185307) * 0.249;
	let kk = sg + select(0u, 1u, cr == 1u || cr == 2u || cr == 4u);
	let sh = select(sm, sm + 0.25, cr == 2u || cr == 4u || cr == 5u);
	let t = f32(kk) / ${f(WIRE_SEG)}; let e = e0 + (e1 - e0) * t; let n = n0 + (n1 - n0) * t;
	put(o, A.c + vec2f(J.x * e + J.y * n, J.z * e + J.w * n), (z0 + (z1 - z0) * t - 4.0 * sag * t * (1.0 - t)) * ez, sh, A.q, select(0.0, A.g + dz * t, A.g > 0.0));
}
`;
}
