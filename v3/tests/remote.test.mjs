// URL で開くデータ：門・サービスの升・WMS と WMTS の型紙・IIIF の注記。
import assert from "node:assert/strict";
import { test } from "node:test";
import { address } from "../src/mercator.ts";
import { nameOf, remote } from "../drop/remote.ts";
import { Follower, cellsFor } from "../drop/service.ts";
import { wms } from "../drop/ogc.ts";
import { isGeoreference } from "../drop/iiif.ts";

test("only https, the same place and localhost pass; gh: is GitHub", () => {
	const here = "https://a.example/v3/?g=1";
	assert.equal(remote("gh:me/maps@v1/a/b.geojson", here).href, "https://raw.githubusercontent.com/me/maps/v1/a/b.geojson");
	assert.equal(remote("x/y.kml", here).href, "https://a.example/v3/x/y.kml");
	assert.equal(remote("http://localhost:8080/a", here).port, "8080");
	for (const bad of ["http://b.example/a", "javascript:alert(1)", "file:///etc/passwd", "gh:me/maps/../../other/repo/a", "gh:me/..@x/a"])
		assert.throws(() => remote(bad, here), bad);
	assert.equal(nameOf("https://b.example/%E5%9C%B0.zip?x=1"), "地.zip");
	assert.equal(nameOf("https://b.example/"), "b.example");
});
test("tile addresses", () => {
	assert.equal(address("{z}/{x}/{y}/{-y}/{quadkey}/{s}", 3, 5, 2), "3/5/2/5/121/b");
	assert.equal(address("m={TileMatrix}&r={TileRow}&c={TileCol}", 1, 0, 1, ["a", "EPSG:3857:1"]), "m=EPSG%3A3857%3A1&r=1&c=0");
	const [w, s, e, n] = address("{bbox-epsg-3857}", 1, 1, 0).split(",").map(Number);
	assert.ok(Math.abs(w) < 1e-6 && Math.abs(s) < 1e-6 && Math.abs(e - 20037508.34) < 0.01 && Math.abs(n - 20037508.34) < 0.01);
});
test("a WMS template", () => {
	const u = wms("https://w.example/s?map=x&layers=a,b&bbox=1,2,3,4"),
		q = new URL(u).searchParams;
	assert.equal(q.get("LAYERS"), "a,b");
	assert.equal(q.get("CRS"), "EPSG:3857");
	assert.equal(q.get("map"), "x");
	assert.ok(u.endsWith("BBOX={bbox-epsg-3857}") && !q.has("bbox"));
	assert.equal(new URL(wms("https://w.example/s?version=1.1.1", "c")).searchParams.get("SRS"), "EPSG:3857");
	assert.throws(() => wms("https://w.example/s"), /wmslayers/);
});
test("cells cover the view, over the date line too", () => {
	assert.deepEqual(cellsFor([139.7, 35.6, 139.8, 35.7], 8), [[8, 227, 100]]);
	const c = cellsFor([170, -10, -170, 10], 3);
	assert.deepEqual([...new Set(c.map((v) => v[1]))], [7, 0]);
});
test("a large service is read around the view only, once, and lets go of the far cells", async () => {
	const all = [];
	for (let i = 0; i < 400; i++)
		all.push({ type: "Feature", id: i, properties: {}, geometry: { type: "Point", coordinates: [100 + i / 10, 0.5] } });
	const at = ([w, , e]) => all.filter((f) => f.geometry.coordinates[0] >= w - 0.05 && f.geometry.coordinates[0] <= e + 0.05);
	let reads = 0;
	const f = new Follower(
		{
			count: 400,
			idField: null,
			countIn: async (b) => at(b).length,
			readAll: async ({ bbox }) => {
				reads++;
				return { type: "FeatureCollection", features: at(bbox), truncated: false };
			},
		},
		120,
	);
	assert.equal(await f.see(null, 2), "far");
	assert.equal(await f.see([100, 0, 139, 1], 5), "far");
	assert.equal(reads, 0);
	assert.equal(await f.see([100, 0, 105, 1], 8), "new");
	const n = f.features.length,
		r = reads;
	assert.ok(n >= 50 && new Set(f.features.map((x) => x.id)).size === n, "no doubles at the edges");
	assert.equal(await f.see([100, 0, 105, 1], 8), "same");
	assert.equal(reads, r);
	assert.equal(await f.see([130, 0, 137, 1], 8), "new");
	assert.ok(f.features.length <= 120 && f.features.some((x) => x.id === 320));
	const slow = f.see([110, 0, 112, 1], 8),
		next = f.see([111, 0, 113, 1], 8);
	assert.equal(await slow, null);
	assert.equal(await next, "new");
});
test("telling an annotation from other JSON", () => {
	assert.ok(isGeoreference('{"motivation": "georeferencing","body":{"features":[{"properties":{"resourceCoords":[1,2]}}]}}'));
	assert.ok(!isGeoreference('{"type":"FeatureCollection","features":[]}'));
});
