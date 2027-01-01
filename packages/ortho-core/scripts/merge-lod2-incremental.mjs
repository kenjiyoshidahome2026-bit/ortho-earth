#!/usr/bin/env node
// 統合済みの建物の束（merge-lod2-buildings の出力を束ねた PMTiles）に、新しい LoD2 の束を足す＝差分の統合（2026-12-14 Kenji「足すたびに 1〜2 時間」への答え）。
//   ・新しい束の升とその 8 つの隣（＝触る升）だけを組み直す。ほかの升はバイト列のまま写す
//   ・Overture の層 buildings：新しい束の足元に代表点が入るか、足形の --min-area 以上が入る棟を外す（merge-lod2-buildings と同じ決め）
//   ・メッシュの層（buildings3d ほか）：統合済みの束に既にある棟（国の LoD2・名所の S3DB）と新しい棟が重なる所は、棟ごとに三角形の多い方を残す
//     （新しい棟の中心が、中心の外れた既存の立体に乗る時は既にある方を残す）
//     （merge-lod2-buildings の --compete と同じ決め。既にある方を「競う束」として扱う）。新しい束どうし（国境）は両方残す
//   ・組み直すメッシュの層の ground：既に持っている棟はその値のまま。無い棟は標高の束から付ける（N9・頂点の平均・0.5 m 刻み＝merge-lod2-buildings と同じ式）
//   ・ほかの層（bridges3d など新しい束に無い層）はバイト列のまま
//   HPX_AUTHALIC=1 node merge-lod2-incremental.mjs --base=<統合済みの face{f}.pmtiles> --face=<f> --lod2=<新しい束の置き場,…> --ground-dem=<標高の束> --part=<差分の置き場の頭>
//        [--min-area=0.7] [--mlt=~/.cargo/bin/mlt]
//        [--areas=<区画の番号,…>] [--at=<経度,緯度;…>]＝12×64 の区画の中の升だけ足す（lib/areas.mjs・区画の外の升は元のまま）
//   出力＝触った升だけ（lib/face-part.mjs）→ assemble-face.mjs --base=<同じ --base> --parts=<頭> --out=<束> で面の束を直に組む（2026-12-19・タイルの山を作らない）
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { gunzipSync } from "node:zlib";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { createPart, HEAD_NONE, HEAD_CONV } from "./lib/face-part.mjs";
import { parseAreas, areaOf } from "./lib/areas.mjs";
import { outerRing, mvtPolygons } from "./lib/mlt-poly.mjs";
import { repPoint, footIndex, coveredFraction } from "./drop-covered-buildings.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { encodeTile } from "../../geopbf/src/convert/mvt.ts";
import { nestOf, hpxPath, hpxLatMismatch, cellOf } from "../src/healpix.ts";
import { hpxTilePointLonLat } from "../src/healpixvt.ts";
import { createHpxDem, checkHpxDemIndex } from "../src/elevation/hpxdem.ts";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const GROUND_DEM = opt("ground-dem"), BASE = opt("base"), FACE = +opt("face"), PART = opt("part"), LOD2 = (opt("lod2") ?? "").split(",").filter(Boolean), MIN_AREA = +(opt("min-area") ?? 0.7);
const MLT = opt("mlt") ?? path.join(os.homedir(), ".cargo/bin/mlt"), LAYER = "buildings", MLAYER = "buildings3d";
if (!BASE || !Number.isFinite(FACE) || !PART || !LOD2.length || !GROUND_DEM) { console.error("--base= --face= --lod2= --ground-dem= --part= が要ります"); process.exit(2); }
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);

const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
function blocks(buf) { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }, tag = varint(buf, q); let name = null; if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); } out.push({ name, bytes: buf.subarray(st, en) }); p.i = en; } return out; }
const meshesOf = L => { const a = []; for (const f of L?.features ?? []) if (f.geom.mesh) a.push({ xy: f.geom.coords, z: f.geom.mesh.z, tris: f.geom.mesh.tris, g: f.props?.ground }); return a; };
const center = xy => { const nv = xy.length / 2; let sx = 0, sy = 0; for (let k = 0; k < nv; k++) { sx += xy[2 * k]; sy += xy[2 * k + 1]; } return [sx / nv, sy / nv]; };

/** 点が立体の真上にあるか（上から見てどれかの三角形の中。つぶれた三角形＝壁は数えない） */
const onMesh = ({ xy, tris }, x, y) => { for (let i = 0; i < tris.length; i += 3) { const s = (p, q) => (xy[2 * q] - xy[2 * p]) * (y - xy[2 * p + 1]) - (xy[2 * q + 1] - xy[2 * p + 1]) * (x - xy[2 * p]), a = s(tris[i], tris[i + 1]), b = s(tris[i + 1], tris[i + 2]), c = s(tris[i + 2], tris[i]); if ((a > 0 && b > 0 && c > 0) || (a < 0 && b < 0 && c < 0)) return true; } return false; };

// ── 新しい束：升 → [{ pm, z, x, y, src }] ──
const lod = new Map(); let EP = 0, P = 12;
let AREAS; try { AREAS = parseAreas(opt("areas"), opt("at"), FACE); } catch (e) { console.error(e.message); process.exit(2); }   // 12×64 の区画（無ければ面の全部）
const inArea = n => !AREAS || AREAS.has(P, n), nearArea = n => !AREAS || AREAS.near(P, n);
for (const dir of LOD2) {
	const j = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")); const m = hpxLatMismatch(j.lat, j.ellipsoid); if (m) { console.error(`[merge-inc] ${dir}：${m}`); process.exit(1); }
	if (EP && j.extent !== EP) { console.error("[merge-inc] 束の extent が揃っていない"); process.exit(1); } EP = j.extent;
	for (const f of j.faces) {
		if (f.face !== FACE) continue;
		const pm = await openPMTiles(path.join(dir, f.file));
		for (const id of await pm.list()) { const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y); P = z; let a = lod.get(n); if (!a) lod.set(n, a = []); a.push({ pm, z, x, y, src: path.basename(path.dirname(path.join(dir, "x"))) + "#" + LOD2.indexOf(dir) }); }
	}
}
console.log(`[merge-inc] 面 ${FACE}：新しい LoD2 の升 ${lod.size}（${LOD2.length} 束）・${sec()} 秒`);
const newRaw = new Map();
const newTiles = async n => { if (newRaw.has(n)) return newRaw.get(n); const a = lod.get(n); let r = null; if (a) { r = []; for (const e of a) { const t = await e.pm.get(e.z, e.x, e.y); if (t) r.push({ src: e.src, tile: decodeMLT(new Uint8Array(t.data)) }); } } newRaw.set(n, r); if (newRaw.size > 6000) newRaw.delete(newRaw.keys().next().value); return r; };

const base = await openPMTiles(BASE);
const baseCache = new Map();
const baseTile = async (z, x, y) => { const n = nestOf(z, FACE, x, y); if (baseCache.has(n)) return baseCache.get(n); const t = await base.get(z, x, y); const raw = t ? new Uint8Array(t.data) : null; const v = raw ? { raw, tile: decodeMLT(raw) } : null; baseCache.set(n, v); if (baseCache.size > 6000) baseCache.delete(baseCache.keys().next().value); return v; };

// 触る升＝新しい束の升と 8 つの隣（z・x・y で持つ）
const touched = new Map();   // n → { z, x, y }
for (const [, arr] of lod) { const { z, x, y } = arr[0]; for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue; touched.set(nestOf(z, FACE, nx, ny), { z, x: nx, y: ny }); } }
if (AREAS) {
	const out = new Set(); for (const n of touched.keys()) if (!inArea(n)) { out.add(areaOf(P, n)); touched.delete(n); }
	if (out.size) console.warn(`[merge-inc] ⚠ 新しい束は指定の外の区画にも掛かる：${[...out].sort((a, b) => a - b).join(",")}＝縁の棟が片側だけになる。まとめて回すか、続けて回す`);
}
console.log(`[merge-inc] 触る升 ${touched.size}${AREAS ? `（区画 ${AREAS.list.join(",")} だけ）` : ""}・${sec()} 秒`);

// ── 競う：既にある棟（base の buildings3d）と新しい棟（buildings3d）、三角形の多い方の勝ち ──
const drop = new Map(); let nWinNew = 0, nWinOld = 0, nOnOld = 0; const onOld = new Map();   // onOld：升 → 既にある立体に乗るので外した新しい棟（足元の足形も外さない＝その場所は前のまま）
// 外した新しい棟と、その相手（既にある棟）。相手も別の新しい棟に負けて外れたら、どちらも消えてしまう＝新しい棟を戻す（2027-01-01：ウィーンの 174 m の塔が丸ごと消えた）
const lostBy = []; const allNew = new Map(), towers = []; let nBack = 0, nTower = 0;   // allNew：升 → 新しい棟の範囲と高さ（面の通しの座標）・towers：負けた既にある棟のうち、細くて高い物
const topOf = m => { let h = 0; for (const v of m.z) if (v > h) h = v; return h; };
const boxOf = xy => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let k = 0; k < xy.length; k += 2) { x0 = Math.min(x0, xy[k]); x1 = Math.max(x1, xy[k]); y0 = Math.min(y0, xy[k + 1]); y1 = Math.max(y1, xy[k + 1]); } return [x0, y0, x1, y1]; };
// --keep-taller=<m>：新しい束の測量が古い時（ウィーン＝2013 年）。既にある立体が <m> 以上で、新しい棟より 3 割以上高いなら、後から建った高層とみなして既にある方を残す（細い塔は下の towers が両方残す）
const KEEP_TALLER = +(opt("keep-taller") ?? 0) / 0.01; let nTaller = 0;
const TOWER_RATIO = 1.3, TOWER_MORE = 10 / 0.01, TOWER_AREA = 0.25;   // 新しい棟より 3 割以上かつ 10 m 以上高く、広さ（範囲の箱）が 1/4 以下
const dropAdd = (n, k) => { let s = drop.get(n); if (!s) drop.set(n, s = new Set()); s.add(k); };
for (const [n, arr] of lod) {
	if (!nearArea(n)) continue;   // 区画の中の棟に効くのは、区画の中と隣の升の競い合いだけ
	const { z, x, y } = arr[0], rs = await newTiles(n); if (!rs) continue;
	const old = [];   // 隣も含めた既にある棟：{ n, key, px, py, nt }
	for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
		const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue;
		const b = await baseTile(z, nx, ny), L = b?.tile[MLAYER]; if (!L) continue; const nn = nestOf(z, FACE, nx, ny);
		meshesOf(L).forEach((m, i) => { const [px, py] = center(m.xy); old.push({ n: nn, key: `base|${MLAYER}|${i}`, px: px + dx * EP, py: py + dy * EP, nt: m.tris.length / 3, m, ox: dx * EP, oy: dy * EP }); });
	}
	if (!old.length) continue;
	for (const r of rs) meshesOf(r.tile[MLAYER]).forEach((m, i) => {
		const c = m.xy, tr = m.tris, T = new Float64Array(tr.length * 2); let lo = Infinity, hi = -Infinity;
		for (let k = 0; k < tr.length; k++) { const a = c[tr[k] * 2], b = c[tr[k] * 2 + 1]; T[2 * k] = a; T[2 * k + 1] = b; lo = Math.min(lo, a, b); hi = Math.max(hi, a, b); }
		const hit = footIndex(T, lo, hi + 1, 16), mine = []; let sum = 0;
		for (const q of old) if (q.px >= lo && q.px <= hi && q.py >= lo && q.py <= hi && hit(q.px, q.py)) { mine.push(q); sum += q.nt; }
		// 中心が新しい棟の外にある既存の立体（宮殿と一続きの時計塔など）は上の競い合いに出てこない。新しい棟の中心がその立体に乗るなら、既にある方を残す
		//   （2026-12-19：細かいビッグ・ベンに、Overture の単純な角柱が重なった）。中心が中にある棟とは、これまでどおり三角形の数で競う
		const [cx, cy] = center(c), onIt = old.filter(q => !mine.includes(q) && onMesh(q.m, cx - q.ox, cy - q.oy));
		if (onIt.length) { const k = `${r.src}|${MLAYER}|${i}`; dropAdd(n, k); lostBy.push({ n, k, by: onIt }); let s = onOld.get(n); if (!s) onOld.set(n, s = new Set()); s.add(k); nOnOld++; return; }
		if (!mine.length) return;
		const taller = KEEP_TALLER > 0 && (() => { const h = topOf(m), [a0, b0, a1, b1] = boxOf(c); return mine.some(q => { const qh = topOf(q.m), [p0, q0, p1, q1] = boxOf(q.m.xy); return qh >= KEEP_TALLER && qh > h * TOWER_RATIO && (p1 - p0) * (q1 - q0) > (a1 - a0) * (b1 - b0) * TOWER_AREA; }); })();
		if (taller) nTaller++;
		if (!taller && tr.length / 3 > sum) { const h = topOf(m), [a0, b0, a1, b1] = boxOf(c);
			for (const q of mine) { dropAdd(q.n, q.key); const qh = topOf(q.m), [p0, q0, p1, q1] = boxOf(q.m.xy); if (qh > h * TOWER_RATIO && qh > h + TOWER_MORE && (p1 - p0) * (q1 - q0) <= (a1 - a0) * (b1 - b0) * TOWER_AREA) towers.push({ q, h: qh, gx: x * EP + q.px, gy: y * EP + q.py }); }
			nWinNew++; } else { const k = `${r.src}|${MLAYER}|${i}`; dropAdd(n, k); lostBy.push({ n, k, by: mine }); nWinOld++; }
	});
}
// 細くて高い既にある棟（塔・煙突）が、低くて広い新しい棟に三角形の数だけで負けた所：新しい束にその高さの棟が無ければ、塔も残す
if (towers.length) {
	for (const [n, arr] of lod) { const { x, y } = arr[0], a = []; for (const r of await newTiles(n) ?? []) for (const m of meshesOf(r.tile[MLAYER])) { const b = boxOf(m.xy); a.push([x * EP + b[0], y * EP + b[1], x * EP + b[2], y * EP + b[3], topOf(m)]); } allNew.set(`${x},${y}`, a); }
	for (const t of towers) {
		const X = Math.floor(t.gx / EP), Y = Math.floor(t.gy / EP); let same = false;
		for (let dx = -1; dx <= 1 && !same; dx++) for (let dy = -1; dy <= 1 && !same; dy++) same = (allNew.get(`${X + dx},${Y + dy}`) ?? []).some(b => t.gx >= b[0] && t.gx <= b[2] && t.gy >= b[1] && t.gy <= b[3] && b[4] * TOWER_RATIO >= t.h);
		if (!same && drop.get(t.q.n)?.delete(t.q.key)) nTower++;
	}
}
for (const l of lostBy) if (l.by.every(q => drop.get(q.n)?.has(q.key))) { drop.get(l.n).delete(l.k); onOld.get(l.n)?.delete(l.k); nBack++; }
console.log(`[merge-inc] 競う：新しい棟が勝った ${nWinNew}・既にある棟が勝った ${nWinOld}・既にある立体に乗るので外した新しい棟 ${nOnOld}・相手も外れたので戻した新しい棟 ${nBack}・高いので残した既にある塔 ${nTower}${KEEP_TALLER ? `・ずっと高い既にある棟に譲った新しい棟 ${nTaller}` : ""}・${sec()} 秒`);

// 地面の高さ（標高の束は手元の置き場か https の置き場＝Range で要るタイルだけ読む）
const gpm = [], DEM_URL = /^https?:\/\//.test(GROUND_DEM);
const demFile = f => DEM_URL ? GROUND_DEM.replace(/\/?$/, "/") + f : path.join(GROUND_DEM, f);
const demIndex = async () => { if (!DEM_URL) return JSON.parse(fs.readFileSync(demFile("index.json"), "utf8")); const r = await fetch(demFile("index.json")); if (!r.ok) throw new Error(`標高の束の目録：HTTP ${r.status}`); const b = Buffer.from(await r.arrayBuffer()); return JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString("utf8")); };   // バケットの JSON は gzip のまま届く
const dem = createHpxDem({ index: checkHpxDemIndex(await demIndex()), lowMem: true,
	fetchRaw: async (o, n) => { const c = cellOf(o, n); const pm = await (gpm[c.face] ??= openPMTiles(demFile(`face${c.face}.pmtiles`))); const t = await pm.get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; } });
let nGround = 0, nKept = 0, nLostOld = 0, nLostNew = 0;
const ll = [0, 0];
async function meshLayer(n, name, ext, meshes) {
	const g = new Float64Array(meshes.length);
	// 足元の高さを既に持つ立体はその値のまま：統合済みの棟（今の R2 版が正）と、自分で足元を決めた新しい棟（長城＝裾が平均の地面より下・osm-walls.mjs）。無い棟だけ標高から付ける
	for (let i = 0; i < meshes.length; i++) { if (typeof meshes[i].g === "number" && Number.isFinite(meshes[i].g)) { g[i] = meshes[i].g; nKept++; continue; } const [cx, cy] = center(meshes[i].xy); hpxTilePointLonLat(P, n, cx, cy, ext, ll); const h = await dem.height(ll[0], ll[1], 9); g[i] = Number.isFinite(h) ? Math.round(h * 2) / 2 : 0; nGround++; }
	return encodeMltMeshLayer(name, ext, meshes, g);
}

// ── 面のタイルを回す ──
const ids = await base.list();
if (ids.length) P = tileIdToZxy(ids[0])[0];
const part = createPart(PART, { face: FACE, order: P });   // 触った升だけ（ほかの升は元の束のまま）
let EG = 4096, nTiles = 0, nCopy = 0, nTouch = 0, nDrop = 0, nArea = 0, nRe = 0, nOnly = 0;
const tail = new Map(), seen = new Set(), layers = new Set([LAYER, MLAYER]);

/** 触る升の、メッシュの層の組み直し → { keepBytes（そのまま残す base のブロック）, add（新しいブロック） } */
async function rebuild(n, raw, tile) {
	const bl = blocks(raw), rs = await newTiles(n) ?? [], dr = drop.get(n);
	const names = new Set(); for (const r of rs) for (const [nm, L] of Object.entries(r.tile)) if (meshesOf(L).length) names.add(nm);
	const keep = [], add = [];
	for (const b of bl) {
		if (b.name === LAYER) continue;   // Overture の層は別に扱う
		const L = b.name ? tile[b.name] : null;
		const baseDrops = b.name && dr ? [...dr].filter(k => k.startsWith(`base|${b.name}|`)).length : 0;
		if (!b.name || (!names.has(b.name) && !baseDrops)) { keep.push(b.bytes); continue; }
		const ms = []; meshesOf(L).forEach((m, i) => { if (dr?.has(`base|${b.name}|${i}`)) { nLostOld++; return; } ms.push(m); });
		for (const r of rs) meshesOf(r.tile[b.name]).forEach((m, i) => { if (dr?.has(`${r.src}|${b.name}|${i}`)) { nLostNew++; return; } ms.push(m); });
		names.delete(b.name);
		if (ms.length) add.push(await meshLayer(n, b.name, L.extent, ms));
	}
	for (const nm of names) {   // base に無い層
		const ms = []; let ext = EP;
		for (const r of rs) { const L = r.tile[nm]; if (!L) continue; ext = L.extent; meshesOf(L).forEach((m, i) => { if (dr?.has(`${r.src}|${nm}|${i}`)) { nLostNew++; return; } ms.push(m); }); }
		if (ms.length) { add.push(await meshLayer(n, nm, ext, ms)); layers.add(nm); }
	}
	return { keep, add, overture: bl.find(b => b.name === LAYER)?.bytes ?? null };
}

for (const id of ids) {
	const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y); P = z;
	nTiles++; seen.add(n);
	if (!touched.has(n)) { nCopy++; if (nTiles % 500000 === 0) console.log(`  ${nTiles} 枚・${sec()} 秒`); continue; }   // 元の束のまま（差分に書かない）
	const t = await base.get(z, x, y); if (!t) continue;
	const raw = new Uint8Array(t.data);
	nTouch++;
	const tile = decodeMLT(raw), { keep, add, overture } = await rebuild(n, raw, tile);
	// 新しい束の足元（この升と 8 つの隣・buildings3d）
	const tris = [];
	for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
		const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue;
		const nn = nestOf(z, FACE, nx, ny), rs = await newTiles(nn), off = drop.get(nn); if (!rs) continue;   // 外した新しい棟は全部（既にある棟に負けた物も）足元に数えない＝足形はそのまま（2027-01-01：プラハの旧市庁舎の塔の胴が、屋根だけ残して消えた）
		for (const r of rs) for (const [j, m] of meshesOf(r.tile[MLAYER]).entries()) if (!off?.has(`${r.src}|${MLAYER}|${j}`)) for (let i = 0; i < m.tris.length; i++) tris.push(m.xy[m.tris[i] * 2] + dx * EP, m.xy[m.tris[i] * 2 + 1] + dy * EP);
	}
	const L = tile[LAYER]; EG = L?.extent ?? EG;
	let feats = null;
	if (tris.length && L) {
		const k = EG / EP, hit = footIndex(Float64Array.from(tris), -EP, 2 * EP), hitG = (gx, gy) => hit(gx / k, gy / k), kept = []; let dropped = 0;
		for (const f of L.features) {
			if (f.type !== "Polygon") { kept.push(f); continue; }
			const ring = outerRing(f);
			if (ring.length >= 3 && (hitG(...repPoint(ring)) || (MIN_AREA > 0 && coveredFraction(ring, hitG) >= MIN_AREA && ++nArea > 0))) { dropped++; continue; }
			kept.push(f);
		}
		if (dropped) { nDrop += dropped; feats = kept; }
	}
	const rest = [...keep, ...add];
	if (!feats) { part.put(n, HEAD_NONE, overture ? [overture, ...rest] : rest); continue; }
	const mf = feats.map(f => { const polys = mvtPolygons(f); return { id: f.id, type: 3, tags: Object.entries(f.props).filter(([, v]) => v !== null && v !== undefined), geometry: polys }; });
	if (mf.length) { const mvt = encodeTile({ name: LAYER, extent: EG, features: mf }); if (mvt) { await part.mvt(n, Buffer.from(mvt), EG, LAYER); nRe++; tail.set(n, rest); continue; } }
	part.put(n, HEAD_NONE, rest);   // Overture の棟が全部外れた（ほかの層も無ければタイルごと消す）
}
// 新しい束だけの升（base に無い）
for (const [n, arr] of lod) {
	if (seen.has(n) || !inArea(n)) continue; const rs = await newTiles(n); if (!rs) continue; const dr = drop.get(n), by = new Map();
	for (const r of rs) for (const [nm, L] of Object.entries(r.tile)) meshesOf(L).forEach((m, i) => { if (dr?.has(`${r.src}|${nm}|${i}`)) { nLostNew++; return; } let e = by.get(nm); if (!e) by.set(nm, e = { ext: L.extent, ms: [] }); e.ms.push(m); });
	const add = []; for (const [nm, e] of by) { add.push(await meshLayer(n, nm, e.ext, e.ms)); layers.add(nm); }
	if (add.length) { part.put(n, HEAD_NONE, add); nOnly++; }
}
console.log(`[merge-inc] 面 ${FACE}：元 ${nTiles} 枚（写した ${nCopy}・触った ${nTouch}）・外した Overture ${nDrop} 棟（うち面積で ${nArea}）・組み直し ${nRe} 枚・新しい束だけの升 ${nOnly}・競って外した 既にある ${nLostOld}／新しい ${nLostNew}・地面の高さ ${nGround}（持っていた値のまま ${nKept}）・${sec()} 秒`);
const conv = await part.convert(MLT);
for (const [n, rest] of tail) { const c = cellOf(P, n); if (!conv.getTile(P, c.ix, c.iy)) { console.error(`[merge-inc] 組み直した升 ${n} が mlt convert の後に無い`); process.exit(1); } part.put(n, HEAD_CONV, rest); }
conv?.close();
const fin = part.finish({ layers: [...layers], extent: EG, format: "mlt", lat: "authalic", ...(AREAS ? { areas: AREAS.list } : {}) });
console.log(`[merge-inc] 済み：差分 ${fin.items} 升（組み直し ${nRe}・spool ${(fin.spoolBytes / 1e6).toFixed(1)} MB）・${sec()} 秒`);
