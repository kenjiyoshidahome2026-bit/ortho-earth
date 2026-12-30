// 外の地図の style（?style=）：層の読み解き・GeoJSON・字の折り返しと、style.json を開く口。
import test from "node:test";
import assert from "node:assert/strict";
import { fromStyle } from "../drop/style.ts";
import { Rule, shapesOf } from "../src/sheet.ts";
import { wrap } from "../src/wrap.ts";

const road = { type: 2, id: 1, properties: { class: "major", name: "国道1号", "name:latin": "Route 1" } };
test("新しい式と古い書き方の、どちらも読む", () => {
	const r = new Rule({
		id: "a",
		type: "line",
		minzoom: 5,
		filter: ["all", ["==", "$type", "LineString"], ["in", "class", "major", "minor"]],
		paint: {
			"line-width": {
				base: 1,
				stops: [
					[5, 1],
					[10, 6],
				],
			},
			"line-color": ["match", ["get", "class"], "major", "#ff0000", "#000"],
		},
	});
	assert.ok(r.on(8, road));
	assert.ok(!r.on(8, { ...road, type: 3 }));
	assert.equal(r.num("line-width", 7.5, road), 3.5);
	assert.match(r.css("line-color", 8, road), /^rgba\(255,\s*0,\s*0,\s*1\)$/);
	assert.equal(r.num("line-opacity", 8, road), 1);
	assert.equal(r.min, 5);
	assert.equal(r.max, Infinity);
	const t = new Rule({ id: "t", type: "symbol", layout: { "text-field": "{name:latin}\n{name}{none}" } });
	assert.equal(t.text("text-field", 8, road), "Route 1\n国道1号");
	assert.equal(
		new Rule({ id: "t", type: "symbol", layout: { "text-field": ["concat", "{", ["get", "name"], "}"] } }).text("text-field", 8, road),
		"{国道1号}",
	);
});
test("読めない式の層は、作る時に分かる", () => {
	for (const v of [["nope", 1], ["get"]]) assert.throws(() => new Rule({ id: "x", type: "fill", paint: { "fill-color": v } }));
});
test("GeoJSON の入れ子を平らにする", () => {
	const l = shapesOf({
		type: "FeatureCollection",
		features: [
			{
				type: "Feature",
				id: 7,
				properties: { a: 1 },
				geometry: {
					type: "MultiPolygon",
					coordinates: [
						[
							[
								[0, 0],
								[1, 0],
								[1, 1],
								[0, 0],
							],
						],
						[
							[
								[2, 0],
								[3, 0],
								[3, 1],
								[2, 0],
							],
						],
					],
				},
			},
			{
				type: "Feature",
				properties: null,
				geometry: { type: "GeometryCollection", geometries: [{ type: "Point", coordinates: [5, 6, 7] }] },
			},
			{ type: "Feature", properties: {}, geometry: null },
		],
	});
	assert.deepEqual(
		l.map((d) => [d.shape.type, d.shape.parts.length, d.id]),
		[
			[2, 1, 7],
			[2, 1, 7],
			[0, 1, undefined],
		],
	);
	assert.deepEqual([...l[2].shape.parts[0]], [5, 6]);
	assert.equal(l[0].props.a, 1);
});
test("長い名前は折る。短い名前と、改行はそのまま", () => {
	assert.equal(wrap("Tokyo\n東京", 10), "Tokyo\n東京");
	assert.equal(wrap("National Museum of Nature and Science", 10).split("\n").length, 3);
	assert.ok(
		wrap("国立科学博物館附属自然教育園の入口", 8)
			.split("\n")
			.every((l) => l.length <= 9),
	);
	assert.equal(wrap("a b", 0), "a b");
});

const HERE = "https://map.example/v3/",
	serve = (files, f) => async () => {
		const was = globalThis.fetch,
			asked = [];
		globalThis.fetch = async (u) => {
			asked.push(String(u));
			const b = files[String(u)];
			return b === undefined ? new Response("", { status: 404 }) : b instanceof Blob ? new Response(b) : Response.json(b);
		};
		try {
			await f(asked);
		} finally {
			globalThis.fetch = was;
		}
	};
const vec = (id, more = {}) => ({ id, type: "fill", source: "v", "source-layer": "x", ...more });
test(
	"相対の住所は、style と TileJSON の置き場から。出典と範囲もそろえる",
	serve(
		{
			"https://s.example/a/style.json": {
				layers: [
					{ id: "bg", type: "background" },
					vec("f"),
					{ id: "b", type: "fill-extrusion", source: "v" },
					{ id: "h", type: "hillshade", source: "v" },
					vec("lost", { source: "gone" }),
					vec("off", { layout: { visibility: "none" } }),
				],
				sources: { v: { type: "vector", url: "../t/tiles.json" } },
				sprite: "sp/s?k=1",
				center: [139, 0],
				zoom: 3,
			},
			"https://s.example/t/tiles.json": { tiles: ["{z}/{x}/{y}.pbf"], scheme: "tms", maxzoom: 14, attribution: "<b>&copy; A</b>" },
			"https://s.example/a/sp/s.json?k=1": {},
			"https://s.example/a/sp/s.png?k=1": new Blob(["x"]),
		},
		async () => {
			const { tiles, skipped, view } = await fromStyle("https://s.example/a/style.json", HERE),
				{ sheet } = tiles;
			assert.equal(sheet.tiles.v.url, "https://s.example/t/{z}/{x}/{-y}.pbf");
			assert.equal(sheet.tiles.v.maxZoom, 14);
			assert.equal(tiles.credit, "© A");
			assert.deepEqual(
				sheet.layers.map((l) => l.id),
				["bg", "f"],
			);
			assert.deepEqual(
				skipped.map((s) => s.id),
				["h", "lost"],
			);
			assert.ok(sheet.covers && sheet.buildings && sheet.sprite);
			assert.deepEqual(view, { lon: 139, lat: 0, zoom: 4 });
		},
	),
);
test(
	"供給元が 1 つ読めなくても開く。全部読めなければ、わけを言う",
	serve(
		{
			"https://s.example/a.json": {
				layers: [vec("f"), { id: "g", type: "circle", source: "g" }],
				sources: { v: { type: "vector", url: "none.json" }, g: { type: "geojson", data: { type: "Point", coordinates: [1, 2] } } },
			},
			"https://s.example/b.json": { layers: [vec("f")], sources: { v: { type: "vector", url: "none.json" } } },
			"https://s.example/c.json": { a: 1 },
		},
		async () => {
			const { tiles, skipped } = await fromStyle("https://s.example/a.json", HERE);
			assert.deepEqual(
				tiles.sheet.layers.map((l) => l.id),
				["g"],
			);
			assert.ok(!tiles.sheet.covers);
			assert.deepEqual(
				skipped.map((s) => s.id),
				["f"],
			);
			await assert.rejects(fromStyle("https://s.example/b.json", HERE), /404/);
			await assert.rejects(fromStyle("https://s.example/c.json", HERE), /not a MapLibre style/);
		},
	),
);
test(
	"https でない住所と mapbox:// は、取りに行かない",
	serve(
		{ "https://s.example/a.json": { layers: [vec("f")], sources: { v: { type: "vector", tiles: ["http://x.example/{z}/{x}/{y}"] } } } },
		async (asked) => {
			await assert.rejects(fromStyle("mapbox://styles/a/b", HERE), /token/);
			await assert.rejects(fromStyle("http://x.example/s.json", HERE), /https/);
			assert.equal(asked.length, 0);
			await assert.rejects(fromStyle("https://s.example/a.json", HERE), /https/);
			assert.equal(asked.length, 1);
		},
	),
);
