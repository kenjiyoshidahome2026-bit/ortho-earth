// 升の 2 つの版を比べて、棟ごとの変化を出す。履歴は升ごとにしか持たない（2026-12-27 Kenji）＝棟の対応は、要る時に外形の重なりから求める。
//   同じ形＝そのまま。残りは、狭い方の外形の半分より多く重なる棟どうしをつなぎ、つながりの数で「変わった・分かれた・まとまった」を分ける。
import polygonClipping from "polygon-clipping";
import type { MultiPolygon } from "polygon-clipping";
import { boxOf } from "./glb.ts";
import { outlineOf, ringArea } from "./mesh.ts";
import type { EditMesh, Rings } from "./mesh.ts";

export interface DiffShape { id: string; mesh: EditMesh; /** 足形（LoD0 は持っている物を渡すと速い） */ rings?: Rings[]; /** 建物に載る部品 */ raised?: boolean }
export interface CellDiff {
	same: number;
	/** 前の棟と後の棟の組。1 対 1＝changed・1 対多＝split・多対 1＝merged・多対多＝regrouped */
	changed: Link[]; split: Link[]; merged: Link[]; regrouped: Link[];
	added: string[]; removed: string[];
	/** 建物に載る部品の増減（数だけ） */
	parts: { added: number; removed: number };
}
export interface Link { before: string[]; after: string[] }

const SHARE = 0.5;
/** 形の印：頂点の並びや割り方によらない（mm まで） */
const keyOf = (m: EditMesh): string => { const v = new Set<string>(); for (let i = 0; i < m.p.length; i += 3) v.add(`${Math.round(m.p[i] * 1e3)},${Math.round(m.p[i + 1] * 1e3)},${Math.round((m.p[i + 2] + m.ground) * 1e3)}`); return `${m.t.length}|${[...v].sort().join(" ")}`; };
const area = (parts: readonly Rings[]): number => parts.reduce((s, rs) => s + rs.reduce((k, r) => k + ringArea(r), 0), 0);   // 外周は左回り・穴は右回り
const poly = (parts: readonly Rings[]): MultiPolygon => parts.map(rs => rs.map(r => [...r, r[0]] as [number, number][]));
function overlap(a: MultiPolygon, b: MultiPolygon): number { try { return area(polygonClipping.intersection(a, b).map(rs => rs.map(r => r.slice(0, -1) as [number, number][])) as Rings[]); } catch { return 0; } }

export function diffCell(before: readonly DiffShape[], after: readonly DiffShape[]): CellDiff {
	const out: CellDiff = { same: 0, changed: [], split: [], merged: [], regrouped: [], added: [], removed: [], parts: { added: 0, removed: 0 } };
	const pool = new Map<string, DiffShape[]>(); for (const s of before) { const k = keyOf(s.mesh), l = pool.get(k); if (l) l.push(s); else pool.set(k, [s]); }
	const B: DiffShape[] = []; for (const s of after) if (pool.get(keyOf(s.mesh))?.pop()) out.same++; else if (s.raised) out.parts.added++; else B.push(s);
	const A: DiffShape[] = []; for (const l of pool.values()) for (const s of l) if (s.raised) out.parts.removed++; else A.push(s);
	const shape = (s: DiffShape): { s: DiffShape; box: number[]; g: MultiPolygon; area: number } => { const o = s.rings ?? outlineOf(s.mesh); return { s, box: boxOf(s.mesh), g: poly(o), area: area(o) }; }, a = A.map(shape), b = B.map(shape).sort((p, q) => p.box[0] - q.box[0]);
	const root = Array.from({ length: a.length + b.length }, (_, i) => i), find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
	a.forEach((p, i) => { for (let j = 0; j < b.length; j++) { const q = b[j]; if (q.box[0] > p.box[2]) break; if (q.box[2] < p.box[0] || q.box[3] < p.box[1] || q.box[1] > p.box[3] || !p.area || !q.area) continue; if (overlap(p.g, q.g) > SHARE * Math.min(p.area, q.area)) root[find(i)] = find(a.length + j); } });
	const groups = new Map<number, Link>(); const at = (i: number): Link => { const r = find(i); let g = groups.get(r); if (!g) groups.set(r, g = { before: [], after: [] }); return g; };
	a.forEach((p, i) => at(i).before.push(p.s.id)); b.forEach((q, j) => at(a.length + j).after.push(q.s.id));
	for (const g of groups.values()) { const m = g.before.length, n = g.after.length; if (!n) out.removed.push(...g.before); else if (!m) out.added.push(...g.after); else (m === 1 ? n === 1 ? out.changed : out.split : n === 1 ? out.merged : out.regrouped).push(g); }
	return out;
}
