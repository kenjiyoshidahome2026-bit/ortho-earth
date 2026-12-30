import assert from "node:assert/strict";
import { test } from "node:test";
import { boundsOf, linesOf, thin } from "../data/focus.ts";
import { compose } from "../data/pictures.ts";
import { fitView } from "../src/camera.ts";

const box = (w, s, e, n) => ({ type: "Polygon", coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] }); // prettier-ignore
test("the lines of a shape, whatever wraps it", () => {
	const two = {
		type: "FeatureCollection",
		features: [box(0, 0, 1, 1), box(2, 0, 3, 1)].map((geometry) => ({ type: "Feature", geometry })),
	};
	assert.equal(linesOf(two).length, 2);
	assert.ok(linesOf(two).every((l) => l.closed));
	assert.equal(linesOf({ type: "LineString", coordinates: [[0, 0]] })[0].closed, false);
	assert.deepEqual(linesOf(null), []);
});
test("bounds: a plain shape, islands, and across the date line", () => {
	const multi = (...b) => ({ type: "MultiPolygon", coordinates: b.map((q) => q.coordinates) });
	assert.deepEqual(boundsOf(box(135, 30, 140, 35)), [135, 30, 140, 35]);
	assert.deepEqual(boundsOf(multi(box(10, 0, 12, 1), box(20, 5, 25, 6))), [10, 0, 25, 6]);
	assert.deepEqual(boundsOf(multi(box(177, -19, 180, -16), box(-180, -18, -178, -15))), [177, -19, 182, -15]);
	assert.deepEqual(boundsOf(box(177, -19, -178, -15)), [177, -19, 182, -15]); // 1 つの輪がまたぐ
	assert.equal(boundsOf({ type: "Point", coordinates: [0, 0] }), null);
	const v = fitView([177, -19, 182, -15], 1000, 700);
	assert.ok(Math.abs(v.lon - 179.5) < 1e-9 || Math.abs(v.lon + 180.5) < 1e-9);
	assert.ok(fitView([135, 30, 135.01, 30.01], 1000, 700, { zooms: [1.5, 18] }).zoom > 12);
});
test("a ring is thinned, long sides are cut, and its end stays", () => {
	const fine = Array.from({ length: 101 }, (_, i) => [i / 100, 0]);
	const t = thin(fine, 0.1);
	assert.ok(t.length < 15, `${t.length}`);
	assert.deepEqual(t.at(-1), [1, 0]);
	assert.equal(thin([[0, 0], [10, 0]], 0.1).length, 6); // prettier-ignore
	assert.ok(thin([[179, 0], [-179, 0]], 0.1, 0.5).every(([lon]) => Math.abs(lon) >= 179), "the short way around"); // prettier-ignore
});
test("pictures are laid as one: order, opacity and credit", () => {
	const m = (name, more = {}) => ({ name, type: "image", url: name, minZoom: 0, maxZoom: 5, credit: "C", ...more }),
		one = (m, opacity = 1, visible = true) => ({ m, opacity, visible });
	assert.equal(compose([]), null);
	assert.equal(compose([one(m("a"), 1, false), one(m("b"), 0)]), null);
	const c = compose([one(m("a")), one(m("b"), 0.5), one(m("c", { alpha: 0.5, upon: [m("d")] }), 0.5)]);
	assert.equal(c.url, "a");
	assert.equal(c.alpha, undefined);
	assert.deepEqual(c.upon.map((u) => [u.url, u.alpha]), [["b", 0.5], ["c", 0.25]]); // prettier-ignore
	assert.equal(c.upon[1].upon[0].alpha, 0.5);
	assert.equal(c.credit, "C");
});
