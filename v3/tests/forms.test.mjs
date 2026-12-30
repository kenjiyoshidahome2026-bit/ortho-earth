// 地形の頁の形作り（pages/terrain/forms.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { arrows, away, band, cut, lengthOf, middle, simplify, unwrap } from "../pages/terrain/forms.ts";

const line = [
	[0, 0],
	[5, 0],
	[10, 0],
];
test("lines: length, middle, cut, distance", () => {
	assert.ok(Math.abs(lengthOf(line) - 1113.2) < 1);
	assert.ok(Math.abs(middle(line)[0] - 5) < 1e-9);
	const c = cut(line, 222.64, 890.56);
	assert.ok(Math.abs(c[0][0] - 2) < 1e-6 && Math.abs(c.at(-1)[0] - 8) < 1e-6);
	assert.ok(Math.abs(away(line, 3, 2) - 2) < 1e-9);
	assert.deepEqual(
		simplify(
			[
				[0, 0],
				[1, 0.001],
				[2, 0],
				[3, 2],
			],
			0.01,
		),
		[
			[0, 0],
			[2, 0],
			[3, 2],
		],
	);
});
test("a line cut at the date line is joined again", () => {
	assert.deepEqual(
		unwrap([
			[
				[178, 1],
				[180, 1],
			],
			[
				[-180, 1],
				[-178, 1],
			],
		]),
		[
			[178, 1],
			[180, 1],
			[182, 1],
		],
	);
});
test("a band has the width asked for, narrow at the ends; long ones are split with shared edges", () => {
	const b = band(line, 200),
		ys = b.flat(2).map((p) => p[1]);
	assert.ok(Math.abs(Math.max(...ys) * 110.57 - 100) < 1);
	const long = band(
		[
			[0, 0],
			[30, 0],
			[60, 0],
		],
		200,
	);
	assert.ok(long.length > 1);
	assert.ok(long[0][0].some((p) => long[1][0].some((q) => q[0] === p[0] && q[1] === p[1])));
});
test("arrows point along the current", () => {
	const a = arrows(line, 400);
	assert.equal(a.length, 3);
	assert.ok(Math.max(...a[0][0].map((p) => p[0])) > 3 && Math.max(...a[0][0].map((p) => p[0])) < 10 / 3);
	assert.ok(a.flat(2).every((p) => p.every(Number.isFinite)));
});
