// 頁の言葉の表を v2 の訳（apps/<v2 の名前>/i18n）から作る。使い方：node tools/make-words.mjs <頁の名前> <v2 の名前> [地図の訳から足す言葉…] → public/pages/<頁の名前>.json
// 頁の名前に {lang} を入れると、言語ごとに分けて書く（例：quiz/{lang}）。足す言葉は、地図の訳 → World の訳の順に探す
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const [page, from, ...more] = process.argv.slice(2),
	at = (u) => new URL(u, import.meta.url),
	dir = `../../apps/${from}/i18n/lang/${from}/`;
const world = JSON.parse(readFileSync(at("../../packages/world/i18n/ui.json"), "utf8")),
	kinds = Object.fromEntries(Object.values(world.categories).map((v) => [v.en, v])),
	words = {};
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
