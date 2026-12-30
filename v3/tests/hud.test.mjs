// 頁の計器と出典。
import test from "node:test";
import assert from "node:assert/strict";
import { scaleLength } from "../app/hud.ts";
import { DEFAULT, credits } from "../src/sources.ts";

test("スケール：1・2・5 の長さで、幅に収まり、短すぎない", () => {
	for (let m = 0.05; m < 1e5; m *= 1.13) {
		const { length, px, parts } = scaleLength(m, 130);
		assert.ok(px <= 130.001 && px > 50, `${m}: ${px}`);
		assert.match(length.toPrecision(3), /^0?[.0]*[125][.0]*(e[+]\d+)?$/);
		assert.ok(parts === 5 || parts === 4);
	}
});
test("出典：足す分が先・同じ物は 1 つ・OSM だけの項は重ねない・他の名が並ぶ項は残す", () => {
	const text = credits(DEFAULT.credit, [
		"© OpenStreetMap contributors · Overture Maps",
		"Overture Maps\n© OpenStreetMap contributors, Microsoft",
	]).map((c) => c.text);
	assert.equal(text[0], "© OpenStreetMap");
	assert.deepEqual(text.slice(-2), ["Overture Maps", "© OpenStreetMap contributors, Microsoft"]);
	assert.ok(["3DBAG", "swisstopo", "Estonia", "GeoBasis-DE", "GUGiK", "New York"].every((n) => text.some((t) => t.includes(n))));
	assert.deepEqual(credits([], ["© OpenStreetMap contributors"]), [{ text: "© OpenStreetMap contributors" }]);
});
test("注意の文：https の URL だけがリンクになる", async () => {
	globalThis.document = { createElement: (tag) => ({ tag, append() {} }) };
	const { linked } = await import("../app/hud.ts"),
		out = linked("表示4.0（https://example.com/a_b?x=1）、http://no.example\n次");
	assert.deepEqual(
		out.map((s) => (typeof s === "string" ? s : [s.tag, s.href])),
		["表示4.0（", ["a", "https://example.com/a_b?x=1"], "）、http://no.example\n次"],
	);
	delete globalThis.document;
});
