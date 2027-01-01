// 台本と原稿の検定：カメラの道・秒の並び・どの言語にも全部の行が在ること。
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { between, ease, pose, viewOf } from "../lib/camera.mjs";
import { plan, srt, tempo, vtt } from "../lib/plan.mjs";

const root = new URL("../", import.meta.url),
	films = readdirSync(root).filter((d) => existsSync(new URL(`${d}/shots.mjs`, root)));

test("the camera starts and ends on its keys, and moves by the same factor while it zooms", () => {
	for (const soft of [0, 0.1, 0.35, 0.5]) {
		assert.equal(ease(0, soft), 0);
		assert.ok(Math.abs(ease(1, soft) - 1) < 1e-12);
		for (let t = 0; t < 1; t += 0.01) assert.ok(ease(t + 0.01, soft) >= ease(t, soft));
	}
	const a = viewOf("2/10/179"),
		b = viewOf("16/35.6586/-179/62t/25r");
	assert.deepEqual(viewOf("16/35.6586/-179/62t/25r"), { zoom: 16, lat: 35.6586, lon: -179, pitch: 62, bearing: 25 });
	const end = between(a, b, 1);
	assert.ok(Math.abs(end.lon + 179) < 1e-9 && Math.abs(end.lat - b.lat) < 1e-9);
	// 1 段寄るごとに、残りの道のりが半分になる
	const left = (t) => b.lat - between(a, b, t).lat;
	assert.ok(Math.abs(left(1 / 14) / left(0) - 0.5) < 0.001);
	const keys = [
		{ at: 0, view: "2/0/0", time: "2027-01-01T00:00:00Z" },
		{ at: 10, view: "4/0/0", time: "2027-01-01T01:00:00Z" },
	];
	assert.equal(pose(keys, 5).time, Date.parse("2027-01-01T00:30:00Z"));
	assert.equal(pose(keys, 99).view.zoom, 4);
});

test("captions become SubRip and WebVTT", () => {
	const l = [{ at: 61.25, until: 63, text: "a\nb" }];
	assert.equal(srt(l), "1\n00:01:01,250 --> 00:01:03,000\na\nb\n");
	assert.equal(vtt(l), "WEBVTT\n\n00:01:01.250 --> 00:01:03.000\na\nb\n");
});

test("a voice that is a little long is sped up, and one that is too long is refused", () => {
	assert.equal(tempo(4, 5), 1);
	assert.equal(tempo(5.5, 5), 1.1);
	assert.equal(tempo(7, 5), null);
});

for (const film of films) {
	const script = (await import(`../${film}/shots.mjs`)).default,
		told = script.words ?? film;
	test(`${film}: every language has every line, and lines do not overlap`, () => {
		const ids = script.shots.map((s) => s.id);
		assert.equal(new Set(ids).size, ids.length);
		for (const s of script.shots)
			if (s.keys) for (const k of s.keys) assert.ok(Object.values(viewOf(k.view)).every(Number.isFinite), `${s.id} ${k.view}`);
		for (const f of readdirSync(new URL(`${told}/words/`, root))) {
			const p = plan(script, JSON.parse(readFileSync(new URL(`${told}/words/${f}`, root), "utf8")));
			assert.deepEqual(p.missing, [], f);
			for (const list of [p.lines, p.heads])
				list.forEach((l, i) => {
					assert.ok(l.until > l.at && l.until <= p.secs, `${f} ${l.id}`);
					if (i) assert.ok(l.at >= list[i - 1].until, `${f}: ${l.id} starts before ${list[i - 1].id} ends`);
				});
		}
	});
}
test("the promo videos are 3 minutes and 30 seconds long", async () => {
	for (const [film, secs] of [
		["promo", 180],
		["promo-short", 30],
		["promo-tall", 30],
	])
		assert.equal(
			(await import(`../${film}/shots.mjs`)).default.shots.reduce((a, s) => a + s.secs, 0),
			secs,
		);
});
