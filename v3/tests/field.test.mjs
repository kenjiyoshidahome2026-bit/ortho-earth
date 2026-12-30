// 日影・見える範囲・見通し線の計算：太陽の式と段は v2 と同じ値、影と視線は手で解ける形で確かめる。
import test from "node:test";
import assert from "node:assert/strict";
import { declOf as declV2, sunAt as sunV2, band } from "../../packages/globe/src/sunshadow-core.ts";
import { SHADES, addShade, declOf, paintShade, sightline, solstice, sunAt, sunNow, viewshed } from "../kit/field.ts";

const D = Math.PI / 180,
	flat = (size, cell, put = () => 0) => {
		const ground = new Float32Array(size * size).fill(10),
			top = ground.slice();
		for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) top[y * size + x] += put(x, y);
		return { size, cell, ground, top };
	};
test("太陽の位置と赤緯は v2 と同じ", () => {
	for (const lat of [-35, 0, 35.68, 60])
		for (const d of [-23.44, 0, 20]) for (const h of [6, 9.5, 12, 15]) assert.deepEqual(sunAt(lat, d, h), sunV2(lat, d, h));
	for (const s of ["2026-01-05T03:00Z", "2026-06-21T12:00Z", "2026-12-29T23:00Z"])
		assert.deepEqual(declOf(new Date(s)), declV2(new Date(s)));
	const noon = sunNow([139.75, 35.68], new Date("2026-12-22T02:39Z"));
	assert.ok(Math.abs(noon.alt / D - (90 - 35.68 - 23.44)) < 0.3);
	assert.ok(Math.abs(noon.az / D - 180) < 2);
	assert.equal(sunNow([139.75, 35.68], new Date("2026-12-22T15:00Z")), null);
	assert.equal(solstice(35.68).length, 32);
	assert.ok(solstice(-35)[16].az < 90 * D || solstice(-35)[16].az > 270 * D, "in the south the noon sun stands in the north");
});
test("塔の影：長さと向き", () => {
	const n = 201,
		tower = (x, y) => (x >= 98 && x <= 102 && y >= 98 && y <= 102 ? 50 : 0);
	for (const [az, dx, dy] of [
		[180, 0, -1],
		[90, -1, 0],
		[270, 1, 0],
		[0, 0, 1],
		[135, -Math.SQRT1_2, -Math.SQRT1_2],
	]) {
		const f = flat(n, 1, tower),
			c = new Uint16Array(n * n);
		addShade(f, 4, { alt: 45 * D, az: az * D }, c);
		const at = (d) => c[Math.round(100 + dy * d) * n + Math.round(100 + dx * d)],
			edge = az % 90 ? 2 * Math.SQRT2 : 2;
		assert.ok(at(edge + 40), `az ${az}`);
		assert.ok(!at(edge + 50), `az ${az}`);
		assert.ok(!at(-10));
	}
	const f = flat(n, 1, tower),
		c = new Uint16Array(n * n);
	addShade(f, 4, { alt: 45 * D, az: 180 * D }, c);
	const p = paintShade(f, c, 0.25, 4, 80);
	assert.equal(p.rgba[(100 * n + 100) * 4 + 3], 0, "no paint inside the building");
	assert.equal(p.most, 0.25);
});
test("段は v2 と同じ境", () => {
	const f = flat(9, 1),
		c = new Uint16Array(81);
	for (const [h, i] of [
		[1, 0],
		[2.5, 1],
		[5, 4],
		[8, 4],
	]) {
		c.fill(h * 4);
		const p = paintShade(f, c, 0.25, 4, 3);
		assert.equal(band(h) - 1, i);
		assert.deepEqual([...p.rgba.slice(40 * 4, 40 * 4 + 4)], [...SHADES[i]]);
	}
});
test("壁の向こうは見えず、壁より高い所からは見える", () => {
	const f = flat(200, 1, (x) => (x === 130 ? 10 : 0)),
		low = viewshed(f, 1.6, 90),
		seen = (v, x, y) => v.rgba[(y * 200 + x) * 4] === 40;
	assert.ok(seen(low, 120, 100) && seen(low, 130, 100) && !seen(low, 150, 100) && seen(low, 40, 100));
	const high = viewshed(f, 30, 90);
	assert.ok(seen(high, 150, 100) && high.share > low.share);
	assert.equal(low.rgba[3], 0, "nothing outside the radius");
});
test("見通し線：遮る点と、地球の丸み", () => {
	const s = Array.from({ length: 101 }, (_, i) => i * 10),
		top = s.map(() => 0);
	assert.equal(sightline(s, top, 1.6, 1.6), null);
	top[40] = 5;
	assert.equal(sightline(s, top, 1.6, 1.6), 40);
	assert.equal(sightline(s, top, 10, 10), null);
	const far = s.map((v) => v * 30);
	assert.ok(
		sightline(
			far,
			s.map(() => 0),
			1.6,
			1.6,
		) !== null,
		"30 km over the sea",
	);
	assert.equal(
		sightline(
			far,
			s.map(() => 0),
			60,
			60,
		),
		null,
	);
});
