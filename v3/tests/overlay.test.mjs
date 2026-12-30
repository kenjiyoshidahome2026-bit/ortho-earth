// 重ねるデータ：GeoPBF の読み手と、どのタイルを読むか・どこに描くか。fixtures/zones は `geopbf equalsplit --order 10` が書いた物（作り物の区域）。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { hpxNeighborsWrap, lonLatToNest, lonLatToXYF } from "equaltiles";
import { readGeoPBF } from "../src/geopbf.ts";
import { homes, items, nearest, touches, unfold, worded } from "../src/overlay.ts";
import { tilePoint } from "../src/math.ts";
import { cellsAt, readCells, shade } from "../src/overview.ts";

const base = new URL("./fixtures/zones/", import.meta.url),
	index = JSON.parse(readFileSync(new URL("index.json", base), "utf8"));
const read = (o, n) => readGeoPBF(new Uint8Array(gunzipSync(readFileSync(new URL(`${o}/${n}.geopbf`, base)))));
const all = index.tiles.flatMap(([o, n]) => read(o, n));

test("GeoPBF：形・属性・件数が読める", () => {
	assert.equal(all.length, index.features);
	for (const [o, n, count] of index.tiles) assert.equal(read(o, n).length, count);
	const by = (n) => all.find((s) => s.props.name === n),
		big = by("big"),
		line = by("line"),
		point = by("point");
	assert.deepEqual([big.type, big.parts.length, big.parts[0].length, big.props.area], [2, 2, 8, 1]); // 輪は閉じる点を持たない・穴も部品
	assert.deepEqual([...line.parts[0]], [139.76, 35.7, 139.775, 35.7]);
	assert.equal(line.type, 1);
	assert.deepEqual([point.type, ...point.parts[0]], [0, 139.767, 35.705]);
	const [o, n] = index.tiles[1],
		part = readGeoPBF(new Uint8Array(gunzipSync(readFileSync(new URL(`${o}/${n}.geopbf`, base)))), "area");
	assert.deepEqual(
		part.map((s) => s.props),
		read(o, n).map((s) => ({ area: s.props.area })),
	);
	assert.throws(() => readGeoPBF(new Uint8Array([42, 200, 1, 50])), /cut short/);
});
test("読むタイル：自分の祖先とその隣・細かい段は子とその周り", () => {
	const n = lonLatToNest(139.767, 35.681, 14),
		up = Math.floor(n / 4 ** 4);
	assert.deepEqual(new Set(homes(14, n, 10)), new Set([up, ...hpxNeighborsWrap(10, up)]));
	const fine = homes(8, 81228, 10);
	assert.equal(fine.length, 36);
	for (let i = 0; i < 16; i++) assert.ok(fine.includes(81228 * 16 + i));
	for (let f = 0; f < 12; f++) assert.ok(homes(0, f, 0).every((k) => k >= 0 && k < 12));
});
test("色：属性の値で決まり、後ろに書いた値が上", () => {
	const s = [
		{ type: 0, parts: [new Float64Array([139, 35])], props: { a: 2 } },
		{ type: 0, parts: [new Float64Array([139, 35])], props: { a: 1 } },
		{ type: 0, parts: [new Float64Array([139, 35])], props: {} },
	];
	assert.deepEqual(
		items(s, { by: "a", colors: { 1: "yellow", 2: "red" }, color: null }).map((i) => [i.color, i.rank]),
		[
			["red", 1],
			["yellow", 0],
			[null, -1],
		],
	);
});
test("基底の面の境をまたぐ所も、タイルの中の位置が続く", () => {
	const big = items(
		all.filter((s) => s.props.name === "big"),
		{},
	)[0];
	assert.equal(big.xy, null);
	assert.ok(big.ll[0].length > 300, "long sides are cut");
	// 縁のすぐ外の点（隣の面）が、縁の外へまっすぐ延びた所に来る
	for (const order of [6, 10, 14])
		for (const lon of [90.0001, 89.9999]) {
			const npix = lonLatToNest(lon, 45, order),
				at = tilePoint(order, npix),
				z = unfold(order, npix);
			for (const [u, v] of [
				[0.5, 0.5],
				[0.1, 0.9],
				[0, 0.3],
				[0.7, 1],
			]) {
				const p = z(...at(u, v));
				assert.ok(Math.hypot(p[0] - u, p[1] - v) < 1e-3, `${order} ${lon}: ${p} is not ${u},${v}`);
			}
			const side = 58 / 2 ** order,
				c = at(0.5, 0.5),
				q = z(c[0] + (lon > 90 ? -side : side) * 0.8, 45);
			assert.ok(q.every(Number.isFinite) && Math.hypot(q[0] - 0.5, q[1] - 0.5) < 3, `${order} ${lon}: ${q}`);
		}
});
test("読む隣：はみ出しが届く物だけ。描いた物を落とさない", () => {
	assert.ok(index.tiles.every((t) => t[4] >= 0 && t[4] <= 1));
	let fewer = 0;
	for (const order of [9, 12, 15])
		for (const s of all.filter((s) => s.type === 2 && s.props.name !== "big")) {
			// 地物の掛かるタイルは、その地物の入ったタイルを必ず読む
			const npix = lonLatToNest(s.parts[0][0], s.parts[0][1], order),
				home = index.tiles.filter(([o, n]) => read_(o, n).includes(s.props.name)),
				want = homes(order, npix, 10).filter((n) =>
					index.tiles.some((t) => t[0] === 10 && t[1] === n && touches(order, npix, 10, n, t[4])),
				);
			assert.ok(
				home.some(([, n]) => want.includes(n)),
				`${order}/${npix} needs ${s.props.name}`,
			);
			if (want.length === 1) fewer++;
		}
	assert.ok(fewer > 300, `${fewer} read one tile only`);
	assert.ok(touches(3, 0, 3, 700) && !touches(3, 0, 3, 700, 0.5));
});
const names_ = new Map();
const read_ = (o, n) =>
	names_.get(o + "/" + n) ??
	names_
		.set(
			o + "/" + n,
			read(o, n).map((s) => s.props.name),
		)
		.get(o + "/" + n);
test("小さい地物を 1 次式で移しても、ずれは 0.3 m まで", () => {
	const side = 6371007 * Math.sqrt((4 * Math.PI) / 12);
	for (const lat of [-79, -45, -12, 0.5, 26, 35, 41.7, 43, 70])
		for (const lon of [139.7, 1, 91]) {
			const ring = new Float64Array(24);
			for (let i = 0; i < 12; i++) {
				ring[2 * i] = lon + 0.0049 * Math.cos((i / 6) * Math.PI);
				ring[2 * i + 1] = lat + 0.0049 * Math.sin((i / 6) * Math.PI);
			}
			const it = items([{ type: 2, parts: [ring], props: {} }], {})[0],
				f = { face: 0, x: 0, y: 0 };
			for (let i = 0; i < 24; i += 2) {
				lonLatToXYF(ring[i], ring[i + 1], f);
				assert.equal(f.face, it.face);
				const d = Math.hypot(it.xy[0][i] - f.x, it.xy[0][i + 1] - f.y) * side;
				assert.ok(d < 0.3, `${lat},${lon}: off by ${d} m`);
			}
		}
});
test("引いた時の集計：値ごとに分かれ、粗い段でも広さの和が変わらない", () => {
	const { file, order } = index.overview,
		shapes = readGeoPBF(new Uint8Array(gunzipSync(readFileSync(new URL(file, base)))));
	const [yellow, red] = readCells(
		shapes,
		order,
		(p) => ({ 1: { rank: 0, rgb: [255, 200, 0] }, 2: { rank: 1, rgb: [255, 0, 0] } })[p.area] ?? null,
	);
	const sum = (c, o) => [...cellsAt(c, o).values()].reduce((a, b) => a + b, 0) / 4 ** o;
	for (const c of [yellow, red]) for (const o of [order - 1, order - 5, 0]) assert.ok(Math.abs(sum(c, o) / sum(c, order) - 1) < 1e-6);
	assert.ok(
		cellsAt(yellow, 5).has(lonLatToNest(86, 42, 5)) &&
			!cellsAt(red, 5).has(lonLatToNest(86, 42, 5)) &&
			cellsAt(red, 8).has(lonLatToNest(139.767, 35.681, 8)),
	);
	assert.ok(shade(0) === 0 && shade(0.02) > 0.05 && shade(0.02) < shade(0.1) && shade(1) < 1);
});
test("押した所：点・線・面の順。重なった面は上に描いた物で、描いていない物は選ばない", () => {
	const files = index.tiles.map(([o, n]) => new Uint8Array(gunzipSync(readFileSync(new URL(`${o}/${n}.geopbf`, base))))),
		hit = (lon, lat, reach, by, rank) => nearest(files, lon, lat, reach, by, rank)?.props.name;
	assert.equal(hit(139.767, 35.705, 5), "point");
	assert.equal(hit(139.7655, 35.7, 5), "line");
	assert.equal(hit(86, 42, 5), "big");
	assert.equal(hit(90.01, 42, 5), undefined, "in the hole");
	assert.equal(hit(150, 20, 5), undefined);
	assert.equal(
		hit(86, 42, 5, "area", (p) => (p.area === 1 ? null : 0)),
		undefined,
	);
	const inside = (s, lon, lat) =>
		s.type === 2 &&
		s.parts[0].reduce((c, _, i, p) => {
			if (i % 2) return c;
			const j = (i + p.length - 2) % p.length;
			return p[i + 1] > lat !== p[j + 1] > lat && lon < ((p[j] - p[i]) * (lat - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i] ? !c : c;
		}, false);
	let both = 0;
	for (const red of all.filter((s) => s.type === 2 && s.props.area === 2)) {
		const p = red.parts[0];
		let lon = 0,
			lat = 0;
		for (let i = 0; i < p.length; i += 2) {
			lon += (p[i] / p.length) * 2;
			lat += (p[i + 1] / p.length) * 2;
		}
		const under = all.filter((s) => inside(s, lon, lat));
		if (!under.some((s) => s.props.area === 1) || !under.includes(red)) continue;
		both++;
		assert.equal(nearest(files, lon, lat, 0, "area", (q) => (q.area === 2 ? 1 : 0)).props.area, 2);
		assert.equal(nearest(files, lon, lat, 0, "area", (q) => (q.area === 1 ? 1 : 0)).props.area, 1);
	}
	assert.ok(both > 10, `${both} overlaps`);
});
test("札の字：目録の並びと見出しで、番号は字に。無い番号はそのまま", () => {
	const fields = [
		["n", "区域名"],
		["k", "種類", { 1: "急傾斜地の崩壊" }],
		["z", "区分", { 1: "警戒" }],
	];
	assert.deepEqual(worded({ z: 9, k: 1, n: "谷", other: 1 }, fields), { title: "谷", props: { 種類: "急傾斜地の崩壊", 区分: 9 } });
	assert.deepEqual(worded({ k: 1 }, fields), { props: { 区域名: undefined, 種類: "急傾斜地の崩壊", 区分: undefined } });
	assert.deepEqual(worded({ k: 1 }), { props: { k: 1 } });
});
