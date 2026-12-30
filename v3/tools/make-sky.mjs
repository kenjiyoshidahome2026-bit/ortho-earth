// 宇宙の材料 public/sky/ を作る：恒星の表・天体の名前・天体の絵。どれも v2 と同じ出どころ。
// 使い方：node tools/make-sky.mjs <stars.8.json（github.com/ofrohn/d3-celestial の data/）>。絵は repo の v2 の物を写し、寄れば標高の束に替わる 4 つと太陽は半分の大きさにする（Chromium で縮める）
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const OUT = new URL("../public/sky/", import.meta.url),
	TEX = new URL("../../apps/solar/public/tex/", import.meta.url),
	FAINTEST = 7;
mkdirSync(OUT, { recursive: true });

// 恒星：1 つ 6 バイト＝赤経 u16・赤緯 u16・等級 u8（−2 から 0.04 刻み）・色指数 B−V u8（−0.5 から 0.01 刻み）。明るい順
const stars = JSON.parse(readFileSync(process.argv[2], "utf8"))
	.features.map((f) => ({
		ra: ((f.geometry.coordinates[0] % 360) + 360) % 360,
		dec: f.geometry.coordinates[1],
		mag: +f.properties.mag,
		bv: +f.properties.bv || 0,
	}))
	.filter((s) => s.mag <= FAINTEST)
	.sort((a, b) => a.mag - b.mag);
const out = Buffer.alloc(stars.length * 6),
	byte = (v) => Math.max(0, Math.min(255, Math.round(v)));
stars.forEach((s, i) => {
	out.writeUInt16LE(Math.round((s.ra / 360) * 65536) % 65536, i * 6);
	out.writeUInt16LE(Math.round(((s.dec + 90) / 180) * 65535), i * 6 + 2);
	out[i * 6 + 4] = byte((s.mag + 2) / 0.04);
	out[i * 6 + 5] = byte((s.bv + 0.5) / 0.01);
});
writeFileSync(new URL("stars.bin", OUT), out);

// 名前：{ 言語: { 天体の id: 名前 } }
const { bodies } = JSON.parse(readFileSync(new URL("../../packages/world/sky/names.json", import.meta.url), "utf8")),
	names = {};
for (const [id, by] of Object.entries(bodies)) for (const [lang, name] of Object.entries(by)) (names[lang] ??= {})[id] = name;
// v2 に無い準惑星。ここに無い言語は英名
const DWARFS = {
	ja: "ケレス ハウメア マケマケ エリス",
	zh: "谷神星 妊神星 鸟神星 阋神星",
	ko: "세레스 하우메아 마케마케 에리스",
	fr: "Cérès Hauméa Makémaké Éris",
	pt: "Ceres Haumea Makemake Éris",
	it: "Cerere Haumea Makemake Eris",
	ru: "Церера Хаумеа Макемаке Эрида",
	uk: "Церера Гаумеа Макемаке Ерида",
	el: "Δήμητρα Χαουμέια Μακεμάκε Έρις",
	th: "ซีรีส เฮาเมอา มาคีมาคี อีริส",
	bn: "সেরেস হাউমেয়া মাকেমাকে এরিস",
	hi: "सेरेस हउमेया माकेमाके एरिस",
	ar: "سيريس هاوميا ماكيماكي إيريس",
	fa: "سرس هائومیا ماکی‌ماکی اریس",
	ur: "سیرس ہاؤمیا ماکےماکے ایرس",
	he: "קרס האומיאה מאקהמאקה אריס",
};
for (const lang of Object.keys(names))
	(DWARFS[lang] ?? "Ceres Haumea Makemake Eris")
		.split(" ")
		.forEach((n, i) => (names[lang][["ceres", "haumea", "makemake", "eris"][i]] = n));
writeFileSync(new URL("names.json", OUT), JSON.stringify(names) + "\n");

// 太陽光・日時の欄などの文言（v2 の月・惑星の頁の 26 言語）
const text = (u) => JSON.parse(readFileSync(new URL("../../packages/" + u, import.meta.url), "utf8")),
	ui = {};
for (const lang of Object.keys(names))
	if (lang !== "en")
		ui[lang] = {
			...text(`moon/i18n/lang/moon/${lang}.json`),
			...text(`planet/i18n/lang/planet/${lang}.json`),
			Now: text(`globe/src/i18n/lang/${lang}.json`).Now,
		};
writeFileSync(new URL("ui.json", OUT), JSON.stringify(ui) + "\n");

// 月の地名（IAU 2,023）：moon-names.json＝[英名, 記号, 直径 km, 経度, 緯度, GPN の番号]・moon-names/<言語>.json＝{ 番号: 名前 }
const { features } = text("world/sky/moon.json"),
	by = {};
writeFileSync(
	new URL("moon-names.json", OUT),
	JSON.stringify(features.map((f) => [f.name, f.code, f.diameter, f.lon, f.lat, f.id])) + "\n",
);
for (const f of features) for (const [lang, name] of Object.entries(f.names)) (by[lang] ??= {})[f.id] = name;
mkdirSync(new URL("moon-names/", OUT), { recursive: true });
for (const lang of Object.keys(by)) writeFileSync(new URL(`moon-names/${lang}.json`, OUT), JSON.stringify(by[lang]) + "\n");

const whole = {
	"2k_earth_daymap.webp": "earth.webp",
	"2k_earth_nightmap.webp": "earth-night.webp",
	"2k_jupiter.webp": "jupiter.webp",
	"2k_saturn.webp": "saturn.webp",
	"2k_saturn_ring_alpha.png": "saturn-ring.png",
	"2k_uranus.webp": "uranus.webp",
	"2k_neptune.webp": "neptune.webp",
	"2k_pluto.webp": "pluto.webp",
};
for (const [from, to] of Object.entries(whole)) copyFileSync(new URL(from, TEX), new URL(to, OUT));
const { chromium } = createRequire(import.meta.url)("playwright"),
	browser = await chromium.launch({ executablePath: process.env.CHROMIUM }),
	page = await browser.newPage();
for (const [from, to, w] of [
	["2k_earth_clouds.jpg", "earth-clouds.webp", 2048],
	["2k_sun.webp", "sun.webp", 1024],
	["2k_moon.webp", "moon.webp", 1024],
	["2k_mars.webp", "mars.webp", 1024],
	["2k_mercury.webp", "mercury.webp", 1024],
	["2k_venus_atmosphere.webp", "venus.webp", 1024],
]) {
	const url = await page.evaluate(
		async ([b64, w]) => {
			const im = await createImageBitmap(await (await fetch("data:image/*;base64," + b64)).blob()),
				c = new OffscreenCanvas(w, w / 2),
				g = c.getContext("2d");
			g.imageSmoothingQuality = "high";
			g.drawImage(im, 0, 0, w, w / 2);
			return [...new Uint8Array(await (await c.convertToBlob({ type: "image/webp", quality: 0.82 })).arrayBuffer())];
		},
		[readFileSync(new URL(from, TEX)).toString("base64"), w],
	);
	writeFileSync(new URL(to, OUT), Buffer.from(url));
}
await browser.close();
console.log(stars.length, "stars");
