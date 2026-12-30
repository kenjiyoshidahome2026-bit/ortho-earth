// 場所を探す：揃え方・座標・世界の索引・地理院の答え・混ぜ方・範囲への寄り方。索引は v2 の検定の試料を借りる。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Finder, coordinates, fit, japan, merge, plain, planets, world } from "../app/find.ts";
import { metersPerPixel } from "../src/camera.ts";

const read = (n) => JSON.parse(readFileSync(new URL(`../../packages/globe/tests/fixtures/worldsearch/${n}.json`, import.meta.url), "utf8"));
const g = (title, lon, lat, addressCode = "") => ({ properties: { title, addressCode }, geometry: { coordinates: [lon, lat] } });

test("アクセント・大文字・かなの違いを無視する", () => {
	assert.equal(plain("São  Tomé"), "sao tome");
	assert.equal(plain("Ｐａｒｉｓ"), "paris");
	assert.equal(plain("ぱり"), "パリ");
	assert.equal(plain("Mount Fuji"), "mt fuji");
	assert.notEqual(plain("ぱり"), plain("はり"));
});
test("座標は 緯度, 経度 の順", () => {
	const h = coordinates("35.68, 139.76");
	assert.deepEqual([h.lat, h.lon], [35.68, 139.76]);
	const s = coordinates("33.9S 151.2E");
	assert.deepEqual([s.lat, s.lon], [-33.9, 151.2]);
	for (const q of ["139.76, 35.68", "東京", "12", "1-2-3"]) assert.equal(coordinates(q), null, q);
});
test("世界の索引：英語でも日本語でも同じ所・国は範囲・同じ段は重い順", () => {
	const f = world(read("base"), read("ja")),
		at = (q) => f(q)[0];
	for (const q of ["Paris", "パリ", "ぱり"]) {
		const h = at(q);
		assert.equal(h.title, "パリ");
		assert.ok(h.exact);
		assert.ok(Math.hypot(h.lon - 2.35, h.lat - 48.86) < 0.1);
	}
	assert.equal(at("Mount Fuji").title, "富士山");
	assert.equal(at("Mount Fuji").pitch, 55);
	const jp = at("日本");
	assert.ok(jp.box && jp.box[0] < 130 && jp.box[2] > 140, `${jp.box}`);
	assert.equal(f("Springfield").length, 5);
	assert.ok(!f("Pari")[0].exact);
	assert.deepEqual(f("  "), []);
	assert.equal(world(read("base"), null)("tokyo")[0].title, "Tokyo");
});
test("地理院の答え：近い同名は 1 つ・遠い同名には県名・山そのものと市が先", () => {
	const h = japan("渋谷", [
		g("福島県猪苗代町渋谷", 140, 37.5, "07408"),
		g("渋谷", 140.1, 38, "06201"),
		g("渋谷", 137, 35, "23211"),
		g("東京都渋谷区", 139.7, 35.66, "13113"),
	]);
	assert.deepEqual(
		h.map((x) => [x.title, x.note]),
		[
			["東京都渋谷区", ""],
			["渋谷", "山形県"],
			["渋谷", "愛知県"],
			["福島県猪苗代町渋谷", ""],
		],
	);
	assert.equal(h[0].zoom, 13);
	const f = japan("富士山", [g("富士山", 141, 39, "03201"), g("富士山", 138.727, 35.36), g("富士山", 138.73, 35.361)]);
	assert.equal(f.length, 2);
	assert.ok(f[0].exact && f[0].pitch === 55 && Math.abs(f[0].lon - 138.7285) < 1e-6);
});
test("混ぜ方：ぴったりが先・同じ場所は 1 つ・後ろの組にも席", () => {
	const h = (title, lon, exact, gsi) => ({ title, note: "", lon, lat: 0, exact, gsi });
	assert.deepEqual(
		merge([
			Array.from({ length: 8 }, (_, i) => h("甲" + i, i, false, true)),
			[h("乙", 50, true), h("甲0", 0.1, false), h("丙", 60, false)],
		]).map((x) => x.title),
		["乙", "甲0", "甲1", "甲2", "甲3", "甲4", "甲5", "甲6", "丙"],
	);
});
test("範囲は画面に収まる。日付変更線をまたいでもよい", () => {
	const v = fit([136, 34, 140, 37], 1000, 700);
	assert.ok((3 * 111000) / metersPerPixel(v.zoom) <= 621);
	assert.ok(v.zoom > 5 && v.zoom < 9);
	const f = fit([177, -19, 182, -12], 1000, 700);
	assert.ok(Math.abs(f.lon - 179.5) < 1e-9);
	assert.ok(fit([-180, -60, 180, 80], 400, 700).zoom >= 1.5);
});
test("月と惑星の地名：日本語でも英語でも・同じ名前はどの星かが分かる・居る星が先", () => {
	const sky = (n) => JSON.parse(readFileSync(new URL(`../public/sky/${n}.json`, import.meta.url), "utf8")),
		f = planets(
			["moon", "mercury", "venus", "mars"].map((body) => ({
				body,
				name: body,
				list: sky(body + "-names"),
				words: sky(body + "-names/ja"),
			})),
		);
	for (const q of ["オリンポス山", "olympus mons", "おりんぽす"]) {
		const h = f(q)[0];
		assert.equal(h.title, "オリンポス山");
		assert.equal(h.body, "mars");
		assert.ok(Math.abs(h.lon + 133.8) < 0.1 && h.zoom > 1.5 && h.zoom < 6);
	}
	assert.equal(f("静かの海")[0].body, "moon");
	assert.equal(f("カロリス")[0].body, "mercury");
	assert.equal(f("マクスウェル山")[0].note, "venus");
	const twice = f("コペルニクス", "mars");
	assert.deepEqual(
		twice.slice(0, 2).map((h) => h.body),
		["mars", "moon"],
	);
	assert.equal(f("コペルニクス", "moon")[0].body, "moon");
	assert.deepEqual(f(" "), []);
	assert.equal(merge([[], f("ゲール")])[0].title, "ゲール");
});
