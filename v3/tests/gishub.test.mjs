// 日本の公開 GIS データの目録：使える範囲・ファイルの並びと名前・札の見出し・この地点に効く地震
import assert from "node:assert/strict";
import { test } from "node:test";
import { attributesOf, filesOf, free, placeOf, resourceSource, sheetSource, shelvesOf } from "../pages/gishub/data.ts";
import { percent, quakesOf } from "../pages/gishub/single.ts";

test("licences: NC is never commercial", () => {
	assert.deepEqual(["CC_BY_4.0", "CC BY 4.0", "商用可", "CC BY-NC 4.0", "非商用", ""].map(free), [true, true, true, false, false, false]);
});
const zip = "https://example.jp/A29-19_14_GML.zip",
	set = {
		dataset_code: "A29",
		title: "用途地域",
		attributes: { A29_001: "行政区域コード", A29_004: "用途地域コード", A29_005: "用途地域名" },
		codelist: { A29_001: "admin-boundary", A29_004: { 1: "第一種低層住居専用地域" } },
		files: [
			{ target: `${zip}#A29-19_14100.geojson`, format: "geojson", scope: "都道府県", pref_code: "14", year: 2019 },
			{ target: `${zip}#A29-19_14100.shp`, format: "shp", scope: "都道府県", pref_code: "14", year: 2019 },
			{ target: "https://example.jp/a.zip#a.geojson", format: "geojson", scope: "全国" },
		],
	};
test("the files of a dataset, and what a card shows", () => {
	assert.deepEqual(
		filesOf(set).map((f) => placeOf(f, new Map([["14100", "横浜市"]]))),
		["全国", "神奈川 横浜市"],
	);
	assert.equal(placeOf({ target: "a.zip#x_13000.geojson", format: "geojson" }), "東京（全域）");
	assert.deepEqual(attributesOf(set)[0], ["A29_001", "行政区域コード"]);
	const s = sheetSource(set, set.files[0], new Map([["14100", "横浜市"]]));
	assert.equal(s.name, "用途地域 · 神奈川 横浜市（2019）");
	assert.deepEqual(
		s.fields.map((f) => f[0]),
		["A29_005", "A29_001", "A29_004"],
	);
	assert.deepEqual(s.fields[2][2], { 1: "第一種低層住居専用地域" });
	// 古い目録：属性が並び
	assert.deepEqual(attributesOf({ attributes: [{ code: "a", label: "種別", codelist: [{ code: "1", label: "川" }] }] }), [
		["a", "種別", { 1: "川" }],
	]);
});
test("open data of a town", () => {
	const s = (title, cat) => ({ id: "9", title, cat, license: "", res: [], crs: 6676 }),
		e = {
			code: "22100",
			pref: "静岡県",
			city: "静岡市",
			orgTitle: "",
			sets: [s("R3", "地番図・地籍"), s("AED", "医療・AED"), s("R4", "地番図・地籍")],
		};
	assert.deepEqual(
		shelvesOf(e).map(([k, l]) => [k, l.map((s) => s.title)]),
		[
			["地番図・地籍", ["R4", "R3"]],
			["医療・AED", ["AED"]],
		],
	);
	assert.equal(resourceSource(e, e.sets[0], { name: "", fmt: "csv", url: "https://a.jp/download?id=3" }).as, "9.csv");
	const r = resourceSource(e, e.sets[0], { name: "筆", fmt: "zip", url: "https://a.jp/x.ZIP" });
	assert.equal(r.as, undefined);
	assert.equal(r.crs, 6676);
});
test("earthquakes that matter here", () => {
	const list = quakesOf(
		{
			Fault: [
				{ ltename: "立川断層帯", eqgroup: "A", score: "0.17", magnitude: "-6.8", probability: "0.0135", i55_ps: "0.41" },
				{
					ltename: "南海トラフ沿いで発生する大地震",
					eqgroup: "C",
					score: "0.67",
					magnitude: "-8.2,-9.1",
					probability: "0.778",
					i55_ps: "0.098",
				},
			],
		},
		["立川断層帯", "標津断層帯"],
	);
	assert.deepEqual(
		list.map((q) => [q.why, q.magnitude, q.bands]),
		[
			["海溝型・プレート間", "8.2〜9.1", []],
			["主要活断層", "6.8", ["立川断層帯"]],
		],
	);
	assert.deepEqual(quakesOf(null, []), []);
	assert.deepEqual([0.0135, 0.778, 0.0002, NaN].map(percent), ["1.4%", "78%", "0.1% 未満", "?"]);
});
