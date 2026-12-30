// シーンの編集の芯：台本を直す・秒の線のつまみ・やり直し
import assert from "node:assert/strict";
import { test } from "node:test";
import { aim, docOf, hashesIn, hashOf, History, isVia, moveOf, planOf, putWord, setMove } from "../pages/scene/doc.ts";
import { TEMPLATES } from "../pages/scene/templates.ts";

test("only a scenes script opens", () => {
	assert.equal(docOf({ type: "FeatureCollection" }), null);
	assert.equal(docOf(null), null);
	assert.deepEqual(docOf({ type: "scenes", scenes: [null, { view: "#1/2/3" }], keep: 1 }).scenes, [{ view: "#1/2/3" }]);
	assert.equal(docOf({ type: "scenes", scenes: [], keep: 1 }).keep, 1, "what the editor does not know stays");
});
test("changing the move keeps the view, and the other way round", () => {
	const r = { title: "a", view: "#9/35/139", travel: 2 };
	for (const m of ["dissolve", "fade", "glide", "view"]) {
		setMove(r, m);
		assert.equal(moveOf(r), m);
		assert.equal(hashOf(r), "#9/35/139");
	}
	assert.deepEqual(r, { title: "a", view: "#9/35/139" });
	setMove(r, "glide");
	aim(r, "#1/2/3");
	assert.equal(r.glide, "#1/2/3");
	const via = { via: "#1/1/1" };
	aim(via, "#2/2/2");
	assert.ok(isVia(via) && via.via === "#2/2/2");
});
test("words by language, or plain", () => {
	const o = {};
	putWord(o, "title", "x", "ja");
	assert.equal(o.title, "x");
	o.title = { ja: "あ", en: "a" };
	putWord(o, "title", "", "en");
	assert.deepEqual(o.title, { ja: "あ" });
	putWord(o, "title", "", "ja");
	assert.ok(!("title" in o));
});
test("views in pasted text", () => {
	assert.deepEqual(
		hashesIn("a https://x.y/#9/35.4/138.7/30t, b #3/1/2 c #title"),
		["#9/35.4/138.7/30t", "#3/1/2"].map((s, i) => (i ? s : `${s},`)),
	);
});
test("a grip put back where it is gives the same seconds", () => {
	const doc = docOf({
			type: "scenes",
			scenes: [
				{ view: "#9/35/139", hold: 2 },
				{ via: "#9/35/139.5", travel: 1.5 },
				{ via: "#9/35/140", travel: 2.5 },
				{ glide: "#9/35/141", travel: 2, hold: 1 },
				{ fade: "#9/36/141", travel: 1, hold: 3 },
				{ fade: "#9/37/141", dissolve: true, travel: 1.2, hold: 3 },
			],
		}),
		plan = planOf(doc, 1600, 900);
	assert.deepEqual(plan.step, [0, 1, 1, 1, 2, 3]);
	const seen = new Set();
	for (const g of plan.grips) {
		const want = doc.scenes[g.row][g.key];
		seen.add(`${g.row}${g.key}`);
		assert.ok(Math.abs(g.value(g.at) - want) < 0.001, `${g.row} ${g.key}: ${g.value(g.at)} for ${want}`);
	}
	assert.equal(seen.size, 9);
	assert.equal(planOf(docOf({ type: "scenes", scenes: [] }), 16, 9), null);
});
test("undo and redo", () => {
	let n = 1;
	const h = new History(() => n);
	h.keep();
	n = 2;
	assert.equal((n = h.step(true)), 1);
	assert.equal((n = h.step(false)), 2);
	assert.equal(h.step(false), null);
});
test("the templates play", () => {
	for (const x of TEMPLATES)
		assert.ok(
			planOf(docOf(x.doc), 1600, 900)?.step.every((k) => k >= 0),
			x.id,
		);
});
