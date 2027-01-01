// 名前をどの言語で見せるか：その言語の名前 → 読める土地の名前 → 英語 → 土地の名前。
import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { readable, say } from "../src/tongue.ts";
import { loadWords } from "../src/words.ts";

const kyiv = { name: "Київ", "name:en": "Kyiv", wikidata: "Q1899" },
	munich = { name: "München", "name:en": "Munich", wikidata: "Q1726" },
	osaka = { name: "大阪市", "name:en": "Osaka", wikidata: "Q35765" };
test("土地の名前が読める字ならそのまま、読めなければ英語", () => {
	assert.equal(say(munich, "fr"), "München");
	assert.equal(say(munich, "en"), "Munich");
	assert.equal(say(munich, "ja"), "Munich");
	assert.equal(say(kyiv, "ru"), "Київ");
	assert.equal(say(kyiv, "fr"), "Kyiv");
	assert.equal(say(osaka, "ja"), "大阪市");
	assert.equal(say(osaka, "zh"), "大阪市");
	assert.equal(say(osaka, "ko"), "Osaka");
});
test("その言語の名前が在れば先に出す。束の名前は表より先", () => {
	assert.equal(say(munich, "ja", { Q1726: "ミュンヘン" }), "ミュンヘン");
	assert.equal(say({ ...munich, "name:ja": "ミュンヘン市" }, "ja", { Q1726: "ミュンヘン" }), "ミュンヘン市");
	assert.equal(say({ ...munich, wikidata: "constructor" }, "ja", {}), "Munich");
});
test("英語が無ければ土地の名前。local はいつも土地の名前", () => {
	assert.equal(say({ name: "川端" }, "fr"), "川端");
	assert.equal(say({ "name:en": "Riverside" }, "ja"), "Riverside");
	assert.equal(say({}, "ja"), "");
	assert.equal(say(munich, "local", { Q1726: "ミュンヘン" }), "München");
});
test("初めの字で読めるかを決める。数字だけの名前は誰でも読める", () => {
	assert.ok(readable("(東京)", "ja") && !readable("(東京)", "de"));
	assert.ok(readable("1-2", "ar") && readable("Đà Nẵng", "vi") && readable("さいたま", "ja") && !readable("さいたま", "zh"));
	assert.ok(readable("София", "bg") && !readable("София", "tr"));
});
test("表は gzip のままでも読める", async (t) => {
	const body = Buffer.from(JSON.stringify({ Q1: "あ" }));
	for (const b of [body, gzipSync(body)]) {
		t.mock.method(globalThis, "fetch", async () => new Response(b));
		assert.deepEqual(await loadWords("https://x/", "ja"), { Q1: "あ" });
	}
	assert.equal(await loadWords("https://x/", "nl"), null, "no table for this language");
	t.mock.method(globalThis, "fetch", async () => new Response("", { status: 404 }));
	await assert.rejects(loadWords("https://x/", "ja"), /404/);
});
