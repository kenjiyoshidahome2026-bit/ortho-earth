// 26 言語（英語＋25）の訳に、抜けが無いか。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { loadWords, sayIn } from "../kit/say.ts";

const LANGS = "ar bn de el es fa fr he hi hu id it ja ko nl pl pt ru sv th tr uk ur vi zh".split(" "),
	root = new URL("../", import.meta.url),
	read = (f) => JSON.parse(readFileSync(new URL(f, root), "utf8")),
	code = (f) => readFileSync(new URL(f, root), "utf8"),
	holes = (s) => [...new Set(s.match(/\{\d\}|\$\d/g))].sort().join();
/** 表の中の、ja に在って無い言葉と、差し込む所の数が違う言葉 */
const compare = (name, tables, known = () => false) => {
	assert.deepEqual(
		Object.keys(tables)
			.filter((l) => l !== "en")
			.sort(),
		LANGS,
		`${name}: the languages`,
	);
	const all = new Set(LANGS.flatMap((l) => Object.keys(tables[l]))),
		bad = [];
	for (const l of LANGS)
		for (const k of all) {
			const v = tables[l][k];
			if (typeof v !== "string" && v !== undefined) continue;
			if (!v ? !known(k, l) : holes(v) !== holes(k) && !k.includes("##")) bad.push(`${l}: ${k}`);
		}
	assert.deepEqual(bad, [], name);
};
const split = (dir) => Object.fromEntries(LANGS.map((l) => [l, read(`public/${dir}/${l}.json`)]));

test("外枠・ファイル・保存・上演の言葉：25 言語に、どの言葉も在る", () => {
	const tables = split("words");
	compare("words", tables);
	// プログラムが頼む言葉が、表に在る。使わなくなった言葉が残っていない
	const files = [
			"app/main.ts",
			"app/hud.ts",
			"app/settings.ts",
			"drop/zone.ts",
			"drop/play.ts",
			"drop/stage.ts",
			"drop/photos.ts",
		].concat([
			"drop/card.ts",
			"drop/voxels.ts",
			"drop/handles.ts",
			"save/panel.ts",
			"kit/older.ts",
			"pages/city/index.ts",
			"pages/city/bar.ts",
		]),
		text = files.map(code).join("\n"),
		keys = Object.keys(tables.ja),
		asked = files
			.filter((f) => /^(drop|save)|main|hud|older/.test(f))
			.flatMap((f) => [...code(f).matchAll(/\b(?:t|say)\(\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1])))
			.filter(Boolean);
	assert.ok(asked.length > 60);
	assert.deepEqual(
		asked.filter((k) => !keys.includes(k)),
		[],
		"asked for, but not in the table",
	);
	assert.deepEqual(
		keys.filter((k) => !text.includes(k)),
		[],
		"in the table, but nothing asks for it",
	);
	for (const f of files) assert.doesNotMatch(code(f), /[=!]== "ja" *(\?|&&)(?! JA\[)/, `${f}: words for Japanese and English only`);
});
test("頁と道具の言葉：25 言語に、どの言葉も在る", () => {
	/** 日本だけの地図（画面から外した）と、漢字の言葉だけの「億 km」・昇順降順の略 */
	const local = (k) => /^GSI|^Hazard Map|^Flood|^\$1 hundred million km$|^(asc|desc)$/.test(k);
	compare("kit", read("public/kit.json"), (k) => local(k) || /^Min \$1m|^[NSEW]$|##/.test(k));
	compare("sky/ui", read("public/sky/ui.json"), local);
	compare("sky/names", read("public/sky/names.json"));
	compare("figures", read("public/sky/figures.json").names);
	for (const f of readdirSync(new URL("public/pages/", root)))
		if (f.endsWith(".json") && !["climate.json", "geopbf-samples.json"].includes(f))
			compare(f, read(`public/pages/${f}`), (k) => /##|^Name$|^M\$1|^USGS ANSS/.test(k));
	compare("quiz", split("pages/quiz"));
	compare("geopbf", split("pages/geopbf"));
	compare("world", split("pages/world"));
	compare("nations", split("pages/nations"));
	/** 英語と同じ綴りの言葉は、表に無い */
	compare("scene", split("pages/scene"), (k) => ["s", "auto", "via $1", "☁ Cloud"].includes(k));
	/** 街の区・名所の名前は、ローマ字のままの言葉が在る（v2 と同じ） */
	const places =
		/-ku$|Yokohama|Fukuoka|Hakata|Nakasu|Pier$|Hakkeijima|Kohoku New Town|Minato Mirai|Sankeien|Yamashita|^Hazard Map|^sapporo:Bus$/;
	compare("city", split("pages/city"), (k) => places.test(k));
});
test("表が読めなければ英語のまま、読めたらその言語で、値を差し込む", async () => {
	const { fetch } = globalThis;
	globalThis.document ??= { baseURI: "http://localhost/" };
	assert.equal(sayIn("de")("Close {0}", "a.geojson"), "Close a.geojson");
	globalThis.fetch = async () => ({ ok: true, json: async () => read("public/words/de.json") });
	try {
		await loadWords("de");
	} finally {
		globalThis.fetch = fetch;
	}
	assert.equal(sayIn("de")("Close {0}", "a {0}"), "a {0} schließen");
	assert.equal(sayIn("de")("not in the table"), "not in the table");
	assert.equal(sayIn("fr")("Close"), "Close");
});
