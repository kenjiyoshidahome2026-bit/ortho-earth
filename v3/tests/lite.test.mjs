// 低スペックモードの既定と、選択の残し方。
import test from "node:test";
import assert from "node:assert/strict";
import { keepLite, liteChoice } from "../app/lite.ts";
import { lowSpec } from "../src/globe.ts";

const store = () => {
	const m = new Map();
	return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
};
test("端末の見立て：メモリ 4 GB 以下は低スペック。分からない端末は決めつけない", () => {
	assert.equal(lowSpec({ deviceMemory: 4 }), true);
	assert.equal(lowSpec({ deviceMemory: 8 }), false);
	assert.equal(lowSpec({}), false);
});
test("選択：見立てと違う方だけを残し、URL の値はその時だけ勝つ", () => {
	const s = store(),
		q = (t) => new URLSearchParams(t);
	assert.equal(liteChoice(q(""), s), undefined);
	keepLite(false, true, s);
	assert.equal(liteChoice(q(""), s), false);
	assert.equal(liteChoice(q("lite=1"), s), true);
	assert.equal(liteChoice(q(""), s), false);
	keepLite(true, true, s);
	assert.equal(liteChoice(q(""), s), undefined);
	assert.equal(liteChoice(q(""), null), undefined);
});
