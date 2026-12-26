// 木（街路樹など）：層 trees の点 1 つ＝1 本。決まりは core の scripts/bake-osm-trees.mjs：
//   kind＝0 針葉樹・1 広葉樹／h＝樹高 m（0＝不明・0.25 m 刻み）／d＝樹冠の直径 m（0＝不明・0.5 m 刻み）／ground＝足元の標高 m（木の順にカンマ区切り・0.5 m 刻み・空＝不明）
//   同じ (kind, h, d) の木は 1 つの地物にまとまる。位置の格子はタイルの 1/4096（Norder 12 で約 0.4 m）
import { TREE_TPL } from "@ortho-earth/core/treeshape";
import type { MltFeature } from "@ortho-earth/tile-formats/decode";
import type { TileFrame } from "./frame.ts";
import { weldMesh } from "./mesh.ts";
import type { EditMesh } from "./mesh.ts";

export const TREE_LAYER = "trees", TREE_EXTENT = 4096;
export interface Tree { /** 升の中心から東・北 m */ e: number; n: number; /** 足元の標高（m）。null＝不明 */ ground: number | null; kind: 0 | 1; h: number; d: number }
export interface TileTree extends Tree { /** "trees|並び"（同じバイト列にだけ通じる）か "newtree|番号" */ id: string }
export const isTreeId = (id: string): boolean => id.startsWith("trees|") || id.startsWith("newtree|");

/** 層 trees の点 → 木の列 */
export function readTrees(features: readonly MltFeature[], extent: number, frame: TileFrame): TileTree[] {
	const out: TileTree[] = [];
	for (const f of features) {
		if (f.type !== "Point") continue; const c = f.geom.coords, g = f.props.ground, list = typeof g === "string" ? g.split(",") : null;
		for (let i = 0; i + 1 < c.length; i += 2) {
			const [e, n] = frame.toLocal(c[i] / extent, c[i + 1] / extent), s = list ? list[i >> 1] : g, z = s === undefined || s === null || s === "" ? NaN : Number(s);
			out.push({ id: `${TREE_LAYER}|${out.length}`, e, n, ground: Number.isFinite(z) ? z : null, kind: Number(f.props.kind ?? 1) === 0 ? 0 : 1, h: Number(f.props.h ?? 0) || 0, d: Number(f.props.d ?? 0) || 0 });
		}
	}
	return out;
}
/** タイルに書ける刻みにそろえる */
export const tidyTree = (t: Tree): Tree => ({ e: t.e, n: t.n, ground: t.ground === null ? null : Math.round(t.ground * 2) / 2, kind: t.kind, h: Math.min(63.75, Math.max(0, Math.round(t.h * 4) / 4)), d: Math.min(60, Math.max(0, Math.round(t.d * 2) / 2)) });
/** 木が升の中にあるか（木は幹のある升の持ち物） */
export const treeInCell = (t: Pick<Tree, "e" | "n">, frame: TileFrame): boolean => frame.toTile(t.e, t.n).every(v => v >= 0 && v < 1);

export interface TreeFeature { kind: 0 | 1; h: number; d: number; ground: string | null; xy: [number, number][] }
/** 木の列 → まとめた地物。点は 64 単位の帯ごとに西から（隣の木が近い＝小さく畳める） */
export function groupTrees(trees: readonly Tree[], frame: TileFrame): TreeFeature[] {
	const m = new Map<string, { t: Tree; p: [number, number, number | null][] }>();
	for (const t0 of trees) {
		const t = tidyTree(t0), q = frame.toTile(t.e, t.n), [x, y] = q.map(v => Math.min(TREE_EXTENT - 1, Math.round(v * TREE_EXTENT))); if (!treeInCell(t, frame)) throw new Error("升の外にある木は入れられない");
		const k = `${t.kind}/${t.h}/${t.d}`, g = m.get(k); if (g) g.p.push([x, y, t.ground]); else m.set(k, { t, p: [[x, y, t.ground]] });
	}
	return [...m].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([, { t, p }]) => { p.sort((a, b) => (a[1] >> 6) - (b[1] >> 6) || a[0] - b[0] || a[1] - b[1]); return { kind: t.kind, h: t.h, d: t.d, ground: p.some(q => q[2] !== null) ? p.map(q => q[2] ?? "").join(",") : null, xy: p.map(q => [q[0], q[1]]) }; });
}

/** 描く大きさ：高さと樹冠の半径（m）。不明な分は、地図の描き手の目安の真ん中 */
export function treeSize(t: Pick<Tree, "kind" | "h" | "d">): { h: number; r: number } { const h = t.h > 1 ? t.h : t.kind ? 8.5 : 11, k = h * (t.kind ? 0.38 : 0.2); return { h, r: t.d > 0.5 ? Math.min(1.95, Math.max(0.1, t.d / 2 / k)) * k : k }; }
const TPL = TREE_TPL.map(p => weldMesh({ p, t: Array.from({ length: p.length / 3 }, (_, i) => i), ground: 0 }));
/** 木 1 本の立体（地図の描き手と同じ型）。ground＝足元が不明な時の標高 */
export function treeMesh(t: Tree, ground = 0): EditMesh {
	const m = TPL[t.kind], { h, r } = treeSize(t), w = r / (t.kind ? 0.38 : 0.2), p = new Array<number>(m.p.length); for (let i = 0; i < p.length; i += 3) { p[i] = t.e + m.p[i] * w; p[i + 1] = t.n + m.p[i + 1] * w; p[i + 2] = m.p[i + 2] * h; }
	return { p, t: m.t, ground: t.ground ?? ground };
}
/** 足元の標高が分からない木のための目安：一番近い建物の足元 */
export function nearGround(buildings: readonly { mesh: EditMesh }[]): (t: Pick<Tree, "e" | "n">) => number { return t => { let best = Infinity, g = 0; for (const { mesh: m } of buildings) { const d = (m.p[0] - t.e) ** 2 + (m.p[1] - t.n) ** 2; if (d < best) { best = d; g = m.ground; } } return g; }; }

/** 線に沿って step m ごとの点（始点から。skipFirst＝続きの線で、始点に重ねない） */
export function alongLine(a: readonly [number, number], b: readonly [number, number], step: number, skipFirst = false): [number, number][] { const L = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.floor(L / step + 1e-6), out: [number, number][] = []; for (let i = skipFirst ? 1 : 0; i <= k; i++) out.push([a[0] + (b[0] - a[0]) * i * step / (L || 1), a[1] + (b[1] - a[1]) * i * step / (L || 1)]); return out; }

export interface TreeDiff { same: number; /** 同じ所（1 m 以内）で、種類か大きさが変わった */ changed: { before: string; after: string }[]; added: string[]; removed: string[] }
export function diffTrees(before: readonly TileTree[], after: readonly TileTree[]): TreeDiff {
	const spot = (t: Tree): string => `${t.e.toFixed(1)},${t.n.toFixed(1)}`, key = (t: Tree): string => `${spot(t)}|${t.kind}|${t.h}|${t.d}|${t.ground}`, pool = new Map<string, TileTree[]>(); for (const t of before) { const k = key(t), l = pool.get(k); if (l) l.push(t); else pool.set(k, [t]); }
	const out: TreeDiff = { same: 0, changed: [], added: [], removed: [] }, rest: TileTree[] = []; for (const t of after) if (pool.get(key(t))?.pop()) out.same++; else rest.push(t);
	const cells = new Map<string, TileTree[]>(), left = new Set([...pool.values()].flat()); for (const t of left) { const k = `${Math.floor(t.e)},${Math.floor(t.n)}`; const l = cells.get(k); if (l) l.push(t); else cells.set(k, [t]); }
	for (const t of rest) { let hit: TileTree | null = null, best = 1; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const o of cells.get(`${Math.floor(t.e) + i},${Math.floor(t.n) + j}`) ?? []) { const d = Math.hypot(o.e - t.e, o.n - t.n); if (left.has(o) && d <= best) { best = d; hit = o; } } if (hit) { left.delete(hit); out.changed.push({ before: hit.id, after: t.id }); } else out.added.push(t.id); }
	out.removed = [...left].map(t => t.id); return out;
}
