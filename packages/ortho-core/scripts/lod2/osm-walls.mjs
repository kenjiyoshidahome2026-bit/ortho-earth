#!/usr/bin/env node
// OSM の城壁の線（barrier=city_wall）→ 立体の壁のメッシュの束（EqualTiles・MLT・層 buildings3d）（2026-12-19・Kenji「万里の長城はどのくらい入ってますか」→ 局所の差し替えの試し）。
// 線を --step m ごとに割り、1 つずつ箱にする（上面・側面・小口）。上面は線の両端の地面に沿う＝急な尾根でも階段にならない。裾は四隅の地面から SKIRT だけ下。
// 足元（ground の列）は裾の一番下に置き、頂点の高さは全部 0 以上にする：描く側は足元より下の頂点を足元の高さへ持ち上げる（wgsl の kz）＝下げないと裾が箱ごとに水平に切れ、坂の下側がぎざぎざになった。
// 閉じた細い形（平均の幅 ＜ THIN m）は壁そのものの足形＝輪郭に壁を立てず、足形のまま CHUNK m の升に切って立ち上げる。線がその中を通る所は線の方を切る。
// 高さ・幅＝タグ（height・width）。無ければ材料で決めた仮の値（DEF）＝実測ではない。材料も無い時は --earth-west=<経度> より西を土、ほかを石とみなす。仮の値を使った長さは最後に数えて出す。
// 既にある建物（見張り台）の足形の中では壁を切る＝統合（merge-lod2-incremental）で見張り台が「壁に覆われた」と外されないように。
//   HPX_AUTHALIC=1 node osm-walls.mjs --in=<geojsonl（LineString・properties に OSM のタグ）> --box=w,s,e,n --dem=<標高の束> --base=<建物の face{f}.pmtiles,…> --out=<dir> [--step=8] [--earth-west=108]
//   → <dir>/Norder12/…mlt ＋ index.json。続けて pack-healpix-pmtiles.mjs → merge-lod2-incremental.mjs → assemble-face.mjs → patch-bundle.mjs
import fs from "node:fs"; import path from "node:path"; import { register } from "node:module"; import earcut from "earcut"; import pc from "polygon-clipping";
import { lonLatToNest, hpxPath, hpxLatMode, hpxEllipsoid, cellOf, nestOf } from "../../src/healpix.ts";
import { hpxTilePointLonLat } from "../../src/healpixvt.ts";
import { createHpxDem, checkHpxDemIndex } from "../../src/elevation/hpxdem.ts";
import { readHpxIndex } from "../../src/hpx-local.ts";
import { encodeMltMeshLayer, Z_UNIT_M } from "../../../tile-formats/src/mlt-mesh.ts";
import { meshToHpxTiles } from "../lib/mesh-tiles.mjs"; import { openPMTiles } from "../lib/pm-read.mjs"; import { outerRing } from "../lib/mlt-poly.mjs";
register("../../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../../tile-formats/src/mlt.ts");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const IN = opt("in"), OUT = opt("out"), BOX = opt("box")?.split(",").map(Number), DEM = opt("dem")?.replace(/\/?$/, "/"), BASE = (opt("base") ?? "").split(",").filter(Boolean), STEP = +opt("step", 8), EARTH_WEST = +opt("earth-west", NaN), SKIRT = 3, THIN = 15, CHUNK = 60, ORDER = 12, EXTENT = 16384;
if (!IN || !OUT || BOX?.length !== 4 || !DEM || !BASE.length) { console.error("--in= --box= --dem= --base= --out= が要ります"); process.exit(2); }
/** 仮の高さ・幅（m）：石・煉瓦の壁と、土の壁（版築）・遺構 */
const DEF = { stone: { h: 7, w: 6 }, earth: { h: 4, w: 4 } };
const EARTH = /earth|soil|mud|clay|adobe|loess|sand|土|夯/i, num = v => { const m = /^\s*(\d+(?:\.\d+)?)\s*(?:m)?\s*$/.exec(v ?? ""); return m && +m[1] > 0 ? +m[1] : null; };
const rows = fs.readFileSync(IN, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l)).filter(f => f.geometry.type === "LineString" && f.geometry.coordinates.some(([x, y]) => x > BOX[0] && x < BOX[2] && y > BOX[1] && y < BOX[3]));
const pms = new Map(); for (const b of BASE) pms.set(+/face(\d+)\.pmtiles/.exec(b)[1], await openPMTiles(b));
const dp = new Map(), dem = createHpxDem({ index: checkHpxDemIndex(await readHpxIndex(DEM, null, fetch, "dem")), lowMem: true, fetchRaw: async (o, n) => { const c = cellOf(o, n); if (!dp.has(c.face)) dp.set(c.face, openPMTiles(`${DEM}face${c.face}.pmtiles`)); const t = await (await dp.get(c.face)).get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; } });
const ht = async (x, y) => { const h = await dem.height(x, y, 9); if (!Number.isFinite(h)) throw new Error(`標高が無い ${x},${y}`); return h; };
// 既にある建物の足形（N12 の升ごと・隣の升も）
const feet = new Map(); const feetOf = async n => { if (feet.has(n)) return feet.get(n); const c = cellOf(ORDER, n), t = await pms.get(c.face)?.get(ORDER, c.ix, c.iy), out = []; if (t) { const L = decodeMLT(new Uint8Array(t.data)).buildings; for (const f of L?.features ?? []) { if (f.type !== "Polygon") continue; const r = outerRing(f).map(p => { const ll = [0, 0]; hpxTilePointLonLat(ORDER, n, p[0], p[1], L.extent, ll); return ll; }); out.push({ r, x0: Math.min(...r.map(p => p[0])), x1: Math.max(...r.map(p => p[0])), y0: Math.min(...r.map(p => p[1])), y1: Math.max(...r.map(p => p[1])) }); } } feet.set(n, out); return out; };
const inside = (r, x, y) => { let k = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) k = !k; return k; };
const covered = async (x, y) => { const c = cellOf(ORDER, lonLatToNest(x, y, ORDER)), N = 2 ** ORDER; for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const ix = c.ix + dx, iy = c.iy + dy; if (ix < 0 || iy < 0 || ix >= N || iy >= N) continue; for (const b of await feetOf(nestOf(ORDER, c.face, ix, iy))) if (x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1 && inside(b.r, x, y)) return true; } return false; };
const tiles = new Map(), st = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 }; let km = 0, kmDef = 0, cut = 0, thinN = 0, thinKm = 0; const kinds = {};
/** 絶対の高さ（m）の頂点 → 足元（0.5 m 刻み・一番下の頂点以下）を引いて、升の束へ。m＝{ lon, lat, z, idx } */
const put = m => {
	const ground = Math.floor(Math.min(...m.z) * 2) / 2, one = meshToHpxTiles({ lon: Float64Array.from(m.lon), lat: Float64Array.from(m.lat), h: Float64Array.from(m.z, z => z - ground), idx: Uint32Array.from(m.idx) }, ORDER, EXTENT, Z_UNIT_M, new Map(), { whole: true, stats: st });
	for (const [n, ms] of one.tiles) { let a = tiles.get(n); if (!a) tiles.set(n, a = []); for (const x of ms) a.push({ ...x, ground }); }
};
/** 高さと幅：タグ → 材料 → 経度。h・w が null＝仮の値を使った */
const spec = (p, x) => { const earth = EARTH.test(p.material ?? "") || p.historic === "ruins" || !!p.ruins && p.ruins !== "no" || (!p.material && x < EARTH_WEST), d = earth ? DEF.earth : DEF.stone, h = num(p.height) ?? num(p["wall:height"]); return { H: h ?? d.h, W: num(p.width) ?? d.w, tagged: h != null, kind: `${h != null ? "高さのタグ" : p.material ? "材料" : "不明"}→${earth ? "土" : "石"}` }; };
// 閉じた細い形＝壁の足形
const thin = []; for (const f of rows) { const c = f.geometry.coordinates; if (c.length < 4 || c[0][0] !== c.at(-1)[0] || c[0][1] !== c.at(-1)[1]) continue; const kx = 111320 * Math.cos(c[0][1] * Math.PI / 180); let a = 0, L = 0; for (let i = 0; i + 1 < c.length; i++) { const x0 = (c[i][0] - c[0][0]) * kx, y0 = (c[i][1] - c[0][1]) * 110950, x1 = (c[i + 1][0] - c[0][0]) * kx, y1 = (c[i + 1][1] - c[0][1]) * 110950; a += x0 * y1 - x1 * y0; L += Math.hypot(x1 - x0, y1 - y0); } if (L > 0 && Math.abs(a) / L < THIN) { f.thin = true; thin.push({ f, c, kx, L, x0: Math.min(...c.map(p => p[0])), x1: Math.max(...c.map(p => p[0])), y0: Math.min(...c.map(p => p[1])), y1: Math.max(...c.map(p => p[1])) }); } }
const G = 0.02, thinAt = new Map(); for (const t of thin) for (let i = Math.floor(t.x0 / G); i <= Math.floor(t.x1 / G); i++) for (let j = Math.floor(t.y0 / G); j <= Math.floor(t.y1 / G); j++) { const k = `${i},${j}`; let a = thinAt.get(k); if (!a) thinAt.set(k, a = []); a.push(t); }
const inThin = (x, y) => (thinAt.get(`${Math.floor(x / G)},${Math.floor(y / G)}`) ?? []).some(t => x >= t.x0 && x <= t.x1 && y >= t.y0 && y <= t.y1 && inside(t.c, x, y));
for (const t of thin) {   // 足形のまま：輪郭を STEP m ごとに割り、CHUNK m の升で切り、1 片ずつ上面・側面
	const [ox, oy] = t.c[0], s = spec(t.f.properties, ox), ring = [];
	for (let i = 0; i + 1 < t.c.length; i++) { const x0 = (t.c[i][0] - ox) * t.kx, y0 = (t.c[i][1] - oy) * 110950, x1 = (t.c[i + 1][0] - ox) * t.kx, y1 = (t.c[i + 1][1] - oy) * 110950, n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / STEP)); for (let k = 0; k < n; k++) ring.push([x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n]); }
	const bx = ring.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [1e9, 1e9, -1e9, -1e9]), hits = new Set(); for (const [x, y] of ring) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) hits.add(`${Math.floor(x / CHUNK) + a},${Math.floor(y / CHUNK) + b}`);
	let any = false; for (const k of hits) { const [a, b] = k.split(",").map(Number), X = a * CHUNK, Y = b * CHUNK; if (X > bx[2] || Y > bx[3] || X + CHUNK < bx[0] || Y + CHUNK < bx[1]) continue;
		for (const poly of pc.intersection([ring], [[[X, Y], [X + CHUNK, Y], [X + CHUNK, Y + CHUNK], [X, Y + CHUNK]]])) {
			const flat = [], holes = [], m = { lon: [], lat: [], z: [], idx: [] }, rs = poly.map(r => r.slice(0, -1)); for (const [ri, r] of rs.entries()) { if (ri) holes.push(flat.length / 2); for (const [x, y] of r) flat.push(x, y); }
			const nv = flat.length / 2, lo = []; if (nv < 3) continue; for (let i = 0; i < nv; i++) { const x = ox + flat[2 * i] / t.kx, y = oy + flat[2 * i + 1] / 110950, h = await ht(x, y); m.lon.push(x, x); m.lat.push(y, y); m.z.push(h - SKIRT, h + s.H); lo.push(h); }
			for (const v of earcut(flat, holes)) m.idx.push(2 * v + 1); let o = 0; for (const r of rs) { for (let i = 0; i < r.length; i++) { const p = o + i, q = o + (i + 1) % r.length; m.idx.push(2 * p, 2 * q, 2 * q + 1, 2 * p, 2 * q + 1, 2 * p + 1); } o += r.length; }
			if (m.idx.length) { put(m); any = true; } } }
	if (any) { thinN++; const l = t.L / 2000; thinKm += l; km += l; if (!s.tagged) kmDef += l; kinds[s.kind] = (kinds[s.kind] ?? 0) + l; }
}
for (const f of rows) {
	if (f.thin) continue;
	const c = f.geometry.coordinates, { H, W, tagged, kind } = spec(f.properties, c[0][0]);
	const ky = 110950, kx = 111320 * Math.cos(c[0][1] * Math.PI / 180), q = [];   // 2 m ごとの点（足形の中の点は抜く）→ 続く点を STEP m ずつの箱に
	for (let i = 0; i + 1 < c.length; i++) { const L = Math.hypot((c[i + 1][0] - c[i][0]) * kx, (c[i + 1][1] - c[i][1]) * ky), n = Math.max(1, Math.round(L / 2)); for (let k = 0; k < n; k++) q.push({ x: c[i][0] + (c[i + 1][0] - c[i][0]) * k / n, y: c[i][1] + (c[i + 1][1] - c[i][1]) * k / n, corner: k === 0 }); }
	q.push({ x: c.at(-1)[0], y: c.at(-1)[1], corner: true });
	for (const a of q) { a.in = a.x > BOX[0] && a.x < BOX[2] && a.y > BOX[1] && a.y < BOX[3]; a.cut = a.in && (inThin(a.x, a.y) || await covered(a.x, a.y)); if (a.cut) cut++; }
	for (let i = 0; i < q.length; i++) { const a = q[Math.max(0, i - 1)], b = q[Math.min(q.length - 1, i + 1)], ux = (b.x - a.x) * kx, uy = (b.y - a.y) * ky, l = Math.hypot(ux, uy) || 1; q[i].nx = -uy / l * W / 2 / kx; q[i].ny = ux / l * W / 2 / ky; }
	let s = 0; while (s < q.length - 1) {
		if (!q[s].in || q[s].cut) { s++; continue; }
		let e = s; while (e + 1 < q.length && q[e + 1].in && !q[e + 1].cut && (e - s) * 2 < STEP) { e++; if (q[e].corner) break; }
		if (e === s) { s++; continue; }
		const A = q[s], B = q[e], m = { lon: [], lat: [], z: [] };
		for (const P of [A, B]) { const top = await ht(P.x, P.y) + H; for (const sd of [1, -1]) { const x = P.x + sd * P.nx, y = P.y + sd * P.ny, lo = Math.min(top - H, await ht(x, y)) - SKIRT; m.lon.push(x, x); m.lat.push(y, y); m.z.push(lo, top); } }
		// 頂点：0 A左下 1 A左上 2 A右下 3 A右上 4 B左下 5 B左上 6 B右下 7 B右上
		put({ ...m, idx: [1, 3, 7, 1, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 2, 6, 0, 6, 4] });
		const l = Math.hypot((B.x - A.x) * kx, (B.y - A.y) * ky) / 1000; km += l; if (!tagged) kmDef += l; kinds[kind] = (kinds[kind] ?? 0) + l; s = e;
	}
}
fs.rmSync(path.join(OUT, `Norder${ORDER}`), { recursive: true, force: true }); const list = []; let bytes = 0;
for (const [n, ms] of tiles) { const rel = hpxPath(ORDER, n, "mlt"), fo = path.join(OUT, rel), b = encodeMltMeshLayer("buildings3d", EXTENT, ms, ms.map(m => m.ground)); fs.mkdirSync(path.dirname(fo), { recursive: true }); fs.writeFileSync(fo, b); list.push(rel); bytes += b.length; }
if (!list.length) { console.error("壁が 1 つも無い"); process.exit(1); }
const ATTR = "© OpenStreetMap contributors (ODbL)";
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: ATTR, attribution: ATTR, format: "mlt", layers: ["buildings3d"], covers: ["buildings"], minOrder: ORDER, maxOrder: ORDER, extent: EXTENT, zUnit: Z_UNIT_M, buildings: st.buildings, triangles: st.tris, tiles: list, bytes }) + "\n");
console.log(JSON.stringify({ ways: rows.length, km: +km.toFixed(2), kmAssumedHeight: +kmDef.toFixed(2), boxes: st.buildings, tris: st.tris, tiles: list.length, cutPoints: cut, thin: thinN, thinKm: +thinKm.toFixed(1), kinds: Object.fromEntries(Object.entries(kinds).map(([k, v]) => [k, +v.toFixed(1)])), offFace: st.offFace }));
