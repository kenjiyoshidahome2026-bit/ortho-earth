// KML の写真（PhotoOverlay）：読み手と、タイルの選び方・置き方。画面に出る所は drop.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readKml } from "../drop/kml.ts";
import { axesOf, deepest, fitOf, fovFor, pointOn, rectOf, strike, tilesFor } from "../drop/photos.ts";
import { dot, frameAt } from "../src/math.ts";
import { zip } from "./make-tiles.mjs";

const wrap = (s) => `<kml xmlns="http://www.opengis.net/kml/2.2"><Document>${s}</Document></kml>`,
	view = (l, r, b, t, near = 15) =>
		`<ViewVolume><leftFov>${l}</leftFov><rightFov>${r}</rightFov><bottomFov>${b}</bottomFov><topFov>${t}</topFov><near>${near}</near></ViewVolume>`,
	camera = `<Camera><longitude>139</longitude><latitude>36</latitude><altitude>6</altitude><heading>90</heading><tilt>80</tilt></Camera>`,
	pyramid = (w, h, origin = "upperLeft") =>
		`<ImagePyramid><tileSize>256</tileSize><maxWidth>${w}</maxWidth><maxHeight>${h}</maxHeight><gridOrigin>${origin}</gridOrigin></ImagePyramid>`,
	photo = (more, href = "https://a.test/$[level]/$[y]/$[x].jpg") =>
		`<PhotoOverlay><name>p</name><Icon><href>${href}</href></Icon>${more}</PhotoOverlay>`,
	D = Math.PI / 180,
	near = (a, b, e = 1e-9) => assert.ok(Math.abs(a - b) < e, `${a} ≠ ${b}`);

test("写真：撮った所・向き・広さ・タイルの URL。Point が無くても印が出る", async () => {
	const k = await readKml(
			new File([wrap(photo(camera + view(-180, 180, -60, 70) + pyramid(39488, 14732) + "<shape>sphere</shape>"))], "a.kml"),
		),
		[s] = k.shots;
	assert.deepEqual([s.lon, s.lat, s.height, s.mode, s.heading, s.tilt, s.shape, s.near], [139, 36, 6, "ground", 90, 80, "sphere", 15]);
	assert.equal(s.pyramid.url, "https://a.test/__level__/__y__/__x__.jpg");
	assert.equal(k.marks.length, 1);
	assert.equal(k.marks[0].props["@shot"], 0);
	assert.deepEqual(k.marks[0].parts[0].at, [[139, 36, 6]]);
});
test("写真：広さか撮った所の無い物は、点だけ。矩形は真横まで広げない", async () => {
	const point = "<Point><coordinates>1,2</coordinates></Point>",
		k = await readKml(new File([wrap(photo(camera + point) + photo(view(-20, 20, -10, 10) + point))], "a.kml"));
	assert.equal(k.shots.length, 0);
	assert.equal(k.marks.length, 2);
	const w = await readKml(new File([wrap(photo(camera + view(-120, 120, -10, 10) + pyramid(512, 512)))], "a.kml"));
	near(w.shots[0].fov[0], -89 * D);
});
test("KMZ の中のタイル", async () => {
	const k = await readKml(
		new File(
			[
				zip({
					"doc.kml": wrap(photo(camera + view(-20, 20, -10, 10) + pyramid(512, 256), "t/$[level]/$[x]_$[y].png")),
					"t/0/0_0.png": Buffer.from("a"),
					"t/1/1_0.png": Buffer.from("b"),
				}),
			],
			"a.kmz",
		),
	);
	assert.deepEqual([...k.shots[0].pyramid.files.keys()], ["0/0/0", "1/1/0"]);
});
const big = { tile: 256, width: 39488, height: 14732, lower: false, url: "" };
test("タイル：段の数、端の幅、隙間なく並ぶ", () => {
	assert.equal(deepest(big), 8);
	assert.equal(deepest({ ...big, width: 256, height: 100 }), 0);
	near(rectOf(big, { l: 8, x: 154, y: 0 })[2], 1);
	near(rectOf(big, { l: 8, x: 1, y: 0 })[0], rectOf(big, { l: 8, x: 0, y: 0 })[2]);
	const low = { ...big, lower: true };
	near(rectOf(low, { l: 8, x: 0, y: 0 })[3], 1);
	near(rectOf(low, { l: 8, x: 0, y: 57 })[1], 0);
	for (const p of [big, low])
		for (const goal of [0, 1, 3]) {
			const all = tilesFor(p, 2 * Math.PI, (39488 / 2 ** (8 - goal) / 2 / Math.PI) * 1, () => true),
				area = all.map((n) => rectOf(p, n)).reduce((s, [a, b, c, d]) => s + (c - a) * (d - b), 0);
			assert.ok(
				all.every((n) => n.l === goal),
				`level ${goal}`,
			);
			near(area, 1, 1e-6);
		}
	assert.ok(tilesFor(big, 2 * Math.PI, 1e6, () => true).length <= 96, "a limit");
});
test("タイルの絵の中の所：切り詰めた端も、余白で埋めた端も、左下から数える時も", () => {
	const at = (p, n, w, h, s, t) => {
		const [a, b, c, d] = fitOf(p, n, w, h);
		return [s * a + b, t * c + d];
	};
	const p = { tile: 256, width: 300, height: 300, lower: false, url: "" },
		n = { l: 1, x: 1, y: 1 };
	near(at(p, n, 256, 256, 1, 1)[0], 44 / 256);
	near(at(p, n, 44, 44, 1, 1)[1], 1);
	near(at({ ...p, lower: true }, { l: 1, x: 0, y: 0 }, 256, 256, 0, 1)[1], 1);
	near(at({ ...p, lower: true }, n, 256, 256, 0, 0)[1], 1 - 44 / 256);
});
test("形：矩形・円筒・球の点と、そこへの線", () => {
	for (const shape of ["rectangle", "cylinder", "sphere"]) {
		const s = { shape, fov: [-20 * D, 30 * D, -10 * D, 15 * D], near: 12 };
		for (const [u, v] of [
			[0.1, 0.1],
			[0.5, 0.5],
			[0.9, 0.8],
		]) {
			const q = pointOn(s, u, v),
				l = Math.hypot(...q);
			near(
				strike(
					s,
					[0, 0, 0],
					q.map((x) => x / l),
				),
				l,
				1e-6,
			);
		}
		assert.equal(strike(s, [0, 0, 0], [0, 0, -1]), null);
	}
	const up = pointOn({ shape: "sphere", fov: [-Math.PI, Math.PI, -Math.PI / 2, Math.PI / 2], near: 1 }, 0.5, 0);
	near(up[1], 1);
});
test("向き：水平に東を見れば、右は南・上は空。全部が入る画角", () => {
	const shot = { lon: 139, lat: 36, heading: 90, tilt: 90, roll: 0 },
		{ e, n, u } = frameAt(139, 36),
		a = axesOf(shot);
	near(dot(a.fwd, e), 1);
	near(dot(a.right, n), -1);
	near(dot(a.up, u), 1);
	near(dot(axesOf(shot, 90).up, n), 1); // 左へ 90 度：上が左（北）へ
	const r = { shape: "rectangle", fov: [-25 * D, 25 * D, -18 * D, 18 * D], near: 1 };
	assert.ok(fovFor(r, 1.5) > 36 && fovFor(r, 1.5) < 42);
	assert.ok(fovFor(r, 0.5) > 80, "a tall screen");
});
