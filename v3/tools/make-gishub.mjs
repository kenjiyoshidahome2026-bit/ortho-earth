// 公開データの目録の頁の台帳 public/pages/gishub/ を、v2 の台帳（apps/gishub-jp）から作る。使い方：node tools/make-gishub.mjs
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
const from = new URL("../../apps/gishub-jp/", import.meta.url),
	to = new URL("../public/pages/gishub/", import.meta.url),
	read = (p) => JSON.parse(readFileSync(new URL(p, from), "utf8")),
	put = (p, v) => writeFileSync(new URL(p, to), gzipSync(JSON.stringify(v), { level: 9 }));
mkdirSync(to, { recursive: true });
// 筆ポリゴンの無い市区町村（v2 の maff/ui.ts の MAFF_NO_DATA）
const none = new Set(
	readFileSync(new URL("maff/ui.ts", from), "utf8")
		.match(/MAFF_NO_DATA = new Set\(\[([\s\S]*?)\]\)/)[1]
		.match(/\d{6}/g),
);
const done = new Map();
for (const e of [...read("moj/geojson.json"), ...read("moj/pbf-manifest.json")]) {
	const [code, city, , , year] = e.name.split("_");
	if (!done.has(code) || e.name > done.get(code)[3]) done.set(code, [code, city, e.target, e.name, year ?? ""]);
}
const moj = [
	...[...done.values()].map(([code, city, target, , year]) => [code, city, target, year]),
	// 変換済みの無い市区町村は、法務省の地図 XML のまま
	...read("moj/manifest.json")
		.filter((e) => !done.has(e.cityCode))
		.map((e) => [e.cityCode, e.title.replace(/（.*$/, ""), e.url, e.filename.match(/-(\d{4})\.zip$/)?.[1] ?? ""]),
].sort((a, b) => (a[0] < b[0] ? -1 : 1));
put("cities.json.gz", {
	moj,
	maff: read("maff/manifest.json")
		.filter((e) => !none.has(e.prefCityCd))
		.map((e) => [e.prefCityCd, e.cityName, e.size ?? 0]),
	estat: read("estat/manifest.json").map((e) => [e.code, e.name, e.size ?? 0]),
	munic: read("munic/manifest.json").map((e) => [e.code, e.city, e.n, e.cad ? 1 : 0]),
});
for (const f of readdirSync(new URL("munic/pref/", from))) put(`${f}.gz`, read(`munic/pref/${f}`));
