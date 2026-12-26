// 升 1 つ分の「いまの形」「前の版との比較」「3D Tiles への書き出し」。手元のサーバー（node/export.mjs・apps/studio/server.mjs）と、公開版の頁（apps/studio/web.ts）が同じ物を使う
import { zipSync, strToU8 } from "fflate";
import { loadGeoid, geoidHeight } from "@ortho-earth/core/geoid";
import { nearGround, treeMesh, editedShapes, editedStructures, editedTrees, atLevel, diffCell, diffTrees, writeTileset } from "./index.ts";
import type { TileEdits, CellDiff, TreeDiff, TileModel, EditMesh, TilesetLevel } from "./index.ts";

/** 編集を当てた後の、升の中身 */
export interface CellNow { model: TileModel; shapes: ReturnType<typeof editedShapes>; trees: ReturnType<typeof editedTrees>; structures: ReturnType<typeof editedStructures> }
export const cellNow = (model: TileModel, edits: TileEdits | null): CellNow => ({ model, shapes: editedShapes(model, edits), trees: editedTrees(model, edits), structures: editedStructures(model, edits) });

/** old＝前の版で形が変わった物と消えた物（赤く透かして重ねる） */
export interface CellCompare { diff: CellDiff; structures: CellDiff; trees: TreeDiff; old: EditMesh[] }
export function compareCell(old: TileModel, now: CellNow): CellCompare {
	const diff = diffCell(editedShapes(old, null), now.shapes), structures = diffCell(old.structures, now.structures), trees = diffTrees(old.trees, now.trees);
	const gone = (d: CellDiff): Set<string> => new Set([...[d.changed, d.split, d.merged, d.regrouped].flat().flatMap(g => g.before), ...d.removed]), pick = (list: readonly { id: string; mesh: EditMesh }[], ids: Set<string>): EditMesh[] => list.filter(b => ids.has(b.id)).map(b => b.mesh);
	const lost = new Set([...trees.changed.map(c => c.before), ...trees.removed]), near = nearGround(old.buildings);
	return { diff, structures, trees, old: [...pick(old.buildings, gone(diff)), ...pick(old.structures, gone(structures)), ...old.trees.filter(t => lost.has(t.id)).map(t => treeMesh(t, t.ground === null ? near(t) : 0))] };
}

/** LoD1 にした時に失われる物の断り書き */
export const lostNotes = (r: { dropped: readonly unknown[]; kept: readonly unknown[] }): string[] => [r.dropped.length ? `建物に載る部品 ${r.dropped.length} 個は LoD1 に含めない` : null, r.kept.length ? `足形を取れない ${r.kept.length} 棟は元の形のまま` : null].filter((s): s is string => !!s);

export interface TilesetZip { name: string; type: string; bytes: Uint8Array<ArrayBuffer>; buildings: number; structures: number; trees: number; notes: string[]; files: ReturnType<typeof writeTileset> }
/** levels＝粗い順（[1]・[2]・[1, 2]）。name＝升の名前（ix-iy） */
export async function zipTileset(c: CellNow, { order, name, levels, copyright, log = () => {} }: { order: number; name: string; levels: number[]; copyright: string; log?: (s: string) => void }): Promise<TilesetZip> {
	const notes: string[] = [], parts: TilesetLevel[] = [], near = nearGround(c.model.buildings); let buildings = 0;
	const extra = [...c.structures.map(s => ({ id: s.id, mesh: s.mesh, kind: s.layer })), ...c.trees.map(t => ({ id: t.id, mesh: treeMesh(t, t.ground === null ? near(t) : 0), kind: "trees" }))];
	for (const l of levels) { log(`LoD${l} の形をそろえる`); const r = atLevel(c.shapes, l as 1 | 2); notes.push(...lostNotes(r)); parts.push({ name: `lod${l}`, shapes: [...r.shapes, ...extra] }); buildings = r.shapes.length; }
	await loadGeoid(); log("3D Tiles を組む"); const files = writeTileset(parts, c.model.frame, { geoid: geoidHeight, copyright });
	const zip = zipSync({ ...Object.fromEntries([...files].map(([f, b]) => [f, [b, { level: f.endsWith(".glb") ? 6 : 0 }]])), "ATTRIBUTION.txt": strToU8(copyright + "\n") } as Parameters<typeof zipSync>[0]);
	return { name: `norder${order}-${name}-${levels.map(l => `lod${l}`).join("-")}-3dtiles.zip`, type: "application/zip", bytes: zip as Uint8Array<ArrayBuffer>, buildings, structures: c.structures.length, trees: c.trees.length, notes, files };
}
