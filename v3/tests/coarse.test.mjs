import assert from "node:assert/strict";
import { test } from "node:test";
import { COARSE, COARSE_BODY, keepCoarse, keptPicture } from "../src/coarse.ts";

const shelf = () => {
	const m = new Map(),
		swept = [];
	return {
		m,
		swept,
		get: async (k) => m.get(String(k)),
		put: async (k, b) => {
			m.set(String(k), b);
		},
		sweep: async (...a) => {
			swept.push(a);
		},
	};
};
const bundle = (kind, made = "2026-12-16", asked = []) => ({
	kind,
	catalog: { made, bytes: 9 },
	asked,
	tile: async (k, n) => {
		asked.push(k + "/" + n);
		return n === 7 ? null : new Uint8Array([k, n]);
	},
});

test("coarse tiles are read from the shelf the second time, fine ones are not", async () => {
	const s = shelf();
	for (const kind of ["raster-dem", "raster"]) {
		const top = COARSE[kind],
			a = keepCoarse(bundle(kind), kind + "/", s);
		await a.tile(top, 5);
		await a.tile(top + 1, 5);
		await a.tile(top, 7);
		const b = keepCoarse(bundle(kind), kind + "/", s);
		assert.deepEqual([...(await b.tile(top, 5))], [top, 5]);
		await b.tile(top + 1, 5);
		assert.equal(await b.tile(top, 7), null);
		assert.deepEqual(b.asked, [`${top + 1}/5`, `${top}/7`]);
	}
});
test("another world keeps its colours to a coarser order", async () => {
	const s = shelf(),
		top = COARSE_BODY.raster;
	assert.ok(top < COARSE.raster);
	assert.equal(COARSE_BODY["raster-dem"], COARSE["raster-dem"]);
	for (let i = 0; i < 2; i++) {
		const b = keepCoarse(bundle("raster"), "mars/", s, COARSE_BODY);
		await b.tile(top, 5);
		await b.tile(top + 1, 5);
		assert.deepEqual(b.asked, i ? [`${top + 1}/5`] : [`${top}/5`, `${top + 1}/5`]);
	}
});
test("a rebuilt bundle is read again, and its old tiles are swept", async () => {
	const s = shelf();
	await keepCoarse(bundle("raster-dem"), "u/", s).tile(1, 5);
	const b = keepCoarse(bundle("raster-dem", "2027-01-01"), "u/", s);
	await b.tile(1, 5);
	assert.deepEqual(b.asked, ["1/5"]);
	assert.deepEqual(s.swept.at(-1), ["u/", "2027-01-01-9"]);
});
test("vector bundles, bundles without a date and a broken shelf go to the network", async () => {
	const s = shelf(),
		broken = {
			get: async () => {
				throw new Error("no");
			},
			put: async () => {
				throw new Error("full");
			},
			sweep: async () => {
				throw new Error("no");
			},
		};
	await keepCoarse(bundle("vector"), "u/", s).tile(0, 1);
	await keepCoarse(bundle("raster-dem", ""), "u/", s).tile(0, 1);
	assert.equal(s.m.size, 0);
	assert.deepEqual([...(await keepCoarse(bundle("raster-dem"), "u/", broken).tile(1, 5))], [1, 5]);
});
test("a picture is fetched once, and again when its mark changes", async () => {
	const s = shelf(),
		real = globalThis.fetch;
	let n = 0;
	globalThis.fetch = async () => {
		n++;
		return new Response(new Uint8Array([n]));
	};
	const read = async (mark) => {
		const b = [...new Uint8Array(await (await keptPicture("http://a/sky/earth.webp", mark, s)).arrayBuffer())];
		await new Promise((r) => setTimeout(r, 5));
		return b;
	};
	try {
		assert.deepEqual([await read("x"), await read("x"), await read("y"), await read("y")], [[1], [1], [2], [2]]);
		assert.deepEqual(s.swept.at(-1), ["http://a/sky/earth.webp", "y"]);
		await read(undefined);
		await read(undefined);
		assert.equal(n, 4);
	} finally {
		globalThis.fetch = real;
	}
});
