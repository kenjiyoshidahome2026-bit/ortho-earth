// 星座線・星座の名前・メシエ天体 public/sky/figures.json を作り、ボタンの文言を ui.json に足す（make-sky.mjs の後に）。
// 使い方：node tools/make-figures.mjs <constellations.lines.json> <constellations.json> <messier.json（どれも github.com/ofrohn/d3-celestial の data/）>。名前は v2 の packages/world/sky/names.json（26 言語）
import { readFileSync, writeFileSync } from "node:fs";
const read = (u) => JSON.parse(readFileSync(u, "utf8")),
	sky = new URL("../public/sky/", import.meta.url),
	round = (v) => Math.round(v * 100) / 100;
const KIND = { gc: "globular", oc: "open", s: "galaxy", e: "galaxy", i: "galaxy" };
const lines = read(process.argv[2]).features.flatMap((f) => f.geometry.coordinates.map((l) => l.flat().map(round))),
	centers = {},
	names = {};
for (const f of read(process.argv[3]).features) centers[f.id] ??= f.geometry.coordinates.map(round);
const messier = read(process.argv[4]).features.map(
		({
			properties: p,
			geometry: {
				coordinates: [ra, dec],
			},
		}) => [p.name, KIND[p.type] ?? "nebula", round((ra + 360) % 360), round(dec)],
	),
	called = {};
const { constellations, messier: common } = read(new URL("../../packages/world/sky/names.json", import.meta.url));
for (const [id, by] of Object.entries(constellations)) for (const [lang, name] of Object.entries(by)) (names[lang] ??= {})[id] = name;
for (const [id, by] of Object.entries(common)) for (const [lang, name] of Object.entries(by)) (called[lang] ??= {})[id] = name;
writeFileSync(new URL("figures.json", sky), JSON.stringify({ lines, centers, names, messier, called }) + "\n");
const WORD = {
	ja: "星座線",
	zh: "星座连线",
	ko: "별자리 선",
	fr: "Constellations",
	de: "Sternbilder",
	es: "Constelaciones",
	pt: "Constelações",
	it: "Costellazioni",
	nl: "Sterrenbeelden",
	pl: "Gwiazdozbiory",
	ru: "Созвездия",
	uk: "Сузір’я",
	hu: "Csillagképek",
	sv: "Stjärnbilder",
	tr: "Takımyıldızlar",
	el: "Αστερισμοί",
	id: "Rasi bintang",
	vi: "Chòm sao",
	th: "กลุ่มดาว",
	bn: "তারামণ্ডল",
	hi: "तारामंडल",
	ar: "الكوكبات",
	fa: "صورت‌های فلکی",
	ur: "مجمع النجوم",
	he: "קבוצות כוכבים",
};
const TITLE = "Show / hide constellations and Messier objects",
	ui = read(new URL("ui.json", sky));
for (const lang of Object.keys(ui)) {
	ui[lang].Constellations = WORD[lang];
	ui[lang][TITLE] = read(new URL(`../../apps/solar/i18n/lang/${lang}.json`, import.meta.url))[TITLE + " (C)"].replace(
		/\s*[(（]C[)）]$/,
		"",
	); // v2 の太陽系の頁の文言（キーの案内は外す）
}
// 検索の欄の文言（v2 の地球儀の頁と同じ）
for (const lang of Object.keys(ui)) {
	const v2 = read(new URL(`../../packages/globe/src/i18n/lang/${lang}.json`, import.meta.url));
	for (const k of ["Search places and addresses", "No results", "Search failed (please check your connection)"])
		if (v2[k]) ui[lang][k] = v2[k];
}
for (const lang of Object.keys(ui))
	Object.assign(ui[lang], read(new URL(`../../apps/unmap-equaltiles/i18n/lang/unmap-equaltiles/${lang}.json`, import.meta.url))); // 選んだ建物の札
// 選んだ星の札（v2 の太陽系の頁と同じ）
const FACTS = [
	"Dwarf planet",
	"Moon of $1",
	"Radius $1 km",
	"From $1: $2 km",
	"From Sun $1 AU ($2)",
	"$1 hundred million km",
	"$1 million km",
	"From Earth $1 AU · light $2",
	"$1 · light $2",
	"$1 s",
	"$1 min",
	"$1 h",
	"$1 days",
	"$1 years",
	"Rotation $1",
	"Rotation $1 (retrograde)",
	"Rotation ≈ 25 days (equator)",
	"Orbit $1",
	"Spectral type G2V",
];
for (const lang of Object.keys(ui)) {
	const v2 = read(new URL(`../../apps/solar/i18n/lang/${lang}.json`, import.meta.url));
	for (const k of FACTS) if (v2[k]) ui[lang][k] = v2[k];
}
writeFileSync(new URL("ui.json", sky), JSON.stringify(ui) + "\n");
console.log(
	lines.length,
	"lines",
	Object.keys(centers).length,
	"constellations",
	messier.length,
	"Messier objects",
	Object.keys(names).length,
	"languages",
);
