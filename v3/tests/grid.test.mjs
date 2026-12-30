import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { cellOf, cellSize, halve, inverse, lookOf, ramp, spanOf, squeeze } from "../drop/grid.ts";
import { axisOf, gridOf, heightsOf, readNetCDF, readZarr, roomFor, timesOf } from "../drop/grid-files.ts";
import { clockOf, frameAt, strike } from "../drop/voxels.ts";
import { decode } from "../drop/tile3d.ts";
import { isZarr } from "../drop/remote.ts";
import { ecef, len, sub, toLonLat, unit } from "../src/math.ts";
import { moved, mul } from "../drop/volume.ts";
import { HPA, nc, value, zarr } from "./make-grid.mjs";

const /** make.mjs（読むだけで見本を書き直す）と同じ値 */ density0 = (i, j, k) => (i + j * 8 + k * 48) / 384,
	densityC = (i, j, k) => (i + j * 4 + k * 16) / 64,
	NONE = { variable: null, frames: null, range: null, heights: null },
	near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`),
	room = roomFor(false);
const real = (g, t, x, y, z) => {
	const v = g.frames[t][x + g.dims[0] * (y + g.dims[1] * z)];
	return v ? g.range[0] + ((v - 1) / 254) * (g.range[1] - g.range[0]) : NaN;
};
const check = (g) => {
	assert.deepEqual(g.dims.slice(0, 2), [20, 16]);
	assert.ok(g.dims[2] > 4 && g.dims[2] <= 16, `levels ${g.dims[2]}`);
	near(g.place.west, 135);
	near(g.place.south, 32);
	near(g.place.wide, 10);
	near(g.place.tall, 8);
	assert.equal(g.what, "Cloud");
	assert.equal(g.units, "g/kg");
	assert.deepEqual(
		g.times,
		[0, 6, 12].map((h) => Date.UTC(2026, 6, 1, h)),
	);
	// 一番下の段は 1000 hPa。緯度は北から書いてあるので、裏返る
	for (const [t, y, x] of [
		[0, 7, 5],
		[1, 8, 10],
		[2, 3, 12],
	])
		near(real(g, t, x, y, 0), value(t, 0, 15 - y, x), 0.02);
	assert.ok(Number.isNaN(real(g, 0, 0, 5, 0)), "an empty column");
};
test("NetCDF classic of the three kinds, with and without records", async () => {
	for (const [v, rec] of [
		[1, true],
		[2, true],
		[5, true],
		[1, false],
		[5, false],
	]) {
		const g = await gridOf(readNetCDF(new Uint8Array(nc(v, rec))), "a.nc", NONE, room);
		check(g);
		assert.deepEqual(g.vars, ["cloud", "top"]);
	}
	const g = await gridOf(readNetCDF(new Uint8Array(nc())), "a.nc", { ...NONE, variable: "top", frames: [1, 3], range: [200, 250] }, room);
	assert.deepEqual(g.dims, [20, 16, 1]);
	assert.equal(g.times.length, 2);
	near(real(g, 0, 3, 15, 0), 200 + 0.5 * (323 % 100), 0.2);
	assert.deepEqual(g.vars, ["top", "cloud"]);
	assert.throws(() => readNetCDF(new Uint8Array([0x89, 0x48, 0x44, 0x46, 0, 0])), /NetCDF-4/);
	assert.throws(() => readNetCDF(new Uint8Array(nc()).slice(0, 90)), /decode|Offset|bounds/);
	assert.throws(() => readNetCDF(new Uint8Array(50)), /decode/);
	await assert.rejects(gridOf(readNetCDF(new Uint8Array(nc()).slice(0, -900)), "a", NONE, room), /cut short/);
});
test("Zarr v2 and v3, with and without a list", async () => {
	for (const three of [false, true])
		for (const pack of ["gzip", null]) check(await gridOf(await readZarr(async (p) => zarr(three, pack)(p), null), "z", NONE, room));
	for (const three of [false, true]) {
		const get = async (p) => zarr(three, null, false)(p);
		await assert.rejects(readZarr(get, null), /no list/);
		check(await gridOf(await readZarr(get, "cloud"), "z", { ...NONE, variable: "cloud" }, room));
	}
	await assert.rejects(
		readZarr(async (p) => zarr(false, "blosc")(p), null),
		/Zarr codec blosc/,
	);
	assert.ok(isZarr("https://a.b/x.zarr") && isZarr("https://a.b/x.zarr/zarr.json?k=1") && !isZarr("https://a.b/x.zarrs"));
});
test("a heavy grid is made coarser, then shorter", async () => {
	const s = readNetCDF(new Uint8Array(nc())),
		g = await gridOf(s, "a", NONE, { one: 1e5, all: 9999 });
	assert.deepEqual(g.dims.slice(0, 2), [20, 16]);
	assert.equal(g.times.length, Math.floor(9999 / (320 * g.dims[2]))); // 128 より短い軸は、割らずに済むなら割らない
	const big = {
		vars: [
			{ name: "lon", dims: ["lon"], shape: [300], attrs: {}, numeric: true },
			{ name: "lat", dims: ["lat"], shape: [10], attrs: {}, numeric: true },
			{ name: "time", dims: ["time"], shape: [9], attrs: {}, numeric: true },
			{ name: "v", dims: ["time", "lat", "lon"], shape: [9, 10, 300], attrs: {}, numeric: true },
		],
		read: async () => new Float32Array(3000).map((_, i) => i % 300),
		coord: async (n) => new Float64Array(n === "lon" ? 300 : n === "lat" ? 10 : 9).map((_, i) => i),
	};
	const h = await gridOf(big, "b", NONE, { one: 1600, all: 4500 });
	assert.deepEqual(h.dims, [75, 10, 1]);
	assert.equal(h.all, 9);
	near(real(h, 0, 37, 5, 0), 149.5, 1.2);
	assert.equal(h.frames.length, 6);
	near(h.place.wide, 300);
	assert.deepEqual([...halve(new Float32Array([1, 3, NaN, 4, 5]), [5, 1, 1], 0).a], [2, 4, 5]);
});
test("axes, times and heights", () => {
	assert.equal(axisOf("x", { units: "degrees_east" }), "x");
	assert.equal(axisOf("time", {}), "t");
	assert.equal(axisOf("lev", {}), "z");
	assert.equal(axisOf("foo", {}), null);
	assert.deepEqual(timesOf([1], "days since 1970-01-01"), [864e5]);
	assert.deepEqual(timesOf([0], "hours since 2026-01-01 09:00:00 +09:00"), [Date.UTC(2026, 0, 1)]);
	assert.equal(timesOf([0], "furlongs since 1970-01-01"), null);
	near(heightsOf([500], { units: "hPa" })[0], 5574, 5);
	assert.deepEqual(heightsOf([10, 20], { units: "m", positive: "down" }), [-10, -20]);
	near(heightsOf([850], { units: "hPa", positive: "down" })[0], 1457, 3);
	assert.deepEqual(heightsOf([2], { units: "km" }), [2000]);
	assert.deepEqual(spanOf([[1, NaN, 5, -9]], -9), [1, 5]);
	assert.deepEqual([...squeeze([0, 5, 10, NaN, 20], [0, 10])], [1, 128, 255, 0, 255]);
	assert.equal(ramp("viridis")[0], 0x44);
	assert.deepEqual([...ramp("nothing").slice(1020)], [0xfd, 0xe7, 0x25, 255]);
	const l = lookOf(new URLSearchParams("render=iso&threshold=0.4&clip=0,1,0,1,0,0.5"));
	assert.equal(l.mode, "iso");
	assert.equal(l.least, 0.4);
	assert.equal(l.clip[5], 0.5);
	assert.equal(lookOf(new URLSearchParams("clip=1,0,0,1,0,1&opacity=9")).clip, null);
});
test("the clock and the value under a finger", async () => {
	const g = await gridOf(readNetCDF(new Uint8Array(nc())), "a", NONE, room),
		c = clockOf(g).clock;
	assert.equal(c.end - c.start, 18 * 3.6e6);
	assert.deepEqual(
		[0, 6, 8, 99].map((h) => frameAt(g.times, g.times[0] + h * 3.6e6)),
		[0, 1, 1, 2],
	);
	const eye = ecef(138, 36, 2e6),
		d = unit(sub(ecef(138, 36, 0), eye)),
		look = lookOf(new URLSearchParams()),
		h = strike(g, 0, look, null, eye, d, 2e6);
	near(toLonLat(h.at)[0], 138, 0.01);
	assert.ok(h.value > 0.6, `${h.value}`);
	assert.equal(strike(g, 0, look, null, eye, d, 1e5), null, "the ground is in front");
	assert.equal(strike(g, 0, look, null, eye, unit(sub(ecef(120, 36), eye)), 1e8), null);
	assert.ok(cellSize(g.place, g.dims)[0] > 4e4);
});
const DIR = new URL("../../packages/globe/tests/fixtures/tiles3d-voxel/", import.meta.url),
	T = JSON.parse(readFileSync(new URL("tileset.json", DIR))).root.transform,
	tile = (f, near) => decode(new Uint8Array(readFileSync(new URL(f, DIR))), T, false, async () => {}, near),
	tree = (f) => {
		const { root } = JSON.parse(readFileSync(new URL(f, DIR)));
		return {
			said: root.content.extensions["3DTILES_content_voxels"],
			volume: { v: root.boundingVolume, m: root.transform },
			want: null,
		};
	};
test("3D Tiles: grids in boxes, regions and cylinders", async () => {
	const at = (e, n, u) => moved(T, e, n, u),
		same = (a, b) => assert.ok(len(sub(a, b)) < 0.01, `${a} is not ${b}`);
	const [a] = (await tile("child0.glb")).grids;
	assert.deepEqual(a.dims, [8, 6, 8]);
	near(real(a, 0, 7, 5, 7), density0(7, 5, 7), 0.02);
	assert.ok(Number.isNaN(real(a, 0, 0, 0, 0)));
	same(moved(a.place.m, 0, 0, 0), at(-150, -50, 0));
	same(moved(a.place.m, 1, 1, 1), at(-50, -150, 80));
	const c = cellOf(a.place, a.dims, inverse(a.place.m), moved(a.place.m, 0.5, 0.25, 1));
	[4, 1.5, 8].forEach((v, i) => near(c[i], v, 1e-4));
	const [b] = (await tile("child1.glb")).grids;
	assert.equal(b.place.type, "region");
	assert.ok(b.rgba);
	assert.deepEqual([...b.frames[0].slice(0, 2), b.frames[0][3]], [255, 30, 255]);
	const [d] = (await tile("content.glb", tree("tileset-content.json"))).grids;
	assert.deepEqual(d.dims, [4, 4, 4]);
	near(real(d, 0, 3, 3, 3), densityC(3, 3, 3), 0.02);
	same(moved(d.place.m, 0, 0, 0), at(-150, 100, 0));
	assert.equal((await tile("content.glb")).grids.length, 0);
	const [e] = (await tile("cylg.glb")).grids;
	assert.equal(e.place.type, "cylinder");
	assert.deepEqual(e.dims, [4, 6, 2]);
	const [f] = (await tile("cylc.glb", tree("tileset-cylinder-content.json"))).grids;
	assert.deepEqual(f.dims, [4, 8, 2]);
	same(moved(f.place.m, 0, 0, 0), at(-200, 300, 40));
	const q = cellOf(f.place, f.dims, inverse(f.place.m), moved(f.place.m, 0, 25, 10));
	near(q[0], 2, 1e-3);
	near(q[2], 4 / 3, 1e-3);
});
