// 重なる棟を、よその足形（地理院ベクターなど）に合わせて直す決まり（2026-12-27 Kenji「重なりは、地理院ベクターのフットプリントに合わせて」）。
// ここは「どの棟とどの足形を入れ替えるか」だけを決める。屋根は入れ替える足形の中で点群から組み直す（node/area.mjs の overlaps）。
import polygonClipping from "polygon-clipping";
import type { MultiPolygon } from "polygon-clipping";
import { outlineOf, ringArea } from "./mesh.ts";
import type { EditMesh, Rings } from "./mesh.ts";

/** lod2＝触らない既存の LoD2・edit＝組み直した棟・box＝元のままの LoD0／LoD1 */
export interface Shape { id: string; kind: "lod2" | "edit" | "box"; mesh: EditMesh; rings?: Rings[] }
/** 1 組の入れ替え：members の棟を外し、prints（足形の番号）を建てる。why があれば入れ替えない */
export interface OverlapGroup { members: string[]; prints: number[]; why?: string }
export interface OverlapPlan { /** 重なっていた組の数 */ pairs: number; groups: OverlapGroup[]; /** 既存の LoD2 と重なる、組み直した棟＝元の形に戻す */ onLod2: string[] }

const close = (rs: readonly Rings[]): MultiPolygon => rs.map(p => p.map(r => [...r, r[0]]));
const area = (m: MultiPolygon): number => Math.abs(m.reduce((s, p) => s + p.reduce((q, r, i) => q + (i ? -1 : 1) * Math.abs(ringArea(r as [number, number][])), 0), 0));
const cut = (a: MultiPolygon, b: MultiPolygon): number => { try { return area(polygonClipping.intersection(a, b)); } catch { return 0; } };
const join = (a: MultiPolygon[]): MultiPolygon => a.length ? polygonClipping.union(a[0], ...a.slice(1)) : [];
interface Foot { m: MultiPolygon; a: number; box: [number, number, number, number] }
function foot(rs: readonly Rings[]): Foot | null {
	const m = close(rs), a = area(m); if (!(a > 0)) return null; const box: Foot["box"] = [Infinity, Infinity, -Infinity, -Infinity];
	for (const p of m) for (const [x, y] of p[0]) { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); } return { m, a, box };
}
/** 枠が触れる相手だけを引く（40 m の升目） */
function near(fs: readonly (Foot | null)[]): (f: Foot) => number[] {
	const g = new Map<string, number[]>(), S = 40, each = (b: Foot["box"], fn: (k: string) => void): void => { for (let i = Math.floor(b[0] / S); i <= Math.floor(b[2] / S); i++) for (let j = Math.floor(b[1] / S); j <= Math.floor(b[3] / S); j++) fn(`${i},${j}`); };
	fs.forEach((f, i) => { if (f) each(f.box, k => { const a = g.get(k); if (a) a.push(i); else g.set(k, [i]); }); });
	return f => { const s = new Set<number>(); each(f.box, k => { for (const i of g.get(k) ?? []) { const b = fs[i]!.box; if (b[0] < f.box[2] && b[2] > f.box[0] && b[1] < f.box[3] && b[3] > f.box[1]) s.add(i); } }); return [...s]; };
}

/** share＝小さい方の広さのうち、重なったとみなす割合。組み直した棟が 1 つも無い組は、元データのまま触らない */
export function overlapPlan(shapes: readonly Shape[], prints: readonly Rings[], share = 0.1): OverlapPlan {
	const F = shapes.map(s => foot(s.rings?.length ? s.rings : outlineOf(s.mesh))), P = prints.map(r => foot([r])), nearF = near(F), nearP = near(P);
	const hit = (a: Foot, b: Foot): boolean => cut(a.m, b.m) > share * Math.min(a.a, b.a), up = shapes.map((_, i) => i), root = (i: number): number => up[i] === i ? i : (up[i] = root(up[i]));
	const onLod2 = new Set<number>(), linked = new Set<number>(); let pairs = 0;
	shapes.forEach((s, i) => {
		const f = F[i]; if (!f || s.kind !== "edit") return;
		for (const j of nearF(f)) { if (j === i || (shapes[j].kind === "edit" && j < i) || !hit(f, F[j]!)) continue; pairs++; if (shapes[j].kind === "lod2") onLod2.add(i); else { up[root(i)] = root(j); linked.add(i); linked.add(j); } }
	});
	const by = new Map<number, Set<number>>(); for (const i of linked) { const r = root(i); if (!by.has(r)) by.set(r, new Set()); by.get(r)!.add(i); }
	const raw: { ms: Set<number>; ps: Set<number>; why?: string }[] = [];
	for (const ms of by.values()) {
		const g: { ms: Set<number>; ps: Set<number>; why?: string } = { ms, ps: new Set() }; raw.push(g);
		for (let round = 0, grow = true; grow && !g.why; round++) {   // 足形が隣の棟にも掛かるなら、その棟も同じ組に入れる
			grow = false; if (round > 4) { g.why = "足形が隣へ広がり続ける"; break; }
			for (const i of g.ms) for (const p of nearP(F[i]!)) if (!g.ps.has(p) && P[p]!.a > 1) { let c = 0; for (const k of g.ms) c += cut(P[p]!.m, F[k]!.m); if (c >= 0.5 * P[p]!.a) g.ps.add(p); }
			for (const p of g.ps) for (const j of nearF(P[p]!)) if (!g.ms.has(j) && hit(P[p]!, F[j]!)) { if (shapes[j].kind === "lod2") { g.why = "足形が既存の LoD2 に掛かる"; break; } g.ms.add(j); grow = true; }
		}
	}
	const owner = new Map<number, number>(), groups: OverlapGroup[] = [];
	raw.forEach((g, n) => {   // 広がって同じ棟を取り合う組は 1 つにまとめる
		let to = n; for (const i of g.ms) { const o = owner.get(i); if (o !== undefined && o !== to) { const q = raw[o]; for (const k of raw[to].ms) q.ms.add(k); for (const k of raw[to].ps) q.ps.add(k); q.why ??= raw[to].why; raw[to] = { ms: new Set(), ps: new Set() }; to = o; } }
		for (const i of raw[to].ms) owner.set(i, to);
	});
	for (const g of raw) {
		if (!g.ms.size) continue; let why = g.why;
		if (!why) { const u = join([...g.ms].map(i => F[i]!.m)), v = join([...g.ps].map(p => P[p]!.m)); if (!g.ps.size || cut(u, v) < 0.6 * area(u)) why = "地理院に合う足形が無い"; }
		groups.push({ members: [...g.ms].map(i => shapes[i].id), prints: [...g.ps], ...(why ? { why } : {}) });
	}
	return { pairs, groups, onLod2: [...onLod2].map(i => shapes[i].id) };
}
