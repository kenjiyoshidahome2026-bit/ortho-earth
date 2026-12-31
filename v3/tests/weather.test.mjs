// 本物の雲：温度の読み・衛星の選び方・境の混ぜ方・要る升。
import test from "node:test";
import assert from "node:assert/strict";
import { Camera } from "../src/camera.ts";
import { TILE, tilesIn } from "../src/weather-grid.ts";
import { SATS, blend, calm, coldness, halves, needed, paletteOf } from "../src/weather-heat.ts";
import { TABLE, tableXml } from "./make-weather.mjs";

const px = (list) => Uint8ClampedArray.from(list.flatMap(([r, g, b, a = 255]) => [r, g, b, a])),
	near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not near ${b}`);
test("GIBS の色を温度に戻す：表の色・灰色の 2 つの意味・混ざった色・写っていない所", () => {
	const read = paletteOf(tableXml),
		one = (...c) => read(px(c), c.length, 1);
	for (const [r, g, b, t] of TABLE.filter((c) => c[3] > -70)) near(one([r, g, b])[0], t, 0.6, `${r},${g},${b}`);
	near(one([102, 102, 102])[0], 56 - (102 / 197) * 56, 1, "a lone grey is warm");
	near(one([90, 0, 0], [102, 102, 102])[1], -73, 1, "next to a deep cloud it is cold");
	const mix = one([197, 197, 197], [98, 226, 226], [0, 255, 255])[1];
	assert.ok(mix < 1 && mix > -2, `half grey, half cyan is in between: ${mix}`);
	assert.ok(Number.isNaN(one([10, 10, 10, 0])[0]));
	assert.throws(() => paletteOf("<ColorMaps/>"));
});
test("とても高い雲の芯：灰色が何画素も続いても、まわりが冷たい色なら、中ほどまで冷たい", () => {
	const read = paletteOf(tableXml),
		w = 15,
		draw = (rim, sea) =>
			px(
				Array.from({ length: w * w }, (_, i) => {
					const d = Math.max(Math.abs((i % w) - 7), Math.abs(Math.floor(i / w) - 7));
					return d < 4 ? [102, 102, 102] : d === 4 ? rim : sea;
				}),
			),
		mid = 7 * w + 7;
	near(read(draw([90, 0, 0], [0, 255, 255]), w, w)[mid], -73, 1, "the core of a deep cloud");
	near(read(draw([0, 255, 255], [90, 0, 0]), w, w)[mid], 56 - (102 / 197) * 56, 1, "warm sea ringed by thin cloud");
});
test("1 画素だけの飛び抜けた温度は、まわりに合わせる", () => {
	const t = new Float32Array(25).fill(10);
	t[12] = -70;
	t[7] = 11;
	const out = calm(t, 5, 5);
	assert.equal(out[12], 10);
	assert.equal(out[7], 10);
	t[13] = -70;
	assert.equal(calm(t, 5, 5)[12], -70);
});
test("衛星：正面から見ている物だけを使い、読めなければ隣が代わる", () => {
	const all = [0, 1, 2, 3, 4];
	assert.deepEqual(needed(1, 8, all), [0], "Japan");
	assert.deepEqual(
		needed(1, 4, all).filter((i) => i < 2),
		[],
		"the Atlantic does not need the Pacific ones",
	);
	assert.ok(needed(2, 6, all).includes(4));
	assert.ok(needed(2, 6, [0, 3]).includes(3));
	assert.deepEqual(needed(1, 8, [2]), []);
	for (let row = 0; row < 5; row++) for (let col = 0; col < 10; col++) assert.ok(needed(row, col, all).length <= 3, `${row}/${col}`);
});
test("冷たさ：地表は 0・冷たいほど大きい。衛星の境で段が付かず、見えない極は空ける", () => {
	assert.equal(coldness(25, 0), 0);
	assert.equal(coldness(0, 60), 0);
	assert.equal(coldness(-80, 0), 100, "the tops of deep clouds are told apart");
	const flat = (i, t) => ({ sat: SATS[i], heat: new Float32Array(TILE * TILE).fill(t) }),
		row = blend(2, 9, [flat(0, -20), flat(1, -40)]).subarray(TILE * 256, TILE * 257); // 東経 144〜180 度の赤道
	let step = 0;
	for (let x = 1; x < TILE; x++) step = Math.max(step, Math.abs(row[x] - row[x - 1]));
	assert.ok(step < 4, `the largest step is ${step}`);
	// 見える縁の角度が違う 2 機（ひまわり 78 度・インド洋 70 度）の境：東経 93 度の高緯度
	const north = blend(0, 7, [flat(0, -40), flat(4, -40)]);
	let jump = 0;
	for (let y = 0; y < TILE; y++)
		for (let x = 1; x < TILE; x++) jump = Math.max(jump, Math.abs(north[y * TILE + x] - north[y * TILE + x - 1]));
	assert.ok(jump < 6, `the largest step in the north is ${jump}`);
	const pole = blend(0, 8, [flat(0, -60)]);
	assert.equal(pole[100], 0);
	assert.ok(pole[TILE * 511 + 100] > 100);
	const levels = halves(pole);
	assert.deepEqual(
		levels.map((l) => l.length),
		[512, 256, 128, 64, 32, 16, 8, 4, 2, 1].map((n) => n * n),
	);
	const mean = pole.reduce((a, b) => a + b) / pole.length;
	near(levels.at(-1)[0], mean, 3, "the smallest copy is the mean");
});
test("要る升：寄れば 1 枚・日付変更線をまたぐ・傾けると先の升も・引いても半球まで", () => {
	const at = (v) => {
		const c = new Camera({ lon: 137, lat: 36, zoom: 8, pitch: 0, bearing: 0, ...v });
		c.w = 960;
		c.h = 640;
		return tilesIn(c.eye()).map((t) => t.join("/"));
	};
	assert.deepEqual(at({}), ["1/8"]);
	assert.deepEqual(at({ lon: 179.9, lat: 30 }).sort(), ["1/0", "1/9"]);
	assert.ok(at({ lat: 50, zoom: 7, pitch: 70 }).includes("0/8"));
	assert.equal(at({ zoom: 5.5 })[0], "1/8");
	const far = at({ zoom: 3 });
	assert.ok(far.length > 12 && far.length <= 36, `${far.length} tiles`);
	assert.ok(!far.includes("1/3"), "the far side is not asked for");
	assert.equal(at({ lat: 89.9, zoom: 5 }).filter((t) => t[0] === "0").length, 10);
});
