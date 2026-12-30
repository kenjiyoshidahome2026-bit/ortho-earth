import assert from "node:assert/strict";
import { test } from "node:test";
import { Camera, toScreen } from "../src/camera.ts";
import { ecef } from "../src/math.ts";
import { Sight, limitOf } from "../src/sight.ts";

const eye = (pitch) => {
		const c = new Camera({ lon: 139, lat: 35, zoom: 17, pitch, bearing: 0 });
		c.w = 800;
		c.h = 600;
		return c.eye();
	},
	p = ecef(139, 35, 0);
test("what stands over the foot itself does not hide a name", () => {
	const down = eye(0),
		t = eye(45),
		z = toScreen(t, p)[2];
	assert.ok(limitOf(down, p, toScreen(down, p)[2], 25) < 0, "seen from above, nothing hides it");
	assert.ok(Math.abs(z - limitOf(t, p, z, 25) - 25 * Math.SQRT2) < 0.1, "at 45 degrees, 25 m along the ground is 35 m of depth");
});
test("a name waits for its answer, and a shown one stays until told", async () => {
	const s = new Sight(),
		e = eye(45),
		at = toScreen(e, p),
		ask = (k, shown) => s.hidden(k, e, p, at, 25, shown);
	s.on = true;
	s.begin();
	assert.equal(ask("new", false), true);
	assert.equal(ask("old", true), false);
	assert.equal(s.hidden("off", e, p, [-5, 10, 100], 25, false), false, "off the screen");
	let seen;
	const sent = s.send(async (a) => {
		seen = a.length;
		return new Uint32Array([0, 1]);
	});
	assert.equal(s.busy, true);
	assert.equal(await sent, true, "something changed");
	assert.equal(seen, 8);
	assert.equal(s.busy, false);
	s.begin();
	assert.equal(ask("new", false), false);
	assert.equal(ask("old", true), true);
	assert.equal(await s.send(async () => new Uint32Array([0, 1])), false, "nothing changed: no more frames");
	s.on = false;
	s.begin();
	assert.equal(ask("old", true), false);
	assert.equal(
		await s.send(async () => {
			throw new Error("must not be asked");
		}),
		false,
	);
});
