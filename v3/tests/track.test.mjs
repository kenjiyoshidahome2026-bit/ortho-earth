// 時刻の付いた軌跡：地物からの組み立て・補間・時計
import test from "node:test";
import assert from "node:assert/strict";
import { czmlToFeatures } from "geopbf/czml";
import { clockOf, lookOf, numberAt, pathSpan, pathTimes, positionAt, shownAt, spin, timedOf, trackOf } from "../drop/track.ts";
import { nearRate } from "../drop/play.ts";
import { ecef, toLonLat } from "../src/math.ts";

const T0 = Date.parse("2026-01-01T00:00:00Z"),
	iso = (s) => new Date(T0 + s * 1000).toISOString(),
	line = (n, extra = {}) => ({
		type: "Feature",
		geometry: { type: "LineString", coordinates: Array.from({ length: n }, (_, i) => [139 + i * 0.01, 35]) },
		properties: { name: "a", time: Array.from({ length: n }, (_, i) => iso(i * 600)), ele: Array(n).fill(100), ...extra },
	});
const near = (p, q, m = 1e-3) => assert.ok(p && Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < m, `${p} / ${q}`);
test("時刻の付いた線だけが軌跡になり、標本の間は直交座標の線形、外は無い", () => {
	const k = trackOf(line(3));
	near(positionAt(k, T0), ecef(139, 35, 100));
	near(positionAt(k, T0 + 600e3), ecef(139.01, 35, 100));
	const a = ecef(139, 35, 100),
		b = ecef(139.01, 35, 100);
	near(
		positionAt(k, T0 + 150e3),
		a.map((v, i) => v + (b[i] - v) / 4),
	);
	assert.equal(positionAt(k, T0 - 1), null);
	assert.equal(positionAt(k, T0 + 1200e3 + 1), null);
	assert.deepEqual(k.props, { name: "a" });
	assert.equal(trackOf({ geometry: { type: "Point", coordinates: [0, 0] }, properties: { time: [iso(0)] } }), null);
	assert.equal(trackOf({ ...line(2), properties: { time: "2026" } }), null);
});
test("部品に分かれた線：入れ子の時刻、縫い目の点（時刻なし）は除く、順が逆でも並べ直す", () => {
	const k = trackOf({
		geometry: {
			type: "MultiLineString",
			coordinates: [
				[
					[179, 0],
					[180, 0],
				],
				[
					[-180, 0],
					[-179, 0],
				],
			],
		},
		properties: {
			time: [
				[iso(0), null],
				[null, iso(100)],
			],
			ele: [
				[5, null],
				[null, 7],
			],
		},
	});
	assert.equal(k.t.length, 2);
	const [lon, , h] = toLonLat(positionAt(k, T0 + 100e3));
	assert.ok(Math.abs(lon + 179) < 1e-6 && Math.abs(h - 7) < 1e-3);
	const r = trackOf({
		geometry: {
			type: "LineString",
			coordinates: [
				[1, 0],
				[0, 0],
			],
		},
		properties: { time: [iso(9), iso(0)] },
	});
	assert.ok(r.t[0] < r.t[1]);
	near(positionAt(r, T0), ecef(0, 0));
});
test("CZML：出ている区間・見た目・線の範囲・時計", () => {
	const packets = [
		{
			id: "document",
			version: "1.0",
			clock: { interval: `${iso(0)}/${iso(3600)}`, currentTime: iso(60), multiplier: 50, range: "CLAMPED" },
		},
		{
			id: "car",
			name: "Car",
			availability: `${iso(0)}/${iso(1800)}`,
			position: { epoch: iso(0), cartographicDegrees: [0, 139, 35, 0, 3600, 140, 35, 0] },
			point: { pixelSize: 12, color: { rgba: [255, 0, 0, 128] } },
			path: { width: 4, leadTime: 100, trailTime: 200, material: { solidColor: { color: { rgba: [0, 255, 0, 255] } } } },
			label: { text: "車", font: "12pt sans-serif", horizontalOrigin: "LEFT" },
		},
	];
	const { timed, rest } = timedOf(czmlToFeatures(packets).features, "a.czml", packets),
		[k] = timed.tracks;
	assert.equal(rest.length, 0);
	assert.deepEqual(timed.clock, { start: T0, end: T0 + 3600e3, current: T0 + 60e3, rate: 50, loop: false });
	assert.ok(positionAt(k, T0 + 1800e3));
	assert.equal(positionAt(k, T0 + 1801e3), null);
	assert.equal(k.look.point.color, `rgba(255,0,0,${128 / 255})`);
	assert.equal(k.look.path.color, "rgba(0,255,0,1)");
	assert.equal(k.look.label.px, 16);
	assert.equal(k.look.label.align, "left");
	assert.deepEqual(pathSpan(k, T0 + 1000e3), [T0 + 800e3, T0 + 1100e3]);
	assert.deepEqual(pathSpan(k, T0 + 1750e3), [T0 + 1550e3, T0 + 1800e3]);
	assert.equal(pathSpan(k, T0 + 1900e3), null);
});
test("慣性系の軌道は、標本の時刻ではその位置、間は慣性系で結ぶ", () => {
	const r = 7e6,
		w = (2 * Math.PI) / 5800,
		at = (s) => [r * Math.cos(w * s), r * Math.sin(w * s) * 0.6, r * Math.sin(w * s) * 0.8],
		l = [];
	for (let s = 0; s <= 3000; s += 100) l.push(s, ...at(s));
	const [k] = timedOf(
		czmlToFeatures([
			{ id: "document", version: "1.0" },
			{
				id: "sat",
				position: {
					epoch: iso(0),
					referenceFrame: "INERTIAL",
					interpolationAlgorithm: "LAGRANGE",
					interpolationDegree: 5,
					cartesian: l,
				},
			},
		]).features,
		"s",
	).timed.tracks;
	assert.ok(k.inertial);
	assert.equal(k.degree, 5);
	for (const s of [500, 1234]) {
		const m = spin(T0 + s * 1000),
			p = at(s),
			want = [0, 1, 2].map((i) => m[0][i] * p[0] + m[1][i] * p[1] + m[2][i] * p[2]);
		near(positionAt(k, T0 + s * 1000), want, 1);
	}
});
test("時計が無いファイル：全部が入る範囲を 2 分で。線の点は多すぎれば間引き、端は残す", () => {
	const c = clockOf([trackOf(line(7))], null);
	assert.deepEqual([c.start, c.end, c.rate, c.loop], [T0, T0 + 3600e3, 30, true]);
	assert.equal(nearRate(29), 30);
	assert.equal(nearRate(0), 1);
	assert.equal(nearRate(-60), 60);
	const k = trackOf(line(500)),
		t = pathTimes(k, 100);
	assert.ok(t.length < 250);
	assert.equal(t[0], k.t[0]);
	assert.equal(t.at(-1), k.t.at(-1));
	for (let i = 1; i < t.length; i++) assert.ok(t[i] > t[i - 1]);
});
test("時刻で変わる値", () => {
	assert.equal(numberAt({ epoch: iso(0), number: [0, 10, 100, 20] }, T0 + 50e3), 15);
	assert.equal(numberAt({ epoch: iso(0), number: [0, 10, 100, 20] }, T0 + 500e3), 20);
	assert.equal(numberAt(undefined, T0), null);
	const v = [{ interval: `${iso(0)}/${iso(10)}`, boolean: true }];
	assert.ok(shownAt(v, T0 + 5e3));
	assert.ok(!shownAt(v, T0 + 50e3));
	assert.ok(shownAt(undefined, T0));
	assert.equal(lookOf({ name: "x", stroke: "#123456" }).path.color, "#123456");
});
test("軌跡の範囲：日付変更線をまたげば、東へ続く数で返す", () => {
	const { timed } = timedOf(
		[
			{
				geometry: {
					type: "LineString",
					coordinates: [
						[179, 1],
						[-179, 2],
					],
				},
				properties: { time: [iso(0), iso(9)] },
			},
		],
		"a",
	);
	assert.deepEqual(
		timed.bounds.map((v) => +v.toFixed(6)),
		[179, 1, 181, 2],
	);
});
