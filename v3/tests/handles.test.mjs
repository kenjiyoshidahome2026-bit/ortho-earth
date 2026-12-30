// 点のまとめと、写真・模型を動かす取っ手の計算
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEEPEST, groups, short, strength } from "../drop/groups.ts";
import { beside, holdModel, shifted, toward } from "../drop/handles.ts";
import { cornersIn } from "../drop/quad.ts";
import { stand } from "../drop/turn.ts";
import { latOf, lonOf } from "../src/mercator.ts";

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} / ${b}`);
test("points gather into groups that keep every point", () => {
	const at = [];
	for (let i = 0; i < 400; i++) at.push(139.7 + (i % 20) * 0.001, 35.6 + Math.floor(i / 20) * 0.001);
	at.push(-70, 40);
	const l = groups(Float64Array.from(at));
	assert.equal(l.length, DEEPEST + 2);
	assert.equal(l[DEEPEST + 1].length, 401);
	for (const z of l)
		assert.equal(
			z.reduce((n, g) => n + g.n, 0),
			401,
		);
	for (let z = 0; z <= DEEPEST; z++) assert.ok(l[z].length <= l[z + 1].length);
	assert.equal(l[0].filter((g) => g.n > 1).length, 1);
	const alone = l[0].find((g) => g.n === 1);
	assert.equal(alone.i, 400);
	near(lonOf(alone.x), -70);
	near(latOf(alone.y), 40);
	const big = l[5].find((g) => g.n === 400);
	near(lonOf(big.x), 139.7095, 1e-3);
	assert.ok(l[big.until].filter((g) => g.i !== 400).length > 1, "it opens there");
	assert.ok(l[big.until - 1].filter((g) => g.i !== 400).length === 1, "and not before");
});
test("points at one place stay together until the deepest level", () => {
	const l = groups(Float64Array.from([1, 2, 1, 2]));
	assert.equal(l[DEEPEST].length, 1);
	assert.equal(l[DEEPEST][0].until, DEEPEST + 1);
});
test("the heat reaches red at the most crowded place", () => {
	assert.equal(strength([1, 1], 0.5), 1);
	assert.ok(Math.abs(strength([2000, 200], 0) - 0.01) < 1e-9);
	assert.ok(strength([2000, 200], 0.5) > 0.01 && strength([2000, 200], 0.5) < 0.1);
});
test("short counts", () => assert.deepEqual([7, 1000, 1234, 45678, 2.5e6].map(short), ["7", "1k", "1.2k", "46k", "2.5M"]));
test("corners turn, grow and move with the middle", () => {
	const at = [139.7, 35.6],
		c = [
			[-100, 50],
			[100, 50],
			[100, -50],
			[-100, -50],
		].map(([e, n]) => beside(at, e, n)),
		to = [139.8, 35.7],
		r = shifted(c, at, to, 90, 2);
	const { bearing, far } = toward(to, r[0]);
	near(far, 2 * Math.hypot(100, 50), 0.01);
	near(bearing, 90 - (Math.atan2(100, 50) * 180) / Math.PI, 0.01);
	assert.ok(cornersIn(r));
	assert.ok(!cornersIn([c[0], c[2], c[1], c[3]]));
	assert.ok(!cornersIn([c[0], c[1], beside(at, -90, 40), c[3]]));
});
test("a held model moves, turns and grows; growing twice multiplies", () => {
	let pose;
	const q = { at: [139.7, 35.6], height: 2, size: 20, turn: stand(139.7, 35.6) },
		{ at } = q,
		h = holdModel(
			{
				move: (p) => {
					pose = p;
				},
			},
			q,
		);
	h.set([139.7, 35.6], 0, 1);
	pose.turn.forEach((v, i) => near(v, q.turn[i]));
	h.set([139.8, 35.7], 0, 2);
	h.done();
	assert.deepEqual(at, [139.8, 35.7]);
	near(pose.height, 4);
	near(Math.hypot(...pose.turn) ** 2, 2);
	pose.turn.forEach((v, i) => near(v / Math.SQRT2, stand(139.8, 35.7)[i]));
	h.set([139.8, 35.7], 90, 3);
	near(pose.height, 12);
	near(Math.hypot(...pose.turn) ** 2, 6);
});
