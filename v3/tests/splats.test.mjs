import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { enough } from "../drop/splat-draw.ts";
import { readSplats } from "../drop/splat-files.ts";
import { build, settle } from "../drop/splats.ts";
import { decode } from "../drop/tile3d.ts";
import { ONE } from "../drop/volume.ts";
import { frameAt, dot, sub, ecef } from "../src/math.ts";
import { FILES, ply } from "./make-splats.mjs";
const near = (a, b, e = 0.02) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`),
	ROWS = [
		{ at: [3, 4, 5], s: [1, 2, 0.5], rgb: [1, 0.5, 0], a: 0.9 },
		{ at: [-3, 0, 1], s: 0.1, rgb: [0, 0, 1], a: 0.5 },
	];

test("the same scene in every format", async () => {
	for (const k of ["ply", "splat", "spz", "ksplat"]) {
		const d = await readSplats(new Uint8Array(FILES[k](ROWS)), `a.${k.toUpperCase()}`),
			s = d.axes === "y" ? 1 : -1;
		assert.equal(d.n, 2, k);
		[3, 5 * s, -4 * s].forEach((v, i) => near(d.positions[i], v));
		[1, 2, 0.5].forEach((v, i) => near(d.scales[i], v, 0.05));
		[255, 128, 0, 230].forEach((v, i) => near(d.colors[i], v, 4));
		near(Math.abs(d.rotations[3]), 1);
	}
	await assert.rejects(readSplats(new Uint8Array(40), "a.ply"));
	const mesh = Buffer.from(
		"ply\nformat binary_little_endian 1.0\nelement vertex 0\nproperty float x\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n",
	);
	await assert.rejects(readSplats(new Uint8Array(mesh), "m.ply"), /is a mesh/);
});
test("standing on the ground, heaviest first, the shape turned with it", async () => {
	const rows = [
			{ at: [0, 0, 7], s: [0.1, 0.2, 0.3], rgb: [0, 1, 0], a: 0.5 },
			{ at: [10, 0, 7], s: 3, rgb: [1, 0, 0], a: 0.9 },
			{ at: [-10, 0, 7], s: 1, rgb: [0, 0, 1], a: 0.9 },
		],
		at = [139.7, 35.6],
		{ e, n, u } = frameAt(...at);
	for (const heading of [0, 90])
		for (const scale of [1, 2]) {
			const s = settle(await readSplats(new Uint8Array(ply(rows)), "a.ply"), at, heading, scale),
				place = (i) => {
					const d = [0, 1, 2].map((k) => s.center[k] + s.ctr[4 * i + k]),
						o = sub(d, ecef(...at, 0));
					return [dot(o, e), dot(o, n), dot(o, u)];
				},
				paint = new Uint8Array(s.ctr.buffer);
			assert.deepEqual([...paint.subarray(12, 15)], [255, 0, 0]);
			assert.deepEqual([...paint.subarray(28, 31)], [0, 0, 255]);
			const p = place(0);
			(heading ? [0, -10 * scale, 0] : [10 * scale, 0, 0]).forEach((v, k) => near(p[k], v, 0.01));
			// ファイルの (x, y, z)＝(東, 下, 北) の σ
			const c = s.cov.subarray(12, 18),
				S = (d) =>
					d[0] * (c[0] * d[0] + 2 * c[1] * d[1] + 2 * c[2] * d[2]) + d[1] * (c[3] * d[1] + 2 * c[4] * d[2]) + d[2] * c[5] * d[2];
			const [x, y] = heading ? [n, e] : [e, n];
			near(Math.sqrt(S(x)), 0.1 * scale, 1e-4);
			near(Math.sqrt(S(u)), 0.2 * scale, 1e-4);
			near(Math.sqrt(S(y)), 0.3 * scale, 1e-4);
		}
});
test("colour that depends on the direction, and cutting it for weak devices", async () => {
	const d = await readSplats(
			new Uint8Array(ply([{ at: [0, 0, 0], s: 1, rgb: [0, 0, 0], a: 0.9, sh: Array.from({ length: 45 }, (_, i) => i) }], 45)),
			"a.ply",
		),
		s = build(d, ONE),
		b = new Int8Array(s.sh.data.buffer);
	assert.deepEqual([s.sh.degree, s.sh.words, s.sh.scale], [3, 12, 44]);
	assert.deepEqual(
		[b[0], b[1], b[2], b[3]],
		[0, 15, 30, 1].map((v) => Math.round((v / 44) * 127)),
	);
	assert.equal(build(d, ONE, true).sh.degree, 1);
});
test("3D Tiles contents: the standard names, the draft and SPZ", async () => {
	const at = (f) => new Uint8Array(readFileSync(new URL(`../../packages/globe/tests/fixtures/tiles3d-splat/${f}.glb`, import.meta.url))),
		first = async (f) => {
			const t = await decode(at(f), ONE, false, null);
			assert.equal(t.splats.length, 1);
			assert.equal(t.dots.length + t.solids.length, 0);
			const s = t.splats[0];
			assert.equal(s.count, 1600);
			near(Math.sqrt(Math.max(s.cov[0], s.cov[3], s.cov[5])), 1.2, 0.05);
			near(Math.abs(s.center[0]), 50, 2);
			near(Math.abs(s.center[1]), 50, 2);
			return [...new Uint8Array(s.ctr.buffer).subarray(12, 15)];
		};
	const [r, g, b, w] = await Promise.all(["child0", "child1", "child2", "child3"].map(first));
	assert.ok(r[0] > r[1] + 100);
	assert.ok(g[1] > g[0] + 60);
	assert.ok(b[2] > b[0] + 100, b);
	assert.ok(Math.min(...w) > 200, w);
});
test("how many to draw", () => {
	assert.equal(enough(10, 3000), 3000);
	assert.ok(enough(1e4, 1e6) >= 2e4 && enough(1e4, 1e6) < 2.6e4);
	assert.equal(enough(1e7, 1e6), 1e6);
});
