// 1 つの升の中で二重になっている棟を探す（2026-12-27 Kenji「重複するデータがないように」）。
//   隠れた棟：別の棟の中に完全に入っていて、外からは見えない（多くは建物の下の床板）
//   同じ場所の二重：足形も高さもほぼ同じ 2 棟。迷う組は消さずに種類を付けて返す
// 橋の層には使わない（桁や橋脚を取り違える）
import type { EditMesh } from "./mesh.ts";
import type { TileFrame } from "./frame.ts";
import { MESH_EXTENT } from "./tile.ts";

type V3 = [number, number, number];
/** 真上から見て広さのある三角形（左回り）。d＝広さの 2 倍、l＝3 辺の長さ */
interface Face { a: V3; b: V3; c: V3; d: number; l: V3 }
/** 判定用の写し：x・y は m（タイルの隅から・束の格子に丸めた値）、z は海抜 cm、t は三角形の頂点の番号 */
export interface Solid { x: number[]; y: number[]; z: number[]; t: number[]; x0: number; x1: number; y0: number; y1: number; lo: number; hi: number; faces?: Face[]; gaps?: { top: number; low: number } }

const SIZE = 1591, SIDE = 0.15, UP = 10;   // Norder 12 の升の一辺（m）／隠れているとみなす許し：横 0.15 m・高さ 10 cm
const range = (v: readonly number[]): [number, number] => { let a = Infinity, b = -Infinity; for (const n of v) { if (n < a) a = n; if (n > b) b = n; } return [a, b]; };

/** つぶれた三角形と、同じ 3 点の三角形（裏返しも）は数えない */
export function solidOf(m: EditMesh, frame: TileFrame): Solid {
	const s = SIZE / MESH_EXTENT, g = Math.round(m.ground * 100), id = new Map<string, number>(), seen = new Set<string>(), x: number[] = [], y: number[] = [], z: number[] = [], t: number[] = [];
	const at = Array.from({ length: m.p.length / 3 }, (_, i): V3 => { const q = frame.toTile(m.p[3 * i], m.p[3 * i + 1]); return [Math.round(q[0] * MESH_EXTENT), Math.round(q[1] * MESH_EXTENT), Math.round(m.p[3 * i + 2] * 100)]; });
	const put = (v: V3): number => { const k = v.join(); let i = id.get(k); if (i === undefined) { id.set(k, i = x.length); x.push(v[0] * s); y.push(v[1] * s); z.push(v[2] + g); } return i; };
	for (let i = 0; i < m.t.length; i += 3) {
		const a = at[m.t[i]], b = at[m.t[i + 1]], c = at[m.t[i + 2]], u = b.map((v, k) => v - a[k]), v = c.map((w, k) => w - a[k]); if (u[1] * v[2] === u[2] * v[1] && u[2] * v[0] === u[0] * v[2] && u[0] * v[1] === u[1] * v[0]) continue;
		const k = [a, b, c].map(String).sort().join("|"); if (seen.has(k)) continue; seen.add(k); t.push(put(a), put(b), put(c));
	}
	const [x0, x1] = range(x), [y0, y1] = range(y), [lo, hi] = range(z); return { x, y, z, t, x0, x1, y0, y1, lo, hi };
}
function facesOf(o: Solid): Face[] {
	if (o.faces) return o.faces; const out: Face[] = [], P = (i: number): V3 => [o.x[i], o.y[i], o.z[i]], len = (a: V3, b: V3): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
	for (let i = 0; i < o.t.length; i += 3) {
		const a = P(o.t[i]); let b = P(o.t[i + 1]), c = P(o.t[i + 2]), d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
		if (Math.abs(d) < 0.02) continue; if (d < 0) { [b, c] = [c, b]; d = -d; } out.push({ a, b, c, d, l: [len(a, b), len(b, c), len(c, a)] });
	}
	return o.faces = out;
}
/** 点 (x, y) が三角形の中なら、そこの高さ。side＝縁の外へ許す m */
function heightAt(f: Face, x: number, y: number, side: number): number | null {
	const { a, b, c } = f, wc = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); if (wc < -side * f.l[0]) return null;
	const wa = (c[0] - b[0]) * (y - b[1]) - (c[1] - b[1]) * (x - b[0]); if (wa < -side * f.l[1]) return null;
	const wb = (a[0] - c[0]) * (y - c[1]) - (a[1] - c[1]) * (x - c[0]); if (wb < -side * f.l[2]) return null;
	return (wa * a[2] + wb * b[2] + wc * c[2]) / f.d;
}
/** 一番上の面の高さ（縁の外 0.15 m まで） */
function topAt(o: Solid, x: number, y: number): number { let r = -Infinity; for (const f of facesOf(o)) { const h = heightAt(f, x, y, SIDE); if (h !== null) r = Math.max(r, Math.min(h, Math.max(f.a[2], f.b[2], f.c[2]))); } return r; }
/** 真上にある面の数が奇数＝中身の詰まった所（ひさしや張り出しの下は偶数） */
function inside(o: Solid, x: number, y: number, z: number): boolean {
	const h: number[] = []; for (const f of facesOf(o)) { const v = heightAt(f, x, y, 0); if (v !== null && v > z) h.push(v); }
	h.sort((a, b) => a - b); let n = 0, last = -Infinity; for (const v of h) if (v - last > 2) { n++; last = v; } return (n & 1) === 1;
}
const segDist = (p: number[], a: number[], b: number[]): number => { const u = b.map((v, k) => v - a[k]), w = p.map((v, k) => v - a[k]), l = u[0] ** 2 + u[1] ** 2 + u[2] ** 2, t = l ? Math.max(0, Math.min(1, (u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / l)) : 0; return Math.hypot(w[0] - t * u[0], w[1] - t * u[1], w[2] - t * u[2]); };
/** 床より 30 cm 以上高い所にある、閉じていない縁の一番高い所と低い所（cm）。途中の点で継がれた縁は、ほかの縁が 0.15 m 以内に重なっていれば閉じているとみなす */
function gapsOf(o: Solid): { top: number; low: number } {
	if (o.gaps) return o.gaps; const V = o.x.length, n = new Map<number, number>(), P = (i: number): number[] => [o.x[i], o.y[i], o.z[i] / 100];
	for (let i = 0; i < o.t.length; i++) { const a = o.t[i], b = o.t[i % 3 === 2 ? i - 2 : i + 1], k = a < b ? a * V + b : b * V + a; n.set(k, (n.get(k) ?? 0) + 1); }
	const open: number[][][] = []; for (const [k, c] of n) if (c & 1) open.push([P(Math.floor(k / V)), P(k % V)]);
	let top = -Infinity, low = Infinity;
	open.forEach(([a, b], i) => {
		const h = Math.max(a[2], b[2]) * 100; if (h <= o.lo + 30) return;
		for (const s of [0.17, 0.5, 0.83]) { const p = a.map((v, k) => v + s * (b[k] - v)); if (!open.some(([c, d], j) => j !== i && segDist(p, c, d) < SIDE)) { top = Math.max(top, h); low = Math.min(low, h); return; } }
	});
	return o.gaps = { top, low };
}
/** o が、閉じた p の中に完全に隠れているか。床板（厚さ 15 cm 未満）だけは、p の足元 2 m に開いた縁が無ければ、上の方のすき間を許す */
export function hiddenIn(o: Solid, p: Solid): boolean {
	const plate = o.hi - o.lo < 15;
	if (!p.t.length || o.x0 < p.x0 - SIDE || o.x1 > p.x1 + SIDE || o.y0 < p.y0 - SIDE || o.y1 > p.y1 + SIDE || o.hi > p.hi + UP || p.lo > o.lo + 30) return false;
	const g = gapsOf(p); if (g.top > Math.max(o.lo, p.lo) + 30 && !(plate && o.hi <= p.lo + 30 && g.low > p.lo + 200)) return false;
	const under = (x: number, y: number, z: number): boolean => topAt(p, x, y) >= z - UP;
	for (let i = 0; i < o.x.length; i++) if (!under(o.x[i], o.y[i], o.z[i])) return false;
	for (let i = 0; i < o.t.length; i += 3) {
		const [a, b, c] = [o.t[i], o.t[i + 1], o.t[i + 2]]; if (!under((o.x[a] + o.x[b] + o.x[c]) / 3, (o.y[a] + o.y[b] + o.y[c]) / 3, (o.z[a] + o.z[b] + o.z[c]) / 3)) return false;
		for (const [u, v] of [[a, b], [b, c], [c, a]]) if (!under((o.x[u] + o.x[v]) / 2, (o.y[u] + o.y[v]) / 2, (o.z[u] + o.z[v]) / 2)) return false;
	}
	const mid = (o.lo + o.hi) / 2;   // 三角形の真ん中を棟の中心の高さへ 15 cm 寄せた点が、p の中にあるか。壁は両側 0.2 m のどちらか
	for (let i = 0; i < o.t.length; i += 3) {
		const [a, b, c] = [o.t[i], o.t[i + 1], o.t[i + 2]], x = (o.x[a] + o.x[b] + o.x[c]) / 3 + 0.0013, y = (o.y[a] + o.y[b] + o.y[c]) / 3 + 0.0017, h = (o.z[a] + o.z[b] + o.z[c]) / 3, z = plate ? o.hi + 30 : h + Math.sign(mid - h) * Math.min(15, Math.abs(mid - h));
		const d = Math.abs((o.x[b] - o.x[a]) * (o.y[c] - o.y[a]) - (o.x[c] - o.x[a]) * (o.y[b] - o.y[a])); if (d >= 0.02) { if (d > 0.2 && !inside(p, x, y, z)) return false; continue; }
		let u = o.x[b] - o.x[a], v = o.y[b] - o.y[a]; if (Math.hypot(u, v) < 0.05) { u = o.x[c] - o.x[a]; v = o.y[c] - o.y[a]; } const l = Math.hypot(u, v); if (l < 0.05) continue;
		if (!inside(p, x - v / l * 0.2, y + u / l * 0.2, z) && !inside(p, x + v / l * 0.2, y - u / l * 0.2, z)) return false;
	}
	return true;
}
/** 隠れた棟 → 隠している棟（面の無い棟は -1）。大きい棟から順に見て、残した棟だけを相手にする */
export function hiddenMeshes(s: readonly Solid[]): Map<number, number> {
	const C = 20, big = (o: Solid): number => o.t.length ? (o.x1 - o.x0) * (o.y1 - o.y0) * (o.hi - o.lo + 1) : 0, key = (x: number, y: number): number => x * 1e4 + y, grid = new Map<number, number[]>(), out = new Map<number, number>();
	for (const i of s.map((_, i) => i).sort((a, b) => big(s[b]) - big(s[a]) || a - b)) {
		const o = s[i]; if (!o.t.length) { out.set(i, -1); continue; }
		const by = (grid.get(key(Math.floor((o.x0 + o.x1) / 2 / C), Math.floor((o.y0 + o.y1) / 2 / C))) ?? []).find(j => hiddenIn(o, s[j])); if (by !== undefined) { out.set(i, by); continue; }
		for (let x = Math.floor(o.x0 / C); x <= Math.floor(o.x1 / C); x++) for (let y = Math.floor(o.y0 / C); y <= Math.floor(o.y1 / C); y++) { const k = key(x, y), l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); }
	}
	return out;
}

/** same＝同じ建物（消してよいのはこれだけ）・plate＝床板・stacked＝上下に積まれた物・part＝屋根や壁だけの部品・partial＝足形の重なりが 9 割未満・base／height＝足元／高さが違う・annex＝どちらを消しても張り出しが失われる */
export type DoubleKind = "same" | "plate" | "stacked" | "part" | "partial" | "base" | "height" | "annex";
export interface Double { kind: DoubleKind; keep: number; drop: number; iou: number }
/** 真上から見た高さ（q m の升目 → cm）と、棟の半分（最大 1 m）より高い所の数 */
function heights(o: Solid, q: number): { h: Map<number, number>; roof: number } {
	const h = new Map<number, number>(), lim = o.lo + Math.min(100, (o.hi - o.lo) / 2), roof = new Set<number>();
	for (const f of facesOf(o)) {
		const [x0, x1] = range([f.a[0], f.b[0], f.c[0]]), [y0, y1] = range([f.a[1], f.b[1], f.c[1]]);
		for (let v = Math.floor(y0 / q); v <= y1 / q; v++) for (let u = Math.floor(x0 / q); u <= x1 / q; u++) { const z = heightAt(f, (u + 0.5) * q, (v + 0.5) * q, 0); if (z === null) continue; const k = u * 1e6 + v; h.set(k, Math.max(h.get(k) ?? -Infinity, z)); if (z > lim) roof.add(k); }
	}
	return { h, roof: roof.size };
}
/** a にあって b では 2 m より低い（か無い）所の広さ（m²）。縁の 1 升は数えない */
function lost(a: Solid, b: Solid): number {
	const q = 0.5, A = heights(a, q).h, B = heights(b, q).h, hi = new Set<number>(); for (const [k, z] of A) if (z - (B.get(k) ?? b.lo) > 200) hi.add(k);
	let n = 0; for (const k of hi) if ([-1, 0, 1].every(u => [-1, 0, 1].every(v => hi.has(k + u * 1e6 + v)))) n++; return n * q * q;
}
/** 同じ場所の二重。lidar[i]＝点群から作った形か・skip＝もう外した棟。
 *  残す方：点群の形 → 屋根の三角形の多い方 → 三角形の多い方 → 番号の若い方。消す方にだけ張り出しがあれば、逆を消せるなら逆を消し、だめなら残す（annex） */
export function findDoubles(s: readonly Solid[], lidar: readonly boolean[], skip: ReadonlyMap<number, number>): Double[] {
	const C = 50, area = (o: Solid): number => (o.x1 - o.x0) * (o.y1 - o.y0), grid = new Map<number, number[]>(), seen = new Set<number>(), out: Double[] = [];
	s.forEach((o, i) => { if (!skip.has(i)) for (let x = Math.floor(o.x0 / C); x <= Math.floor(o.x1 / C); x++) for (let y = Math.floor(o.y0 / C); y <= Math.floor(o.y1 / C); y++) { const k = x * 1e4 + y, l = grid.get(k); if (l) l.push(i); else grid.set(k, [i]); } });
	const roofTris = (o: Solid): number => facesOf(o).filter(f => Math.max(f.a[2], f.b[2], f.c[2]) > (o.lo + o.hi) / 2).length;
	for (const l of grid.values()) for (let a = 0; a < l.length; a++) for (let b = a + 1; b < l.length; b++) {
		const i = l[a], j = l[b], o = s[i], p = s[j], w = Math.min(o.x1, p.x1) - Math.max(o.x0, p.x0), h = Math.min(o.y1, p.y1) - Math.max(o.y0, p.y0), k = i * s.length + j;
		if (w <= 0 || h <= 0 || w * h < 0.75 * Math.max(area(o), area(p)) || seen.has(k)) continue; seen.add(k);
		const q = Math.max(0.1, Math.min(0.5, Math.sqrt(area(o)) / 40)), A = heights(o, q), B = heights(p, q); if (!A.h.size || !B.h.size) continue;
		let both = 0; for (const c of A.h.keys()) if (B.h.has(c)) both++; const iou = both / (A.h.size + B.h.size - both); if (iou < 0.7) continue;
		const thin = Math.min(o.hi - o.lo, p.hi - p.lo), over = Math.min(o.hi, p.hi) - Math.max(o.lo, p.lo);
		let kind: DoubleKind = thin < 15 ? "plate" : over < 0.1 * thin ? "stacked" : A.roof < 0.8 * A.h.size || B.roof < 0.8 * B.h.size ? "part" : iou < 0.9 ? "partial" : Math.abs(o.lo - p.lo) > 100 ? "base" : Math.abs(o.hi - p.hi) > 200 ? "height" : "same";
		const rank = (n: number): number[] => [+lidar[n], roofTris(s[n]), s[n].t.length, -n], ri = rank(i), rj = rank(j), d = ri.findIndex((v, n) => v !== rj[n]); let [keep, drop] = ri[d] > rj[d] ? [i, j] : [j, i];
		if (kind === "same" && lost(s[drop], s[keep]) >= 2) { if (lidar[i] === lidar[j] && lost(s[keep], s[drop]) < 2) [keep, drop] = [drop, keep]; else kind = "annex"; }
		out.push({ kind, keep, drop, iou });
	}
	return out;
}
/** 消す棟 → 残す棟。重なりの大きい組から順に、どちらかがもう消えた組は飛ばす */
export function pickDoubles(list: readonly Double[]): Map<number, number> { const out = new Map<number, number>(); for (const d of [...list].sort((a, b) => b.iou - a.iou)) if (d.kind === "same" && !out.has(d.keep) && !out.has(d.drop)) out.set(d.drop, d.keep); return out; }
