// 3D Tiles の属性：番号と表の読み方（1.0 の batch table・1.1 の metadata）、色分けの式、押した地物、塗り直し。
import assert from "node:assert/strict";
import { test } from "node:test";
import { MODEL_STRIDE } from "../src/glb.ts";
import { decode } from "../drop/tile3d.ts";
import { ONE } from "../drop/volume.ts";
import { Kept } from "../drop/kept.ts";
import { batchTable, entity, NONE } from "../drop/traits.ts";
import { byName, formula, fromCesium } from "../drop/tint.ts";
import { Tree } from "../drop/tree.ts";
import { b3dm, meta, tileset } from "./make-traits.mjs";

const none = async () => {
		throw new Error("none");
	},
	colorAt = (v, i) => [...new Uint8Array(v, i * MODEL_STRIDE + 32, 3)],
	placeAt = (v, i) => [...new Float32Array(v, i * MODEL_STRIDE, 3)];
test("a batch table and a property table", async () => {
	for (const [b, more] of [
		[b3dm(), {}],
		[meta(), { tall: true, size: [5, 6] }],
	]) {
		const {
				solids: [s],
			} = await decode(b, ONE, false, none),
			n = s.model.vertices.byteLength / MODEL_STRIDE;
		assert.equal(s.rows.length, n);
		assert.deepEqual([...new Set(s.rows)].sort(), [0, 1, 2]);
		assert.deepEqual({ ...s.traits.props(s.rows[n - 1]) }, { height: 100, kind: "office", name: "丙", ...more });
		const f = new Float32Array(s.model.vertices),
			tops = [0, 0, 0];
		s.rows.forEach((r, i) => {
			tops[r] = Math.max(tops[r], f[i * 9 + 2] + s.center[2]);
		});
		assert.deepEqual(tops.map(Math.round), [20, 60, 100], "the numbers follow the vertices");
	}
});
test("the hierarchy of an old batch table, and values in the JSON", () => {
	const t = batchTable(
		{
			id: [7, 8],
			extensions: {
				"3DTILES_batch_table_hierarchy": {
					instancesLength: 3,
					classIds: [0, 0, 1],
					parentIds: [2, 2, 2],
					classes: [
						{ name: "door", length: 2, instances: { wide: [1, 2] } },
						{ name: "house", length: 1, instances: { owner: ["K"], wide: [9] } },
					],
				},
			},
		},
		new Uint8Array(),
		2,
	);
	assert.deepEqual(
		{ ...t.columns },
		{
			id: [7, 8],
			wide: [1, 2],
			owner: ["K", "K"],
			__class: ["door", "door"],
			__classes: [
				["door", "house"],
				["door", "house"],
			],
		},
	);
	const bin = new Uint8Array(new Float32Array([1.5, 2.5]).buffer);
	assert.deepEqual(batchTable({ h: { byteOffset: 0, componentType: "FLOAT", type: "SCALAR" } }, bin, 2).columns.h, [1.5, 2.5]);
	const schema = {
		classes: {
			c: {
				properties: {
					a: { type: "SCALAR", componentType: "UINT8", normalized: true, scale: 2 },
					b: { type: "STRING", default: "x" },
					n: { type: "SCALAR", noData: -1 },
				},
			},
		},
	};
	assert.deepEqual(entity({ class: "c", properties: { a: 255, n: -1 } }, schema), { a: 2, b: "x" });
});
test("the styling language", () => {
	const v = (s, p = {}) => formula(s)(p);
	assert.equal(v("${a} * 2 + 1 > 4 && !${b}", { a: 2, b: 0 }), true);
	assert.equal(v("${feature['x y']} === 'q' ? 1 : -2", { "x y": "q" }), 1);
	assert.equal(v("10 - 2 - 3"), 5);
	assert.equal(v("Math.max(1, clamp(9, 0, 5)) + abs(-1)"), 6);
	assert.equal(v("'a' + 1"), "a1");
	assert.deepEqual(v("color('red', 0.5)"), [1, 0, 0, 0.5]);
	assert.deepEqual(
		v("hsl(1/3, 1, 0.5)").map((c) => +c.toFixed(3)),
		[0, 1, 0, 1],
	);
	assert.equal(v("isClass('house')", { __classes: ["door", "house"] }), true);
	assert.equal(v("${toString}"), undefined, "nothing from the prototype");
	for (const s of ["regExp('a')", "1 +", "(1", "a.b", "1 2", "${a} =~ 1", "constructor('x')", "Math.constructor(1)"])
		assert.throws(() => formula(s), /style/, s);
	const t = fromCesium({
		defines: { tall: "${height} > 50" },
		color: {
			conditions: [
				["${tall}", "color('#ff0000')"],
				["${kind} === 'shop'", "rgb(0, 128, 255)"],
			],
		},
		show: "${kind} !== 'shed'",
	});
	assert.deepEqual(t({ height: 60 }), [255, 0, 0]);
	assert.deepEqual(t({ height: 1, kind: "shop" }), [0, 128, 255]);
	assert.equal(t({ height: 1, kind: "house" }), null);
	assert.equal(t({ kind: "shed" }), false);
	assert.throws(() => fromCesium({ defines: { a: "${b}", b: "${a}" }, color: "${a}" }), /itself/);
	assert.throws(() => fromCesium({}), /no color/);
	const c = byName("h", { lo: 0, hi: 10, words: false });
	assert.deepEqual(c({ h: 0 }), [0x44, 0x01, 0x54]);
	assert.deepEqual(c({ h: 10 }), [0xfd, 0xe7, 0x25]);
	assert.deepEqual(c({}), [150, 150, 150]);
	const w = byName("k", { lo: 0, hi: 0, words: true });
	assert.deepEqual(w({ k: "a" }), w({ k: "a" }));
});
test("painting, hiding and pressing", async () => {
	const k = new Kept(),
		tile = await decode(b3dm(), ONE, false, none),
		{ rows } = tile.solids[0],
		center = tile.solids[0].center,
		bare = tile.solids[0].model.vertices.slice(0);
	k.take(5, tile);
	assert.equal(tile.solids[0].rows, undefined, "not sent to the page");
	assert.deepEqual(k.legend, { names: ["height", "kind", "name"], range: null });
	const one = (r) => rows.indexOf(r),
		[byHeight] = await k.use({ by: "height" });
	assert.deepEqual(k.legend.range, [20, 100]);
	assert.deepEqual(colorAt(byHeight.vertices, one(0)), [0x44, 0x01, 0x54]);
	assert.deepEqual(colorAt(byHeight.vertices, one(2)), [0xfd, 0xe7, 0x25]);
	const hit = (x) => k.hit([x - center[0] + center[0], 0, 500], [0, 0, -1], [5], 1e4);
	assert.equal(hit(60).props.name, "丙");
	assert.equal(hit(0).props.kind, "shop");
	assert.equal(hit(30), null, "between them");
	assert.equal(k.hit([60, 0, 500], [0, 0, -1], [5], 300), null, "behind the ground");
	assert.equal(k.hit([60, 0, 500], [0, 0, -1], [4], 1e4), null, "not drawn");
	const { spot } = hit(60),
		[marked] = k.choose(spot);
	assert.notDeepEqual(colorAt(marked.vertices, one(2)), colorAt(byHeight.vertices, one(2)));
	const [back] = k.choose(null);
	assert.deepEqual(new Uint8Array(back.vertices), new Uint8Array(byHeight.vertices));
	const [cut] = await k.use({ style: { show: "${height} < 90" } });
	assert.deepEqual(placeAt(cut.vertices, one(2)), [0, 0, 0]);
	assert.deepEqual(placeAt(cut.vertices, one(1)), placeAt(bare, one(1)));
	assert.equal(hit(60), null, "what is hidden is not pressed");
	await assert.rejects(k.use({ style: { color: "nope(" } }), /style/);
	const [plain] = await k.use(null);
	assert.deepEqual(new Uint8Array(plain.vertices), new Uint8Array(bare));
	k.free(5);
	assert.deepEqual(k.repaint(), []);
	const next = await decode(b3dm({ height: [0, 1, 200] }), ONE, false, none);
	await k.use({ by: "height" });
	assert.equal(k.take(6, next), true, "a wider range repaints the rest");
	assert.deepEqual(k.legend.range, [0, 200]);
});
test("points of a point cloud can be hidden and coloured", async () => {
	const pad = (b) => Buffer.concat([b, Buffer.alloc((8 - (b.length % 8)) % 8, 32)]),
		J = pad(Buffer.from(JSON.stringify({ POINTS_LENGTH: 3, POSITION: { byteOffset: 0 } }))),
		p = Buffer.concat([Buffer.from(Float32Array.from([0, 0, 0, 1, 0, 0, 2, 0, 0]).buffer), Buffer.alloc(4)]),
		T = pad(Buffer.from(JSON.stringify({ kind: [2, 6, 2] }))),
		h = Buffer.alloc(28);
	h.write("pnts");
	[1, 28 + J.length + p.length + T.length, J.length, p.length, T.length, 0].forEach((v, i) => h.writeUInt32LE(v, 4 + 4 * i));
	const k = new Kept(),
		t = await decode(new Uint8Array(Buffer.concat([h, J, p, T])), ONE, false, none);
	assert.deepEqual([...t.dots[0].rows], [0, 1, 2]);
	k.take(1, t);
	const [q] = await k.use({ style: { show: "${kind} === 2", color: "color('lime')" } });
	assert.equal(q.count, 2);
	assert.deepEqual([...new Uint8Array(q.dots, 12, 3)], [0, 255, 0]);
});
test("values written in the tileset belong to the whole content", async () => {
	const schema = {
			classes: {
				set: { properties: { city: { type: "STRING" } } },
				tile: { properties: { year: { type: "SCALAR", componentType: "UINT16" } } },
			},
		},
		J = tileset([139.7, 35.6], 0, "a.b3dm", {
			top: { schema, metadata: { class: "set", properties: { city: "T" } } },
			root: { metadata: { class: "tile", properties: { year: 2020 } } },
		}),
		was = globalThis.fetch;
	globalThis.fetch = async (u) => new Response(String(u).endsWith(".json") ? JSON.stringify(J) : b3dm({}));
	try {
		const t = await Tree.open({ tree: "https://t.example/t.json", kind: "3dtiles", lift: 0 }, none),
			{
				solids: [s],
			} = await t.tile(t.first[0].id, new AbortController().signal);
		assert.ok(!s.rows.includes(NONE));
		assert.deepEqual(s.traits.props(s.rows[0]), { city: "T", year: 2020 });
	} finally {
		globalThis.fetch = was;
	}
});
