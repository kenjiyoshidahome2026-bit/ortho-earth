// 保存：範囲の大きさ・要るタイル・鍵・保存した地名の探し方。
import test from "node:test";
import assert from "node:assert/strict";
import { lonLatToNest, nestToLonLat } from "equaltiles";
import { boxOf, cells, fits, human, sizeOf, wanted } from "../save/plan.ts";
import { keyOf } from "../save/store.ts";
import { lookup } from "../save/panel.ts";

const tokyo = { lon: 139.767, lat: 35.681, zoom: 14 },
	box = boxOf(tokyo, 1000, 700);
test("範囲は画面の大きさ。引きすぎた画面は保存できない", () => {
	const [w, h] = sizeOf(box);
	assert.ok(Math.abs(w / h - 10 / 7) < 0.01 && w > 7 && w < 12, `${w}`);
	assert.ok(fits(box));
	assert.ok(fits(boxOf({ ...tokyo, zoom: 11 }, 1000, 700)));
	assert.ok(!fits(boxOf({ ...tokyo, zoom: 7 }, 1000, 700)));
	assert.equal(human(12345678), "12 MB");
	assert.equal(human(1.5e9), "1.5 GB");
});
test("範囲の中のどの点のタイルも入る（日付変更線・極・面の境も）", () => {
	for (const [lon, lat] of [
		[139.767, 35.681],
		[180, -17],
		[-179.99, 65],
		[45, 41.8],
		[0, 0],
		[90, 89.9],
		[-30, -78],
	])
		for (const k of [3, 8, 12]) {
			const b = boxOf({ lon, lat, zoom: 12 }, 900, 700),
				got = new Set(cells(b, k));
			for (let i = 0; i <= 12; i++)
				for (let j = 0; j <= 12; j++) {
					const y = lat + b.dy * (j / 6 - 1),
						x = lon + b.dx * (i / 6 - 1);
					if (Math.abs(y) <= 90)
						assert.ok(got.has(lonLatToNest(((x + 540) % 360) - 180, y, k)), `${lon},${lat} order ${k}: ${x},${y}`);
				}
			if (k === 12 && Math.abs(lat) < 60)
				assert.ok(
					[...got].every((i) => {
						const p = nestToLonLat(k, i);
						return Math.abs(p[1] - lat) < b.dy + 0.04;
					}),
				);
		}
});
test("要るタイル：範囲の全部の段と、世界の粗い段。衛星の絵は地図に替わる所まで", () => {
	const map = wanted("map", [0, 2, 4, 6, 8, 10, 12], box, 2),
		n = (k) => map.filter((c) => c[0] === k).length;
	assert.equal(n(0), 12);
	assert.equal(n(2), 192);
	assert.ok(n(4) >= 1 && n(4) < 6);
	assert.ok(n(12) > n(10));
	assert.equal(new Set(map.map(String)).size, map.length);
	assert.ok(wanted("buildings", [12], box, 2).every((c) => c[0] === 12));
	const s = wanted("satellite", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], box, 2),
		top = Math.max(...s.map((c) => c[0]));
	assert.ok(top >= 5 && top <= 8, `${top}`);
	assert.equal(s.filter((c) => c[0] === top).length % 4, 0);
	assert.ok(wanted("satellite", [0, 1, 2, 3], box, 2).every((c) => c[0] <= 3));
});
test("鍵：毎回変わる印は除き、版と読む所は残す", () => {
	assert.equal(keyOf("https://a.b/x/index.json?t=5", null), "https://a.b/x/index.json");
	assert.equal(keyOf("https://a.b/f.pmtiles?v=1-2", "bytes=0-9"), "https://a.b/f.pmtiles?v=1-2|0-9");
});
test("保存した地名：ぴったり・前方一致・含むの順、同じなら大きい町から", () => {
	const p = (name, kind, en) => ({ name, kind, en, lon: 0, lat: 0 }),
		l = [p("東渋谷", "town"), p("渋谷", "station", "Shibuya"), p("渋谷区", "city"), p("渋谷", "suburb", "Shibuya")];
	assert.deepEqual(
		lookup(l, "渋谷", "ja").map((h) => [h.title, h.exact]),
		[
			["渋谷", true],
			["渋谷", true],
			["渋谷区", false],
			["東渋谷", false],
		],
	);
	assert.deepEqual(
		lookup(l, "shib", "en").map((h) => [h.title, h.note]),
		[
			["Shibuya", "渋谷"],
			["Shibuya", "渋谷"],
		],
	);
	assert.deepEqual(lookup(l, " ", "ja"), []);
});
