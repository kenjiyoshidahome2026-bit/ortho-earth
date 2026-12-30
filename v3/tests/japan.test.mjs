import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { CITY, NONE, breaksOf, finder, paint, townOf } from "../japan/data.ts";
import { groupOf, poiFrom } from "../japan/names.ts";
import { clipped } from "../drop/pack.ts";
import { buildGeoPBF, keysHead, readGeoPBF, writeShape } from "../src/geopbf.ts";

const topology = JSON.parse(gunzipSync(readFileSync(new URL("../public/japan/cities.topojson.gz", import.meta.url)))),
	at = finder(topology),
	list = topology.objects.cities.geometries.map((g) => g.properties);
test("地点から市区町村が決まる。海と国外は無し", () => {
	for (const [lon, lat, code] of [
		[139.753, 35.694, "13101"],
		[139.47, 35.71, "13214"],
		[141.354, 43.062, "01101"],
		[127.68, 26.212, "47201"],
		[139.966, 35.737, "12203"],
	])
		assert.equal(at(lon, lat)?.code, code);
	assert.equal(at(139.85, 35.5), null);
	assert.equal(at(126.98, 37.56), null);
	const b = at.around("13101");
	assert.ok(b[0] < 139.753 && b[2] > 139.753 && b[2] - b[0] < 0.1);
	assert.equal(at.around("99999"), undefined);
});
test("市区町村の表に、数字が在る", () => {
	assert.ok(list.length > 1890);
	assert.equal(new Set(list.map((c) => c.code)).size, list.length);
	assert.equal(list.find((c) => c.code === "13214").pop, 129242);
	const all = list.reduce((n, c) => n + (c.pop ?? 0), 0);
	assert.ok(all > 125e6 && all < 127e6, String(all)); // 2020 年：1 億 2,615 万
});
test("数字の無い所は灰色。凡例の段は、下から順に続く", () => {
	const { style, key } = paint(
		[{ code: "1", density: null }, ...Array.from({ length: 60 }, (_, i) => ({ code: String(i + 2), density: i * 10 }))],
		CITY.find((m) => m.id === "density"),
	);
	assert.equal(style.colors["1"], undefined);
	assert.equal(style.color, NONE);
	assert.equal(key[0][1], null);
	assert.equal(key.at(-1)[2], null);
	for (let i = 1; i < key.length; i++) assert.equal(key[i][1], key[i - 1][2]);
	assert.equal(style.colors["2"], key[0][0]);
	assert.equal(style.colors["61"], key.at(-1)[0]);
	assert.ok(breaksOf([5, 5, 5]).length <= 1);
});
test("町丁目：水面は捨て、密度と 1 世帯の人数を出す", () => {
	assert.equal(townOf({ KEY_CODE: "1", HCODE: 8154 }), null);
	const t = townOf({ KEY_CODE: "131010010", S_NAME: "丸の内", JINKO: 100, SETAI: 40, AREA: 50000 });
	assert.equal(t.density, 2000);
	assert.equal(t.size, 2.5);
	assert.equal(townOf({ KEY_CODE: "2", JINKO: 0, SETAI: 0, AREA: 9 }).size, null);
});
test("範囲の外の筆を捨てる", () => {
	const lot = (x) =>
			writeShape({ type: 2, parts: [new Float64Array([x, 35, x + 0.1, 35, x + 0.1, 35.1, x, 35])], props: { n: String(x) } }, ["n"]),
		parts = [139, 145, 139.5].map(lot),
		body = Buffer.concat(parts),
		b = new Uint8Array(buildGeoPBF(keysHead(["n"]), body));
	assert.equal(readGeoPBF(b).length, 3);
	assert.deepEqual(
		readGeoPBF(clipped(b, [138, 34, 140, 36])).map((s) => s.props.n),
		["139", "139.5"],
	);
});
test("施設と地形の名前の組分け。地方の主な施設ほど、引いても出る", () => {
	assert.equal(groupOf(311, "富士山"), "landform");
	assert.equal(groupOf(311, "3776"), null);
	assert.equal(groupOf(311, ""), null);
	assert.equal(poiFrom(255), 14);
	assert.ok(poiFrom(0) > poiFrom(200));
});
