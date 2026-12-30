import test from "node:test";
import assert from "node:assert/strict";
import { openGlb, readGltf, mul } from "../src/glb.ts";
import { bend, inverse, resize, rigOf, sample } from "../drop/rig.ts";
import { mover } from "./make-moves.mjs";

const load = (...a) => {
	const b = mover(...a),
		g = openGlb(b),
		r = readGltf(g, null);
	return { r, rig: rigOf(g, r.read, r.spans, r.vertices, r.origin) };
};
const near = (a, b, e = 1e-4) =>
	assert.ok(
		a.every((v, i) => Math.abs(v - b[i]) < e),
		`${a} / ${b}`,
	);
test("補間：線形・段・三次・回転は短い方へ。範囲の外は端の値", () => {
	const t = Float64Array.from([0, 2]),
		v = Float64Array.from([0, 0, 0, 4, 2, 0]),
		at = (how, values, u, path = "translation") => sample({ path, how, times: t, values }, u);
	near(at("LINEAR", v, 1), [2, 1, 0]);
	near(at("LINEAR", v, -1), [0, 0, 0]);
	near(at("LINEAR", v, 9), [4, 2, 0]);
	near(at("STEP", v, 1.9), [0, 0, 0]);
	const cubic = Float64Array.from([0, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 2, 0, 0, 0, 0, 0]);
	near(at("CUBICSPLINE", cubic, 0), [0, 0, 0]);
	near(at("CUBICSPLINE", cubic, 2), [2, 0, 0]);
	near(at("CUBICSPLINE", cubic, 1), [1, 0, 0]);
	const q = Float64Array.from([0, 0, 0, 1, 0, 0, -Math.SQRT1_2, -Math.SQRT1_2]);
	near(at("LINEAR", q, 1, "rotation"), [0, 0, Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)]);
});
test("逆行列。つぶれた行列は null", () => {
	const m = [0, 2, 0, 0, -1, 0, 0, 0, 0, 0, 3, 0, 5, 6, 7, 1];
	near(mul(m, inverse(m)), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
	assert.equal(inverse([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), null);
});
for (const how of [{}, { skin: true }, { bare: true }])
	test(`動く箱だけが動き、頭では元のまま ${JSON.stringify(how)}`, () => {
		const { rig, r } = load(10, 30, how),
			out = rig.rest.slice(),
			at = (t) => {
				bend(rig, rig.clips[0], t, out);
				return (i) => Array.from(out.subarray(9 * i, 9 * i + 6));
			},
			n = out.length / 9,
			still = (i) => Array.from(new Float32Array(r.vertices).subarray(9 * i, 9 * i + 6)),
			up = how.skin ? 10 : 0;
		assert.equal(rig.clips[0].duration, 2);
		const a = at(0);
		for (let i = 0; i < n; i++) {
			const w = still(i);
			if (i >= n / 2) w[2] += up;
			near(a(i), w);
		}
		const b = at(1);
		for (let i = 0; i < n; i++) {
			const w = still(i);
			if (i >= n / 2) {
				w[0] += 15;
				w[2] += up;
			}
			near(b(i), w);
		}
		const twice = resize(rig, 2),
			big = twice.rest.slice();
		bend(twice, twice.clips[0], 1, big);
		for (let i = 0; i < n; i++)
			near(
				Array.from(big.subarray(9 * i, 9 * i + 3)),
				b(i)
					.slice(0, 3)
					.map((v) => 2 * v),
				1e-3,
			);
	});
test("節の番号でない行き先（__proto__ など）は読まない", () => {
	const b = mover(10, 30),
		g = openGlb(b),
		r = readGltf(g, null);
	g.json.animations[0].channels.push({ sampler: 0, target: { node: "__proto__", path: "translation" } });
	const rig = rigOf(g, r.read, r.spans, r.vertices, r.origin);
	assert.equal(rig.clips[0].channels.length, 1);
	bend(rig, rig.clips[0], 1, rig.rest.slice());
	assert.equal([].translation, undefined);
});
