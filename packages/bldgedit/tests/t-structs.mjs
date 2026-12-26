// 橋など、建物以外の立体の編集：読み・当てる・タイルへの戻し・書き出しの検定（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { openDir, openStore } = await import("../node/store.mjs"), { buildPatch, uploadPatch, sha256 } = await import("../node/publish.mjs"), { exportMlt } = await import("../node/export.mjs"), { modelOf, structPlan } = await import("../node/cell.mjs");
const { writeBundle, sq, LAYERS } = await import("./bundle.mjs"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), { encodeMltMeshLayer } = await import("../../tile-formats/src/mlt-mesh.ts"), { decodeMLT } = await import("../node/setup.mjs"), B = await import("../src/index.ts");
const O = 12, A = B.tileAt(O, 139.767, 35.681), F = cellOf(O, A).face, fr = B.tileFrame(O, A), layer = (name, ms) => encodeMltMeshLayer(name, 16384, ms.map(m => B.toTileMesh(m, fr)), ms.map(m => m.ground)), raw = (bytes, i) => { const f = decodeMLT(new Uint8Array(bytes)).bridges3d.features[i]; return JSON.stringify([[...f.geom.coords], [...f.geom.mesh.z], [...f.geom.mesh.tris], f.props.ground]); };
assert.deepEqual(["bridges3d|0", "new-bridges3d|2", "tunnels3d|1", "buildings3d|0", "new-buildings3d|0", "new|1", "trees|0"].map(B.structLayer), ["bridges3d", "bridges3d", "tunnels3d", null, null, null, null]);
for (const id of ["new-buildings3d|0", "new-trees|0", "bridges|0"]) assert.throws(() => B.checkEdits({ ...B.emptyEdits(O, A, "0".repeat(64)), items: { [id]: { mesh: null, how: "manual" } } }), new RegExp("壊れている"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldgstr-"));
try {
	const box = (x, h, g) => B.buildBox(sq(x, 0, 10), h, g), a0 = Buffer.concat([layer("buildings3d", [box(0, 5, 3)]), layer("bridges3d", [box(50, 2, 4), box(80, 2, 4), box(110, 2, 4)]), layer("tunnels3d", [box(200, 3, 1)])]);
	const live = path.join(tmp, "live"), work = path.join(tmp, "work"), layers = [...LAYERS, "tunnels3d"]; await writeBundle(path.join(live, "buildings"), O, F, [[A, a0]], { layers }); await writeBundle(path.join(live, "buildings-patch"), O, F, [[A, a0]], { layers, replaces: layers, cover: { order: O, cells: [A] } });
	const store = openStore({ read: openDir(live) }), get = async () => (await store.tile(O, A)).bytes, was = await get(), edits = B.emptyEdits(O, A, sha256(was)), m0 = modelOf(was, O, A);
	edits.items = { "bridges3d|1": { mesh: B.placeMesh(m0.structures[1].mesh, 5, 0, 0), how: "manual" }, "bridges3d|2": { mesh: null, how: "manual" }, "new-bridges3d|1": { mesh: box(140, 2, 6), how: "manual" }, "new-bridges3d|2": { mesh: box(170, 2, 6), how: "manual" } };
	assert.deepEqual(B.editedStructures(m0, edits).map(s => s.id), ["bridges3d|0", "bridges3d|1", "tunnels3d|0", "new-bridges3d|1", "new-bridges3d|2"]); assert.equal(B.editedShapes(m0, edits).length, 1, "橋は建物に数えない");
	assert.throws(() => structPlan(was, O, A, { items: { "bridges3d|9": { mesh: null } } }), /無い/);
	const x = await exportMlt({ store, npix: A, edits, level: 2, dir: path.join(tmp, "ex") }); assert.equal(x.structures, 5);
	const built = await buildPatch({ store, edits: [edits], work }); assert.deepEqual(built.tiles[0].structs, ["bridges3d"]); await uploadPatch({ store, built, work }); const b = await get(), m = modelOf(b, O, A); assert.deepEqual(Buffer.from(x.bytes), Buffer.from(b), "書き出しと公開は同じバイト列");
	assert.equal(m.structures.filter(s => s.layer === "bridges3d").length, 4); assert.equal(m.structures.filter(s => s.layer === "tunnels3d").length, 1); assert.equal(m.buildings.length, 1); assert.equal(raw(b, 0), raw(was, 0), "触らない橋は格子の値のまま");
	const br = m.structures.filter(s => s.layer === "bridges3d"), c = i => B.centre(br[i].mesh); assert.ok(Math.abs(c(1)[0] - 90) < 0.1 && Math.abs(c(2)[0] - 145) < 0.1); assert.equal(br[2].mesh.ground, 6);
	const e2 = { ...B.emptyEdits(O, A, sha256(b)), items: Object.fromEntries([0, 1, 2, 3].map(i => [`bridges3d|${i}`, { mesh: null, how: "manual" }])) }; await uploadPatch({ store, built: await buildPatch({ store, edits: [e2], work }), work }); assert.deepEqual(modelOf(await get(), O, A).structures.map(s => s.layer), ["tunnels3d"], "全部消すと層ごと無くなる");
	console.log("✓ bldgedit：橋などの編集（読み・当てる・タイルへの戻し・書き出し）");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
