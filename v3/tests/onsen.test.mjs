// 温泉の名前の音写：?lang= に、表に無い言葉（constructor など）が来ても止まらない
import assert from "node:assert/strict";
import test from "node:test";
import { onsenName, transliterates } from "../pages/onsen/names.ts";
test("a language that is not in the table gives no name", () => {
	for (const l of ["constructor", "__proto__", "tostring", "ja"]) {
		assert.equal(transliterates(l), false);
		assert.equal(onsenName(l, "くさつおんせん"), "");
	}
	assert.ok(transliterates("ru"));
	assert.notEqual(onsenName("ru", "くさつおんせん"), "");
});
