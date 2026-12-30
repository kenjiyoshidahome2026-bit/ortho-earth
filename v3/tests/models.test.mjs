// 建物の細かい形：目録の確かめ・近い順に選ぶ・外形の内外・GLB の読み方・隠す三角形。
import test from "node:test";
import assert from "node:assert/strict";
import { lonLatToNest } from "equaltiles";
import { within } from "../src/footprint.ts";
import { MODEL_STRIDE, originOf, readGlb } from "../src/glb.ts";
import { ecef, frameAt, sub, tilePoint } from "../src/math.ts";
import { chooseModels, modelItems } from "../src/models.ts";
import { hideBuildings } from "../src/pick.ts";
import { MODELS3 } from "../src/style.ts";

const square = (x, y, r) => [
	[x - r, y - r],
	[x + r, y - r],
	[x + r, y + r],
	[x - r, y + r],
];
const item = (lon, o = {}) => ({
	file: "12/0123456789abcdef.glb",
	bytes: 1000,
	triangles: 10,
	lon,
	lat: 35,
	ground: 5,
	height: 20,
	bbox: [lon - 1e-4, 35 - 1e-4, lon + 1e-4, 35 + 1e-4],
	footprint: [[square(lon, 35, 1e-4)]],
	...o,
});

test("目録：形の合わない行と、置き場の外を指す道を捨てる。版が違えば断る", () => {
	assert.equal(
		modelItems({
			version: 1,
			items: [
				item(139),
				item(139, { file: "../x.glb" }),
				item(139, { file: "https://example.com/12/0123456789abcdef.glb" }),
				item("139"),
				item(139, { bbox: [1, 2] }),
				null,
			],
		}).length,
		1,
	);
	assert.throws(() => modelItems({ version: 2, items: [] }));
	assert.throws(() => modelItems(null));
});
test("近い順に選び、引くと出さない。大き過ぎる棟は飛ばして、次の棟を入れる", () => {
	const near = item(139.0005),
		far = item(139.004),
		out = item(139.02),
		big = item(139.001, { bytes: MODELS3.bytes }),
		at = { lon: 139, lat: 35, zoom: 18 };
	assert.deepEqual(chooseModels([out, far, big, near], at), [near, far]);
	assert.deepEqual(chooseModels([near], { ...at, zoom: 16.9 }), []);
	assert.equal(
		chooseModels(
			Array.from({ length: 60 }, () => near),
			at,
		).length,
		MODELS3.max,
	);
});
test("外形：中・外・穴", () => {
	const f = [[square(0, 0, 2), square(0, 0, 1)], [square(9, 9, 1)]];
	assert.deepEqual(
		[
			[1.5, 0],
			[0, 0],
			[3, 0],
			[9, 9],
		].map((p) => within(f, ...p)),
		[true, false, false, true],
	);
});

const glb = (json, bin) => {
	const pad = (a, c) => Buffer.concat([a, Buffer.alloc(-a.length & 3, c)]),
		j = pad(Buffer.from(JSON.stringify(json)), 32),
		b = pad(bin, 0),
		u = (...v) => Buffer.from(Uint32Array.from(v).buffer);
	return new Uint8Array(Buffer.concat([u(0x46546c67, 2, 28 + j.length + b.length, j.length, 0x4e4f534a), j, u(b.length, 0x004e4942), b]));
};
const pos = Buffer.from(Float32Array.of(0, 0, 0, 10, 0, 0, 0, 5, 0).buffer),
	base = {
		scene: 0,
		scenes: [{ nodes: [0] }],
		nodes: [{ mesh: 0 }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
		accessors: [{ bufferView: 0, componentType: 5126, type: "VEC3", count: 3 }],
		bufferViews: [{ byteLength: 36 }],
	};
const spot = { lon: 139.7, lat: 35.7, ground: 5 },
	read = (j) => {
		const m = readGlb(glb({ ...base, ...j }, pos), spot),
			v = new Float32Array(m.vertices);
		return { m, p: (i) => [...v.subarray(i * 9, i * 9 + 3)], n: (i) => [...v.subarray(i * 9 + 3, i * 9 + 6)] };
	};
const close = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-3, `${a} is not ${b}`));

test("GLB：東・上・南の向きで地球に置く。法線が無ければ面の向き。入れ子の移動と拡大も効く", () => {
	const { e, n, u } = frameAt(spot.lon, spot.lat),
		a = read({});
	assert.equal(a.m.vertices.byteLength, 3 * MODEL_STRIDE);
	assert.deepEqual(a.m.parts, [{ first: 0, count: 3, image: -1 }]);
	close(
		a.p(1),
		e.map((v) => v * 10),
	);
	close(
		a.p(2),
		u.map((v) => v * 5),
	);
	close(
		a.n(0),
		n.map((v) => -v),
	);
	close(sub(originOf(spot), ecef(139.7, 35.7, 5)), [0, 0, 0]);
	const b = read({
		nodes: [
			{ children: [1], translation: [0, 3, 0] },
			{ mesh: 0, scale: [2, 1, 1], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
		],
	}); // +90° 回すと東は北へ
	close(
		b.p(1),
		n.map((v, i) => v * 20 + u[i] * 3),
	);
	close(b.n(0), e);
});
test("GLB：読めない物は断る", () => {
	assert.throws(() => read({ extensionsRequired: ["KHR_draco_mesh_compression"] }), /draco/);
	assert.throws(() => read({ meshes: [{ primitives: [{ mode: 1, attributes: { POSITION: 0 } }] }] }));
	assert.throws(() => read({ accessors: [{ ...base.accessors[0], sparse: {} }] }));
	assert.throws(() => readGlb(new Uint8Array(40), spot));
});
test("外形の中に真ん中が在る棟の三角形だけを隠す", async () => {
	const O = 12,
		ID = lonLatToNest(139.7, 35.7, O),
		at = tilePoint(O, ID),
		house = (x) => {
			const r = 0.01,
				ring = Float32Array.of(x - r, 0.5 - r, x + r, 0.5 - r, x + r, 0.5 + r, x - r, 0.5 + r);
			return { type: 2, props: { height: 20, ground: 10 }, parts: [ring], box: [x - r, 0.5 - r, x + r, 0.5 + r] };
		};
	const data = {
			heights: async () => ({ at: () => 10 }),
			buildings: async () => new Map([["buildings", { features: [house(0.3), house(0.6)] }]]),
		},
		[lon, lat] = at(0.6, 0.5);
	const [hit, miss] = await hideBuildings(data, O, ID, [[[square(lon, lat, 1e-5)]], [[square(lon + 1, lat, 1e-5)]]]);
	assert.equal(hit.length, 1);
	assert.ok(hit[0][0] > 0 && hit[0][1] > 0);
	assert.deepEqual(miss, []);
});
