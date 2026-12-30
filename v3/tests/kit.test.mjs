// 地図の道具：計測の数字（v2 の計算と同じ値）、断面図の刻みと目盛、文言。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { geodesicArea, geodesicDistance } from "../../packages/ortho-core/src/geodesic.ts";
import { arc, area, areaText, comma, distText, distance } from "../kit/geodesic.ts";
import { nice, scale, walk } from "../kit/profile.ts";
import { PAPERS, layoutFor, zoomForScale } from "../kit/page.ts";
import { qrEncode } from "../kit/qrcode.ts";
import { markSize } from "../kit/share.ts";
import { wrap } from "../kit/shot.ts";
import { metersPerPixel } from "../src/camera.ts";
import { qrEncode as qrV2, qrSelfTest } from "../../packages/globe/src/gadgets/qrcode.ts";
import { useBody } from "../src/math.ts";

const TOKYO = [139.767, 35.681],
	OSAKA = [135.495, 34.702],
	SAPPORO = [141.35, 43.068];
test("距離と面積は v2 と同じ", () => {
	for (const [a, b] of [
		[TOKYO, OSAKA],
		[TOKYO, SAPPORO],
		[
			[179.9, 10],
			[-179.9, -10],
		],
		[
			[0, 0],
			[90, 0],
		],
		[
			[0, 0],
			[0.00001, 0],
		],
		[
			[0, 0],
			[179.9, 0.1],
		],
		[TOKYO, TOKYO],
	])
		assert.ok(Math.abs(distance(a, b) - geodesicDistance(a, b)) < 1e-6, `${a} ${b}`);
	for (const ring of [
		[TOKYO, OSAKA, SAPPORO],
		[
			[179, 1],
			[-179, 1],
			[-179, -1],
			[179, -1],
		],
		[
			[0, 80],
			[120, 80],
			[-120, 80],
		],
	])
		assert.ok(Math.abs(area(ring) / geodesicArea(ring) - 1) < 1e-12);
	assert.equal(area([TOKYO, OSAKA]), 0);
});
test("他の星は、その星の大きさで測る", () => {
	useBody({ a: 1737400, f: 0 });
	assert.ok(Math.abs(distance([0, 0], [90, 0]) - (1737400 * Math.PI) / 2) < 1e-3);
	assert.ok(
		Math.abs(
			area([
				[0, 0],
				[90, 0],
				[0, 90],
			]) /
				((4 * Math.PI * 1737400 ** 2) / 8) -
				1,
		) < 1e-9,
	);
	useBody({ a: 6378137, f: 1 / 298.257223563 });
});
test("大円：両端はそのまま、間は同じ間隔。日付変更線もまたぐ", () => {
	const l = arc([170, 50], [-170, 50], 10);
	assert.equal(l.length, 11);
	assert.deepEqual(
		[l[0], l[10]],
		[
			[170, 50],
			[-170, 50],
		],
	);
	assert.ok(l[5][1] > 50.4 && Math.abs(Math.abs(l[5][0]) - 180) < 1e-9);
	assert.deepEqual(arc(TOKYO, TOKYO, 2), [TOKYO, TOKYO, TOKYO]);
});
test("数字の字", () => {
	assert.deepEqual([12.34, 999, 1234, 12345, 1234567].map(distText), ["12.3 m", "999 m", "1.23 km", "12.3 km", "1,235 km"]);
	assert.deepEqual([1234, 1234567, 2.5e9].map(areaText), ["1,234 m²", "1.235 km²", "2,500 km²"]);
	assert.equal(comma("1234.5678"), "1,234.5678");
});
test("断面図：折れる点は必ず入り、道のりは増えていく。目盛は 1・2・5", () => {
	const v = [TOKYO, [139.8, 35.7], [139.8, 35.7], OSAKA],
		w = walk(v);
	assert.ok(w.at.length > 900 && w.at.length < 1010);
	assert.ok(w.s.every((s, i) => !i || s > w.s[i - 1]));
	assert.ok(Math.abs(w.s.at(-1) - w.total) < 1e-6);
	assert.ok(w.at.some((p) => p[0] === 139.8 && p[1] === 35.7));
	assert.ok(walk([TOKYO, [139.768, 35.681]]).at.length === 121);
	assert.deepEqual([0.3, 1.2, 3, 7, 70].map(nice), [0.5, 2, 5, 10, 100]);
	assert.deepEqual(scale(103, 870, false), { lo: 0, hi: 1000, step: 200 });
	assert.deepEqual(scale(0, 0, false), { lo: 0, hi: 10, step: 2 });
	assert.equal(scale(2000, 3000, true).lo, 0);
	assert.equal(scale(-20, 30, true).lo, -20);
});
test("QR：v2 の物（自己検査つき）と同じ桝。印は訂正できる分まで", () => {
	assert.ok(qrSelfTest());
	for (const u of ["https://www.ortho-earth.com/v3/#15.50/35.68100/139.76700/55t", "OJ", "x".repeat(134)]) {
		const q = qrEncode(u);
		assert.deepEqual(q, qrV2(u));
		const k = markSize(q.matrix.length, q.ec);
		assert.ok(k & 1 && (k * k <= 2 * q.ec || k <= 5), `${k} ${q.ec}`);
	}
	assert.throws(() => qrEncode("x".repeat(400)));
});
test("平面図：縮尺と紙の寸法が合う", () => {
	for (const p of Object.keys(PAPERS))
		for (const o of ["landscape", "portrait"]) {
			const l = layoutFor(p, o);
			assert.ok(l.inner.x > l.outer.x && l.cap.y + l.cap.h <= l.H && l.cap.y > l.outer.y + l.outer.h);
		}
	const w = 1400,
		mm = 277,
		z = zoomForScale(25000, mm, w);
	assert.ok(Math.abs((metersPerPixel(z) * w) / (mm / 1000) - 25000) < 1e-6);
	const g = { measureText: (s) => ({ width: s.length }) };
	assert.deepEqual(wrap(g, ["aa", "bb", "cccccccccc", "d"], 7), ["aa · bb", "cccccccccc", "d"]);
});
test("文言：25 の言語に、道具の字がある", () => {
	const t = JSON.parse(readFileSync(new URL("../public/kit.json", import.meta.url), "utf8")),
		ui = JSON.parse(readFileSync(new URL("../public/sky/ui.json", import.meta.url), "utf8"));
	assert.deepEqual(Object.keys(t), Object.keys(ui));
	assert.equal(Object.keys(t).length, 25);
	for (const l of Object.keys(t)) {
		for (const k of ["Copied", "Measure distance and area", "Click to start a route", "Length $1"]) assert.ok(t[l][k], `${l} ${k}`);
		for (const k of ["right click", "long press", "Menu", "Elevation profile"]) assert.ok(ui[l][k], `${l} ${k}`);
	}
});
