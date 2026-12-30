// 山の影の高さ：太陽の側から順に送る
import assert from "node:assert/strict";
import { test } from "node:test";
import { sweep } from "../src/ridge.ts";

const N = 32,
	wall = (at, h) => Float32Array.from({ length: N * N }, (_, k) => (k % N === at ? h : 0));

test("a wall shades as far as its height allows, away from the sun only", () => {
	const s = sweep(
		wall(20, 100),
		N,
		() => 10,
		() => -1e4,
	);
	const dark = Array.from({ length: N }, (_, i) => s[5 * N + i] > 0);
	assert.deepEqual(
		dark.flatMap((d, i) => (d ? [i] : [])),
		[11, 12, 13, 14, 15, 16, 17, 18, 19],
	);
	assert.equal(s[5 * N + 15], 50, "half way, the shadow is half as high");
});
test("flat ground is lit, and a shadow from outside comes in over the edge", () => {
	const flat = new Float32Array(N * N),
		lit = sweep(
			flat,
			N,
			() => 10,
			() => -1e4,
		);
	assert.ok(lit.every((v) => v < 0));
	const from = sweep(
		flat,
		N,
		() => 10,
		(j) => (j === 3 ? 55 : -1e4),
	);
	assert.equal(from[3 * N + N - 1], 45);
	assert.ok(from[3 * N + N - 5] > 0 && from[3 * N + N - 6] < 0 && from[4 * N + N - 1] < 0);
});
