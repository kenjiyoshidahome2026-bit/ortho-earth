// 押した建物の札：出どころとライセンス
import assert from "node:assert/strict";
import { pickSummary } from "../pick.ts";
const T = { plateau: { name: "PLATEAU", license: "CC BY 4.0" }, osm: { name: "OpenStreetMap", license: "ODbL 1.0" } }, f = (source, sl = "buildings3d") => ({ properties: { ground: 3, source }, layer: { type: "fill-extrusion", "source-layer": sl } });
assert.deepEqual(pickSummary(f("plateau+osm"), "en", T), { title: "Building", sub: "Building", src: ["PLATEAU · CC BY 4.0", "OpenStreetMap · ODbL 1.0"] });
assert.deepEqual(pickSummary(f("gsi", "bridges3d"), "en", T), { title: "Bridge", sub: "Bridge", src: ["gsi"] });
assert.deepEqual(pickSummary(f(undefined), "en").src, []); assert.deepEqual(pickSummary(f("constructor"), "en", T).src, ["constructor"]);
assert.deepEqual(pickSummary({ properties: { name: "銀座", kind: "suburb", source: "osm" }, layer: { type: "symbol" } }, "local", T), { title: "銀座", sub: "suburb", src: [] });
console.log("✓ 建物の札の出どころ");
