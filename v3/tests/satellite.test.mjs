// 公共の画像タイルの並べ方と、衛星画像の検索の読み方・切れる URL の作り直し。台帳は v2 と同じ。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DATASETS } from "../../packages/globe/src/gadgets/tellus-api.ts";
import { RASTERS, flip, idsOf, parseIds, stack } from "../kit/rasters.ts";
import { SOURCES, fromS2, fromTellus, rangeOf, renewOf, search } from "../kit/tellus.ts";
import { renewing } from "../src/mercator.ts";

/** v2 の台帳は、字から読む（region.ts は、v3 の試験の所に無い包みを読み込む） */
const JP = {
	rasters: new Function(
		"return " +
			/\n\trasters: (\[[^]*?\n\t\]),/.exec(readFileSync(new URL("../../packages/jp/src/region.ts", import.meta.url), "utf8"))[1],
	)(),
};

test("画像タイルの台帳は v2 と同じ", () => {
	assert.equal(RASTERS.length, JP.rasters.length);
	for (const v of JP.rasters) {
		const r = RASTERS.find((r) => r.id === v.id);
		assert.equal(r.url, v.url);
		assert.equal(r.name, v.key);
		assert.equal(r.credit, v.attribution.key);
		assert.deepEqual(r.zooms, [v.minZoom, v.maxZoom]);
		assert.equal(r.over, v.order === "over" ? v.opacity : undefined);
	}
});
test("下敷きは 1 つ、重ねる物は幾つでも", () => {
	assert.deepEqual(parseIds("flood-max,gsi-photo,nope"), ["gsi-photo", "flood-max"]);
	assert.deepEqual(parseIds(null), []);
	assert.deepEqual(flip(["gsi-photo", "flood-max"], "gsi-std"), ["gsi-std", "flood-max"]);
	assert.deepEqual(flip(["gsi-photo"], "gsi-hillshade"), ["gsi-photo", "gsi-hillshade"]);
	assert.deepEqual(flip(["gsi-photo", "flood-max"], "gsi-photo"), ["flood-max"]);
	const m = stack(["gsi-photo", "flood-max"], (s) => s);
	assert.equal(m.alpha, undefined);
	assert.equal(m.upon[0].alpha, 0.7);
	assert.match(m.credit, /Seamless.* · Hazard/);
	assert.deepEqual(idsOf(m), ["gsi-photo", "flood-max"]);
	assert.equal(
		stack([], (s) => s),
		null,
	);
	assert.equal(stack(["flood-max"], (s) => s).alpha, 0.7);
	assert.deepEqual(idsOf(null), []);
});
test("衛星の台帳は v2 と同じ", () => {
	for (const d of Object.values(DATASETS)) {
		const s = SOURCES.find((s) => s.key === d.key);
		assert.equal(s.ds, d.ds);
		assert.equal(s.credit, d.credit);
		assert.equal(!!s.cloud, d.cloud);
		assert.equal(s.days, d.days);
		assert.deepEqual(s.period, d.period);
	}
	assert.deepEqual(rangeOf(SOURCES[0], Date.UTC(2026, 11, 30)), ["2026-10-01", "2026-12-30"]);
	assert.match(renewOf(SOURCES[1], "a b"), /^https:\/\/api\.ortho-earth\.com\/tellus\/webcog\?dataset=.*&data=a%20b$/);
});
test("検索の答えを行に", async () => {
	const ring = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 0],
		],
		g = { type: "Polygon", coordinates: [ring] };
	const [a, ...rest] = fromS2([
		{
			id: "x",
			geometry: g,
			properties: { datetime: "2026-12-01T01:00:00Z", "grid:code": "MGRS-54SUE", "eo:cloud_cover": 3.4 },
			assets: { visual: { href: "https://e/x.tif" }, thumbnail: { href: "javascript:1" } },
		},
		{ id: "y", assets: {} },
	]);
	assert.deepEqual(a, { id: "x", date: "2026-12-01", note: "54SUE", cloud: 3.4, ring, thumb: undefined, href: "https://e/x.tif" });
	assert.equal(rest.length, 0);
	const [p] = fromTellus(SOURCES[1], [
		{
			id: "p",
			geometry: { type: "MultiPolygon", coordinates: [[ring]] },
			properties: {
				start_datetime: "2025-02-03T00:00:00Z",
				"sar:polarizations": "HH+HV",
				"palsar2:beam": "FP6-7",
				"sat:orbit_state": "ascending",
			},
		},
	]);
	assert.equal(p.note, "HH+HV FP6-7");
	assert.equal(p.orbit, "asc");
	assert.equal(p.cloud, null);
	assert.deepEqual(p.ring, ring);
	const was = globalThis.fetch,
		sent = [];
	globalThis.fetch = async (u, q) => {
		sent.push([u, JSON.parse(q.body)]);
		return Response.json({ features: [] });
	};
	try {
		for (const s of SOURCES.slice(0, 2)) await search(s, [139.7, 35.6], ["2026-01-01", "2026-02-01"], new AbortController().signal);
	} finally {
		globalThis.fetch = was;
	}
	assert.deepEqual(sent[0][1].intersects, { type: "Point", coordinates: [139.7, 35.6] });
	assert.equal(sent[1][1].intersects.type, "Polygon");
	assert.equal(sent[1][1].paginate.cursor, null);
});
test("切れた URL は 1 度だけ作り直す", async () => {
	const was = globalThis.fetch;
	let made = 0,
		dead = false;
	const asked = [];
	globalThis.fetch = async (u) => {
		if (String(u).includes("webcog")) {
			made++;
			return Response.json({ download_url: "https://s3/x?sig=" + made });
		}
		asked.push(u);
		return new Response("", { status: dead && u.endsWith("%3D1") ? 403 : 206 });
	};
	try {
		const f = renewing("https://api.example/tellus/webcog?data=1");
		await f("whatever");
		assert.equal(asked[0], "https://api.example/proxy?url=" + encodeURIComponent("https://s3/x?sig=1"));
		dead = true;
		const l = await Promise.all([f("a"), f("b")]);
		assert.deepEqual(
			l.map((r) => r.status),
			[206, 206],
		);
		assert.equal(made, 2);
	} finally {
		globalThis.fetch = was;
	}
});
