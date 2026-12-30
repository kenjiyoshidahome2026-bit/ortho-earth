// 絵をタイルに焼く時の、段と番地の決め方
import test from "node:test";
import assert from "node:assert/strict";
import { levelOf, tilesOf } from "../drop/images.ts";

test("範囲に掛かるタイル：端ちょうどは隣を含めない・日付変更線の向こうへ続く・縦は世界の中だけ", () => {
	assert.deepEqual(tilesOf([0.25, 0.25, 0.5, 0.5], 2), [[1, 1]]);
	assert.deepEqual(tilesOf([0.24, 0.25, 0.51, 0.5], 2), [
		[0, 1],
		[1, 1],
		[2, 1],
	]);
	assert.deepEqual(tilesOf([0.9, 0.4, 1.1, 0.45], 2), [
		[3, 1],
		[4, 1],
	]);
	assert.deepEqual(tilesOf([0, -0.2, 1, 1.2], 0), [[0, 0]]);
});
test("焼く細かさ：元の画素を保ち、長い辺は 4096 まで、枚数は 400 まで", () => {
	const box = [0.5, 0.5, 0.5 + 1 / 1024, 0.5 + 1 / 1024],
		a = levelOf(1000 * 1024, [box]);
	assert.ok(Math.abs((a.S * 2 ** a.z) / 1024 - 1000) < 3);
	assert.ok(a.S >= 256 && a.S <= 512);
	const b = levelOf(20000 * 1024, [box]);
	assert.ok((b.S * 2 ** b.z) / 1024 <= 4100);
	const many = Array.from({ length: 500 }, (_, i) => [i / 512, 0.5, (i + 1) / 512, 0.5 + 1 / 512]),
		c = levelOf(4096 * 512, many);
	assert.equal(c.z, 8); // 隣り合う絵が同じタイルに入る分は、1 枚と数える
	assert.deepEqual(levelOf(100, [[0, 0, 1, 1]]), { z: 0, S: 100 });
});
