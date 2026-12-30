// 都市の頁の計算：住所から区・URL の状態・歩ける道の網・後から足す台帳
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import {
	buildWalkGraph,
	decodeWalk,
	depthTop,
	encodeWalk,
	facilityIndex,
	parseExtras,
	parseState,
	sheltersIn,
	subwayCodes,
	walkSearch,
	walkSnap,
	walkTo,
	wardOfAddress,
	writeState,
} from "../pages/city/core.ts";
const dir = new URL("../pages/city/towns/", import.meta.url),
	ALL = {};
for (const f of readdirSync(dir)) ALL[f.slice(0, -3)] = (await import(new URL(f, dir).href)).CITY;
const { yokohama: YK, kyoto: KT, asahikawa: AK, kawaba: KW } = ALL;

test("eight cities, each complete", () => {
	assert.equal(Object.keys(ALL).length, 8);
	const ids = Object.values(ALL);
	assert.equal(new Set(ids.map((c) => c.id)).size, 8);
	assert.equal(new Set(ids.map((c) => c.key)).size, 8, "what a visitor saved stays with its city");
	for (const [name, c] of Object.entries(ALL)) {
		assert.equal(c.id, name);
		for (const id of c.tour)
			assert.ok(
				c.spots.some((s) => s.id === id),
				`${name}: ${id}`,
			);
		for (const s of c.spots)
			assert.ok(
				c.wards.some((w) => w.code === s.ward),
				`${name}: ${s.id}`,
			);
	}
});
test("an address gives its ward", () => {
	assert.equal(wardOfAddress(YK, "神奈川県横浜市中区本町1")?.code, "14104");
	assert.equal(wardOfAddress(YK, "横浜市保土ヶ谷区天王町1")?.code, "14106", "both spellings");
	assert.equal(wardOfAddress(YK, "京都市中京区x"), null);
	assert.ok(wardOfAddress(AK, "北海道旭川市6条通9丁目46"), "a city without wards");
	assert.ok(wardOfAddress(KW, "群馬県利根郡川場村谷地"), "a village in a district");
});
test("the page's state goes to the URL and back", () => {
	assert.deepEqual(parseState(KT, "?hz=flood,hightide,tsunami,dosha").hz, ["flood", "dosha"], "an inland city has no surge");
	assert.equal(parseState(KT, "?ward=14104").ward, "", "a ward of another city");
	const s = parseState(YK, "?tab=risk&hz=flood&ward=14104&tr=bus");
	assert.deepEqual(parseState(YK, writeState(YK, "", s)), s);
	assert.equal(parseState(YK, "?spot=mm21").tab, "sight");
});
test("facilities, shelters and stations", () => {
	const all = new Set(Array.from({ length: 64 }, (_, i) => i)),
		rows = [
			[0, 0, "区役所", 0, "京都市北区x", "区役所"],
			[0, 0, "図書館", 3, "京都市中京区y", "図書館"],
		];
	assert.deepEqual(facilityIndex(KT, rows, "26104", all), [1]);
	assert.equal(
		sheltersIn(
			[
				[135.7, 35, "b", "京都市北区1", 1],
				["x", 1, "d", "京都市", 1],
			],
			"京都市",
		).length,
		1,
	);
	assert.equal(subwayCodes(YK.subway, "センター南").length, 2, "a station of two lines");
	assert.equal(depthTop(2), 5);
});
test("a walk follows the streets, across the cells of the ledger", () => {
	// 南北の道が、東西の道に T 字でつながる
	const lines = [
			{ kind: 0, pts: [13960000, 3545000, 13960000, 3545100, 13960000, 3545200] },
			{ kind: 0, pts: [13960000, 3545100, 13960200, 3545100] },
		],
		back = decodeWalk(encodeWalk(lines, 6980, 1772), 6980, 1772);
	assert.deepEqual(back, lines);
	const g = buildWalkGraph(back),
		home = [139.6, 35.45],
		to = walkTo(g, walkSearch(g, home, walkSnap(g, home)), [139.602, 35.451]);
	assert.ok(Math.abs(to.m - (111.2 + 181.2)) < 2, `${to.m} m, round the corner`);
	assert.equal(walkTo(g, walkSearch(g, home, walkSnap(g, home)), [139.65, 35.5]), null, "no street near");
});
test("places added later: a mistake is skipped, the rest stays", () => {
	const x = parseExtras(
		{
			spots: [
				{ id: "x-ok", name: { en: "New", ja: "新しい名所" }, lon: 139.11, lat: 36.7 },
				{ id: "far", name: "x", lon: 36.7, lat: 139.11 },
			],
			layers: [{ id: "evil", name: "x", file: "../x.json" }],
		},
		KW,
		"ja",
	);
	assert.deepEqual(
		x.spots.map((s) => s.name),
		["新しい名所"],
	);
	assert.equal(x.layers.length, 0);
});
// 名所の名は、英語のまま出す言語も在る（v2 と同じ）
test("every language has the words of the page", () => {
	const at = new URL("../public/pages/city/", import.meta.url),
		files = readdirSync(at);
	assert.equal(files.length, 25);
	for (const f of files) {
		const w = JSON.parse(readFileSync(new URL(f, at), "utf8"));
		for (const c of Object.values(ALL))
			for (const k of [c.title, c.cityName, c.riskNote, ...(f === "ja.json" ? c.spots.map((s) => s.name) : [])])
				assert.ok(w[k], `${f}: ${k}`);
	}
});
