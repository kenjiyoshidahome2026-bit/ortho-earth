// 温泉の頁（pages/onsen）が読む物を v2（apps/onsen）から作る。使い方：node tools/make-onsen.mjs
//   public/pages/onsen.json＝言葉の表・onsen-modern.svg／onsen-edo.svg＝温泉番付（data-r＝「県:台帳の名」・name＝番付の位）
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { 温泉番付, 番付の比定 } from "../../apps/onsen/onsen-banzuke.ts";
const at = (u) => new URL(u, import.meta.url),
	read = (u) => JSON.parse(readFileSync(at(u), "utf8")),
	parks = read("../public/pages/parks.json"),
	terrain = read("../public/pages/terrain.json"),
	dir = "../../apps/onsen/i18n/lang/onsen/",
	words = {};
for (const f of readdirSync(at(dir))) {
	const l = f.slice(0, -5);
	words[l] = read(dir + f);
	for (const k of ["Loading…", "Failed to load", "Close", "Open in a new tab", "Name", "Sort", "All", "Overlays", "Layers"])
		words[l][k] ??= terrain[l]?.[k] ?? parks[l]?.[k];
	words[l].None ??= read(`../../packages/globe/src/i18n/lang/${l}.json`).None;
	const none = Object.keys(words[l]).filter((k) => !words[l][k]);
	if (none.length) console.warn(l, "no word for", none.join(" / "));
}
/** <style> を、残らず外す */
function bare(svg) {
	for (let was = ""; was !== svg;) {
		was = svg;
		svg = svg.replace(/<style[\s\S]*?<\/style>\s*/g, "");
	}
	return svg;
}
writeFileSync(at("../public/pages/onsen.json"), JSON.stringify(words));
for (const [file, era, svg] of [
	["onsen-modern", "現代", 温泉番付()],
	["onsen-edo", "江戸", readFileSync(at("../../apps/onsen/public/onsen-banzuke-edo.svg"), "utf8")],
])
	writeFileSync(
		at(`../public/pages/${file}.svg`),
		bare(svg).replace(/class="hover" name="([^"]*)"/g, (_, n) => {
			const r = 番付の比定(era, n);
			return `class="spa" data-n="${n}"${r ? ` data-r="${r}"` : ""}`;
		}),
	);
