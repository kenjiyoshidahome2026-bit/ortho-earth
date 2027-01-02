#!/usr/bin/env node
// 差分の統合（merge-lod2-incremental.mjs）で、上に何も建たないのに消えた足形（Overture の層 buildings）と立体を、統合前の束から戻す（2027-01-02）。
//   消えた訳：点につぶれた三角形が footIndex の格子（約 38 m）をまるごと「足元」にした（直し済み）。焼き直さずに、消えた棟だけを今の束へ足す
//   ・足形：統合前にあって今は無い棟のうち、今の立体（この升と 8 つの隣の buildings3d）の足元に代表点も、足形の --min-area 以上も入らない物を戻す
//     今ある足形・立体・ほかの層は変えない（足形の層は「今の棟＋戻す棟」で書き直し、ほかの層はバイト列のまま）
//   ・立体：--solids=<[{ n, lat, lon }, …] の JSON>（数えて「跡に何も無い」と分かった物）だけを buildings3d に足す。source は --solid-source
//   HPX_AUTHALIC=1 node restore-footprints.mjs --base=<今の face{f}.pmtiles> --face=<f> --before=<統合前の束,…（先にある束を使う）> --part=<差分の置き場の頭>
//        [--areas=<区画,…>] [--cells=<見る升の番号の JSON>] [--shard=<i>/<N>] [--min-area=0.7] [--solids=<JSON>] [--report=<戻した棟の一覧 JSON>]
//        [--exclude=<西,南,東,北;…>＝最初の点がこの箱にある棟は戻さない（日本の北方領土の箱＝わざと Overture のままの所）]
//        [--only=<[{ n, lat, lon }, …] の JSON>＝この一覧の棟だけ戻す（最初の点で照らす）]
//        [--ground-dem=<標高の束>＝戻す足形の ground を付け直す（外周の頂点の平均の地点・N9・0.5 m 刻み＝merge-lod2-* と同じ）。統合前の束の標高が今の物と違う時]
//   出力＝変わる升だけ（lib/face-part.mjs）→ assemble-face.mjs --base=<同じ --base> --parts=<頭,…> --out=<束>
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
import { nestOf, cellOf } from "../src/healpix.ts";
import { hpxTilePointLonLat } from "../src/healpixvt.ts";
import { createHpxDem, checkHpxDemIndex } from "../src/elevation/hpxdem.ts";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const LAYER = "buildings", MLAYER = "buildings3d";
/** 環から、重なった点と一直線上の点（前後の点の間にある物）を除く */
const slim = r => {
	const p = r.slice();
	for (let i = 0, same = 0; p.length > 2 && same < p.length;) {
		const n = p.length, a = p[(i + n - 1) % n], b = p[i % n], c = p[(i + 1) % n], ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1];
		if ((!ux && !uy) || (!vx && !vy) || (ux * vy === uy * vx && ux * vx + uy * vy > 0)) { p.splice(i % n, 1); i = i % n ? i % n - 1 : 0; same = 0; } else { i = (i + 1) % n; same++; }
	}
	return p;
};
/** 足形の見分け：範囲・点の数・点の和・高さ。点は重なりと一直線上の物を除いて数える（2026-12-31 の軽量化で落ちた点があり、そのまま数えると残っている棟の約 5% を「消えた」と見る） */
export const footKey = f => {
	const c = f.geom.coords, ends = f.geom.ends?.length ? f.geom.ends : [c.length]; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, n = 0, sx = 0, sy = 0, s = 0;
	for (const e of ends) { const r = []; for (; s < e; s += 2) r.push([c[s], c[s + 1]]); for (const [x, y] of slim(r)) { n++; sx += x; sy += y; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } }
	return `${x0},${y0},${x1},${y1},${n},${sx},${sy},${f.props.height ?? ""},${f.props.min_height ?? ""}`;
};
/** before にあって now に無い足形のうち、hit（今の立体の足元・足形の層の座標）に乗らない物 → { back, onPoint, onArea, onFoot } */
const boxOf = r => { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } return [x0, y0, x1, y1]; };
const inRing = (r, x, y) => { let s = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) s = !s; return s; };
export function pickLost(before, now, hit, minArea = 0.7) {
	const have = new Map(); for (const f of now) { const k = footKey(f); have.set(k, (have.get(k) ?? 0) + 1); }
	const back = [], rings = now.filter(f => f.type === "Polygon").map(f => { const r = outerRing(f); return { r, b: boxOf(r) }; }); let onPoint = 0, onArea = 0, onFoot = 0;
	for (const f of before) {
		const k = footKey(f), c = have.get(k) ?? 0; if (c) { have.set(k, c - 1); continue; }
		if (f.type !== "Polygon") continue;
		const ring = outerRing(f);
		if (ring.length >= 3 && hit) { if (hit(...repPoint(ring))) { onPoint++; continue; } if (minArea > 0 && coveredFraction(ring, hit) >= minArea) { onArea++; continue; } }
		// 半分以上が、今ある足形か先に戻した足形に乗る物は、二重になるので戻さない（統合前の束は同じ建物の足形が重なっている所がある）
		const b = boxOf(ring), near = rings.filter(q => q.b[0] < b[2] && q.b[2] > b[0] && q.b[1] < b[3] && q.b[3] > b[1]);
		if (near.length && coveredFraction(ring, (x, y) => near.some(q => inRing(q.r, x, y))) >= 0.5) { onFoot++; continue; }
		back.push(f); rings.push({ r: ring, b });
	}
	return { back, onPoint, onArea, onFoot };
}

if (process.argv[1] && import.meta.url === new URL(`file://${fs.realpathSync(process.argv[1])}`).href) {
	const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
	const BASE = opt("base"), FACE = +opt("face"), BEFORE = (opt("before") ?? "").split(",").filter(Boolean), PART = opt("part"), MIN_AREA = +(opt("min-area") ?? 0.7), [SI, SN] = (opt("shard") ?? "0/1").split("/").map(Number);
	const MLT = opt("mlt") ?? path.join(os.homedir(), ".cargo/bin/mlt"), SOLIDS = opt("solids") ? JSON.parse(fs.readFileSync(opt("solids"), "utf8")) : [], SRC = opt("solid-source") ?? "osm";
	if (!BASE || !Number.isFinite(FACE) || !BEFORE.length || !PART) { console.error("--base= --face= --before= --part= が要ります"); process.exit(2); }
	const EXCLUDE = (opt("exclude") ?? "").split(";").filter(Boolean).map(b => b.split(",").map(Number)), ONLY = opt("only") ? new Map() : null, DEM = opt("ground-dem");
	if (EXCLUDE.some(b => b.length !== 4 || b.some(v => !Number.isFinite(v)))) { console.error("--exclude=西,南,東,北;…"); process.exit(2); }
	if (ONLY) for (const o of JSON.parse(fs.readFileSync(opt("only"), "utf8"))) { if (!ONLY.has(o.n)) ONLY.set(o.n, []); ONLY.get(o.n).push(o); }
	const gpm = [], dem = DEM && createHpxDem({ index: checkHpxDemIndex(JSON.parse(fs.readFileSync(path.join(DEM, "index.json"), "utf8"))), lowMem: true,
		fetchRaw: async (o, n) => { const c = cellOf(o, n), pm = await (gpm[c.face] ??= openPMTiles(path.join(DEM, `face${c.face}.pmtiles`))), t = await pm.get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; } });
	const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);
	const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
	const blocks = buf => { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }, tag = varint(buf, q); let name = null; if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); } out.push({ name, bytes: buf.subarray(st, en) }); p.i = en; } return out; };
	const base = await openPMTiles(BASE), olds = []; for (const f of BEFORE) { const pm = await openPMTiles(f); olds.push({ pm, has: new Set(await pm.list()) }); }
	let AREAS; try { AREAS = parseAreas(opt("areas"), opt("at"), FACE); } catch (e) { console.error(e.message); process.exit(2); }
	let ids = (await base.list()).filter(id => olds.some(o => o.has.has(id)) && (!AREAS || AREAS.has(tileIdToZxy(id)[0], nestOf(tileIdToZxy(id)[0], FACE, ...tileIdToZxy(id).slice(1)))));
	if (opt("cells")) { const C = new Set(JSON.parse(fs.readFileSync(opt("cells"), "utf8"))); ids = ids.filter(id => { const [z, x, y] = tileIdToZxy(id); return C.has(nestOf(z, FACE, x, y)); }); }
	ids = ids.slice(Math.floor(ids.length * SI / SN), Math.floor(ids.length * (SI + 1) / SN));
	const P = tileIdToZxy(ids[0])[0], part = createPart(PART, { face: FACE, order: P }), tail = new Map(), cache = new Map(), ll = [0, 0], list = [], solidsBy = new Map();
	for (const s of SOLIDS) { if (!solidsBy.has(s.n)) solidsBy.set(s.n, []); solidsBy.get(s.n).push(s); }
	const at = (z, n, f, e) => { hpxTilePointLonLat(z, n, f.geom.coords[0], f.geom.coords[1], e, ll); return [ll[1], ll[0]]; };
	const trisOf = async (z, x, y) => {   // 升の立体の三角形（自分の座標）・隣と使い回す
		const k = `${x},${y}`; if (cache.has(k)) return cache.get(k); let r = null;
		const t = x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z ? null : await base.get(z, x, y), b = t && blocks(new Uint8Array(t.data)).find(q => q.name === MLAYER);
		if (b) { const L = decodeMLT(b.bytes)[MLAYER], o = []; for (const f of L.features) { const c = f.geom.coords, tr = f.geom.mesh?.tris; if (tr) for (let i = 0; i < tr.length; i++) o.push(c[2 * tr[i]], c[2 * tr[i] + 1]); } r = { e: L.extent, t: Float64Array.from(o) }; }
		cache.set(k, r); if (cache.size > 400) cache.delete(cache.keys().next().value); return r;
	};
	let nBack = 0, nPoint = 0, nArea = 0, nFoot = 0, nSkip = 0, nSolid = 0, nCells = 0, EG = 4096;
	for (const id of ids) {
		const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y), raw = new Uint8Array((await base.get(z, x, y)).data), old = olds.find(o => o.has.has(id)).pm;
		const now = decodeMLT(raw), was = decodeMLT(new Uint8Array((await old.get(z, x, y)).data)), A = was[LAYER], N = now[LAYER]; if (!A && !solidsBy.has(n)) continue;
		if (A && N && A.extent !== N.extent) throw new Error(`升 ${n}：足形の細かさが違う（${A.extent}・${N.extent}）`);
		EG = (N ?? A)?.extent ?? EG;
		let back = [];
		if (A) {
			const ts = []; let EP = 0; for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const r = await trisOf(z, x + dx, y + dy); if (!r) continue; EP = r.e; ts.push([r.t, dx * r.e, dy * r.e]); }
			let hit = null; if (ts.length) { const all = new Float64Array(ts.reduce((s, a) => s + a[0].length, 0)); let p = 0; for (const [t, ox, oy] of ts) for (let i = 0; i < t.length; i += 2) { all[p++] = t[i] + ox; all[p++] = t[i + 1] + oy; } const k = EG / EP, h = footIndex(all, -EP, 2 * EP); hit = (gx, gy) => h(gx / k, gy / k); }
			const r = pickLost(A.features, N?.features ?? [], hit, MIN_AREA); back = r.back;
			if (EXCLUDE.length || ONLY) back = back.filter(f => { const [la, lo] = at(z, n, f, EG); return !EXCLUDE.some(([w, s, e, t]) => lo >= w && lo <= e && la >= s && la <= t) && (!ONLY || (ONLY.get(n) ?? []).some(o => Math.abs(o.lat - la) < 1.1e-5 && Math.abs(o.lon - lo) < 1.1e-5)); });
			nSkip += r.back.length - back.length;
			if (dem) for (const f of back) {
				const ring = outerRing(f); if (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring.pop();
				let cx = 0, cy = 0; for (const [a, b] of ring) { cx += a / ring.length; cy += b / ring.length; }
				hpxTilePointLonLat(z, n, cx, cy, EG, ll); const h = await dem.height(ll[0], ll[1], 9); if (!Number.isFinite(h)) throw new Error(`升 ${n}：標高が引けない`);
				f.props = { ...f.props, ground: Math.round(h * 2) / 2 };
			}
			nPoint += r.onPoint; nArea += r.onArea; nFoot += r.onFoot;
		}
		const add = (was[MLAYER]?.features ?? []).filter(f => { const [la, lo] = at(z, n, f, was[MLAYER].extent); return (solidsBy.get(n) ?? []).some(s => Math.abs(s.lat - la) < 6e-6 && Math.abs(s.lon - lo) < 6e-6); });
		if (!back.length && !add.length) continue;
		nCells++; nBack += back.length; nSolid += add.length;
		for (const f of back) list.push([n, ...at(z, n, f, EG).map(v => +v.toFixed(5)), f.props.height ?? 0]);
		const bl = blocks(raw); let rest = bl.filter(b => b.name !== LAYER).map(b => b.bytes);
		if (add.length) {   // 立体を足す：今の棟の形・ground・source はそのまま
			const L = now[MLAYER], fs3 = [...(L?.features ?? []), ...add], e = L?.extent ?? was[MLAYER].extent, src = fs3.map((f, i) => f.props.source ?? (i >= (L?.features.length ?? 0) ? SRC : undefined));
			if (was[MLAYER].extent !== e || fs3.some(f => !f.geom.mesh || !Number.isFinite(f.props.ground))) throw new Error(`升 ${n}：立体の層が足せない形`);
			if (src.some(s => s === undefined) && L.features.some(f => f.props.source !== undefined)) throw new Error(`升 ${n}：source が欠けた棟がある`);
			rest = bl.filter(b => b.name !== LAYER && b.name !== MLAYER).map(b => b.bytes);
			rest.push(encodeMltMeshLayer(MLAYER, e, fs3.map(f => ({ xy: f.geom.coords, z: f.geom.mesh.z, tris: f.geom.mesh.tris })), fs3.map(f => f.props.ground), { deltaIndex: true, ...(src.every(s => s !== undefined) ? { source: src } : {}) }));
		}
		const feats = [...(N?.features ?? []), ...back].map(f => ({ id: f.id, type: 3, tags: Object.entries(f.props).filter(([, v]) => v !== null && v !== undefined), geometry: mvtPolygons(f) }));
		const mvt = feats.length ? encodeTile({ name: LAYER, extent: EG, features: feats }) : null;
		if (mvt) { await part.mvt(n, Buffer.from(mvt), EG, LAYER); tail.set(n, rest); } else part.put(n, HEAD_NONE, rest);
	}
	const conv = await part.convert(MLT);
	for (const [n, rest] of tail) { const c = cellOf(P, n); if (!conv.getTile(P, c.ix, c.iy)) { console.error(`[restore] 組み直した升 ${n} が mlt convert の後に無い`); process.exit(1); } part.put(n, HEAD_CONV, rest); }
	conv?.close();
	part.finish({ layers: [LAYER, MLAYER], extent: EG, format: "mlt", lat: "authalic" });
	if (opt("report")) fs.writeFileSync(opt("report"), JSON.stringify(list));
	console.log(`[restore] 面 ${FACE}（${SI}/${SN}）：見た升 ${ids.length}・直した升 ${nCells}・戻した足形 ${nBack}・戻した立体 ${nSolid}・戻さなかった（代表点が今の立体に乗る ${nPoint}・面積で乗る ${nArea}・別の足形に乗る ${nFoot}・箱か一覧で外した ${nSkip}）・${sec()} 秒`);
}
