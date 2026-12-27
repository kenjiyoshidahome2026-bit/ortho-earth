// 升の中の二重（隠れた棟・同じ場所の同じ建物）を外す検定（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { tileAt, tileFrame, buildBox, buildRoof, classifyMesh, emptyEdits, editedShapes, solidOf, hiddenIn } = await import("../src/index.ts"), { fixDoubles } = await import("../node/area.mjs");
const O = 12, A = tileAt(O, 139.7528, 35.6852), frame = tileFrame(O, A), rect = (x, y, w, h) => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]], box = (x, y, w, h, z, z0 = 0) => buildBox([rect(x, y, w, h)], z, 3, z0);
const list = [
	box(0, 0, 20, 20, 10), box(1, 1, 18, 18, 0.05), box(5, 5, 4, 4, 6),   // 0：箱　1：下の床板　2：中に隠れた箱
	box(100, 0, 20, 20, 10), buildRoof([rect(100, 0, 20, 20)], { kind: "gable", eave: 9, rise: 2 }, 3),   // 3・4：同じ建物の箱と切妻
	box(200, 0, 20, 20, 10), box(200, 0, 20, 20, 25),   // 5：低い箱は高い箱の中　6
	box(300, 0, 20, 20, 10), box(300, 0, 20, 20, 20, 10),   // 7・8：上下に積まれた物
	box(400, 0, 20, 20, 10), box(420, 0, 20, 20, 10),   // 9・10：隣り合う別の建物
	box(500, 0, 20, 20, 10), box(503, 0, 20, 20, 10.5),   // 11・12：重なりが 9 割に届かない
];
const cell = { sha: "a".repeat(64), model: { frame, buildings: list.map((m, i) => ({ id: `buildings3d|${i}`, layer: "buildings3d", index: i, props: {}, mesh: m, info: classifyMesh(m) })) } };
assert.equal(hiddenIn(solidOf(list[2], frame), solidOf(list[0], frame)), true); assert.equal(hiddenIn(solidOf(list[0], frame), solidOf(list[2], frame)), false);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "doubles-")), J = d => JSON.parse(fs.readFileSync(path.join(tmp, d, `${A}.json`))); try {
	const go = apply => fixDoubles({ cell, npix: A, work: tmp, apply }), a = go(false); assert.ok(!fs.existsSync(path.join(tmp, "edits")), "数えるだけなら書かない");
	assert.deepEqual(go(true), a); const text = fs.readFileSync(path.join(tmp, "edits", `${A}.json`), "utf8"); assert.deepEqual(go(true), a); assert.equal(fs.readFileSync(path.join(tmp, "edits", `${A}.json`), "utf8"), text, "やり直しても同じ");
	const ids = editedShapes(cell.model, J("edits")).map(s => +s.id.split("|")[1]); assert.deepEqual(ids, [0, 4, 6, 7, 8, 9, 10, 11, 12]);
	const D = J("doubles"); assert.deepEqual(D.removed.map(r => [r.id, r.by]).sort(), [["buildings3d|1", "buildings3d|0"], ["buildings3d|2", "buildings3d|0"], ["buildings3d|3", "buildings3d|4"], ["buildings3d|5", "buildings3d|6"]]); assert.deepEqual(D.removed.find(r => r.id === "buildings3d|3").mesh, list[3], "外した形を残す");
	assert.deepEqual(D.left.map(d => d.kind).sort(), ["partial", "stacked"]); assert.deepEqual(J("before-doubles").items, {});
	const e = emptyEdits(O, A, cell.sha), tmp2 = path.join(tmp, "b"); e.items["buildings3d|3"] = { mesh: list[3], how: "lidar" }; fs.mkdirSync(path.join(tmp2, "edits"), { recursive: true }); fs.writeFileSync(path.join(tmp2, "edits", `${A}.json`), JSON.stringify(e));
	fixDoubles({ cell, npix: A, work: tmp2, apply: true }); const left = editedShapes(cell.model, JSON.parse(fs.readFileSync(path.join(tmp2, "edits", `${A}.json`)))).map(s => s.id); assert.ok(left.includes("buildings3d|3") && !left.includes("buildings3d|4"), "点群から作った形を残す");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log("✓ bldgedit：升の中の二重を外す");
