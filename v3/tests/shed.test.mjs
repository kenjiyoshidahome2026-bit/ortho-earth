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
