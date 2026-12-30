// 線に沿う名前：つなぎ方・読む束と層・頼む段。
import test from "node:test";
import assert from "node:assert/strict";
import { chain, buildStreets } from "../src/streets.ts";
import { STREETS } from "../src/style.ts";

test("同じ名前の線は、向きが違っても端でつながる。3 本が集まる所ではつながない", () => {
	const joined = chain([
		[0, 0, 0.1, 0],
		[0.2, 0, 0.1, 0],
		[0.2, 0, 0.3, 0.1],
	]);
	assert.equal(joined.length, 1);
	const xs = joined[0].filter((_, i) => i % 2 === 0);
	assert.deepEqual(xs[0] < xs[3] ? xs : xs.reverse(), [0, 0.1, 0.2, 0.3]);
	assert.equal(
		chain([
			[0, 0, 0.1, 0],
			[0.1, 0, 0.2, 0],
			[0.1, 0, 0.1, 0.1],
		]).length,
		3,
	);
	assert.equal(chain([[0, 0, 0.1, 0, 0.1, 0.1, 0, 0]]).length, 1, "a ring stays as it is");
	assert.equal(
		chain([
			[0, 0, 0.1, 0],
			[0.1, 0, 0, 0],
		]).length,
		1,
		"two halves of a ring",
	);
});
test("名前の在る道と川だけを、位置（m）にして渡す", async () => {
	const f = (props, parts, type = 1) => ({ type, props, parts: parts.map((p) => Float32Array.from(p)) });
	const data = {
		heights: async () => ({ at: () => 30 }),
		named: async () => [
			[
				"roads",
				{
					features: [
						f({ kind: "major_road", name: "通り", "name:en": "Street", ref: "1" }, [[0, 0, 0.5, 0]]),
						f({ kind: "major_road", name: "通り" }, [[0.5, 0, 1, 0]]),
						f({ kind: "minor_road" }, [[0, 0, 1, 1]]),
						f({ kind: "path", name: "小道" }, [[0, 0, 1, 1]]),
					],
				},
			],
			[
				"water",
				{ features: [f({ kind: "river", name: "川" }, [[0, 1, 1, 1]]), f({ kind: "lake", name: "湖" }, [[0, 0, 1, 0, 1, 1]], 2)] },
			],
		],
	};
	const out = await buildStreets(data, 10, 5);
	assert.deepEqual(
		out.filter((s) => s.signs).map((s) => [s.signs, s.line.length / 3]),
		[[[{ text: "1", kind: "plain" }], 2]],
	);
	out.splice(
		out.findIndex((s) => s.signs),
		1,
	);
	assert.deepEqual(
		out.map((s) => [s.names.name, STREETS[s.kind].layer, s.line.length / 3]),
		[
			["通り", "roads", 3],
			["川", "water", 2],
		],
	);
	assert.deepEqual(out[0].names, { name: "通り", "name:en": "Street" });
	assert.ok(Math.abs(Math.hypot(...out[0].line.slice(0, 3)) - 6.37e6) < 2e4);
});
