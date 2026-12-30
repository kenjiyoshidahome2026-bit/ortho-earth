// 地形の物理量の直しと検札（node tests/t-terrain-fix.mjs）
import assert from "node:assert"; import { readFileSync } from "node:fs";
import { fixTerrains, oddTerrain } from "../build/terrain-fix.js";
const fix = JSON.parse(readFileSync(new URL("../seed/terrains-fix.json", import.meta.url), "utf8"));
const wrong = [
	{ qid: "Q3503", category: "river", basin: 401450000, discharge: 41800 }, { qid: "Q26271", category: "river", basin: 365000, discharge: 8.4 },
	{ qid: "Q1139679", category: "river", basin: 106000, discharge: 6.5 },
];
for (const t of wrong) assert.ok(oddTerrain(t), `検札に掛かる: ${t.qid}`);
for (const t of fixTerrains(structuredClone(wrong), fix)) assert.equal(oddTerrain(t), null, t.qid);
assert.equal(fixTerrains(structuredClone(wrong), fix)[2].discharge, undefined);
for (const t of [{ basin: 7050000, discharge: 209000 }, { basin: 471900, discharge: 85 }, { basin: 297547, discharge: 82 }, { basin: 2381635 }]) assert.equal(oddTerrain(t), null);
assert.equal(fixTerrains([{ qid: "Q81150", basin: 700000 }], fix)[0].basin, 70000);
for (const [q, v] of Object.entries(fix)) if (q !== "_doc") assert.ok(v.why, `出典: ${q}`);
console.log("ok terrain-fix");
