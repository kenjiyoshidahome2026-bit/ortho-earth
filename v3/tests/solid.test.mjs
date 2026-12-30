// 立てた面と模型：高さと色の読み方・網の形・立て方の決まり・模型の置き場所と、縮めた形の解き方・向き。
import test from "node:test";
import assert from "node:assert/strict";
import { MODEL_STRIDE } from "../src/glb.ts";
import { covers, extrude, heightOf, prismsOf, usual } from "../src/extrude.ts";
import { dot, ecef, frameAt, len, sub, toLonLat, unit } from "../src/math.ts";
import { lifted, pack, wishOf } from "../drop/pack.ts";
import { fromModel } from "../drop/solid.ts";
import { modelOf, quaternionAt, timedOf, turnOf } from "../drop/track.ts";
import { around, sized, stand, times } from "../drop/turn.ts";
import { box } from "./make-solids.mjs";

const KM = 1 / 111.32,
	square = (x, y, r) => Float64Array.of(x - r, y - r, x + r, y - r, x + r, y + r, x - r, y + r, x - r, y - r),
	shape = (props, ...parts) => ({ type: 2, parts, props, outer: [0] });
/** 四元数で回す（shaders.ts の turned と同じ式） */
const turned = ([x, y, z, w], v) => {
	const q = [x, y, z],
		d = dot(q, v),
		c = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]],
		k = w * w - dot(q, q);
	return v.map((a, i) => 2 * d * q[i] + k * a + 2 * w * c[i]);
};
const points = (m) => {
	const f = new Float32Array(m.vertices),
		n = MODEL_STRIDE / 4;
	return Array.from({ length: f.length / n }, (_, i) => [...f.subarray(i * n, i * n + 3)]);
};
const near = (a, b, d = 1e-3) =>
	assert.ok(
		a.every((v, i) => Math.abs(v - b[i]) <= d),
		`${a} / ${b}`,
	);

test("高さ：V2 と同じ名前・単位の付いた字・階数は 3 m ずつ・指した属性", () => {
	assert.deepEqual(
		[{ height: "12m" }, { 高さ: "約 8.5" }, { 階数: 4 }, { height: 0, levels: 2 }, { name: "x" }, { pop: 7 }].map((p) => heightOf(p)),
		[12, 8.5, 12, 6, NaN, NaN],
	);
	assert.equal(heightOf({ pop: 7, height: 1 }, "pop"), 7);
});
test("柱：床・色・穴・面が 2 つ以上の地物。高さの無い面と、床より低い面は立てない", () => {
	const two = {
			type: 2,
			props: { height: 30, min_height: 10, fill: "#0f0" },
			outer: [0, 2],
			parts: [square(0, 0, 2), square(0, 0, 1), square(9, 9, 1)],
		},
		l = prismsOf([two, shape({ height: 5, base: 6 }, square(0, 0, 1)), shape({}, square(0, 0, 1))], { scale: 1 }, 3);
	assert.equal(l.length, 2);
	assert.deepEqual([l[0].base, l[0].top, l[0].rgb, l[0].piece, l[0].rings.length, l[1].mid], [10, 30, [0, 255, 0], 3, 2, [9, 9]]);
	assert.deepEqual(
		[
			[1.5, 0],
			[0, 0],
			[3, 0],
		].map((p) => covers(l[0], ...p)),
		[true, false, false],
	);
});
test("網：屋根は上、壁の下は地面の下まで。法線は外向き。広い面の屋根は、地球の丸みに沿う", () => {
	const at = [139.7, 35.7],
		c = ecef(...at),
		{ u } = frameAt(...at),
		[p] = prismsOf([shape({ height: 20 }, square(...at, 0.05 * KM))], { scale: 1 }),
		m = extrude([p], c, { foot: () => 5, under: () => -4 }),
		q = points(m),
		h = q.map((v) => dot(v, u)),
		f = new Float32Array(m.vertices);
	assert.equal(q.length, 4 + 16);
	assert.equal(m.indices.length, 6 + 24);
	assert.ok(Math.abs(Math.max(...h) - 25) < 0.01 && Math.abs(Math.min(...h) - 1) < 0.01);
	for (let i = 4; i < 20; i++) {
		const n = [...f.subarray(i * 9 + 3, i * 9 + 6)];
		assert.ok(Math.abs(len(n) - 1) < 1e-5 && dot(n, q[i]) > 40, `${i}`);
	}
	const [wide] = prismsOf([shape({ height: 100 }, square(...at, 1))], { scale: 1 }),
		roof = extrude([wide], [0, 0, 0], { foot: () => 2000, under: () => 0 }),
		f64 = new Float32Array(roof.vertices);
	let low = Infinity;
	for (let i = 0; i < roof.indices.length; i += 3) {
		const v = [0, 1, 2].map((k) => [...f64.subarray(roof.indices[i + k] * 9, roof.indices[i + k] * 9 + 3)]),
			mid = [0, 1, 2].map((k) => (v[0][k] + v[1][k] + v[2][k]) / 3),
			t = v.map((x) => toLonLat(x)[2]);
		if (Math.min(...t) > 2050) low = Math.min(low, toLonLat(mid)[2]);
	}
	assert.ok(low > 2080, `${low}`);
});
test("立て方：建物の大きさなら地面に、広い面は 2,000 m に浮かせる。URL の望みが勝つ", async () => {
	const { createGeopbf } = await import("geopbf"),
		make = async (r, props = { height: 20 }) =>
			new Uint8Array(
				(
					await createGeopbf()(
						{
							type: "FeatureCollection",
							features: [
								{
									type: "Feature",
									properties: props,
									geometry: {
										type: "Polygon",
										coordinates: [
											Array.from({ length: 5 }, (_, i) => [...square(139.7, 35.7, r).subarray(2 * i, 2 * i + 2)]),
										],
									},
								},
							],
						},
						{ gint: false, nocache: true },
					)
				).arrayBuffer,
			),
		want = (s) => wishOf(new URLSearchParams(s));
	const small = await make(0.1 * KM),
		wide = await make(5 * KM);
	assert.deepEqual(pack(small, "a").raise, { mode: "ground", scale: 1, high: 20, lift: 0 });
	assert.deepEqual(pack(wide, "a").raise, { mode: "plane", scale: 1, high: 20, lift: 2000 });
	assert.equal(pack(wide, "a", undefined, want("extrude=0")).raise, undefined);
	assert.equal(pack(wide, "a", undefined, want("bottom=ground")).raise.mode, "ground");
	assert.deepEqual(pack(await make(5 * KM, { pop: 3 }), "a", undefined, want("extrude=pop,100&bottom=50")).raise, {
		mode: "plane",
		scale: 100,
		high: 300,
		lift: 50,
		key: "pop",
	});
	assert.equal(pack(await make(1, { pop: 3 }), "a").raise, undefined);
	const [l] = lifted(wide, pack(wide, "a").raise),
		h = points(l.model).map((v) => toLonLat(v.map((x, i) => x + l.center[i]))[2]);
	assert.ok(Math.abs(Math.min(...h) - 2000) < 0.1 && Math.abs(Math.max(...h) - 2020) < 0.1);
	assert.ok(usual([]) === 0);
});
test("模型：素と meshopt は同じ形。落とした所に、北を上に、一番低い点を地面に合わせて置く", async () => {
	const at = [139.7, 35.7],
		{ e, n, u } = frameAt(...at),
		a = await fromModel(await box(40, 60, 20), "a.glb", at, true);
	assert.deepEqual([a.at, a.height, a.own, Math.round(a.size)], [at, 0, false, 40]);
	near(turned(a.turn, [1, 0, 0]), e, 1e-9);
	near(turned(a.turn, [0, 1, 0]), n, 1e-9);
	near(turned(a.turn, [0, 0, 1]), u, 1e-9);
	const b = await fromModel(await box(40, 60, 20, "meshopt"), "a.glb", at, true);
	assert.deepEqual(new Set(points(b.model).map(String)), new Set(points(a.model).map(String)));
	assert.equal(b.model.indices.length, 36);
	assert.equal((await fromModel(await box(4, 6, 2, "plain", {}, { translation: [0, -50, 0] }), "a.glb", at)).height, 50);
	const json = Buffer.from(await box(4, 6, 2)),
		jl = json.readUInt32LE(12),
		j = JSON.parse(json.subarray(20, 20 + jl));
	j.buffers[0].uri = "data:application/octet-stream;base64," + json.subarray(28 + jl).toString("base64");
	assert.equal((await fromModel(Buffer.from(JSON.stringify(j)), "a.gltf", at)).model.indices.length, 36);
	j.buffers[0].uri = "a.bin";
	await assert.rejects(fromModel(Buffer.from(JSON.stringify(j)), "a.gltf", at), /outside files/);
	await assert.rejects(fromModel(Buffer.from("{}"), "a.gltf", at), /not a glTF/);
});
test("模型が自分で持つ場所：CESIUM_RTC・地球の中心からの座標・orthoEarth（落とした所が勝つ）", async () => {
	const c = ecef(135, 34, 100),
		rtc = await fromModel(
			await box(40, 60, 20, "plain", { extensions: { CESIUM_RTC: { center: c } }, extensionsRequired: ["CESIUM_RTC"] }),
			"a",
			[0, 0],
			true,
		);
	assert.ok(rtc.own);
	near(rtc.at, [135, 34], 1e-3);
	near(rtc.turn, [0, 0, 0, 1]);
	const far = await fromModel(await box(40, 60, 20, "plain", {}, { translation: [c[0], c[2], -c[1]] }), "a", [0, 0], true);
	near(far.at, [135, 34], 1e-3);
	assert.ok(points(far.model).every((p) => len(p) < 40));
	const { u } = frameAt(...far.at);
	assert.ok(Math.abs(Math.min(...points(far.model).map((p) => dot(p, u))) + far.height) < 0.01);
	const more = { asset: { version: "2.0", extras: { orthoEarth: { anchor: { lon: 140, lat: 36 }, heading: 90 } } } },
		own = await fromModel(await box(4, 6, 2, "plain", more), "a", [0, 0]);
	assert.deepEqual([own.at, own.own], [[140, 36], true]);
	near(turned(own.turn, [0, 1, 0]), frameAt(140, 36).e, 1e-9);
	assert.deepEqual((await fromModel(await box(4, 6, 2, "plain", more), "a", [1, 2], true)).at, [1, 2]);
});
test("CZML の模型：場所・倍率・向き（四元数・進む向き）。相対の道は読まない", () => {
	const p = ecef(139.7, 35.7),
		{ e, n, u } = frameAt(139.7, 35.7),
		props = (m) => ({ name: "m", czml: { model: { gltf: "https://example.com/a.glb", ...m } } }),
		m = modelOf(props({ scale: 3 }));
	assert.equal(modelOf(props({ gltf: "a.glb" })), null);
	assert.deepEqual([m.scale, m.ground], [3, null]);
	assert.equal(modelOf(props({ heightReference: "CLAMP_TO_GROUND" })).ground, "clamp");
	near(
		turned(turnOf(m, p, 0), [0, 1, 0]),
		n.map((v) => v * 3),
		1e-6,
	);
	// glTF の前（+Z）は、網では南（−Y）。東へ進めば東を向く
	const go = { ...m, scale: 1, orientation: { velocityReference: "#position" } };
	near(
		turned(
			turnOf(go, p, 0, (t) => p.map((v, i) => v + e[i] * t)),
			[0, -1, 0],
		),
		e,
		1e-6,
	);
	near(
		turned(
			turnOf(go, p, 0, (t) => p.map((v, i) => v + e[i] * t)),
			[0, 0, 1],
		),
		u,
		1e-6,
	);
	near(turned(turnOf({ ...m, scale: 1, orientation: { unitQuaternion: [0, 0, 0, 1] } }, p, 0), [0, -1, 0]), [1, 0, 0], 1e-9);
	near(
		quaternionAt({ epoch: "1970-01-01T00:00:00Z", unitQuaternion: [0, 0, 0, 0, 1, 10, 0, 0, 1, 0] }, 5000),
		[0, 0, Math.SQRT1_2, Math.SQRT1_2],
		1e-9,
	);
	const { timed, rest } = timedOf(
		[
			{ geometry: { type: "Point", coordinates: [139.7, 35.7] }, properties: props({}) },
			{ geometry: { type: "Point", coordinates: [0, 0] }, properties: {} },
		],
		"a",
	);
	assert.deepEqual([timed.stills.length, timed.tracks.length, rest.length, timed.clock.end], [1, 0, 1, 0]);
	near(timed.bounds, [139.7, 35.7, 139.7, 35.7], 1e-9);
});
test("四元数：掛け算の順と倍率", () => {
	const q = times(stand(10, 20), around([0, 0, 1], 90));
	near(turned(q, [1, 0, 0]), frameAt(10, 20).n, 1e-9);
	near(
		turned(sized(q, 4), [0, 0, 1]),
		frameAt(10, 20).u.map((v) => v * 4),
		1e-9,
	);
	assert.ok(len(unit(sub([2, 0, 0], [0, 0, 0]))) === 1);
});
