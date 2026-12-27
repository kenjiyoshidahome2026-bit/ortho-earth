// 升の境で親と別れた屋上の部品を、親の升へ移す検定（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { tileAt, tileFrame, buildBox, classifyMesh, emptyEdits, reframe, planStrays, withParts, editedShapes } = await import("../src/index.ts"), { fixStrays } = await import("../node/area.mjs"), { hpxNeighbors } = await import("@ortho-earth/core/healpix");
const O = 12, A = tileAt(O, 139.7528, 35.6852), fa = tileFrame(O, A), rect = (x, y, w, h) => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]];
const edge = fa.toLocal(1, 0.5), B = tileAt(O, ...fa.toLonLat(...fa.toLocal(1.01, 0.5))), fb = tileFrame(O, B); assert.ok(B !== A && hpxNeighbors(O, A).includes(B));
const inB = m => reframe(m, fa, fb), mk = (i, m) => ({ id: `buildings3d|${i}`, layer: "buildings3d", index: i, props: {}, mesh: m, info: classifyMesh(m) }), [ex, ey] = edge;
const box = (x, y, w, h, z, z0 = 0) => buildBox([rect(ex + x, ey + y, w, h)], z, 3, z0);   // x は境からの東向き m（境は斜めだが、向かいの升の側）
// 境をまたぐ 2 つの塔（中心は隣の升）と、その屋上の部品（中心はこの升）。低い棟の上空に掛かる部品・親の無い部品・この升の塔の部品も置く
const cellA = { sha: "a".repeat(64), model: { frame: fa, buildings: [mk(0, box(-20, -20, 18, 18, 8)), mk(1, box(-10, -10, 6, 6, 104, 100)), mk(2, box(-10, 60, 6, 6, 84, 80)), mk(3, box(-300, 0, 20, 20, 50)), mk(4, box(-295, 5, 6, 6, 53, 50)), mk(5, box(-400, 0, 6, 6, 60, 50)), mk(6, box(-12, -60, 8, 8, 64, 60))] } };
const cellB = { sha: "b".repeat(64), model: { frame: fb, buildings: [mk(0, inB(box(-15, -15, 60, 40, 100))), mk(1, inB(box(-15, 50, 60, 40, 80))), mk(2, inB(box(-20, -80, 80, 40, 20))), mk(3, inB(box(-15, -70, 50, 25, 60, 20)))] } };
const m = cellA.model.buildings[1].mesh, back = reframe(inB(m), fb, fa); m.p.forEach((v, i) => assert.ok(Math.abs(v - back.p[i]) < 1e-6)); assert.equal(back.ground, m.ground);
const roofed = emptyEdits(O, B, cellB.sha); roofed.items["buildings3d|1"] = { mesh: cellB.model.buildings[1].mesh, how: "lidar" };
const p = planStrays({ npix: A, model: cellA.model, edits: null }, [{ npix: B, model: cellB.model, edits: roofed }]);
assert.deepEqual(p.strays.map(s => [s.id, s.to, s.owner, s.how]), [["buildings3d|1", B, "buildings3d|0", "move"], ["buildings3d|2", B, "buildings3d|1", "drop"], ["buildings3d|6", B, "buildings3d|2", "move"]]); assert.deepEqual(p.none, ["buildings3d|5"]); assert.deepEqual(p.own, [{ id: "buildings3d|4", owner: "buildings3d|3", how: "join" }]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strays-")), F = (d, n) => path.join(tmp, d, `${n}.json`), J = (d, n) => JSON.parse(fs.readFileSync(F(d, n))); try {
	fs.mkdirSync(path.join(tmp, "edits")); fs.mkdirSync(path.join(tmp, "reports")); fs.writeFileSync(F("edits", B), JSON.stringify(roofed)); fs.writeFileSync(F("reports", B), JSON.stringify({ sha: cellB.sha, made: "0" }));
	const go = apply => fixStrays({ npixs: [A], work: tmp, read: async n => n === A ? cellA : n === B ? cellB : null, apply }), want = { cells: 2, moved: 2, dropped: 1, own: 0, none: 1, outside: [B] };
	assert.deepEqual(await go(false), want); assert.ok(!fs.existsSync(F("edits", A)), "数えるだけなら書かない"); assert.deepEqual(await go(true), want);
	const a = editedShapes(cellA.model, J("edits", A)), b = editedShapes(cellB.model, J("edits", B)); assert.deepEqual(a.map(s => s.id), ["buildings3d|0", "buildings3d|3", "buildings3d|4", "buildings3d|5"]); assert.equal(b.length, 6); const moved = b.find(s => s.id === "new|1"); assert.equal(moved.raised, true); assert.deepEqual(moved.mesh, inB(m)); assert.notEqual(J("reports", B).made, "0");
	const e = fs.readFileSync(F("edits", B), "utf8"); fs.rmSync(F("strays", B)); assert.deepEqual(await go(true), want); assert.equal(fs.readFileSync(F("edits", B), "utf8"), e, "やり直しても 2 重に足さない");
	{	// 輪の形の部品（中心に屋根が無い）・組み直した棟に載る部品（屋根にもう入っている物は外す・屋根の上の物は足す）
		const one = (bs, items) => planStrays({ npix: A, model: { frame: fa, buildings: bs }, edits: { items } }, []), c0 = [mk(0, box(0, 0, 10, 40, 20)), mk(1, box(8, 5, 12, 6, 23, 20))];
		assert.deepEqual(one(c0, {}).own, [{ id: "buildings3d|1", owner: "buildings3d|0", how: "join" }], "半分張り出した部品"); const re = z => ({ "buildings3d|0": { mesh: null, how: "lidar" }, "new|1": { mesh: box(0, 0, 40, 40, z), how: "lidar" } });
		assert.deepEqual(one(c0, re(20)).own.map(o => [o.owner, o.how]), [["new|1", "join"]]); assert.deepEqual(one(c0, re(23)).own.map(o => [o.owner, o.how]), [["new|1", "drop"]]); assert.deepEqual(one(c0, re(8)).none, ["buildings3d|1"]);
	}
	{	// 広い屋根の小さな塔屋も LoD2・アンテナと低い段は LoD1 のまま
		const on = (s, h) => withParts(box(0, 0, 60, 60, 30), [box(10, 10, s, s, 30 + h, 30)]); assert.equal(classifyMesh(on(5, 4)).lod, 2); assert.equal(classifyMesh(on(1, 9)).lod, 1); assert.equal(classifyMesh(on(5, 1)).lod, 1);
	}
	{	// 部品を親とまとめる
		const dir = path.join(tmp, "m"), G = (d, n) => path.join(dir, d, `${n}.json`), K = (d, n) => JSON.parse(fs.readFileSync(G(d, n))); fs.mkdirSync(path.join(dir, "edits"), { recursive: true }); fs.writeFileSync(G("edits", B), JSON.stringify(roofed));
		const run = () => fixStrays({ npixs: [A], work: dir, read: async n => n === A ? cellA : n === B ? cellB : null, apply: true, merge: true }); assert.equal((await run()).own, 1); await run();
		const x = editedShapes(cellA.model, K("edits", A)), y = editedShapes(cellB.model, K("edits", B)); assert.deepEqual(x.map(s => s.id), ["buildings3d|0", "buildings3d|3", "buildings3d|5"]); assert.equal(y.length, 4, "新しい棟を足さずに親へ入る");
		const top = s => Math.max(...s.mesh.p.filter((_, i) => i % 3 === 2)); assert.equal(top(x[1]), 53); assert.equal(x[1].raised, false); assert.equal(x[1].lod, 2, "屋上に立体がある箱は LoD2"); assert.equal(top(y.find(s => s.id === "buildings3d|0")), 104); assert.equal(top(y.find(s => s.id === "buildings3d|2")), 64);
	}
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log("✓ bldgedit：升の境で親と別れた屋上の部品を、親の升へ移す");
