// 型を外した所（any・as unknown as）が増えないように、フォルダごとの上限を見る。
// 今在るのは、外の形式（glTF・3D Tiles・I3S・NetCDF・three.js）を読む入口。減らしたら、ここの数も下げる。増やす時は、理由を添えて上げる
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";

const LIMIT = { src: 16, app: 3, drop: 79, kit: 0, data: 23, edit: 2, japan: 2, maplibre: 2, cesium: 1, save: 1 };
const loose = /: any\b|<any>|as any\b|any\[\]|as unknown as/g;

test("places without types do not grow", () => {
	for (const [dir, limit] of Object.entries(LIMIT)) {
		const at = new URL(`../${dir}/`, import.meta.url);
		let n = 0;
		for (const f of readdirSync(at)) if (f.endsWith(".ts")) n += readFileSync(new URL(f, at), "utf8").match(loose)?.length ?? 0;
		assert.ok(n <= limit, `${dir}/: ${n} places without types, the limit is ${limit}`);
	}
});
