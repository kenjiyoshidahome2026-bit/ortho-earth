// 設定の画面の文言を public/sky/ui.json に足す（make-sky.mjs・make-figures.mjs の後に）。使い方：node tools/make-settings.mjs
import { readFileSync, writeFileSync } from "node:fs";
const read = (u) => JSON.parse(readFileSync(u, "utf8")),
	file = new URL("../public/sky/ui.json", import.meta.url),
	ui = read(file),
	KEYS = [
		"Date and time",
		"Satellite images",
		"Sunlight",
		"double-click",
		"zoom to the box",
		"North up, flat",
		"Flat world map",
		"Sources and notes",
	];
const WORDS = {
	ja: ["日時", "衛星画像", "太陽光", "ダブルクリック", "囲んだ所へ寄る", "北を上にして平面へ", "平らな世界地図", "出典と注意"],
	zh: ["日期和时间", "卫星影像", "阳光", "双击", "缩放到框选区域", "正北朝上、平面", "平面世界地图", "来源与注意事项"],
	ko: ["날짜와 시간", "위성 영상", "햇빛", "두 번 클릭", "둘러싼 곳으로 확대", "북쪽을 위로, 평면으로", "평면 세계 지도", "출처와 주의"],
	fr: [
		"Date et heure",
		"Images satellite",
		"Lumière du Soleil",
		"double-clic",
		"zoomer sur le cadre",
		"nord en haut, à plat",
		"Carte du monde à plat",
		"Sources et remarques",
	],
	de: [
		"Datum und Uhrzeit",
		"Satellitenbilder",
		"Sonnenlicht",
		"Doppelklick",
		"auf den Rahmen zoomen",
		"Norden oben, flach",
		"Flache Weltkarte",
		"Quellen und Hinweise",
	],
	es: [
		"Fecha y hora",
		"Imágenes de satélite",
		"Luz solar",
		"doble clic",
		"acercar al recuadro",
		"norte arriba, plano",
		"Mapamundi plano",
		"Fuentes y avisos",
	],
	pt: [
		"Data e hora",
		"Imagens de satélite",
		"Luz solar",
		"duplo clique",
		"aproximar à área marcada",
		"norte para cima, plano",
		"Mapa-múndi plano",
		"Fontes e avisos",
	],
	it: [
		"Data e ora",
		"Immagini satellitari",
		"Luce solare",
		"doppio clic",
		"zoom sul riquadro",
		"nord in alto, piano",
		"Mappamondo piano",
		"Fonti e avvertenze",
	],
	nl: [
		"Datum en tijd",
		"Satellietbeelden",
		"Zonlicht",
		"dubbelklik",
		"zoomen naar het kader",
		"noorden boven, plat",
		"Platte wereldkaart",
		"Bronnen en opmerkingen",
	],
	pl: [
		"Data i godzina",
		"Zdjęcia satelitarne",
		"Światło słoneczne",
		"dwuklik",
		"przybliż do ramki",
		"północ u góry, płasko",
		"Płaska mapa świata",
		"Źródła i uwagi",
	],
	ru: [
		"Дата и время",
		"Спутниковые снимки",
		"Солнечный свет",
		"двойной щелчок",
		"приблизить к рамке",
		"север вверху, без наклона",
		"Плоская карта мира",
		"Источники и примечания",
	],
	uk: [
		"Дата й час",
		"Супутникові знімки",
		"Сонячне світло",
		"подвійне клацання",
		"наблизити до рамки",
		"північ угорі, без нахилу",
		"Плоска карта світу",
		"Джерела та примітки",
	],
	hu: [
		"Dátum és idő",
		"Műholdképek",
		"Napfény",
		"dupla kattintás",
		"nagyítás a keretre",
		"észak felül, síkban",
		"Sík világtérkép",
		"Források és megjegyzések",
	],
	sv: [
		"Datum och tid",
		"Satellitbilder",
		"Solljus",
		"dubbelklick",
		"zooma till ramen",
		"norr uppåt, platt",
		"Platt världskarta",
		"Källor och anmärkningar",
	],
	tr: [
		"Tarih ve saat",
		"Uydu görüntüleri",
		"Güneş ışığı",
		"çift tıklama",
		"çerçeveye yakınlaş",
		"kuzey yukarıda, düz",
		"Düz dünya haritası",
		"Kaynaklar ve notlar",
	],
	el: [
		"Ημερομηνία και ώρα",
		"Δορυφορικές εικόνες",
		"Ηλιακό φως",
		"διπλό κλικ",
		"ζουμ στο πλαίσιο",
		"βορράς πάνω, επίπεδα",
		"Επίπεδος παγκόσμιος χάρτης",
		"Πηγές και σημειώσεις",
	],
	id: [
		"Tanggal dan waktu",
		"Citra satelit",
		"Cahaya matahari",
		"klik ganda",
		"zoom ke kotak",
		"utara di atas, datar",
		"Peta dunia datar",
		"Sumber dan catatan",
	],
	vi: [
		"Ngày và giờ",
		"Ảnh vệ tinh",
		"Ánh sáng Mặt Trời",
		"nhấp đúp",
		"phóng tới khung",
		"bắc ở trên, phẳng",
		"Bản đồ thế giới phẳng",
		"Nguồn và lưu ý",
	],
	th: ["วันที่และเวลา", "ภาพถ่ายดาวเทียม", "แสงอาทิตย์", "ดับเบิลคลิก", "ซูมไปยังกรอบ", "ทิศเหนืออยู่บน แบนราบ", "แผนที่โลกแบบแบน", "แหล่งที่มาและหมายเหตุ"],
	bn: ["তারিখ ও সময়", "উপগ্রহ চিত্র", "সূর্যালোক", "ডাবল-ক্লিক", "ঘেরা অংশে জুম", "উত্তর উপরে, সমতল", "সমতল বিশ্ব মানচিত্র", "উৎস ও টীকা"],
	hi: [
		"दिनांक और समय",
		"उपग्रह चित्र",
		"सूर्य का प्रकाश",
		"डबल-क्लिक",
		"घेरे हुए हिस्से पर ज़ूम",
		"उत्तर ऊपर, समतल",
		"समतल विश्व मानचित्र",
		"स्रोत और सूचनाएँ",
	],
	ar: [
		"التاريخ والوقت",
		"صور الأقمار الصناعية",
		"ضوء الشمس",
		"نقر مزدوج",
		"التقريب إلى الإطار",
		"الشمال للأعلى، مسطّح",
		"خريطة العالم المسطحة",
		"المصادر والملاحظات",
	],
	fa: [
		"تاریخ و ساعت",
		"تصاویر ماهواره‌ای",
		"نور خورشید",
		"دوبار کلیک",
		"زوم روی کادر",
		"شمال بالا، تخت",
		"نقشهٔ تخت جهان",
		"منابع و نکات",
	],
	ur: [
		"تاریخ اور وقت",
		"سیٹلائٹ تصاویر",
		"سورج کی روشنی",
		"ڈبل کلک",
		"فریم پر زوم",
		"شمال اوپر، ہموار",
		"ہموار عالمی نقشہ",
		"ماخذ اور نوٹس",
	],
	he: ["תאריך ושעה", "תמונות לוויין", "אור השמש", "לחיצה כפולה", "התקרבות למסגרת", "צפון למעלה, שטוח", "מפת עולם שטוחה", "מקורות והערות"],
};
/** 低スペックモード：[名前, 説明] */
const LITE = {
	ja: ["低スペックモード", "遠くの建物と木を減らして、動きをなめらかにする"],
	zh: ["低配置模式", "减少远处的建筑和树木，使移动更流畅"],
	ko: ["저사양 모드", "먼 곳의 건물과 나무를 줄여 더 부드럽게 움직입니다"],
	fr: ["Mode allégé", "Moins de bâtiments et d’arbres au loin, pour plus de fluidité"],
	de: ["Sparmodus für schwache Geräte", "Weniger entfernte Gebäude und Bäume für flüssigere Bewegung"],
	es: ["Modo ligero", "Menos edificios y árboles lejanos, para un movimiento más fluido"],
	pt: ["Modo leve", "Menos edifícios e árvores distantes, para um movimento mais fluido"],
	it: ["Modalità leggera", "Meno edifici e alberi lontani, per un movimento più fluido"],
	nl: ["Lichte modus", "Minder verre gebouwen en bomen, voor vloeiendere beweging"],
	pl: ["Tryb lekki", "Mniej odległych budynków i drzew, by ruch był płynniejszy"],
	ru: ["Облегчённый режим", "Меньше дальних зданий и деревьев для более плавного движения"],
	uk: ["Полегшений режим", "Менше далеких будівель і дерев для плавнішого руху"],
	hu: ["Könnyített mód", "Kevesebb távoli épület és fa a simább mozgásért"],
	sv: ["Lätt läge", "Färre avlägsna byggnader och träd för mjukare rörelse"],
	tr: ["Hafif mod", "Daha akıcı hareket için uzaktaki bina ve ağaçları azaltır"],
	el: ["Ελαφριά λειτουργία", "Λιγότερα μακρινά κτίρια και δέντρα για πιο ομαλή κίνηση"],
	id: ["Mode ringan", "Lebih sedikit bangunan dan pohon jauh agar gerakan lebih mulus"],
	vi: ["Chế độ nhẹ", "Bớt nhà và cây ở xa để chuyển động mượt hơn"],
	th: ["โหมดเครื่องสเปกต่ำ", "ลดอาคารและต้นไม้ที่อยู่ไกลเพื่อให้เคลื่อนไหวลื่นขึ้น"],
	bn: ["হালকা মোড", "মসৃণ চলাচলের জন্য দূরের ভবন ও গাছ কমায়"],
	hi: ["हल्का मोड", "सहज गति के लिए दूर की इमारतें और पेड़ कम करता है"],
	ar: ["الوضع الخفيف", "مبانٍ وأشجار بعيدة أقل لحركة أكثر سلاسة"],
	fa: ["حالت سبک", "ساختمان‌ها و درختان دور کمتر برای حرکت روان‌تر"],
	ur: ["ہلکا موڈ", "ہموار حرکت کے لیے دور کی عمارتیں اور درخت کم"],
	he: ["מצב קל", "פחות בניינים ועצים רחוקים לתנועה חלקה יותר"],
};
// 計器の盤（app/status.ts）。Tilt・Copied は v2 の訳を使う
const HUD = ["Instruments", "Eye altitude", "Sun altitude", "Pointer", "Performance", "Memory", "Loading", "Copy", "Elevation"],
	HUD_WORDS = {
		ja: ["計器盤", "目の高さ", "太陽の高さ", "ポインター", "描画の様子", "メモリー", "読み込み", "コピー", "標高"],
		zh: ["仪表", "视点高度", "太阳高度", "指针", "性能", "内存", "加载", "复制", "海拔"],
		ko: ["계기", "시점 높이", "태양 고도", "포인터", "성능", "메모리", "로딩", "복사", "표고"],
		fr: [
			"Instruments",
			"Altitude de l’œil",
			"Hauteur du Soleil",
			"Pointeur",
			"Performances",
			"Mémoire",
			"Chargement",
			"Copier",
			"Altitude",
		],
		de: ["Instrumente", "Augenhöhe", "Sonnenhöhe", "Zeiger", "Leistung", "Speicher", "Laden", "Kopieren", "Höhe ü. M."],
		es: ["Instrumentos", "Altitud del ojo", "Altura del Sol", "Puntero", "Rendimiento", "Memoria", "Cargando", "Copiar", "Elevación"],
		pt: ["Instrumentos", "Altitude do olho", "Altura do Sol", "Ponteiro", "Desempenho", "Memória", "Carregando", "Copiar", "Elevação"],
		it: ["Strumenti", "Quota dell’occhio", "Altezza del Sole", "Puntatore", "Prestazioni", "Memoria", "Caricamento", "Copia", "Quota"],
		nl: ["Instrumenten", "Ooghoogte", "Zonshoogte", "Aanwijzer", "Prestaties", "Geheugen", "Laden", "Kopiëren", "Hoogte"],
		pl: ["Przyrządy", "Wysokość oka", "Wysokość Słońca", "Wskaźnik", "Wydajność", "Pamięć", "Wczytywanie", "Kopiuj", "Wysokość"],
		ru: ["Приборы", "Высота обзора", "Высота Солнца", "Указатель", "Производительность", "Память", "Загрузка", "Копировать", "Высота"],
		uk: ["Прилади", "Висота огляду", "Висота Сонця", "Вказівник", "Продуктивність", "Пам’ять", "Завантаження", "Копіювати", "Висота"],
		hu: ["Műszerek", "Szemmagasság", "Napmagasság", "Mutató", "Teljesítmény", "Memória", "Betöltés", "Másolás", "Magasság"],
		sv: ["Instrument", "Ögats höjd", "Solhöjd", "Pekare", "Prestanda", "Minne", "Laddar", "Kopiera", "Höjd"],
		tr: ["Göstergeler", "Göz yüksekliği", "Güneş yüksekliği", "İmleç", "Performans", "Bellek", "Yükleniyor", "Kopyala", "Yükseklik"],
		el: ["Όργανα", "Ύψος ματιού", "Ύψος Ήλιου", "Δείκτης", "Απόδοση", "Μνήμη", "Φόρτωση", "Αντιγραφή", "Υψόμετρο"],
		id: ["Instrumen", "Ketinggian mata", "Tinggi Matahari", "Penunjuk", "Kinerja", "Memori", "Memuat", "Salin", "Elevasi"],
		vi: ["Đồng hồ đo", "Độ cao mắt", "Độ cao Mặt Trời", "Con trỏ", "Hiệu năng", "Bộ nhớ", "Đang tải", "Sao chép", "Cao độ"],
		th: ["มาตรวัด", "ความสูงของมุมมอง", "มุมสูงดวงอาทิตย์", "ตัวชี้", "ประสิทธิภาพ", "หน่วยความจำ", "กำลังโหลด", "คัดลอก", "ความสูง"],
		bn: ["যন্ত্রাদি", "চোখের উচ্চতা", "সূর্যের উচ্চতা", "পয়েন্টার", "কর্মক্ষমতা", "মেমরি", "লোডিং", "কপি", "উচ্চতা"],
		hi: ["उपकरण", "दृष्टि की ऊँचाई", "सूर्य की ऊँचाई", "पॉइंटर", "प्रदर्शन", "मेमोरी", "लोडिंग", "कॉपी करें", "ऊँचाई"],
		ar: ["العدادات", "ارتفاع العين", "ارتفاع الشمس", "المؤشر", "الأداء", "الذاكرة", "التحميل", "نسخ", "الارتفاع"],
		fa: ["نشانگرها", "ارتفاع دید", "ارتفاع خورشید", "نشانگر", "کارایی", "حافظه", "بارگذاری", "کپی", "ارتفاع"],
		ur: ["آلات", "نظر کی بلندی", "سورج کی بلندی", "پوائنٹر", "کارکردگی", "میموری", "لوڈنگ", "کاپی کریں", "بلندی"],
		he: ["מחוונים", "גובה העין", "גובה השמש", "מצביע", "ביצועים", "זיכרון", "טעינה", "העתקה", "גובה"],
	};
/** 検索の履歴：残さない・残す */
const HISTORY = {
	ja: ["履歴を消して、今後は残さない", "検索の履歴を残す"],
	zh: ["清除历史记录，今后不再保留", "保留搜索历史"],
	ko: ["기록을 지우고 앞으로 남기지 않기", "검색 기록 남기기"],
	fr: ["Effacer l’historique et ne plus le conserver", "Conserver l’historique des recherches"],
	de: ["Verlauf löschen und nicht mehr speichern", "Suchverlauf speichern"],
	es: ["Borrar el historial y no guardarlo más", "Guardar el historial de búsqueda"],
	pt: ["Limpar o histórico e não o guardar mais", "Guardar o histórico de pesquisa"],
	it: ["Cancella la cronologia e non conservarla più", "Conserva la cronologia delle ricerche"],
	nl: ["Geschiedenis wissen en niet meer bewaren", "Zoekgeschiedenis bewaren"],
	pl: ["Wyczyść historię i nie zapisuj jej więcej", "Zapisuj historię wyszukiwania"],
	ru: ["Очистить историю и больше не сохранять", "Сохранять историю поиска"],
	uk: ["Очистити історію й більше не зберігати", "Зберігати історію пошуку"],
	hu: ["Előzmények törlése, és ne őrizze meg többé", "Keresési előzmények megőrzése"],
	sv: ["Rensa historiken och spara den inte längre", "Spara sökhistoriken"],
	tr: ["Geçmişi temizle ve artık saklama", "Arama geçmişini sakla"],
	el: ["Διαγραφή ιστορικού και να μη διατηρείται πλέον", "Διατήρηση ιστορικού αναζήτησης"],
	id: ["Hapus riwayat dan jangan simpan lagi", "Simpan riwayat pencarian"],
	vi: ["Xóa lịch sử và không lưu nữa", "Lưu lịch sử tìm kiếm"],
	th: ["ล้างประวัติและไม่เก็บอีกต่อไป", "เก็บประวัติการค้นหา"],
	bn: ["ইতিহাস মুছুন এবং আর রাখবেন না", "অনুসন্ধানের ইতিহাস রাখুন"],
	hi: ["इतिहास मिटाएँ और आगे न रखें", "खोज इतिहास रखें"],
	ar: ["مسح السجل وعدم الاحتفاظ به بعد الآن", "الاحتفاظ بسجل البحث"],
	fa: ["پاک کردن تاریخچه و نگه نداشتن آن از این پس", "نگه داشتن تاریخچهٔ جست‌وجو"],
	ur: ["سرگزشت مٹائیں اور آئندہ نہ رکھیں", "تلاش کی سرگزشت رکھیں"],
	he: ["ניקוי ההיסטוריה והפסקת השמירה", "שמירת היסטוריית החיפוש"],
};
for (const lang of Object.keys(ui)) {
	HUD.forEach((k, i) => {
		ui[lang][k] = HUD_WORDS[lang][i];
	});
	[ui[lang]["Low-spec mode"], ui[lang]["Fewer distant buildings and trees, for smoother motion"]] = LITE[lang];
	KEYS.forEach((k, i) => {
		ui[lang][k] = WORDS[lang][i];
	});
	for (const [app, k] of [
		["apps/himekuri/i18n/lang/himekuri", "Settings"],
		["packages/geoedit/i18n/lang", "Close"],
	]) {
		const w = read(new URL(`../../${app}/${lang}.json`, import.meta.url))[k];
		if (w) ui[lang][k] = w;
	}
	// 操作法：v2 の操作の札の文（「ドラッグ＝<b>移動</b>」）を、手の動きと、起きる事に分ける
	const v2 = read(new URL(`../../packages/globe/src/i18n/lang/${lang}.json`, import.meta.url));
	ui[lang]["right drag"] = v2["right drag"];
	ui[lang].Controls = lang === "ja" ? "操作法" : v2.Controls;
	for (const k of [
		"drag = <b>pan</b>",
		"wheel = <b>zoom</b>",
		"twist = <b>rotate</b>",
		"spread / pinch = <b>zoom</b>",
		"pull up / down = <b>3D view</b> (tilt)",
	]) {
		const cut = (s) => /^(.*?)\s*[=＝]\s*<b>(.*?)<\/b>/.exec(s).slice(1),
			to = cut(v2[k]);
		cut(k).forEach((w, i) => {
			ui[lang][w] = to[i];
		});
	}
	ui[lang].Clouds =
		{ zh: "云", de: "Wolken", nl: "Wolken", pl: "Chmury", ru: "Облака", uk: "Хмари", el: "Σύννεφα", he: "עננים" }[lang] ??
		v2.cloud[0].toUpperCase() + v2.cloud.slice(1);
	ui[lang]["Recent searches"] = v2["Recent searches"];
	[ui[lang]["Clear and stop keeping history"], ui[lang]["Keep search history"]] = HISTORY[lang];
	ui[lang].Tilt = lang === "ja" ? "傾き" : v2.Tilt;
	ui[lang].Copied = v2.Copied;
	const sky = read(new URL(`../../apps/clouds/i18n/lang/clouds/${lang}.json`, import.meta.url));
	for (const k of ["Images for $1", "Could not load cloud images"]) ui[lang][k] = sky[k];
	for (const k of ["Sunlight ON", "Sunlight OFF"]) delete ui[lang][k];
}
writeFileSync(file, JSON.stringify(ui) + "\n");
