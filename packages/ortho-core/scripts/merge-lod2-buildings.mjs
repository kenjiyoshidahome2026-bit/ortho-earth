#!/usr/bin/env node
// 既定の建物の束（Overture・押し出しの層 buildings・MLT）に、各国の LoD2（メッシュの層 buildings3d ほか・MLT）を焼く時点で入れる（2026-12-13 Kenji「各国の LOD2 を予め建物（30 GB）と統合する＝ファイルがシンプルになる」）。
// 1 タイルに buildings と buildings3d の両方を持ち、1 棟はどちらか一方：LoD2 の足元（三角形を真上から見た形・この升と 8 つの隣）に代表点が入るか、
// 足形の --min-area（既定 0.7）以上が入る Overture の棟を外す（drop-covered-buildings.mjs と同じ決め）。
// 外す棟のあるタイルだけ、残す棟を MVT に組み直して Rust の mlt convert で MLT に戻す（属性・座標はそのまま）。外す棟の無いタイルはバイト列のまま。
// LoD2 の層は MLT のブロック（[長さ][tag][名前]…）のまま後ろに足す。同じ升に LoD2 の束が 2 つ以上ある時（国境）は、同じ名前の層をメッシュを集めて 1 つに組み直す。
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/merge-lod2-buildings.mjs --base=<Overture の face{f}.pmtiles> --face=<f> --lod2=<束の置き場,…（index.json と face*.pmtiles）>
//        --part=<差分の置き場の頭（<頭>.json・.spool・.conv.pmtiles）> [--min-area=0.7] [--mlt=~/.cargo/bin/mlt] [--ground-dem=<標高の束>] [--compete=<--lod2 の 1 つ＝三角形の多い方の勝ち>]
//        [--areas=<区画の番号,…>] [--at=<経度,緯度;…>]＝12×64 の区画だけ統合し直す（lib/areas.mjs）。この時は assemble-face.mjs に --into=<今の統合済みの面の束> が要る（区画の外はそこから写す）
//   出力＝元の束から変わるタイルだけ（lib/face-part.mjs）。assemble-face.mjs --base=<同じ --base> --parts=<頭,…> --out=<束> で面の束を直に組む（2026-12-19・タイルの山を作らない）。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { createPart, HEAD_NONE, HEAD_BASE, HEAD_CONV } from "./lib/face-part.mjs";
import { parseAreas, areaOf } from "./lib/areas.mjs";
import { outerRing, mvtPolygons } from "./lib/mlt-poly.mjs";
import { repPoint, footIndex, coveredFraction } from "./drop-covered-buildings.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { encodeTile } from "../../geopbf/src/convert/mvt.ts";
import { nestOf, hpxLatMismatch, cellOf } from "../src/healpix.ts";
import { hpxTilePointLonLat } from "../src/healpixvt.ts";
import { createHpxDem, checkHpxDemIndex } from "../src/elevation/hpxdem.ts";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const GROUND_DEM = opt("ground-dem"), BASE = opt("base"), FACE = +opt("face"), PART = opt("part"), LOD2 = (opt("lod2") ?? "").split(",").filter(Boolean), MIN_AREA = +(opt("min-area") ?? 0.7);
const MLT = opt("mlt") ?? path.join(os.homedir(), ".cargo/bin/mlt"), LAYER = "buildings", MLAYER = "buildings3d";
if (!BASE || !Number.isFinite(FACE) || !PART || !LOD2.length) { console.error("--base= --face= --lod2= --part= が要ります"); process.exit(2); }
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);
// --shard=i/N：Overture のタイルの列を N 等分した i 番目だけ・LoD2 だけの升は npix % N === i だけ（2026-12-14・4〜6 本で同時に回す）。出力は分けごとの差分（--part をそれぞれ別に）＝assemble-face.mjs --parts= にまとめて渡す
// --take=lo,hi：試し用・タイルの列の lo〜hi 番目だけ（LoD2 だけの升は書かない）
const [SH_I, SH_N] = (opt("shard") ?? "0/1").split("/").map(Number), TAKE = opt("take")?.split(",").map(Number);
if (!(SH_N >= 1 && SH_I >= 0 && SH_I < SH_N)) { console.error("--shard=i/N（0 ≤ i < N）"); process.exit(2); }

// MLT のブロック：[varint 長さ][tag]…（tag 1・2 は層・名前つき）
const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
function blocks(buf) { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }, tag = varint(buf, q); let name = null; if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); } out.push({ name, bytes: buf.subarray(st, en) }); p.i = en; } return out; }

// ── LoD2 の束：升 → [{ pm, z, x, y }] ──
const lod = new Map();   // npix → [{ pm, z, x, y }]
let EP = 0, P = 12;
let AREAS; try { AREAS = parseAreas(opt("areas"), opt("at"), FACE); } catch (e) { console.error(e.message); process.exit(2); }   // 12×64 の区画（無ければ面の全部）
const inArea = n => !AREAS || AREAS.has(P, n), nearArea = n => !AREAS || AREAS.near(P, n);
for (const dir of LOD2) {
	const j = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")); const m = hpxLatMismatch(j.lat, j.ellipsoid); if (m) { console.error(`[merge-lod2] ${dir}：${m}`); process.exit(1); }
	if (EP && j.extent !== EP) { console.error("[merge-lod2] LoD2 の束の extent が揃っていない"); process.exit(1); } EP = j.extent;
	for (const f of j.faces) {
		if (f.face !== FACE) continue;
		const pm = await openPMTiles(path.join(dir, f.file));
		for (const id of await pm.list()) { const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y); let a = lod.get(n); if (!a) lod.set(n, a = []); a.push({ pm, z, x, y, src: path.basename(dir) }); }
	}
}
console.log(`[merge-lod2] 面 ${FACE}：LoD2 の升 ${lod.size}（${LOD2.length} 束）・${sec()} 秒`);
const lodRaw = new Map();   // npix → 生の MLT（束ごと）
const lodTiles = async n => { let r = lodRaw.get(n); if (r) return r; const a = lod.get(n); if (!a) return null; r = []; for (const e of a) { const t = await e.pm.get(e.z, e.x, e.y); if (t) r.push({ src: e.src, raw: new Uint8Array(t.data) }); } lodRaw.set(n, r); if (lodRaw.size > 4000) lodRaw.delete(lodRaw.keys().next().value); return r; };

// 地面の高さ（標高の束・面ごとの PMTiles・Overture と同じ N9・0.5 m 刻み）
const gpm = [];
const dem = GROUND_DEM ? createHpxDem({ index: checkHpxDemIndex(JSON.parse(fs.readFileSync(path.join(GROUND_DEM, "index.json"), "utf8"))), lowMem: true,
	fetchRaw: async (o, n) => { const c = cellOf(o, n); const pm = await (gpm[c.face] ??= openPMTiles(path.join(GROUND_DEM, `face${c.face}.pmtiles`))); const t = await pm.get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; } }) : null;
let nGround = 0;
/** 升の LoD2 の層（束ごとの生の MLT の列）→ 層ごとに メッシュを集めて、棟ごとの ground を付けて組み直したブロックの列 */
async function lodBlocks(n, raws) {
	const by = new Map();   // 層名 → { ext, meshes }
	const dr = drop.get(n);
	for (const r of raws) for (const [name, L] of Object.entries(decodeMLT(r.raw))) {
		let e = by.get(name); if (!e) by.set(name, e = { ext: L.extent, meshes: [] });
		let i = 0; for (const f of L.features) if (f.geom.mesh) { if (dr?.has(`${r.src}|${name}|${i++}`)) { nLost++; continue; } e.meshes.push({ xy: f.geom.coords, z: f.geom.mesh.z, tris: f.geom.mesh.tris }); }
	}
	for (const [name, e] of by) if (!e.meshes.length) by.delete(name);
	if (raws.length > 1) mixed++;
	const out = [], ll = [0, 0];
	for (const [name, { ext, meshes }] of by) {
		let g = null;
		if (dem) { g = new Float64Array(meshes.length); for (let i = 0; i < meshes.length; i++) { const xy = meshes[i].xy, nv = xy.length / 2; let sx = 0, sy = 0; for (let k = 0; k < nv; k++) { sx += xy[2 * k]; sy += xy[2 * k + 1]; } hpxTilePointLonLat(P, n, sx / nv, sy / nv, ext, ll); const h = await dem.height(ll[0], ll[1], 9); g[i] = Number.isFinite(h) ? Math.round(h * 2) / 2 : 0; nGround++; } }
		out.push(encodeMltMeshLayer(name, ext, meshes, g));
	}
	return out;
}

// ── 競う束（--compete＝OSM の S3DB など）：同じ建物が国の LoD2 にもある所は、棟ごとに三角形の多い方を残す（2026-12-13 Kenji「ポリゴンの数の多い方の勝ち」）──
//   競う束の棟ごとに、その足元（三角形を真上から見た形）に代表点（頂点の平均）が入る国の LoD2 の棟（この升と 8 つの隣・層 buildings3d）を集め、三角形の数の合計と比べる。
//   重なる棟が無ければ両方そのまま。決めた結果は drop（升 → "束|層|番号" の集合）に入れ、lodBlocks が外す
const COMP = opt("compete") ? path.basename(opt("compete")) : null, drop = new Map(); let nWinC = 0, nWinN = 0, nLost = 0;
const dropAdd = (n, k) => { let s = drop.get(n); if (!s) drop.set(n, s = new Set()); s.add(k); };
if (COMP) {
	for (const [n, arr] of lod) {
		if (!arr.some(e => e.src === COMP) || !nearArea(n)) continue;   // 区画の中の棟に効くのは、区画の中と隣の升の競い合いだけ
		const { z, x, y } = arr[0], rs = await lodTiles(n);
		const nat = [];   // 隣も含めた国の LoD2 の棟：{ n, key, px, py, nt }
		for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
			const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue;
			const nn = nestOf(z, FACE, nx, ny), rr = await lodTiles(nn); if (!rr) continue;
			for (const r of rr) { if (r.src === COMP) continue; const L = decodeMLT(r.raw)[MLAYER]; if (!L) continue; let i = 0;
				for (const f of L.features) { if (!f.geom.mesh) continue; const c = f.geom.coords, nv = c.length / 2; let sx = 0, sy = 0; for (let k = 0; k < nv; k++) { sx += c[2 * k]; sy += c[2 * k + 1]; } nat.push({ n: nn, key: `${r.src}|${MLAYER}|${i++}`, px: sx / nv + dx * EP, py: sy / nv + dy * EP, nt: f.geom.mesh.tris.length / 3 }); } }
		}
		if (!nat.length) continue;
		for (const r of rs) { if (r.src !== COMP) continue; const L = decodeMLT(r.raw)[MLAYER]; if (!L) continue; let i = 0;
			for (const f of L.features) { if (!f.geom.mesh) continue; const key = `${COMP}|${MLAYER}|${i++}`, c = f.geom.coords, tr = f.geom.mesh.tris, T = new Float64Array(tr.length * 2);
				let lo = Infinity, hi = -Infinity; for (let k = 0; k < tr.length; k++) { const a = c[tr[k] * 2], b = c[tr[k] * 2 + 1]; T[2 * k] = a; T[2 * k + 1] = b; lo = Math.min(lo, a, b); hi = Math.max(hi, a, b); }
				const hit = footIndex(T, lo, hi + 1, 16), mine = []; let sum = 0;
				for (const q of nat) if (q.px >= lo && q.px <= hi && q.py >= lo && q.py <= hi && hit(q.px, q.py)) { mine.push(q); sum += q.nt; }
				if (!mine.length) continue;
				if (tr.length / 3 > sum) { for (const q of mine) dropAdd(q.n, q.key); nWinC++; } else { dropAdd(n, key); nWinN++; }
			}
		}
	}
	console.log(`[merge-lod2] 面 ${FACE}：競う束 ${COMP}＝勝った棟 ${nWinC}・国の LoD2 が勝った棟 ${nWinN}・${sec()} 秒`);
}

// ── 面のタイルを回す ──
const base = await openPMTiles(BASE), idsAll = await base.list(), idsA = AREAS ? idsAll.filter(id => { const [z, x, y] = tileIdToZxy(id); return AREAS.has(z, nestOf(z, FACE, x, y)); }) : idsAll, idsT = TAKE ? idsA.slice(TAKE[0], TAKE[1]) : idsA;
const ids = idsT.slice(Math.floor(idsT.length * SH_I / SH_N), Math.floor(idsT.length * (SH_I + 1) / SH_N));
console.log(`[merge-lod2] 分け ${SH_I}/${SH_N}：タイル ${ids.length} / ${idsAll.length}`);
const seenAll = new Set(idsAll.map(id => { const [z, x, y] = tileIdToZxy(id); return nestOf(z, FACE, x, y); }));   // LoD2 だけの升＝どの分けの Overture にも無い升
let EG = 4096, nTiles = 0, nTouched = 0, nDrop = 0, nArea = 0, nKeep = 0, mixed = 0, nRe = 0;
const tail = new Map();   // 組み直す升 → LoD2 のブロック（mlt convert の後に足す）
const seen = new Set();
if (idsAll.length) P = tileIdToZxy(idsAll[0])[0];
const part = createPart(PART, { face: FACE, order: P });   // 元の束から変わるタイルだけ（元のままのタイルは書かない）
for (const id of ids) {
	const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y); P = z;
	const t = await base.get(z, x, y); if (!t) continue; nTiles++; seen.add(n);
	const raw = new Uint8Array(t.data);
	// この升と 8 つの隣の LoD2 の足元（LoD2 の刻み）
	const tris = [];
	for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
		const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue;
		const rs = await lodTiles(nestOf(z, FACE, nx, ny)); if (!rs) continue;
		for (const r of rs) for (const [nm, L] of Object.entries(decodeMLT(r.raw))) { if (nm !== MLAYER) continue; for (const ft of L.features) { const c = ft.geom.coords, tr = ft.geom.mesh?.tris; if (!tr) continue; for (let i = 0; i < tr.length; i++) tris.push(c[tr[i] * 2] + dx * EP, c[tr[i] * 2 + 1] + dy * EP); } }
	}
	const mine = await lodTiles(n), add = mine ? await lodBlocks(n, mine) : [];
	if (!tris.length) { if (add.length) part.put(n, HEAD_BASE, add); continue; }
	nTouched++;
	const tile = decodeMLT(raw), L = tile[LAYER]; EG = L?.extent ?? EG;
	const k = EG / EP, hit = footIndex(Float64Array.from(tris), -EP, 2 * EP), hitG = (gx, gy) => hit(gx / k, gy / k);
	const keep = []; let dropped = 0;
	for (const f of L?.features ?? []) {
		if (f.type !== "Polygon") { keep.push(f); continue; }
		const ring = outerRing(f);
		if (ring.length >= 3 && (hitG(...repPoint(ring)) || (MIN_AREA > 0 && coveredFraction(ring, hitG) >= MIN_AREA && ++nArea > 0))) { dropped++; continue; }
		keep.push(f);
	}
	nDrop += dropped; nKeep += keep.length;
	if (!dropped) { if (add.length) part.put(n, HEAD_BASE, add); continue; }
	// 残す棟を MVT へ（層 buildings だけ・ほかの層はこの束に無い）→ 後で mlt convert
	const feats = keep.map(f => { const polys = mvtPolygons(f); return { id: f.id, type: 3, tags: Object.entries(f.props).filter(([, v]) => v !== null && v !== undefined), geometry: polys }; });
	if (feats.length) { const mvt = encodeTile({ name: LAYER, extent: EG, features: feats }); if (mvt) { await part.mvt(n, Buffer.from(mvt), EG, LAYER); nRe++; tail.set(n, add); continue; } }
	part.put(n, HEAD_NONE, add);   // Overture の棟が全部外れた（LoD2 も無ければタイルごと消す）
	if (nTiles % 200000 === 0) console.log(`  ${nTiles} 枚・${sec()} 秒`);
}
// LoD2 だけの升（Overture の棟が無い）
let nOnly = 0;
if (!TAKE) for (const n of lod.keys()) { if (seenAll.has(n) || n % SH_N !== SH_I || !inArea(n)) continue; const rs = await lodTiles(n); const add = rs ? await lodBlocks(n, rs) : []; if (add.length) { part.put(n, HEAD_NONE, add); nOnly++; } }
console.log(`[merge-lod2] 面 ${FACE}：Overture ${nTiles} 枚・LoD2 と重なる升 ${nTouched}・外した ${nDrop} 棟（うち面積で ${nArea}）・組み直し ${nRe} 枚・LoD2 だけの升 ${nOnly}・国境で 2 束が重なった升 ${mixed}・地面の高さを付けた棟 ${nGround}・競って外した棟 ${nLost}・${sec()} 秒`);
// 組み直した升を MLT に戻して LoD2 を足す
const conv = await part.convert(MLT);
for (const [n, add] of tail) { const c = cellOf(P, n); if (!conv.getTile(P, c.ix, c.iy)) { console.error(`[merge-lod2] 組み直した升 ${n} が mlt convert の後に無い`); process.exit(1); } part.put(n, HEAD_CONV, add); }
conv?.close();
if (AREAS) {   // 区画の縁の LoD2 は、隣の区画の Overture の棟も外しうる＝LoD2 を差し替えた時は隣の区画も一緒に
	const edge = new Set(); for (const n of lod.keys()) { if (inArea(n)) continue; if (nearArea(n)) edge.add(areaOf(P, n)); }
	console.log(`[merge-lod2] 区画 ${AREAS.list.join(",")} だけ${edge.size ? `・縁で LoD2 が続く隣の区画 ${[...edge].sort((a, b) => a - b).join(",")}（LoD2 を差し替えたなら一緒に回す）` : ""}`);
}
const fin = part.finish({ layers: [LAYER, MLAYER], extent: EG, format: "mlt", lat: "authalic", ...(AREAS ? { areas: AREAS.list, replace: true } : {}) });   // replace＝元（Overture）の束への差分＝区画の外は統合済みの束から写す（assemble --into）
console.log(`[merge-lod2] 済み：差分 ${fin.items} 升（組み直し ${nRe}・spool ${(fin.spoolBytes / 1e6).toFixed(1)} MB）・${sec()} 秒`);
