// 花火の玉と星の動き（pages/fireworks/shells.ts）
import assert from "node:assert/strict";
import test from "node:test";
import { FLOATS, SHELLS, Show, riseOf, starAt } from "../pages/fireworks/shells.ts";

test("fireworks: a shell opens at its height and width, and burns out", () => {
	const { speed, time } = riseOf(330);
	assert.ok(Math.abs(speed * time - 4.9 * time * time - 330) < 1e-6);
	assert.ok(Math.abs(starAt([160, 0, 0], 60)[0] - 160) < 1e-6, "the stars stop at the radius");
	const s = new Show();
	s.launch(0, 10, "botan", 0);
	s.step(time / 2);
	assert.ok(s.busy && s.count >= 1 && s.count < 60, "only the shell and its tail");
	s.step(time + 2.2);
	assert.ok(s.count >= SHELLS[2].stars * 3 * 0.9);
	const x = Array.from({ length: s.count }, (_, i) => s.data[i * FLOATS]);
	assert.ok(Math.max(...x) - Math.min(...x) > 230 && Math.max(...x) - Math.min(...x) < 400);
	s.step(time + 10);
	assert.equal(s.busy, false);
});
