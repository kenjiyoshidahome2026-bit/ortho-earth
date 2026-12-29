// 地図の道具（kit/）の文言 public/kit.json を、v2 の訳から作る。設定と操作法に出る分は public/sky/ui.json に足す（make-settings.mjs の後に）。使い方：node tools/make-kit.mjs
import { readFileSync, writeFileSync } from "node:fs";
const read = u => JSON.parse(readFileSync(u, "utf8")), file = new URL("../public/sky/ui.json", import.meta.url), ui = read(file), out = {};
const KEYS = ["Zoom to this point", "Copy coordinates", "Copied", "Measure distance and area", "Elevation profile", "Click to start measuring", "Click to add a vertex, double-click to finish", "Click to start a route", "Lowest", "Save graph", "Save route", "Length $1", "Min $1m / Max $2m", "V-exag. ≈$1:1", "Sampling elevation… $1/$2", "Close", "Clear"];
// 操作法に出す、手の動きと「メニュー」
const WORDS = {
	ja: ["右クリック", "長押し", "メニュー"], zh: ["右键单击", "长按", "菜单"], ko: ["오른쪽 클릭", "길게 누르기", "메뉴"], fr: ["clic droit", "appui long", "Menu"], de: ["Rechtsklick", "lange drücken", "Menü"], es: ["clic derecho", "pulsación larga", "Menú"], pt: ["clique direito", "toque longo", "Menu"], it: ["clic destro", "pressione lunga", "Menu"], nl: ["rechtsklik", "lang indrukken", "Menu"], pl: ["kliknięcie prawym", "długie naciśnięcie", "Menu"], ru: ["правый щелчок", "долгое нажатие", "Меню"], uk: ["клацання правою", "довге натискання", "Меню"], hu: ["jobb kattintás", "hosszú érintés", "Menü"], sv: ["högerklick", "långt tryck", "Meny"], tr: ["sağ tık", "uzun basma", "Menü"], el: ["δεξί κλικ", "παρατεταμένο πάτημα", "Μενού"], id: ["klik kanan", "tekan lama", "Menu"], vi: ["nhấp chuột phải", "nhấn giữ", "Menu"], th: ["คลิกขวา", "กดค้าง", "เมนู"], bn: ["ডান ক্লিক", "দীর্ঘ চাপ", "মেনু"], hi: ["राइट क्लिक", "देर तक दबाना", "मेनू"], ar: ["نقر بالزر الأيمن", "ضغط مطول", "القائمة"], fa: ["کلیک راست", "فشردن طولانی", "منو"], ur: ["دایاں کلک", "دیر تک دبانا", "مینو"], he: ["לחיצה ימנית", "לחיצה ארוכה", "תפריט"],
};
for (const lang of Object.keys(ui)) {
	const v2 = read(new URL(`../../packages/globe/src/i18n/lang/${lang}.json`, import.meta.url)); out[lang] = Object.fromEntries(KEYS.filter(k => v2[k]).map(k => [k, v2[k]]));
	["right click", "long press", "Menu"].forEach((k, i) => { ui[lang][k] = WORDS[lang][i]; }); for (const k of ["Measure distance and area", "Elevation profile"]) ui[lang][k] = v2[k];
}
writeFileSync(file, JSON.stringify(ui) + "\n"); writeFileSync(new URL("../public/kit.json", import.meta.url), JSON.stringify(out) + "\n");
