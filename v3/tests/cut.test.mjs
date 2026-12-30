import assert from "node:assert/strict";
import { test } from "node:test";
import { along, corners, walls } from "../data/cut.ts";
import { CutShape, cutting } from "../src/cut.ts";
import { BUILDING, GROUND, GROUND_MELT, MODEL, PROP, ROAD, SKY, WIRE } from "../src/shaders.ts";
import { ecef, len, sub } from "../src/math.ts";

const square = [
	[139, 35],
	[140, 35],
	[140, 36],
	[139, 36],
	[139, 35],
];
test("inside, outside and the height band", () => {
	const keep = new CutShape({ polygon: square });
	assert.equal(keep.xy.length, 4, "the closing point is dropped");
	assert.equal(keep.gone(ecef(139.5, 35.5)), false);
	assert.equal(keep.gone(ecef(140.5, 35.5)), true);
	const hole = new CutShape({ polygon: square, keep: "outside" });
	assert.equal(hole.gone(ecef(139.5, 35.5)), true);
	assert.equal(hole.gone(ecef(140.5, 35.5)), false);
	const slice = new CutShape({ polygon: square, low: 0, high: 100 });
	assert.equal(slice.gone(ecef(139.5, 35.5, 50)), false);
	assert.equal(slice.gone(ecef(139.5, 35.5, 150)), true);
	assert.equal(slice.gone(ecef(139.9, 35.9, 50)), false, "the curve of the earth is taken into account");
});
test("too few or too many points are refused", () => {
	assert.throws(() => new CutShape({ polygon: square.slice(0, 2) }), /3 to 64/);
	assert.throws(() => new CutShape({ polygon: Array.from({ length: 65 }, (_, i) => [i, i % 2]) }), /3 to 64/);
});
test("every shader that is cut has the place to put it", () => {
	for (const s of [GROUND, GROUND_MELT, ROAD, BUILDING, MODEL, PROP, WIRE]) assert.match(cutting(s), /if \(cut\(v\.p\)\) \{ discard; \}/);
	assert.throws(() => cutting(SKY), /cannot be cut/);
});
test("a box has the size asked for", () => {
	const c = corners({ center: [139.7, 35.7], size: [500, 300], bearing: 30 }),
		d = (a, b) => len(sub(ecef(...c[a]), ecef(...c[b])));
	assert.ok(Math.abs(d(0, 1) - 500) < 2, `${d(0, 1)}`);
	assert.ok(Math.abs(d(1, 2) - 300) < 2, `${d(1, 2)}`);
});
test("walls stand just inside, facing out, whichever way the ring runs", () => {
	const c = corners({ center: [139.7, 35.7], size: [400, 400] });
	for (const ring of [c, [...c].reverse()]) {
		const line = along(ring, 101),
			o = ecef(139.7, 35.7),
			m = walls(line, new Float32Array(line.length).fill(10), -20, o, [1, 2, 3], 1),
			v = new DataView(m.vertices),
			shape = new CutShape({ polygon: ring });
		assert.equal(line.length, 16);
		for (let i = 0; i < m.vertices.byteLength; i += 36) {
			const p = [0, 4, 8].map((k) => v.getFloat32(i + k, true)),
				n = [12, 16, 20].map((k) => v.getFloat32(i + k, true));
			assert.equal(shape.gone(p.map((q, k) => q + o[k])), false, "not cut itself");
			assert.ok(p[0] * n[0] + p[1] * n[1] + p[2] * n[2] > 0, "faces out");
		}
	}
});
