// 升 1 枚を、LoD1 か LoD2 の形で書き出す。編集があれば当てた後の形で出す。置き場は読むだけ。
//   MLT      ：EqualTiles の同じ升に、そのまま置ける 1 枚。木や橋の層と LoD0（足形）はバイト列のまま
//   3D Tiles ：tileset.json と GLB（src/tiles3d.ts）を 1 つの ZIP に。段を 2 つ渡すと、遠くは粗い段・近くは細かい段
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { CORE_SCRIPTS } from "./setup.mjs";
import { run, sha256 } from "./publish.mjs";
import { cellName, cellPlan, editSource, treePlan, structPlan, writeStructs, writePlans, writeTrees, wanted, lessSame, checkCounts, counts, modelOf } from "./cell.mjs";
import { readVersion } from "./history.mjs";
import { cellOf } from "../../ortho-core/src/healpix.ts";
import { atLevel } from "../src/level.ts";
import { cellNow, lostNotes, zipTileset } from "../src/cellops.ts";

/** 編集の土台：いまのタイルか、戻す版 */
export async function openCell(store, order, npix, edits) {
	const cur = await store.tile(order, npix); if (edits && edits.sha !== sha256(cur.bytes)) throw new Error("タイルが置き場で変わった。開き直してください");
	const bytes = edits?.restore ? (await readVersion(store, order, npix, edits.restore.v)).bytes : cur.bytes;
	return { bytes, ...cellNow(modelOf(bytes, order, npix), edits) };
}

export async function exportMlt({ store, npix, edits = null, level, dir, log = () => {}, mlt = path.join(os.homedir(), ".cargo/bin/mlt") }) {
	if (!store.patchIndex) await store.refresh(); const idx = store.patchIndex, order = idx.minOrder, name = cellName(order, npix), c = await openCell(store, order, npix, edits), r = atLevel(c.shapes, level); if (!r.shapes.length) throw new Error("書き出す建物が無い");
	const was = new Map(c.model.buildings.map(b => [b.id, b.mesh])), src = new Map(c.model.buildings.map(b => [b.id, b.props.source])), srcOf = id => { const it = edits?.items?.[id]; return it ? editSource(it, src.get(id) ?? it.was) : src.get(id); }, now = new Map(r.shapes.map(s => [s.id, s.mesh])), plan = cellPlan(order, npix, [...[...was].filter(([id, m]) => now.get(id) !== m).map(([id]) => [id, now.get(id) ?? null, srcOf(id)]), ...[...now].filter(([id]) => !was.has(id)).map(([id, m]) => [id, m, srcOf(id)])]); plan.trees = treePlan(c.model, edits); plan.structs = structPlan(c.bytes, order, npix, edits);
	let bytes = c.bytes;
	if (plan.adds.length || plan.drops.length || plan.trees || plan.structs) {
		if (plan.dropFlat && !fs.existsSync(mlt)) throw new Error(`LoD0 の建物を外すには mlt が要ります（cargo install mlt --locked）。見た所：${mlt}`);
		fs.rmSync(dir, { recursive: true, force: true }); const live = path.join(dir, "live"), prev = path.join(dir, "prev"), out = path.join(dir, "out"), face = cellOf(order, npix).face; for (const d of [live, prev]) fs.mkdirSync(d, { recursive: true });
		fs.writeFileSync(path.join(live, `${name}.mlt`), c.bytes ?? new Uint8Array()); fs.writeFileSync(path.join(prev, "index.json"), JSON.stringify({ ...idx, faces: [], cover: { ...idx.cover, cells: [] } }));   // 空の束に当てる＝面の束を写さない
		const swaps = [await writeTrees(path.join(dir, "trees"), idx, face, [plan], mlt), ...writeStructs(path.join(dir, "structs"), [plan])].filter(Boolean); log(`${plan.adds.length} 棟の形を入れ替える`); await run(process.execPath, [path.join(CORE_SCRIPTS, "patch-meshes.mjs"), `--live=${live}`, `--prev=${prev}`, `--face=${face}`, `--out=${out}`, `--mlt=${mlt}`, `--add=${writePlans(path.join(dir, "add"), idx, [plan])}`, ...swaps.map(s => `--swap=${s}`)], { log, env: { HPX_AUTHALIC: idx.lat === "authalic" ? "1" : "0" } });
		bytes = new Uint8Array(fs.readFileSync(path.join(out, `${name}.mlt`))); checkCounts(name, lessSame(out, name, wanted(counts(c.bytes), plan)), counts(bytes));
	}
	return { name: `norder${order}-${name}-lod${level}.mlt`, type: "application/octet-stream", bytes: new Uint8Array(bytes), buildings: r.shapes.length, structures: c.structures.length, trees: c.trees.length, notes: lostNotes(r) };
}

/** levels＝粗い順（[1]・[2]・[1, 2]） */
export async function exportTileset({ store, npix, edits = null, levels, attribution = "", log = () => {} }) {
	if (!store.patchIndex) await store.refresh(); const idx = store.patchIndex, order = idx.minOrder;
	return zipTileset(await openCell(store, order, npix, edits), { order, name: cellName(order, npix), levels, copyright: [idx.attribution, attribution].filter(Boolean).join(" · "), log });
}
