// 外の style の陰影・標高の色・混み具合・形だけのアイコン
import assert from "node:assert/strict";
import { test } from "node:test";
import { shadeTile } from "../../packages/globe/src/relief-pure.ts";
import { density, hillshade, ramped, tinted, whole } from "../src/shading.ts";
import { half } from "../src/ground.ts";
import { Rule } from "../src/sheet.ts";

test("half floats come back", () => {
	for (const v of [0, 1, -0.25, 0.0123, -3.5]) assert.ok(Math.abs(whole(half(v)) - v) <= Math.abs(v) / 900);
});
test("the hillshade equals v2's, for every method", () => {
	const n = 24,
		grad = new Float32Array(n * n * 2).map((_, i) => whole(half(Math.sin(i * 12.9898) * 0.6))),
		data = Uint16Array.from(grad, half),
		ink = (r, g, b, a) => ({ r: r * a, g: g * a, b: b * a, a }),
		z = 11;
	for (const method of ["standard", "igor", "basic", "combined", "multidirectional"])
		for (const exaggeration of [0.5, 0.3]) {
			const directions = method === "multidirectional" ? [270, 315, 0] : [335],
				altitudes = method === "multidirectional" ? [30, 45, 60] : [45],
				p = { method, exaggeration, directions, altitudes },
				a = hillshade(
					{ size: n, data },
					{ ...p, shadows: [ink(0.2, 0.1, 0.3, 0.9)], highlights: [ink(1, 1, 0.8, 0.7)], accent: ink(0.1, 0.2, 0, 1) },
					z,
				);
			const b = shadeTile({
				h: [],
				n,
				z,
				lat0: 0,
				lat1: 0,
				grad,
				p: {
					...p,
					direction: directions[0],
					shadow: [0.2, 0.1, 0.3, 0.9],
					highlight: [1, 1, 0.8, 0.7],
					shadows: [[0.2, 0.1, 0.3, 0.9]],
					highlights: [[1, 1, 0.8, 0.7]],
					accent: [0.1, 0.2, 0, 1],
				},
			});
			let worst = 0;
			for (let i = 0; i < a.length; i += 4)
				if (b[i + 3] > 8) for (let k = 0; k < 4; k++) worst = Math.max(worst, Math.abs(a[i + k] - b[i + k]));
			assert.ok(worst <= 2, `${method} ${exaggeration}: ${worst}`);
		}
});
test("elevation and density pick colours from the style", () => {
	const r = new Rule({
			id: "c",
			type: "color-relief",
			paint: { "color-relief-color": ["interpolate", ["linear"], ["elevation"], 0, "#000000", 100, "#ff0000"] },
		}),
		px = ramped(Float32Array.of(0, 50, 100), 0, 100, (elevation) => r.ink("color-relief-color", 8, { elevation }));
	assert.ok(px[0] === 0 && Math.abs(px[4] - 127) < 3 && px[8] === 255 && px[3] === 255);
	const h = new Rule({ id: "h", type: "heatmap" }),
		a = h.ink("heatmap-color", 8, { heatmapDensity: 0 }),
		b = h.ink("heatmap-color", 8, { heatmapDensity: 1 });
	assert.equal(a.a, 0);
	assert.deepEqual([b.r, b.g, b.b, b.a], [1, 0, 0, 1]);
});
test("density adds up and stays round on the ground", () => {
	const d = density(
		64,
		[
			[32.5, 32.5, 10, 1],
			[32.5, 32.5, 10, 1],
		],
		[1, 0, 0, -1],
	);
	assert.ok(Math.abs(d[32 * 64 + 32] - 0.79788) < 1e-4);
	assert.equal(d[32 * 64 + 43], 0);
	const w = density(64, [[32.5, 32.5, 10, 1]], [0.5, 0, 0, -1]);
	assert.ok(w[32 * 64 + 48] > 0 && w[48 * 64 + 32] === 0);
});
test("a shape-only icon takes its colour and halo", () => {
	const o = tinted(Uint8ClampedArray.of(0, 0, 0, 255, 0, 0, 0, 160, 0, 0, 0, 20), [1, 0, 0, 1], [1, 1, 1, 1], 2);
	assert.deepEqual([...o], [255, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0]);
});
