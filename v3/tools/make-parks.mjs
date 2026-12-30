// 国立公園（pages/parks）の言葉の表 public/pages/parks.json を、v2 の apps/parks・apps/parks-us の訳と V3 の言葉から作る。使い方：node tools/make-parks.mjs
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const read = (u) => JSON.parse(readFileSync(new URL(u, import.meta.url), "utf8")),
	kit = read("../public/kit.json"),
	ui = read("../public/sky/ui.json"),
	words = {},
	// v2 の表に無かった 1 語
	NAME = {
		ar: "الاسم",
		bn: "নাম",
		de: "Name",
		el: "Όνομα",
		es: "Nombre",
		fa: "نام",
		fr: "Nom",
		he: "שם",
		hi: "नाम",
		hu: "Név",
		id: "Nama",
		it: "Nome",
		ko: "이름",
		nl: "Naam",
		pl: "Nazwa",
		pt: "Nome",
		ru: "Название",
		sv: "Namn",
		th: "ชื่อ",
		tr: "Ad",
		uk: "Назва",
		ur: "نام",
		vi: "Tên",
		zh: "名称",
	};
for (const app of ["parks", "parks-us"])
	for (const f of readdirSync(new URL(`../../apps/${app}/i18n/lang/parks/`, import.meta.url)))
		words[f.slice(0, -5)] = { ...words[f.slice(0, -5)], ...read(`../../apps/${app}/i18n/lang/parks/${f}`) };
for (const [l, w] of Object.entries(words)) {
	for (const k of ["Loading…", "Failed to load", "Close"]) w[k] ??= kit[l]?.[k] ?? ui[l]?.[k];
	w.Name ??= NAME[l];
}
writeFileSync(new URL("../public/pages/parks.json", import.meta.url), JSON.stringify(words));
