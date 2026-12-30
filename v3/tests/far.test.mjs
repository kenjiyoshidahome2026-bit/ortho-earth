// 遠い建物用の軽い束：立体 → 積んだ箱（tools/make-far-buildings.mjs）と、読む側。
import test from "node:test";
import assert from "node:assert/strict";
import { buildBuildings } from "../src/buildings.ts";
import { FAR, TALL } from "../src/style.ts";
import { overhead, pickBuilding } from "../src/pick.ts";
import { outline, simplify, splitHeights, toBoxes } from "../tools/make-far-buildings.mjs";

const SIDE = (6371000 * Math.sqrt(Math.PI / 3)) / 4096;
/** 箱を並べた立体（m）：[x0, y0, x1, y1, 高さ] */
const solid = (...boxes) => {
	const xy = [],
		z = [],
		tris = [];
	for (const [a, b, c, d, h] of boxes) {
		const n = z.length;
		for (const [x, y] of [
			[a, b],
			[c, b],
			[c, d],
			[a, d],
		]) {
			xy.push(0.4 + x / SIDE, 0.4 + y / SIDE);
			z.push(h);
		}
		tris.push(n, n + 1, n + 2, n, n + 2, n + 3);
	}
	return {
		xy: Float32Array.from(xy),
		z: Float32Array.from(z),
		tris: Uint32Array.from(tris),
		ground: 5.4,
		props: () => ({ source: "plateau" }),
	};
};
const area = (r) =>
	(r.reduce((s, p, i) => {
		const q = r[(i + 1) % r.length];
		return s + p[0] * q[1] - p[1] * q[0];
	}, 0) /
		2) *
	(SIDE / 4096) ** 2;

test("低層の上に塔が載る棟は、2 つの箱になり、どちらも棟全体の高さを持つ", () => {
	const [low, high, ...more] = toBoxes(solid([0, 0, 60, 40, 20], [10, 10, 30, 30, 120]));
	assert.equal(more.length, 0);
	assert.deepEqual([low.props.height, low.props.min_height, low.props.tall], [20, undefined, 120]);
	assert.deepEqual([high.props.height, high.props.min_height], [120, 20]);
	assert.ok(Math.abs(area(low.rings[0]) - 2400) < 150, `${area(low.rings[0])}`);
	assert.ok(Math.abs(area(high.rings[0]) - 400) < 60);
	assert.deepEqual([low.props.source, low.props.ground], ["plateau", 5]);
});
test("中庭は穴になり、小さすぎる物は捨てる", () => {
	const [b] = toBoxes(solid([0, 0, 50, 15, 30], [0, 35, 50, 50, 30], [0, 15, 15, 35, 30], [35, 15, 50, 35, 30]));
	assert.equal(b.rings.length, 2);
	assert.ok(area(b.rings[0]) > 0 && area(b.rings[1]) < 0);
	assert.deepEqual(toBoxes(solid([0, 0, 2, 2, 9])), []);
});
test("屋根の小さな凹凸では段を分けない・角だけで触れる升は別の輪", () => {
	assert.deepEqual(splitHeights(Float32Array.from({ length: 200 }, (_, i) => 10 + i / 100)).cuts, [0, 200]);
	const r = outline([1, 0, 0, 1], 2, 2);
	assert.equal(r.length, 2);
	assert.ok(r.every((q) => q.length === 4));
	assert.equal(
		simplify(
			[
				[0, 0],
				[1, 0],
				[2, 0],
				[2, 2],
				[0, 2],
			],
			0.1,
		).length,
		4,
	);
});
const box = (props, a = 0.4) => ({
		type: 2,
		props,
		parts: [Float32Array.from([a, a, a + 0.02, a, a + 0.02, a + 0.02, a, a + 0.02])],
		box: [a, a, a + 0.02, a + 0.02],
	}),
	flat = { pixels: 0, at: () => 0 };
const data = {
	heights: async () => flat,
	buildings: async () =>
		new Map([["buildings", { features: [box({ height: 9 }, 0.1), box({ height: 100, name: "full" })], meshes: [] }]]),
	farBuildings: async (_, n) =>
		n % 2 ? null : new Map([["buildings", { features: [box({ height: 100, min_height: 20, tall: 160, name: "far" })], meshes: [] }]]),
};
test("遠いと言われたら軽い束から作り、在ったかどうかを返す。無いタイルは元の束から", async () => {
	const a = await buildBuildings(data, 12, 20797702, undefined, FAR),
		b = await buildBuildings(data, 12, 20797703, undefined, FAR),
		c = await buildBuildings(data, 12, 20797702);
	assert.deepEqual([a.make, b.make, c.make], [FAR, 0, 0]);
	assert.ok(a.vertices.filter((_, i) => i % 5 === 4).every((v) => v === 160));
});
test("引いた所の網には、高い棟だけを入れる。無ければ null", async () => {
	const [far, full] = [
		await buildBuildings(data, 12, 20797702, undefined, FAR | TALL),
		await buildBuildings(data, 12, 20797703, undefined, FAR | TALL),
	];
	assert.deepEqual([far.make, full.make], [FAR | TALL, TALL]);
	assert.ok(full.vertices.length && full.vertices.filter((_, i) => i % 5 === 4).every((v) => v === 100));
	const low = {
		...data,
		farBuildings: async () => null,
		buildings: async () => new Map([["buildings", { features: [box({ height: 9 })], meshes: [] }]]),
	};
	assert.equal(await buildBuildings(low, 12, 20797702, undefined, TALL), null);
});
test("選んだ棟を、作り直した網の中で見つける", async () => {
	const at = { order: 12, npix: 20797702 },
		far = await pickBuilding(data, { ...overhead(await shapeOf(at), { ...at, make: FAR }) }),
		full = await pickBuilding(data, overhead(far.building.shape, { ...at, make: 0 }));
	assert.equal(far.building.props.name, "far");
	assert.equal(far.building.height, 160);
	assert.equal(full.building.props.name, "full");
	assert.notEqual(full.first, far.first);
});
/** 箱の真上の三角形 */
async function shapeOf({ order, npix }) {
	const { tilePoint } = await import("../src/math.ts"),
		at = tilePoint(order, npix);
	return Float64Array.from(
		[
			[0.4, 0.4],
			[0.42, 0.4],
			[0.42, 0.42],
		].flatMap(([x, y]) => at(x, y)),
	);
}
