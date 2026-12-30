// 開いたファイルを分ける所：何も失わない・引いた形は軽い・どのタイルからも届く
import test from "node:test";
import assert from "node:assert/strict";
import { lonLatToNest } from "equaltiles";
import { pack, thin } from "../drop/pack.ts";
import { fit } from "../drop/zone.ts";
import { KINDS } from "../drop/pack.ts";
import { around } from "../src/clip.ts";
import { buildGeoPBF, headOf, keysHead, readGeoPBF, writeShape } from "../src/geopbf.ts";
import { tilePoint } from "../src/math.ts";
import { GeoPBFBase } from "geopbf/pbf-base";
import { STYLES } from "../src/looks.ts";
import { DRAWN, distance, homes, items, lookOf, nearest, placer, touches } from "../src/overlay.ts";

const ring = (lon, lat, r, n = 240) =>
	new Float64Array(
		Array.from({ length: n * 2 }, (_, i) => {
			const a = ((i >> 1) / n) * 2 * Math.PI;
			return i % 2 ? lat + r * Math.sin(a) : lon + r * Math.cos(a);
		}),
	);
const cat = (l) => {
	const o = new Uint8Array(l.reduce((n, p) => n + p.length, 0));
	let i = 0;
	for (const p of l) {
		o.set(p, i);
		i += p.length;
	}
	return o;
};
const shapes = [];
for (let i = 0; i < 2000; i++)
	shapes.push({ type: 2, parts: [ring(130 + (i % 50) * 0.3, 31 + Math.floor(i / 50) * 0.3, i % 9 ? 0.02 : 0.2)] });
shapes.push(
	{ type: 0, parts: [new Float64Array([139.7, 35.6])] },
	{ type: 1, parts: [new Float64Array([120, 20, 150, 45])] },
	{ type: 2, parts: [ring(10, 50, 8), ring(10, 50, 2)] },
);
const file = buildGeoPBF(new Uint8Array(0), cat(shapes.map((s) => writeShape(s))));

test("書いた形が、そのまま読める", () => {
	const got = readGeoPBF(file);
	assert.equal(got.length, shapes.length);
	got.forEach((s, i) => {
		assert.equal(s.type, shapes[i].type);
		assert.equal(s.parts.length, shapes[i].parts.length);
		s.parts.forEach((p, k) => p.forEach((v, j) => assert.ok(Math.abs(v - shapes[i].parts[k][j]) < 1e-6)));
	});
	assert.equal(headOf(file).length, 0);
});
test("小さいファイルは 1 つのまま", async () => {
	const l = pack(file, "a", 1e9);
	assert.deepEqual([l.count, l.levels.length, l.levels[0].upTo, l.tiles], [shapes.length, 1, Infinity, undefined]);
	assert.equal(l.levels[0].file.size, file.length);
});
test("大きいファイル：升に分けても全部が在り、引いた形は軽く、どのタイルからも届く", async () => {
	const l = pack(file, "a", 1),
		body = new Uint8Array(await l.body.arrayBuffer()),
		at = new Map(l.tiles.map((t) => [t[0], t])),
		read = ([, a, b]) => readGeoPBF(buildGeoPBF(l.head, body.subarray(a, b)));
	assert.equal(
		l.tiles.reduce((n, t) => n + read(t).length, 0),
		shapes.length,
	);
	for (const { file: f } of l.levels) assert.equal(readGeoPBF(new Uint8Array(await f.arrayBuffer())).length, shapes.length);
	assert.ok(l.levels[0].file.size < l.levels[1].file.size && l.levels[1].file.size < file.length);
	const all = new Set(read(at.get("all")).map((s) => s.parts[0][0].toFixed(5) + s.parts[0][1].toFixed(5)));
	for (const order of [7, 10])
		for (const s of shapes)
			for (let i = 0; i < s.parts[0].length; i += 80) {
				// 縁の点の在るタイルは、その地物の升を読む
				const id = s.parts[0][0].toFixed(5) + s.parts[0][1].toFixed(5);
				if (all.has(id)) break;
				const npix = lonLatToNest(s.parts[0][i], s.parts[0][i + 1], order),
					keys = homes(order, npix, 8).filter((n) => at.has("8/" + n) && touches(order, npix, 8, n, at.get("8/" + n)[3]));
				assert.ok(
					keys.some((n) => read(at.get("8/" + n)).some((q) => q.parts[0][0].toFixed(5) + q.parts[0][1].toFixed(5) === id)),
					`${order}/${npix}`,
				);
				if (i > 160) break;
			}
});
test("地物が自分で持つ色：無い物は既定・# の無い色も読む・塗り無しは 0", () => {
	assert.equal(lookOf({ name: "a" }), undefined);
	const l = lookOf({ fill: "00ff00", "fill-opacity": 0, "stroke-width": "3" });
	assert.deepEqual([l.fill, l.line, l.alpha, l.width, l.lineAlpha], ["#00ff00", "#00ff00", 0, 3, 1]);
	assert.equal(lookOf({ fill: "#123" }).alpha, 0.6);
	assert.equal(lookOf({ stroke: "red" }).alpha, 0.4);
	assert.equal(lookOf({ "marker-color": "#00f", "stroke-width": "x" }).width, 1.2);
});
test("形までの長さ：面の中は 0・穴は外・線は一番近い所・日付変更線の向こうへ続けて書いた形も", () => {
	const sq = (a, b, r) => new Float64Array([a - r, b - r, a + r, b - r, a + r, b + r, a - r, b + r, a - r, b - r]),
		face = { type: 2, parts: [sq(10, 0, 1), sq(10, 0, 0.5)] };
	assert.equal(distance(face, 10.7, 0), 0);
	assert.ok(Math.abs(distance(face, 10, 0) - 55660) < 1);
	assert.ok(Math.abs(distance(face, 12, 0) - 111320) < 1);
	assert.equal(distance({ type: 2, parts: [sq(180, 0, 1)] }, -179.5, 0), 0);
	assert.ok(Math.abs(distance({ type: 1, parts: [new Float64Array([0, 0, 10, 0])] }, 5, 0.1) - 11132) < 1);
	assert.equal(distance({ type: 0, parts: [new Float64Array([3, 4])] }, 3, 4), 0);
});
test("間引いた形にも、色の属性だけが残る", () => {
	const shape = { type: 1, parts: [new Float64Array([1, 2, 3, 4])], props: { stroke: "#00f", "stroke-width": 2.5, name: "x" } },
		[s] = readGeoPBF(buildGeoPBF(keysHead(STYLES), writeShape(shape, STYLES)));
	assert.deepEqual(s.props, { stroke: "#00f", "stroke-width": 2.5 });
	assert.deepEqual([...s.parts[0]], [1, 2, 3, 4]);
});
test("間引き：輪は 3 点、線は両端を残す", () => {
	assert.equal(thin(ring(0, 0, 0.001), 1, true).length, 6);
	assert.deepEqual([...thin(new Float64Array([0, 0, 0.1, 0, 0.2, 0.1]), 1, false)], [0, 0, 0.2, 0.1]);
	assert.ok(thin(ring(0, 0, 1), 0.3, true).length < 80);
});
test("タイルの周りに切る：遠い所は落ち、近い所と、囲む面は残る", () => {
	const npix = lonLatToNest(139.7, 35.6, 4),
		near = around(4, npix),
		small = ring(139.7, 35.6, 0.5);
	assert.deepEqual(near(small, true), [small]);
	assert.deepEqual(near(ring(-40, -20, 5), true), []);
	const [w] = near(ring(139.7, 35.6, 40, 720), true);
	assert.ok(w.length >= 6);
	for (let i = 0; i < w.length; i += 2) assert.ok(Math.abs(w[i] - 139.7) < 12 && Math.abs(w[i + 1] - 35.6) < 10, `${w[i]}, ${w[i + 1]}`);
	const line = new Float64Array(722);
	for (let i = 0; i < 361; i++) {
		line[2 * i] = i - 180;
		line[2 * i + 1] = 35.6;
	}
	const l = near(line, false);
	assert.equal(l.length, 1);
	assert.ok(l[0].length < 40 && l[0].some((v, i) => !(i % 2) && Math.abs(v - 140) < 1));
});
test("大きい面をどのタイルの周りに切っても、タイルの真ん中が内か外かは変わらない", () => {
	const D = Math.PI / 180,
		vec = (a, b) => [Math.cos(b * D) * Math.cos(a * D), Math.cos(b * D) * Math.sin(a * D), Math.sin(b * D)],
		dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
		cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
		unit = (a) => a.map((v) => v / Math.hypot(...a));
	const pole = [];
	for (let a = -180; a <= 180; a += 2) pole.push(a, -70 + 5 * Math.sin(a * D * 3));
	for (let b = -70; b >= -90; b -= 2) pole.push(180, b);
	for (let a = 180; a >= -180; a -= 2) pole.push(a, -90);
	for (let b = -90; b <= -70; b += 2) pole.push(-180, b);
	/** 球の上の丸（中心と半径）と、極を囲む面 */
	const disc = (lon, lat, r) => {
		const c = vec(lon, lat),
			e = unit(cross([0, 0, 1], c)),
			n = cross(c, e),
			p = new Float64Array(1440);
		for (let i = 0; i < 720; i++) {
			const a = (i / 2) * D,
				v = c.map((q, k) => q * Math.cos(r * D) + (e[k] * Math.cos(a) + n[k] * Math.sin(a)) * Math.sin(r * D));
			p[2 * i] = Math.atan2(v[1], v[0]) / D;
			p[2 * i + 1] = Math.asin(v[2]) / D;
		}
		return [p, (a, b) => Math.acos(dot(vec(a, b), c)) / D - r];
	};
	const areas = [
		[new Float64Array(pole), (a, b) => b + 70 - 5 * Math.sin(a * D * 3)],
		...[
			[100, 60, 40],
			[-100, 50, 25],
			[20, 5, 35],
			[135, -25, 18],
			[-60, -15, 60],
			[0, 90, 30],
			[170, 60, 50],
		].map((a) => disc(...a)),
	];
	for (const order of [1, 2, 3])
		for (let npix = 0; npix < 12 * 4 ** order; npix += 1) {
			const near = around(order, npix),
				[lon, lat] = tilePoint(order, npix)(0.5, 0.5),
				c = vec(lon, lat),
				e = unit(cross([0, 0, 1], c)),
				n = cross(c, e);
			areas.forEach(([ring, gap], k) => {
				const g = gap(lon, lat);
				if (Math.abs(g) < 1) return;
				let inside = false;
				for (const p of near(ring, true)) {
					const q = [];
					for (let i = 0; i < p.length; i += 2) {
						const v = vec(p[i], p[i + 1]),
							z = dot(v, c);
						assert.ok(z > 0, "on the near side");
						q.push([dot(v, e) / z, dot(v, n) / z]);
					}
					for (let i = 0, j = q.length - 1; i < q.length; j = i++)
						if (q[i][1] > 0 !== q[j][1] > 0 && 0 < ((q[j][0] - q[i][0]) * -q[i][1]) / (q[j][1] - q[i][1]) + q[i][0])
							inside = !inside;
				}
				assert.equal(inside, g < 0, `area ${k}, tile ${order}/${npix} at ${lon}, ${lat}`);
			});
		}
});
test("範囲に寄る視点と、開ける名前", () => {
	const v = fit([139, 35, 140, 36], 1000, 800);
	assert.deepEqual([v.lon, v.lat], [139.5, 35.5]);
	assert.ok(v.zoom > 8 && v.zoom < 10, String(v.zoom));
	assert.equal(fit([0, 0, 0, 0], 1000, 800).zoom, 17);
	assert.equal(fit([-180, -90, 180, 90], 1000, 800).zoom, 3.6);
	for (const n of ["a.GeoJSON", "b.zip", "c.kml", "d.geojson.gz", "e.geopbf", "f.glb", "g.las", "h.copc.laz"])
		assert.ok(KINDS.test(n), n);
	for (const n of ["a.heic", "b.e57"]) assert.ok(!KINDS.test(n), n);
});
/** 編集を終えた時と同じ、日付変更線で切らない GeoPBF */
const uncut = async (type, coordinates) =>
	readGeoPBF(
		new Uint8Array(
			(
				await new GeoPBFBase({ name: "t", cut: false }).set({
					type: "FeatureCollection",
					features: [{ type: "Feature", properties: {}, geometry: { type, coordinates } }],
				})
			).arrayBuffer,
		),
	)[0];
const box = (w, s, e, n) => [
	[w, s],
	[e, s],
	[e, n],
	[w, n],
	[w, s],
];
test("日付変更線をまたぐ形は、切っていなくても近い方へつながる（地球を反対に回らない）", async () => {
	const face = await uncut("Polygon", [box(170, -8, -165, 5), box(-178, -3, -172, 2)]),
		far = (lon, lat) => distance(face, lon, lat);
	for (const lon of [172, 179.9, -179.9, -167]) assert.equal(far(lon, 0), 0, `inside at ${lon}`);
	assert.ok(far(-175, 0) > 1e5, "the hole");
	for (const lon of [0, 100, -100, 160]) assert.ok(far(lon, 0) > 1e5, `outside at ${lon}`);
	const line = await uncut("LineString", [
		[-170, 10],
		[175, 10],
		[-175, 20],
	]);
	assert.deepEqual([...line.parts[0]], [-170, 10, -185, 10, -175, 20]);
	const { bounds } = pack(buildGeoPBF(new Uint8Array(0), writeShape(face)), "a");
	assert.deepEqual(bounds, [170, -8, 195, 5]);
	const l = items([face], {})[0],
		on = (lon) => placer(3, lonLatToNest(lon, 0, 3))(l) !== null;
	assert.ok(on(171) && on(-166));
	for (const lon of [0, 100, -100]) assert.ok(!on(lon), `no band at ${lon}`);
});
test("極を囲む形は極まで塗り、世界を囲む四角はそのまま", async () => {
	const [cap] = readGeoPBF(
		buildGeoPBF(new Uint8Array(0), writeShape({ type: 2, parts: [Float64Array.of(0, 70, 90, 75, 170, 70, -90, 75)] })),
	);
	for (const lon of [-170, -45, 45, 179]) {
		assert.equal(distance(cap, lon, 85), 0, `${lon}`);
		assert.ok(distance(cap, lon, 50) > 1e5);
	}
	const world = await uncut("Polygon", [box(-180, -60, 180, 60)]);
	assert.equal(world.parts[0].length, 8);
	assert.equal(distance(world, 20, 0), 0);
});
test("編集が作った物：長い辺は大円に沿い、日付変更線の向こうへも続く。色は編集中と同じで、自分の色が在ればそれ", () => {
	const s = { type: 2, parts: [Float64Array.of(150, 40, 210, 40, 210, 20, 150, 20)], props: {} },
		[plain] = items([s], {}, true),
		[drawn] = items([s], {}, true, true),
		top = (it) => Math.max(...it.ll[0].filter((_, i) => i % 2));
	assert.equal(top(plain), 40);
	assert.ok(top(drawn) > 43 && top(drawn) < 45, String(top(drawn)));
	const lon = drawn.ll[0].filter((_, i) => !(i % 2));
	assert.ok(Math.min(...lon) >= 150 - 1e-9 && Math.max(...lon) <= 210 + 1e-9);
	assert.equal(plain.look, undefined);
	assert.deepEqual(drawn.look, DRAWN);
	assert.equal(items([{ ...s, props: { fill: "#0f0" } }], {}, true, true)[0].look.fill, "#0f0");
	const file = buildGeoPBF(new Uint8Array(0), writeShape(s));
	assert.equal(nearest([file], 180, 42, 10), null);
	assert.ok(nearest([file], 180, 42, 10, undefined, undefined, true), "tapped inside the bulge");
	assert.equal(pack(file, "a", undefined, {}, undefined, true).drawn, true);
});
test("編集が渡す切らない形でも、日付変更線をまたぐギザギザの面の頂点が欠けない（geopbf 2.3.0 から）", async () => {
	const wrap = (x) => (x > 180 ? x - 360 : x);
	for (let k = 0; k < 60; k++) {
		const n = 4 + (k % 6),
			ring = Array.from({ length: n }, (_, i) => {
				const a = k + (i / n) * 2 * Math.PI,
					r = 5 + ((k * 7 + i * 11) % 15);
				return [wrap(180 + r * Math.cos(a)), r * Math.sin(a)];
			});
		assert.equal((await uncut("Polygon", [[...ring, ring[0]]])).parts[0].length, 2 * n, `ring ${k}`);
	}
});
