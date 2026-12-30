// 地形の頁（pages/terrain）が読む物を作る。使い方：node tools/make-terrain.mjs <climate-koppen.geopbf>
//   public/pages/terrain.json＝言葉の表（v2 の apps/physical・apps/terrain の訳と、分類の名前）・climate.json＝気候区分 30 の色と名前
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { KINDS } from "../pages/terrain/kinds.ts";
import { readGeoPBF } from "../src/geopbf.ts";
const read = (u) => JSON.parse(readFileSync(new URL(u, import.meta.url), "utf8")),
	write = (n, o) => writeFileSync(new URL(`../public/pages/${n}`, import.meta.url), JSON.stringify(o)),
	parks = read("../public/pages/parks.json"),
	world = read("../../packages/world/i18n/ui.json").categories,
	japan = read("../../ortho-data/japan/terrain.json").catNames,
	words = {},
	// v2 の表に無かった 1 語
	WORLD = {
		ar: "العالم",
		bn: "বিশ্ব",
		de: "Welt",
		el: "Κόσμος",
		es: "Mundo",
		fa: "جهان",
		fr: "Monde",
		he: "העולם",
		hi: "विश्व",
		hu: "Világ",
		id: "Dunia",
		it: "Mondo",
		ja: "世界",
		ko: "세계",
		nl: "Wereld",
		pl: "Świat",
		pt: "Mundo",
		ru: "Мир",
		sv: "Världen",
		th: "โลก",
		tr: "Dünya",
		uk: "Світ",
		ur: "دنیا",
		vi: "Thế giới",
		zh: "世界",
	};
for (const app of ["physical", "terrain"])
	for (const f of readdirSync(new URL(`../../apps/${app}/i18n/lang/${app}/`, import.meta.url))) {
		const l = f.slice(0, -5);
		words[l] = { ...words[l], ...read(`../../apps/${app}/i18n/lang/${app}/${f}`) };
	}
for (const l of Object.keys(words)) {
	for (const k of ["Loading…", "Failed to load", "Close", "Open in a new tab", "Name", "Japan"])
		if (parks[l]?.[k]) words[l][k] ??= parks[l][k];
	if (l === "ja") words[l].Name ??= "名前";
	for (const [c, en] of Object.entries(KINDS)) words[l][en] = world[c]?.[l] ?? japan[c]?.[l] ?? en;
	words[l].World ??= WORLD[l];
	words[l].Overlays ??= read(`../../packages/globe/src/i18n/lang/${l}.json`).Overlays;
}
write("terrain.json", words);
if (process.argv[2]) {
	let b = readFileSync(process.argv[2]);
	if (b[0] === 0x1f) b = gunzipSync(b);
	write(
		"climate.json",
		Object.fromEntries(
			readGeoPBF(b).map(({ props: p }) => [
				p.code,
				{
					group: p.group,
					color: `#${p.color.map((v) => v.toString(16).padStart(2, "0")).join("")}`,
					name: {
						en: p.name_en ?? p.name,
						...Object.fromEntries(Object.entries(p).flatMap(([k, v]) => (/^name_/.test(k) ? [[k.slice(5), v]] : []))),
					},
				},
			]),
		),
	);
}
