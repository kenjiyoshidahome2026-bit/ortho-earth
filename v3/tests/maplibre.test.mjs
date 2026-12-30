import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluate, matches, parseColor } from "../maplibre/expr.ts";
import { LngLat, LngLatBounds, fit, fromGlobeZoom, toGlobeZoom } from "../maplibre/geo.ts";
import { read } from "../maplibre/layers.ts";
import { lay } from "../maplibre/rich.ts";

const c = (properties, zoom = 5, more = {}) => ({
	zoom,
	feature: { type: "Feature", id: 7, properties, geometry: { type: "MultiPoint", coordinates: [] } },
	...more,
});
test("expressions", () => {
	const e = (v, p = {}, z) => evaluate(v, c(p, z));
	assert.equal(e(["interpolate", ["linear"], ["zoom"], 0, 0, 10, 20]), 10);
	assert.equal(e(["interpolate", ["exponential", 2], ["zoom"], 4, 0, 6, 3]), 1);
	assert.equal(e(["interpolate", ["linear"], ["zoom"], 6, 1, 8, 2]), 1);
	assert.equal(e(["interpolate", ["linear"], ["zoom"], 1, 1, 3, 2]), 2);
	assert.equal(e(["interpolate", ["linear"], ["get", "v"], 0, "#000000", 1, "#ff8000"], { v: 0.5 }), "rgba(128,64,0,1)");
	assert.equal(e(["step", ["get", "n"], "a", 10, "b", 20, "c"], { n: 10 }), "b");
	assert.equal(e(["match", ["get", "k"], ["x", "y"], 1, "z", 2, 3], { k: "y" }), 1);
	assert.equal(e(["match", ["get", "k"], "z", 2, 3], { k: "?" }), 3);
	assert.equal(e(["case", [">", ["get", "n"], 5], "big", "small"], { n: 6 }), "big");
	assert.equal(e(["coalesce", ["get", "a"], ["get", "b"], "-"], { b: 0 }), 0);
	assert.equal(e(["let", "a", 2, ["*", ["var", "a"], 3]]), 6);
	assert.equal(e(["concat", ["get", "name"], " ", ["to-string", 3]], { name: "A" }), "A 3");
	assert.equal(e(["-", 5]), -5);
	assert.equal(e(["in", "b", ["literal", ["a", "b"]]]), true);
	assert.deepEqual(e([2, 1]), [2, 1]);
	assert.equal(
		e({
			stops: [
				[0, 0],
				[10, 10],
			],
		}),
		5,
	);
	assert.equal(evaluate(["feature-state", "hover"], c({}, 5, { state: { hover: true } })), true);
	assert.throws(() => e(["no-such", 1]), /unknown expression: "no-such"/);
	assert.deepEqual(parseColor("#f80"), [255, 136, 0, 1]);
	assert.deepEqual(parseColor("rgba(1, 2, 3, 0.5)"), [1, 2, 3, 0.5]);
});
test("filters, new and old", () => {
	const m = (f, p) => matches(f, c(p));
	assert.ok(m(undefined, {}));
	assert.ok(m(["==", ["get", "a"], 1], { a: 1 }));
	assert.ok(m(["==", "a", 1], { a: 1 }));
	assert.ok(!m(["==", "a", 1], { a: 2 }));
	assert.ok(m(["in", "a", 1, 2], { a: 2 }));
	assert.ok(m(["!in", "a", 1, 2], { a: 3 }));
	assert.ok(m(["all", ["has", "a"], [">=", "a", 3]], { a: 3 }));
	assert.ok(m(["none", ["==", "a", 1], ["has", "b"]], { a: 3 }));
	assert.ok(m(["==", "$type", "Point"], {}));
	assert.ok(m(["==", "$id", 7], {}));
});
test("zoom keeps the scale at the centre of the screen", () => {
	assert.equal(toGlobeZoom(4, 0), 5);
	assert.ok(Math.abs(toGlobeZoom(4, 60) - 6) < 1e-9);
	assert.ok(Math.abs(fromGlobeZoom(toGlobeZoom(9.3, 35), 35) - 9.3) < 1e-9);
	const f = fit(new LngLatBounds([-90, -45], [90, 45]), 1024, 1024);
	assert.ok(Math.abs(f.zoom - 2) < 1e-9);
	assert.ok(Math.abs(f.center.lat) < 1e-9);
	assert.ok(
		new LngLatBounds([
			[1, 2],
			[3, 4],
		]).contains([2, 3]),
	);
	assert.throws(() => new LngLat(0, 91));
	assert.ok(Math.abs(new LngLat(0, 0).distanceTo(new LngLat(1, 0)) - 111195) < 10);
});
test("GeoJSON is read, and long lines are cut", () => {
	const [a] = read(
		{
			type: "Feature",
			properties: { k: "x" },
			geometry: {
				type: "GeometryCollection",
				geometries: [
					{
						type: "LineString",
						coordinates: [
							[0, 0],
							[10, 0],
						],
					},
					{ type: "Point", coordinates: [20, 5] },
				],
			},
		},
		"k",
	);
	assert.equal(a.feature.id, "x");
	assert.equal(a.parts[0].ll.length, 6);
	assert.ok(a.parts[1].point);
	assert.deepEqual(a.box, [0, 0, 20, 5]);
	assert.throws(() => read({}), /not GeoJSON/);
});
test("a label of mixed sizes is laid out line by line", () => {
	const v = evaluate(
			["format", ["upcase", ["get", "n"]], { "font-scale": 0.5 }, "\n", {}, "ab cd", { "text-color": "red" }, ["image", "dot"]],
			c({ n: "x" }),
		),
		measure = (t, p) => t.length * 10 * p.scale;
	assert.equal(String(v), "X\nab cd");
	assert.equal(evaluate(["concat", ["format", "a", {}], "b"], c({})), "ab");
	const dot = { source: null, wide: 7, tall: 30 },
		lines = lay(v.parts, 0, 20, 1, measure, (n) => (n === "dot" ? dot : null));
	assert.deepEqual(
		lines.map((l) => [l.wide, l.tall]),
		[
			[5, 10],
			[57, 30],
		],
	);
	assert.equal(lines[1].runs[0].color, "red");
	assert.equal(lines[1].runs[1].picture, dot);
	assert.deepEqual(
		lay(v.parts.slice(2, 3), 35, 20, 1, measure, () => null).map((l) => l.runs.map((r) => r.text.trim()).join("")),
		["ab", "cd"],
	);
});
