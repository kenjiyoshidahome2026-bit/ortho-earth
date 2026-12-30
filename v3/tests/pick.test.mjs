// 建物を選ぶ：半直線の当たり・手前の棟が勝つ・立つ前は足形に当たる・札の言葉。
import test from "node:test";
import assert from "node:assert/strict";
import { lonLatToNest } from "equaltiles";
import { describe, findName } from "../app/pick.ts";
import { tileCenter } from "../src/ground.ts";
import { along, ecef, sub, tilePoint, toLonLat, unit } from "../src/math.ts";
import { hitSphere, pickBuilding } from "../src/pick.ts";

const O = 12,
	ID = lonLatToNest(139.7, 35.7, O),
	at = tilePoint(O, ID),
	place = (x, y, h) => ecef(...at(x, y), h);
const box = (x, y, r = 0.01) => new Float32Array([x - r, y - r, x + r, y - r, x + r, y + r, x - r, y + r]);
const house = (ring, props) => ({ type: 2, props, parts: [ring], box: [ring[0], ring[1], ring[4], ring[5]] });
const mesh = {
	xy: Float32Array.of(0.7, 0.5, 0.72, 0.5, 0.72, 0.52),
	z: Float32Array.of(30, 30, 30),
	tris: Uint32Array.of(0, 1, 2),
	ground: 10,
	props: () => ({ source: "plateau" }),
};
const data = {
	heights: async () => ({ at: () => 10 }),
	buildings: async () =>
		new Map([
			[
				"buildings",
				{
					features: [
						house(box(0.4, 0.5), { height: 200, ground: 10, name: "A" }),
						house(box(0.5, 0.5), { height: 20, ground: 10 }),
						house(box(0.6, 0.5), { ground: 10 }),
					],
					meshes: [],
				},
			],
			["buildings3d", { features: [], meshes: [mesh] }],
		]),
};
const look = (from, to, stand = 0, far = 1e6) =>
	pickBuilding(data, { order: O, npix: ID, eye: from, dir: unit(sub(to, from)), stand, far });

test("真上から：下に在る棟だけに当たる。無い所は null。束に高さが無ければ null", async () => {
	const down = (x, y) => look(place(x, y, 2000), place(x, y, 0));
	const a = await down(0.4, 0.5),
		b = await down(0.502, 0.503),
		m = await down(0.715, 0.507);
	assert.equal(a.building.props.name, "A");
	assert.ok(Math.abs(a.t - 1790) < 1, a.t);
	assert.equal(b.building.height, 20);
	assert.equal((await down(0.6, 0.5)).building.height, null);
	assert.equal(await down(0.45, 0.5), null);
	assert.deepEqual([m.building.layer, m.building.height, m.building.props.source], ["buildings3d", 30, "plateau"]);
});
test("横から：手前の高い棟が勝つ。立つ前は隠さない。地面より遠い棟には当たらない", async () => {
	const eye = place(0.3, 0.5, 60),
		to = place(0.5, 0.5, 12);
	assert.equal((await look(eye, to)).building.props.name, "A");
	const low = [place(0.45, 0.5, 20), place(0.56, 0.5, 20)];
	assert.equal((await look(...low)).building.height, 20);
	assert.equal(await look(...low, 150), null);
	assert.equal(await look(eye, to, 0, 50), null);
	const down = [place(0.502, 0.503, 2000), place(0.502, 0.503, 0)];
	assert.equal((await look(...down, 150)).building.height, 20); // 立つ前の足形
	assert.equal(await look(...down, -150), null); // 足形も出ていない
});
test("足形の形から名前を引く。球の外は通らない", async () => {
	const { shape } = (await look(place(0.4, 0.5, 2000), place(0.4, 0.5, 0))).building,
		named = { p: [at(0.401, 0.503)], name: "塔", names: { en: "Tower" } };
	assert.equal(findName(shape, { buildings: [{ p: [at(0.45, 0.5)] }, named] }), named);
	assert.equal(findName(shape, { buildings: [{ p: [at(0.415, 0.5)] }] }), null);
	const c = tileCenter(O, ID),
		up = unit(c),
		[lon] = toLonLat(c);
	assert.ok(lon > 139);
	assert.equal(hitSphere(along(c, up, 100), up, c, 50), Infinity);
	assert.equal(hitSphere(along(c, up, 100), [-up[0], -up[1], -up[2]], c, 50) > 49, true);
});
test("札：名前と高さ・同じライセンスはまとめる・煙突・知らない出どころ", () => {
	const t = (s) => ({ Building: "建物", Chimney: "煙突", "GSI Japan": "国土地理院" })[s] ?? s,
		src = { gsi: { name: "GSI", license: "CC BY 4.0" }, plateau: { name: "MLIT", license: "CC BY 4.0" } },
		b = (height, props = {}, layer = "buildings") => ({ height, props, layer, shape: new Float64Array() });
	const d = describe(b(234.6, { source: "gsi+plateau" }), src, t, "ja");
	assert.equal(d.title, "建物 \u2066(235 m)\u2069");
	assert.equal(d.from, "国土地理院 · PLATEAU（CC BY 4.0）");
	assert.equal(d.full, "GSI · CC BY 4.0\nMLIT · CC BY 4.0");
	assert.equal(describe(b(null), src, t, "ja").title, "建物");
	assert.equal(describe(b(80), src, t, "ja", { p: [], kind: "chimney" }).title.slice(0, 2), "煙突");
	assert.equal(describe(b(9, { source: "unknown" }), src, t, "ja").from, "");
	assert.equal(describe(b(9, { source: "constructor" }), src, t, "en").from, "constructor");
	assert.equal(
		describe(b(300), src, t, "en", { p: [], name: "塔", names: { en: "Tower" } }, { local: "ja", buildings: [] }).title.slice(0, 5),
		"Tower",
	);
});
