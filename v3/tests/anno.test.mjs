import assert from "node:assert/strict";
import test from "node:test";
import { annotate, bend, isAnno, lookFor, noteOf } from "../drop/anno.ts";
import { items } from "../src/overlay.ts";
import { readGeoPBF } from "../src/geopbf.ts";
import { STYLES } from "../src/overlay.ts";

const at = (type, coordinates, properties = {}) => ({ geometry: { type, coordinates }, properties });
test("only @ keys of geoedit make a file an annotation", () => {
	assert.ok(isAnno(["name", "@shape"]));
	assert.ok(!isAnno(["name", "@image", "@opacity"]));
	assert.ok(!isAnno(undefined));
});
test("long edges follow the great circle and stay unbroken over the date line", () => {
	const l = bend([
		[0, 50],
		[90, 50],
	]);
	assert.ok(l.length > 100);
	assert.ok(Math.max(...l.filter((_, i) => i % 2)) > 55);
	const d = bend([
		[179, 0],
		[-179, 0],
	]);
	for (let i = 2; i < d.length; i += 2) assert.ok(Math.abs(d[i] - d[i - 2]) < 1);
	assert.equal(
		bend([
			[1, 1],
			[1.1, 1],
		]).length,
		4,
	);
});
test("what goes on the map and what is drawn on the screen", () => {
	const l = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 0],
		],
		flat = (g, c, p) => noteOf(at(g, c, p)).flat;
	assert.ok(flat("Polygon", [l]));
	assert.ok(!flat("Polygon", [l], { "@blur": "5" }));
	assert.ok(flat("Polygon", [l], { "@blur": "" }));
	assert.ok(flat("LineString", l));
	assert.ok(!flat("LineString", l, { "@poly": true }));
	assert.ok(!flat("Point", [0, 0]));
	assert.ok(noteOf(at("LineString", l, { "@spline": true })).parts[0].length > 20);
	assert.equal(noteOf(at("LineString", [[0, 0]])), null);
	assert.equal(noteOf(at("GeometryCollection")), null);
	assert.equal(noteOf({ geometry: null, properties: {} }), null);
	assert.equal(noteOf(at("Point", [NaN, 0])), null);
	assert.deepEqual(Object.keys(noteOf(at("Point", [0, 0], { a: 1, "@icon": new Blob([]) })).props), ["a"]);
});
test("colours fall back to those of v2", () => {
	assert.deepEqual(lookFor({ type: 2, props: {} }), {
		fill: "rgba(120,170,221,.25)",
		"fill-opacity": 1,
		stroke: "#2b5f8f",
		"stroke-width": 1.5,
	});
	assert.deepEqual(lookFor({ type: 1, props: { "@stroke": "#123456", "@width": "7" } }), { stroke: "#123456", "stroke-width": 7 });
});
test("a file becomes a ground picture and notes", async () => {
	const r = await annotate(
		[
			at(
				"LineString",
				[
					[1, 2],
					[1.1, 2],
				],
				{ "@stroke": "red" },
			),
			at("Point", [5, 6], { "@text": "a" }),
			at(
				"Polygon",
				[
					[
						[1, 1],
						[2, 1],
						[2, 2],
						[1, 1],
					],
				],
				{ "@fill": "blue" },
			),
		],
		"n",
	);
	assert.equal(r.notes.length, 3);
	assert.deepEqual(r.local.bounds, [1, 1, 5, 6]);
	assert.equal(r.local.count, 3);
	assert.ok(r.local.mute);
	const s = readGeoPBF(new Uint8Array(await r.local.levels[0].file.arrayBuffer()), STYLES);
	assert.deepEqual(
		s.map((q) => q.type),
		[2, 1],
	);
	assert.equal(s[0].props.fill, "blue");
	assert.equal(items(s, {}, true).length, 2);
	const only = await annotate([at("Point", [5, 6], { "@text": "a" })], "p");
	assert.deepEqual(only.local.bounds, [5, 6, 5, 6]);
	assert.equal(await annotate([], "x"), null);
});
