// V3 のシェーダーと道の決まりを、そのまま core/shaders/ へ書き出す（正本は v3/src。ここで手を入れない）。
// node native/tools/export-shaders.mjs [--check]   --check＝書かずに、今の物と同じかだけを見る
import { readFileSync, writeFileSync } from "node:fs";
const src = (f) => import(new URL(`../../v3/src/${f}`, import.meta.url)),
	{ COMMON, GROUND, ROAD, SKY } = await src("shaders.ts"),
	{ BUILDING, GREENS, GREEN, LAND, RIVER, RIVERS, ROADS, WATER, LAKES_TO } = await src("style.ts");
const files = {
	"common.wgsl": COMMON,
	"ground.wgsl": GROUND,
	"road.wgsl": ROAD,
	"sky.wgsl": SKY,
	"style.json": JSON.stringify({ land: LAND, water: WATER, building: BUILDING, river: RIVER, green: GREEN, greens: GREENS, rivers: RIVERS, lakesTo: LAKES_TO, roads: ROADS }, null, "\t") + "\n",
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
