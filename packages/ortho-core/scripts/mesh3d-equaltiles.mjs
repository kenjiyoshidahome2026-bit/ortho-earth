#!/usr/bin/env node
// 国ごとの全国 LoD2 の建物（面の集まり＝屋根・壁・床の 3 次元の多角形）を EqualTiles の MLT のメッシュの束に焼く（2026-12-09・Kenji「オランダの 3D BAG 全体を」「続けてスイスも」）。
// 元＝GeoJSONSeq（1 行＝1 地物・PolygonZ か MultiPolygonZ・経度緯度 WGS84・z＝標高 m）。ogr2ogr で作って標準入力から流す：
//   ogr2ogr -f GeoJSONSeq /vsistdout/ 3dbag_nl.gpkg lod22_3d -t_srs EPSG:4326 -lco COORDINATE_PRECISION=8 | node … --in=-
// 同じ棟（--id の値が同じ行）の面を 1 つのメッシュに集め、各面を自分の平面で三角形に割る（earcut・穴あり）。
// 高さは棟の足元から（--ground＝その棟の地面の高さの属性・省けば棟の z の最小）。書式は packages/tile-formats/src/mlt-mesh.ts（PLATEAU と同じ約束・層 buildings3d）。
// 1 棟は切らずに代表点（頂点の平均）のタイル 1 枚へ丸ごと（lib/mesh-tiles.mjs の whole）。段は下の建物の束と同じ Norder 12（同じタイルで突き合わせる）。
// 目録は covers ["buildings"]＝読む側が下の束の足形を棟ごとに外す（healpix-vt-src・hpx-cover-mask＝国境のタイルで隣の国の建物が消えない）。
//
//   node packages/ortho-core/scripts/mesh3d-equaltiles.mjs --in=<geojsonl|-> --out=<置き場> --id=identificatie [--ground=b3_h_maaiveld]
//        [--order=12] [--extent=16384] [--layer=buildings3d] [--source=…] [--attribution=…] [--flush=200000]
//   同じ棟の行は続いて並んでいる物とする（離れて出た行は別のメッシュ）。--tag＝欠片の名前の頭（範囲を分けて何本も並べて焼き、最後に --merge-only でまとめる）。
//   <out>/parts/ に欠片を書き、最後に同じタイルの欠片を 1 枚にまとめて <out>/Norder{k}/Dir{d}/Npix{n}.mlt と index.json。
//   束ねるのは pack-healpix-pmtiles.mjs --in=<out> --out=<pm>（format mlt を写す）。
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import earcut from "earcut";
import { meshToHpxTiles } from "./lib/mesh-tiles.mjs";
import { encodeMltMeshLayer, Z_UNIT_M } from "../../tile-formats/src/mlt-mesh.ts";
import { hpxPath, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const D = Math.PI / 180;

/** 3 次元の多角形 1 枚（輪の列・各輪は [[lon, lat, z], …]・閉じていてよい）→ 三角形（頂点は輪の点の通し番号） をこの棟の頂点の列へ足す。
 *  平面への写し：経緯度を棟の原点からの m に直し、法線（Newell）の一番大きい軸を捨てた 2 次元で earcut */
export function triangulatePolygon3d(rings, out, o) {
	const kx = 111320 * Math.cos(o.lat * D), ky = 110540;
	const pts = [], holes = [];
	for (let r = 0; r < rings.length; r++) {
		let ring = rings[r]; const n0 = ring.length;
		if (n0 > 1 && ring[0][0] === ring[n0 - 1][0] && ring[0][1] === ring[n0 - 1][1] && (ring[0][2] ?? 0) === (ring[n0 - 1][2] ?? 0)) ring = ring.slice(0, -1);
		if (ring.length < 3) { if (r === 0) return 0; continue; }
		if (r > 0) holes.push(pts.length);
		for (const p of ring) pts.push(p);
	}
	const n = pts.length; if (n < 3) return 0;
	const m = new Float64Array(n * 3);
	for (let i = 0; i < n; i++) { m[3 * i] = (pts[i][0] - o.lon) * kx; m[3 * i + 1] = (pts[i][1] - o.lat) * ky; m[3 * i + 2] = pts[i][2] ?? 0; }
	let nx = 0, ny = 0, nz = 0;   // Newell の法線（外周だけ）
	const outer = holes.length ? holes[0] : n;
	for (let i = 0; i < outer; i++) { const j = (i + 1) % outer, a = 3 * i, b = 3 * j; nx += (m[a + 1] - m[b + 1]) * (m[a + 2] + m[b + 2]); ny += (m[a + 2] - m[b + 2]) * (m[a] + m[b]); nz += (m[a] - m[b]) * (m[a + 1] + m[b + 1]); }
	const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
	const [u, v] = az >= ax && az >= ay ? [0, 1] : ax >= ay ? [1, 2] : [2, 0];   // 捨てる軸＝z・x・y
	const flat = new Float64Array(n * 2); for (let i = 0; i < n; i++) { flat[2 * i] = m[3 * i + u]; flat[2 * i + 1] = m[3 * i + v]; }
	const tri = earcut(flat, holes.length ? holes : undefined, 2);
	if (!tri.length) return 0;
	// earcut の巻きは平面の向きに依らない＝元の面の向き（法線）に合わせて揃える
	const base = out.lon.length;
	for (const p of pts) { out.lon.push(p[0]); out.lat.push(p[1]); out.z.push(p[2] ?? 0); }
	for (let t = 0; t < tri.length; t += 3) {
		const a = tri[t], b = tri[t + 1], c = tri[t + 2];
		const e1x = m[3 * b] - m[3 * a], e1y = m[3 * b + 1] - m[3 * a + 1], e1z = m[3 * b + 2] - m[3 * a + 2], e2x = m[3 * c] - m[3 * a], e2y = m[3 * c + 1] - m[3 * a + 1], e2z = m[3 * c + 2] - m[3 * a + 2];
		const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
		if (cx * nx + cy * ny + cz * nz < 0) out.idx.push(base + a, base + c, base + b); else out.idx.push(base + a, base + b, base + c);
	}
	return tri.length / 3;
}

/** 地物の幾何（PolygonZ／MultiPolygonZ）→ 多角形（輪の列）の列 */
const polysOf = g => !g ? [] : g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : g.type === "GeometryCollection" ? g.geometries.flatMap(polysOf) : [];

/** 属性の値 → 地面の高さ（null・空・数でない物は null＝z の最小から） */
export const groundOf = v => (v === null || v === undefined || v === "" || typeof v === "boolean") ? null : Number.isFinite(+v) ? +v : null;

/** 棟 1 つ（地物の列）→ meshToHpxTiles に渡す { lon, lat, h, idx }。ground＝足元の高さ（null＝z の最小） */
/** 地面の属性が棟の z の最小よりこれ以上低ければ欠けとみなす（m） */
export const GROUND_BELOW_M = 50;

export function buildingMesh(features, ground = null) {
	const polys = features.flatMap(f => polysOf(f.geometry));
	let p0 = null; for (const p of polys) if (p[0]?.length) { p0 = p[0][0]; break; }
	if (!p0) return null;
	const o = { lon: p0[0], lat: p0[1] }, acc = { lon: [], lat: [], z: [], idx: [] };
	for (const p of polys) triangulatePolygon3d(p, acc, o);
	if (!acc.idx.length) return null;
	// 地面の属性は棟の z の範囲（下は 50 m まで）に入る時だけ使う。null・空・0 埋めなどの欠けは z の最小に戻す
	// （Number(null) は 0＝欠けた棟が海抜の高さぶん宙に浮いていた・swissBUILDINGS3D の GELAENDEPUNKT）
	let zmin = Infinity, zmax = -Infinity; for (const z of acc.z) { if (z < zmin) zmin = z; if (z > zmax) zmax = z; }
	const g = typeof ground === "number" && Number.isFinite(ground) && ground >= zmin - GROUND_BELOW_M && ground <= zmax ? ground : zmin;
	const h = new Float64Array(acc.z.length); for (let i = 0; i < h.length; i++) h[i] = Math.max(0, acc.z[i] - g);
	return { lon: Float64Array.from(acc.lon), lat: Float64Array.from(acc.lat), h, idx: Uint32Array.from(acc.idx) };
}

async function main() {
	const arg = (k, d = null) => { const a = process.argv.find(s => s.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : (process.argv.includes(`--${k}`) ? true : d); };
	const IN = arg("in"), OUT = arg("out"), IDK = arg("id", "identificatie"), GK = arg("ground"), ORDER = +arg("order", 12), EXTENT = +arg("extent", 16384), LAYER = String(arg("layer", "buildings3d"));
	const FLUSH = +arg("flush", 200000), MERGE_ONLY = !!arg("merge-only"), TAG = String(arg("tag", "a"));
	if (!OUT || OUT === true || (!IN && !MERGE_ONLY)) { console.error("--in=<geojsonl|-> --out=<置き場> が要ります"); process.exit(2); }
	const PARTS = path.join(OUT, "parts"); fs.mkdirSync(PARTS, { recursive: true });
	const t0 = Date.now(), stats = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 };
	let rows = 0, empty = 0, noId = 0, flushes = 0;
	let tiles = new Map(), pend = 0;
	const flush = () => {   // 溜まったタイルの欠片を書いて忘れる（同じタイルの欠片は最後にまとめる）
		for (const [npix, meshes] of tiles) { const d = path.join(PARTS, String(npix)); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${TAG}-${flushes}.mlt`), encodeMltMeshLayer(LAYER, EXTENT, meshes)); }
		tiles = new Map(); pend = 0; flushes++;
	};
	const emit = feats => {
		const m = buildingMesh(feats, GK ? groundOf(feats[0].properties?.[GK]) : null);
		if (!m) { empty++; return; }
		meshToHpxTiles(m, ORDER, EXTENT, Z_UNIT_M, tiles, { whole: true, stats });
		if (++pend >= FLUSH) flush();
	};
	if (!MERGE_ONLY) {
		// 同じ棟の行は続いて並ぶ物として集める（3D BAG の全国の gpkg は棟の部分が続く）。離れてもう一度出た棟は別のメッシュになる（絵は同じ・数えて知らせる）
		const rl = readline.createInterface({ input: IN === "-" ? process.stdin : fs.createReadStream(IN), crlfDelay: Infinity });
		const seen = new Set(); let curId = null, cur = [], again = 0;
		for await (let line of rl) {
			if (!line) continue; if (line.charCodeAt(0) === 0x1e) line = line.slice(1);   // RFC 8142 の区切り
			const f = JSON.parse(line); rows++;
			const id = f.properties?.[IDK] ?? f.id; if (id == null) { noId++; emit([f]); continue; }
			if (id !== curId) { if (cur.length) emit(cur); cur = []; curId = id; if (seen.has(id)) again++; else seen.add(id); }
			cur.push(f);
			if (rows % 500000 === 0) console.log(`  ${rows} 行・${stats.buildings} 棟・三角形 ${stats.tris}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
		}
		if (cur.length) emit(cur);
		if (again) console.log(`  離れてもう一度出た棟 ${again}（別のメッシュとして焼いた）`);
		flush();
		fs.writeFileSync(path.join(PARTS, `stats-${TAG}.json`), JSON.stringify({ rows, empty, noId, ...stats }) + "\n");
		console.log(`読み終わり（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${rows} 行・${stats.buildings} 棟・三角形 ${stats.tris}・頂点 ${stats.verts}（巻きを直した ${stats.flipped}・つぶれた三角形 ${stats.dropped}・面をまたいで捨てた棟 ${stats.offFace}・形の無い棟 ${empty}・id の無い行 ${noId}）`);
		if (arg("no-merge")) return;
	}
	// 同じタイルの欠片を 1 枚に
	fs.rmSync(path.join(OUT, `Norder${ORDER}`), { recursive: true, force: true });
	const list = []; let bytes = 0, merged = 0, maxB = 0, maxT = null;
	for (const n of fs.readdirSync(PARTS)) {
		if (!/^\d+$/.test(n)) continue;
		const fsn = fs.readdirSync(path.join(PARTS, n)).filter(f => f.endsWith(".mlt")).sort();
		let u8;
		if (fsn.length === 1) u8 = new Uint8Array(fs.readFileSync(path.join(PARTS, n, fsn[0])));
		else {
			const ms = [];
			for (const f of fsn) for (const ft of decodeMLT(new Uint8Array(fs.readFileSync(path.join(PARTS, n, f))))[LAYER]?.features ?? []) ms.push({ xy: ft.geom.coords, z: ft.geom.mesh.z, tris: ft.geom.mesh.tris });
			u8 = encodeMltMeshLayer(LAYER, EXTENT, ms); merged++;
		}
		const rel = hpxPath(ORDER, +n, "mlt"), fo = path.join(OUT, rel); fs.mkdirSync(path.dirname(fo), { recursive: true }); fs.writeFileSync(fo, u8);
		list.push(rel); bytes += u8.length; if (u8.length > maxB) { maxB = u8.length; maxT = rel; }
	}
	const st = fs.readdirSync(PARTS).filter(f => /^stats-.*\.json$/.test(f)).map(f => JSON.parse(fs.readFileSync(path.join(PARTS, f), "utf8")));
	const sum = k => st.reduce((s, x) => s + (x[k] ?? 0), 0);
	fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: String(arg("source", "LoD2 buildings")), attribution: arg("attribution") ? String(arg("attribution")) : undefined,
		format: "mlt", layers: [LAYER], covers: ["buildings"], minOrder: ORDER, maxOrder: ORDER, extent: EXTENT, zUnit: Z_UNIT_M, buildings: sum("buildings"), triangles: sum("tris"), tiles: list, bytes }) + "\n");
	console.log(`済み（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${list.length} 枚（欠片をまとめた ${merged}）・${(bytes / 1e6).toFixed(2)} MB（gzip 前）・一番大きいタイル ${maxT} ${(maxB / 1e6).toFixed(2)} MB・${sum("buildings")} 棟・三角形 ${sum("tris")}`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
