// 押した建物の札：出どころとライセンス
import assert from "node:assert/strict";
import { pickSummary, shortSource } from "../pick.ts";
const T = { plateau: { name: "PLATEAU", license: "CC BY 4.0" }, osm: { name: "OpenStreetMap", license: "ODbL 1.0" } }, f = (source, sl = "buildings3d", more = {}) => ({ properties: { ground: 3, source, ...more }, layer: { type: "fill-extrusion", "source-layer": sl } });
assert.deepEqual(pickSummary(f("plateau+osm", undefined, { height: 23.4 }), "en", T), { title: "Building \u2066(23 m)\u2069", sub: "", short: "PLATEAU (CC BY 4.0) · OpenStreetMap (ODbL 1.0)", src: ["PLATEAU · CC BY 4.0", "OpenStreetMap · ODbL 1.0"] });
assert.deepEqual(pickSummary(f("plateau", undefined, { height: 243, name: "都庁" }), "local", T), { title: "都庁 \u2066(243 m)\u2069", sub: "", short: "PLATEAU (CC BY 4.0)", src: ["PLATEAU · CC BY 4.0"] });
assert.deepEqual(pickSummary(f("gsi", "bridges3d", { height: 12 }), "en", T), { title: "Bridge", sub: "", short: "GSI Japan", src: ["gsi"] });
assert.equal(shortSource("tokyo-lidar+plateau", { ...T, "tokyo-lidar": { name: "長い正式な名前", license: "CC BY 4.0" } }), "Tokyo point cloud · PLATEAU (CC BY 4.0)", "同じライセンスはまとめる");
assert.deepEqual(pickSummary(f(undefined), "en").src, []); assert.equal(pickSummary(f(undefined), "en").short, ""); assert.deepEqual(pickSummary(f("constructor"), "en", T).src, ["constructor"]);
assert.deepEqual(pickSummary({ properties: { name: "銀座", kind: "suburb", source: "osm" }, layer: { type: "symbol" } }, "local", T), { title: "銀座", sub: "suburb", short: "", src: [] });
assert.equal(pickSummary(f("osm", undefined, { height: 130, structure: "chimney" }), "en", T).title, "Chimney \u2066(130 m)\u2069");
assert.equal(pickSummary(f("osm", undefined, { height: 130, structure: "chimney", name: "都筑工場の煙突" }), "local", T).title, "都筑工場の煙突 \u2066(130 m)\u2069");
{ const s = pickSummary(f("unknown", undefined, { height: 31 }), "en", { ...T, unknown: { name: "出どころを確認中" } }); assert.equal(s.short, ""); assert.deepEqual(s.src, [], "出どころの分からない棟には行を出さない"); }
console.log("✓ 建物の札の高さと出どころ");
