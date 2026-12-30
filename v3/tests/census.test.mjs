// 国勢調査の頁：市区町村の境から、まとまりの形と範囲を作る所
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { belongsTo, wardParent } from "../pages/census/codes.ts";
import { shapesOf } from "../pages/census/shapes.ts";

const s = shapesOf(JSON.parse(gunzipSync(readFileSync(new URL("../public/japan/cities.topojson.gz", import.meta.url))))),
	has = (code) => (k) => belongsTo(k, code);
test("codes: wards belong to their city", () => {
	assert.equal(wardParent("14109"), "14100");
	assert.equal(wardParent("14100"), null);
	assert.equal(wardParent("14131"), "14130");
	assert.ok(belongsTo("13101", "13100") && !belongsTo("13201", "13100") && belongsTo("14109", "14") && belongsTo("14109", "14100"));
});
test("a prefecture has closed outer lines only", () => {
	const area = (r) => r.reduce((n, p, i) => n + p[0] * r[(i + 1) % r.length][1] - r[(i + 1) % r.length][0] * p[1], 0) / 2,
		sum = (l) => l.flatMap((p) => p).reduce((n, r) => n + area(r), 0),
		rings = s.around(has("29")).coordinates;
	for (const [r] of rings) assert.deepEqual(r[0], r.at(-1));
	const parts = s.features.filter((f) => f.properties.code.startsWith("29"));
	assert.ok(rings.length < parts.length / 3, "the lines between the towns are gone");
	assert.ok(Math.abs(sum(rings) / sum(parts.flatMap((f) => f.geometry.coordinates)) - 1) < 1e-6, "the area is the same");
	assert.equal(
		s.around(() => false),
		null,
	);
});
test("far islands are left out of the first view", () => {
	const tokyo = s.box(has("13")),
		nara = s.box(has("29"));
	assert.ok(tokyo.main[1] > 35 && tokyo.all[1] < 27, JSON.stringify(tokyo));
	assert.equal(nara.main, null);
	assert.ok(nara.all[0] > 135 && nara.all[2] < 137);
});
