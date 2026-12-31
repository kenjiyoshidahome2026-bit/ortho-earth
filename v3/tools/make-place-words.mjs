// 言語ごとの地名の表（wikidata の番号 → 名前）を作る：<出す先>/<言語>.json。src/tongue.ts の決まりだけでは出ない名前しか入れない。
// 材料は OSM の点（地名と駅）で、© OpenStreetMap contributors・ODbL。
// 使い方：osmium cat places-all.osm.pbf -f opl | node tools/make-place-words.mjs <出す先のフォルダ>
// できた物は R2 の GIS/hpx/jtrial/world/places/words/ に置く（Sources.words）。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { gzipSync } from "node:zlib";
import { readable, say } from "../src/tongue.ts";
import { WORDED } from "../src/words.ts";

const OUT = process.argv[2];
if (!OUT) throw new Error("usage: osmium cat <file.osm.pbf> -f opl | node tools/make-place-words.mjs <out>");
/** 地名の束に入る種類（packages/ortho-core/scripts/bake-healpix-osm.mjs の PLACE と駅）。同じ番号が 2 つ在れば、先の種類の名前を使う */
const KINDS = ["city", "town", "village", "suburb", "quarter", "neighbourhood", "hamlet", "station"];
const plain = (s) => s.replace(/%([0-9a-f]+)%/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
const tables = new Map([...WORDED].map((l) => [l, new Map()]));
let n = 0;
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
	const at = line.indexOf(" T");
	if (line[0] !== "n" || at < 0) continue;
	const t = Object.fromEntries(
		line
			.slice(at + 2)
			.split(" ", 1)[0]
			.split(",")
			.map((kv) => kv.split("=").map(plain)),
	);
	const train = t.railway === "station" || (t.public_transport === "station" && t.railway),
		rank = KINDS.indexOf(KINDS.includes(t.place) && t.place !== "station" ? t.place : train ? "station" : "");
	if (rank < 0 || !t.name || !/^Q\d+$/.test(t.wikidata ?? "")) continue;
	n++;
	const bare = { name: t.name, "name:en": t["name:en"] };
	for (const [lang, table] of tables) {
		const own = t["name:" + lang]?.split(";")[0].trim();
		// その言語で読めない字の名前は、英語より良くならない
		if (!own || own === say(bare, lang) || !readable(own, lang)) continue;
		if (rank < (table.get(t.wikidata)?.[0] ?? Infinity)) table.set(t.wikidata, [rank, own]);
	}
}
mkdirSync(OUT, { recursive: true });
let all = 0;
for (const [lang, table] of tables) {
	const rows = [...table].sort(([a], [b]) => a.slice(1) - b.slice(1)).map(([q, [, own]]) => [q, own]),
		text = JSON.stringify(Object.fromEntries(rows)),
		gz = gzipSync(text, { level: 9 }).length;
	writeFileSync(join(OUT, `${lang}.json`), text);
	all += gz;
	console.log(lang, rows.length, `${(text.length / 1e3).toFixed(0)}k chars`, `gzip ${(gz / 1e3).toFixed(0)} KB`);
}
console.log(`${n} places with a number, gzip ${(all / 1e6).toFixed(2)} MB in all`);
