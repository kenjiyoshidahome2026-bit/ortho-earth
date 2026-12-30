// 海岸の束：タイルの作り（tools/make-coast.mjs）と、読む側の選び方（src/data.ts）。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { Data, decode } from "../src/data.ts";
import { encodeTile } from "@maplibre/mlt";
import { EXT, feature, layer, writeBundle } from "../tools/bundle.mjs";
import { STEP, tilesOf } from "../tools/make-coast.mjs";

const S = EXT * STEP,
	box = (x0, y0, x1, y1) => [
		[x0, y0],
		[x1, y0],
		[x1, y1],
		[x0, y1],
	];
const earth = (bytes) => decode(bytes).get("earth").features;
const area = (f) =>
	Math.abs(
		f.parts.reduce((s, p) => {
			let a = 0;
			for (let i = 0; i < p.length; i += 2) {
				const j = (i + 2) % p.length;
				a += p[i] * p[j + 1] - p[j] * p[i + 1];
			}
			return s + a / 2;
		}, 0),
	);
const kid = (t, x, y) => t.kids.find((k) => k[0] === x && k[1] === y);

test("重なる 2 枚の陸は溶けて、間に線が残らない。防波堤の角は残る", () => {
	const pier = box(S / 2 + 100, 5000, S / 2 + 2100, 5030); // 780 m × 12 m
	const t = tilesOf([[box(0, 0, 10000, S)], [box(9990, 0, S / 2, S)], [pier]]);
	assert.ok(t.shore && !t.failed);
	const [f, ...more] = earth(t.coarse);
	assert.equal(more.length, 0);
	assert.ok(Math.abs(area(f) - 0.5) < 0.001);
	assert.equal(kid(t, 0, 0), undefined, "海岸から離れた子は置かない");
	const p = earth(kid(t, 4, 1)[2])[0];
	assert.ok(Math.abs(area(p) - (2000 * 30) / EXT ** 2) < 1e-4, `${area(p)}`);
	assert.deepEqual(
		new Set(
			Array.from({ length: 5 }, (_, i) =>
				p.parts[0]
					.slice(2 * i, 2 * i + 2)
					.map((v) => v * EXT)
					.join(),
			),
		),
		new Set(["100,904", "2100,904", "2100,934", "100,934"]),
		"四角のまま",
	);
	assert.ok(area(earth(kid(t, 3, 5)[2])[0]) > 0.999, "海岸の隣の全部陸");
	assert.equal(earth(kid(t, 4, 6)[2])[0].type, 0, "海岸の隣の全部海は点 1 つ");
});
test("全部陸・穴（湖のように抜けた海）", () => {
	assert.deepEqual(tilesOf([[box(0, 0, 20000, S)], [box(19990, 0, S, S)]]), { shore: false, full: true, failed: false });
	const t = tilesOf([[box(0, 0, S, S), box(6000, 6000, 7000, 7000).reverse()]]);
	assert.ok(Math.abs(area(earth(kid(t, 1, 1)[2])[0]) - (1 - 1000 ** 2 / EXT ** 2)) < 1e-4);
});
test("読む側：在る一番細かい段の海岸を使い、無い所と読めない時は地図の束の陸", async () => {
	const dir = mkdtempSync(tmpdir() + "/coast-"),
		at = pathToFileURL(dir + "/"),
		tile = (order, npix, w) => ({
			order,
			npix,
			bytes: encodeTile(layer("earth", [feature("Polygon", [box(0, 0, w, EXT).map(([x, y]) => ({ x, y }))], { kind: "earth" })])),
		});
	const about = { made: "x", kind: "vector", format: "mlt", extent: EXT, layers: ["earth"], attribution: "" };
	writeBundle(new URL("map/", at), { ...about, minOrder: 8, maxOrder: 8 }, [tile(8, 7, 1000)], true);
	writeBundle(
		new URL("coast/", at),
		{ ...about, minOrder: 9, maxOrder: 12, orderStep: 3 },
		[tile(9, 28, 2000), tile(12, 28 * 64, 3000)],
		true,
	);
	const real = globalThis.fetch;
	globalThis.fetch = async (u, o) => {
		let all;
		try {
			all = readFileSync(new URL(String(u).replace("http://test/", "").split("?")[0], at));
		} catch {
			return new Response(null, { status: 404 });
		}
		const r = /bytes=(\d+)-(\d+)/.exec(new Headers(o?.headers).get("range") ?? "");
		return r ? new Response(all.subarray(+r[1], +r[2] + 1), { status: 206 }) : new Response(all);
	};
	try {
		const src = { map: ["http://test/map/"], dem: null, places: null, buildings: [] },
			seen = async (d, o, n) => {
				const l = (await d.layers(o, n)).get("earth");
				return [l.order, Math.round(l.data.features[0].box[2] * EXT)];
			};
		const d = new Data({ ...src, coast: "http://test/coast/" });
		assert.deepEqual((await d.open()).problems, []);
		assert.deepEqual(await seen(d, 13, 28 * 256), [12, 3000]);
		assert.deepEqual(await seen(d, 12, 28 * 64 + 1), [9, 2000]);
		assert.deepEqual(await seen(d, 12, 29 * 64), [8, 1000]);
		assert.deepEqual(await seen(d, 8, 7), [8, 1000]);
		const e = new Data({ ...src, coast: "http://test/none/" });
		assert.equal((await e.open()).problems.length, 1);
		assert.deepEqual(await seen(e, 12, 28 * 64), [8, 1000]);
	} finally {
		globalThis.fetch = real;
		rmSync(dir, { recursive: true });
	}
});
