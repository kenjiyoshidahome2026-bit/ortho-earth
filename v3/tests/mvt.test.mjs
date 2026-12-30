// MVT の束：焼き手（packages/ortho-core の encodeHpxVt）が書いた物を、MLT と同じ形に読む。道の直しの束（roads-patch）がこの形。
import test from "node:test";
import assert from "node:assert/strict";
import { encodeHpxVt } from "../../packages/ortho-core/src/healpixvt.ts";
import { decode } from "../src/data.ts";
import { decodeMvt } from "../src/mvt.ts";

const tile = encodeHpxVt([
	{
		name: "roads",
		extent: 4096,
		features: [
			{
				type: "line",
				parts: [
					[
						[0, 4096],
						[2048, 1024],
					],
					[
						[-40, 8],
						[0, 0],
						[8, 8],
					],
				],
				props: { kind: "highway", name: "国道414号", layer: -1, is_tunnel: true, w: 2.5 },
			},
		],
	},
	{
		name: "water",
		extent: 4096,
		features: [
			{
				type: "polygon",
				parts: [
					[
						[0, 0],
						[1024, 0],
						[1024, 1024],
					],
				],
				props: { kind: "water" },
			},
			{
				type: "point",
				parts: [
					[
						[1, 2],
						[3, 4],
					],
				],
				props: {},
			},
		],
	},
]);
test("線・面・点と、属性の型", () => {
	const t = decode(tile, true),
		[r] = t.get("roads").features,
		[w, p] = t.get("water").features;
	assert.deepEqual(r.props, { kind: "highway", name: "国道414号", layer: -1, is_tunnel: true, w: 2.5 });
	assert.equal(r.type, 1);
	assert.deepEqual(
		r.parts.map((p) => [...p]),
		[
			[0, 1, 0.5, 0.25],
			[-40 / 4096, 8 / 4096, 0, 0, 8 / 4096, 8 / 4096],
		],
	);
	assert.equal(w.type, 2);
	assert.deepEqual([...w.parts[0]], [0, 0, 0.25, 0, 0.25, 0.25, 0, 0]);
	assert.equal(p.type, 0);
	assert.equal(p.parts.length, 2);
	assert.deepEqual(
		[...p.parts[1]].map((v) => v * 4096),
		[3, 4],
	);
});
test("途中で切れたタイルは、黙って読まずに失敗する", () => {
	assert.throws(() => decodeMvt(tile.subarray(0, tile.length - 5)), /MVT/);
});
