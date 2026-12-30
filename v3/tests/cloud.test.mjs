// 点群：座標系・八分木・置き方・ZIP・読み手（LAZ を解く所は drop.mjs）
import assert from "node:assert/strict";
import { test } from "node:test";
import { crsFromWKT } from "geopbf/proj";
import { epsgToWKT } from "geopbf/epsg";
import { openSource } from "geopbf/cog/source";
import { crsOf } from "../drop/crs.ts";
import { octree } from "../drop/octree.ts";
import { pointsIn } from "../drop/unzip.ts";
import { Cloud, POINT, heightColor, place } from "../drop/cloud.ts";
import { ecef, toLonLat } from "../src/math.ts";
import { block, las } from "./make-cloud.mjs";
import { zip } from "./make-tiles.mjs";

const TOKYO = [139.7671, 35.6812],
	SHIZUOKA = [138.383, 34.976],
	wish = { crs: null, paint: null, near: TOKYO },
	live = new AbortController().signal;
const inZone = (z, p) => crsFromWKT(epsgToWKT(6668 + z)).fromLonLat(p),
	close = (a, b, d, what) => assert.ok(Math.abs(a - b) <= d, `${what}: ${a} / ${b}`);
const seen = async (c, n = c.root.nodes[0]) => {
	const s = await c.node(n, live),
		f = new Float32Array(s.data),
		u = new Uint8Array(s.data);
	return Array.from({ length: s.count }, (_, i) => ({
		at: toLonLat([0, 1, 2].map((k) => s.center[k] + f[i * 4 + k])),
		color: [...u.subarray(i * POINT + 12, i * POINT + 15)],
	}));
};

test("crs: given, WKT, GeoTIFF key, then the zone that lands where you look", () => {
	const c9 = inZone(9, TOKYO),
		c8 = inZone(8, SHIZUOKA);
	const a = crsOf({ center: c9, near: TOKYO });
	assert.equal(a.guess, 9);
	assert.equal(a.ground, false);
	close(a.ll(c9)[0], TOKYO[0], 1e-7, "lon");
	assert.equal(crsOf({ center: c8, near: [138.4, 35] }).guess, 8);
	assert.throws(() => crsOf({ center: c8, near: [135, 35] }), /no CRS/);
	assert.throws(() => crsOf({ center: [500, 500], near: [0, 0] }), /no CRS/);
	assert.throws(() => crsOf({ given: "EPSG:99999", center: c9, near: TOKYO }), /unsupported CRS/);
	const b = crsOf({ given: "EPSG:6676", wkt: epsgToWKT(6677), center: c8, near: TOKYO });
	close(b.ll(c8)[1], SHIZUOKA[1], 1e-7, "lat");
	assert.equal(b.guess, undefined);
	assert.equal(crsOf({ epsg: 6677, center: c9, near: TOKYO }).ground, false);
	const g = crsOf({ epsg: 4326, center: TOKYO, near: TOKYO });
	assert.ok(g.ground && g.lonlat);
	assert.equal(crsOf({ epsg: 4326, level: true, center: TOKYO, near: TOKYO }).ground, false);
});
test("octree: every point once, inside its node, parents thinner", () => {
	const n = 200000,
		r = (i) => {
			const v = Math.sin(i * 12.9898) * 43758.5453;
			return v - Math.floor(v);
		},
		p = {
			n,
			scale: [0.01, 0.01, 0.01],
			offset: [100, 200, 0],
			X: Int32Array.from({ length: n }, (_, i) => r(i) * 1e5),
			Y: Int32Array.from({ length: n }, (_, i) => r(i + 0.3) * 5e4),
			Z: Int32Array.from({ length: n }, (_, i) => r(i + 0.7) * 100),
			min: [100, 200, 0],
			max: [1100, 700, 1],
		};
	const t = octree(p);
	assert.equal(
		t.nodes.reduce((s, q) => s + q.count, 0),
		n,
	);
	assert.equal(new Set(t.order).size, n);
	assert.ok(t.nodes.length > 4);
	assert.ok(t.nodes[0].count < 128 * 129);
	for (const {
		key: [d, ...at],
		start,
		count,
	} of t.nodes)
		for (let i = start; i < start + count; i += 97)
			[p.X, p.Y, p.Z].forEach((v, k) => {
				const size = (t.half * 2) / 2 ** d,
					lo = t.center[k] - t.half + at[k] * size,
					c = v[t.order[i]] * 0.01 + p.offset[k];
				assert.ok(c >= lo - 1e-3 && c <= lo + size + 1e-3);
			});
});
test("place: within 1 cm, small and wide", () => {
	const crs = crsFromWKT(epsgToWKT(6677)),
		at = (x, y, z) => ecef(...crs.toLonLat([x, y]), z),
		[x, y] = inZone(9, TOKYO);
	for (const half of [50, 400, 20000]) {
		const p = { x: [], y: [], z: [] };
		for (let i = 0; i < 50; i++) {
			p.x.push(x + Math.sin(i) * half);
			p.y.push(y + Math.cos(i * 3) * half);
			p.z.push(Math.sin(i * 7) * half);
		}
		const got = [];
		const o = place(p, 50, [x - half, y - half, -half, x + half, y + half, half], at, (i, ...q) => {
			got[i] = q;
		});
		got.forEach((q, i) => at(p.x[i], p.y[i], p.z[i]).forEach((v, k) => close(o[k] + q[k], v, 0.012, `${half} m`)));
	}
});
test("a LAS file: place, colours, bounds", async () => {
	const [x, y] = inZone(9, TOKYO),
		file = (o) =>
			new File(
				[
					las(
						[
							[x, y, 10, 200, 20, 30, 2],
							[x + 100, y, 20, 10, 220, 30, 6],
							[x, y + 100, 110, 5, 6, 240, 5],
						],
						o,
					),
				],
				"a.las",
			);
	for (const o of [{ epsg: 6677 }, { epsg: 6677, wide: false }, {}]) {
		const c = await Cloud.open(file(o), wish, () => {});
		assert.equal(c.info.count, 3);
		assert.equal(c.info.guess, o.epsg ? undefined : 9);
		close(c.info.bounds[0], TOKYO[0], 1e-6, "west");
		close(c.info.bounds[1], TOKYO[1], 1e-5, "south");
		const l = await seen(c),
			a = l.find((p) => p.color[0] === 200);
		assert.deepEqual(a.color, [200, 20, 30]);
		close(a.at[0], TOKYO[0], 1e-6, "lon");
		close(a.at[1], TOKYO[1], 1e-6, "lat");
		close(a.at[2], 10, 0.02, "height");
	}
	assert.deepEqual(
		(await seen(await Cloud.open(file({ epsg: 6677 }), { ...wish, paint: "class" }, () => {}))).map((p) => p.color)[0],
		[161, 120, 77],
	);
	const h = await seen(await Cloud.open(file({ epsg: 6677 }), { ...wish, paint: "height" }, () => {}));
	assert.deepEqual(h.find((p) => p.at[2] > 100).color, heightColor(1));
	assert.deepEqual(heightColor(0), [43, 89, 191]);
	await assert.rejects(
		Cloud.open(file({}), { ...wish, near: [0, 0] }, () => {}),
		/no CRS/,
	);
	await assert.rejects(Cloud.open(new File(["nothing"], "b.las"), wish, () => {}));
});
test("a LAS file in a ZIP", async () => {
	const [x, y] = inZone(9, TOKYO),
		b = las(block([x, y, 0], 20, 10, 1, [1, 2, 3]), { epsg: 6677 }),
		z = zip({ "readme.txt": Buffer.from("x"), "data/09ld.las": b });
	const c = await Cloud.open(new File([z], "a.zip"), wish, () => {});
	assert.equal(c.info.name, "09ld.las");
	assert.equal(c.info.count, (b.length - 297) / 34);
	assert.equal(await pointsIn(await openSource(new File([zip({ "a.txt": Buffer.from("x") })], "b.zip")), () => {}), null);
});
