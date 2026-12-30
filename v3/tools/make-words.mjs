// 頁の言葉の表を v2 の訳（apps/<v2 の名前>/i18n）から作る。使い方：node tools/make-words.mjs <頁の名前> <v2 の名前> [地図の訳から足す言葉…] → public/pages/<頁の名前>.json
// 頁の名前に {lang} を入れると、言語ごとに分けて書く（例：quiz/{lang}）。足す言葉は、地図の訳 → World の訳の順に探す
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const [page, from, ...more] = process.argv.slice(2),
	at = (u) => new URL(u, import.meta.url),
	dir = `../../apps/${from}/i18n/lang/${from}/`;
const world = JSON.parse(readFileSync(at("../../packages/world/i18n/ui.json"), "utf8")),
	kinds = Object.fromEntries(Object.values(world.categories).map((v) => [v.en, v])),
	words = {};
// 台帳の頁（world）は自分の表を持たず、World の訳をそのまま使う
if (from === "world") {
	for (const [k, v] of Object.entries(world.ui)) for (const [l, w] of Object.entries(v)) (words[l] ??= {})[k] = w;
	const map = (l) => JSON.parse(readFileSync(at(`../../packages/globe/src/i18n/lang/${l}.json`), "utf8"));
	for (const [l, w] of Object.entries(words)) for (const k of more) if (!(w[k] ??= map(l)[k])) console.warn(l, "no word for", k);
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
