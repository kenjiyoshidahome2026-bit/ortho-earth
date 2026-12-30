import assert from "node:assert/strict";
import test from "node:test";
import { NIGHT_GLOW, settled } from "../kit/finish.ts";
import { parseCube } from "../kit/lut.ts";

test("finish options get the same defaults and limits as v2", () => {
	assert.equal(settled(null), null);
	assert.equal(settled({}), null);
	assert.equal(settled({ bloom: { strength: 0 } }), null);
	assert.deepEqual(settled({ bloom: true }).bloom, [0.75, 0.5, 1]);
	assert.deepEqual(settled({ vignette: true }).vignette, [0.5, 0.8, 0.5]);
	assert.deepEqual(settled({ bloom: { threshold: 9, strength: -1, radius: NaN }, fxaa: true }).bloom, null);
	assert.deepEqual(settled({ tonemap: true }).tone, [2, 1]);
	assert.deepEqual(settled({ tonemap: { mode: "filmic", exposure: 99 } }).tone, [4, 16]);
	assert.deepEqual(settled({ lut: { url: "a.cube", size: 7 } }).lut, { url: "a.cube", size: 32, intensity: 1 });
	assert.deepEqual(settled(NIGHT_GLOW).bloom, [0.45, 1.3, 1.5]);
	assert.ok(settled(NIGHT_GLOW).atNight);
});
test("a .cube table is read into a strip", () => {
	let s = 'TITLE "x"\nLUT_3D_SIZE 2\n';
	for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) s += `${b} ${g} ${r}\n`;
	const t = parseCube(s);
	assert.equal(t.size, 2);
	assert.equal(t.data.length, 2 * 2 * 2 * 4);
	assert.throws(() => parseCube("nothing"));
});
