// Globe の口（外から呼べる物）と docs/api.md の表を見比べる：口を足したら、使う人の口か道具の口かを決めて、1 行書く
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const code = read("../src/globe.ts"),
	body = code.slice(code.indexOf("export class Globe"));
const open = new Set();
for (const m of body.matchAll(/^\t(?!private |constructor)(?:async )?(?:get |set )?([a-zA-Z_]+)(?:<[^(\n]*>)?\(/gm))
	if (!["if", "for", "while", "return", "switch"].includes(m[1])) open.add(m[1]);
const doc = read("../docs/api.md"),
	part = (h) => {
		const from = doc.indexOf(`## ${h}`);
		assert.ok(from >= 0, h);
		const rest = doc.slice(from + 3),
			to = rest.indexOf("\n## ");
		return [...(to < 0 ? rest : rest.slice(0, to)).matchAll(/^\| `([a-zA-Z_]+)` \| (値|呼ぶ) \| (.+) \|$/gm)];
	};
const user = part("使う人の口"),
	tool = part("道具の口");

test("the class has public members, and the reader finds them", () => {
	assert.ok(open.size > 60, `${open.size}`);
	for (const n of ["view", "flyTo", "setTime", "on", "addExtra", "projector"]) assert.ok(open.has(n), n);
});
test("every public member of Globe is in exactly one table of docs/api.md", () => {
	const seen = [...user, ...tool].map((m) => m[1]);
	assert.deepEqual(
		seen.filter((n, i) => seen.indexOf(n) !== i),
		[],
		"written twice",
	);
	assert.deepEqual(
		[...open].filter((n) => !seen.includes(n)),
		[],
		"public in src/globe.ts, missing in docs/api.md",
	);
	assert.deepEqual(
		seen.filter((n) => !open.has(n)),
		[],
		"in docs/api.md, not public in src/globe.ts",
	);
});
test("every row says what it does", () => {
	for (const m of [...user, ...tool]) assert.ok(m[3].trim().length >= 4, m[1]);
});
test("the page's own files reach for few of the tools' hooks", () => {
	// 頁（app/）は使う人の口で出来ている。道具の口を使うのは、仕上げ（kit/finish.ts）を点ける所だけ。増えたら、使う人の口に要る物が欠けている
	const hooks = tool.map((m) => m[1]).filter((n) => n !== "setFinish"),
		dir = new URL("../app/", import.meta.url),
		files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
	assert.ok(files.length > 5);
	for (const f of files) {
		const s = readFileSync(new URL(f, dir), "utf8");
		for (const n of hooks) assert.ok(!new RegExp(`\\b(globe|g)\\.${n}\\b`).test(s), `app/${f} uses globe.${n}`);
	}
});
