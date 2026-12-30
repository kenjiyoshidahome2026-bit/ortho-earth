import assert from "node:assert/strict";
import test from "node:test";
import { AIR, air, beam, daylight, skyShare } from "../src/air.ts";
import { integrate, sunward } from "../tools/make-air.mjs";

const sine = (deg) => Math.sin((deg * Math.PI) / 180),
	top = integrate(1);
test("the short curve follows the integral of the scattered light", () => {
	for (let deg = -14; deg <= 90; deg += 2) {
		const want = integrate(sine(deg)).map((v, i) => (1 + ((AIR.knee * top[i]) / v) ** 2) ** -AIR.eye);
		air(sine(deg)).forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.015, `${deg} deg, channel ${i}: ${v} is not near ${want[i]}`));
	}
});
test("the integral is near the measured light on the ground (AMS Glossary: sunset 410-585 lux, -6 deg 2-3.5 lux)", () => {
	const lux = (deg) => integrate(sine(deg))[1] * 133000;
	assert.ok(lux(-0.833) > 350 && lux(-0.833) < 700, `sunset ${lux(-0.833)}`);
	assert.ok(lux(-6) > 1.5 && lux(-6) < 6, `civil twilight ends at ${lux(-6)}`);
});
test("one smooth fall from day to night: a little warm before sunset, blue after it", () => {
	for (let s = -0.98; s <= 1; s += 0.02)
		air(s).forEach((v, i) => assert.ok(v >= air(s - 0.02)[i] - 0.002, `it only gets brighter at ${s}`));
	const low = daylight(sine(8)),
		after = daylight(sine(-4));
	assert.ok(low[0] > low[2] * 1.05 && after[2] > after[0] * 1.3);
	assert.ok(Math.min(...air(sine(30))) > 0.97 && Math.max(...air(sine(-12))) < 0.01);
});
test("the short formulas for the direct beam and the light left in the shade follow the integral", () => {
	for (const deg of [0.5, 1, 2, 5, 10, 20, 40, 70]) {
		const s = sine(deg),
			b = sunward(0, s, 80),
			e = integrate(s);
		beam(s).forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.015, `beam at ${deg}: ${v} / ${b[i]}`));
		skyShare(s).forEach((v, i) =>
			assert.ok(Math.abs(v - (1 - (s * b[i]) / e[i])) < 0.045, `shade at ${deg}: ${v} / ${1 - (s * b[i]) / e[i]}`),
		);
	}
	assert.deepEqual(skyShare(-0.1), [1, 1, 1], "after sunset everything is lit by the sky alone");
});
