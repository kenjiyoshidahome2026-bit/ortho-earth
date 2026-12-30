// 影の絵の範囲：画面に要る所を覆い、使い回せる間は同じ物を返す
import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera } from "../src/camera.ts";
import { along, dot, ecef, frameAt, sub, unit } from "../src/math.ts";
import { sunRows, sunStrength, sunWindow } from "../src/shadow.ts";

const LON = 139.7,
	LAT = 35.7,
	{ e, n, u } = frameAt(LON, LAT),
	D = Math.PI / 180,
	SIZE = 2048;
const sunAt = (alt, az) =>
	unit(
		along(
			along([u[0] * Math.sin(alt * D), u[1] * Math.sin(alt * D), u[2] * Math.sin(alt * D)], n, Math.cos(alt * D) * Math.cos(az * D)),
			e,
			Math.cos(alt * D) * Math.sin(az * D),
		),
	);
const look = (o = {}) => {
	const c = new Camera({ lon: LON, lat: LAT, zoom: 17, pitch: 60, bearing: 20, ...o });
	c.w = 1200;
	c.h = 800;
	return c.eye();
};
const clip = (rows, eye, p) => {
	const d = sub(p, eye),
		at = (i) => dot(rows.slice(i, i + 3), d) + rows[i + 3];
	return [at(0), at(4), at(8)];
};

test("the point looked at is in the middle, and a roof lands on its own shadow", () => {
	for (const [alt, az] of [
		[8, 120],
		[31, 180],
		[77, 200],
	])
		for (const pitch of [0, 60]) {
			const eye = look({ pitch }),
				sun = sunAt(alt, az),
				w = sunWindow(eye, sun, null, SIZE),
				rows = sunRows(w, eye.pos),
				at = ecef(LON, LAT);
			const q = clip(rows, eye.pos, at),
				roof = clip(rows, eye.pos, along(at, sun, 100));
			assert.ok(Math.abs(q[0]) < 0.01 && Math.abs(q[1]) < 0.01 && q[2] > 0 && q[2] < 1, `${q}`);
			assert.ok(
				Math.abs(q[0] - roof[0]) < 1e-6 && Math.abs(q[1] - roof[1]) < 1e-6 && roof[2] < q[2],
				"towards the sun is nearer to the map",
			);
			assert.equal(!!w.far, pitch > 0);
			for (const [x, y] of [
				[-0.45, -0.3],
				[0.45, 0.3],
				[0.45, -0.3],
			]) {
				const p = clip(rows, eye.pos, along(along(at, e, x * eye.dist), n, y * eye.dist));
				assert.ok(Math.abs(p[0]) < 1 && Math.abs(p[1]) < 1 && p[2] > 0 && p[2] < 1, `on screen, in the window: ${p}`);
			}
		}
});
test("the window is kept through a small move, and replaced by a large one or a new sun", () => {
	const sun = sunAt(31, 180),
		w = sunWindow(look(), sun, null, SIZE);
	assert.equal(sunWindow(look(), sun, w, SIZE), w);
	assert.equal(sunWindow(look({ lon: LON + 0.0005, zoom: 17.05 }), sun, w, SIZE), w);
	for (const [o, s] of [
		[{ lon: LON + 0.02 }, sun],
		[{ zoom: 18 }, sun],
		[{ zoom: 16.5 }, sun],
		[{ pitch: 0 }, sun],
		[{}, sunAt(31, 180.5)],
	])
		assert.notEqual(sunWindow(look(o), s, w, SIZE), w);
	const next = sunWindow(look({ lon: LON + 0.02 }), sun, w, SIZE),
		step = (2 * w.near.r[0]) / SIZE,
		k = dot(sub(next.near.c, w.near.c), w.x) / step;
	assert.ok(Math.abs(k - Math.round(k)) < 1e-3, `moved by whole texels: ${k}`);
});
test("panning a little further replaces only the near map", () => {
	const sun = sunAt(31, 180),
		w = sunWindow(look(), sun, null, SIZE),
		eye = look({ lon: LON + 0.0035 }),
		next = sunWindow(eye, sun, w, SIZE);
	assert.notEqual(next.near, w.near);
	assert.equal(next.far, w.far);
	const p = along(ecef(LON, LAT), n, 300),
		old = look().pos,
		far = (a, e) => {
			const r = sunRows(a, e),
				q = clip(r, e, p);
			return [q[0] * r[12] + r[14], q[1] * r[13] + r[15], q[2]];
		};
	far(w, old).forEach((v, i) => assert.ok(Math.abs(v - far(next, eye.pos)[i]) < 1e-6, "the far map still reads the same"));
});
test("no shadow at night, full by day", () => {
	assert.equal(sunStrength(sunAt(0.2, 90), u), 0);
	assert.ok(sunStrength(sunAt(2, 90), u) > 0.1, "long shadows are still there near sunset");
	assert.equal(sunStrength(sunAt(-20, 90), u), 0);
	assert.equal(sunStrength(sunAt(6, 120), u), 1);
});
