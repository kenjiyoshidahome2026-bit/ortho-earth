import assert from "node:assert/strict";
import { test } from "node:test";
import { along, corners, walls } from "../data/cut.ts";
import { CUT_PARTS, CutShape, cutting } from "../src/cut.ts";
import { BUILDING, GROUND, GROUND_MELT, MODEL, PROP, ROAD, SKY, WIRE } from "../src/shaders.ts";
import { dot, ecef, len, sub, unit } from "../src/math.ts";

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
test("planes, several cuts at once, and what they cut", () => {
	const up = unit(ecef(139.5, 35.5)),
		top = [...up, -dot(up, ecef(139.5, 35.5, 100))],
		below = [...up.map((v) => -v), dot(up, ecef(139.5, 35.5, 200))],
		slab = new CutShape({ planes: [top, below] });
	assert.deepEqual(
		[50, 150, 250].map((h) => slab.gone(ecef(139.5, 35.5, h))),
		[true, false, true],
	);
	assert.equal(new CutShape({ planes: [top], ground: false }).gone(ecef(139.5, 35.5, 50)), false, "only models are cut");
	const holes = new CutShape([
		{ polygon: square, keep: "outside" },
		{ polygon: square.map(([x, y]) => [x + 3, y]), keep: "outside" },
	]);
	assert.deepEqual(
		[139.5, 141.5, 142.5].map((x) => holes.gone(ecef(x, 35.5))),
		[true, false, true],
	);
	const eye = ecef(139.5, 35.5, 1000),
		out = slab.pack(eye, 0.001);
	assert.equal(out[0], 1);
	const at = 4 + 20 * CUT_PARTS;
	assert.ok(Math.abs(out[at + 3] - 900) < 0.01, "the distance is told from the eye");
	assert.throws(() => new CutShape({ planes: [] }), /1 to 16 planes/);
	assert.throws(() => new CutShape(Array(9).fill({ polygon: square })), /1 to 8 cuts/);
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
