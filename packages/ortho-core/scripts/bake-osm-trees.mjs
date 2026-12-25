#!/usr/bin/env node
// OSM の木（natural=tree の点・natural=tree_row の並木の線）を、EqualTiles の小さな束（層 trees・点だけ）に焼く（2026-12-24・Kenji「森はやめて街路樹だけに」→ カード「OSM の木の点を小さな別の束に」）。
// 基図は焼き直さない＝読む側が追加の束（?treetiles=）として基図の最も細かい段のタイルに重ね（頁の置き場からの住所・例 ?treetiles=/unmap-equaltiles/local/osm-trees/）、?trees=osm の時に 1 本 8 B の木（trees.ts osmTrees・treeshape.ts）で描く。
//
// 使い方（repo の根から・HPX_AUTHALIC=1＝新版）:
//   osmium tags-filter japan-latest.osm.pbf n/natural=tree w/natural=tree_row -o trees.osm.pbf
//   osmium extract --bbox=139.68,35.66,139.73,35.70 trees.osm.pbf -o box.osm.pbf   # 範囲（任意）
//   osmium export box.osm.pbf -f geojsonseq -o trees.geojsonl
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/bake-osm-trees.mjs --in=trees.geojsonl --out=bake-out/hpx/osm-trees --order=12 [--row-step=8] [--box=W,S,E,N] [--ground-dem=<標高の束の置き場（index.json＋face{f}.pmtiles）>]
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=bake-out/hpx/osm-trees --out=bake-out/hpx/osm-trees-pm --name="OSM trees"
// 層 trees の地物：同じ (kind, h, d) の木を 1 つの MultiPoint にまとめる。kind＝0 針葉樹（leaf_type=needleleaved）・1 広葉樹（それ以外）、h＝樹高 m（height の数・無ければ 0）、
// d＝樹冠の直径 m、ground＝足元の標高 m を点の順にカンマでつないだ文字列（--ground-dem の段 9・0.5 m 刻み＝建物と同じ・Kenji 2026-12-25「groundは必要です」）。
//   ground を地物をまとめる鍵に入れると地物が細かく割れ、解いたタイルが 1 本 7.8 → 20.9 B に増えた → 木ごとの値の列にした（Kenji「やりましょう」）。点は升の中で北から帯ごとに並べる。
// 並木（tree_row）は線に沿って --row-step m ごと（既定 8 m）に 1 本。段は基図の最も細かい段と同じ（--order・既定 12）だけ。
// 許諾：© OpenStreetMap contributors（ODbL）。
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { lonLatToXYF, nestOf, hpxPath, hpxLatMode, hpxEllipsoid, cellOf } from "../src/healpix.ts";
import { encodeHpxVt } from "../src/healpixvt.ts";
import { createHpxDem, checkHpxDemIndex } from "../src/elevation/hpxdem.ts";
import { openPMTiles } from "./lib/pm-read.mjs";

const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const IN = opt("in"), OUT = opt("out", "bake-out/hpx/osm-trees"), ORDER = +opt("order", 12), STEP = +opt("row-step", 8), E = 4096;
const BOX = opt("box")?.split(",").map(Number) ?? null, GD = opt("ground-dem");
if (!IN) { console.error("--in=<GeoJSONSeq> が要る"); process.exit(1); }

const tiles = new Map();   // npix → Map<"kind/h/d", [x, y, ground][]>（タイルの枠の x, y・足元の標高 m か null）
const n = 2 ** ORDER, st = { nodes: 0, rows: 0, rowTrees: 0, out: 0 };
const pend = [];   // [経度, 緯度, kind, h, d]（足元の標高を引いてから升へ）
function put(lon, lat, kind, h, d = 0) {
	if (BOX && (lon < BOX[0] || lat < BOX[1] || lon > BOX[2] || lat > BOX[3])) { st.out++; return; }
	pend.push([lon, lat, kind, h, d]);
}
function bin(lon, lat, kind, h, d, g) {
	const f = lonLatToXYF(lon, lat), ix = Math.min(n - 1, Math.floor(f.x * n)), iy = Math.min(n - 1, Math.floor(f.y * n)), npix = nestOf(ORDER, f.face, ix, iy);
	const x = Math.min(E - 1, Math.round((f.x * n - ix) * E)), y = Math.min(E - 1, Math.round((f.y * n - iy) * E));
	let t = tiles.get(npix); if (!t) tiles.set(npix, t = new Map());
	const key = `${kind}/${h}/${d}`; let a = t.get(key); if (!a) t.set(key, a = []);
	a.push([x, y, g]);
}
const kindOf = p => p.leaf_type === "needleleaved" ? 0 : 1;
// 樹冠の直径（diameter_crown・m・0.5 m 刻み・無ければ 0＝高さからの形）
const crownOf = p => { const v = parseFloat(String(p.diameter_crown ?? "")); return Number.isFinite(v) && v > 0.5 && v < 60 ? Math.round(v * 2) / 2 : 0; };
const heightOf = p => { const v = parseFloat(String(p.height ?? "")); return Number.isFinite(v) && v > 1 && v < 64 ? Math.round(v * 4) / 4 : 0; };   // 0.25 m 刻み（描き手の TREE_H_STEP と同じ・Kenji 2026-12-24「0.25m 単位でもいい」）
// 経緯度の 2 点の間の距離（m・短い区間の平面近似）
const distM = (a, b) => { const cl = Math.cos((a[1] + b[1]) / 2 * Math.PI / 180); return Math.hypot((b[0] - a[0]) * 111320 * cl, (b[1] - a[1]) * 110540); };

const rl = readline.createInterface({ input: fs.createReadStream(IN), crlfDelay: Infinity });
for await (const raw of rl) {
	const line = raw.replace(/^\x1e/, "").trim();
	if (!line) continue;
	const g = JSON.parse(line), p = g.properties || {}, geom = g.geometry;
	if (!geom) continue;
	const kind = kindOf(p), h = heightOf(p), d = crownOf(p);
	if (geom.type === "Point" && p.natural === "tree") { put(geom.coordinates[0], geom.coordinates[1], kind, h, d); st.nodes++; }
	else if (geom.type === "LineString" && p.natural === "tree_row") {
		st.rows++;
		const c = geom.coordinates; let next = STEP / 2;   // 次の木までの距離（端から半分の間隔をあけて置き始める・区間をまたいで持ち越す）
		for (let i = 0; i + 1 < c.length; i++) {
			const L = distM(c[i], c[i + 1]); let s = next;
			for (; s <= L; s += STEP) { const t = L > 0 ? s / L : 0; put(c[i][0] + (c[i + 1][0] - c[i][0]) * t, c[i][1] + (c[i + 1][1] - c[i][1]) * t, kind, h, d); st.rowTrees++; }
			next = s - L;
		}
	}
}
// 足元の標高（建物と同じ＝段 9・0.5 m 刻み）。--ground-dem が無ければ ground を持たない（描き手が標高の束から引く）
const gpm = [], dem = GD ? createHpxDem({ index: checkHpxDemIndex(JSON.parse(fs.readFileSync(path.join(GD, "index.json"), "utf8"))), lowMem: true,
	fetchRaw: async (o, nn) => { const c = cellOf(o, nn); const pm = await (gpm[c.face] ??= openPMTiles(path.join(GD, `face${c.face}.pmtiles`))); const t = await pm.get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; } }) : null;
let noG = 0;
for (const [lon, lat, kind, h, d] of pend) {
	let g = null;
	if (dem) { const v = await dem.height(lon, lat, 9); if (Number.isFinite(v)) g = Math.round(v * 2) / 2; else noG++; }
	bin(lon, lat, kind, h, d, g);
}
fs.mkdirSync(OUT, { recursive: true });
const list = [];
let bytes = 0, maxB = 0, trees = 0;
for (const [npix, groups] of [...tiles].sort((a, b) => a[0] - b[0])) {
	const features = [...groups].sort((a, b) => a[0] < b[0] ? -1 : 1).map(([key, P]) => {
		const [kind, h, d] = key.split("/").map(Number), hasG = P.some(p => p[2] != null);
		P.sort((a, b) => (a[1] >> 6) - (b[1] >> 6) || a[0] - b[0]);   // 64 単位の帯ごとに西から＝隣の木が近い（点の差分も足元の標高も小さい）
		trees += P.length;
		return { type: "point", parts: [P.map(p => [p[0], p[1]])], props: { kind, h, ...(d ? { d } : {}), ...(hasG ? { ground: P.map(p => p[2] ?? "").join(",") } : {}) } };
	});
	const buf = encodeHpxVt([{ name: "trees", extent: E, features }]), rel = hpxPath(ORDER, npix, "mvt"), f = path.join(OUT, rel);
	fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf);
	list.push(rel); bytes += buf.length; maxB = Math.max(maxB, buf.length);
}
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: "OSM natural=tree・natural=tree_row（bake-osm-trees.mjs）・© OpenStreetMap contributors・ODbL", attribution: "© OpenStreetMap contributors", layers: ["trees"], ...(GD ? { ground: { from: path.basename(path.resolve(GD)), order: 9, step: 0.5 } } : {}), minOrder: ORDER, maxOrder: ORDER, extent: E, tiles: list, bytes }, null, 1));
console.log(`[osm-trees] 点 ${st.nodes}・並木 ${st.rows} 本（木 ${st.rowTrees}）・範囲の外 ${st.out}・木 ${trees} 本${dem ? `（足元の標高なし ${noG}）` : ""}・${list.length} 枚・${(bytes / 1e3).toFixed(1)} KB（1 枚の最大 ${(maxB / 1e3).toFixed(1)} KB）`);
