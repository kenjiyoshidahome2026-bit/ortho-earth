// V3 のシェーダーと道の決まりを、そのまま core/shaders/ へ書き出す（正本は v3/src。ここで手を入れない）。
// node native/tools/export-shaders.mjs [--check]   --check＝書かずに、今の物と同じかだけを見る
import { readFileSync, writeFileSync } from "node:fs";
const src = (f) => import(new URL(`../../v3/src/${f}`, import.meta.url)),
	{ BUILDING: HOUSE, COMMON, GROUND, GROUND_SHADOW, ROAD, SKY } = await src("shaders.ts"),
	{ BUILDING, GREENS, GREEN, LAND, RIVER, RIVERS, ROADS, WATER, LAKES_TO, PLACES, HALO, LABEL_TILT_FADE, BUILDINGS, STREETS, STREET_ORDERS, TUNNEL, SHADOW, NIGHT, WINDOWS } = await src("style.ts");
// 地球の地名だけ（月と惑星の名は drape）。色は [r, g, b, 濃さ]
const rgba = (c) => (c[0] === "#" ? [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) : c.match(/[\d.]+/g).map(Number)),
	places = Object.fromEntries(Object.entries(PLACES).filter(([, p]) => !p.drape));
// 影の絵を読む所（山の影は、まだ使わない）と、窓明かり。Web 版のシェーダーから切り出す
const cut = (s, a, b) => {
	const i = s.indexOf(a),
		j = s.indexOf(b, i);
	if (i < 0 || j < 0) throw new Error(`"${a}" is not in the shader any more`);
	return s.slice(i, j);
};
const files = {
	"lit.wgsl": cut(GROUND_SHADOW, "@group(0) @binding(4)", "@group(0) @binding(7)") + cut(GROUND_SHADOW, "fn lit(", "struct V").replace("var s = ridge(p, dot(n, n) > 0.0);", "var s = 1.0;"),
	"shadow.wgsl": GROUND_SHADOW.slice(GROUND_SHADOW.indexOf("struct V")),
	"windows.wgsl": cut(HOUSE, "fn dice(", "@vertex"),
	"common.wgsl": COMMON,
	"ground.wgsl": GROUND,
	"road.wgsl": ROAD,
	"sky.wgsl": SKY,
	"style.json": JSON.stringify({ land: LAND, water: WATER, building: BUILDING, river: RIVER, green: GREEN, greens: GREENS, rivers: RIVERS, lakesTo: LAKES_TO, places, halo: rgba(HALO), tiltFade: LABEL_TILT_FADE, feet: BUILDINGS.feet, streets: STREETS, streetOrders: STREET_ORDERS, bore: TUNNEL.steep, shadow: SHADOW, night: { words: NIGHT.words, text: rgba(NIGHT.text), halo: rgba(NIGHT.halo), lamps: NIGHT.lamps }, windows: WINDOWS, roads: ROADS }, null, "\t") + "\n",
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
// 引いた地球の街の灯も、Web 版と同じ絵
const lamps = new URL("../core/shaders/lamps.webp", import.meta.url),
	night = readFileSync(new URL("../../v3/public/sky/earth-night.webp", import.meta.url));
if (!process.argv.includes("--check")) writeFileSync(lamps, night);
else if (!night.equals(readFileSync(lamps))) {
	stale++;
	console.log("lamps.webp is stale: run node native/tools/export-shaders.mjs");
}
process.exit(stale ? 1 : 0);
