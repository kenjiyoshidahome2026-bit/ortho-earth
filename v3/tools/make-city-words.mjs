// 都市の頁の言葉の表を、v2 の訳（全国で同じ言葉の packages/citytwin と、8 都市の apps/<都市>）から作る。使い方：node tools/make-city-words.mjs → public/pages/city/<言語>.json
// 言語ごとに 1 つ（頁は、使う言語の分だけ読む）。都市で訳の違う言葉は「<都市>:<英語>」で入れる
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
const at = (u) => new URL(u, import.meta.url),
	read = (u) => JSON.parse(readFileSync(at(u), "utf8")),
	towns = readdirSync(at("../pages/city/towns/")).map((f) => f.slice(0, -3)),
	shared = "../../packages/citytwin/i18n/lang/citytwin/";
mkdirSync(at("../public/pages/city/"), { recursive: true });
for (const f of readdirSync(at(shared))) {
	const words = read(shared + f);
	for (const c of towns)
		for (const [k, v] of Object.entries(read(`../../apps/${c}/i18n/lang/${c}/${f}`))) {
			if (words[k] === undefined) words[k] = v;
			else if (words[k] !== v) words[`${c}:${k}`] = v;
		}
	writeFileSync(at(`../public/pages/city/${f}`), JSON.stringify(words));
}
