// v2 の表に訳が無く、英語のまま出ていた言葉（地形の種類と星座の名前）を、作った表に足す。
// make-terrain.mjs・make-words.mjs "quiz/{lang}"・make-figures.mjs の後に：node tools/fill-words.mjs
import { readFileSync, writeFileSync } from "node:fs";
const at = (f) => new URL(`../public/${f}`, import.meta.url),
	read = (f) => JSON.parse(readFileSync(at(f), "utf8"));
const KINDS = {
	bn: { "tectonic plate": "টেকটোনিক পাত", shield: "শিল্ড ভূমি", "salt pan": "লবণ সমভূমি", seamount: "সমুদ্রগর্ভস্থ পর্বত", dune: "বালিয়াড়ি" },
	el: { basin: "λεκάνη", "salt pan": "αλυκή", seamount: "υποθαλάσσιο όρος" },
	fa: { "tectonic plate": "صفحهٔ زمین‌ساختی", basin: "حوضه" },
	hi: { "tectonic plate": "विवर्तनिक प्लेट", shield: "शील्ड", basin: "द्रोणी" },
	hu: { shield: "pajzs" },
	id: { "tectonic plate": "lempeng tektonik", basin: "cekungan" },
	pl: { basin: "basen" },
	pt: { basin: "bacia" },
	th: { "tectonic plate": "แผ่นเปลือกโลก", basin: "แอ่ง" },
	uk: { "salt pan": "солончак" },
	ur: {
		"tectonic plate": "ساختمانی تختی",
		shield: "شیلڈ",
		reef: "چٹانی سلسلہ",
		basin: "طاس",
		"salt pan": "نمک کا میدان",
		"oceanic trench": "بحری کھائی",
		"mid-ocean ridge": "وسط بحری پہاڑی سلسلہ",
		beach: "ساحل",
		seamount: "زیر آب پہاڑ",
		dune: "ریت کا ٹیلا",
	},
	vi: { "salt pan": "đồng muối" },
};
const STARS = {
	id: { Pup: "Puppis", Pyx: "Pyxis", Ret: "Reticulum" },
	bn: { Del: "শ্রবিষ্ঠা" },
	hi: {
		Crv: "हस्त",
		Crt: "चषक",
		Lac: "सरट",
		LMi: "लघु सिंह",
		Men: "त्रिकूट",
		Mic: "सूक्ष्मदर्शी",
		Nor: "अंकनी",
		Oct: "अष्टक",
		Pyx: "दिक्सूचक",
		Ret: "जालक",
		Sge: "बाण",
		Sex: "षडंश",
		Vol: "पतत्रिमीन",
		Vul: "जंबुक",
	},
};
/** 英語のままか、無い所だけを埋める */
const fill = (table, more, both = () => true) => {
	for (const [k, v] of Object.entries(more)) if (both(k) && (!table[k] || table[k] === k)) table[k] = v;
};
const terrain = read("pages/terrain.json"),
	figures = read("sky/figures.json");
for (const [l, more] of Object.entries(KINDS)) {
	fill(terrain[l], more, (k) => k in terrain.ja);
	const quiz = read(`pages/quiz/${l}.json`),
		ja = read("pages/quiz/ja.json");
	fill(quiz, more, (k) => k in ja);
	writeFileSync(at(`pages/quiz/${l}.json`), JSON.stringify(quiz));
}
for (const [l, more] of Object.entries(STARS)) fill(figures.names[l], more);
writeFileSync(at("pages/terrain.json"), JSON.stringify(terrain));
writeFileSync(at("sky/figures.json"), JSON.stringify(figures) + "\n");
