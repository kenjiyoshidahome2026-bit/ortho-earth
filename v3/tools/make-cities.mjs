// 全国の市区町村の境と国勢調査の数字 public/japan/cities.topojson.gz と、登記所の地図・筆ポリゴンの在り処 public/japan/lots.json.gz を作る（japan/ が使う）。
// 元は v2 と同じ：境＝bucket の GIS/pbf/admin_all（国土数値情報 N03）、数字＝packages/jp/census。境は、隣と分け合う線ごとに間引くので、隙間も重なりもできない。
// 使い方：curl -o /tmp/admin_all https://api.ortho-earth.com/bucket/GIS/pbf/admin_all && node tools/make-cities.mjs /tmp/admin_all
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { GeoPBFBase } from "geopbf/pbf-base";
/** 間引く幅（m）・残す島の広さ（km²）・座標の刻み（度） */
const STEP = 60,
	LEAST = 0.05,
	Q = 1e-4;
const jp = (n) => JSON.parse(readFileSync(new URL(`../../packages/jp/census/${n}.json`, import.meta.url), "utf8")),
	raw = readFileSync(process.argv[2]);
const pbf = await new GeoPBFBase().set(raw[0] === 0x1f ? gunzipSync(raw) : raw),
	{ features } = pbf.geojson;
const rows = new Map(jp("manifest").map((e) => [e.code, e])),
	p20 = jp("2020-pop"),
	s15 = jp("2015-stats"),
	a20 = jp("2020-ages"),
	p25 = jp("2025-pop");

const key = (p) => `${Math.round(p[0] * 1e7)},${Math.round(p[1] * 1e7)}`,
	area = (r) => {
		let a = 0;
		for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1];
		return Math.abs(a / 2) * 111.32 ** 2 * Math.cos((r[0][1] * Math.PI) / 180);
	};
const cities = features
	.filter((f) => f.properties.name !== "北海道" && f.geometry)
	.map((f) => {
		// "北海道" だけの名は、市区町村に重なる振興局の面
		const polys = (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates).map((p) =>
				p.map((r) => r.filter((q, i) => !i || key(q) !== key(r[i - 1]))),
			),
			most = Math.max(...polys.map((p) => area(p[0])));
		return {
			code: f.properties.code,
			name: f.properties.name,
			polys: polys.filter((p) => area(p[0]) >= Math.min(LEAST, most)).map((p) => p.filter((r, i) => !i || area(r) >= LEAST / 10)),
		};
	});
// 両隣が違う点＝線の分かれ目
const beside = new Map(),
	knots = new Set();
for (const c of cities)
	for (const p of c.polys)
		for (const r of p)
			for (let i = 0, n = r.length - 1; i < n; i++) {
				const k = key(r[i]),
					pair = [key(r[(i + n - 1) % n]), key(r[i + 1])].sort().join("|"),
					was = beside.get(k);
				if (was === undefined) beside.set(k, pair);
				else if (was !== pair) knots.add(k);
			}
beside.clear();
const arcs = [],
	known = new Map();
function thin(l) {
	const cos = Math.cos((l[0][1] * Math.PI) / 180) * 111320,
		keep = new Uint8Array(l.length);
	keep[0] = keep[l.length - 1] = 1;
	const todo = [[0, l.length - 1]];
	while (todo.length) {
		const [a, b] = todo.pop(),
			dx = (l[b][0] - l[a][0]) * cos,
			dy = (l[b][1] - l[a][1]) * 111320,
			d2 = dx * dx + dy * dy;
		let far = STEP,
			at = 0;
		for (let i = a + 1; i < b; i++) {
			const x = (l[i][0] - l[a][0]) * cos,
				y = (l[i][1] - l[a][1]) * 111320,
				t = d2 ? Math.max(0, Math.min(1, (x * dx + y * dy) / d2)) : 0,
				d = Math.hypot(x - t * dx, y - t * dy);
			if (d > far) {
				far = d;
				at = i;
			}
		}
		if (at) {
			keep[at] = 1;
			todo.push([a, at], [at, b]);
		}
	}
	return l.filter((_, i) => keep[i]);
}
/** 分かれ目の間の 1 本 → 番号（逆向きは ~番号） */
function arcOf(l) {
	const f = l.map(key).join(" "),
		b = known.get(f);
	if (b !== undefined) return b;
	const back = [...l].reverse(),
		n = arcs.length;
	let t = thin(l);
	if (key(l[0]) === key(l[l.length - 1]) && t.length < 4) {
		const s = Math.max(1, Math.floor((l.length - 1) / 3));
		t = [l[0], l[s], l[Math.min(l.length - 2, 2 * s)], l[l.length - 1]];
	} // 小さな島も、面のまま残す
	arcs.push(t);
	known.set(f, n);
	known.set(back.map(key).join(" "), ~n);
	return n;
}
function ringOf(r) {
	const n = r.length - 1;
	let s = 0;
	while (s < n && !knots.has(key(r[s]))) s++;
	if (s === n) {
		let m = 0;
		for (let i = 1; i < n; i++) if (key(r[i]) < key(r[m])) m = i;
		return [arcOf([...r.slice(m, n), ...r.slice(0, m), r[m]])];
	} // 分かれ目の無い輪は、いつも同じ点から
	const out = [],
		turn = [...r.slice(s, n), ...r.slice(0, s), r[s]];
	let from = 0;
	for (let i = 1; i < turn.length; i++)
		if (knots.has(key(turn[i]))) {
			out.push(arcOf(turn.slice(from, i + 1)));
			from = i;
		}
	return out;
}
const old = (g) => (g?.length === 32 ? (g[13] + g[14] + g[15] + g[29] + g[30] + g[31]) / g.reduce((a, b) => a + b, 0) : null);
const geometries = cities.map(({ code, name, polys }) => {
	const m = code.endsWith("000") ? undefined : rows.get(code),
		a = (m && p20[code]?.[0]) || null,
		b = s15[code]?.pop?.[0],
		c = m && p25[code]?.pop?.[0],
		o = old(a20[code]);
	return {
		type: "MultiPolygon",
		arcs: polys.map((p) => p.map(ringOf)),
		properties: {
			code,
			name,
			pop: a,
			density: m?.density ?? null,
			hh: m?.hh ?? null,
			change: a && b ? +(((a - b) / b) * 100).toFixed(2) : null,
			aging: o === null ? null : +(o * 100).toFixed(1),
			pop2025: c ?? null,
			change2025: a && c ? +(((c - a) / a) * 100).toFixed(2) : null,
		},
	};
});
let points = 0;
const lines = arcs.map((l) => {
	let x = 0,
		y = 0;
	const out = [];
	for (const p of l) {
		const u = Math.round((p[0] - 122) / Q),
			v = Math.round((p[1] - 20) / Q);
		if (out.length && u === x && v === y) continue;
		out.push([u - x, v - y]);
		x = u;
		y = v;
	}
	if (out.length < 2) out.push([0, 0]);
	points += out.length;
	return out;
});
mkdirSync(new URL("../public/japan/", import.meta.url), { recursive: true });
const put = (n, o) => {
	const b = gzipSync(JSON.stringify(o), { level: 9 });
	writeFileSync(new URL(`../public/japan/${n}`, import.meta.url), b);
	console.log(n, b.length);
};
put("cities.topojson.gz", {
	type: "Topology",
	transform: { scale: [Q, Q], translate: [122, 20] },
	objects: { cities: { type: "GeometryCollection", geometries } },
	arcs: lines,
});
// 登記所の地図：G 空間情報センターの、市区町村ごとの GeoJSON（コード → 置き場の後ろ）。筆ポリゴン：検査数字の付いた 6 桁
const HEAD = "https://www.geospatial.jp/ckan/dataset/",
	list = JSON.parse(readFileSync(new URL("../../apps/census2020/data/moj-geojson.json", import.meta.url), "utf8")),
	moj = {};
for (const e of list) {
	if (!e.target.startsWith(HEAD)) throw new Error(e.target);
	moj[e.name.slice(0, 5)] ??= e.target.slice(HEAD.length);
}
put("lots.json.gz", { moj, farm: jp("maff-codes") });
console.log({ cities: cities.length, arcs: arcs.length, points, noStats: geometries.filter((g) => g.properties.pop === null).length });
