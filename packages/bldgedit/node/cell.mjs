// 升 1 枚の編集 → patch-meshes.mjs に渡す「外す棟」と「足す棟」
import fs from "node:fs";
import path from "node:path";
import { decodeMLT } from "./setup.mjs";
import { cellOf, hpxPath } from "../../ortho-core/src/healpix.ts";
import { zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
import { encodeHpxVt } from "../../ortho-core/src/healpixvt.ts";
import { createPart, openPart, HEAD_CONV } from "../../ortho-core/scripts/lib/face-part.mjs";
import { editedTrees, isNewId } from "../src/edits.ts";
import { groupTrees, TREE_EXTENT, TREE_LAYER } from "../src/trees.ts";
import { tileFrame } from "../src/frame.ts";
import { toTileMesh, readBuildings, FLAT_LAYER, MESH_LAYER, MESH_EXTENT } from "../src/tile.ts";

export const cellName = (order, npix) => { const c = cellOf(order, npix); return `${c.ix}-${c.iy}`; };
export const modelOf = (bytes, order, npix) => readBuildings(bytes ? decodeMLT(new Uint8Array(bytes)) : {}, order, npix);
export const counts = bytes => { const o = {}; if (bytes?.length) { const t = decodeMLT(new Uint8Array(bytes)); for (const k in t) o[k] = t[k].features.length; } return o; };

/** changes＝[番号, 新しい形か null（消す）] の列 */
export function cellPlan(order, npix, changes) {
	const name = cellName(order, npix), frame = tileFrame(order, npix), adds = [], drops = [];
	for (const [id, mesh] of changes) {
		if (!isNewId(id)) { const [layer, i] = id.split("|"); drops.push([name, layer, +i]); }
		if (mesh) { const m = toTileMesh(mesh, frame); if (!m) throw new Error(`${name} の ${id} は形がつぶれている`); adds.push([m, mesh.ground]); }
	}
	return { npix, name, adds, drops, dropFlat: drops.filter(d => d[1] === FLAT_LAYER).length };
}
/** 面 1 つ分の計画をファイルに。戻り＝patch-meshes.mjs の --add に渡す文字列 */
export function writePlans(dir, idx, plans) {
	fs.mkdirSync(dir, { recursive: true }); const rels = [];
	for (const t of plans) if (t.adds.length) { const rel = hpxPath(idx.minOrder, t.npix, "mlt"), f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, encodeMltMeshLayer(MESH_LAYER, MESH_EXTENT, t.adds.map(a => a[0]), t.adds.map(a => a[1]))); rels.push(rel); }
	fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ lat: idx.lat, ellipsoid: idx.ellipsoid, minOrder: idx.minOrder, maxOrder: idx.minOrder, extent: MESH_EXTENT, tiles: rels }));
	fs.writeFileSync(path.join(dir, "drop.json"), JSON.stringify(plans.flatMap(t => t.drops))); return `${dir}:${path.join(dir, "drop.json")}`;
}
/** 木の編集があれば、層 trees を組み直す計画。model＝編集の土台 */
export function treePlan(model, edits) { if (!Object.keys(edits?.trees ?? {}).length) return null; const trees = editedTrees(model, edits); return { features: groupTrees(trees, model.frame), before: model.trees.length, after: trees.length }; }
/** 面 1 つ分の木の計画 → 層 trees だけの MLT を升ごとに。戻り＝patch-meshes.mjs の --swap に渡す文字列（木の編集が無ければ null） */
export async function writeTrees(dir, idx, face, plans, mlt) {
	const list = plans.filter(t => t.trees); if (!list.length) return null; fs.mkdirSync(dir, { recursive: true });
	const order = idx.minOrder, id = n => { const c = cellOf(order, n); return zxyToTileId(order, c.ix, c.iy); }, prefix = path.join(dir, "part"), part = createPart(prefix, { face, order }), full = list.filter(t => t.trees.features.length).sort((a, b) => id(a.npix) - id(b.npix));
	if (full.length && !fs.existsSync(mlt)) throw new Error(`木を直すには mlt が要ります（cargo install mlt --locked）。見た所：${mlt}`);
	for (const t of full) await part.mvt(t.npix, Buffer.from(encodeHpxVt([{ name: TREE_LAYER, extent: TREE_EXTENT, features: t.trees.features.map(f => ({ type: "point", parts: [f.xy], props: { kind: f.kind, h: f.h, ...(f.d ? { d: f.d } : {}), ...(f.ground === null ? {} : { ground: f.ground }) } })) }])), TREE_EXTENT, TREE_LAYER);   // 焼きの道具（bake-osm-trees.mjs）と同じ書き方
	(await part.convert(mlt))?.close(); for (const t of full) part.put(t.npix, HEAD_CONV); part.finish({ layers: [TREE_LAYER], extent: TREE_EXTENT, format: "mlt" });
	const built = openPart(prefix); for (const t of list) fs.writeFileSync(path.join(dir, `${t.name}.mlt`), t.trees.features.length ? built.build(t.npix, null) : new Uint8Array()); built.close(); return `${TREE_LAYER}:${dir}`;
}
/** 計画どおりなら、層ごとの数はこうなる */
export const wanted = (before, plan) => ({ ...before, [FLAT_LAYER]: (before[FLAT_LAYER] ?? 0) - plan.dropFlat, [MESH_LAYER]: (before[MESH_LAYER] ?? 0) - (plan.drops.length - plan.dropFlat) + plan.adds.length, ...(plan.trees ? { [TREE_LAYER]: plan.trees.features.length } : {}) });
export function checkCounts(name, want, got) { for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) if ((want[k] ?? 0) !== (got[k] ?? 0)) throw new Error(`タイル ${name} の層 ${k} の数が合わない（${got[k] ?? 0}・${want[k] ?? 0} のはず）`); }
