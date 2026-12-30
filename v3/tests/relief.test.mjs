import test from "node:test";
import assert from "node:assert/strict";
import { encodeQuantizedMesh } from "../../packages/ortho-core/src/qmesh.ts";
import { fromQuery } from "../drop/relief.ts";
import { blend, decodeHeights } from "../src/relief.ts";
import { bakeMesh, decodeMesh, layerOf, stocked } from "../src/qmesh.ts";

test("絵の画素 → 高さ：terrarium・mapbox・地理院。透けた画素と無効は NaN", () => {
	const t = (v) => {
			const x = Math.round((v + 32768) * 256);
			return [(x >> 16) & 255, (x >> 8) & 255, x & 255, 255];
		},
		m = (v) => {
			const x = Math.round((v + 10000) * 10);
			return [x >> 16, (x >> 8) & 255, x & 255, 255];
		},
		g = (v) => {
			const x = Math.round(v * 100) + (v < 0 ? 2 ** 24 : 0);
			return [x >> 16, (x >> 8) & 255, x & 255, 255];
		};
	for (const [f, how] of [
		[t, "terrarium"],
		[m, "mapbox"],
		[g, "gsi"],
	]) {
		const h = decodeHeights([...f(3776.5), ...f(-12.5), 1, 2, 3, 0], how);
		assert.ok(Math.abs(h[0] - 3776.5) < 0.01, how);
		assert.ok(Math.abs(h[1] + 12.5) < 0.01, how);
		assert.ok(Number.isNaN(h[2]));
	}
	assert.ok(Number.isNaN(decodeHeights([128, 0, 0, 255], "gsi")[0]));
});
test("間の値：平らな坂はどちらの引き方でも坂のまま。値の無い画素は混ぜない", () => {
	const slope = (x, y) => 3 * x - 2 * y;
	for (const soft of [true, false]) assert.ok(Math.abs(blend(slope, 5.3, 7.8, soft) - slope(5.3, 7.8)) < 1e-9);
	const edge = (x, y) => (x > 5 ? NaN : 100);
	for (const soft of [true, false]) assert.ok(Math.abs(blend(edge, 5.4, 3, soft) - 100) < 1e-9);
	assert.ok(Number.isNaN(blend(edge, 5.6, 3, true)));
});
test("quantized-mesh：解いて焼くと、坂が画素の真ん中の高さになる（1 行目が北）。V2 の書き手の試料で", () => {
	const M = 32767,
		b = encodeQuantizedMesh({
			verts: [
				[0, 0, 0],
				[M, 0, 100],
				[0, M, 200],
				[M, M, 300],
			],
			tris: [
				[0, 1, 2],
				[1, 3, 2],
			],
			minH: 0,
			maxH: 300,
			wrap: true,
		}),
		S = 8,
		h = bakeMesh(decodeMesh(new Uint8Array(b)), S);
	for (let r = 0; r < S; r++)
		for (let c = 0; c < S; c++)
			assert.ok(Math.abs(h[r * S + c] - (((c + 0.5) / S) * 100 + (1 - (r + 0.5) / S) * 200)) < 0.05, `${r} ${c} ${h[r * S + c]}`);
	assert.equal(
		decodeMesh(
			new Uint8Array(
				encodeQuantizedMesh({
					verts: [
						[0, 0, 0],
						[M, 0, 0],
						[0, M, 0],
					],
					tris: [[0, 1, 2]],
					minH: 0,
					maxH: 0,
				}),
			),
		),
		null,
	);
});
test("layer.json：型紙は layer.json からの相対で、鍵を引き継ぐ。目録に無いタイルは頼まない", () => {
	const l = layerOf(
		{
			format: "quantized-mesh-1.0",
			tiles: ["{z}/{x}/{y}.terrain?v={version}"],
			version: "1.2.0",
			available: [[{ startX: 0, endX: 1, startY: 0, endY: 0 }], [{ startX: 3, endX: 3, startY: 1, endY: 1 }]],
		},
		"https://a.example/t/layer.json?key=k",
	);
	assert.equal(l.tiles[0], "https://a.example/t/{z}/{x}/{y}.terrain?v={version}&key=k");
	assert.equal(l.maxZoom, 1);
	assert.ok(stocked(l, 1, 3, 1));
	assert.ok(!stocked(l, 1, 2, 1));
	assert.ok(!stocked(l, 2, 0, 0));
	assert.throws(() => layerOf({ projection: "EPSG:3857" }, "https://a.example/layer.json"));
});
test("?dem= の読み方", () => {
	const q = (s) => fromQuery(new URLSearchParams(s), "https://me.example/v3/", "https://me.example/egm.bin"),
		a = q("dem=https://d.example/{z}/{x}/{y}.png&demenc=gsi&demmax=12");
	assert.deepEqual(
		[a.type, a.url, a.encoding, a.maxZoom, a.credit],
		["raster", "https://d.example/{z}/{x}/{y}.png", "gsi", 12, "d.example"],
	);
	const m = q("dem=https://d.example/t/layer.json");
	assert.equal(m.type, "mesh");
	assert.equal(m.geoid, "https://me.example/egm.bin");
	assert.equal(q("dem=https://d.example/t/layer.json&demheights=orthometric").geoid, undefined);
	assert.equal(q("dem=https://d.example/a.pmtiles").type, "raster");
	for (const bad of [
		"dem=http://d.example/{z}/{x}/{y}.png",
		"dem=https://d.example/a.png",
		"dem=https://d.example/{z}/{x}/{y}.png&demenc=other",
	])
		assert.throws(() => q(bad), bad);
});
