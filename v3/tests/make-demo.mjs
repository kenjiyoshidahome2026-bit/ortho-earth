// 検定と手元の試しに使う小さな束を public/demo/ に作る（map・dem・places・buildings・power と、作り物の月）。回線の要らない EqualTiles。
// 本物なのは海岸線（Natural Earth・world-atlas）だけ。標高・街・建物は作り物＝絵の材料であって地図ではない。
// 使い方：npm run demo → npm run dev → http://localhost:5173/?src=demo#15.5/35.681/139.767/55t
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { crc32, deflateRawSync, deflateSync } from "node:zlib";
import { createRequire } from "node:module";
import { encodeTile } from "@maplibre/mlt";
import { cellOf, hpxPixelLonLat, lonLatToNest, lonLatToXYF, nestOf, setHpxEllipsoid, xyfToLonLat } from "equaltiles";
import { encodeHpxDemDiff4, hpxUpsampleSub } from "equaltiles/hpxd";
import { EXT, clipLine, clipPoly, feature, layer, local, writeBundle } from "../tools/bundle.mjs";
import { CITY, FUJI } from "./make-demo-places.mjs";
import { encodeMltMeshLayer } from "../../packages/tile-formats/src/mlt-mesh.ts"; // 立体の建物の層の書き手（形式の正本）

const OUT = new URL("../public/demo/", import.meta.url);
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

// ── 陸：経緯度の升目に塗って、ぼかした値の 0.5 の線をなぞる
const MW = 3600,
	MH = 1800;
function landField() {
	const topo = JSON.parse(readFileSync(createRequire(import.meta.url).resolve("world-atlas/land-50m.json"), "utf8")),
		{
			scale: [sx, sy],
			translate: [tx, ty],
		} = topo.transform;
	const arcs = topo.arcs.map((a) => {
		let x = 0,
			y = 0;
		return a.map(([dx, dy]) => [(x += dx) * sx + tx, (y += dy) * sy + ty]);
	});
	const cross = Array.from({ length: MH }, () => []);
	for (const poly of topo.objects.land.geometries.flatMap((g) => (g.type === "Polygon" ? [g.arcs] : g.arcs)))
		for (const ring of poly) {
			const p = ring.flatMap((i) => (i < 0 ? [...arcs[~i]].reverse() : arcs[i]));
			// 日付変更線を跨ぐ所：そこより北の行を裏返す（2 回跨げば元に戻る）。1 回だけ跨ぐ輪＝極を囲む南極は、南の側を裏返す
			const jumps = p.flatMap((a, i) => (Math.abs(p[(i + 1) % p.length][0] - a[0]) > 180 ? [a[1]] : []));
			for (const y of jumps)
				for (let r = 0; r < MH; r++) if ((r + 0.5) / 10 - 90 > y === (jumps.length % 2 === 0)) cross[r].push(-180, 180);
			for (let i = 0; i < p.length; i++) {
				const [x0, y0] = p[i],
					[x1, y1] = p[(i + 1) % p.length],
					a = Math.min(y0, y1),
					b = Math.max(y0, y1);
				for (let r = Math.max(0, Math.ceil((a + 90) * 10 - 0.5)); r < MH && (r + 0.5) / 10 - 90 < b; r++)
					if (Math.abs(x1 - x0) <= 180) cross[r].push(x0 + (((r + 0.5) / 10 - 90 - y0) / (y1 - y0)) * (x1 - x0));
			}
		}
	let m = new Float32Array(MW * MH);
	cross.forEach((c, r) => {
		c.sort((a, b) => a - b);
		for (let i = 0; i + 1 < c.length; i += 2)
			for (let x = Math.max(0, Math.ceil((c[i] + 180) * 10 - 0.5)); x < MW && (x + 0.5) / 10 - 180 < c[i + 1]; x++) m[r * MW + x] = 1;
	});
	const blur = (src, n) => {
		const o = new Float32Array(src.length);
		for (let r = 0; r < MH; r++)
			for (let x = 0; x < MW; x++) {
				let s = 0;
				for (let k = -n; k <= n; k++) s += src[r * MW + ((x + k + MW) % MW)];
				o[r * MW + x] = s / (2 * n + 1);
			}
		const q = new Float32Array(src.length);
		for (let r = 0; r < MH; r++)
			for (let x = 0; x < MW; x++) {
				let s = 0;
				for (let k = -n; k <= n; k++) s += o[Math.min(MH - 1, Math.max(0, r + k)) * MW + x];
				q[r * MW + x] = s / (2 * n + 1);
			}
		return q;
	};
	return [blur(m, 1), blur(m, 14)];
}
const [near, wide] = landField();
const read = (m, lon, lat) => {
	const x = (lon + 180) * 10 - 0.5,
		y = Math.min(MH - 1.001, Math.max(0, (lat + 90) * 10 - 0.5)),
		x0 = Math.floor(x),
		y0 = Math.floor(y),
		fx = x - x0,
		fy = y - y0,
		g = (i, j) => m[(y0 + j) * MW + ((x0 + i + 2 * MW) % MW)];
	return (g(0, 0) * (1 - fx) + g(1, 0) * fx) * (1 - fy) + (g(0, 1) * (1 - fx) + g(1, 1) * fx) * fy;
};
/** 升目の値 → 0.5 より大きい所を覆う多角形の列（升ごとに切り、中が埋まった升は横に束ねる） */
function polygonsOf(val, G) {
	const out = [],
		P = (x, y) => ({ x: Math.round((x * EXT) / G), y: Math.round((y * EXT) / G) });
	for (let r = 0; r < G; r++)
		for (let c = 0, run = -1; c <= G; c++) {
			const q =
					c < G
						? [
								[c, r],
								[c + 1, r],
								[c + 1, r + 1],
								[c, r + 1],
							].map(([x, y]) => [x, y, val(x, y) - 0.5])
						: null,
				full = q && q.every((p) => p[2] > 0);
			if (full) {
				if (run < 0) run = c;
				continue;
			}
			if (run >= 0) {
				out.push([[P(run, r), P(c, r), P(c, r + 1), P(run, r + 1)]]);
				run = -1;
			}
			if (!q || q.every((p) => p[2] <= 0)) continue;
			const ring = [];
			q.forEach((a, i) => {
				const b = q[(i + 1) % 4];
				if (a[2] > 0) ring.push(P(a[0], a[1]));
				if (a[2] > 0 !== b[2] > 0) {
					const t = a[2] / (a[2] - b[2]);
					ring.push(P(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t));
				}
			});
			if (ring.length > 2) out.push([ring]);
		}
	return out;
}
function earth(order, npix) {
	const G = order < 4 ? 64 : 24,
		c = cellOf(order, npix),
		n = 2 ** order,
		v = new Float32Array((G + 1) ** 2);
	for (let r = 0; r <= G; r++)
		for (let k = 0; k <= G; k++) {
			const [lon, lat] = xyfToLonLat(c.face, (c.ix + k / G) / n, (c.iy + r / G) / n);
			v[r * (G + 1) + k] = read(near, lon, lat);
		}
	return polygonsOf((x, y) => v[y * (G + 1) + x], G);
}

// ── 標高（作り物）：内陸ほど高い山地＋富士山の円錐＋海の底
const hill = (lon, lat) =>
	0.5 +
	0.5 * Math.sin(lon * 1.9 + Math.sin(lat * 2.3)) * Math.cos(lat * 2.7 + Math.sin(lon * 1.3)) +
	0.25 * Math.sin(lon * 11 + lat * 7) * Math.sin(lat * 13 - lon * 5);
const metres = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos((b[1] * Math.PI) / 180), a[1] - b[1]) * 111200;
function height(lon, lat) {
	const l = read(near, lon, lat),
		w = read(wide, lon, lat);
	if (l < 0.5) return -5000 * Math.min(1, (1 - w) ** 2 * 1.2) - 5;
	const flat = Math.min(1, metres([lon, lat], CITY) / 40000) ** 2,
		d = metres([lon, lat], FUJI);
	return (
		4 +
		flat *
			(Math.max(0, w - 0.45) * 2600 * Math.max(0, hill(lon, lat)) +
				3700 * Math.exp(-d / 9000) * (1 + 0.04 * Math.sin(Math.atan2(lat - FUJI[1], lon - FUJI[0]) * 17)))
	);
}
/** 作り物の月：大小のクレーター（標高）と、海の暗さ（色） */
const pits = Array.from({ length: 260 }, () => {
	const z = rnd() * 2 - 1,
		a = rnd() * 6.2832,
		s = Math.sqrt(1 - z * z);
	return { c: [s * Math.cos(a), s * Math.sin(a), z], r: 0.012 + 0.1 * rnd() ** 4 };
});
const onMoon = (lon, lat) => {
	const a = (lon * Math.PI) / 180,
		b = (lat * Math.PI) / 180;
	return [Math.cos(b) * Math.cos(a), Math.cos(b) * Math.sin(a), Math.sin(b)];
};
function moonHeight(lon, lat) {
	const p = onMoon(lon, lat);
	let h = 900 * Math.sin(p[0] * 5 + 2 * p[1]) * Math.cos(p[2] * 4) + 120 * Math.sin(p[0] * 60) * Math.sin(p[1] * 70 + p[2] * 50);
	for (const { c, r } of pits) {
		const d = Math.acos(Math.min(1, p[0] * c[0] + p[1] * c[1] + p[2] * c[2])) / r;
		if (d < 2.5) h += r * 28000 * (d < 1 ? 1.4 * d * d - 1 : 0.4 * Math.exp(-(d - 1) * 3));
	}
	return h;
}
function moonDem() {
	setHpxEllipsoid("MOON");
	const W = 128,
		tiles = [],
		recon = new Map();
	for (const o of [0, 2, 4])
		for (let n = 0; n < 12 * 4 ** o; n++) {
			if (o === 4 && Math.floor(n / 256) !== 4) continue; // 細かい段は表の 1 面だけ
			const c = cellOf(o, n),
				h = new Float64Array(W * W);
			for (let r = 0; r < W; r++) for (let k = 0; k < W; k++) h[r * W + k] = moonHeight(...hpxPixelLonLat(o, c, W, k, r));
			const up = o ? recon.get(o - 2 + "/" + Math.floor(n / 16)) : null,
				e = encodeHpxDemDiff4(h, up ? hpxUpsampleSub(up, n % 16, 2, W, 1) : null, W, 0, 2, 1);
			if (e) {
				tiles.push({ order: o, npix: n, bytes: deflateRawSync(e.bytes) });
				recon.set(o + "/" + n, e.recon);
			}
		}
	const count = writeBundle(
		new URL("moon-dem/", OUT),
		{
			ellipsoid: "Moon",
			kind: "raster-dem",
			format: "hpxd",
			encoding: "hpxd-v4",
			width: W,
			minOrder: 0,
			maxOrder: 4,
			rootOrder: 0,
			orderStep: 2,
			attribution: "",
		},
		tiles,
		false,
	);
	setHpxEllipsoid();
	return count;
}
/** 衛星の絵（作り物・陸だけ＝海は透明） */
function satellite() {
	const W = 128,
		tiles = [];
	for (const o of [0, 1, 2, 3])
		for (let n = 0; n < 12 * 4 ** o; n++) {
			const c = cellOf(o, n),
				raw = Buffer.alloc((W * 4 + 1) * W);
			let any = false;
			for (let r = 0; r < W; r++)
				for (let k = 0; k < W; k++) {
					const [lon, lat] = hpxPixelLonLat(o, c, W, k, r);
					if (lat < -60 || read(near, lon, lat) < 0.5) continue;
					any = true;
					const dry = Math.exp(-(((Math.abs(lat) - 24) / 11) ** 2)) * (0.6 + 0.4 * Math.sin(lon / 25 + 1)),
						cold = Math.min(1, Math.max(0, (Math.abs(lat) - 62) / 10)),
						g = 0.85 + 0.3 * hill(lon, lat) * 0.5;
					const mixed = [
						[52, 74, 38],
						[176, 146, 104],
						[226, 232, 238],
					].reduce((a, q, i) => a.map((v, j) => v + (q[j] - v) * [1, dry, cold][i]));
					raw.set([...mixed.map((v) => Math.min(255, Math.round(v * g))), 255], r * (W * 4 + 1) + 1 + k * 4);
				}
			if (any) tiles.push({ order: o, npix: n, bytes: png(W, raw, 6) });
		}
	return writeBundle(
		new URL("satellite/", OUT),
		{ kind: "raster", format: "webp", width: W, minOrder: 0, maxOrder: 3, attribution: "" },
		tiles,
		false,
	);
}
/** W×W の PNG（kind 2＝RGB・6＝RGBA） */
function png(W, raw, kind) {
	const chunk = (type, data) => {
		const b = Buffer.alloc(12 + data.length);
		b.writeUInt32BE(data.length);
		b.write(type, 4, "latin1");
		b.set(data, 8);
		b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
		return b;
	};
	const head = Buffer.alloc(13);
	head.writeUInt32BE(W);
	head.writeUInt32BE(W, 4);
	head.set([8, kind, 0, 0, 0], 8);
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", head),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]);
}
/** 色：WebP の代わりに、同じ道を通る PNG */
function moonColor() {
	setHpxEllipsoid("MOON");
	const W = 128,
		tiles = [];
	for (const o of [0, 1])
		for (let n = 0; n < 12 * 4 ** o; n++) {
			const c = cellOf(o, n),
				raw = Buffer.alloc((W * 3 + 1) * W);
			for (let r = 0; r < W; r++)
				for (let k = 0; k < W; k++) {
					const p = onMoon(...hpxPixelLonLat(o, c, W, k, r)),
						sea = Math.max(0, Math.sin(p[0] * 3 + p[2] * 2) * Math.sin(p[1] * 4 + 1)),
						v = Math.round(150 - 75 * Math.min(1, sea * 2));
					raw.set([v, v, Math.round(v * 0.96)], r * (W * 3 + 1) + 1 + k * 3);
				}
			tiles.push({ order: o, npix: n, bytes: png(W, raw, 2) });
		}
	const count = writeBundle(
		new URL("moon-color/", OUT),
		{ ellipsoid: "Moon", kind: "raster", format: "webp", width: W, minOrder: 0, maxOrder: 1, attribution: "" },
		tiles,
		false,
	);
	setHpxEllipsoid();
	return count;
}
function dem() {
	const W = 128,
		tiles = [],
		recon = new Map(),
		field = (o, n) => {
			const c = cellOf(o, n),
				h = new Float64Array(W * W);
			for (let r = 0; r < W; r++)
				for (let k = 0; k < W; k++) {
					const [lon, lat] = hpxPixelLonLat(o, c, W, k, r);
					h[r * W + k] = height(lon, lat);
				}
			return h;
		};
	const put = (o, n) => {
		const key = o + "/" + n,
			h = field(o, n),
			up = o > 1 ? recon.get(o - 2 + "/" + Math.floor(n / 16)) : null;
		const e = encodeHpxDemDiff4(h, up ? hpxUpsampleSub(up, n % 16, 2, W, 1) : null, W, 0, 2, 1);
		if (e) {
			tiles.push({ order: o, npix: n, bytes: deflateRawSync(e.bytes) });
			recon.set(key, e.recon);
		}
	};
	for (const o of [0, 1, 3]) for (let n = 0; n < 12 * 4 ** o; n++) put(o, n);
	for (const [o, r] of [
		[5, 160000],
		[7, 45000],
		[9, 14000],
	])
		for (const n of around(FUJI, o, r)
			.concat(around(CITY, o, r / 3))
			.filter((v, i, a) => a.indexOf(v) === i))
			if (recon.has(o - 2 + "/" + Math.floor(n / 16))) put(o, n);
	return writeBundle(
		new URL("dem/", OUT),
		{
			made: "2026-12-28T00:00:00.000Z",
			kind: "raster-dem",
			format: "hpxd",
			encoding: "hpxd-v4",
			width: W,
			minOrder: 0,
			maxOrder: 9,
			rootOrder: 1,
			orderStep: 2,
			attribution: "Heights: made up for tests",
		},
		tiles,
		false,
	);
}
/** 点の周り r（m）を覆うタイル */
function around(at, order, r) {
	const s = new Set(),
		step = 6.5e6 / 2 ** order / 3,
		k = Math.ceil(r / step);
	for (let j = -k; j <= k; j++) for (let i = -k; i <= k; i++) s.add(lonLatToNest(...move(at, i * step, j * step), order));
	return [...s];
}
const move = ([lon, lat], e, n) => [lon + e / (111320 * Math.cos((lat * Math.PI) / 180)), lat + n / 111000];

// ── 街（m で組んで、面の座標へ）
const R = 2400,
	face = lonLatToXYF(...CITY).face;
const toFace = ([e, n]) => {
	const p = lonLatToXYF(...move(CITY, e, n));
	if (p.face !== face) throw new Error("the town crosses a face");
	return [p.x, p.y];
};
const roads = [],
	blocks = [];
const line = (kind, detail, pts, name, ref) => roads.push({ kind, detail, name, ref, pts: pts.map(toFace) });
for (let k = -20; k <= 20; k++) {
	const major = k % 4 === 0,
		a = k * 120,
		l = major ? "major_road" : "minor_road",
		d = major ? "primary" : "residential";
	line(
		l,
		d,
		[
			[a, -R],
			[a, R],
		],
		major ? `南北${k / 4 + 6}号通り` : `縦${k + 21}番の小路`,
	);
	line(
		l,
		d,
		[
			[-R, a],
			[R, a],
		],
		major ? `東西${k / 4 + 6}号通り` : `Lane ${k + 21}`,
	);
}
line(
	"highway",
	"motorway",
	Array.from({ length: 41 }, (_, i) => [-R + i * 120, -900 + 500 * Math.sin(i / 7)]),
	"試し高速ベイライン",
	"E99A",
);
line(
	"major_road",
	"trunk",
	[
		[-R, 240],
		[R, 240],
	],
	"試し街道",
	"246",
);
line(
	"rail",
	"rail",
	Array.from({ length: 41 }, (_, i) => [180 + 160 * Math.sin(i / 9), -R + i * 120]),
	"試し本線",
);
const river = Array.from({ length: 41 }, (_, i) => [1500 + 220 * Math.sin(i / 6), -R + i * 120]);
const water = [[...river.map(([e, n]) => [e - 70, n]), ...river.map(([e, n]) => [e + 70, n]).reverse()].reverse()].map((r) =>
	r.map(toFace),
);
const park = [
		[-1080, 200],
		[-520, 200],
		[-520, 900],
		[-1080, 900],
	],
	inPark = (e, n) => e > -1100 && e < -500 && n > 180 && n < 920;
const nearRoad = (e, n, w) =>
	Math.abs(n - (-900 + 500 * Math.sin((e + R) / 840))) < w ||
	Math.abs(e - (180 + 160 * Math.sin((n + R) / 1080))) < w ||
	Math.abs(e - (1500 + 220 * Math.sin((n + R) / 720))) < w + 60;
// 街の北を横切る送電線（鉄塔は 260 m おき・途中で曲がる）
const pylons = Array.from({ length: 17 }, (_, i) => ({
	at: [-2080 + i * 260, 1150 + (i > 9 ? (i - 9) * 90 : 0)],
	h: i % 5 === 4 ? 62 : 48,
	t: i < 8 ? 0 : 1,
	az: Math.PI / 2 + (i > 9 ? Math.atan2(90, 260) : i === 9 ? Math.atan2(90, 260) / 2 : 0),
}));
for (let j = -20; j < 20; j++)
	for (let i = -20; i < 20; i++)
		for (let v = 0; v < 3; v++)
			for (let u = 0; u < 3; u++) {
				const e = i * 120 + 10 + u * 34,
					n = j * 120 + 10 + v * 34,
					w = 20 + rnd() * 10,
					d = 20 + rnd() * 10;
				if (
					inPark(e + 15, n + 15) ||
					nearRoad(e + 15, n + 15, 38) ||
					pylons.some(({ at: [x, y] }) => Math.abs(e + 15 - x) < 135 && Math.abs(n + 15 - y) < 45) ||
					rnd() < 0.08
				)
					continue;
				const core = Math.exp(-Math.hypot(e, n) / 700),
					h = Math.round(6 + rnd() * 14 + core * 150 * rnd() ** 2);
				blocks.push({
					ring: [
						[e, n],
						[e + w, n],
						[e + w, n + d],
						[e, n + d],
					],
					h,
					roof: h < 16 && rnd() < 0.25,
				});
			}
// 街路樹（大通りの両側と公園）
const trees = [];
for (let k = -4; k <= 4; k++)
	for (let q = -R; q < R; q += 14)
		for (const s of [-9, 9]) if (!nearRoad(k * 480 + s, q, 14)) trees.push({ at: [k * 480 + s, q], kind: 1, h: 0, d: 0 });
for (let i = 0; i < 260; i++) {
	const at = [-1070 + rnd() * 540, 210 + rnd() * 680];
	trees.push({ at, kind: +(rnd() < 0.6), h: Math.round(6 + rnd() * 12), d: 0 });
}
const area = (r) =>
	r.reduce((s, p, i) => {
		const q = r[(i + 1) % r.length];
		return s + p[0] * q[1] - q[0] * p[1];
	}, 0);
const ccw = (r) => (area(r) < 0 ? [...r].reverse() : r);
function map() {
	const tiles = [];
	for (const o of [0, 2, 4])
		for (let n = 0; n < 12 * 4 ** o; n++) {
			const f = earth(o, n).map((p) => feature("Polygon", p, { kind: "earth" }));
			tiles.push({
				order: o,
				npix: n,
				bytes: encodeTile(
					f.length
						? layer("earth", f)
						: layer("water", [
								feature(
									"Polygon",
									[
										[
											{ x: 0, y: 0 },
											{ x: EXT, y: 0 },
											{ x: EXT, y: EXT },
											{ x: 0, y: EXT },
										],
									],
									{ kind: "ocean" },
								),
							]),
				),
			});
		}
	// 段 6 から入る森（作り物）：粗い段には無い＝緑の切り替わりを見る材料
	for (const npix of around(CITY, 6, 330000)) {
		const G = 48,
			c = cellOf(6, npix),
			n = 2 ** 6,
			wood = (x, y) => {
				const [lon, lat] = xyfToLonLat(c.face, (c.ix + x / G) / n, (c.iy + y / G) / n);
				return Math.min(1, read(near, lon, lat) * 1.2) * (0.2 + 0.7 * hill(lon * 2, lat * 2));
			};
		const f = polygonsOf(wood, G).map((p) => feature("Polygon", p, { kind: "forest" }));
		if (f.length) tiles.push({ order: 6, npix, bytes: encodeTile(layer("landuse", f)) });
	}
	for (const o of [8, 10, 12])
		for (const npix of around(CITY, o, R * 1.5)) {
			const c = cellOf(o, npix),
				to = local(c, 2 ** o),
				poly = (rings, kind) =>
					rings.flatMap((r) => {
						const p = clipPoly(ccw(r).map(to));
						return p ? [feature("Polygon", [p], { kind })] : [];
					});
			const lines = roads
				.filter((r) => o > 8 || r.kind !== "minor_road")
				.flatMap((r) =>
					clipLine(r.pts.map(to)).map((p) =>
						feature("LineString", p, {
							kind: r.kind,
							kind_detail: r.detail,
							...(r.name && { name: r.name, "name:en": "Road " + r.name }),
							...(r.ref && { ref: r.ref }),
						}),
					),
				);
			const flow = clipLine(river.map(toFace).map(to)).map((p) => feature("LineString", p, { kind: "river", name: "試し川" }));
			const layers = [
				...layer("landuse", poly([park.map(toFace)], "park")),
				...layer("water", [...poly(water, "water"), ...flow]),
				...layer("roads", lines),
			];
			if (layers.length) tiles.push({ order: o, npix, bytes: encodeTile(layers) });
		}
	return writeBundle(
		new URL("map/", OUT),
		{
			made: "2026-12-28T00:00:00.000Z",
			kind: "vector",
			format: "mlt",
			extent: EXT,
			layers: ["earth", "landuse", "water", "roads"],
			minOrder: 0,
			maxOrder: 12,
			levels: { step: 2 },
			attribution: "Coastline: Natural Earth. Town: made up for tests",
		},
		tiles,
		true,
	);
}
function buildings() {
	const by = new Map(),
		o = 12,
		n = 2 ** o;
	for (const b of blocks) {
		const ring = ccw(b.ring.map(toFace)),
			x = (ring[0][0] + ring[2][0]) / 2,
			y = (ring[0][1] + ring[2][1]) / 2,
			id = nestOf(o, face, Math.floor(x * n), Math.floor(y * n));
		if (!by.has(id)) by.set(id, { boxes: [], meshes: [] });
		by.get(id)[b.roof ? "meshes" : "boxes"].push({ ring, h: b.h, id });
	}
	for (const t of trees) {
		const [x, y] = toFace(t.at),
			id = nestOf(o, face, Math.floor(x * n), Math.floor(y * n));
		if (!by.has(id)) by.set(id, { boxes: [], meshes: [] });
		(by.get(id).trees ??= []).push({ ...t, x, y });
	}
	const tiles = [...by].map(([npix, { boxes, meshes, trees = [] }]) => {
		const to = local(cellOf(o, npix), n),
			parts = [
				Buffer.from(
					encodeTile([
						...layer(
							"buildings",
							boxes.map((b) => feature("Polygon", [b.ring.map(to)], { height: b.h, ground: 4, source: "demo" })),
						),
						...layer(
							"trees",
							Object.values(Object.groupBy(trees, (t) => t.kind + "/" + t.h)).map((g) =>
								feature(
									"MultiPoint",
									g.map((t) => to([t.x, t.y])),
									{ kind: g[0].kind, h: g[0].h, d: 0, ground: g.map(() => "4").join(",") },
								),
							),
						),
					]),
				),
			];
		// 切妻の屋根の家：壁 4 枚＋棟（形式は SPEC 5 節の立体の層・枠 16384・z は cm）
		const ms = meshes.map((b) => {
			const p = b.ring.map((q) => {
					const t = to(q);
					return [t.x * 4, t.y * 4];
				}),
				mid = (a, c) => [Math.round((a[0] + c[0]) / 2), Math.round((a[1] + c[1]) / 2)],
				v = [...p, ...p, mid(p[0], p[1]), mid(p[2], p[3])],
				z = [0, 0, 0, 0, ...Array(4).fill(b.h * 60), b.h * 100, b.h * 100];
			return {
				xy: Int32Array.from(v.flat()),
				z: Int32Array.from(z),
				tris: Uint32Array.from([
					0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7, 4, 5, 8, 6, 7, 9, 5, 6, 9, 5, 9, 8, 7, 4, 8, 7,
					8, 9,
				]),
			};
		});
		if (ms.length)
			parts.push(
				Buffer.from(
					encodeMltMeshLayer(
						"buildings3d",
						16384,
						ms,
						ms.map(() => 4),
					),
				),
			);
		return { order: o, npix, bytes: Buffer.concat(parts) };
	});
	return writeBundle(
		new URL("buildings/", OUT),
		{
			made: "2026-12-28T00:00:00.000Z",
			kind: "vector",
			format: "mlt",
			extent: EXT,
			layers: ["buildings", "buildings3d", "trees"],
			minOrder: 12,
			maxOrder: 12,
			attribution: "",
		},
		tiles,
		true,
	);
}
function power() {
	const o = 12,
		n = 2 ** o,
		by = new Map(),
		add = (id, f) => by.set(id, [...(by.get(id) ?? []), f]),
		idOf = ([x, y]) => nestOf(o, face, Math.floor(x * n), Math.floor(y * n));
	for (const p of pylons) {
		const q = toFace(p.at),
			id = idOf(q);
		add(id, feature("Point", local(cellOf(o, id), n)(q), { kind: "tower", h: p.h, az: p.az, t: p.t, n: 6, gnd: 4 }));
	}
	pylons.slice(1).forEach((b, i) => {
		const p = [pylons[i], b].map((t) => toFace(t.at)),
			id = idOf([(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2]);
		add(id, feature("LineString", p.map(local(cellOf(o, id), n)), { kind: "span", n: 6 }));
	});
	// 索道：公園の北から西の家並みへ（鉄塔と違い、引いた段にも在る）
	const way = [
			[-1100, 900],
			[-300, 500],
		].map(toFace),
		steps = 64,
		at = (i) => [0, 1].map((k) => way[0][k] + ((way[1][k] - way[0][k]) * i) / steps),
		tiles = [];
	for (const o of [8, 10, 12]) {
		const n = 2 ** o,
			ropes = new Map();
		for (let i = 0; i < steps; i++) {
			const a = at(i),
				id = nestOf(o, face, Math.floor(a[0] * n), Math.floor(a[1] * n));
			ropes.set(id, [
				...(ropes.get(id) ?? []),
				feature("LineString", [a, at(i + 1)].map(local(cellOf(o, id), n)), { kind: "aerialway" }),
			]);
		}
		for (const npix of new Set([...(o === 12 ? by.keys() : []), ...ropes.keys()]))
			tiles.push({
				order: o,
				npix,
				bytes: Buffer.concat([
					...(o === 12 && by.has(npix) ? [encodeTile(layer("power", by.get(npix)))] : []),
					...(ropes.has(npix) ? [encodeTile(layer("aerialways", ropes.get(npix)))] : []),
				]),
			});
	}
	return writeBundle(
		new URL("power/", OUT),
		{
			made: "2026-12-28T00:00:00.000Z",
			kind: "vector",
			format: "mlt",
			extent: EXT,
			layers: ["power", "aerialways"],
			minOrder: 8,
			maxOrder: 12,
			orderStep: 2,
			attribution: "",
		},
		tiles,
		true,
	);
}
function places() {
	const P = [
		["city", "東京", "Tokyo", 139.692, 35.69, 9e6],
		["city", "大阪", "Osaka", 135.502, 34.694, 2.7e6],
		["city", "名古屋", "Nagoya", 136.907, 35.181, 2.3e6],
		["city", "札幌", "Sapporo", 141.354, 43.062, 1.9e6],
		["city", "福岡", "Fukuoka", 130.402, 33.59, 1.6e6],
		["city", "甲府", "Kofu", 138.568, 35.664, 1.8e5],
		["town", "富士吉田", "Fujiyoshida", 138.808, 35.487, 5e4],
		["station", "中央", "Central", ...move(CITY, 60, 40)],
		["suburb", "丸の内", "Marunouchi", ...move(CITY, -300, 60)],
		["quarter", "川端", "Riverside", ...move(CITY, 1250, 300)],
		["quarter", "公園前", "Parkside", ...move(CITY, -900, 1000)],
	];
	const tiles = [];
	for (const [o, kinds] of [
		[6, ["city", "town"]],
		[10, ["station", "suburb", "quarter"]],
	]) {
		const by = new Map();
		for (const [kind, name, en, lon, lat, population = 0] of P)
			if (kinds.includes(kind)) {
				const id = lonLatToNest(lon, lat, o),
					f = lonLatToXYF(lon, lat),
					c = cellOf(o, id),
					props = { kind, name, "name:en": en, population };
				props["name:ja"] = name;
				by.set(id, [...(by.get(id) ?? []), feature("Point", local(c, 2 ** o)([f.x, f.y]), props)]);
			}
		for (const [npix, f] of by) tiles.push({ order: o, npix, bytes: encodeTile(layer("places", f)) });
	}
	return writeBundle(
		new URL("places/", OUT),
		{
			made: "2026-12-28T00:00:00.000Z",
			kind: "vector",
			format: "mlt",
			extent: EXT,
			layers: ["places"],
			minOrder: 6,
			maxOrder: 10,
			levels: { step: 4 },
			attribution: "",
		},
		tiles,
		true,
	);
}
/** 建物の細かい形（LoD3）：高い棟の 1 つを、窓の絵と赤い屋根の GLB に替える */
function models() {
	const b = blocks.filter((b) => Math.hypot(...b.ring[0]) < 260 && !b.roof).sort((a, b) => b.h - a.h)[0],
		[[x0, y0], , [x1, y1]] = b.ring,
		w = (x1 - x0) / 2,
		d = (y1 - y0) / 2,
		h = b.h,
		r = h * 0.35;
	const S = 64,
		px = Buffer.alloc((S * 3 + 1) * S);
	for (let y = 0; y < S; y++)
		for (let x = 0; x < S; x++) px.set(x % 16 > 3 && y % 16 > 5 ? [70, 105, 140] : [225, 215, 195], y * (S * 3 + 1) + 1 + x * 3);
	const chunk = (t, a) => {
			const o = Buffer.alloc(12 + a.length);
			o.writeUInt32BE(a.length);
			o.write(t, 4);
			o.set(a, 8);
			o.writeUInt32BE(crc32(o.subarray(4, 8 + a.length)), 8 + a.length);
			return o;
		},
		head = Buffer.alloc(13);
	head.writeUInt32BE(S);
	head.writeUInt32BE(S, 4);
	head.set([8, 2], 8);
	const png = Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk("IHDR", head),
		chunk("IDAT", deflateSync(px)),
		chunk("IEND", Buffer.alloc(0)),
	]);
	// 壁 4 枚（glTF の軸：東＝+X・上＝+Y・南＝+Z）と、法線の無い四角錐の屋根
	const c = [
			[-w, d],
			[w, d],
			[w, -d],
			[-w, -d],
		],
		pos = [],
		nor = [],
		uv = [],
		idx = [];
	c.forEach((a, i) => {
		const e = c[(i + 1) % 4],
			l = Math.hypot(e[0] - a[0], e[1] - a[1]),
			n = [(e[1] - a[1]) / l, 0, -(e[0] - a[0]) / l].map((v) => -v),
			k = i * 4;
		pos.push(a[0], 0, a[1], e[0], 0, e[1], e[0], h, e[1], a[0], h, a[1]);
		for (let j = 0; j < 4; j++) nor.push(...n);
		uv.push(0, h / 16, l / 16, h / 16, l / 16, 0, 0, 0);
		idx.push(k, k + 1, k + 2, k, k + 2, k + 3);
	});
	const roof = c.flatMap((a, i) => {
			const e = c[(i + 1) % 4];
			return [a[0], h, a[1], e[0], h, e[1], 0, h + r, 0];
		}),
		bufs = [Float32Array.from(pos), Float32Array.from(nor), Float32Array.from(uv), Uint16Array.from(idx), Float32Array.from(roof)].map(
			(a) => Buffer.from(a.buffer),
		);
	bufs.push(png);
	let o = 0;
	const pad = (a, f = 0) => Buffer.concat([a, Buffer.alloc(-a.length & 3, f)]),
		bufferViews = bufs.map((a) => {
			const v = { buffer: 0, byteOffset: o, byteLength: a.length };
			o += pad(a).length;
			return v;
		}),
		acc = (bufferView, componentType, type, count) => ({ bufferView, componentType, type, count });
	const json = pad(
		Buffer.from(
			JSON.stringify({
				asset: { version: "2.0" },
				scene: 0,
				scenes: [{ nodes: [0] }],
				nodes: [{ mesh: 0 }],
				meshes: [
					{
						primitives: [
							{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 },
							{ attributes: { POSITION: 4 }, material: 1 },
						],
					},
				],
				materials: [
					{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
					{ pbrMetallicRoughness: { baseColorFactor: [0.6, 0.03, 0.02, 1] } },
				],
				textures: [{ source: 0 }],
				images: [{ bufferView: 5, mimeType: "image/png" }],
				accessors: [
					acc(0, 5126, "VEC3", 16),
					acc(1, 5126, "VEC3", 16),
					acc(2, 5126, "VEC2", 16),
					acc(3, 5123, "SCALAR", 24),
					acc(4, 5126, "VEC3", 12),
				],
				bufferViews,
				buffers: [{ byteLength: o }],
			}),
		),
		32,
	);
	const bin = Buffer.concat(bufs.map((a) => pad(a))),
		u32 = (...v) => Buffer.from(Uint32Array.from(v).buffer),
		glb = Buffer.concat([
			u32(0x46546c67, 2, 28 + json.length + bin.length, json.length, 0x4e4f534a),
			json,
			u32(bin.length, 0x004e4942),
			bin,
		]);
	const [lon, lat] = move(CITY, (x0 + x1) / 2, (y0 + y1) / 2),
		at = b.ring.map(([x, y]) => move(CITY, x, y)),
		npix = lonLatToNest(lon, lat, 12),
		file = `${npix}/00000000000000d3.glb`,
		dir = new URL("models/", OUT);
	mkdirSync(new URL(`${npix}/`, dir), { recursive: true });
	writeFileSync(new URL(file, dir), glb);
	writeFileSync(
		new URL("index.json", dir),
		JSON.stringify({
			version: 1,
			items: [
				{
					file,
					bytes: glb.length,
					order: 12,
					npix,
					lon,
					lat,
					ground: 4,
					height: h + r,
					triangles: 12,
					bbox: [at[0][0], at[0][1], at[2][0], at[2][1]],
					footprint: [[at]],
					source: "test model",
				},
			],
		}),
	);
	return 1;
}
rmSync(OUT, { recursive: true, force: true });
console.log(
	`map ${map()}, dem ${dem()}, buildings ${buildings()} (${blocks.length} houses), places ${places()}, power ${power()}, models ${models()}, moon ${moonDem()} + ${moonColor()}, satellite ${satellite()} tiles → v3/public/demo/`,
);
