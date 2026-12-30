// 引いた時の地名と線（国名・首都・大きな都市・国境・州の境・川・湖）の束を public/world/ に作る。材料は Natural Earth 10m（パブリックドメイン）。
// 出す zoom・字の大きさ・優先の決まりは v2 の packages/ortho-core/src/worldcontent.ts と同じ。
// 使い方：node tools/make-world.mjs [Natural Earth の geojson を置くフォルダ（無ければ取って置く）]
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { encodeTile } from "@maplibre/mlt";
import { cellOf, lonLatToXYF, nestOf } from "equaltiles";
import { EXT, clipLine, clipPoly, feature, layer, local, writeBundle } from "./bundle.mjs";

const TAG = "v5.1.2",
	CACHE = process.argv[2] ?? "node_modules/.cache/ne",
	OUT = new URL("../public/world/", import.meta.url);
/** 線と湖を持つ段。地名は段 0 だけ */
const ORDERS = [1, 2, 3];
/** 地名の言語（Natural Earth が持つ全部） */
const LANGS = [
	"ja",
	"en",
	"zh",
	"ko",
	"fr",
	"de",
	"es",
	"pt",
	"it",
	"nl",
	"pl",
	"ru",
	"uk",
	"hu",
	"sv",
	"tr",
	"el",
	"id",
	"vi",
	"bn",
	"hi",
	"ar",
	"fa",
	"ur",
	"he",
];

async function ne(name) {
	const file = join(CACHE, `${name}.json`);
	if (!existsSync(file)) {
		const r = await fetch(`https://raw.githubusercontent.com/nvkelso/natural-earth-vector/${TAG}/geojson/ne_10m_${name}.geojson`);
		if (!r.ok) throw new Error(`${name}: ${r.status}`);
		mkdirSync(CACHE, { recursive: true });
		writeFileSync(file, await r.text());
	}
	// 属性の名前は、層によって大文字と小文字が違う
	return JSON.parse(readFileSync(file, "utf8")).features.map((f) => ({
		g: f.geometry,
		p: Object.fromEntries(Object.entries(f.properties).map(([k, v]) => [k.toUpperCase(), v])),
	}));
}
const linesOf = (g) => (!g ? [] : g.type === "LineString" ? [g.coordinates] : g.coordinates),
	polysOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);

// ── 経緯度の線 → 面ごとの線（面の座標 0〜1）。面の境を跨ぐ所は、境の両側の点を足して切る
const STEP = 0.25; // 度。まっすぐな長い線は、これより短く刻む
function byFace(line) {
	const out = [];
	let cur = null;
	const at = (a, b, t) => lonLatToXYF(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t),
		add = (q) => {
			if (cur?.face !== q.face) out.push((cur = { face: q.face, pts: [] }));
			cur.pts.push([q.x, q.y]);
		};
	for (let i = 0; i < line.length; i++) {
		if (!i) {
			add(lonLatToXYF(...line[0]));
			continue;
		}
		const a = line[i - 1],
			b = line[i],
			n = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / STEP));
		for (let k = 1; k <= n; k++) {
			const q = at(a, b, k / n);
			if (q.face !== cur.face) {
				let lo = (k - 1) / n,
					hi = k / n;
				for (let j = 0; j < 40; j++) {
					const m = (lo + hi) / 2;
					if (at(a, b, m).face === cur.face) lo = m;
					else hi = m;
				}
				add(at(a, b, lo));
				add(at(a, b, hi));
			}
			add(q);
		}
	}
	return out;
}
/** 輪 → 面ごとの輪。境で切れた所は境に沿ってつなぐ（湖は面の角を含まない） */
function ringByFace(ring) {
	const by = new Map();
	for (const { face, pts } of byFace(ring)) by.set(face, [...(by.get(face) ?? []), ...pts]);
	return [...by].map(([face, pts]) => ({ face, pts }));
}
/** Douglas–Peucker（eps＝タイルの画素の数え方で、整数座標のまま） */
function simplify(p, eps) {
	const keep = new Uint8Array(p.length);
	keep[0] = keep[p.length - 1] = 1;
	for (const stack = [[0, p.length - 1]]; stack.length;) {
		const [a, b] = stack.pop(),
			dx = p[b][0] - p[a][0],
			dy = p[b][1] - p[a][1],
			l = dx * dx + dy * dy;
		let far = eps * eps,
			at = -1;
		for (let i = a + 1; i < b; i++) {
			const x = p[i][0] - p[a][0],
				y = p[i][1] - p[a][1],
				t = l ? Math.min(1, Math.max(0, (x * dx + y * dy) / l)) : 0,
				d = (x - dx * t) ** 2 + (y - dy * t) ** 2;
			if (d > far) {
				far = d;
				at = i;
			}
		}
		if (at >= 0) {
			keep[at] = 1;
			stack.push([a, at], [at, b]);
		}
	}
	return p.filter((_, i) => keep[i]);
}

// ── 線と湖
const lines = [],
	lakes = [];
const line = (kind, minzoom, g) => {
	for (const l of linesOf(g)) for (const part of byFace(l)) if (part.pts.length > 1) lines.push({ kind, minzoom, ...part });
};
for (const { g, p } of await ne("admin_0_boundary_lines_land"))
	if (!/^(Overlay|Lease|Unrecognized)/.test(p.FEATURECLA))
		line(/^(Disputed|Line of control|Indefinite|Indeterminant)/.test(p.FEATURECLA) ? "disputed" : "border", 0, g);
for (const { g } of await ne("admin_0_boundary_lines_maritime_indicator")) line("maritime", 4, g);
for (const { g, p } of await ne("admin_1_states_provinces_lines"))
	if (/^Admin-1 (region )?boundary/.test(p.FEATURECLA) && p.MIN_ZOOM <= 7) line("admin1", 4, g);
for (const { g, p } of await ne("rivers_lake_centerlines"))
	if (g && p.FEATURECLA === "River" && p.MIN_ZOOM <= 6) line("ne_river", p.MIN_ZOOM, g);
for (const { g, p } of await ne("lakes"))
	if (p.MIN_ZOOM <= 6)
		for (const rings of polysOf(g))
			rings.forEach((r, hole) => {
				for (const part of ringByFace(r)) lakes.push({ hole: hole > 0, id: lakes.length, minzoom: p.MIN_ZOOM, ...part });
			});

const area = (r) =>
	r.reduce((s, p, i) => {
		const q = r[(i + 1) % r.length];
		return s + p.x * q.y - q.x * p.y;
	}, 0) / 2;
const tiles = [];
for (const o of ORDERS) {
	const n = 2 ** o,
		by = new Map(),
		most = o === ORDERS.at(-1) ? 99 : 4.1 + o,
		eps = 0.6 / 1024 / n;
	/** 形の箱が触れるタイルごとに fn(番地, 升) */
	const each = (face, pts, fn) => {
		let [x0, y0, x1, y1] = [1, 1, 0, 0];
		for (const [x, y] of pts) {
			x0 = Math.min(x0, x);
			y0 = Math.min(y0, y);
			x1 = Math.max(x1, x);
			y1 = Math.max(y1, y);
		}
		const m = 0.03 / n,
			cell = (v) => Math.min(n - 1, Math.max(0, Math.floor(v * n)));
		for (let iy = cell(y0 - m); iy <= cell(y1 + m); iy++)
			for (let ix = cell(x0 - m); ix <= cell(x1 + m); ix++) {
				const id = nestOf(o, face, ix, iy);
				fn(by.get(id) ?? by.set(id, { lines: [], lakes: [] }).get(id), cellOf(o, id));
			}
	};
	for (const l of lines)
		if (l.minzoom <= most) {
			const pts = simplify(l.pts, eps);
			each(l.face, pts, (t, c) => {
				for (const p of clipLine(pts.map(local(c, n))))
					if (p.length > 1 && p.some((q) => q.x !== p[0].x || q.y !== p[0].y))
						t.lines.push(feature("LineString", p, { kind: l.kind, minzoom: l.minzoom }));
			});
		}
	for (const l of lakes)
		if (l.minzoom <= most) {
			const pts = simplify([...l.pts, l.pts[0]], eps).slice(0, -1);
			if (pts.length > 2)
				each(l.face, pts, (t, c) => {
					let p = clipPoly(pts.map(local(c, n)));
					if (!p || Math.abs(area(p)) < 60) return;
					if (area(p) < 0) p = p.reverse();
					t.lakes.push(feature("Polygon", [p], { kind: l.hole ? "island" : "lake", minzoom: l.minzoom }));
				});
		}
	for (const [npix, t] of by)
		if (t.lines.length + t.lakes.length)
			tiles.push({ order: o, npix, bytes: encodeTile([...layer("lines", t.lines), ...layer("lakes", t.lakes)]) });
}

// ── 地名
const R = 6371.0088,
	D = Math.PI / 180;
const km2 = (g) =>
	polysOf(g).reduce(
		(s, rings) =>
			s +
			rings.reduce((t, r, hole) => {
				let a = 0;
				for (let i = 1; i < r.length; i++)
					a += (r[i][0] - r[i - 1][0]) * D * (2 + Math.sin(r[i - 1][1] * D) + Math.sin(r[i][1] * D));
				return t + (hole ? -1 : 1) * Math.abs((a * R * R) / 2);
			}, 0),
		0,
	);
const round = (px) => Math.round(px * 0.92 * 2) / 2;
/** 日本語の都市名は「市」などを 1 つだけ外す（東京都 → 東京・京都はそのまま。v2 の stripJaCitySuffix と同じ） */
const short = (s) => (s.length > 1 ? s.replace(/(特別市|広域市|直轄市|市)$/, "").replace(/^(..+)都$/, "$1") : s);
const names = (p, en, fix = (s) => s) =>
	Object.fromEntries(
		[
			["name", en],
			...LANGS.map((l) => ["name:" + l, l === "en" ? en : l === "ja" && p.NAME_JA ? fix(p.NAME_JA) : p["NAME_" + l.toUpperCase()]]),
		].filter(([, v]) => v),
	);
/** v5.1.2 より後に名前が変わった都市（英語と日本語だけ。ほかの言語は英語の名前になる） */
const RENAMED = { Q1520: { NAME_EN: "Astana", NAME_JA: "アスタナ" } };
const places = [];
for (const { g, p } of await ne("admin_0_countries")) {
	if (p.ISO_A2_EH === "-99" && !["CYN", "SOL", "KOS"].includes(p.ADM0_A3)) continue; // 基地・岩礁・帰属の無い土地
	const a = km2(g),
		[minzoom, size] =
			a >= 2e6 ? [0, 13] : a >= 5e5 ? [2.3, 12] : a >= 1e5 ? [3, 11.5] : a >= 2e4 ? [3.8, 11] : a >= 2e3 ? [4.6, 10.5] : [5.4, 10];
	places.push({
		lon: p.LABEL_X,
		lat: p.LABEL_Y,
		props: {
			kind: "country",
			minzoom,
			size: round(size),
			order: 1 - Math.min(0.9, Math.log10(Math.max(a, 1)) / 8),
			...names(p, /\./.test(p.NAME) ? p.NAME_LONG : p.NAME),
		},
	});
}
for (const { g, p } of await ne("populated_places")) {
	const cap = p.ADM0CAP === 1,
		minzoom = cap ? Math.min(p.MIN_ZOOM, 3) : p.MIN_ZOOM,
		sr = p.SCALERANK;
	if (minzoom >= 5.5) continue;
	places.push({
		lon: g.coordinates[0],
		lat: g.coordinates[1],
		props: {
			kind: cap ? "capital" : "metro",
			minzoom,
			size: round(cap ? 11.5 : sr <= 2 ? 11 : sr <= 4 ? 10.5 : 10),
			order: sr / 20,
			population: Math.max(0, p.POP_MAX),
			...names(RENAMED[p.WIKIDATAID] ?? p, RENAMED[p.WIKIDATAID]?.NAME_EN ?? (p.NAME_EN || p.NAME), short),
		},
	});
}
for (let npix = 0; npix < 12; npix++) {
	const c = cellOf(0, npix),
		f = places.flatMap((q) => {
			const at = lonLatToXYF(q.lon, q.lat);
			return at.face === npix ? [feature("Point", local(c, 1)([at.x, at.y]), q.props)] : [];
		});
	if (f.length) tiles.push({ order: 0, npix, bytes: encodeTile(layer("places", f)) });
}
rmSync(OUT, { recursive: true, force: true });
const n = writeBundle(
	OUT,
	{
		kind: "vector",
		format: "mlt",
		extent: EXT,
		layers: ["places", "lines", "lakes"],
		minOrder: 0,
		maxOrder: ORDERS.at(-1),
		attribution: "Natural Earth",
		made: TAG,
	},
	tiles,
	true,
);
console.log(`${places.length} names, ${lines.length} lines, ${lakes.length} lakes, ${n} tiles → v3/public/world/`);
