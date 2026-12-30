// 国の塗り分け（choro/）：分け方・CSV の結び付け・国の形の分け方。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { classify, patches } from "../choro/classes.ts";
import { howFor, indexOf, join, placed, rowsOf, textOf } from "../choro/csv.ts";
import { gather, neighbours, valueIn, yearsOf } from "../choro/lands.ts";
import { readGeoPBF } from "../src/geopbf.ts";

const bytes = readFileSync(new URL("../public/pages/clock-lands.geopbf", import.meta.url)),
	shapes = gather(readGeoPBF(new Uint8Array(bytes[0] === 31 ? gunzipSync(bytes) : bytes))),
	index = indexOf([
		{ codes: ["JP", "JPN", 392], names: ["Japan", "日本"] },
		{ codes: ["FR", "FRA", 250], names: ["France"] },
		{ codes: ["CI", "CIV", 384], names: ["Côte d'Ivoire"] },
		{ codes: ["US", "USA", 840], names: ["United States", undefined] },
	]);

test("分け方：同じ数ずつ・桁・0 を真ん中・種類・値の無い国", () => {
	const q = classify([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, null], "quantile");
	assert.equal(q.key.length, 7);
	assert.equal(q.key[0].label, "1 – 3");
	assert.equal(q.blank, 1);
	assert.equal(q.colors[14], null);
	assert.deepEqual(q.colors[0], [238, 244, 248]);
	assert.deepEqual(q.colors[13], [24, 66, 111]);
	assert.equal(classify([5, 5, 5], "quantile").key.length, 1);
	assert.deepEqual(
		classify([-2, 0, 1], "diverging").colors.map((c) => c.join()),
		["43,95,147", "243,241,238", "210,120,56"],
	);
	assert.equal(classify([1, 1e7, 10, 100, 1e3, 1e4, 1e5, 1e6], "log", "blue", (v) => String(Math.round(v))).key[1].label, "10 – 100");
	assert.deepEqual(
		classify(["b", "a", null], "kinds").key.map((k) => k.label),
		["a", "b"],
	);
	assert.deepEqual(classify([null], "quantile").key, []);
});
test("CSV：国の列を見つけ、値の列を選ぶ", () => {
	const t = join("a", 'Data Source,x\r\n\r\nname,code,2020,2021\r\n"Japan",JPN,1,"1,234"\r\nMars,MRS,2,3\r\nIvory,384,3,-4%\r\n', index);
	assert.deepEqual([t.by, t.matched, t.total, t.missed, t.first.name], ["code", 2, 3, ["MRS"], "2021"]);
	assert.deepEqual(
		[...t.read(t.first)],
		[
			[0, 1234],
			[2, -4],
		],
	);
	assert.equal(howFor([1234, -4]), "diverging");
	assert.equal(howFor([1, 5000]), "log");
	assert.equal(howFor(["x", null]), "kinds");
	// 欧州の書き方と、名前の揺れ
	const e = join("b", "Land;Wert\ncote d’ivoire;1.234,5\nFRANCE;2\n", index);
	assert.deepEqual(
		[...e.read(e.first)],
		[
			[2, 1234.5],
			[1, 2],
		],
	);
	assert.throws(() => join("c", "a,b\n1,2\n3,4\n", index), /No column matches/);
	assert.throws(() => join("d", "code\nJP\nFR\n", index), /no column with values/);
	assert.throws(() => join("e", "", index), /No column matches/);
	assert.deepEqual(rowsOf('a,"b ""c""\n,d"\n').rows, [["a", 'b "c"\n,d']]);
	const sjis = new Uint8Array([0x93, 0xfa, 0x96, 0x7b]);
	assert.equal(textOf(sjis), "日本");
	assert.equal(textOf(new TextEncoder().encode("日本").slice(0, 5)), "日");
});
test("場所の列が在る CSV は、点として開く", () => {
	for (const s of ["name,lon,lat\na,1,2", "名称,緯度,経度\na,1,2", "id,shape_text\n1,POINT(1 2)"]) assert.ok(placed(s), s);
	assert.ok(!placed("country,value\nJP,1"));
});
test("国の形：海外の県は本国と分け、隣は違う色になる", () => {
	for (const k of ["JP", "FR", "GF", "RE", "YT", "GP", "MQ", "SJ", "BQ", "CC", "CX", "NO", "TW", "B89"]) assert.ok(shapes.has(k), k);
	assert.ok(shapes.get("FR").every((r) => r.every(([x, y]) => x > -6 && y > 41)));
	const lands = [...shapes].map(([key, rings]) => ({ key, rings })),
		pairs = neighbours(lands),
		at = (k) => lands.findIndex((l) => l.key === k),
		c = patches(lands.length, pairs);
	assert.ok(pairs.some(([a, b]) => [a, b].sort().join() === [at("FR"), at("ES")].sort().join()));
	assert.ok(!pairs.some((p) => p.includes(at("JP"))));
	for (const [a, b] of pairs) assert.notEqual(c[a], c[b]);
	assert.ok(Math.max(...c) <= 13);
});
test("年ごとの値", () => {
	assert.deepEqual(valueIn([2025, null, 5, 4], null), { value: 5, year: 2024 });
	assert.deepEqual(valueIn([2025, null, 5, 4], 2023), { value: 4, year: 2023 });
	assert.equal(valueIn([2025, null, 5, 4], 2025), null);
	assert.equal(valueIn([2025, 5], 2010), null);
	assert.equal(valueIn([-1, 1000], null), null);
	assert.deepEqual(yearsOf([{ row: { p: [2025, 1, 2, 3] } }, { row: { p: [2020, 1] } }, { row: {} }], "p"), [2020, 2025]);
});
