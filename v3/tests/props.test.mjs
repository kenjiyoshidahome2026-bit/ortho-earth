// 木・鉄塔・電線と、道の線分（束は偽物）。
import test from "node:test";
import assert from "node:assert/strict";
import { cellOf, lonLatToNest, lonLatToXYF } from "equaltiles";
import { CHUNK, STEPS, buildBuildings } from "../src/buildings.ts";
import { Data, Heights } from "../src/data.ts";
import { GRID, GROUND_STRIDE, TEX, gridIndices, tileCenter } from "../src/ground.ts";
import { ROUND, buildLines, thin } from "../src/lines.ts";
import { ecef, len, sub, tilePoint, tileSide } from "../src/math.ts";
import { MODELS, PLOT, TOWER, buildPower, buildTrees, models } from "../src/props.ts";

const O = 12,
	ID = lonLatToNest(139.7, 35.7, O),
	SIDE = tileSide(O),
	at = tilePoint(O, ID);
const feature = (type, props, ...parts) => {
	const p = parts.map((q) => Float32Array.from(q)),
		xs = p.flatMap((q) => [...q].filter((_, i) => !(i & 1))),
		ys = p.flatMap((q) => [...q].filter((_, i) => i & 1));
	return { type, props, parts: p, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
};
const layer = (...features) => ({ features, meshes: [] });
const fake = (o) => ({
	buildings: async () => null,
	layers: async () => new Map(),
	heights: async () => new Heights(null, 0, 0),
	power: async () => [],
	...o,
});
/** 置いた物を読み戻す */
const items = (p) =>
	Array.from({ length: p.items.byteLength / 28 }, (_, i) => {
		const f = new Float32Array(p.items, i * 28, 6);
		return { at: [f[0], f[1], f[2]], height: f[3], wide: f[4] };
	});
const place = (x, y, h) => sub(ecef(...at(x, y), h), tileCenter(O, ID));

test("型は高さ 1 に収まり、番号ごとに並ぶ", () => {
	const { vertices, ranges } = models();
	assert.equal(ranges.length, MODELS + 2);
	assert.equal(ranges.at(-1)[0] + ranges.at(-1)[1], vertices.length / 6);
	for (let i = 0; i < vertices.length; i += 6) {
		assert.ok(vertices[i + 2] > -0.01 && vertices[i + 2] < 1.01);
		assert.ok(Math.abs(Math.hypot(...vertices.subarray(i + 3, i + 6)) - 1) < 1e-5);
	}
});
test("木：足元の標高は点の順・道からはよける・水の上と道に挟まれた所には立てない", async () => {
	const m = 1 / SIDE,
		water = feature(2, { kind: "water" }, [0.6, 0.6, 0.8, 0.6, 0.8, 0.8, 0.6, 0.8]);
	const roads = layer(
		feature(1, { kind: "major_road" }, [0.5, 0, 0.5, 1]),
		feature(1, { kind: "major_road" }, [0.2, 0, 0.2, 1]),
		feature(1, { kind: "major_road" }, [0.2 + 11 * m, 0, 0.2 + 11 * m, 1]),
	);
	const trees = layer(
		feature(0, { kind: 1, h: 10, d: 0, ground: "12,34,56,78" }, [0.4, 0.1], [0.5 + 2 * m, 0.3], [0.7, 0.7], [0.2 + 5.5 * m, 0.5]),
	);
	const p = await buildTrees(
			fake({
				buildings: async () => new Map([["trees", trees]]),
				layers: async () =>
					new Map([
						["roads", { order: O, data: roads }],
						["water", { order: O, data: layer(water) }],
					]),
			}),
			O,
			ID,
		),
		t = items(p);
	assert.equal(t.length, 2);
	assert.deepEqual(p.ranges[1], [0, 2]);
	assert.equal(t[0].height, 10);
	assert.ok(len(sub(t[0].at, place(0.4, 0.1, 12))) < 0.01);
	assert.ok(
		len(sub(t[1].at, place(0.5 + (5 + 3.8 + 0.5) * m, 0.3, 34))) < 0.1,
		"moved off the road by half its width, the crown and 0.5 m",
	);
});
test("鉄塔と電線：端が隣のタイルでも張る・端の無い線は張らない・たるむ", async () => {
	const c = cellOf(O, ID),
		n = 2 ** O,
		next = lonLatToNest(...at(1.05, 0.5), O),
		d = cellOf(O, next);
	const inNext = (x, y) => {
		const f = lonLatToXYF(...at(x, y));
		assert.equal(f.face, c.face);
		return [f.x * n - d.ix, f.y * n - d.iy];
	};
	const tower = (x, y) => feature(0, { kind: "tower", h: 50, az: Math.PI / 2, t: 0, gnd: 100 }, [x, y]);
	const tiles = {
		[ID]: [
			tower(0.9, 0.5),
			feature(1, { kind: "span", n: 6 }, [0.9, 0.5, 1.05, 0.5]),
			feature(1, { kind: "span", n: 6 }, [0.9, 0.5, 0.7, 0.2]),
		],
		[next]: [tower(...inNext(1.05, 0.5))],
	};
	const p = await buildPower(fake({ power: async (o, id) => tiles[id] ?? [] }), O, ID);
	assert.deepEqual(p.ranges[TOWER], [0, 1]);
	assert.equal(p.wires.length, 8 * 16 * 8); // 電線 6 本と地線 2 本・16 節・8 数
	const w = p.wires,
		first = w[3],
		middle = w[8 * 8 + 3],
		last = w[15 * 8 + 7];
	assert.ok(Math.abs(first - 0.59 * 50) < 0.01 && Math.abs(last - first) < 0.01 && middle < first - 5, `${first} ${middle} ${last}`);
	assert.ok(len(sub([w[0], w[1], w[2]], place(0.9, 0.5, 100))) < 50);
});
test("建物の直しの束に木が無ければ、元の束の木を残す", async () => {
	const data = new Data({}),
		v = (t) => ({ bundle: { maxOrder: O }, tile: async () => t });
	data.blds = [
		v(
			new Map([
				["buildings", "old"],
				["trees", "trees"],
			]),
		),
		v(new Map([["buildings", "new"]])),
	];
	const t = await data.buildings(O, ID);
	assert.equal(t.get("buildings"), "new");
	assert.equal(t.get("trees"), "trees");
});
test("道：線分は切れ目なく続き、曲がり角は斜めに突き合わせ、端だけ丸い。平らな所は間引き、起伏には網の目ごとに沿う", () => {
	const size = (GRID + 1) ** 2 + 4 * (GRID + 1),
		center = tileCenter(O, ID),
		slack = (tileSide(O) / TEX) * 0.1;
	const build = (height) => {
		const mesh = new Float32Array((size * GROUND_STRIDE) / 4);
		for (let r = 0, i = 0; r <= GRID; r++)
			for (let c = 0; c <= GRID; c++, i++) mesh.set(sub(ecef(...at(c / GRID, r / GRID), height(c, r)), center), i * 5);
		const l = buildLines(
				[{ order: O, data: layer(feature(1, { kind: "major_road" }, [0.1, 0.1, 0.4, 0.12, 0.6, 0.3])) }],
				O,
				ID,
				1,
				mesh.buffer,
			),
			s = new Float32Array(l.segments);
		return { s, n: s.length / 10 };
	};
	const flat = build(() => 5),
		rough = build((c, r) => 5 + 8 * ((c + r) % 2));
	assert.equal(flat.n, 2);
	assert.ok(rough.n > 40, rough.n);
	for (const { s, n } of [flat, rough]) {
		assert.equal(s[8], ROUND);
		assert.equal(s[(n - 1) * 10 + 9], ROUND);
		for (let i = 1; i < n; i++) {
			const a = s.subarray((i - 1) * 10, i * 10),
				b = s.subarray(i * 10, (i + 1) * 10);
			assert.deepEqual([...a.subarray(3, 6)], [...b.subarray(0, 3)]);
			assert.equal(a[9], b[8]);
			assert.ok(b[6] > a[6]);
		}
	}
	assert.ok(Math.abs(flat.s[9]) > 0.1 && flat.s[9] < ROUND);
	// 平らな所の間引き：角（0.4, 0.12）は残り、線分の途中も網からずれない
	assert.ok(len(sub([...flat.s.subarray(3, 6)], sub(ecef(...at(0.4, 0.12), 5), center))) < 2 * slack);
});
test("線の間引き：ずれの大きい点だけ残す", () => {
	const p = (l) => l.flatMap(([x, y, z]) => [x, y, z, 0, 0]);
	assert.deepEqual(
		thin(
			p([
				[0, 0, 0],
				[1, 0.05, 0],
				[2, 0, 0.05],
				[3, 0, 0],
			]),
			0.1,
		),
		[0, 3],
	);
	assert.deepEqual(
		thin(
			p([
				[0, 0, 0],
				[1, 0, 0.5],
				[2, 0, 0],
				[3, 0, 0],
			]),
			0.1,
		),
		[0, 1, 2, 3],
	);
	assert.deepEqual(
		thin(
			p([
				[0, 0, 0],
				[5, 0, 0],
				[0, 0, 0],
			]),
			0.1,
		),
		[0, 1, 2],
	);
	assert.deepEqual(thin([], 1), []); // 行って戻る線
});
test("建物：坂の下の側でも、壁は地面より下まで届く。足元の高さは束の値のまま", async () => {
	const slope = { at: (x) => 100 - 40 * x },
		ring = [0.4, 0.4, 0.6, 0.4, 0.6, 0.6, 0.4, 0.6];
	const b = await buildBuildings(
			fake({
				heights: async () => slope,
				buildings: async () => new Map([["buildings", layer(feature(2, { height: 20, ground: 84 }, ring))]]),
			}),
			O,
			ID,
		),
		v = b.vertices;
	const above = Array.from({ length: v.length / 5 }, (_, i) => v[5 * i + 3]);
	assert.deepEqual(
		above.slice(0, 4).map((h) => Math.round(h)),
		[-4, -12, -12, -4],
	);
	assert.deepEqual(above.slice(4), [20, 20, 20, 20]);
	assert.ok(len(sub([v[5], v[6], v[7]], place(0.6, 0.4, 72))) < 0.01);
});
test("建物：升ごとのまとまりは、三角形を漏れなく重なりなく分け、包む球からはみ出さない", async () => {
	const box = (x, y) => feature(2, { height: 30, ground: 10 }, [x, y, x + 0.01, y, x + 0.01, y + 0.01, x, y + 0.01]),
		spans = [];
	const b = await buildBuildings(
		fake({ buildings: async () => new Map([["buildings", layer(box(0.9, 0.9), box(0.1, 0.1), box(0.92, 0.9), box(0.1, 0.6))]]) }),
		O,
		ID,
		spans,
	);
	assert.equal(b.chunks.length / CHUNK, 3);
	let next = 0;
	for (let i = 0; i < b.chunks.length; i += CHUNK) {
		const [first, count, x, y, z, r] = b.chunks.subarray(i, i + CHUNK);
		assert.equal(first, next);
		next = first + count;
		for (let k = first; k < next; k++) {
			const v = b.indices[k] * 5;
			assert.ok(len(sub([b.vertices[v], b.vertices[v + 1], b.vertices[v + 2]], [x, y, z])) <= r);
		}
	}
	assert.equal(next, b.indices.length);
	assert.equal(
		spans.reduce((n, s) => n + s.count, 0),
		next,
	);
});
test("建物の目録は 1 度だけ読む。読めなければ、次に頼まれた時に読み直す", async () => {
	const real = globalThis.fetch,
		asked = [];
	let up = false;
	globalThis.fetch = async (u) => {
		asked.push(String(u));
		return up
			? Response.json({
					lat: "authalic",
					kind: "vector",
					format: "mlt",
					minOrder: 12,
					maxOrder: 12,
					attribution: "A",
					sources: { x: { name: "X" } },
					faces: [],
				})
			: new Response(null, { status: 404 });
	};
	try {
		const data = new Data({ buildings: ["https://example.com/b/"] }),
			lost = await data.houses();
		assert.equal(lost.order, -1);
		assert.equal(lost.problems.length, 1);
		up = true;
		const [a, b] = await Promise.all([data.houses(), data.houses()]);
		assert.equal(a, b);
		assert.deepEqual([a.order, a.attribution, a.sources, a.problems], [12, ["A"], { x: { name: "X" } }, []]);
		const n = asked.length;
		await data.houses();
		assert.equal(asked.length, n);
	} finally {
		globalThis.fetch = real;
	}
});
test("建物：升の中は大きい棟から並び、段ごとの三角形の数が合う", async () => {
	const box = (x, height) =>
		feature(2, { height, ground: 10 }, [x, 0.1, x + 1 / SIDE, 0.1, x + 1 / SIDE, 0.1 + 1 / SIDE, x, 0.1 + 1 / SIDE]);
	const b = await buildBuildings(
			fake({ buildings: async () => new Map([["buildings", layer(box(0.02, 5), box(0.04, 70), box(0.06, 12))]]) }),
			O,
			ID,
		),
		one = b.indices.length / 3;
	assert.equal(b.chunks.length, CHUNK);
	assert.deepEqual(
		[...b.steps].map((n) => n / one),
		STEPS.map((s) => [5, 70, 12].filter((h) => h >= s).length),
	);
	assert.equal(Math.round(b.vertices[b.indices[0] * 5 + 4]), 70);
});
test("木：升のまとまりは、木を漏れなく分け、包む球からはみ出さない", async () => {
	const spots = Array.from({ length: 40 }, (_, i) => [0.05 + (i % 8) * 0.12, 0.05 + Math.floor(i / 8) * 0.18]);
	const p = await buildTrees(
			fake({
				buildings: async () =>
					new Map([["trees", layer(...spots.map((s, i) => feature(0, { kind: i % 2, h: 10, d: 4, ground: 5 }, s)))]]),
			}),
			O,
			ID,
		),
		t = items(p);
	let next = 0;
	for (let i = 0; i < p.plots.length; i += PLOT) {
		const [first, count, x, y, z, r] = p.plots.subarray(i, i + PLOT);
		assert.equal(first, next);
		next += count;
		for (const q of t.slice(first, next)) assert.ok(len(sub(q.at, [x, y, z])) + q.height <= r);
	}
	assert.equal(next, 40);
});
test("地面：1 つおきの添字は、同じ範囲を 1/4 の三角形で覆う", () => {
	const n = GRID + 1,
		area = (idx) => {
			let s = 0;
			for (let i = 0; i < idx.length; i += 3) {
				const [a, b, c] = idx.subarray(i, i + 3);
				if (Math.max(a, b, c) >= n * n) continue;
				const p = (k) => [k % n, Math.floor(k / n)],
					[A, B, C] = [p(a), p(b), p(c)];
				s += Math.abs((B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0])) / 2;
			}
			return s;
		};
	const all = gridIndices(),
		half = gridIndices(2);
	assert.equal(area(all), GRID ** 2);
	assert.equal(area(half), GRID ** 2);
	assert.ok(half.length < all.length / 3);
	assert.ok(Math.max(...half) < n * n + 4 * n);
});
