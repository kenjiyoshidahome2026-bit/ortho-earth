// メルカトルのタイル：書庫の読み口・引き直しの位置・URL の入口
import test from "node:test";
import assert from "node:assert/strict";
import { lonLatToNest } from "equaltiles";
import { boundsOf, fromMBTiles, fromPMTiles, fromQuery, plain } from "../drop/tiles.ts";
import { tilePoint } from "../src/math.ts";
import { colorOf, mercX, mercY, openPMTiles, redraw, tileKey } from "../src/mercator.ts";
import { around, boxMvt, mbtiles, pmtiles } from "./make-tiles.mjs";

globalThis.ImageData ??= class {
	constructor(w, h) {
		this.width = w;
		this.height = h;
		this.data = new Uint8ClampedArray(w * h * 4);
	}
};
const tiles = around(8, 13, boxMvt);
test("PMTiles：どのタイルも同じ中身が返り、無い番地は null", async () => {
	const file = new Blob([await pmtiles(tiles, 1)]),
		p = await openPMTiles(file);
	assert.equal(p.type, "vector");
	assert.deepEqual([p.minZoom, p.maxZoom], [8, 13]);
	for (const t of tiles) {
		const b = await p.read(t.z, t.x, t.y);
		assert.ok(b?.length, `${t.z}/${t.x}/${t.y}`);
	}
	assert.equal(await p.read(10, 0, 0), null);
	const m = await fromPMTiles(file, "a");
	assert.equal(m.name, "Box");
	assert.equal(m.credit, "© Example");
	assert.deepEqual(m.bounds, [139.6, 35.56, 139.9, 35.8]);
	await assert.rejects(openPMTiles(new Blob(["x".repeat(200)])), /not a PMTiles/);
});
test("PMTiles：目録が 2 段に分かれていても引ける", async () => {
	const many = [];
	for (let x = 0; x < 128; x++) for (let y = 0; y < 128; y++) many.push({ z: 7, x, y, data: Buffer.from([x, y, x ^ y, 7]) });
	const p = await openPMTiles(
		new Blob([
			await (await import("geopbf/convert")).writePMTiles(many, {}, { tileType: 1, tileCompression: "none", minZoom: 7, maxZoom: 7 }),
		]),
	);
	for (const t of many.filter((_, i) => i % 97 === 0)) assert.deepEqual([...(await p.read(7, t.x, t.y))], [...t.data]);
});
test("MBTiles：1 つの表でも、map と images に分かれていても、同じ中身を番地の順に並べる", async () => {
	for (const view of [false, true]) {
		const { packed, ...m } = await fromMBTiles(new Blob([mbtiles(tiles, "pbf", view)]), "a");
		assert.deepEqual([m.type, m.minZoom, m.maxZoom, m.credit], ["vector", 8, 13, "© Example"]);
		assert.equal(packed.keys.length, tiles.length);
		assert.ok(packed.keys.every((k, i) => !i || k > packed.keys[i - 1]));
		for (const t of tiles) assert.ok(packed.keys.includes(tileKey(t.z, t.x, t.y)));
	}
});
test("引き直した画素の色が、その地点の色と合う（高い緯度・面の境・日付変更線）", () => {
	const S = 1024,
		from = new ImageData(S, S);
	for (let y = 0, i = 0; y < S; y++)
		for (let x = 0; x < S; x++, i += 4) {
			from.data[i] = 128 + 120 * Math.sin(((x + 0.5) / S) * 2 * Math.PI);
			from.data[i + 1] = ((y + 0.5) / S) * 255;
			from.data[i + 2] = 128 + 120 * Math.cos(((x + 0.5) / S) * 2 * Math.PI);
			from.data[i + 3] = 255;
		}
	for (const [lon, lat] of [
		[139.7, 35.6],
		[0, 0],
		[45, 41.8],
		[-100, 65],
		[179.5, 10],
		[20, -75],
		[-179.5, -45],
	])
		for (const order of [3, 5]) {
			const at = tilePoint(order, lonLatToNest(lon, lat, order)),
				[lon0] = at(0.5, 0.5),
				X = new Float64Array(65 * 65),
				Y = new Float64Array(65 * 65);
			for (let r = 0, i = 0; r <= 64; r++)
				for (let c = 0; c <= 64; c++, i++) {
					const [a, b] = at(c / 64, r / 64);
					X[i] = mercX(lon0 + ((((a - lon0 + 540) % 360) + 360) % 360) - 180);
					Y[i] = mercY(b);
				}
			const world = new ImageData(S * 3, S);
			for (let y = 0; y < S; y++)
				for (let k = 0; k < 3; k++) world.data.set(from.data.subarray(y * S * 4, (y + 1) * S * 4), (y * S * 3 + k * S) * 4);
			const out = redraw(world, X, Y, S, -S, 0);
			for (const [u, v] of [
				[3, 5],
				[250, 260],
				[505, 90],
				[100, 500],
			]) {
				const [a, b] = at((u + 0.5) / 512, (v + 0.5) / 512),
					i = (v * 512 + u) * 4,
					w = mercX(a) * 2 * Math.PI,
					want = [128 + 120 * Math.sin(w), mercY(b) * 255, 128 + 120 * Math.cos(w), 255];
				want.forEach((c, j) =>
					assert.ok(
						Math.abs(out.data[i + j] - c) < 2,
						`${lon},${lat} order ${order} ${u},${v}: ${out.data.slice(i, i + 4)} / ${want}`,
					),
				);
			}
		}
});
test("引き直しの端：元の絵の外は透明で、反対側の端の色が出ない", () => {
	const w = 256,
		f = new ImageData(w, w);
	for (let i = 0; i < w * w; i++) f.data.set(i % w < 100 ? [255, 0, 0, 255] : [0, 0, 255, 255], i * 4);
	const X = new Float64Array(65 * 65),
		Y = new Float64Array(65 * 65);
	for (let r = 0, i = 0; r < 65; r++)
		for (let c = 0; c < 65; c++, i++) {
			X[i] = 0.5 + (c / 64) * 0.01;
			Y[i] = 0.5 + (r / 64) * 0.01;
		}
	const k = w / 0.005,
		o = redraw(f, X, Y, k, 0.5 * k, 0.5 * k),
		at = (x, y) => [...o.data.slice((y * 512 + x) * 4, (y * 512 + x) * 4 + 4)];
	assert.deepEqual(at(255, 50), [0, 0, 255, 255]);
	assert.deepEqual(at(256, 50), [0, 0, 0, 0]);
	assert.deepEqual(at(50, 255), [255, 0, 0, 255]);
	assert.deepEqual(at(50, 256), [0, 0, 0, 0]);
});
test("URL の入口：https だけ・{z}{x}{y} が要る・出典は字だけ・範囲の壊れは捨てる", async () => {
	globalThis.location ??= new URL("https://example.org/v3/");
	const q = (s) => fromQuery(new URLSearchParams(s));
	const m = await q("xyz=https://t.example/{z}/{x}/{y}.png&xyzmin=2&xyzmax=12&xyzattr=<b>A</b>%20%26%20B");
	assert.deepEqual([m.url, m.type, m.minZoom, m.maxZoom, m.credit], ["https://t.example/{z}/{x}/{y}.png", "image", 2, 12, "A & B"]);
	assert.equal((await q("xyz=https://t.example/{z}/{x}/{y}.pbf")).type, "vector");
	assert.equal(await q("a=1"), null);
	await assert.rejects(q("xyz=http://t.example/{z}/{x}/{y}.png"), /https/);
	await assert.rejects(q("xyz=javascript:alert(1)"), /https/);
	await assert.rejects(q("xyz=https://t.example/a.png"), /\{z\}/);
	assert.equal(plain(' <a href="x">&copy;  GSI</a> '), "© GSI");
	assert.equal(boundsOf([-180, -85, 180, 85]), undefined);
	assert.equal(boundsOf([3, 0, 1, 1]), undefined);
	assert.equal(colorOf("water_lines"), colorOf("ocean"));
	assert.equal(colorOf("abc"), colorOf("abc"));
});
