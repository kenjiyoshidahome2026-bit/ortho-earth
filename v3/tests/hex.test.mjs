// 人口の六角形の頁：束の読み、段の選び方、足し上げ、ファイルの地物を点にする所
import assert from "node:assert/strict";
import test from "node:test";
import { cellToChildren, cellToLatLng, latLngToCell } from "h3-js";
import { Population, decode, levelAt, sumUp } from "../pages/hex/population.ts";
import { numbersIn, pointsIn } from "../pages/hex/points.ts";
import { hexFile } from "./make-hexes.mjs";

const tokyo = latLngToCell(35.7, 139.7, 4),
	paris = latLngToCell(48.9, 2.3, 4);
test("a bundle reads back to the same cells and people", () => {
	const d = decode(
		hexFile([
			[tokyo, 9e6],
			[paris, 5],
		]),
	);
	assert.equal(d.res, 4);
	assert.deepEqual(
		new Map(d.cells.map((c, i) => [c, d.pop[i]])),
		new Map([
			[tokyo, 9e6],
			[paris, 5],
		]),
	);
	assert.throws(() => decode(new Uint8Array(20)), /H3P1/);
	assert.throws(() => decode(hexFile([[tokyo, 1]]).slice(0, -4)), /cut short/);
});
test("a parent is the sum of its children", () => {
	const kids = cellToChildren(tokyo, 6);
	assert.equal(
		sumUp(
			kids,
			kids.map(() => 2),
			4,
		).get(tokyo),
		kids.length * 2,
	);
});
test("closer views use finer hexagons, up to what there is", () => {
	assert.deepEqual(
		[2, 4, 7, 9].map((z) => levelAt(z, 6)),
		[3, 3, 5, 6],
	);
	assert.equal(levelAt(9, 4), 4);
});
test("only the parts around the view are read, and a failed part is tried again", async () => {
	const kids = cellToChildren(tokyo, 6),
		parent = latLngToCell(...cellToLatLng(tokyo), 1),
		asked = [],
		keep = globalThis.fetch;
	let down = true;
	globalThis.fetch = async (url) => {
		const f = String(url).slice(7);
		asked.push(f);
		if (f === "r4.h3p.gz")
			return new Response(
				hexFile([
					[tokyo, 100],
					[paris, 7],
				]),
			);
		if (f === "r6/index.json") return Response.json({ parents: { [parent]: kids.length, [latLngToCell(48.9, 2.3, 1)]: 1 } });
		if (down) return new Response("", { status: 503 });
		return new Response(
			hexFile(
				kids.map((k) => [k, 3]),
				1,
			),
		);
	};
	try {
		const p = new Population("http://");
		await p.open();
		assert.deepEqual([p.total, p.count, p.top], [107, 2, 6]);
		const [lat, lon] = cellToLatLng(tokyo);
		assert.equal((await p.around(6, lat, lon, 0.02)).length, 0);
		down = false;
		assert.equal((await p.around(6, lat, lon, 0.02)).length, kids.length);
		assert.equal(
			(await p.around(5, lat, lon, 0.02)).reduce((a, c) => a + c.pop, 0),
			kids.length * 3,
		);
		assert.deepEqual([...new Set(asked.filter((f) => /^r6\/8/.test(f)))], [`r6/${parent}.h3p.gz`]);
		assert.deepEqual(
			(await p.around(4, lat, lon, 0.02)).map((c) => c.id),
			[tokyo],
		);
	} finally {
		globalThis.fetch = keep;
	}
});
test("lines and faces count once, at their middle, also across the date line", () => {
	const f = (type, coordinates, properties = {}) => ({ properties, geometry: { type, coordinates } }),
		p = pointsIn([
			f("Point", [1, 2], { n: 3, name: "a" }),
			f("MultiPoint", [
				[1, 2],
				[3, 4],
			]),
			f("Polygon", [
				[
					[0, 0],
					[2, 0],
					[2, 2],
					[0, 2],
					[0, 0],
				],
			]),
			f("LineString", [
				[179, 0],
				[-179, 0],
			]),
			{ properties: null, geometry: null },
		]);
	assert.deepEqual(
		p.map((q) => [Math.abs(q.lon), q.lat]),
		[
			[1, 2],
			[1, 2],
			[3, 4],
			[1, 1],
			[180, 0],
		],
	);
	assert.deepEqual(numbersIn(p), ["n"]);
});
