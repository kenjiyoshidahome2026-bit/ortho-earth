// 円盤の束の読み方（drop/surfels.ts）
import assert from "node:assert/strict";
import test from "node:test";
import { discsOf, framesOf, turnOf } from "../drop/surfels.ts";
import { surfelTile } from "./make-surfels.mjs";

test("surfels: frames, the 96 bits of a disc, and its direction", () => {
	const rot = 2 | (15 << 2) | (30 << 7) | (0 << 12),
		tile = surfelTile([{ u: 8191 / 8192, v: 4097 / 8192, z: 100, rgb: [63, 1, 33], sizes: [127, 64, 1], rot }], { size: 1 }),
		frames = framesOf(tile),
		d = discsOf(frames.get(0xd0));
	assert.deepEqual([...frames.keys()], [0x7e, 0xd0, 0xd1]);
	assert.deepEqual([d.n, d.alpha, d.u[0] * 8192, d.v[0] * 8192, d.z[0]], [1, 255, 8191, 4097, 100]);
	[127, 64, 1].forEach((c, k) => assert.ok(Math.abs(d.s[k] / 2 ** (-6 + c / 6) - 1) < 1e-6));
	assert.equal(d.rot[0], rot);
	assert.equal(d.rgb[0], 63 | (1 << 6) | (33 << 12));
	// 束の軸（東・南・上）の (x, y, z) = (√½, 0, −√½) は、東・北・上では x と z の符号が替わる
	turnOf(rot).forEach((v, i) => assert.ok(Math.abs(v - [-Math.SQRT1_2, 0, Math.SQRT1_2, 0][i]) < 1e-3));
	assert.throws(() => framesOf(tile.subarray(0, tile.length - 1)), /past the tile/);
	assert.throws(() => discsOf(frames.get(0xd0).subarray(0, 50)), /length/);
});
