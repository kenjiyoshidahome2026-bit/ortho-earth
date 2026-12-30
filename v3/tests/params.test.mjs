// URL の引数：名前の表（app/params.ts）・説明（docs/url.md）・読んでいる所が、食い違っていないか。
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { PARAMS, strangers } from "../app/params.ts";

const root = new URL("..", import.meta.url),
	text = (p) => readFileSync(new URL(p, root), "utf8");
test("URL の引数：表の名前は、どれも docs/url.md に説明が在り、説明の在る名前は、どれも表に在る", () => {
	const doc = text("docs/url.md"),
		told = new Set([...doc.matchAll(/`[?&]([A-Za-z0-9]+)(?:=[^`]*)?`/g)].map((m) => m[1]));
	assert.deepEqual(
		PARAMS.filter((k) => !told.has(k)),
		[],
		"no words for these",
	);
	assert.deepEqual(
		[...told].filter((k) => !PARAMS.includes(k)),
		[],
		"not in the list",
	);
	assert.equal(new Set(PARAMS).size, PARAMS.length, "twice in the list");
});
test("URL の引数：頁の問い合わせ（q）から読む名前は、どれも表に在る", () => {
	const read = new Set();
	for (const dir of ["app", "drop", "kit"])
		for (const f of readdirSync(new URL(dir + "/", root)).filter((f) => f.endsWith(".ts")))
			for (const m of text(`${dir}/${f}`).matchAll(/\bq\.(?:get|has|getAll)\("([A-Za-z0-9]+)"\)|\bzoom\("((?:xyz|dem)[a-z]+)"/g))
				read.add(m[1] ?? m[2]);
	assert.ok(read.size > 30, `only ${read.size} found`);
	assert.deepEqual(
		[...read].filter((k) => !PARAMS.includes(k)),
		[],
	);
});
test("URL の引数：知らない名前だけを返す", () =>
	assert.deepEqual(strangers(new URLSearchParams("light=0&ligth=0&x=1&x=2&dem=a")), ["ligth", "x"]));

test("?bench=1 means six seconds a scene, a number means that many", async () => {
	const { benchSeconds } = await import("../app/params.ts");
	assert.deepEqual(["1", "", null, "x", "0", "2", "10", "999"].map(benchSeconds), [6, 6, 6, 6, 6, 2, 10, 60]);
});
