// 高さの記録が無い建物：小さい足形は低く、ほかは 10 m。記録が在ればそのまま
import assert from "node:assert/strict";
import test from "node:test";
import { assumed, buildBuildings } from "../src/buildings.ts";
import { tileSide } from "../src/math.ts";
import { BUILDINGS, TALL } from "../src/style.ts";

const ORDER = 12,
	SIDE = tileSide(ORDER),
	ring = (x, y, w, h, hole = false) => {
		const a = x / SIDE,
			b = y / SIDE,
			c = (x + w) / SIDE,
			d = (y + h) / SIDE;
		return hole ? [a, b, a, d, c, d, c, b] : [a, b, c, b, c, d, a, d];
	},
	box = (x, parts, props = {}) => ({
		type: 2,
		parts: parts.map((p) => Float32Array.from(p)),
		box: [x / SIDE, 0, (x + 20) / SIDE, 20 / SIDE],
		props: { ground: 5, ...props },
	}),
	tops = async (features, make = 0) => {
		const data = {
				farBuildings: async () => null,
				buildings: async () => new Map([["buildings", { features, meshes: [] }]]),
				heights: async () => ({ at: () => 5 }),
			},
			spans = [],
			b = await buildBuildings(data, ORDER, 1234, spans, make),
			v = new DataView(b.vertices.buffer);
		return spans
			.map((s) => {
				let top = -Infinity;
				for (let i = s.first; i < s.first + s.count; i++) top = Math.max(top, v.getFloat32(b.indices[i] * 20 + 12, true));
				return [s.props().name, top];
			})
			.sort((p, q) => (p[0] < q[0] ? -1 : 1))
			.map((p) => p[1]);
	};

test("50 m² 未満は 3 m、ほかは 10 m。穴は広さから引く", () => {
	assert.equal(assumed([ring(0, 0, 7, 7)], SIDE), BUILDINGS.smallHeight);
	assert.equal(assumed([ring(0, 0, 7.2, 7.2)], SIDE), BUILDINGS.defaultHeight);
	assert.equal(assumed([ring(0, 0, 10, 10), ring(1, 1, 8, 8, true)], SIDE), BUILDINGS.smallHeight);
});
test("描いた箱の屋根も同じ高さ。記録の在る小さい棟は変わらない", async () => {
	assert.deepEqual(
		await tops([
			box(100, [ring(100, 0, 5, 5)], { name: "a" }),
			box(200, [ring(200, 0, 20, 20)], { name: "b" }),
			box(300, [ring(300, 0, 5, 5)], { name: "c", height: 30 }),
			box(400, [ring(400, 0, 5, 5)], { name: "d", min_height: 6 }),
		]),
		[3, 10, 30, 6.5],
	);
});
test("高い棟だけを作る時は、高さの無い棟を外す", async () => {
	assert.deepEqual(
		await tops([box(100, [ring(100, 0, 5, 5)], { name: "a" }), box(200, [ring(200, 0, 5, 5)], { name: "b", height: 200 })], TALL),
		[200],
	);
});
const house = (x, high) => {
	const a = x / SIDE,
		b = (x + 10) / SIDE,
		d = 10 / SIDE; // 床と、平らな屋根
	return {
		ground: 5,
		xy: Float32Array.from([a, 0, b, 0, b, d, a, d, a, 0, b, 0, b, d, a, d]),
		z: Float32Array.from([0, 0, 0, 0, high, high, high, high]),
		tris: Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7]),
		props: () => ({ name: "m" }),
	};
};
const around = async (features, meshes) => {
	const spans = [],
		data = {
			farBuildings: async () => null,
			buildings: async () =>
				new Map([
					["buildings", { features, meshes: [] }],
					["buildings3d", { features: [], meshes }],
				]),
			heights: async () => ({ at: () => 5 }),
		},
		b = await buildBuildings(data, ORDER, 1234, spans),
		v = new DataView(b.vertices.buffer),
		s = spans.find((q) => q.props().name === "x");
	let top = -Infinity;
	for (let i = s.first; i < s.first + s.count; i++) top = Math.max(top, v.getFloat32(b.indices[i] * 20 + 12, true));
	return Math.round(top * 10) / 10;
};
test("50 m² 以上で高さの無い棟は、100 m 以内の似た広さの建物に合わせる", async () => {
	const x = box(300, [ring(300, 0, 10, 10)], { name: "x" });
	assert.equal(await around([x], [house(270, 5), house(330, 6), house(350, 7)]), 6); // 立体の屋根の中央の値
	assert.equal(await around([x, ...[270, 280, 320].map((a) => box(a, [ring(a, 0, 10, 10)], { height: 4 }))], []), 4); // 高さの在る足形も手本
	assert.equal(await around([x], [house(270, 90), house(330, 90), house(350, 90)]), BUILDINGS.defaultHeight); // 塔に囲まれても、いまより高くしない
	assert.equal(await around([x], [house(270, 3), house(330, 3)]), BUILDINGS.defaultHeight); // 手本が 2 棟では決めない
	assert.equal(await around([x], [house(600, 5), house(620, 5), house(640, 5)]), BUILDINGS.defaultHeight); // 遠い棟は見ない
	assert.equal(
		await around([x, box(280, [ring(280, 0, 5, 5)], { height: 2.5 })], [house(330, 5), house(350, 5)]),
		BUILDINGS.defaultHeight,
	); // 物置は手本にしない
	assert.equal(await around([x, box(280, [ring(280, 0, 40, 40)], { height: 30 })], [house(330, 6), house(340, 6), house(350, 6)]), 6); // 広さの近い棟が先
	const hall = box(300, [ring(300, 0, 20, 20)], { name: "x" });
	assert.equal(await around([hall], [house(270, 4), house(330, 4), house(350, 4)]), BUILDINGS.defaultHeight); // 広い棟は、小さな家には合わせない
});
