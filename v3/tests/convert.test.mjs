// GIS ファイルの変換：表に付ける形（WKT）と、CSV の括り方
import assert from "node:assert/strict";
import { test } from "node:test";
import { csv, narrow, withShapes, wkt } from "../pages/geopbf/rows.ts";

test("shapes as WKT", () => {
	assert.equal(
		wkt({
			type: "LineString",
			coordinates: [
				[1, 2],
				[3, 4],
			],
		}),
		"LINESTRING (1 2,3 4)",
	);
	assert.equal(
		wkt({
			type: "MultiPolygon",
			coordinates: [
				[
					[
						[0, 0],
						[1, 0],
						[0, 1],
						[0, 0],
					],
				],
			],
		}),
		"MULTIPOLYGON (((0 0,1 0,0 1,0 0)))",
	);
	assert.equal(
		wkt({ type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [1, 2, 3] }] }),
		"GEOMETRYCOLLECTION (POINT (1 2))",
	);
	assert.equal(wkt(null), "");
});
test("points become lon and lat, the rest one wkt column", () => {
	const table = [
			["code", "note"],
			["01", null],
			["2", { a: 1 }],
		],
		point = { type: "Point", coordinates: [139.5, 35.25, 10] },
		line = {
			type: "LineString",
			coordinates: [
				[1, 2],
				[3, 4],
			],
		};
	assert.equal(csv(withShapes(table, () => point).rows), 'code,note,lon,lat\r\n"01",,139.5,35.25\r\n2,"{""a"":1}",139.5,35.25');
	assert.deepEqual(withShapes(table, (i) => (i ? line : null)).rows[1], ["01", "", ""]);
	const long = { type: "LineString", coordinates: Array(9000).fill([1.5, 2.5]) };
	assert.equal(withShapes(table, () => long, true).cut, 2);
	assert.equal(withShapes(table, () => long).cut, 0);
});
test("the range of what crosses the date line", () => {
	const lons = (...l) => [Float64Array.from(l.flatMap((x) => [x, 0]))];
	assert.deepEqual(narrow([-180, 10, 180, 70], lons(-179.5, 179.5, 172.3, -67.2, -120.5)), [172, 10, 293, 70]);
	assert.deepEqual(narrow([-120, 0, 130, 1], lons(-120, 129.5, 0.5, -60, 60)), [-120, 0, 130, 1]);
});
