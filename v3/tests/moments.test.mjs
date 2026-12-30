import test from "node:test";
import assert from "node:assert/strict";
import { czmlToFeatures } from "geopbf/czml";
import { createGeopbf } from "geopbf";
import { readGeoPBF } from "../src/geopbf.ts";
import { compose, momentsOf, outAt } from "../drop/moments.ts";
import { dress, timedOf } from "../drop/track.ts";

const T0 = Date.parse("2026-01-01T00:00:00Z"),
	iso = (s) => new Date(T0 + s * 1000).toISOString(),
	ring = (x) => [x, 35, x + 1, 35, x + 1, 36, x, 36].flatMap((v, i) => (i % 2 ? [v, 0] : [v])),
	poly = (id, x, polygon = {}, more = {}) => ({
		id,
		name: id,
		polygon: { positions: { cartographicDegrees: ring(x) }, ...polygon },
		...more,
	});
const read = (l) => {
	const packets = [{ id: "document", version: "1.0" }, ...l];
	return timedOf(czmlToFeatures(packets).features, "a.czml", packets);
};
test("CZML の面の見た目：色・縁・押し出し。指定が無ければ、いつもの色", () => {
	const [a, b, c] = read([
		poly("a", 139, {
			material: { solidColor: { color: { rgba: [0, 192, 0, 128] } } },
			outline: true,
			outlineColor: { rgba: [0, 0, 255, 255] },
			extrudedHeight: 500,
			height: 100,
		}),
		poly("b", 141, { material: { solidColor: { color: { rgba: [255, 0, 0, 255] } } } }),
		poly("c", 143),
	]).rest.map((f) => f.properties);
	assert.equal(a.fill, "#00c000");
	assert.ok(Math.abs(a["fill-opacity"] - 128 / 255) < 1e-6);
	assert.equal(a.stroke, "#0000ff");
	assert.deepEqual([a.height, a.min_height], [500, 100]);
	assert.equal(b["stroke-opacity"], 0);
	assert.equal(b.height, undefined);
	assert.equal(c.fill, undefined);
	assert.equal(a.czml, undefined);
});
test("時刻が無ければ timed は無い。在れば、時計は出入りの範囲", () => {
	assert.equal(read([poly("a", 139)]).timed, null);
	const { timed, rest } = read([
		poly("a", 139, {}, { availability: `${iso(0)}/${iso(100)}` }),
		poly("b", 141, {}, { availability: `${iso(100)}/${iso(300)}` }),
		poly("c", 143),
	]);
	assert.deepEqual([timed.clock.start, timed.clock.end], [T0, T0 + 300e3]);
	assert.equal(timed.when.length, 3);
	assert.equal(timed.when[2], null);
	assert.deepEqual(
		rest.map((f) => f.properties["@i"]),
		[0, 1, 2],
	);
});
test("出ている地物だけを 1 つに組む", async () => {
	const { timed, rest } = read([
		poly("a", 139, {}, { availability: `${iso(0)}/${iso(100)}` }),
		poly("b", 141, {
			show: [
				{ interval: `${iso(0)}/${iso(200)}`, boolean: false },
				{ interval: `${iso(200)}/${iso(300)}`, boolean: true },
			],
		}),
		poly("c", 143),
	]);
	const p = await createGeopbf()({ type: "FeatureCollection", features: rest }, { gint: false, nocache: true, name: "a" }),
		m = momentsOf(new Uint8Array(p.arrayBuffer), "a", timed.when, [139, 35, 144, 36], {}),
		names = async (s) => {
			const l = compose(m, outAt(m, T0 + s * 1000)),
				out = [];
			assert.deepEqual(l.bounds, [139, 35, 144, 36]);
			readGeoPBF(new Uint8Array(await l.levels.at(-1).file.arrayBuffer()), ["name"], ({ shapes }) => out.push(shapes[0].props.name));
			return out.sort().join("");
		};
	assert.equal(m.pieces.length, 3);
	assert.equal(await names(50), "ac");
	assert.equal(await names(150), "c");
	assert.equal(await names(250), "bc");
});
test("空中の線は、大円に沿って点を足した線になる。地面の線は色だけ", () => {
	const line = (h, more = {}) =>
		read([
			{
				id: "l",
				polyline: {
					positions: { cartographicDegrees: [139, 35, h, 149, 35, h] },
					width: 5,
					material: { solidColor: { color: { rgba: [255, 255, 0, 255] } } },
					...more,
				},
			},
		]);
	const { timed, rest } = line(1e5);
	assert.equal(rest.length, 0);
	assert.equal(timed.arcs.length, 1);
	assert.ok(timed.arcs[0].at.length >= 8);
	assert.equal(line(1e5, { arcType: "NONE" }).timed.arcs[0].at.length, 2);
	const g = line(0);
	assert.equal(g.timed, null);
	assert.equal(g.rest[0].properties.stroke, "#ffff00");
	assert.equal(g.rest[0].properties["stroke-width"], 5);
	assert.equal(dress({ geometry: { type: "Point", coordinates: [0, 0] }, properties: { name: "p" } }).when, null);
});
