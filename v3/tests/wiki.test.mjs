// 記事の行き先：?lang= に何が来ても、Wikipedia の外へは行かない
import assert from "node:assert/strict";
import test from "node:test";
import { articleOf, articleUrl } from "../pages/wiki.ts";
test("an article link never leaves Wikipedia, whatever the language is", () => {
	assert.equal(articleUrl({ lang: "ja", title: "富士 山" }), `https://ja.wikipedia.org/wiki/${encodeURIComponent("富士_山")}`);
	for (const lang of ["evil.example/", "a.b", "", "constructor"])
		assert.equal(new URL(articleUrl({ lang, title: "x" }, true)).host, "en.m.wikipedia.org");
	assert.equal(articleOf({ en: "Fuji" }, "constructor").lang, "en");
	assert.equal(articleOf({}, "constructor"), null);
});
