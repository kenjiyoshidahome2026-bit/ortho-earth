// 配色と、表示の入り切り、道路番号の標識。
import test from "node:test";
import assert from "node:assert/strict";
import { LAYERS, SHOWN, THEMES, layersToText, lineColor, parseLayers, roadShown, skinOf, themeOf } from "../src/themes.ts";
import { inJapan, signsOf } from "../src/signs.ts";
import { ROADS } from "../src/style.ts";

test("URL の c= と l=", () => {
	assert.deepEqual([themeOf("dark"), themeOf("gsi"), themeOf("toString"), themeOf(null)], ["dark", "topo", null, null]);
	assert.equal(layersToText(SHOWN), null);
	const s = parseLayers("place,terrain");
	assert.deepEqual(
		LAYERS.filter((k) => s[k]),
		["place", "contour", "landform"],
	);
	assert.equal(layersToText(s), "place,contour,landform");
	assert.deepEqual(parseLayers(layersToText(s)), s);
	assert.equal(layersToText(parseLayers("")), "");
});
test("どの線にも、どのテーマでも色が在る", () => {
	for (const t of Object.values(THEMES)) {
		ROADS.forEach((r, i) => {
			assert.ok(
				lineColor(t, i, false).every((v) => v >= 0 && v <= 1),
				r.kinds[0],
			);
			if (r.casing) assert.equal(lineColor(t, i, true)?.length, 3);
		});
		assert.equal(skinOf(t, true).length, 28);
		assert.ok(skinOf(t, true).every(Number.isFinite));
	}
	assert.equal(skinOf(null, false).length, 28);
	assert.equal(lineColor(null, 0, false), null);
});
test("入り切りは、その種類の線だけに効く。川は消さない", () => {
	const off = (k) => roadShown({ ...SHOWN, [k]: false }).flatMap((on, i) => (on ? [] : [ROADS[i].kinds[0]]));
	assert.deepEqual(new Set(off("road")), new Set(["path", "minor_road", "major_road", "highway"]));
	assert.deepEqual(new Set(off("rail")), new Set(["rail", "aerialway"]));
	assert.ok(off("place").includes("border"));
	assert.deepEqual(off("contour"), []);
});
test("標識：日本は国道と高速だけ、他の国は番号のまま", () => {
	const kinds = (ref, d, jp = true) => signsOf({ ref, kind_detail: d }, jp).map((s) => `${s.kind}:${s.text}`);
	assert.deepEqual(kinds("246", "trunk"), ["route:246"]);
	assert.deepEqual(kinds("E1;C2", "motorway"), ["express:C2", "express:E1"]);
	assert.deepEqual(kinds("311", "primary"), []);
	assert.deepEqual(kinds("A 7", "motorway", false), ["plain:A 7"]);
	assert.deepEqual(kinds(undefined, "trunk"), []);
	for (const [n, p, want] of [
		["東京", [139.7, 35.7], true],
		["那覇", [127.7, 26.2], true],
		["対馬", [129.3, 34.4], true],
		["稚内", [141.7, 45.4], true],
		["釜山", [129.05, 35.15], false],
		["済州", [126.5, 33.4], false],
		["台北", [121.5, 25], false],
		["ウラジオストク", [131.9, 43.1], false],
		["福岡", [130.4, 33.6], true],
		["松江", [133, 35.5], true],
	])
		assert.equal(inJapan(...p), want, n);
});
