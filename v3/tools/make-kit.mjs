// 地図の道具（kit/）の文言 public/kit.json を、v2 の訳から作る。設定と操作法に出る分は public/sky/ui.json に足す（make-settings.mjs の後に）。使い方：node tools/make-kit.mjs
import { readFileSync, writeFileSync } from "node:fs";
const read = u => JSON.parse(readFileSync(u, "utf8")), file = new URL("../public/sky/ui.json", import.meta.url), ui = read(file), out = {};
const KEYS = ["Imagery source", "Period", "Search at this spot", "Remove imagery", "Find satellite imagery (date, clouds)", "Loading…", "Failed to load", "Searching…", "Search failed", "No scenes found (try a wider area or date range)", "8-day mean", "asc", "desc", "cloud", ...["GSI Aerial Photo","GSI Standard Map","GSI Pale Map","GSI Relief Map","GSI Hillshade","Flood inundation (maximum assumed)","GSI Tiles (Seamless Photo)","GSI Tiles (Standard Map)","GSI Tiles (Pale Map)","GSI Tiles (Relief Map)","GSI Tiles (Hillshade Map)","Hazard Map Portal Site (MLIT)"], "Sun & shadow", "Shadow hours", "Shadow now", "Time", "Plane height", "Compute", "Computing…", "Zoom in closer (z15+) to compute shadows", "Max $1 h · winter solstice 8–16 (solar time)", "No buildings here", "$1 h+", "Visibility", "Viewshed", "Line of sight", "Eye height", "Radius", "Click the viewpoint on the map", "Click the target on the map", "Visible from here: $1%", "Target visible · $1 m", "Blocked $1 m from the viewpoint", "Zoom to this point", "Copy coordinates", "Copied", "Measure distance and area", "Elevation profile", "Click to start measuring", "Click to add a vertex, double-click to finish", "Click to start a route", "Lowest", "Save graph", "Save route", "Length $1", "Min $1m / Max $2m", "V-exag. ≈$1:1", "Sampling elevation… $1/$2", "Close", "Clear", "Save view as image", "Print plan map", "Share this view via QR", "Full screen", "Exit full screen", "Copy share URL", "QR code of the share URL", "Scan to open this view", "QR encoding failed (URL too long?)", "Print plan map (centered on current view, north up)", "Plan map (north up)", "Paper", "Orientation", "Landscape", "Portrait", "Scale", "Title ##print", "Print preview", "Print", "Save PDF", "Printed $1", "Failed to build the preview", "Rendering plan map… (camera z $1, waiting for tiles)", "N ##latitude", "S ##latitude", "E ##longitude", "W ##longitude"];
// 操作法に出す、手の動きと「メニュー」
const WORDS = {
	ja: ["右クリック", "長押し", "メニュー"], zh: ["右键单击", "长按", "菜单"], ko: ["오른쪽 클릭", "길게 누르기", "메뉴"], fr: ["clic droit", "appui long", "Menu"], de: ["Rechtsklick", "lange drücken", "Menü"], es: ["clic derecho", "pulsación larga", "Menú"], pt: ["clique direito", "toque longo", "Menu"], it: ["clic destro", "pressione lunga", "Menu"], nl: ["rechtsklik", "lang indrukken", "Menu"], pl: ["kliknięcie prawym", "długie naciśnięcie", "Menu"], ru: ["правый щелчок", "долгое нажатие", "Меню"], uk: ["клацання правою", "довге натискання", "Меню"], hu: ["jobb kattintás", "hosszú érintés", "Menü"], sv: ["högerklick", "långt tryck", "Meny"], tr: ["sağ tık", "uzun basma", "Menü"], el: ["δεξί κλικ", "παρατεταμένο πάτημα", "Μενού"], id: ["klik kanan", "tekan lama", "Menu"], vi: ["nhấp chuột phải", "nhấn giữ", "Menu"], th: ["คลิกขวา", "กดค้าง", "เมนู"], bn: ["ডান ক্লিক", "দীর্ঘ চাপ", "মেনু"], hi: ["राइट क्लिक", "देर तक दबाना", "मेनू"], ar: ["نقر بالزر الأيمن", "ضغط مطول", "القائمة"], fa: ["کلیک راست", "فشردن طولانی", "منو"], ur: ["دایاں کلک", "دیر تک دبانا", "مینو"], he: ["לחיצה ימנית", "לחיצה ארוכה", "תפריט"],
};
// 設定の、配色と表示の入り切り。v2 に訳の無い 3 つ
const LOOK = ["Color themes", "Layers & themes", "Blank map", "Dark", "Topographic", "Sepia", "Places", "Roads", "Rail"], MORE = {
	ja: ["標準", "等高線", "道路番号"], zh: ["标准", "等高线", "道路编号"], ko: ["표준", "등고선", "도로 번호"], fr: ["Standard", "Courbes de niveau", "Numéros de route"], de: ["Standard", "Höhenlinien", "Straßennummern"], es: ["Estándar", "Curvas de nivel", "Números de carretera"], pt: ["Padrão", "Curvas de nível", "Números de estrada"], it: ["Standard", "Curve di livello", "Numeri delle strade"], nl: ["Standaard", "Hoogtelijnen", "Wegnummers"], pl: ["Standardowy", "Poziomice", "Numery dróg"], ru: ["Стандартная", "Горизонтали", "Номера дорог"], uk: ["Стандартна", "Горизонталі", "Номери доріг"], hu: ["Alap", "Szintvonalak", "Útszámok"],
	sv: ["Standard", "Höjdkurvor", "Vägnummer"], tr: ["Standart", "Eş yükselti eğrileri", "Yol numaraları"], el: ["Τυπικό", "Ισοϋψείς", "Αριθμοί δρόμων"], id: ["Standar", "Garis kontur", "Nomor jalan"], vi: ["Tiêu chuẩn", "Đường đồng mức", "Số hiệu đường"], th: ["มาตรฐาน", "เส้นชั้นความสูง", "หมายเลขทางหลวง"], bn: ["মানক", "সমোন্নতি রেখা", "সড়ক নম্বর"], hi: ["मानक", "समोच्च रेखाएँ", "सड़क संख्या"], ar: ["قياسي", "خطوط الكنتور", "أرقام الطرق"], fa: ["استاندارد", "خطوط تراز", "شمارهٔ راه‌ها"], ur: ["معیاری", "خطوطِ ارتفاع", "سڑک نمبر"], he: ["רגיל", "קווי גובה", "מספרי כבישים"],
};
// 日影と見通しの道具。v2 に訳の無い 2 つ
const SUN = {
	ja: ["この時刻、太陽は地平線の下です", "地形だけ"], zh: ["此时太阳在地平线以下", "仅地形"], ko: ["이 시각에는 태양이 지평선 아래에 있습니다", "지형만"], fr: ["Le soleil est sous l’horizon", "relief seul"], de: ["Die Sonne steht unter dem Horizont", "nur Gelände"], es: ["El sol está bajo el horizonte", "solo terreno"], pt: ["O sol está abaixo do horizonte", "só o terreno"], it: ["Il sole è sotto l’orizzonte", "solo terreno"], nl: ["De zon staat onder de horizon", "alleen terrein"], pl: ["Słońce jest pod horyzontem", "tylko teren"], ru: ["Солнце за горизонтом", "только рельеф"], uk: ["Сонце за горизонтом", "лише рельєф"], hu: ["A nap a horizont alatt van", "csak domborzat"],
	sv: ["Solen är under horisonten", "endast terräng"], tr: ["Güneş ufkun altında", "yalnızca arazi"], el: ["Ο ήλιος είναι κάτω από τον ορίζοντα", "μόνο ανάγλυφο"], id: ["Matahari di bawah cakrawala", "hanya medan"], vi: ["Mặt trời ở dưới đường chân trời", "chỉ địa hình"], th: ["ดวงอาทิตย์อยู่ใต้ขอบฟ้า", "เฉพาะภูมิประเทศ"], bn: ["সূর্য দিগন্তের নিচে", "শুধু ভূপ্রকৃতি"], hi: ["सूर्य क्षितिज के नीचे है", "केवल भू-भाग"], ar: ["الشمس تحت الأفق", "التضاريس فقط"], fa: ["خورشید زیر افق است", "فقط عوارض زمین"], ur: ["سورج افق سے نیچے ہے", "صرف زمینی سطح"], he: ["השמש מתחת לאופק", "פני השטח בלבד"],
};
// 2 枚を比べる道具。v2 に訳の無い 4 つ
const PAIR = {
	ja: ["2 枚を比べる", "地図だけ", "左", "右"],
	zh: ["对比两幅地图", "仅地图", "左", "右"],
	ko: ["두 지도 비교", "지도만", "왼쪽", "오른쪽"],
	fr: ["Comparer deux cartes", "Carte seule", "Gauche", "Droite"],
	de: ["Zwei Karten vergleichen", "Nur Karte", "Links", "Rechts"],
	es: ["Comparar dos mapas", "Solo mapa", "Izquierda", "Derecha"],
	pt: ["Comparar dois mapas", "Só o mapa", "Esquerda", "Direita"],
	it: ["Confronta due mappe", "Solo mappa", "Sinistra", "Destra"],
	nl: ["Twee kaarten vergelijken", "Alleen kaart", "Links", "Rechts"],
	pl: ["Porównaj dwie mapy", "Tylko mapa", "Lewa", "Prawa"],
	ru: ["Сравнить две карты", "Только карта", "Слева", "Справа"],
	uk: ["Порівняти дві карти", "Лише карта", "Ліворуч", "Праворуч"],
	hu: ["Két térkép összehasonlítása", "Csak térkép", "Bal", "Jobb"],
	sv: ["Jämför två kartor", "Endast karta", "Vänster", "Höger"],
	tr: ["İki haritayı karşılaştır", "Yalnızca harita", "Sol", "Sağ"],
	el: ["Σύγκριση δύο χαρτών", "Μόνο χάρτης", "Αριστερά", "Δεξιά"],
	id: ["Bandingkan dua peta", "Hanya peta", "Kiri", "Kanan"],
	vi: ["So sánh hai bản đồ", "Chỉ bản đồ", "Trái", "Phải"],
	th: ["เปรียบเทียบสองแผนที่", "แผนที่เท่านั้น", "ซ้าย", "ขวา"],
	bn: ["দুটি মানচিত্র তুলনা করুন", "শুধু মানচিত্র", "বাম", "ডান"],
	hi: ["दो मानचित्रों की तुलना करें", "केवल मानचित्र", "बायाँ", "दायाँ"],
	ar: ["مقارنة خريطتين", "الخريطة فقط", "يسار", "يمين"],
	fa: ["مقایسهٔ دو نقشه", "فقط نقشه", "چپ", "راست"],
	ur: ["دو نقشوں کا موازنہ کریں", "صرف نقشہ", "بائیں", "دائیں"],
	he: ["השוואת שתי מפות", "מפה בלבד", "שמאל", "ימין"],
};
// 公共の画像タイルの名前と出典
const TILES = ["GSI Aerial Photo","GSI Standard Map","GSI Pale Map","GSI Relief Map","GSI Hillshade","Flood inundation (maximum assumed)","GSI Tiles (Seamless Photo)","GSI Tiles (Standard Map)","GSI Tiles (Pale Map)","GSI Tiles (Relief Map)","GSI Tiles (Hillshade Map)","Hazard Map Portal Site (MLIT)"];
for (const lang of Object.keys(ui)) {
	const v2 = read(new URL(`../../packages/globe/src/i18n/lang/${lang}.json`, import.meta.url)); out[lang] = Object.fromEntries(KEYS.filter(k => v2[k]).map(k => [k.replace(/ ##.*/, ""), v2[k]]));
	[out[lang]["The sun is below the horizon"], out[lang]["terrain only"]] = SUN[lang]; ["Compare two maps", "Map only", "Left", "Right"].forEach((k, i) => { out[lang][k] = PAIR[lang][i]; }); ui[lang]["Compare two maps"] = PAIR[lang][0];
	["right click", "long press", "Menu"].forEach((k, i) => { ui[lang][k] = WORDS[lang][i]; }); ["Standard", "Contours", "Route numbers"].forEach((k, i) => { ui[lang][k] = MORE[lang][i]; }); for (const k of [...LOOK, ...TILES, "Image layers", "Find satellite imagery (date, clouds)", "Sun & shadow", "Visibility", "Measure distance and area", "Elevation profile", "Save view as image", "Print plan map", "Share this view via QR", "Full screen", "Go to current location (GPS)"]) if (v2[k]) ui[lang][k] = v2[k];
}
writeFileSync(file, JSON.stringify(ui) + "\n"); writeFileSync(new URL("../public/kit.json", import.meta.url), JSON.stringify(out) + "\n");
