// 世界の国の頁：台帳の値・旗の SVG・ローマ字の検索
import assert from "node:assert/strict";
import { test } from "node:test";
import { find, isIn, lastYear, values } from "../pages/world/data.ts";
import { colorsOf, ratioOf } from "../pages/world/flag.ts";
import { hebon2kana, kanaPattern } from "../pages/world/romaji.ts";

test("値：欠けた年は、その前の年の値で埋める", () => {
	assert.deepEqual(values([2025, null, 5, null, 3]), { year: 2025, value: 5, by: [5, 5, 3, 3] });
	assert.deepEqual(values([2025, 7, null]).by, [7, null]);
	const at = (year) => ({ year, value: 1, by: [1] });
	assert.equal(lastYear([at(2026), ...Array.from({ length: 30 }, () => at(2025)), undefined]), 2025);
	assert.equal(lastYear([]), 0);
});
test("国を引く・組織で絞る", () => {
	const n = { key: "JP", iso: ["JP", "JPN", 392], ioc: "JPN", un: "1956-12-18" };
	for (const id of ["jp", "JPN", "392"]) assert.equal(find([n], id), n);
	assert.equal(find([n], "FR"), null);
	assert.deepEqual(
		["G7", "NATO", "un", "territory"].map((g) => isIn(n, g)),
		[true, false, true, false],
	);
});
test("旗：縦横比と色", () => {
	assert.equal(ratioOf('<svg viewBox="0 0 900 600">'), "3:2");
	assert.equal(ratioOf('<svg width="512" height="256">'), "2:1");
	assert.deepEqual(colorsOf('<path fill="#FFF"/><path fill="none" stroke="#bc002d"/><path style="fill:#ffffff"/>'), [
		"#ffffff",
		"#bc002d",
	]);
});
test("ローマ字でカタカナの名前に当たる", () => {
	for (const s of ["osutoraria", "oosutoraria"]) assert.match("オーストラリア", new RegExp(kanaPattern(hebon2kana(s))));
});
