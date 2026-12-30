// 計器の盤：座標・高さの書き方、fps の数え方、直近の記録と折れ線。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { History, Meter, heading, height, place } from "../app/status.ts";

test("方位・座標・高さ", () => {
	assert.deepEqual([-90, 0, 359.7, -0.2, 45.4].map(heading), [270, 0, 0, 0, 45]);
	assert.equal(place(139.767125, 35.681236, 16), "35.68124° N  139.76712° E");
	assert.equal(place(-70.5, -33.25, 8), "33.250° S  70.500° W");
	assert.equal(place(-0.001, -0.001, 3), "0.00° N  0.00° E");
	assert.deepEqual(
		[-12, 1234, 12345, 384400e3, 1.495978707e11].map((m) => height(m, "en")),
		["-12 m", "1,234 m", "12.3 km", "384,400 km", "1.00 au"],
	);
});
test("fps：続けて描いた間だけを数え、止まった後の仕上げの 1 コマで下がらない", () => {
	const m = new Meter();
	let t = 1000;
	const go = (ms, running = true) => {
		t += ms;
		m.frame(t);
		m.next(running);
	};
	go(0);
	for (let i = 0; i < 30; i++) go(1000 / 60);
	assert.ok(Math.abs(m.take() - 60) < 0.01);
	assert.equal(m.take(), null);
	go(1000 / 60, false);
	go(310, false);
	go(30000, false);
	assert.equal(m.take(), null);
	go(0);
	for (let i = 0; i < 4; i++) go(400);
	assert.ok(Math.abs(m.take() - 2.5) < 0.01, "a very slow map is still counted");
});
test("記録：古い物は落ち、値の無い所と測らなかった間で線が切れる", () => {
	const h = new History(10000);
	for (let at = 0; at <= 20000; at += 500) h.add({ at, v: [at === 15000 ? null : at / 1000] });
	assert.equal(h.list[0].at, 10000);
	assert.deepEqual(h.range(0), [10, 20]);
	assert.equal(h.near(12600).at, 12500);
	const d = h.line(0, 20000, 100, 20, 20);
	assert.equal(d.match(/M/g).length, 2);
	assert.ok(d.startsWith("M0.0 10.0") && d.endsWith("L100.0 0.0"), d);
	h.add({ at: 25000, v: [5] });
	assert.ok(h.line(0, 25000, 100, 20, 20).endsWith("M100.0 15.0h0"));
	assert.equal(new History().range(0), null);
	assert.equal(new History().near(1), null);
});
test("文言は全部の言語に在る", () => {
	const ui = JSON.parse(readFileSync(new URL("../public/sky/ui.json", import.meta.url), "utf8"));
	for (const [lang, w] of Object.entries(ui))
		for (const k of [
			"HUD (instruments)",
			"Elevation",
			"Eye altitude",
			"Tilt",
			"Sun altitude",
			"Pointer",
			"Performance",
			"Memory",
			"Loading",
			"Failures",
			"Copy",
			"Copied",
		])
			assert.ok(w[k], `${lang}: ${k}`);
});
