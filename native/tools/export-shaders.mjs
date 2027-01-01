// V3 のシェーダーと道の決まりを、そのまま core/shaders/ へ書き出す（正本は v3/src。ここで手を入れない）。
// node native/tools/export-shaders.mjs [--check]   --check＝書かずに、今の物と同じかだけを見る
import { readFileSync, writeFileSync } from "node:fs";
const src = (f) => import(new URL(`../../v3/src/${f}`, import.meta.url)),
	{ COMMON, GROUND, ROAD, SKY } = await src("shaders.ts"),
	{ BUILDING, GREENS, GREEN, LAND, RIVER, RIVERS, ROADS, WATER, LAKES_TO, PLACES, HALO, LABEL_TILT_FADE, BUILDINGS, STREETS, STREET_ORDERS, TUNNEL } = await src("style.ts");
// 地球の地名だけ（月と惑星の名は drape）。色は [r, g, b, 濃さ]
const rgba = (c) => (c[0] === "#" ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c.match(/[\d.]+/g).map(Number)),
	places = Object.fromEntries(Object.entries(PLACES).filter(([, p]) => !p.drape));
const files = {
	"common.wgsl": COMMON,
	"ground.wgsl": GROUND,
	"road.wgsl": ROAD,
	"sky.wgsl": SKY,
	"style.json": JSON.stringify({ land: LAND, water: WATER, building: BUILDING, river: RIVER, green: GREEN, greens: GREENS, rivers: RIVERS, lakesTo: LAKES_TO, places, halo: rgba(HALO), tiltFade: LABEL_TILT_FADE, feet: BUILDINGS.feet, streets: STREETS, streetOrders: STREET_ORDERS, bore: TUNNEL.steep, roads: ROADS }, null, "\t") + "\n",
};
let stale = 0;
for (const [name, text] of Object.entries(files)) {
	const at = new URL(`../core/shaders/${name}`, import.meta.url);
	if (!process.argv.includes("--check")) writeFileSync(at, text);
	else if (readFileSync(at, "utf8") !== text) {
		stale++;
		console.log(`${name} is stale: run node native/tools/export-shaders.mjs`);
	}
}
process.exit(stale ? 1 : 0);
