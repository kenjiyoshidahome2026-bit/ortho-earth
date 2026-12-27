// 1 タイル分の編集の記録。元のタイルは書き換えず「外す棟」と「足す棟」だけを持つ＝やめたければ捨てるだけ・上げる時に最新の束へ当てる。
import type { EditMesh, Rings } from "./mesh.ts";
import { classifyMesh } from "./lod.ts";
import type { LevelShape } from "./level.ts";
import type { TileModel, TileStructure } from "./tile.ts";
import type { GlbRef } from "./lod3.ts";
import type { TileTree, Tree } from "./trees.ts";
import { isLicense, type LicenseId } from "./license.ts";

/** how＝どう作った形か（manual＝手・lidar＝点群） */
export interface EditEntry { /** 新しい形（null＝建物を消す） */ mesh: EditMesh | null; how: "manual" | "lidar"; /** 元の形の出どころ（出典の表記に使う） */ source?: string; /** その出どころのライセンス。source があって無ければ「分からない」と扱う */ license?: LicenseId; /** 隣の升から渡ってきた物の、元のタイルでの出どころの符号（handover.ts） */ was?: string; /** 作った人が決めた LoD。無ければ形から見分ける。タイルの形式には書けない＝LoD3 は glb で、ほかは編集の記録にだけ残る */ lod?: 2 | 3; /** LoD3 の元の GLB と置き方（mesh はタイルに入れる、減らした形） */ glb?: GlbRef }
/** sha＝編集を始めたタイル（解いたバイト列）の sha256。違うタイルには当てない＝番号がずれて別の建物を消すのを防ぐ */
export interface TileEdits { version: 1; order: number; npix: number; sha: string; items: Record<string, EditEntry>; /** 木の編集：番号 → 新しい木（null＝消す） */ trees?: Record<string, Tree | null>; /** 前の版に戻してから直す時の版（番号と中身の sha256）。あれば items の番号はその版のタイルの並び・sha は今と同じく「いまのタイル」 */ restore?: { v: number; sha: string } }

export const emptyEdits = (order: number, npix: number, sha: string): TileEdits => ({ version: 1, order, npix, sha, items: {} });
/** 新しく置いた物（建物は "new|1"、橋などは "new-<層>|1"） */
export const isNewId = (id: string): boolean => id.startsWith("new|") || id.startsWith("new-");
/** 建物以外の立体（橋など）の番号なら、その層の名前 */
export const structLayer = (id: string): string | null => { const l = /^(?:new-)?([a-z][a-z0-9_]*3d)\|\d+$/.exec(id)?.[1]; return l && l !== "buildings3d" ? l : null; };
export function newStructId(e: TileEdits, layer: string): string { let n = 1; while (e.items[`new-${layer}|${n}`]) n++; return `new-${layer}|${n}`; }
/** 新しく建てる棟の id */
export function newId(e: TileEdits): string { let n = 1; while (e.items[`new|${n}`]) n++; return `new|${n}`; }

/** 直した建物と木の数 */
export const editCount = (e: TileEdits): number => Object.keys(e.items).length + Object.keys(e.trees ?? {}).length;
/** 編集を当てた後の木 */
export function editedTrees(model: Pick<TileModel, "trees">, e: TileEdits | null): TileTree[] { const x = e?.trees; if (!x) return model.trees; const out: TileTree[] = []; for (const t of model.trees) { const n = x[t.id]; if (n === undefined) out.push(t); else if (n) out.push({ ...n, id: t.id }); } for (const [id, t] of Object.entries(x)) if (id.startsWith("newtree|") && t) out.push({ ...t, id }); return out; }
/** 編集を当てた後の、建物以外の立体 */
export function editedStructures(model: Pick<TileModel, "structures">, e: TileEdits | null): TileStructure[] {
	const items = e?.items ?? {}, out: TileStructure[] = []; for (const s of model.structures) { const it = items[s.id]; if (!it) out.push(s); else if (it.mesh) out.push({ ...s, mesh: it.mesh }); }
	for (const [id, it] of Object.entries(items)) { const layer = structLayer(id); if (layer && isNewId(id) && it.mesh) out.push({ id, layer, mesh: it.mesh }); } return out;
}
/** 上げる物があるか */
export const hasEdits = (e: TileEdits): boolean => !!e.restore || editCount(e) > 0;
/** 編集を当てた後の升の建物。消した棟は入らない */
export function editedShapes(model: TileModel, e: TileEdits | null): (LevelShape & { rings?: Rings[] })[] {
	const out: (LevelShape & { rings?: Rings[] })[] = [], items = e?.items ?? {};
	const own = (id: string, it: EditEntry): void => { if (!it.mesh) return; const i = classifyMesh(it.mesh); out.push({ id, mesh: it.mesh, lod: it.lod ?? i.lod, raised: i.raised && !it.lod }); };
	for (const b of model.buildings) { const it = items[b.id]; if (it) own(b.id, it); else out.push({ id: b.id, mesh: b.mesh, lod: b.info.lod, raised: b.info.raised && b.info.lod > 0, ...(b.rings ? { rings: b.rings } : {}) }); }
	for (const id of Object.keys(items)) if (isNewId(id) && !structLayer(id)) own(id, items[id]);
	return out;
}

/** 外から来た JSON を確かめる。悪ければ訳を投げる */
export function checkEdits(x: unknown): TileEdits {
	const e = x as Partial<TileEdits> | null, bad = (s: string): never => { throw new Error(`編集の記録が壊れている：${s}`); };
	if (!e || e.version !== 1 || !Number.isInteger(e.order) || !Number.isInteger(e.npix) || !/^[0-9a-f]{64}$/.test(e.sha ?? "") || !e.items || typeof e.items !== "object") return bad("頭");
	if (e.restore !== undefined && (!Number.isInteger(e.restore?.v) || e.restore.v < 0 || !/^[0-9a-f]{64}$/.test(e.restore.sha ?? ""))) bad("戻す版");
	for (const [id, it] of Object.entries(e.items)) {
		if (!/^(buildings3d|buildings|new)\|\d+$/.test(id) && !structLayer(id)) bad(id); if (structLayer(id) && it.glb) bad(`${id} の glb`);
		if (it.how !== "manual" && it.how !== "lidar") bad(`${id} の how`); if (it.lod !== undefined && it.lod !== 2 && it.lod !== 3) bad(`${id} の lod`); if (it.license !== undefined && !isLicense(it.license)) bad(`${id} の license`); if (it.was !== undefined && typeof it.was !== "string") bad(`${id} の was`);
		const g = it.glb; if (g && (!/^[0-9a-f]{16}$/.test(g.sha) || ![g.bytes, g.scale, g.deg, g.e, g.n, g.z].every(Number.isFinite) || !(g.scale > 0))) bad(`${id} の glb`);
		const m = it.mesh; if (m === null) continue;
		if (!Array.isArray(m?.p) || !Array.isArray(m.t) || m.p.length % 3 || m.t.length % 3 || !m.t.length || !Number.isFinite(m.ground)) bad(`${id} の形`);
		if (!m.p.every(v => Number.isFinite(v) && Math.abs(v) < 1e5) || !m.t.every(v => Number.isInteger(v) && v >= 0 && v < m.p.length / 3)) bad(`${id} の座標`);
	}
	for (const [id, t] of Object.entries(e.trees ?? {})) { if (!/^(trees|newtree)\|\d+$/.test(id)) bad(id); if (t !== null && (![t?.e, t?.n, t?.h, t?.d].every(v => Number.isFinite(v) && Math.abs(v as number) < 1e5) || (t.ground !== null && !Number.isFinite(t.ground)) || (t.kind !== 0 && t.kind !== 1))) bad(`${id} の木`); }
	return e as TileEdits;
}
