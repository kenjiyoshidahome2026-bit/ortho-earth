import assert from "node:assert/strict";
import test from "node:test";
import { bake, disk, inside, pieces, prisms, rgba, sheet } from "../data/bake.ts";
import { KINDS, binPoints, cellsToGeoJSON } from "../data/cells.ts";
import { contourGeoJSON, gridField } from "../data/contour.ts";
import { h3 } from "../data/h3.ts";
import { tally } from "../data/screen.ts";
import { Camera } from "../src/camera.ts";
import { ecef } from "../src/math.ts";
import { Overlays } from "../src/overlay.ts";
test("colours: arrays, CSS and defaults", () => {
	assert.deepEqual(rgba([1, 2, 3], [0, 0, 0, 0]), [1, 2, 3, 255]);
	assert.deepEqual(rgba("#ff0000", [0, 0, 0, 0]), [255, 0, 0, 255]);
	assert.deepEqual(rgba(null, [9, 9, 9, 9]), [9, 9, 9, 9]);
});
test("points: accessors, features and rows without a place", () => {
	const b = bake(
		"points",
		[{ p: [140, 36, 5], r: 7 }, { p: null }, { type: "Feature", geometry: { type: "Point", coordinates: [1, 2] } }],
		{ getPosition: (d) => d.p, getRadius: (d, i) => d.r ?? i },
	);
	assert.equal(b.n, 2);
	assert.deepEqual([...b.index], [0, 2]);
	assert.deepEqual([...b.nodes], [140, 36, 5, 0, 1, 2, 0, 0]);
	assert.deepEqual([...b.size], [7, 2]);
});
test("arcs take the second colour from the first", () => {
	const b = bake("arcs", [{ a: [0, 0], b: [10, 0] }], {
		getSourcePosition: (d) => d.a,
		getTargetPosition: (d) => d.b,
		getSourceColor: [255, 0, 0],
	});
	assert.equal(b.n, 1);
	assert.equal(b.color[0], b.color2[0]);
	assert.equal(b.color[0], 0xff0000ff);
});
test("trips: times, segments and their owners", () => {
	const b = bake(
		"trips",
		[
			{
				p: [
					[0, 0],
					[1, 0],
					[2, 0],
				],
				t: [5, 6, 9],
			},
			{
				p: [
					[0, 1],
					[1, 1],
				],
			},
		],
		{ getPath: (d) => d.p, getTimestamps: (d) => d.t },
	);
	assert.deepEqual([...b.segments], [0, 0, 1, 0, 3, 1]);
	assert.deepEqual(b.time, [0, 9]);
	assert.deepEqual([...b.first], [0, 3]);
});
test("faces, holes and columns", () => {
	const sq = [
			[0, 0],
			[4, 0],
			[4, 4],
			[0, 4],
			[0, 0],
		],
		hole = [
			[1, 1],
			[3, 1],
			[3, 3],
			[1, 3],
			[1, 1],
		],
		p = pieces("polygons", [{ g: [sq, hole] }], { getPolygon: (d) => d.g });
	assert.equal(p[0].top, 0);
	assert.equal(p[0].rings[0].length, 2);
	assert.equal(p[0].rings[0][0].length, 8);
	const f = inside({ type: "Polygon", coordinates: [sq, hole] });
	assert.deepEqual([f(0.5, 0.5), f(2, 2), f(5, 5)], [true, false, false]);
	const c = pieces("columns", [{ at: [140, 36] }], { getPosition: (d) => d.at, getElevation: 50, getRadius: 1000 }),
		q = prisms(c);
	assert.equal(q.length, 1);
	assert.equal(q[0].top, 50);
	assert.ok(Math.abs((q[0].box[3] - q[0].box[1]) * 111319 - 2000) < 5);
	assert.equal(disk(0, 0, 1).length, 20);
});
test("a draped layer is read back with its index", async () => {
	const s = sheet(
		pieces(
			"polygons",
			[
				{
					g: [
						[0, 0],
						[4, 0],
						[4, 4],
						[0, 4],
					],
				},
				{
					g: [
						[10, 10],
						[14, 10],
						[14, 14],
						[10, 14],
					],
				},
			],
			{ getPolygon: (d) => d.g },
		),
		"t",
	);
	assert.equal(s.local.count, 2);
	assert.deepEqual(s.local.bounds, [0, 0, 14, 14]);
	const o = new Overlays([]);
	o.setSheet("t", s.local);
	const f = await o.touch(12, 12, 0.01, 6);
	assert.equal(f.from, "t");
	assert.equal(f.index, 1);
	assert.equal(await o.touch(7, 7, 0.01, 6), null);
	o.setSheet("t", null);
	assert.equal(await o.touch(12, 12, 0.01, 6), null);
});
test("cells: counts, weights, rings", () => {
	const pts = [
		[140.001, 36.001],
		[140.0011, 36.0011],
		[141, 37],
	];
	for (const [k, r] of [
		["grid", 1000],
		["mesh", 3],
		["geohash", 6],
		["quadkey", 12],
		["s2", 10],
	]) {
		const c = binPoints(pts, k, r, {});
		assert.equal(
			[...c.values()].reduce((n, x) => n + x.count, 0),
			3,
			k,
		);
		assert.equal(cellsToGeoJSON(c, k, r).features.length, c.size, k);
		assert.ok(KINDS[k]);
	}
});
test("H3 cells", () => {
	const id = h3.encode(139.77, 35.68, 7);
	assert.equal(h3.res(id), 7);
	assert.ok(inside([h3.ring(id)])(139.77, 35.68));
	assert.throws(() => h3.ring("nope"), /not an H3 cell/);
	assert.ok(h3.zoom(4) < h3.zoom(10));
});
test("contours of a heap of points", () => {
	const pts = [];
	for (let i = 0; i < 40; i++)
		for (let j = 0; j < 40; j++)
			if ((i - 20) ** 2 + (j - 20) ** 2 < 100) for (let k = 0; k < 5; k++) pts.push([140 + i * 0.01, 36 + j * 0.01]);
	const f = gridField(pts, { cellSize: { dLon: 0.02, dLat: 0.02 } }),
		g = contourGeoJSON(f, { thresholds: [5], bands: [[5, 100]] });
	assert.ok(g.features.some((x) => /LineString/.test(x.geometry.type)));
	assert.ok(g.features.some((x) => /Polygon/.test(x.geometry.type)));
});
test("the screen grid counts only the near side", () => {
	const c = new Camera({ lon: 140, lat: 36, zoom: 4, bearing: 0, pitch: 0 });
	c.w = 800;
	c.h = 600;
	const at = Float64Array.from([ecef(140, 36), ecef(140, 36), ecef(-40, -36)].flat()),
		t = tally(at, Float64Array.of(2, 3, 100), c.eye(), 20, "sum");
	assert.equal(t.max, 5);
	assert.equal(
		t.count.reduce((a, b) => a + b),
		2,
	);
	assert.equal(tally(at, Float64Array.of(2, 3, 9), c.eye(), 20, "max").max, 3);
});
test("shapes: axes of an instance, hull and distance", async () => {
	const { basis, hull, away } = await import("../data/scene.ts"),
		near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} is not ${b}`));
	const [e, n, u] = basis(0, 0, [2, 3, 4], [0, 0, 0]);
	near(e, [0, 2, 0]);
	near(n, [0, 0, 3]);
	near(u, [4, 0, 0]);
	near(basis(0, 0, [1, 1, 1], [90, 0, 0])[1], [0, 1, 0]);
	near(basis(0, 0, [1, 1, 1], [0, 90, 0])[1], [1, 0, 0]); // 90° を向くと機首は東・90° 上げると機首は上
	near(basis(0, 0, [1, 1, 1], [0, 0, 90])[0], [-1, 0, 0]); // 右へ 90° 傾くと、右の翼は下
	const h = hull([
		[0, 0],
		[4, 0],
		[4, 4],
		[0, 4],
		[2, 2],
	]);
	assert.equal(h.length, 4);
	assert.equal(away(h, 1, 1), 0);
	assert.equal(away(h, 6, 2), 2);
});
