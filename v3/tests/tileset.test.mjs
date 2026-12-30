// 3D Tiles と I3S：木の読み方（外の tileset・implicit・複数の中身）・中身の置き場所・高さの直し・どれを描くか。見本は v2 の試験と同じ物。
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { MODEL_STRIDE } from "../src/glb.ts";
import { ecef, frameAt, len, sub, toLonLat, dot } from "../src/math.ts";
import { geoidOf } from "../src/geoid.ts";
import { morton } from "../drop/implicit.ts";
import { treeKind } from "../drop/remote.ts";
import { decode } from "../drop/tile3d.ts";
import { gapTo, Tileset } from "../drop/tileset.ts";
import { Tree } from "../drop/tree.ts";
import { bulkOf, ONE } from "../drop/volume.ts";
import { layer } from "./make-i3s.mjs";
import { glb } from "./make-solids.mjs";

const FIX = new URL("../../packages/globe/tests/fixtures/", import.meta.url),
	HERE = [139.7671, 35.6812],
	none = async () => {
		throw new Error("no geoid here");
	},
	real = globalThis.fetch,
	asked = [];
let extra = {};
before(() => {
	globalThis.fetch = async (u) => {
		u = new URL(u);
		asked.push(u.href);
		const path = u.pathname.slice(1),
			own = extra[path],
			f = new URL(path, FIX);
		return own !== undefined
			? new Response(own instanceof Uint8Array ? own : JSON.stringify(own))
			: existsSync(f)
				? new Response(readFileSync(f))
				: new Response("", { status: 404 });
	};
});
after(() => {
	globalThis.fetch = real;
});
const open = (path, lift = 0, geoid = none, kind = "3dtiles") => Tree.open({ tree: "https://t.example/" + path, kind, lift }, geoid),
	stop = new AbortController().signal;
/** 全部の見出しを、枝の先まで */
const whole = async (t) => {
	const all = [...t.first];
	for (const s of all) if (s.more) all.push(...(await t.more(s.id)));
	return all;
};
/** 網の、東・北・上の範囲（HERE から） */
const extent = ({ center, model }) => {
	const f = new Float32Array(model.vertices),
		n = MODEL_STRIDE / 4,
		{ e, n: north, u } = frameAt(...HERE),
		o = ecef(...HERE),
		lo = [1e9, 1e9, 1e9],
		hi = [-1e9, -1e9, -1e9];
	for (let i = 0; i < f.length; i += n) {
		const p = sub(
			[0, 1, 2].map((k) => center[k] + f[i + k]),
			o,
		);
		[e, north, u].forEach((d, k) => {
			const v = dot(p, d);
			lo[k] = Math.min(lo[k], v);
			hi[k] = Math.max(hi[k], v);
		});
	}
	return [...lo, ...hi].map((v) => Math.round(v) + 0);
};

test("a tileset with an outside tileset, instances and points", async () => {
	const t = await open("tiles3d/tileset.json"),
		all = await whole(t),
		kids = all.filter((s) => s.parent === all[0].id);
	assert.equal(t.info.name, "tiles3d");
	assert.equal(kids.length, 7);
	assert.equal(all.length, 9);
	assert.equal(all[0].ge, 150);
	assert.ok(Math.abs(t.info.bounds[0] - 139.762) < 0.002, `${t.info.bounds}`);
	const at = async (e, n) => {
		const { e: E, n: N } = frameAt(...HERE),
			o = ecef(...HERE),
			s = all.find((s) => s.has && s !== all[0] && Math.abs(dot(sub(s.c, o), E) - e) < 2 && Math.abs(dot(sub(s.c, o), N) - n) < 2);
		return t.tile(s.id, stop);
	};
	assert.deepEqual(extent((await at(-150, 150)).solids[0]), [-200, 100, 40, -100, 200, 160]);
	assert.deepEqual(extent((await at(150, -150)).solids[0]), [100, -200, 40, 200, -100, 140], "RTC_CENTER");
	assert.deepEqual(extent((await at(0, 250)).solids[0]), [-210, 240, 40, 210, 260, 70], "nine instances");
	const out = await at(0, -280);
	assert.deepEqual(extent(out.solids[0]), [-30, -310, 40, 30, -250, 100]);
	assert.deepEqual(out.credits, ["Fixture Survey", "Test Imagery"]);
	const {
		dots: [d],
	} = await at(0, 0);
	assert.equal(d.count, 900);
	assert.ok(Math.abs(d.gap - 4) < 0.5, `${d.gap}`);
	assert.deepEqual([...new Uint8Array(d.data, 12, 4)], [20, 230, 40, 255]);
});
test("implicit tiling, 1.1 and the 1.0 extension; several contents", async () => {
	for (const f of ["tileset.json", "tileset-10.json"]) {
		const all = (await whole(await open("tiles3d-implicit/" + f))).filter((s) => s.has);
		assert.equal(all.length, 1 + 3 + 6 + 5, f);
		assert.deepEqual([...new Set(all.map((s) => s.ge))], [300, 150, 75, 37.5]);
	}
	const t = await open("tiles3d-implicit/tileset.json"),
		all = await whole(t);
	for (const s of all.filter((s) => s.has)) {
		const [solid] = (await t.tile(s.id, stop)).solids;
		const f = new Float32Array(solid.model.vertices),
			p = [0, 1, 2].map((k) => solid.center[k] + f[k]);
		assert.ok(len(sub(p, s.c)) <= s.r, "the shape is inside its volume");
	}
	for (const f of ["tileset.json", "tileset-10.json", "tileset-implicit.json", "tileset-implicit-10.json"]) {
		const t = await open("tiles3d-multi/" + f),
			first = (await whole(t)).find((s) => s.has);
		assert.equal((await t.tile(first.id, stop)).solids.length, 2, f);
	}
	assert.equal(morton({ level: 2, x: 3, y: 1, z: 0 }, 4), 7);
	assert.equal(morton({ level: 1, x: 1, y: 0, z: 1 }, 8), 5);
});
test("keys go down to the same place only, and a tileset without an extension is found out", async () => {
	const box = { box: [0, 0, 0, 9, 0, 0, 0, 9, 0, 0, 0, 9] },
		tile = (uri) => ({ asset: { version: "1.1" }, root: { boundingVolume: box, geometricError: 0, content: { uri } } });
	extra = { "k/root.json": tile("next?s=2"), "k/next": tile("https://u.example/k/last.glb") };
	asked.length = 0;
	const t = await open("k/root.json?key=1"),
		kids = await t.tile(t.first[0].id, stop);
	assert.equal(kids.length, 1);
	assert.equal(kids[0].parent, t.first[0].id);
	await assert.rejects(t.tile(kids[0].id, stop), /404/);
	assert.deepEqual(asked, ["https://t.example/k/root.json?key=1", "https://t.example/k/next?s=2&key=1", "https://u.example/k/last.glb"]);
	extra = {};
});
test("heights: from the ellipsoid to the sea level, unless a height is given", async () => {
	const geoid = async () => geoidOf(readFileSync(new URL("../drop/egm96.bin", import.meta.url))),
		g = await geoid();
	assert.ok(Math.abs(g(...HERE) - 36.7) < 1, `${g(...HERE)}`);
	assert.ok(Math.abs(g(0, 90) - 13.6) < 0.2);
	assert.ok(Math.abs(g(-180, 10) - g(180, 10)) < 1e-6);
	const low = async (lift, geoid) => {
		const t = await open("tiles3d/tileset.json", lift, geoid);
		return extent((await t.tile(t.first[0].id, stop)).solids[0])[2];
	};
	assert.equal(await low(-40, none), 0);
	assert.ok(Math.abs((await low(null, geoid)) - 3) <= 1);
});
test("glTF points, a Z-up model and an outside buffer", async () => {
	const p = Float32Array.of(0, 0, 0, 10, 0, 0, 0, 5, 0),
		bin = Buffer.from(p.buffer),
		base = {
			asset: { version: "2.0" },
			scene: 0,
			scenes: [{ nodes: [0] }],
			nodes: [{ mesh: 0 }],
			accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
			bufferViews: [{ buffer: 0, byteLength: 36 }],
		},
		at = [...frameAt(...HERE).e, 0, ...frameAt(...HERE).n, 0, ...frameAt(...HERE).u, 0, ...ecef(...HERE), 1];
	const cloud = await decode(
		glb({ ...base, buffers: [{ byteLength: 36 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }] }, bin),
		at,
		false,
		none,
	);
	assert.equal(cloud.dots[0].count, 3);
	assert.equal(cloud.solids.length, 0);
	const json = Buffer.from(
			JSON.stringify({
				...base,
				buffers: [{ byteLength: 36, uri: "a.bin" }],
				meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
			}),
		),
		up = async (z) =>
			extent(
				(
					await decode(json, at, z, async (u) => {
						assert.equal(u, "a.bin");
						return new Uint8Array(bin);
					})
				).solids[0],
			);
	assert.deepEqual(await up(false), [0, 0, 0, 10, 0, 5]);
	assert.deepEqual(await up(true), [0, 0, 0, 10, 5, 0]);
});
test("volumes", () => {
	const r = bulkOf({ region: [...[139, 35, 140, 36].map((v) => (v * Math.PI) / 180), 0, 100] }, ONE);
	assert.ok(Math.abs(r.r - 72e3) < 2e3, `${r.r}`);
	assert.deepEqual(
		toLonLat(r.c)
			.slice(0, 2)
			.map((v) => Math.round(v * 10) / 10),
		[139.5, 35.5],
	);
	assert.deepEqual(bulkOf({ region: [-Math.PI, -1.5, Math.PI, 1.5, 0, 0] }, ONE).c, [0, 0, 0]);
	assert.equal(
		gapTo(
			[10, 0, 0],
			[
				[2, 0, 0],
				[0, 2, 0],
				[0, 0, 2],
			],
		),
		8,
	);
	assert.equal(
		gapTo(
			[1, 1, 0],
			[
				[2, 0, 0],
				[0, 2, 0],
				[0, 0, 2],
			],
		),
		0,
	);
	assert.deepEqual(["https://a/x/tileset.json", "https://a/rest/x/SceneServer/layers/0", "https://a/x.json"].map(treeKind), [
		"3dtiles",
		"i3s",
		null,
	]);
});
test("an I3S layer", async () => {
	const files = layer([...HERE, 5]);
	extra = Object.fromEntries(Object.entries(files).map(([k, v]) => ["s/SceneServer/layers/0" + (k && "/" + k), v]));
	const t = await open("s/SceneServer?token=k", null, none, "i3s"),
		all = await whole(t);
	assert.equal(t.info.name, "Test scene");
	assert.equal(t.info.credit, "Scene office");
	assert.deepEqual(
		all.map((s) => [s.parent, Math.round(s.px), s.has]),
		[
			[0, 150, true],
			[1, 35682, true],
			[1, 35682, true],
		],
	);
	assert.ok(asked.at(-1).includes("nodepages/1?token=k"));
	assert.deepEqual(extent((await t.tile(1, stop)).solids[0]), [-60, -30, 5, 60, 30, 65]);
	extra["s/SceneServer/layers/0"] = { ...files[""], layerType: "PointCloud" };
	await assert.rejects(open("s/SceneServer", null, none, "i3s"), /I3S layer type/);
	extra = {};
});
test("which tiles are drawn: the parent until all its children are here", () => {
	const o = ecef(...HERE),
		sheet = (id, parent, ge, x = 0, more = {}) => ({
			id,
			parent,
			c: [o[0], o[1], o[2] + x],
			r: 60,
			axes: null,
			ge,
			px: null,
			add: false,
			has: true,
			more: false,
			...more,
		}),
		sent = [],
		mesh = () => ({ bytes: 1e6, destroy() {} }),
		globe = { addMesh: mesh, addPoints: mesh, redraw() {}, credited() {}, on: () => () => {} },
		first = [sheet(1, 0, 40), sheet(2, 1, 0, -50), sheet(3, 1, 0, 50)];
	const s = new Tileset(
			globe,
			{ postMessage: (m) => sent.push(m), terminate() {} },
			{ name: "t", credit: null, bounds: null },
			first,
			false,
			null,
			"en",
			"t.example",
		),
		{ e, n, u } = frameAt(...HERE),
		eye = (d) => ({ pos: o.map((v, i) => v + u[i] * d), fwd: u.map((v) => -v), right: e, up: n, w: 800, h: 600, focal: 800 }),
		here = (id) =>
			s.heard({ type: "tile", id, tile: { solids: [{ center: o, model: null }], dots: [], grids: [], splats: [], credits: [] } });
	s.pick(eye(5000));
	assert.deepEqual(
		sent.map((m) => m.id),
		[1],
	);
	here(1);
	s.pick(eye(5000));
	assert.equal(s.posed.length, 1);
	s.pick(eye(500));
	assert.deepEqual(sent.map((m) => m.id).sort(), [1, 2, 3]);
	assert.equal(s.tiles, 1, "the parent");
	here(2);
	s.pick(eye(500));
	assert.equal(s.posed.length, 1, "still the parent alone");
	assert.ok(s.busy);
	here(3);
	s.pick(eye(500));
	assert.equal(s.posed.length, 2, "both children");
	assert.ok(!s.busy);
	assert.equal(s.credit, "t.example");
	// 枝と中身を同時に頼み、枝が先に届いても、中身は無くならない。中身を頼んで枝が届けば、中身の無いタイルになる
	const both = new Tileset(
		globe,
		{ postMessage() {}, terminate() {} },
		{ name: "t", credit: null, bounds: null },
		[sheet(1, 0, 40, 0, { more: true })],
		false,
		null,
		"en",
	);
	both.pick(eye(500));
	both.heard({ type: "twigs", id: 1, instead: false, twigs: [sheet(2, 1, 0)] });
	both.heard({ type: "tile", id: 1, tile: { solids: [{ center: o, model: null }], dots: [], grids: [], splats: [], credits: [] } });
	both.pick(eye(5000));
	assert.equal(both.tiles, 1);
	assert.ok(!both.busy);
	const found = new Tileset(
		globe,
		{ postMessage() {}, terminate() {} },
		{ name: "t", credit: null, bounds: null },
		[sheet(1, 0, 0)],
		false,
		null,
		"en",
	);
	found.pick(eye(500));
	found.heard({ type: "twigs", id: 1, instead: true, twigs: [sheet(2, 1, 0)] });
	found.pick(eye(500));
	found.heard({ type: "tile", id: 2, tile: { solids: [{ center: o, model: null }], dots: [], grids: [], splats: [], credits: [] } });
	found.pick(eye(500));
	assert.equal(found.posed.length, 1);
	s.pick({ ...eye(500), fwd: u });
	assert.equal(s.tiles, 0, "behind the eye");
	s.pick(eye(5000));
	assert.equal(s.tiles, 1);
});
