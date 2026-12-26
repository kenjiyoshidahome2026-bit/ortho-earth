// 木の読み・編集・比べ方・タイルへの戻しの検定（通信なし）。タイルに書く道は mlt が要る＝無い機械では飛ばす
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { openDir, openStore } = await import("../node/store.mjs"), { buildPatch, uploadPatch, sha256 } = await import("../node/publish.mjs"), { exportMlt, exportTileset } = await import("../node/export.mjs"), { modelOf } = await import("../node/cell.mjs");
const { meshTile, writeBundle, sq, LAYERS } = await import("./bundle.mjs"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), B = await import("../src/index.ts");
const O = 12, A = B.tileAt(O, 139.767, 35.681), C = B.tileAt(O, 139.70, 35.69), F = cellOf(O, A).face, fr = B.tileFrame(O, A), tree = (e, n, x = {}) => ({ e, n, ground: 3.5, kind: 1, h: 9, d: 5, ...x });
{
	const g = B.groupTrees([tree(0, 0), tree(8, 0, { ground: null }), tree(0, 50, { kind: 0, h: 12.1, d: 0 })], fr); assert.equal(g.length, 2); assert.deepEqual(g.map(f => [f.kind, f.h, f.d, f.xy.length]), [[0, 12, 0, 1], [1, 9, 5, 2]]); assert.match(g[1].ground, /^(3\.5,|,3\.5)$/);
	assert.throws(() => B.groupTrees([tree(5000, 0)], fr), /升の外/); assert.equal(B.treeInCell(tree(0, 0), fr), true);
	const m = B.treeMesh(tree(10, 20)), b = B.boxOf(m); assert.deepEqual(B.zRange(m)[1], 9); assert.ok(Math.abs(b[2] - b[0] - 5) < 0.3, "樹冠の直径"); assert.equal(m.ground, 3.5); assert.equal(B.treeMesh(tree(0, 0, { ground: null }), 7).ground, 7); assert.ok(B.treeSize(tree(0, 0, { h: 0, d: 0 })).h > 5);
	assert.deepEqual(B.alongLine([0, 0], [20, 0], 8).map(p => p[0]), [0, 8, 16]); assert.deepEqual(B.alongLine([0, 0], [16, 0], 8, true).map(p => p[0]), [8, 16]);
	const t = (id, ...a) => ({ id, ...tree(...a) }), d = B.diffTrees([t("a", 0, 0), t("b", 10, 0), t("c", 20, 0)], [t("x", 0, 0), t("y", 10, 0, { h: 12 }), t("z", 40, 0)]); assert.deepEqual(d, { same: 1, changed: [{ before: "b", after: "y" }], added: ["z"], removed: ["c"] });
	assert.throws(() => B.checkEdits({ ...B.emptyEdits(O, A, "0".repeat(64)), trees: { "trees|0": { e: 0 } } }), /の木/);
}
const mlt = path.join(os.homedir(), ".cargo/bin/mlt"); if (!fs.existsSync(mlt)) { console.log("✓ bldgedit：木（mlt が無いので、タイルに書く道は飛ばした）"); process.exit(0); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldgtree-"));
try {
	const live = path.join(tmp, "live"), work = path.join(tmp, "work"), a0 = meshTile(O, A, [B.buildBox(sq(0, 0, 10), 5, 3)]); await writeBundle(path.join(live, "buildings"), O, F, [[A, a0]]); await writeBundle(path.join(live, "buildings-patch"), O, F, [[C, a0]], { replaces: LAYERS, cover: { order: O, cells: [C] } });
	const store = openStore({ read: openDir(live) }), go = async (n, edit) => { const e = B.emptyEdits(O, n, sha256((await store.tile(O, n)).bytes)); edit(e); const built = await buildPatch({ store, edits: [e], work }); await uploadPatch({ store, built, work }); return built; }, now = async n => modelOf((await store.tile(O, n)).bytes, O, n);
	// 木の層が無い升に足す（建物の層はそのまま）
	const b1 = await go(A, e => { e.trees = { "newtree|1": tree(30, 40), "newtree|2": tree(38, 40, { ground: null }), "newtree|3": tree(-300, -200, { kind: 0, h: 14.25, d: 0, ground: 12 }) }; }); assert.deepEqual(b1.tiles[0].trees, [0, 3]);
	let m = await now(A); assert.equal(m.trees.length, 3); assert.equal(m.buildings.length, 1); assert.equal(m.structures.length, 1); const near = (e, n) => m.trees.find(t => Math.hypot(t.e - e, t.n - n) < 0.5), con = near(-300, -200);
	assert.deepEqual([con.kind, con.h, con.d, con.ground], [0, 14.25, 0, 12]); assert.equal(near(30, 40).ground, 3.5); assert.equal(near(38, 40).ground, null); const idx = JSON.parse(fs.readFileSync(path.join(live, "buildings-patch/index.json"))); assert.ok(idx.layers.includes("trees") && idx.replaces.includes("trees"));
	// 建物と木を一緒に直す・触らない木は動かない
	const keep = near(30, 40), gone = near(38, 40); await go(A, e => { e.trees = { [gone.id]: null, [con.id]: { ...con, h: 20 } }; e.items["buildings3d|0"] = { mesh: B.buildBox(sq(0, 0, 10), 8, 3), how: "manual" }; }); m = await now(A); assert.equal(m.trees.length, 2); assert.equal(near(-300, -200).h, 20); assert.deepEqual([near(30, 40).e, near(30, 40).n], [keep.e, keep.n]); assert.ok(Math.abs(m.buildings[0].info.height - 8) < 0.02);
	// 書き出し：MLT と 3D Tiles
	const e = B.emptyEdits(O, A, sha256((await store.tile(O, A)).bytes)); e.trees = { "newtree|1": tree(60, 60) }; const x = await exportMlt({ store, npix: A, edits: e, level: 1, dir: path.join(tmp, "ex") }); assert.equal(modelOf(x.bytes, O, A).trees.length, 3); assert.equal(x.trees, 3); const z = await exportTileset({ store, npix: A, edits: e, levels: [2] }); assert.equal(z.trees, 3); assert.ok(z.files.get("lod2.glb").length > 3000); assert.equal((await now(A)).trees.length, 2);
	// 全部消すと層ごと無くなる・建物の無い升にも植えられる
	m = await now(A); await go(A, e => { e.trees = Object.fromEntries(m.trees.map(t => [t.id, null])); }); assert.equal((await now(A)).trees.length, 0); const f2 = B.tileFrame(O, A + 1); assert.ok(f2); await go(A + 1, e => { e.trees = { "newtree|1": tree(0, 0) }; }); assert.equal((await now(A + 1)).trees.length, 1);
	console.log("✓ bldgedit：木（読み・編集・比べ方・タイルへの戻し・書き出し）");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
