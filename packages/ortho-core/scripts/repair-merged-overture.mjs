#!/usr/bin/env node
// 統合済みの建物の束で、Overture の層 buildings の座標が全部 0 になったタイル（2026-12-14 の不具合・merge-lod2-buildings の書き直し）を直す。
//   ・壊れたタイル＝層 buildings に座標が全部 0 の棟があるタイル
//   ・そのタイルだけ、焼き直した Overture のタイル（--fresh＝タイルの山・Norder12/…/Npix*.mlt）から棟を取り直し、
//     統合済みの束のメッシュの層（buildings3d・この升と 8 つの隣）の足元に代表点が入るか、足形の --min-area 以上が入る棟を外して書き直す（merge-lod2-buildings と同じ決め）
//   ・メッシュの層ほか、buildings 以外のブロックはバイト列のまま。壊れていないタイルもバイト列のまま
//   HPX_AUTHALIC=1 node repair-merged-overture.mjs --base=<統合済みの face{f}.pmtiles> --face=<f> --fresh=<焼き直しのタイルの山> --part=<差分の置き場の頭> [--list-only=<壊れた升の一覧 JSON>]
//        [--areas=<区画の番号,…>] [--at=<経度,緯度;…>]＝12×64 の区画の中だけ探して直す（lib/areas.mjs・区画の外の升は読まない＝速い）
//   出力＝直したタイルだけ（lib/face-part.mjs）→ assemble-face.mjs --base=<同じ --base> --parts=<頭> --out=<束> で面の束を直に組む（2026-12-19・タイルの山を作らない）
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { createPart, HEAD_NONE, HEAD_CONV } from "./lib/face-part.mjs";
import { parseAreas } from "./lib/areas.mjs";
import { outerRing, mvtPolygons } from "./lib/mlt-poly.mjs";
import { repPoint, footIndex, coveredFraction } from "./drop-covered-buildings.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { encodeTile } from "../../geopbf/src/convert/mvt.ts";
import { nestOf, hpxPath, cellOf } from "../src/healpix.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const BASE = opt("base"), FACE = +opt("face"), FRESH = opt("fresh"), PART = opt("part"), LIST = opt("list-only"), MIN_AREA = +(opt("min-area") ?? 0.7);
const MLT = path.join(os.homedir(), ".cargo/bin/mlt"), LAYER = "buildings", MLAYER = "buildings3d";
if (!BASE || !Number.isFinite(FACE) || (!LIST && (!FRESH || !PART))) { console.error("--base= --face= と（--fresh= --part=）か --list-only= が要ります"); process.exit(2); }
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);
const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
function blocks(buf) { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }, tag = varint(buf, q); let name = null; if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); } out.push({ name, bytes: buf.subarray(st, en) }); p.i = en; } return out; }
const broken = raw => { const b = blocks(raw).find(x => x.name === LAYER); if (!b) return false; const L = decodeMLT(b.bytes)[LAYER]; for (const f of L?.features ?? []) { let s = 0; for (const v of f.geom.coords) { s += Math.abs(v); if (s) break; } if (!s) return true; } return false; };

const base = await openPMTiles(BASE), idsAll = await base.list();
let AREAS; try { AREAS = parseAreas(opt("areas"), opt("at"), FACE); } catch (e) { console.error(e.message); process.exit(2); }   // 12×64 の区画（無ければ面の全部）
const ids = AREAS ? idsAll.filter(id => { const [z, x, y] = tileIdToZxy(id); return AREAS.near(z, nestOf(z, FACE, x, y)); }) : idsAll;   // 区画とその縁の隣（メッシュの升を見るため）
// 1) 壊れたタイルを数える（メッシュの層を持つ升と 8 つの隣だけ見る＝書き直されたのはそこだけ）
const meshCells = new Map(); let P = 12;
for (const id of ids) { const [z, x, y] = tileIdToZxy(id); P = z; const t = await base.get(z, x, y); if (!t) continue; const bl = blocks(new Uint8Array(t.data)); if (bl.some(b => b.name === MLAYER)) meshCells.set(nestOf(z, FACE, x, y), [z, x, y]); }
const cand = new Map(); for (const [, [z, x, y]] of meshCells) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue; const nn = nestOf(z, FACE, nx, ny); if (!AREAS || AREAS.has(z, nn)) cand.set(nn, [z, nx, ny]); }
const bad = new Set(); for (const [n, [z, x, y]] of cand) { const t = await base.get(z, x, y); if (t && broken(new Uint8Array(t.data))) bad.add(n); }
console.log(`[repair] 面 ${FACE}${AREAS ? `（区画 ${AREAS.list.join(",")} だけ）` : ""}：メッシュの升 ${meshCells.size}・見た升 ${cand.size}・壊れた升 ${bad.size}・${sec()} 秒`);
if (LIST) { fs.writeFileSync(LIST, JSON.stringify([...bad].sort((a, b) => a - b))); process.exit(0); }

// 2) 直す
const part = createPart(PART, { face: FACE, order: P });   // 直したタイルだけ（壊れていないタイルは書かない）
const tail = new Map(); let nFix = 0, nNoFresh = 0, nKeep = 0, nDrop = 0, EG = 4096;
const meshOf = async (z, x, y) => { const t = await base.get(z, x, y); if (!t) return null; return decodeMLT(new Uint8Array(t.data))[MLAYER] ?? null; };
for (const id of ids) {
	const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y); if (!bad.has(n)) continue;   // 壊れていないタイルは元の束のまま（差分に書かない）
	const t = await base.get(z, x, y); if (!t) continue; const raw = new Uint8Array(t.data);
	const rest = blocks(raw).filter(b => b.name !== LAYER).map(b => b.bytes);
	const fp = path.join(FRESH, hpxPath(P, n, "mlt"));
	if (!fs.existsSync(fp)) { nNoFresh++; part.put(n, HEAD_NONE, rest); continue; }   // 焼き直しにも棟が無い＝壊れた層を落とすだけ
	const F = decodeMLT(new Uint8Array(fs.readFileSync(fp)))[LAYER]; EG = F?.extent ?? EG;
	const tris = []; let EP = 0;
	for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
		const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue;
		const L = await meshOf(z, nx, ny); if (!L) continue; EP = L.extent;
		for (const ft of L.features) { const c = ft.geom.coords, tr = ft.geom.mesh?.tris; if (!tr) continue; for (let i = 0; i < tr.length; i++) tris.push(c[tr[i] * 2] + dx * EP, c[tr[i] * 2 + 1] + dy * EP); }
	}
	let kept = F?.features ?? [];
	if (tris.length) {
		const k = EG / EP, hit = footIndex(Float64Array.from(tris), -EP, 2 * EP), hitG = (gx, gy) => hit(gx / k, gy / k); const kk = [];
		for (const f of kept) {
			if (f.type !== "Polygon") { kk.push(f); continue; }
			const ring = outerRing(f);
			if (ring.length >= 3 && (hitG(...repPoint(ring)) || (MIN_AREA > 0 && coveredFraction(ring, hitG) >= MIN_AREA))) { nDrop++; continue; }
			kk.push(f);
		}
		kept = kk;
	}
	nKeep += kept.length; nFix++;
	const mf = kept.map(f => { const polys = mvtPolygons(f); return { id: f.id, type: 3, tags: Object.entries(f.props).filter(([, v]) => v !== null && v !== undefined), geometry: polys }; });
	const mvt = mf.length ? encodeTile({ name: LAYER, extent: EG, features: mf }) : null;
	if (mvt) { await part.mvt(n, Buffer.from(mvt), EG, LAYER); tail.set(n, rest); }
	else part.put(n, HEAD_NONE, rest);   // 残す棟が無い（ほかの層も無ければタイルごと消す）
}
const conv = await part.convert(MLT);
for (const [n, rest] of tail) { const c = cellOf(P, n), b = conv.getTile(P, c.ix, c.iy); if (!b || broken(new Uint8Array(b))) { console.error(`[repair] 直したのにまだ 0 の升（か無い）${n}`); process.exit(1); } part.put(n, HEAD_CONV, rest); }
conv?.close();
const fin = part.finish({ layers: [LAYER, MLAYER, "bridges3d"], extent: EG, format: "mlt", lat: "authalic", ...(AREAS ? { areas: AREAS.list } : {}) });
console.log(`[repair] 面 ${FACE}：直した升 ${nFix}（残した Overture ${nKeep} 棟・外した ${nDrop} 棟）・焼き直しに無い升 ${nNoFresh}・差分 ${fin.items} 升（spool ${(fin.spoolBytes / 1e6).toFixed(1)} MB）・${sec()} 秒`);
