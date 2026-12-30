import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera, hitAt, metersPerPixel, toScreen } from "../src/camera.ts";
import {
	CHART_MAX,
	X_MAX,
	Y_MAX,
	chartCull,
	chartK,
	chartLat,
	chartMin,
	chartSpan,
	chartY,
	fromChart,
	toChart,
	torn,
} from "../src/chart.ts";
import { A, ecef, toLonLat } from "../src/math.ts";
import { dragGround } from "../src/camera.ts";

const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);
const open = (v, w = 960, h = 640) => {
	const c = new Camera({ lon: 0, lat: 0, zoom: 4, pitch: 0, bearing: 0, ...v });
	c.w = w;
	c.h = h;
	c.flat = 1;
	c.view = c.fix(c.view);
	return c;
};

test("Equal Earth: known size, round trip, equal area", () => {
	near(Y_MAX, 1.3173627, 1e-6, "height");
	near(X_MAX, 2.7066297, 1e-6, "width"); // 論文と d3 の値
	for (const lat of [-90, -60, -1, 0, 35.7, 89]) near(chartLat(chartY(lat)), lat, 1e-6, "latitude");
	for (const lat of [-80, -30, 0, 45, 70]) {
		const d = 1e-4;
		near(
			(chartK(lat) * (chartY(lat + d) - chartY(lat - d))) / ((2 * d * Math.PI) / 180),
			Math.cos((lat * Math.PI) / 180),
			1e-5,
			"area",
		);
	}
	const c = { t: 1, lon: 170, lat: 20 },
		[x, y] = toChart(c, [-160, -40]),
		p = fromChart(c, x, y);
	assert.ok(x > 0, "across the date line");
	near(p[0], -160, 1e-9, "lon");
	near(p[1], -40, 1e-6, "lat");
	assert.equal(fromChart(c, X_MAX * A * 1.001, 0), null);
});
test("the screen and the ground agree, and the scale at the centre is the map's zoom", () => {
	const cam = open({ lon: 139.7, lat: 35.7, zoom: 4 }),
		eye = cam.eye();
	for (const [x, y] of [
		[480, 320],
		[100, 80],
		[900, 600],
	]) {
		const s = toScreen(eye, hitAt(eye, x, y));
		near(s[0], x, 0.01, "x");
		near(s[1], y, 0.01, "y");
	}
	const s = toScreen(eye, ecef(139.7, 45));
	near(320 - s[1], ((chartY(45) - chartY(35.7)) * A) / metersPerPixel(4), 0.05, "north");
});
test("a grabbed point follows the pointer, also near the edge of the map", () => {
	const cam = open({ lon: 10, lat: 20, zoom: 4 }),
		at = hitAt(cam.eye(), 800, 200);
	for (let i = 0; i < 3; i++) dragGround(cam, at, hitAt(cam.eye(), 500, 400));
	const s = toScreen(cam.eye(), at);
	near(s[0], 500, 0.05, "x");
	near(s[1], 400, 0.05, "y");
});
test("the view stays flat and inside the map", () => {
	const cam = open({});
	const v = cam.fix({ lon: 0, lat: 89, zoom: 0, pitch: 60, bearing: 30 });
	assert.deepEqual([v.pitch, v.bearing], [0, 0]);
	near(v.zoom, chartMin(960), 1e-9, "the map fills the width");
	assert.equal(cam.fix({ ...v, zoom: 15 }).zoom, CHART_MAX);
	const w = cam.fix({ ...v, lat: 89, zoom: 4 });
	near(((Y_MAX - chartY(w.lat)) * A) / metersPerPixel(4), 320, 0.01, "the top edge stops at the top of the screen");
});
test("tiles at the far meridian are drawn on both sides; tiles outside the view are not drawn", () => {
	const eye = open({ lon: 0, lat: 0, zoom: 4 }).eye(),
		ball = (lon, lat, r = 3e5) => ({ c: ecef(lon, lat), r }),
		cull = chartCull(eye);
	assert.ok(torn(chartSpan(eye.flat, ball(179, 0))));
	assert.ok(!torn(chartSpan(eye.flat, ball(90, 0))));
	assert.ok(torn(chartSpan(eye.flat, ball(0, 89))));
	assert.ok(!cull.hidden(ball(0, 0)));
	assert.ok(cull.hidden(ball(120, 0)));
	assert.ok(cull.hidden(ball(0, 70)));
	const [lon, lat] = toLonLat(hitAt(eye, 959, 1));
	assert.ok(!cull.hidden(ball(lon, lat, 1)));
});
