// 地図の道具（kit/）の文言 public/kit.json を、v2 の訳から作る。設定と操作法に出る分は public/sky/ui.json に足す（make-settings.mjs の後に）。使い方：node tools/make-kit.mjs
import { readFileSync, writeFileSync } from "node:fs";
const read = u => JSON.parse(readFileSync(u, "utf8")), file = new URL("../public/sky/ui.json", import.meta.url), ui = read(file), out = {};
const KEYS = ["Each file is limited to 200MB", "The 1GB total limit has been reached (delete files you no longer need)", "Up to 100 files", "Invalid file name", "Session expired (reopen the panel)", "Invalid URL (use https:// or gh:user/repo/path)", "The catalog holds up to 50 entries", "Up to 20 publications per day (try again tomorrow)", "Failed (HTTP $1)", "Cloud save", "Connecting…", "Cannot reach the server", "Cloud save is not available yet", "Log in to save your work on the server.", "Log in with $1", "Your work is autosaved, so you will return here after logging in.", "Logged in", "Log out", "File name", "Save", "No saved files yet", "Open (replaces the current work)", "Delete", "Delete “$1” from the cloud?", "Usage: $1 files, $2 / $3", "Public catalog", "Public URL (gh:user/repo/map.geopbf or https://…)", "Title ##publish", "Publish", "Enter the public URL and a title", "Catalog entry updated", "Published to the catalog", "Share URL copied", "Remove from the catalog (the data itself stays where you host it)", "Remove “$1” from the catalog?", "Enter a file name", "File names cannot contain / (max 100 chars)", "Nothing to save", "Saved to the cloud: $1", "Save failed", "Loading… $1", "This editor cannot open that file", "Imagery source", "Period", "Search at this spot", "Remove imagery", "Find satellite imagery (date, clouds)", "Loading…", "Failed to load", "Searching…", "Search failed", "No scenes found (try a wider area or date range)", "8-day mean", "asc", "desc", "cloud", ...["GSI Aerial Photo","GSI Standard Map","GSI Pale Map","GSI Relief Map","GSI Hillshade","Flood inundation (maximum assumed)","GSI Tiles (Seamless Photo)","GSI Tiles (Standard Map)","GSI Tiles (Pale Map)","GSI Tiles (Relief Map)","GSI Tiles (Hillshade Map)","Hazard Map Portal Site (MLIT)"], "Sun & shadow", "Shadow hours", "Shadow now", "Time", "Plane height", "Compute", "Computing…", "Zoom in closer (z15+) to compute shadows", "Max $1 h · winter solstice 8–16 (solar time)", "No buildings here", "$1 h+", "Visibility", "Viewshed", "Line of sight", "Eye height", "Radius", "Click the viewpoint on the map", "Click the target on the map", "Visible from here: $1%", "Target visible · $1 m", "Blocked $1 m from the viewpoint", "Zoom to this point", "Copy coordinates", "Copied", "Measure distance and area", "Elevation profile", "Click to start measuring", "Click to add a vertex, double-click to finish", "Click to start a route", "Lowest", "Save graph", "Save route", "Length $1", "Min $1m / Max $2m", "V-exag. ≈$1:1", "Sampling elevation… $1/$2", "Close", "Clear", "Save view as image", "Print plan map", "Share this view via QR", "Full screen", "Exit full screen", "Copy share URL", "QR code of the share URL", "Scan to open this view", "QR encoding failed (URL too long?)", "Print plan map (centered on current view, north up)", "Plan map (north up)", "Paper", "Orientation", "Landscape", "Portrait", "Scale", "Title ##print", "Print preview", "Print", "Save PDF", "Printed $1", "Failed to build the preview", "Rendering plan map… (camera z $1, waiting for tiles)", "N ##latitude", "S ##latitude", "E ##longitude", "W ##longitude"];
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
// 図形の編集の入口（edit/）。中の文言は geoedit が持っている
const DRAW = {"ja": "図形を描く・編集する", "zh": "绘制和编辑图形", "ko": "도형 그리기·편집", "fr": "Dessiner et modifier des formes", "de": "Formen zeichnen und bearbeiten", "es": "Dibujar y editar formas", "pt": "Desenhar e editar formas", "it": "Disegna e modifica forme", "nl": "Vormen tekenen en bewerken", "pl": "Rysuj i edytuj kształty", "ru": "Рисовать и править фигуры", "uk": "Малювати й редагувати фігури", "hu": "Alakzatok rajzolása és szerkesztése", "sv": "Rita och redigera former", "tr": "Şekil çiz ve düzenle", "el": "Σχεδίαση και επεξεργασία σχημάτων", "id": "Gambar dan sunting bentuk", "vi": "Vẽ và chỉnh sửa hình", "th": "วาดและแก้ไขรูปทรง", "bn": "আকৃতি আঁকুন ও সম্পাদনা করুন", "hi": "आकृतियाँ बनाएँ और संपादित करें", "ar": "رسم الأشكال وتحريرها", "fa": "رسم و ویرایش شکل‌ها", "ur": "اشکال بنائیں اور ترمیم کریں", "he": "ציור ועריכת צורות"};
// 街を歩く（kit/walk.ts）
const WALK = {
	ja: ["この辺りを歩く", "W A S D か矢印＝歩く・ドラッグ＝見回す・Shift＝速く・Esc＝終わる", "▲ を押している間、歩きます。ドラッグで見回します"],
	zh: ["在此处步行", "W A S D 或方向键：步行；拖动：环顾；Shift：加速；Esc：结束", "按住 ▲ 步行，拖动环顾四周"],
	ko: ["이 주변 걷기", "W A S D 또는 화살표: 걷기 · 드래그: 둘러보기 · Shift: 빠르게 · Esc: 종료", "▲를 누르고 있으면 걷습니다. 드래그하여 둘러보세요"],
	fr: ["Se promener ici", "W A S D ou flèches : marcher. Glisser : regarder. Maj : courir. Échap : quitter", "Maintenez ▲ pour marcher. Glissez pour regarder"],
	de: ["Hier umhergehen", "W A S D oder Pfeile: gehen. Ziehen: umsehen. Umschalt: laufen. Esc: beenden", "▲ halten zum Gehen. Ziehen zum Umsehen"],
	es: ["Caminar por aquí", "W A S D o flechas: caminar. Arrastrar: mirar. Mayús: correr. Esc: salir", "Mantén ▲ para caminar. Arrastra para mirar"],
	pt: ["Caminhar por aqui", "W A S D ou setas: caminhar. Arrastar: olhar. Shift: correr. Esc: sair", "Segure ▲ para caminhar. Arraste para olhar"],
	it: ["Cammina qui", "W A S D o frecce: camminare. Trascina: guardare. Maiusc: correre. Esc: uscire", "Tieni premuto ▲ per camminare. Trascina per guardare"],
	nl: ["Hier rondlopen", "W A S D of pijlen: lopen. Slepen: rondkijken. Shift: rennen. Esc: stoppen", "Houd ▲ ingedrukt om te lopen. Sleep om rond te kijken"],
	pl: ["Spaceruj tutaj", "W A S D lub strzałki: idź. Przeciągnij: rozglądaj się. Shift: biegnij. Esc: zakończ", "Przytrzymaj ▲, aby iść. Przeciągnij, aby się rozejrzeć"],
	ru: ["Прогуляться здесь", "W A S D или стрелки: идти. Перетаскивание: осмотреться. Shift: бег. Esc: выход", "Удерживайте ▲, чтобы идти. Перетаскивайте, чтобы осмотреться"],
	uk: ["Прогулятися тут", "W A S D або стрілки: йти. Перетягування: озирнутися. Shift: біг. Esc: вихід", "Утримуйте ▲, щоб іти. Перетягуйте, щоб озирнутися"],
	hu: ["Séta itt", "W A S D vagy nyilak: séta. Húzás: körülnézés. Shift: futás. Esc: kilépés", "Tartsd nyomva a ▲ gombot a sétához. Húzd a körülnézéshez"],
	sv: ["Gå runt här", "W A S D eller pilar: gå. Dra: se dig om. Skift: spring. Esc: avsluta", "Håll ▲ för att gå. Dra för att se dig om"],
	tr: ["Burada yürü", "W A S D veya oklar: yürü. Sürükle: etrafa bak. Shift: koş. Esc: bitir", "Yürümek için ▲ basılı tutun. Etrafa bakmak için sürükleyin"],
	el: ["Περπατήστε εδώ", "W A S D ή βέλη: περπάτημα. Σύρσιμο: κοιτάξτε γύρω. Shift: τρέξιμο. Esc: τέλος", "Κρατήστε το ▲ για περπάτημα. Σύρετε για να κοιτάξετε γύρω"],
	id: ["Berjalan di sini", "W A S D atau panah: berjalan. Seret: melihat sekeliling. Shift: berlari. Esc: selesai", "Tahan ▲ untuk berjalan. Seret untuk melihat sekeliling"],
	vi: ["Đi bộ quanh đây", "W A S D hoặc mũi tên: đi. Kéo: nhìn quanh. Shift: chạy. Esc: kết thúc", "Giữ ▲ để đi. Kéo để nhìn quanh"],
	th: ["เดินแถวนี้", "W A S D หรือลูกศร: เดิน · ลาก: มองรอบ ๆ · Shift: วิ่ง · Esc: จบ", "กด ▲ ค้างไว้เพื่อเดิน ลากเพื่อมองรอบ ๆ"],
	bn: ["এখানে হাঁটুন", "W A S D বা তীর: হাঁটা। টানুন: চারপাশ দেখা। Shift: দৌড়। Esc: শেষ", "হাঁটতে ▲ চেপে রাখুন। চারপাশ দেখতে টানুন"],
	hi: ["यहाँ पैदल चलें", "W A S D या तीर: चलें। खींचें: चारों ओर देखें। Shift: दौड़ें। Esc: समाप्त", "चलने के लिए ▲ दबाए रखें। देखने के लिए खींचें"],
	ar: ["تجوّل هنا", "W A S D أو الأسهم: المشي. السحب: النظر حولك. Shift: الجري. Esc: إنهاء", "اضغط مطولاً على ▲ للمشي. اسحب للنظر حولك"],
	fa: ["اینجا قدم بزنید", "W A S D یا پیکان‌ها: راه رفتن. کشیدن: نگاه به اطراف. Shift: دویدن. Esc: پایان", "برای راه رفتن ▲ را نگه دارید. برای نگاه به اطراف بکشید"],
	ur: ["یہاں چہل قدمی کریں", "W A S D یا تیر: چلیں۔ گھسیٹیں: ارد گرد دیکھیں۔ Shift: دوڑیں۔ Esc: ختم", "چلنے کے لیے ▲ دبائے رکھیں۔ دیکھنے کے لیے گھسیٹیں"],
	he: ["לטייל כאן", "W A S D או חצים: הליכה. גרירה: להביט סביב. Shift: ריצה. Esc: סיום", "החזיקו ▲ כדי ללכת. גררו כדי להביט סביב"],
};
// 夜の窓明かり
const LIT = {"ja": "夜の窓明かり", "zh": "夜间窗户灯光", "ko": "밤의 창문 불빛", "fr": "Fenêtres éclairées la nuit", "de": "Beleuchtete Fenster bei Nacht", "es": "Ventanas iluminadas de noche", "pt": "Janelas iluminadas à noite", "it": "Finestre illuminate di notte", "nl": "Verlichte ramen ’s nachts", "pl": "Oświetlone okna nocą", "ru": "Свет в окнах ночью", "uk": "Світло у вікнах уночі", "hu": "Kivilágított ablakok éjjel", "sv": "Upplysta fönster på natten", "tr": "Geceleri ışıklı pencereler", "el": "Φωτισμένα παράθυρα τη νύχτα", "id": "Jendela menyala di malam hari", "vi": "Cửa sổ sáng đèn ban đêm", "th": "แสงหน้าต่างยามค่ำคืน", "bn": "রাতে আলোকিত জানালা", "hi": "रात में रोशन खिड़कियाँ", "ar": "نوافذ مضاءة ليلاً", "fa": "پنجره‌های روشن در شب", "ur": "رات کو روشن کھڑکیاں", "he": "חלונות מוארים בלילה"};
// 日本のデータの入口（japan/）
const JAPAN = {"ja": "日本のデータ", "zh": "日本的数据", "ko": "일본 데이터", "fr": "Données du Japon", "de": "Daten zu Japan", "es": "Datos de Japón", "pt": "Dados do Japão", "it": "Dati del Giappone", "nl": "Gegevens van Japan", "pl": "Dane o Japonii", "ru": "Данные о Японии", "uk": "Дані про Японію", "hu": "Japán adatai", "sv": "Data om Japan", "tr": "Japonya verileri", "el": "Δεδομένα Ιαπωνίας", "id": "Data Jepang", "vi": "Dữ liệu Nhật Bản", "th": "ข้อมูลญี่ปุ่น", "bn": "জাপানের তথ্য", "hi": "जापान का डेटा", "ar": "بيانات اليابان", "fa": "داده‌های ژاپن", "ur": "جاپان کا ڈیٹا", "he": "נתוני יפן"};
// 公共の画像タイルの名前と出典
const TILES = ["GSI Aerial Photo","GSI Standard Map","GSI Pale Map","GSI Relief Map","GSI Hillshade","Flood inundation (maximum assumed)","GSI Tiles (Seamless Photo)","GSI Tiles (Standard Map)","GSI Tiles (Pale Map)","GSI Tiles (Relief Map)","GSI Tiles (Hillshade Map)","Hazard Map Portal Site (MLIT)"];
for (const lang of Object.keys(ui)) {
	const v2 = read(new URL(`../../packages/globe/src/i18n/lang/${lang}.json`, import.meta.url)); out[lang] = Object.fromEntries(KEYS.filter(k => v2[k]).map(k => [k.replace(/ ##.*/, ""), v2[k]]));
	[out[lang]["The sun is below the horizon"], out[lang]["terrain only"]] = SUN[lang]; ["Compare two maps", "Map only", "Left", "Right"].forEach((k, i) => { out[lang][k] = PAIR[lang][i]; }); ui[lang]["Compare two maps"] = PAIR[lang][0]; out[lang]["Draw and edit shapes"] = ui[lang]["Draw and edit shapes"] = DRAW[lang]; ["Walk around here", "W A S D or arrows: walk. Drag: look around. Shift: run. Esc: end", "Hold \u25b2 to walk. Drag to look around"].forEach((k, i) => { out[lang][k] = WALK[lang][i]; }); out[lang]["Data of Japan"] = ui[lang]["Data of Japan"] = JAPAN[lang]; ui[lang]["Lit windows at night"] = LIT[lang];
	["right click", "long press", "Menu"].forEach((k, i) => { ui[lang][k] = WORDS[lang][i]; }); ["Standard", "Contours", "Route numbers"].forEach((k, i) => { ui[lang][k] = MORE[lang][i]; }); for (const k of [...LOOK, "Facilities", "Terrain", ...TILES, "Image layers", "Find satellite imagery (date, clouds)", "Sun & shadow", "Visibility", "Measure distance and area", "Elevation profile", "Save view as image", "Print plan map", "Share this view via QR", "Full screen", "Go to current location (GPS)"]) if (v2[k]) ui[lang][k] = v2[k];
}
writeFileSync(file, JSON.stringify(ui) + "\n"); writeFileSync(new URL("../public/kit.json", import.meta.url), JSON.stringify(out) + "\n");
