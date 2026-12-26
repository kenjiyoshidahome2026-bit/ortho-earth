// 升 1 枚を、LoD1 か LoD2 の形で書き出す。編集があれば当てた後の形で出す。置き場は読むだけ。
//   MLT      ：EqualTiles の同じ升に、そのまま置ける 1 枚。木や橋の層と LoD0（足形）はバイト列のまま
//   3D Tiles ：tileset.json と GLB（src/tiles3d.ts）を 1 つの ZIP に。段を 2 つ渡すと、遠くは粗い段・近くは細かい段
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { zipSync, strToU8 } from "fflate";
import { CORE_SCRIPTS } from "./setup.mjs";
import { run, sha256 } from "./publish.mjs";
import { cellName, cellPlan, treePlan, structPlan, writeStructs, writePlans, writeTrees, wanted, checkCounts, counts, modelOf } from "./cell.mjs";
import { readVersion } from "./history.mjs";
import { cellOf } from "../../ortho-core/src/healpix.ts";
import { loadGeoid, geoidHeight } from "../../ortho-core/src/geoid.ts";
import { atLevel, editedShapes, editedStructures, editedTrees, nearGround, treeMesh, writeTileset } from "../src/index.ts";

/** 編集の土台：いまのタイルか、戻す版 */
export async function openCell(store, order, npix, edits) {
	const cur = await store.tile(order, npix); if (edits && edits.sha !== sha256(cur.bytes)) throw new Error("タイルが置き場で変わった。開き直してください");
	const bytes = edits?.restore ? (await readVersion(store, order, npix, edits.restore.v)).bytes : cur.bytes, model = modelOf(bytes, order, npix);
	return { bytes, model, shapes: editedShapes(model, edits ?? null), trees: editedTrees(model, edits ?? null), structures: editedStructures(model, edits ?? null) };
}
const lost = r => [r.dropped.length ? `建物に載る部品 ${r.dropped.length} 個は LoD1 に含めない` : null, r.kept.length ? `足形を取れない ${r.kept.length} 棟は元の形のまま` : null].filter(Boolean);

export async function exportMlt({ store, npix, edits = null, level, dir, log = () => {}, mlt = path.join(os.homedir(), ".cargo/bin/mlt") }) {
	if (!store.patchIndex) await store.refresh(); const idx = store.patchIndex, order = idx.minOrder, name = cellName(order, npix), c = await openCell(store, order, npix, edits), r = atLevel(c.shapes, level); if (!r.shapes.length) throw new Error("書き出す建物が無い");
	const was = new Map(c.model.buildings.map(b => [b.id, b.mesh])), now = new Map(r.shapes.map(s => [s.id, s.mesh])), plan = cellPlan(order, npix, [...[...was].filter(([id, m]) => now.get(id) !== m).map(([id]) => [id, now.get(id) ?? null]), ...[...now].filter(([id]) => !was.has(id))]); plan.trees = treePlan(c.model, edits); plan.structs = structPlan(c.bytes, order, npix, edits);
	let bytes = c.bytes;
	if (plan.adds.length || plan.drops.length || plan.trees || plan.structs) {
		if (plan.dropFlat && !fs.existsSync(mlt)) throw new Error(`LoD0 の建物を外すには mlt が要ります（cargo install mlt --locked）。見た所：${mlt}`);
		fs.rmSync(dir, { recursive: true, force: true }); const live = path.join(dir, "live"), prev = path.join(dir, "prev"), out = path.join(dir, "out"), face = cellOf(order, npix).face; for (const d of [live, prev]) fs.mkdirSync(d, { recursive: true });
		fs.writeFileSync(path.join(live, `${name}.mlt`), c.bytes ?? new Uint8Array()); fs.writeFileSync(path.join(prev, "index.json"), JSON.stringify({ ...idx, faces: [], cover: { ...idx.cover, cells: [] } }));   // 空の束に当てる＝面の束を写さない
		const swaps = [await writeTrees(path.join(dir, "trees"), idx, face, [plan], mlt), ...writeStructs(path.join(dir, "structs"), [plan])].filter(Boolean); log(`${plan.adds.length} 棟の形を入れ替える`); await run(process.execPath, [path.join(CORE_SCRIPTS, "patch-meshes.mjs"), `--live=${live}`, `--prev=${prev}`, `--face=${face}`, `--out=${out}`, `--mlt=${mlt}`, `--add=${writePlans(path.join(dir, "add"), idx, [plan])}`, ...swaps.map(s => `--swap=${s}`)], { log, env: { HPX_AUTHALIC: idx.lat === "authalic" ? "1" : "0" } });
		bytes = new Uint8Array(fs.readFileSync(path.join(out, `${name}.mlt`))); checkCounts(name, wanted(counts(c.bytes), plan), counts(bytes));
	}
	return { name: `norder${order}-${name}-lod${level}.mlt`, type: "application/octet-stream", bytes: new Uint8Array(bytes), buildings: r.shapes.length, structures: c.structures.length, trees: c.trees.length, notes: lost(r) };
}

/** levels＝粗い順（[1]・[2]・[1, 2]） */
export async function exportTileset({ store, npix, edits = null, levels, attribution = "", log = () => {} }) {
	if (!store.patchIndex) await store.refresh(); const idx = store.patchIndex, order = idx.minOrder, name = cellName(order, npix), c = await openCell(store, order, npix, edits), notes = [], parts = [], near = nearGround(c.model.buildings), extra = [...c.structures.map(s => ({ id: s.id, mesh: s.mesh, kind: s.layer })), ...c.trees.map(t => ({ id: t.id, mesh: treeMesh(t, t.ground === null ? near(t) : 0), kind: "trees" }))]; let buildings = 0;
	for (const l of levels) { log(`LoD${l} の形をそろえる`); const r = atLevel(c.shapes, l); notes.push(...lost(r)); parts.push({ name: `lod${l}`, shapes: [...r.shapes, ...extra] }); buildings = r.shapes.length; }
	await loadGeoid(); log("3D Tiles を組む"); const copyright = [idx.attribution, attribution].filter(Boolean).join(" · "), files = writeTileset(parts, c.model.frame, { geoid: geoidHeight, copyright });
	const made = [...files].map(([f, b]) => [f, [b, { level: f.endsWith(".glb") ? 6 : 0 }]]);
	return { name: `norder${order}-${name}-${levels.map(l => `lod${l}`).join("-")}-3dtiles.zip`, type: "application/zip", bytes: zipSync(Object.fromEntries([...made, ["ATTRIBUTION.txt", strToU8(copyright + "\n")]])), buildings, structures: c.structures.length, trees: c.trees.length, notes, files };
}
