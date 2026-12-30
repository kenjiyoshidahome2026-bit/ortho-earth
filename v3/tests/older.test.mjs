// WebGPU の無い端末を送る、V2 の同じ所の URL。
import test from "node:test";
import assert from "node:assert/strict";
import { olderURL } from "../kit/older.ts";
const V2 = "https://www.ortho-earth.com/";

test("地図は、見ている所のまま V2 へ", () => {
	assert.equal(olderURL("", "", ""), V2 + "globe/");
	assert.equal(olderURL("", "", "#4/48/2/t=2026-12-28T03:00Z"), V2 + "globe/#4/48/2");
	assert.equal(olderURL("", "?lang=de", "#16/35.68/139.77/60t/30r"), V2 + "japan/?lang=de#16/35.68/139.77/60t/30r");
	assert.equal(olderURL("", "", "#moon/5.9/0/0"), V2 + "moon/");
	assert.equal(olderURL("", "", "#saturn/5/0/0"), V2 + "solar/");
});
test("頁は、V2 の同じ頁へ", () => {
	assert.equal(olderURL("city", "?city=kyoto", ""), V2 + "kyoto/");
	assert.equal(olderURL("city", "?city=../x", ""), V2 + "yokohama/");
	assert.equal(olderURL("parks", "?in=us", ""), V2 + "globe/parks");
	assert.equal(olderURL("terrain", "", ""), V2 + "globe/physical");
	assert.equal(olderURL("quakes", "", "#5/1/2"), V2 + "globe/quakes/");
	assert.equal(olderURL("pointcloud", "", ""), null);
});
