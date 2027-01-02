// 検索とSNSの札：V3 の頁（v3/*.html）はどれも、canonical・説明・共有の絵（og / twitter）を持つ。
// 共有の札が無いと、Facebook や X に貼った時に絵が出ない。og:url は canonical と同じ。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../", import.meta.url),
	pages = readdirSync(dir).filter((f) => f.endsWith(".html"));
const meta = (s, key) => s.match(new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`))?.[1];

for (const f of pages) {
	test(`${f} の札`, () => {
		const s = readFileSync(new URL(f, dir), "utf8");
		if (/name="robots" content="noindex/.test(s)) return;
		const canonical = s.match(/<link rel="canonical" href="([^"]*)"/)?.[1];
		assert.ok(canonical?.startsWith("https://www.ortho-earth.com/v3/"), "canonical");
		assert.ok(meta(s, "description"), "description");
		assert.equal(meta(s, "og:url"), canonical, "og:url");
		for (const k of ["og:type", "og:title", "og:description", "og:image", "twitter:card"]) assert.ok(meta(s, k), k);
		assert.match(meta(s, "og:image"), /^https:\/\/www\.ortho-earth\.com\//);
	});
}
