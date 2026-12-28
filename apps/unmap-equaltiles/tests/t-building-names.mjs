// 大きなビルの名前：押した棟の形に点が入る名前だけを引く・言語の順
import assert from "node:assert/strict";
import { findBuildingName, buildingLabel } from "../building-names.ts";
const A = { p: [[139.5, 35.5], [139.9, 35.9]], name: "東京都庁", names: { en: "Tokyo City Hall", fr: "Mairie de Tokyo" } }, B = { p: [[139.2, 35.2]], name: "名だけ" }, T = { local: "ja", buildings: [A, B] };
const tri = (x, y, r) => [[[x - r, y - r], [x + r, y - r], [x, y + r], [x - r, y - r]]];
assert.equal(findBuildingName({ type: "MultiPolygon", coordinates: [tri(139.1, 35.1, .01), tri(139.5, 35.5, .1)] }, T), A);
assert.equal(findBuildingName({ type: "Polygon", coordinates: tri(139.9, 35.9, .1) }, T), A, "分かれた立体も同じ名前");
assert.equal(findBuildingName({ type: "MultiPolygon", coordinates: [tri(139.4, 35.4, .01), tri(139.6, 35.6, .01)] }, T), null, "箱の中でも形の外なら引かない");
assert.equal(findBuildingName({ type: "MultiPolygon", coordinates: [] }, T), null); assert.equal(findBuildingName(null, T), null);
assert.deepEqual(["fr", "de", "ja"].map(l => buildingLabel(A, "en-local", l, "ja")), ["Mairie de Tokyo", "Tokyo City Hall", "東京都庁"]);
assert.equal(buildingLabel(A, "local", "fr", "ja"), "東京都庁"); assert.equal(buildingLabel(B, "en", "de", "ja"), "名だけ");
assert.equal(buildingLabel({ p: [[139, 35]], kind: "chimney" }, "local", "ja", "ja"), null, "煙突は名前が無くてもよい");
console.log("✓ 大きなビルの名前");
