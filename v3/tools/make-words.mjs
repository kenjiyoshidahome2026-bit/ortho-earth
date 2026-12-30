// 頁の言葉の表を v2 の訳（apps/<v2 の名前>/i18n）から作る。使い方：node tools/make-words.mjs <頁の名前> <v2 の名前> [地図の訳から足す言葉…] → public/pages/<頁の名前>.json
// 頁の名前に {lang} を入れると、言語ごとに分けて書く（例：quiz/{lang}）。足す言葉は、地図の訳 → World の訳の順に探す
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const [page, from, ...asked] = process.argv.slice(2),
	// @<ファイル>＝その中の t("…") の言葉を全部
	more = asked.flatMap((a) =>
		a[0] === "@"
			? [...readFileSync(a.slice(1), "utf8").matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`))
			: a,
	),
	at = (u) => new URL(u, import.meta.url),
	dir = `../../apps/${from}/i18n/lang/${from}/`;
const world = JSON.parse(readFileSync(at("../../packages/world/i18n/ui.json"), "utf8")),
	kinds = Object.fromEntries(Object.values(world.categories).map((v) => [v.en, v])),
	words = {};
// 言語ごとの表の無い頁：world＝World の訳をそのまま・map＝地図の訳から足す言葉だけ・他は 1 枚の ui.json
if (!existsSync(at(dir))) {
	const lang = "../../packages/globe/src/i18n/lang/";
	for (const f of readdirSync(at(lang))) words[f.slice(0, -5)] = {};
	const own =
		from === "world" ? world.ui : from === "map" ? {} : JSON.parse(readFileSync(at(`../../apps/${from}/i18n/ui.json`), "utf8")).ui;
	for (const [k, v] of Object.entries(own)) for (const [l, w] of Object.entries(v)) if (words[l]) words[l][k] = w;
	for (const [l, w] of Object.entries(words)) {
		const map = JSON.parse(readFileSync(at(`${lang}${l}.json`), "utf8"));
		for (const k of more) if (!(w[k] ??= map[k] ?? world.ui[k]?.[l])) console.warn(l, "no word for", k);
	}
} else
	for (const f of readdirSync(at(dir))) {
		const l = f.slice(0, -5),
			map = JSON.parse(readFileSync(at(`../../packages/globe/src/i18n/lang/${f}`), "utf8"));
		words[l] = JSON.parse(readFileSync(at(dir + f), "utf8"));
		for (const k of more) if (!(words[l][k] ??= map[k] ?? world.ui[k]?.[l] ?? kinds[k]?.[l])) console.warn(l, "no word for", k);
	}
const write = (name, v) => {
	const to = at(`../public/pages/${name}.json`);
	mkdirSync(new URL(".", to), { recursive: true });
	writeFileSync(to, JSON.stringify(v));
};
if (page.includes("{lang}")) for (const [l, w] of Object.entries(words)) write(page.replace("{lang}", l), w);
else write(page, words);
