// 頁の言葉の表を v2 の訳（apps/<v2 の名前>/i18n）から作る。使い方：node tools/make-words.mjs <頁の名前> <v2 の名前> [地図の訳から足す言葉…] → public/pages/<頁の名前>.json
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const [page, from, ...more] = process.argv.slice(2),
	at = (u) => new URL(u, import.meta.url),
	dir = `../../apps/${from}/i18n/lang/${from}/`;
const words = {};
for (const f of readdirSync(at(dir))) {
	const l = f.slice(0, -5),
		map = JSON.parse(readFileSync(at(`../../packages/globe/src/i18n/lang/${f}`), "utf8"));
	words[l] = JSON.parse(readFileSync(at(dir + f), "utf8"));
	for (const k of more) if (!(words[l][k] ??= map[k])) console.warn(l, "no word for", k);
}
writeFileSync(at(`../public/pages/${page}.json`), JSON.stringify(words));
