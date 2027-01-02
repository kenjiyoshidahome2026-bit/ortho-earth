import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { captionOf, clockOf, readScript, readTour, reel, say } from "../drop/scenes.ts";
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} is not ${b}`),
	sample = (n) => JSON.parse(readFileSync(new URL(`../../apps/japan-map/demo/samples/${n}.scenes`, import.meta.url)));

test("v2's sample scripts", () => {
	const s = readScript(sample("tokyo-landmarks"));
	assert.equal(s.steps.length, 5);
	assert.deepEqual(
		s.steps.map((q) => q.how),
		["cut", "fly", "fly", "fly", "fly"],
	);
	assert.equal(captionOf(s.steps[0], "ja"), "東京駅");
	assert.equal(captionOf(s.steps[0], "en"), "Tokyo Station");
	assert.ok(s.wait);
	const r = reel(s, 1200, 800),
		a = r.at(0);
	near(a.view.lat, 35.68209);
	assert.equal(a.view.pitch, 75);
	assert.ok(a.words);
	r.marks.forEach((m, i) => {
		const v = r.at(m.land).view;
		near(v.lon, s.steps[i].to.lon, 1e-5);
		near(v.zoom, s.steps[i].to.zoom, 1e-6);
	});
	assert.equal(r.marks.at(-1).to - r.marks.at(-1).land, 5);
	assert.ok(!r.at((r.marks[1].from + r.marks[1].land) / 2).words);
	const d = readScript(sample("sumida-dolly"));
	assert.equal(d.steps.length, 2);
	assert.equal(d.steps[1].path.length, 5);
	const w = reel(d, 1200, 800);
	near(w.marks[1].land - w.marks[1].from, 24);
	assert.ok(w.at(10).words);
	let last = w.at(0).view;
	for (let t = 0; t <= w.secs; t += 0.05) {
		const v = w.at(t).view;
		assert.ok(Math.hypot(v.lon - last.lon, v.lat - last.lat) < 6e-4, `a jump at ${t}`);
		last = v;
	}
	for (const { to } of d.steps[1].path)
		assert.ok(
			Array.from({ length: 2600 }, (_, i) => w.at(i / 100).view).some((v) => Math.hypot(v.lon - to.lon, v.lat - to.lat) < 1e-4),
			"passes every point",
		);
});
test("fade, dissolve, slides, the moving hold, phones and the clock", () => {
	const row = (o, i = 0) => ({ view: `#15/35/${139 + i}/60t`, hold: 2, ...o }),
		s = readScript({
			date: "2026-06-01",
			mobile: -1,
			light: true,
			scenes: [
				{ via: "#3/0/0" },
				row({ time: "09:00", orbit: 90, push: 1 }),
				{ view: undefined, fade: "#15/35/140", travel: 1, time: "18:00" },
				{ fade: "#15/35/141", dissolve: true },
				{ slide: "Hello" },
				row({ slide: "https://a.example/x.png" }, 3),
				{},
				null,
				{ via: "#4/1/1" },
			],
		});
	assert.deepEqual(
		s.steps.map((q) => q.how),
		["cut", "fade", "dissolve", "cut", "fly"],
	);
	const r = reel(s, 1200, 800),
		m = r.marks;
	near(r.at(2 - 1e-9).view.bearing, 90, 1e-3);
	near(r.at(2 - 1e-9).view.zoom, 16, 1e-3);
	assert.equal(r.at(m[1].from + 1.1).cover, 1);
	near(r.at(m[1].from).view.lon, 139);
	near(r.at(m[1].land).view.lon, 140);
	near(r.at(m[1].from).time, Date.parse("2026-06-01T00:00:00Z"));
	near(r.at(m[1].land).time, Date.parse("2026-06-01T09:00:00Z"));
	near(m[2].land - m[2].from, 1.5);
	assert.ok(r.at(m[3].land + 1).slide);
	near(r.at(m[3].land + 1).view.lon, 141);
	assert.ok(!r.at(m[4].land + 1).slide);
	assert.ok(r.at(m[4].land + 3).slide);
	assert.ok(!r.at(m[4].to - 0.1).slide);
	near(reel(s, 400, 800).at(0).view.zoom, 14);
	assert.equal(readScript({ scenes: [{ title: "x" }] }), null);
	assert.equal(say({ en: "a", fr: "b" }, "ja"), "a");
	assert.equal(clockOf("2026-06-01T10:00+09:00", undefined, 0), Date.parse("2026-06-01T01:00Z"));
	assert.equal(clockOf("2026-06-01", undefined, 9), Date.parse("2026-06-01T03:00Z"));
	assert.equal(clockOf("noon", undefined, 9), null);
});
test("a KML tour", () => {
	const at = (lon, lat, more = "") =>
			`<LookAt><longitude>${lon}</longitude><latitude>${lat}</latitude><range>800</range><tilt>60</tilt><heading>90</heading>${more}</LookAt>`,
		fly = (secs, mode, v) =>
			`<gx:FlyTo><gx:duration>${secs}</gx:duration>${mode ? `<gx:flyToMode>${mode}</gx:flyToMode>` : ""}${v}</gx:FlyTo>`,
		wait = (s) => `<gx:Wait><gx:duration>${s}</gx:duration></gx:Wait>`;
	const kml = `<kml xmlns:gx="x"><Document><!-- <gx:Tour> --><gx:Tour><name>港 &amp; 街</name><gx:Playlist>${fly(5, "", at(139.64, 35.45))}${wait(2)}${fly(4, "smooth", at(139.65, 35.45))}${fly(3, "smooth", at(139.66, 35.46))}${wait(1.5)}${fly(6, "", "<Camera><longitude>139.7</longitude><latitude>35.6</latitude><altitude>1000</altitude><heading>0</heading><tilt>45</tilt></Camera>")}${fly(2, "smooth", at(139.71, 35.61))}</gx:Playlist></gx:Tour></Document></kml>`;
	const s = readTour(kml);
	assert.equal(s.title, "港 & 街");
	assert.deepEqual(
		s.steps.map((q) => [q.how, q.hold]),
		[
			["cut", 2],
			["path", 1.5],
			["fly", 0],
			["glide", 0],
		],
	);
	const r = reel(s, 1000, 800);
	near(r.marks[1].land - r.marks[1].from, 7);
	near(r.marks[3].land - r.marks[3].from, 2);
	near((s.steps[2].to.lat - 35.6) * 111195, 1000, 5);
	// 800 m 離れて見る＝目から注視点までが 800 m
	const { zoom } = r.at(0).view;
	near((((2 * Math.PI * 6378137) / 256 / 2 ** zoom) * 400) / Math.tan((25 * Math.PI) / 180), 800, 1);
	assert.equal(readTour("<kml><Placemark/></kml>"), null);
	assert.equal(readTour(kml.replace(/gx:/g, "")).steps.length, 4);
});

test("the balloons a KML tour opens are its captions", () => {
	const fly = (lon, mode = "bounce") =>
			`<gx:FlyTo><gx:duration>1</gx:duration><gx:flyToMode>${mode}</gx:flyToMode><LookAt><longitude>${lon}</longitude><latitude>35</latitude><range>800</range></LookAt></gx:FlyTo>`,
		show = (id, on) =>
			`<gx:AnimatedUpdate><Update><targetHref/><Change><Placemark targetId="${id}"><gx:balloonVisibility>${on}</gx:balloonVisibility></Placemark></Change></Update></gx:AnimatedUpdate>`,
		pin = (id, more) => `<Placemark id="${id}">${more}<Point><coordinates>139,35</coordinates></Point></Placemark>`,
		tour = (list) =>
			readTour(
				`<kml xmlns:gx="x"><Document><gx:Tour><gx:Playlist>${list}</gx:Playlist></gx:Tour>${pin("a", "<name>港 &amp; 街</name><Snippet>日本</Snippet><description>no</description>")}${pin("b", "<name>B</name><description>one\ntwo</description>")}${pin("c", "<name>C</name><description><![CDATA[<b>html</b>]]></description>")}</Document></kml>`,
			).steps.map((q) => [q.how, captionOf(q, "ja"), q.sub ?? ""]);
	// 着いてから開き、回る間も出し、閉じてから次へ飛ぶ
	assert.deepEqual(
		tour(
			fly(139) +
				show("a", 1) +
				fly(139, "smooth") +
				fly(139.1, "smooth") +
				show("a", 0) +
				fly(140) +
				show("b", 1) +
				show("b", 0) +
				fly(141) +
				show("c", 1),
		),
		[
			["cut", "港 & 街", "日本"],
			["path", "港 & 街", "日本"],
			["fly", "B", "one"],
			["fly", "C", ""],
		],
	);
	// 閉じ忘れは次の所まで続く。先に開いた物、知らない id、吹き出しの他の書き換え
	assert.deepEqual(
		tour(show("a", 1) + fly(139) + fly(140) + show("x", 1) + fly(141) + show("x", 0) + fly(142)).map((q) => q[1]),
		["港 & 街", "", "", ""],
	);
	assert.deepEqual(
		tour(
			fly(139) +
				`<gx:AnimatedUpdate><Update><Change><Placemark targetId="a"><name>z</name></Placemark></Change></Update></gx:AnimatedUpdate>`,
		),
		[["cut", "", ""]],
	);
});

test("the time of a KML tour's views moves the sun", () => {
	const fly = (lon, when, mode = "bounce") =>
		`<gx:FlyTo><gx:duration>1</gx:duration><gx:flyToMode>${mode}</gx:flyToMode><LookAt>${when ? `<gx:TimeStamp><when>${when}</when></gx:TimeStamp>` : ""}<longitude>${lon}</longitude><latitude>35</latitude><range>800</range></LookAt></gx:FlyTo>`;
	const s = readTour(
		`<kml xmlns:gx="x"><Document><gx:Tour><gx:Playlist>${fly(139, "2026-06-10T00:30:00Z")}<gx:Wait><gx:duration>1</gx:duration></gx:Wait>${fly(139, "", "smooth")}${fly(139.1, "", "smooth")}${fly(100, "2026-06-10T12:00:00+09:00")}${fly(90, "2026-06-10T05:00")}${fly(80, "2026")}</gx:Playlist></gx:Tour></Document></kml>`,
	);
	const r = reel(s, 1000, 800);
	assert.deepEqual(
		r.marks.map((m) => new Date(r.at(m.land).time).toISOString().slice(11, 16)),
		["00:30", "00:30", "03:00", "05:00", "05:00"],
	);
	// 時刻の無いツアーは、地図の時刻に触らない
	assert.equal(reel(readTour(`<gx:Tour>${fly(1, "")}</gx:Tour>`), 1000, 800).at(0).time, null);
});

test("a script with light turns the lit windows on, unless it says no", () => {
	const s = (light) => readScript({ light, scenes: [{ view: "#15/35/139" }] }).windows;
	assert.deepEqual([s(true), s({}), s({ cityLights: false }), s(false), s(undefined)], [true, true, false, false, false]);
});
