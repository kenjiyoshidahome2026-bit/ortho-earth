// 升の 2 つの版の比べ方と、LoD のそろえ方の検定
import assert from "node:assert/strict";
const { buildBox, buildRoof, diffCell, atLevel, roofLevel, joinMesh, zRange, classifyMesh, placeMesh } = await import("../src/index.ts");
const sq = (x, y, w, d = w) => [[[[x, y], [x + w, y], [x + w, y + d], [x, y + d]]]], box = (id, x, y, w, d, h = 6, g = 2) => ({ id, mesh: buildBox(sq(x, y, w, d), h, g) });
{
	const a = [box("s", 0, 0, 10, 10), box("h", 20, 0, 10, 10), box("x", 40, 0, 20, 10), box("m1", 70, 0, 10, 10), box("m2", 80, 0, 10, 10), box("gone", 100, 0, 10, 10), { id: "p", mesh: buildBox(sq(2, 2, 3), 9, 2, 6), raised: true }];
	const b = [{ id: "s2", mesh: { ...a[0].mesh, p: [...a[0].mesh.p] } }, box("h", 20, 0, 10, 10, 9), box("x1", 40, 0, 10, 10), box("x2", 50, 0, 10, 10), box("m", 70, 0, 20, 10), box("new", 130, 0, 10, 10), box("touch", 110, 0, 5, 10)];
	const d = diffCell(a, b);
	assert.equal(d.same, 1); assert.deepEqual(d.changed, [{ before: ["h"], after: ["h"] }]); assert.deepEqual(d.split, [{ before: ["x"], after: ["x1", "x2"] }]); assert.deepEqual(d.merged, [{ before: ["m1", "m2"], after: ["m"] }]); assert.deepEqual(d.regrouped, []);
	assert.deepEqual(d.removed, ["gone"]); assert.deepEqual(d.added.sort(), ["new", "touch"], "隣と接しているだけの棟はつながない"); assert.deepEqual(d.parts, { added: 0, removed: 1 });
	const same = diffCell(b, b); assert.equal(same.same, b.length); assert.equal(same.changed.length + same.added.length + same.removed.length, 0);
	const far = diffCell([box("a", 0, 0, 10, 10)], [{ id: "a", mesh: placeMesh(box("a", 0, 0, 10, 10).mesh, 8, 0) }]); assert.deepEqual([far.removed, far.added], [["a"], ["a"]], "半分より動いたら別の棟");
}
{
	const house = { id: "h", mesh: buildRoof(sq(0, 0, 10), { kind: "gable", eave: 6, rise: 4 }, 3), lod: 2 }, tower = { id: "t", mesh: joinMesh(buildBox(sq(30, 0, 20), 10, 3), buildBox(sq(38, 8, 2), 40, 3)), lod: 2 };
	const flat = { ...box("b", 60, 0, 10, 10), lod: 1 }, part = { id: "p", mesh: buildBox(sq(33, 3, 3), 13, 3, 10), lod: 1, raised: true }, bridge = { id: "o", mesh: buildBox(sq(90, 0, 10), 9, 3, 5), lod: 1, raised: true };
	assert.ok(Math.abs(roofLevel(house.mesh) - 8) < 0.7, "切妻は軒と棟の間"); assert.ok(Math.abs(roofLevel(tower.mesh) - 10) < 0.01, "細い塔に引っ張られない");
	const r = atLevel([house, tower, flat, part, bridge], 1); assert.deepEqual(r.dropped, ["p"]); assert.deepEqual(r.kept, []); assert.deepEqual(r.shapes.map(s => s.id), ["h", "t", "b", "o"]);
	assert.ok(r.shapes.every(s => classifyMesh(s.mesh).lod === 1)); assert.equal(r.shapes[0].mesh.ground, 3); assert.equal(r.shapes[2], flat, "箱はそのまま"); assert.deepEqual(zRange(r.shapes[3].mesh), [5, 9]);
	assert.equal(atLevel([house, part], 2).shapes[0], house);
}
console.log("✓ bldgedit：版の比べ方・LoD のそろえ方");
