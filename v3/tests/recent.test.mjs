// 検索の履歴：既定は残す・新しい順・同じ場所は 1 つ・残さない事を選ぶと消える・壊れた中身や使えない置き場で止まらない。
import test from "node:test";
import assert from "node:assert/strict";
import { Recent } from "../app/recent.ts";

const store = () => {
		const m = new Map();
		return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
	},
	hit = (title, lon, o = {}) => ({ title, note: "", lon, lat: 35, ...o });
test("何もしなくても、新しい順に 8 件まで、同じ場所は 1 つ。残さない事を選ぶと消え、開き直しても残らない", () => {
	const s = store(),
		r = new Recent(s);
	assert.ok(r.on);
	assert.equal(s.m.size, 0);
	for (const h of [
		hit("A", 1),
		hit("B", 2),
		hit("A", 1.0001, { gsi: true }),
		hit("A", 9),
		hit("月", 0, { body: "moon" }),
		hit("Moon", 0, { body: "moon" }),
	])
		r.add(h);
	assert.deepEqual(
		r.list.map((h) => h.title + h.lon),
		["Moon0", "A9", "A1.0001", "B2"],
	);
	assert.ok(!("gsi" in r.list[2]));
	r.set(true);
	assert.equal(r.list.length, 4);
	for (let i = 20; i < 40; i++) r.add(hit("x", i));
	assert.equal(r.list.length, 8);
	r.set(false);
	assert.deepEqual([...s.m.values()], ['"off"']);
	const again = new Recent(s);
	assert.ok(!again.on);
	again.add(hit("A", 1));
	assert.deepEqual(again.list, []);
	again.set(true);
	assert.equal(s.m.size, 0);
	again.add(hit("A", 1));
	assert.equal(r.list.length, 1);
});
test("壊れた中身・使えない置き場", () => {
	const s = store(),
		r = new Recent(s);
	s.setItem("v3.recent", "{");
	assert.deepEqual(r.list, []);
	s.setItem("v3.recent", JSON.stringify([null, { title: 1 }, hit("A", 1)]));
	assert.equal(r.list.length, 1);
	const no = new Recent({
		getItem() {
			throw new Error("denied");
		},
	});
	assert.ok(!no.usable && !no.on);
	no.set(true);
	no.add(hit("A", 1));
	assert.deepEqual(no.list, []);
});
