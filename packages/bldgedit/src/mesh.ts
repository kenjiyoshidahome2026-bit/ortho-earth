// 編集する 1 棟の形：頂点（東・北 m＝タイルの中心から、z m＝棟の足元から）と三角形。どの操作も元を書き換えず新しい形を返す（取り消しは前の形へ戻すだけ）。
import polygonClipping from "polygon-clipping";
import type { MultiPolygon, Polygon } from "polygon-clipping";
import { orientOutward } from "@ortho-earth/core/mesh-orient";

/** p＝[e, n, z, …]・t＝三角形の頂点の番号・ground＝足元の海抜（m） */
export interface EditMesh { p: number[]; t: number[]; ground: number }
/** 輪の列（1 つ目が外周・あとは穴・閉じない）。点は [東, 北] m */
export type Rings = [number, number][][];

const EPS = 1e-9;
export const cloneMesh = (m: EditMesh): EditMesh => ({ p: m.p.slice(), t: m.t.slice(), ground: m.ground });

/** 同じ位置（step m）の頂点を 1 つにし、つぶれた三角形と使わない頂点を捨てる */
export function weldMesh(m: EditMesh, step = 1e-3): EditMesh {
	const key = new Map<string, number>(), p: number[] = [], t: number[] = [], q = (v: number): number => Math.round(v / step);
	const id = (i: number): number => { const a = 3 * i, k = `${q(m.p[a])},${q(m.p[a + 1])},${q(m.p[a + 2])}`; let j = key.get(k); if (j === undefined) { key.set(k, j = p.length / 3); p.push(m.p[a], m.p[a + 1], m.p[a + 2]); } return j; };
	for (let i = 0; i < m.t.length; i += 3) { const a = id(m.t[i]), b = id(m.t[i + 1]), c = id(m.t[i + 2]); if (a !== b && b !== c && c !== a) t.push(a, b, c); }
	return { p, t, ground: m.ground };
}

/** 巻きを外向きにそろえる（元の番号のまま・その場で） */
export function orientMesh(m: EditMesh): EditMesh {
	const n = m.p.length / 3; if (!n) return m;
	const c = [0, 0, 0]; for (let i = 0; i < m.p.length; i++) c[i % 3] += m.p[i] / n;
	orientOutward(m.p.map((v, i) => v - c[i % 3]), m.t);
	return m;
}

/** 三角形の法線（長さ＝面積の 2 倍） */
export function triNormal(m: Pick<EditMesh, "p" | "t">, tri: number): [number, number, number] {
	const { p, t } = m, a = 3 * t[3 * tri], b = 3 * t[3 * tri + 1], c = 3 * t[3 * tri + 2];
	const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
	return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
}
const unit = (n: [number, number, number]): [number, number, number] => { const l = Math.hypot(...n) || 1; return [n[0] / l, n[1] / l, n[2] / l]; };

/** 辺（小さい番号, 大きい番号）→ それを持つ三角形 */
function edgeMap(t: readonly number[]): Map<string, number[]> {
	const e = new Map<string, number[]>();
	for (let i = 0; i < t.length; i++) { const a = t[i], b = t[i % 3 === 2 ? i - 2 : i + 1], k = a < b ? `${a},${b}` : `${b},${a}`, l = e.get(k), tri = (i / 3) | 0; if (l) l.push(tri); else e.set(k, [tri]); }
	return e;
}

/** 三角形 tri とひと続きの、同じ平面の三角形の番号（溶接した形に使う） */
export function faceRegion(m: EditMesh, tri: number, tolM = 0.03, cosTol = 0.999): number[] {
	const e = edgeMap(m.t), n0 = unit(triNormal(m, tri)), o = 3 * m.t[3 * tri], d0 = n0[0] * m.p[o] + n0[1] * m.p[o + 1] + n0[2] * m.p[o + 2];
	const flat = (k: number): boolean => { for (let i = 0; i < 3; i++) { const v = 3 * m.t[3 * k + i]; if (Math.abs(n0[0] * m.p[v] + n0[1] * m.p[v + 1] + n0[2] * m.p[v + 2] - d0) > tolM) return false; } const n = triNormal(m, k); return Math.hypot(...n) < 0.02 || Math.abs(unit(n)[0] * n0[0] + unit(n)[1] * n0[1] + unit(n)[2] * n0[2]) >= cosTol; };
	const seen = new Set([tri]), todo = [tri];
	while (todo.length) { const k = todo.pop()!; for (let i = 0; i < 3; i++) { const a = m.t[3 * k + i], b = m.t[3 * k + (i + 1) % 3]; for (const w of e.get(a < b ? `${a},${b}` : `${b},${a}`) ?? []) if (!seen.has(w) && flat(w)) { seen.add(w); todo.push(w); } } }
	return [...seen];
}

/** 屋根の面（寝ている面）を dz だけ上げ下げする。まわりの壁は伸び縮みし、隣の屋根との境には縦の面ができる */
export function moveFace(m0: EditMesh, tri: number, dz: number): EditMesh {
	const m = cloneMesh(m0), region = new Set(faceRegion(m, tri)), e = edgeMap(m.t), up = new Map<number, number>();
	if (Math.abs(unit(triNormal(m, tri))[2]) < 0.05) return m;   // 壁は対象外
	const lift = (v: number): number => { let w = up.get(v); if (w === undefined) { up.set(v, w = m.p.length / 3); m.p.push(m.p[3 * v], m.p[3 * v + 1], m.p[3 * v + 2] + dz); } return w; };
	const quads: number[] = [], walls = new Set<number>();
	for (const k of region) for (let i = 0; i < 3; i++) {
		const a = m0.t[3 * k + i], b = m0.t[3 * k + (i + 1) % 3], mates = (e.get(a < b ? `${a},${b}` : `${b},${a}`) ?? []).filter(w => !region.has(w));
		if ((e.get(a < b ? `${a},${b}` : `${b},${a}`) ?? []).filter(w => region.has(w)).length > 1) continue;   // 面の内側の辺
		const wall = mates.filter(w => Math.abs(unit(triNormal(m0, w))[2]) < 0.05);
		if (wall.length && wall.length === mates.length) for (const w of wall) for (const r of faceRegion(m0, w)) walls.add(r);
		else quads.push(a, b);
	}
	const inRegion = new Set<number>(); for (const k of region) for (let i = 0; i < 3; i++) inRegion.add(m0.t[3 * k + i]);
	for (const k of region) for (let i = 0; i < 3; i++) m.t[3 * k + i] = lift(m0.t[3 * k + i]);
	for (const w of walls) for (let i = 0; i < 3; i++) { const v = m0.t[3 * w + i]; if (inRegion.has(v)) m.t[3 * w + i] = lift(v); }
	for (let i = 0; i < quads.length; i += 2) { const a = quads[i], b = quads[i + 1]; m.t.push(a, b, lift(b), a, lift(b), lift(a)); }
	return orientMesh(weldMesh(m));
}

/** 頂点 v と同じ位置の頂点を動かす。横へ動かす時は、真上・真下の頂点も一緒に動かす（壁を縦のまま保つ） */
export function moveVertex(m0: EditMesh, v: number, de: number, dn: number, dz: number): EditMesh {
	const m = cloneMesh(m0), x = m0.p[3 * v], y = m0.p[3 * v + 1], z = m0.p[3 * v + 2];
	for (let i = 0; i < m.p.length; i += 3) {
		if (Math.hypot(m0.p[i] - x, m0.p[i + 1] - y) > 0.15) continue;   // 縦の線（タイルの格子の丸めぶんの幅）
		m.p[i] += de; m.p[i + 1] += dn; if (Math.abs(m0.p[i + 2] - z) < 0.05) m.p[i + 2] += dz;
	}
	return m;
}

/** 全体の高さを h にする。屋根の形は保ち、壁を伸ばす */
export function setHeight(m0: EditMesh, h: number): EditMesh {
	const m = cloneMesh(m0), [lo, hi] = zRange(m0), d = h - (hi - lo), base = lo + Math.min(1, (hi - lo) * 0.3);
	let eave = Infinity; for (let i = 2; i < m0.p.length; i += 3) if (m0.p[i] > base) eave = Math.min(eave, m0.p[i]);
	if (h <= 0) return m;
	if (eave + d > base) { for (let i = 2; i < m.p.length; i += 3) if (m0.p[i] > base) m.p[i] += d; }
	else for (let i = 2; i < m.p.length; i += 3) m.p[i] = lo + (m0.p[i] - lo) * h / (hi - lo);   // 低くしすぎる時は全体を縮める
	return m;
}
export function zRange(m: Pick<EditMesh, "p">): [number, number] { let lo = Infinity, hi = -Infinity; for (let i = 2; i < m.p.length; i += 3) { lo = Math.min(lo, m.p[i]); hi = Math.max(hi, m.p[i]); } return [lo, hi]; }

/** 横へ動かし、中心のまわりに回す（度・左回り） */
export function placeMesh(m0: EditMesh, de: number, dn: number, deg = 0, about?: readonly [number, number]): EditMesh {
	const m = cloneMesh(m0), n = m.p.length / 3, c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180); let x = 0, y = 0;
	for (let i = 0; i < m.p.length; i += 3) { x += m.p[i] / n; y += m.p[i + 1] / n; } if (about) [x, y] = about;
	for (let i = 0; i < m.p.length; i += 3) { const u = m0.p[i] - x, v = m0.p[i + 1] - y; m.p[i] = x + u * c - v * s + de; m.p[i + 1] = y + u * s + v * c + dn; }
	return m;
}

/** 2 つの形を 1 棟にまとめる（b の足元が違えば a の足元に合わせて z をずらす） */
export function joinMesh(a: EditMesh, b: EditMesh): EditMesh {
	const o = a.p.length / 3, dz = b.ground - a.ground;
	return { p: [...a.p, ...b.p.map((v, i) => i % 3 === 2 ? v + dz : v)], t: [...a.t, ...b.t.map(v => v + o)], ground: a.ground };
}

/** 輪の向きの付いた面積（左回り＝正） */
export const ringArea = (r: readonly [number, number][]): number => { let s = 0; for (let i = 0; i < r.length; i++) { const a = r[i], b = r[(i + 1) % r.length]; s += a[0] * b[1] - b[0] * a[1]; } return s / 2; };

/** 輪の余分な点（近すぎる点・まっすぐな線の途中の点）を外す */
export function cleanRing(r: readonly [number, number][], tol = 0.05): [number, number][] {
	let a = r.filter((q, i) => { const w = r[(i + r.length - 1) % r.length]; return Math.hypot(q[0] - w[0], q[1] - w[1]) > tol; }).map(q => [q[0], q[1]] as [number, number]);
	for (let again = true; again && a.length > 3;) {
		again = false;
		for (let i = 0; i < a.length && a.length > 3; i++) {
			const u = a[(i + a.length - 1) % a.length], v = a[i], w = a[(i + 1) % a.length], l = Math.hypot(w[0] - u[0], w[1] - u[1]);
			if (l > EPS && Math.abs((v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0])) / l < tol) { a = a.filter((_, k) => k !== i); again = true; i--; }
		}
	}
	return a;
}

/** 立体の足形＝真上から見た屋根の面を合わせた形。離れた塊が複数あればそれぞれ。外周は左回り・穴は右回り */
export function outlineOf(m: EditMesh): Rings[] {
	for (const grid of [0.02, 0.1, 0.25]) try { return outlineAt(m, grid); } catch { /* 細かすぎる切れ端で合わせられない形は、格子を粗くしてもう一度 */ }
	return [];
}
function outlineAt(m: EditMesh, grid: number, extra: readonly (readonly [number, number][])[] = []): Rings[] {
	const [lo, hi] = zRange(m), base = lo + Math.min(1, (hi - lo) * 0.3), polys: Polygon[] = [], q = (v: number): number => Math.round(v / grid);   // 格子にそろえる＝継ぎ目の糸くずを出さない。合わせるのは整数のまま（0.02 の倍数の丸めの誤差で polygon-clipping が終わらない棟があった：2026-12-27 升 20797721 の buildings3d|7074）
	const add = (r0: readonly (readonly [number, number])[]): void => { const r = r0.map(([x, y]) => [q(x), q(y)] as [number, number]); if (Math.abs(ringArea(r)) * grid * grid >= 0.02) polys.push([[...r, r[0]]]); };
	for (let i = 0; i < m.t.length; i += 3) {
		const v = [0, 1, 2].map(k => 3 * m.t[i + k]); if (Math.max(...v.map(k => m.p[k + 2])) < base) continue;
		add(v.map(k => [m.p[k], m.p[k + 1]] as const));
	}
	extra.forEach(add); if (!polys.length) return [];
	const u: MultiPolygon = polygonClipping.union(polys[0], ...polys.slice(1));
	return u.map(poly => poly.map((r, i) => { const c = cleanRing(r.slice(0, -1).map(([x, y]) => [x * grid, y * grid] as [number, number])), a = ringArea(c); return (a > 0) === (i === 0) ? c : c.reverse(); }).filter(r => r.length > 2 && Math.abs(ringArea(r)) > 0.3)).filter(r => r.length && ringArea(r[0]) > 1);
}
/** 建物が占める足形。屋根が別の地物（段付きの棟の部品）に分かれて本体に無い時は、床の面も、床も無ければ壁の下端の輪も合わせる。屋根がそろっている棟は outlineOf と同じ */
export function footprintOf(m: EditMesh): Rings[] {
	const { p, t } = m, [lo, hi] = zRange(m), low = lo + 0.3, base = lo + Math.min(1, (hi - lo) * 0.3), floor: [number, number][][] = [], next = new Map<string, [number, number][]>(), key = (a: readonly [number, number]): string => `${Math.round(a[0] * 50)},${Math.round(a[1] * 50)}`; let roof = 0, area = 0;
	for (let i = 0; i < t.length; i += 3) {
		const v = [t[i], t[i + 1], t[i + 2]], r = v.map(k => [p[3 * k], p[3 * k + 1]] as [number, number]), a = Math.abs(ringArea(r)), up = v.map(k => p[3 * k + 2] > low);
		if (!up.includes(true)) { if (a > 0.02) { floor.push(r); area += a; } } else if (v.some(k => p[3 * k + 2] >= base)) roof += a;
		if (up.filter(Boolean).length === 1) { const k = up.indexOf(true), from = r[(k + 1) % 3], to = r[(k + 2) % 3], f = key(from); if (f !== key(to)) next.set(f, [...(next.get(f) ?? []), to]); }   // 壁の下端の辺
	}
	const rings = floor.slice();
	if (!floor.length) for (const start of [...next.keys()]) for (let at = start, r: [number, number][] = []; next.get(at)?.length;) { const to = next.get(at)!.pop()!; r.push(to); at = key(to); if (at === start) { const a = ringArea(r); if (a > 0) { rings.push(r); area += a; } r = []; } }   // 右回りの輪は中庭
	if (area <= roof + 1) return outlineOf(m);
	for (const grid of [0.02, 0.1, 0.25]) try { return outlineAt(m, grid, rings); } catch { /* 格子を粗くしてもう一度 */ }
	return outlineOf(m);
}
