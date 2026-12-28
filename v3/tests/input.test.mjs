// 離した後の滑り。
import test from "node:test";
import assert from "node:assert/strict";
import { glideOf } from "../src/input.ts";

test("滑り：速さの 2 乗で伸び、上限で頭打ち・向きは速さの向き", () => {
	const pan = [0.3, 1400, 2500], a = glideOf(1000, pan), b = glideOf(-1000, pan), top = glideOf(1e6, pan);
	assert.ok(Math.abs(a.by - 60) < 1e-9 && Math.abs(a.ms - 400) < 1e-9, JSON.stringify(a)); assert.equal(b.by, -a.by); assert.equal(b.ms, a.ms);
	assert.ok(Math.abs(glideOf(500, pan).by - 15) < 1e-9); assert.deepEqual(top, glideOf(1e5, pan)); assert.deepEqual(glideOf(0, pan), { by: 0, ms: 0 });
});
