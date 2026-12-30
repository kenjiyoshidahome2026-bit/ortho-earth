// 黙って諦めた読み込みの数え方（src/missed.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { add, fresh, missed, missing } from "../src/missed.ts";

test("a dropped read is counted, keeps its reason, and gives the stand-in value", async () => {
	assert.deepEqual(missing(), { count: 0, last: "" });
	assert.equal(await Promise.reject(new Error("503")).catch(missed(null, "dem")), null);
	assert.equal(await Promise.reject("gone").catch(missed(7)), 7);
	assert.deepEqual(missing(), { count: 2, last: "gone" });
});
test("a worker hands over only what is new, and the page adds it up", () => {
	assert.deepEqual(fresh(), { count: 2, last: "gone" });
	assert.equal(fresh(), undefined);
	missed(null, "coast")(new Error("404"));
	assert.deepEqual(fresh(), { count: 1, last: "coast: 404" });
	add({ count: 3, last: "dem: 503" });
	assert.deepEqual(missing(), { count: 6, last: "dem: 503" });
});
