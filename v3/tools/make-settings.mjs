// 設定の画面の文言を public/sky/ui.json に足す（make-sky.mjs・make-figures.mjs の後に）。使い方：node tools/make-settings.mjs
import { readFileSync, writeFileSync } from "node:fs";
const read = u => JSON.parse(readFileSync(u, "utf8")), file = new URL("../public/sky/ui.json", import.meta.url), ui = read(file), KEYS = ["Date and time", "Satellite images", "Sunlight", "double-click", "zoom to the box", "North up, flat", "Flat world map"];
const WORDS = {
	ja: ["日時", "衛星画像", "太陽光", "ダブルクリック", "囲んだ所へ寄る", "北を上にして平面へ", "平らな世界地図"],
	zh: ["日期和时间", "卫星影像", "阳光", "双击", "缩放到框选区域", "正北朝上、平面", "平面世界地图"],
	ko: ["날짜와 시간", "위성 영상", "햇빛", "두 번 클릭", "둘러싼 곳으로 확대", "북쪽을 위로, 평면으로", "평면 세계 지도"],
	fr: ["Date et heure", "Images satellite", "Lumière du Soleil", "double-clic", "zoomer sur le cadre", "nord en haut, à plat", "Carte du monde à plat"],
	de: ["Datum und Uhrzeit", "Satellitenbilder", "Sonnenlicht", "Doppelklick", "auf den Rahmen zoomen", "Norden oben, flach", "Flache Weltkarte"],
	es: ["Fecha y hora", "Imágenes de satélite", "Luz solar", "doble clic", "acercar al recuadro", "norte arriba, plano", "Mapamundi plano"],
	pt: ["Data e hora", "Imagens de satélite", "Luz solar", "duplo clique", "aproximar à área marcada", "norte para cima, plano", "Mapa-múndi plano"],
	it: ["Data e ora", "Immagini satellitari", "Luce solare", "doppio clic", "zoom sul riquadro", "nord in alto, piano", "Mappamondo piano"],
	nl: ["Datum en tijd", "Satellietbeelden", "Zonlicht", "dubbelklik", "zoomen naar het kader", "noorden boven, plat", "Platte wereldkaart"],
	pl: ["Data i godzina", "Zdjęcia satelitarne", "Światło słoneczne", "dwuklik", "przybliż do ramki", "północ u góry, płasko", "Płaska mapa świata"],
	ru: ["Дата и время", "Спутниковые снимки", "Солнечный свет", "двойной щелчок", "приблизить к рамке", "север вверху, без наклона", "Плоская карта мира"],
	uk: ["Дата й час", "Супутникові знімки", "Сонячне світло", "подвійне клацання", "наблизити до рамки", "північ угорі, без нахилу", "Плоска карта світу"],
	hu: ["Dátum és idő", "Műholdképek", "Napfény", "dupla kattintás", "nagyítás a keretre", "észak felül, síkban", "Sík világtérkép"],
	sv: ["Datum och tid", "Satellitbilder", "Solljus", "dubbelklick", "zooma till ramen", "norr uppåt, platt", "Platt världskarta"],
	tr: ["Tarih ve saat", "Uydu görüntüleri", "Güneş ışığı", "çift tıklama", "çerçeveye yakınlaş", "kuzey yukarıda, düz", "Düz dünya haritası"],
	el: ["Ημερομηνία και ώρα", "Δορυφορικές εικόνες", "Ηλιακό φως", "διπλό κλικ", "ζουμ στο πλαίσιο", "βορράς πάνω, επίπεδα", "Επίπεδος παγκόσμιος χάρτης"],
	id: ["Tanggal dan waktu", "Citra satelit", "Cahaya matahari", "klik ganda", "zoom ke kotak", "utara di atas, datar", "Peta dunia datar"],
	vi: ["Ngày và giờ", "Ảnh vệ tinh", "Ánh sáng Mặt Trời", "nhấp đúp", "phóng tới khung", "bắc ở trên, phẳng", "Bản đồ thế giới phẳng"],
	th: ["วันที่และเวลา", "ภาพถ่ายดาวเทียม", "แสงอาทิตย์", "ดับเบิลคลิก", "ซูมไปยังกรอบ", "ทิศเหนืออยู่บน แบนราบ", "แผนที่โลกแบบแบน"],
	bn: ["তারিখ ও সময়", "উপগ্রহ চিত্র", "সূর্যালোক", "ডাবল-ক্লিক", "ঘেরা অংশে জুম", "উত্তর উপরে, সমতল", "সমতল বিশ্ব মানচিত্র"],
	hi: ["दिनांक और समय", "उपग्रह चित्र", "सूर्य का प्रकाश", "डबल-क्लिक", "घेरे हुए हिस्से पर ज़ूम", "उत्तर ऊपर, समतल", "समतल विश्व मानचित्र"],
	ar: ["التاريخ والوقت", "صور الأقمار الصناعية", "ضوء الشمس", "نقر مزدوج", "التقريب إلى الإطار", "الشمال للأعلى، مسطّح", "خريطة العالم المسطحة"],
	fa: ["تاریخ و ساعت", "تصاویر ماهواره‌ای", "نور خورشید", "دوبار کلیک", "زوم روی کادر", "شمال بالا، تخت", "نقشهٔ تخت جهان"],
	ur: ["تاریخ اور وقت", "سیٹلائٹ تصاویر", "سورج کی روشنی", "ڈبل کلک", "فریم پر زوم", "شمال اوپر، ہموار", "ہموار عالمی نقشہ"],
	he: ["תאריך ושעה", "תמונות לוויין", "אור השמש", "לחיצה כפולה", "התקרבות למסגרת", "צפון למעלה, שטוח", "מפת עולם שטוחה"],
};
for (const lang of Object.keys(ui)) {
	KEYS.forEach((k, i) => { ui[lang][k] = WORDS[lang][i]; });
	for (const [app, k] of [["apps/himekuri/i18n/lang/himekuri", "Settings"], ["packages/geoedit/i18n/lang", "Close"]]) { const w = read(new URL(`../../${app}/${lang}.json`, import.meta.url))[k]; if (w) ui[lang][k] = w; }
	// 操作法：v2 の操作の札の文（「ドラッグ＝<b>移動</b>」）を、手の動きと、起きる事に分ける
	const v2 = read(new URL(`../../packages/globe/src/i18n/lang/${lang}.json`, import.meta.url)); ui[lang]["right drag"] = v2["right drag"]; ui[lang].Controls = lang === "ja" ? "操作法" : v2.Controls;
	for (const k of ["drag = <b>pan</b>", "wheel = <b>zoom</b>", "twist = <b>rotate</b>", "spread / pinch = <b>zoom</b>", "pull up / down = <b>3D view</b> (tilt)"]) { const cut = s => /^(.*?)\s*[=＝]\s*<b>(.*?)<\/b>/.exec(s).slice(1), to = cut(v2[k]); cut(k).forEach((w, i) => { ui[lang][w] = to[i]; }); }
	ui[lang].Clouds = { zh: "云", de: "Wolken", nl: "Wolken", pl: "Chmury", ru: "Облака", uk: "Хмари", el: "Σύννεφα", he: "עננים" }[lang] ?? v2.cloud[0].toUpperCase() + v2.cloud.slice(1);
	ui[lang]["Recent searches"] = v2["Recent searches"];
	for (const k of ["Sunlight ON", "Sunlight OFF"]) delete ui[lang][k];
}
writeFileSync(file, JSON.stringify(ui) + "\n");
