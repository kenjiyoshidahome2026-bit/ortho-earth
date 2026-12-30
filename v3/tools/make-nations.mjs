// 国の塗り分け（choro/）の言葉 public/pages/nations/<言語>.json を、v2 の Equal Earth の訳（packages/equal/i18n）と、国の一覧の頁の言葉から作る。使い方：node tools/make-nations.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const at = (u) => new URL(u, import.meta.url),
	read = (u) => JSON.parse(readFileSync(at(u), "utf8")),
	EQUAL = [
		...["Political", "Column", "Year", "latest year", "Open CSV…", "No data ($1)", "Neighbors never share a color"],
		...["$1/$2 rows matched by “$3”", "unmatched: $1", "No column matches country codes or names"],
	],
	WORLD = [
		...["Region", "Population", "Nominal GDP", "GDP per Capita", "GDP (PPP) per Capita", "GNI per Capita"],
		...["Human Development Index", "Intentional homicide rate", "Area"],
		...["Europe", "Africa", "Asia", "North America", "South America", "Oceania/Antarctica"],
	];
/** v2 に訳の無い物 */
const NO_VALUES = {
	ja: "塗り分けに使える値の列がありません",
	zh: "没有可用于着色的数值列",
	ko: "색으로 나눌 값이 있는 열이 없습니다",
	fr: "Aucune colonne ne contient de valeurs à colorer",
	de: "Keine Spalte enthält Werte zum Einfärben",
	es: "Ninguna columna tiene valores para colorear",
	pt: "Nenhuma coluna tem valores para colorir",
	it: "Nessuna colonna contiene valori da colorare",
	nl: "Geen kolom bevat waarden om mee te kleuren",
	pl: "Żadna kolumna nie zawiera wartości do kolorowania",
	ru: "Нет столбца со значениями для раскраски",
	uk: "Немає стовпця зі значеннями для розфарбовування",
	hu: "Nincs színezéshez használható értékoszlop",
	sv: "Ingen kolumn har värden att färga efter",
	tr: "Renklendirmek için değer içeren sütun yok",
	el: "Καμία στήλη δεν έχει τιμές για χρωματισμό",
	id: "Tidak ada kolom berisi nilai untuk diwarnai",
	vi: "Không có cột nào chứa giá trị để tô màu",
	th: "ไม่มีคอลัมน์ที่มีค่าสำหรับลงสี",
	bn: "রঙ করার মতো মানের কোনো কলাম নেই",
	hi: "रंगने के लिए मान वाला कोई स्तंभ नहीं है",
	ar: "لا يوجد عمود يحتوي على قيم للتلوين",
	fa: "هیچ ستونی مقداری برای رنگ‌آمیزی ندارد",
	ur: "رنگنے کے لیے قدروں والا کوئی کالم نہیں",
	he: "אין עמודה עם ערכים לצביעה",
};
mkdirSync(at("../public/pages/nations/"), { recursive: true });
for (const [lang, none] of Object.entries(NO_VALUES)) {
	const equal = read(`../../packages/equal/i18n/lang/${lang}.json`),
		world = read(`../public/pages/world/${lang}.json`),
		city = read(`../../packages/citytwin/i18n/lang/citytwin/${lang}.json`),
		out = {
			...Object.fromEntries(EQUAL.map((k) => [k, equal[k]])),
			...Object.fromEntries(WORLD.map((k) => [k, world[k]])),
			Opacity: city.Opacity,
			"There is no column with values to color by": none,
		};
	for (const [k, v] of Object.entries(out)) if (!v) throw new Error(`${lang}: ${k}`);
	writeFileSync(at(`../public/pages/nations/${lang}.json`), JSON.stringify(out, null, "\t") + "\n");
}
