// /v3/studio：建物の細かさの見分けと、升の枠の段
import assert from "node:assert/strict";
import { test } from "node:test";
import { shapeOf, sortOut } from "../pages/studio/lod.ts";
import { cellName, gridOrder, neighbours } from "../pages/studio/grid.ts";

/** 箱の三角形の列。tilt＝東の辺の屋根を上げる量 */
function box(x, y, w, z0, z1, tilt = 0) {
	const p = (i, j, k) => [x + i * w, y + j * w, k ? z1 + i * tilt : z0],
		quad = (a, b, c, d) => [a, b, c, a, c, d],
		c = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1],
		];
	return [
		...quad(...c.map(([i, j]) => p(i, j, 0))),
		...quad(...c.map(([i, j]) => p(i, j, 1))),
		...c.flatMap(([i, j], n) => {
			const [k, l] = c[(n + 1) % 4];
			return quad(p(i, j, 0), p(k, l, 0), p(k, l, 1), p(i, j, 1));
		}),
	];
}
const kind = (t) => shapeOf(t.length, (i) => t[i]);

test("a flat top is LoD1, a slope or a step is LoD2", () => {
	assert.deepEqual(kind(box(0, 0, 10, 0, 8)), { kind: 1, raised: false });
	assert.equal(kind(box(0, 0, 10, 0, 8, 3)).kind, 2);
	assert.equal(kind([...box(0, 0, 10, 0, 8), ...box(2, 2, 3, 8, 11)]).kind, 2, "a room on the roof");
	assert.equal(kind([...box(0, 0, 20, 0, 8), ...box(2, 2, 1, 8, 14)]).kind, 1, "a chimney does not count");
	assert.equal(kind(box(0, 0, 3, 20, 23)).raised, true);
});
test("a solid on a roof belongs to the building under it", () => {
	const parts = [box(0, 0, 20, 0, 30), box(5, 5, 4, 30, 33), box(100, 0, 4, 30, 33), box(200, 0, 9, 0, 5), box(300, 0, 9, 0, 5)],
		names = ["buildings3d", "buildings3d", "buildings3d", "buildings", "bridges3d"],
		all = parts.flat(),
		v = new Float32Array(all.flatMap(([e, n, z]) => [e, n, 0, z, 30])),
		spans = parts.map((p, i) => ({ first: 36 * i, count: p.length, layer: names[i] }));
	const got = sortOut(v, Uint32Array.from(all.keys()), spans, [1, 0, 0], [0, 1, 0]);
	assert.deepEqual(
		got.map((g) => [g.kind, g.owner]),
		[
			[2, 0],
			[2, 0],
			[1, 2],
			[0, 3],
			[3, 4],
		],
	);
});
test("cells", () => {
	assert.equal(cellName(20797703), "1/2003-1569");
	const near = neighbours(20797703);
	assert.equal(near.length, 8);
	assert.equal(near.filter((n) => n.edge).length, 4);
	assert.equal(gridOrder(2, 1), 0);
	assert.equal(gridOrder(14.9, 1), 12);
	assert.equal(gridOrder(19, 2), 12);
});
