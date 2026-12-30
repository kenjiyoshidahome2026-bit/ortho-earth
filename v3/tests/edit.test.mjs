import assert from "node:assert/strict";
import { test } from "node:test";
import { fileName, plain, shareUrl, bytes } from "../edit/cloud.ts";
import { bent, heldIn, heldOf } from "../edit/layer.ts";
import { order } from "../edit/table.ts";
import { GeoPBFBase } from "geopbf/pbf-base";
import { gzipSync } from "node:zlib";

test("the list is filtered by every word and sorted by number or by letters, blanks last", () => {
	const rows = [
		["b", 10],
		["a", 9],
		["", null],
		["Ab c", 100],
	];
	assert.deepEqual(order(rows, "", null), [0, 1, 2, 3]);
	assert.deepEqual(order(rows, "B a", null), [3]);
	assert.deepEqual(order(rows, "", { index: 1, numeric: true, down: false }), [1, 0, 3, 2]);
	assert.deepEqual(order(rows, "", { index: 1, numeric: true, down: true }), [3, 0, 1, 2]);
	assert.deepEqual(order(rows, "", { index: 0, down: false }), [1, 3, 0, 2]);
});
test("long edges bend along the great circle, short ones are left alone", () => {
	const short = Float64Array.of(139, 35, 139.5, 35.5);
	assert.equal(bent(short), short);
	const l = bent(Float64Array.of(0, 50, 60, 50));
	assert.equal(l.length, 2 * 61);
	assert.ok(l[61] > 53, "goes north of the parallel");
	assert.deepEqual([...l.slice(-2)], [60, 50]);
	assert.deepEqual(heldOf(2, [Float64Array.of(1, 2, 3, 5, 0, 4)]).box, [0, 2, 3, 5]);
	const [r] = heldOf(2, [Float64Array.of(0, 50, 0, 20, 60, 20, 60, 50)]).parts;
	assert.ok(Math.max(...r.filter((_, i) => i % 2)) > 53, "the edge back to the start bends too");
});
test("features keep the order they are written in, holes and empty ones included", async () => {
	const f = (type, coordinates, n) => ({ type: "Feature", properties: { n }, geometry: { type, coordinates } }),
		ring = (a, b) => [
			[a, a],
			[b, a],
			[b, b],
			[a, b],
			[a, a],
		];
	const p = await new GeoPBFBase({ name: "t" }).set({
		type: "FeatureCollection",
		features: [
			f("Point", [1, 2], 0),
			f("Polygon", [ring(0, 10), ring(2, 4)], 1),
			f(
				"LineString",
				[
					[0, 0],
					[0.5, 0.5],
				],
				2,
			),
			f(
				"MultiPoint",
				[
					[1, 1],
					[2, 2],
				],
				3,
			),
		],
	});
	const l = heldIn(new Uint8Array(p.arrayBuffer));
	assert.deepEqual(
		l.map((h) => h.type),
		[0, 2, 1, 0],
	);
	assert.equal(l[1].parts.length, 2);
});
test("cloud names and links", async () => {
	assert.deepEqual([...new Uint8Array(await plain(new Blob([gzipSync(Buffer.of(1, 2, 3))])))], [1, 2, 3]);
	assert.deepEqual([...new Uint8Array(await plain(new Blob([Buffer.of(4, 5)])))], [4, 5]);
	assert.equal(fileName(" a ", ".geopbf"), "a.geopbf");
	assert.equal(fileName("a.kml", ".geopbf"), "a.kml");
	assert.equal(fileName("a/b", ".x"), null);
	assert.equal(fileName("", ".x"), null);
	assert.equal(bytes(1500), "1.5 KB");
	assert.equal(
		shareUrl("https://x.org/v3/?edit=1&lang=ja#3/1/2", { url: "gh:a/b/c.geopbf", view: "#9/35/139" }),
		"https://x.org/v3/?g=gh%3Aa%2Fb%2Fc.geopbf#9/35/139",
	);
});
