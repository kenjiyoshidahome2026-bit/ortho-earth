// 重ねるデータ：GeoPBF の読み手と、どのタイルを読むか・どこに描くか。fixtures/zones は `geopbf equalsplit --order 10` が書いた物（作り物の区域）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { hpxNeighborsWrap, lonLatToNest } from "equaltiles";
import { readGeoPBF } from "../src/geopbf.ts";
import { homes, items, unfold } from "../src/overlay.ts";
import { tilePoint } from "../src/math.ts";

const base = new URL("./fixtures/zones/", import.meta.url), index = JSON.parse(readFileSync(new URL("index.json", base), "utf8"));
const read = (o, n) => readGeoPBF(new Uint8Array(gunzipSync(readFileSync(new URL(`${o}/${n}.geopbf`, base)))));
const all = index.tiles.flatMap(([o, n]) => read(o, n));

test("GeoPBF：形・属性・件数が読める", () => {
	assert.equal(all.length, index.features);
	for (const [o, n, count] of index.tiles) assert.equal(read(o, n).length, count);
	const by = n => all.find(s => s.props.name === n), big = by("big"), line = by("line"), point = by("point");
	assert.deepEqual([big.type, big.parts.length, big.parts[0].length, big.props.area], [2, 2, 8, 1]);   // 輪は閉じる点を持たない・穴も部品
	assert.deepEqual([...line.parts[0]], [139.76, 35.7, 139.775, 35.7]); assert.equal(line.type, 1);
	assert.deepEqual([point.type, ...point.parts[0]], [0, 139.767, 35.705]);
	assert.throws(() => readGeoPBF(new Uint8Array([42, 200, 1, 50])), /cut short/);
});
test("読むタイル：自分の祖先とその隣・細かい段は子とその周り", () => {
	const n = lonLatToNest(139.767, 35.681, 14), up = Math.floor(n / 4 ** 4);
	assert.deepEqual(new Set(homes(14, n, 10)), new Set([up, ...hpxNeighborsWrap(10, up)]));
	const fine = homes(8, 81228, 10); assert.equal(fine.length, 36); for (let i = 0; i < 16; i++) assert.ok(fine.includes(81228 * 16 + i));
	for (let f = 0; f < 12; f++) assert.ok(homes(0, f, 0).every(k => k >= 0 && k < 12));
});
test("色：属性の値で決まり、後ろに書いた値が上", () => {
	const s = [{ type: 0, parts: [new Float64Array([139, 35])], props: { a: 2 } }, { type: 0, parts: [new Float64Array([139, 35])], props: { a: 1 } }, { type: 0, parts: [new Float64Array([139, 35])], props: {} }];
	assert.deepEqual(items(s, { by: "a", colors: { 1: "yellow", 2: "red" }, color: null }).map(i => [i.color, i.rank]), [["red", 1], ["yellow", 0], [null, -1]]);
});
test("基底の面の境をまたぐ所も、タイルの中の位置が続く", () => {
	const big = items(all.filter(s => s.props.name === "big"), {})[0]; assert.equal(big.xy, null); assert.ok(big.ll[0].length > 300, "long sides are cut");
	// 縁のすぐ外の点（隣の面）が、縁の外へまっすぐ延びた所に来る
	for (const order of [6, 10, 14]) for (const lon of [90.0001, 89.9999]) {
		const npix = lonLatToNest(lon, 45, order), at = tilePoint(order, npix), z = unfold(order, npix);
		for (const [u, v] of [[0.5, 0.5], [0.1, 0.9], [0, 0.3], [0.7, 1]]) { const p = z(...at(u, v)); assert.ok(Math.hypot(p[0] - u, p[1] - v) < 1e-3, `${order} ${lon}: ${p} is not ${u},${v}`); }
		const side = 58 / 2 ** order, c = at(0.5, 0.5), q = z(c[0] + (lon > 90 ? -side : side) * 0.8, 45); assert.ok(q.every(Number.isFinite) && Math.hypot(q[0] - 0.5, q[1] - 0.5) < 3, `${order} ${lon}: ${q}`);
	}
});
