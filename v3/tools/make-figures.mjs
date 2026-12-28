// 星座線と星座の名前 public/sky/figures.json を作り、ボタンの文言を ui.json に足す（make-sky.mjs の後に）。
// 使い方：node tools/make-figures.mjs <constellations.lines.json> <constellations.json（どちらも github.com/ofrohn/d3-celestial の data/）>。名前は v2 の packages/world/sky/names.json（26 言語）
import { readFileSync, writeFileSync } from "node:fs";
const read = u => JSON.parse(readFileSync(u, "utf8")), sky = new URL("../public/sky/", import.meta.url), round = v => Math.round(v * 100) / 100;
const lines = read(process.argv[2]).features.flatMap(f => f.geometry.coordinates.map(l => l.flat().map(round))), centers = {}, names = {};
for (const f of read(process.argv[3]).features) centers[f.id] ??= f.geometry.coordinates.map(round);
const { constellations } = read(new URL("../../packages/world/sky/names.json", import.meta.url));
for (const [id, by] of Object.entries(constellations)) for (const [lang, name] of Object.entries(by)) (names[lang] ??= {})[id] = name;
writeFileSync(new URL("figures.json", sky), JSON.stringify({ lines, centers, names }) + "\n");
const WORD = { ja: "星座線", zh: "星座连线", ko: "별자리 선", fr: "Constellations", de: "Sternbilder", es: "Constelaciones", pt: "Constelações", it: "Costellazioni", nl: "Sterrenbeelden", pl: "Gwiazdozbiory", ru: "Созвездия", uk: "Сузір’я", hu: "Csillagképek", sv: "Stjärnbilder", tr: "Takımyıldızlar", el: "Αστερισμοί", id: "Rasi bintang", vi: "Chòm sao", th: "กลุ่มดาว", bn: "তারামণ্ডল", hi: "तारामंडल", ar: "الكوكبات", fa: "صورت‌های فلکی", ur: "مجمع النجوم", he: "קבוצות כוכבים" };
const ui = read(new URL("ui.json", sky)); for (const lang of Object.keys(ui)) ui[lang].Constellations = WORD[lang];
writeFileSync(new URL("ui.json", sky), JSON.stringify(ui) + "\n");
console.log(lines.length, "lines", Object.keys(centers).length, "constellations", Object.keys(names).length, "languages");
