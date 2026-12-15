#!/usr/bin/env node
// OSM の Simple 3D Buildings（building:part）で PLATEAU より見栄えのいい建物を、PLATEAU の EqualTiles の焼き（plateau-equaltiles.mjs --all の出力）に入れ替える（2026-12-11・Kenji「置き換えませんか？」）。
// 入力＝bake-out/osm-s3db/（osm-s3db-parts.geojson＝部位・osm-s3db-outlines.geojson＝外形の型抜き）。README の約束：部位がある棟は外形を描かずに部位だけ。
// ・PLATEAU の棟のうち、代表点（頂点の平均）が外形の中に入るものを外す（層 buildings3d だけ・橋梁はそのまま）
// ・部位を壁と屋根の三角形にして、同じ棟の部位をまとめた 1 棟として同じ層に足す（meshToHpxTiles の whole）
// 屋根：flat／skillion（roof_direction）／gabled・round・saltbox・gambrel（棟は長い向き・roof_orientation=across で直交）／hipped・mansard・half-hipped 類（寄棟）／pyramidal・cone（頂点へ）／dome・onion（輪を重ねる）
//   傾いた屋根は「平面の下側の包み（min）」＝平面ごとの受け持ちを半平面で切り出して earcut。壁は外周の各辺を平面の切り替わりで分けて屋根の高さまで
//
//   node apps/japan-map/scripts/s3db-equaltiles.mjs --s3db=<osm-s3db> --plateau=<PLATEAU の焼き（タイルの山＋index.json）> --out=<出力（タイルの山＋index.json）>
//   出力は PLATEAU の焼きの写し（変えないタイルはハードリンク）。束ねるのは pack-healpix-pmtiles.mjs --in=<出力>
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import earcut from "earcut";
import pc from "polygon-clipping";
import { meshToHpxTiles } from "../../../packages/ortho-core/scripts/lib/mesh-tiles.mjs";
import { encodeMltMeshLayer, Z_UNIT_M } from "../../../packages/tile-formats/src/mlt-mesh.ts";
import { hpxPath, lonLatToXYF, xyfToLonLat, nestOf, cellOf } from "../../../packages/ortho-core/src/healpix.ts";
register("../../../packages/tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../../packages/tile-formats/src/mlt.ts");

const arg = (k, d) => { const a = process.argv.find(s => s.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const S3DB = arg("s3db"), PL = arg("plateau"), OUT = arg("out"), LAYER = arg("layer", "buildings3d");
if (!S3DB || !PL || !OUT) { console.error("使い方：--s3db= --plateau= --out="); process.exit(1); }
const ix = JSON.parse(fs.readFileSync(path.join(PL, "index.json"), "utf8")), ORDER = ix.maxOrder, EXTENT = ix.extent, N = 2 ** ORDER;

// ── 部位 → 三角形（東・北・上の m・棟の原点から） ──
const area = r => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };
const open = r => (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1] ? r.slice(0, -1) : r);
/** 平面 z = a·x + b·y + c の列の下側の包みで屋根を張る。poly＝[[外周], [穴]…]（m・閉じない） */
function roofPlanes(poly, planes, push) {
	const B = 1e5, zAt = (p, x, y) => p[0] * x + p[1] * y + p[2];
	for (let i = 0; i < planes.length; i++) {
		let reg = [poly.map(r => [...r, r[0]])];
		for (let j = 0; j < planes.length && reg.length; j++) {
			if (j === i) continue;
			// plane_i ≤ plane_j ⇔ (ai−aj)x + (bi−bj)y + (ci−cj) ≤ 0 の半平面
			const a = planes[i][0] - planes[j][0], b = planes[i][1] - planes[j][1], c = planes[i][2] - planes[j][2], L = Math.hypot(a, b);
			if (L < 1e-12) { if (c > 0 || (c === 0 && j < i)) reg = []; continue; }
			const nx = a / L, ny = b / L, d = -c / L, px = nx * d, py = ny * d, tx = -ny, ty = nx;   // 境の線上の点と向き。半平面＝n·p ≤ d
			const hp = [[px + tx * B, py + ty * B], [px + tx * B - nx * B, py + ty * B - ny * B], [px - tx * B - nx * B, py - ty * B - ny * B], [px - tx * B, py - ty * B]];
			reg = pc.intersection(reg, [[...hp, hp[0]]]);
		}
		for (const pg of reg) { const flat = [], holes = []; for (const r of pg) { const o = open(r); if (flat.length) holes.push(flat.length / 2); for (const q of o) flat.push(q[0], q[1]); } const t = earcut(flat, holes); for (let k = 0; k < t.length; k += 3) push(...[t[k], t[k + 1], t[k + 2]].map(v => [flat[2 * v], flat[2 * v + 1], zAt(planes[i], flat[2 * v], flat[2 * v + 1])])); }
	}
}
/** 1 部位の三角形を tri(p,q,r) に出す。g＝MultiPolygon の 1 つ（m）・p＝属性 */
function partMesh(rings, p, tri) {
	const top = +p.height, base = Math.max(0, +p.min_height || 0); if (!(top > base)) return;
	const outer = rings[0], shape = String(p.roof_shape || "flat").toLowerCase();
	// 向き：長い辺の向き＝u（棟の向き）。roof_orientation=across で直交
	let best = 0, ang = 0; for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > best) { best = l; ang = Math.atan2(b[1] - a[1], b[0] - a[0]); } }
	let ux = Math.cos(ang), uy = Math.sin(ang); const pu = q => q[0] * ux + q[1] * uy, pv = q => -q[0] * uy + q[1] * ux;
	let us = outer.map(pu), vs = outer.map(pv);
	if ((Math.max(...vs) - Math.min(...vs)) > (Math.max(...us) - Math.min(...us))) { [ux, uy] = [-uy, ux]; us = outer.map(pu); vs = outer.map(pv); }   // u を長い向きに
	if (String(p.roof_orientation).toLowerCase() === "across") { [ux, uy] = [-uy, ux]; us = outer.map(pu); vs = outer.map(pv); }
	const umin = Math.min(...us), umax = Math.max(...us), vmin = Math.min(...vs), vmax = Math.max(...vs), uc = (umin + umax) / 2, vc = (vmin + vmax) / 2, L = (umax - umin) / 2, W = Math.max(0.1, (vmax - vmin) / 2);
	const kind = shape === "flat" ? "flat" : /^(skillion|lean_to)$/.test(shape) ? "skillion" : /^(gabled|round|saltbox|gambrel|crosspitched|double_saltbox)$/.test(shape) ? "gabled"
		: /hip|mansard/.test(shape) ? "hipped" : /^(pyramidal|cone)$/.test(shape) ? "pyramidal" : /^(dome|onion)$/.test(shape) ? "dome" : "flat";
	let rh = p.roof_height == null ? (kind === "flat" ? 0 : kind === "dome" ? W : kind === "pyramidal" ? W * 0.8 : Math.min(W * 0.6, 4)) : +p.roof_height || 0;
	rh = Math.max(0, Math.min(rh, top - base - 0.1)); const eave = top - rh;
	const sk = kind === "flat" || rh <= 0.05 ? "flat" : (kind === "pyramidal" || kind === "dome") && rings.length > 1 ? "flat" : kind;
	// 平面（x, y の m）。u・v で書いた式を x・y に戻す：u = ux·x + uy·y、v = −uy·x + ux·y
	const P = (au, av, c) => [au * ux - av * uy, au * uy + av * ux, c];
	let planes = null;
	if (sk === "flat") planes = [[0, 0, top]];
	else if (sk === "gabled") planes = [P(0, -rh / W, top + rh / W * vc), P(0, rh / W, top - rh / W * vc)];
	else if (sk === "hipped") { const e = Math.max(0, L - W); planes = [P(0, -rh / W, top + rh / W * vc), P(0, rh / W, top - rh / W * vc), P(-rh / W, 0, top + rh / W * (uc + e)), P(rh / W, 0, top - rh / W * (uc - e))]; }
	else if (sk === "skillion") {
		const dd = parseFloat(p.roof_direction); let dx, dy;
		if (Number.isFinite(dd)) { dx = Math.sin(dd * Math.PI / 180); dy = Math.cos(dd * Math.PI / 180); } else { dx = -uy; dy = ux; }   // 屋根が向く（下がる）向き。無ければ v の向き
		const ds = outer.map(q => q[0] * dx + q[1] * dy), dmin = Math.min(...ds), dmax = Math.max(...ds), k = rh / Math.max(0.1, dmax - dmin);
		planes = [[-k * dx, -k * dy, top + k * dmin]];
	}
	const zRoof = (x, y) => planes ? Math.max(eave, Math.min(...planes.map(q => q[0] * x + q[1] * y + q[2]))) : eave;
	// 壁：各輪の辺を平面の切り替わりで分けて、下端 base から屋根の高さまで
	for (const r of rings) for (let i = 0; i < r.length; i++) {
		const a = r[i], b = r[(i + 1) % r.length], ts = [0, 1];
		if (planes && planes.length > 1) for (let m = 0; m < planes.length; m++) for (let n = m + 1; n < planes.length; n++) {
			const f = q => (planes[m][0] - planes[n][0]) * q[0] + (planes[m][1] - planes[n][1]) * q[1] + planes[m][2] - planes[n][2], fa = f(a), fb = f(b);
			if (fa * fb < 0) ts.push(fa / (fa - fb));
		}
		ts.sort((x, y) => x - y);
		for (let k = 0; k + 1 < ts.length; k++) {
			const p0 = [a[0] + (b[0] - a[0]) * ts[k], a[1] + (b[1] - a[1]) * ts[k]], p1 = [a[0] + (b[0] - a[0]) * ts[k + 1], a[1] + (b[1] - a[1]) * ts[k + 1]];
			const z0 = planes ? zRoof(...p0) : eave, z1 = planes ? zRoof(...p1) : eave;
			tri([...p0, base], [...p1, base], [...p1, z1]); tri([...p0, base], [...p1, z1], [...p0, z0]);
		}
	}
	// 屋根
	if (planes) roofPlanes(rings, planes, tri);
	else if (sk === "pyramidal") { const cx = outer.reduce((s, q) => s + q[0], 0) / outer.length, cy = outer.reduce((s, q) => s + q[1], 0) / outer.length; for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length]; tri([...a, eave], [...b, eave], [cx, cy, top]); } }
	else if (sk === "dome") {   // 外周を中心へ縮めた輪を重ねる（onion は一度ふくらむ）
		const cx = outer.reduce((s, q) => s + q[0], 0) / outer.length, cy = outer.reduce((s, q) => s + q[1], 0) / outer.length, S = 6, onion = shape === "onion";
		const ring = s => { const t = s / S, sc = onion ? (t < 0.4 ? 1 + 0.25 * Math.sin(t / 0.4 * Math.PI / 2) : 1.25 * Math.cos((t - 0.4) / 0.6 * Math.PI / 2)) : Math.cos(t * Math.PI / 2), z = eave + rh * (onion ? t : Math.sin(t * Math.PI / 2)); return outer.map(q => [cx + (q[0] - cx) * sc, cy + (q[1] - cy) * sc, z]); };
		let prev = ring(0); for (let s = 1; s <= S; s++) { const cur = ring(s); for (let i = 0; i < outer.length; i++) { const j = (i + 1) % outer.length; tri(prev[i], prev[j], cur[j]); tri(prev[i], cur[j], cur[i]); } prev = cur; }
	}
	// 浮いた部位は底も
	if (base > 0.05) { const flat = [], holes = []; for (const r of rings) { if (flat.length) holes.push(flat.length / 2); for (const q of r) flat.push(q[0], q[1]); } const t = earcut(flat, holes); for (let k = 0; k < t.length; k += 3) tri(...[t[k], t[k + 2], t[k + 1]].map(v => [flat[2 * v], flat[2 * v + 1], base])); }
}

// ── 棟ごとにまとめて EqualTiles のメッシュへ ──
const parts = JSON.parse(fs.readFileSync(path.join(S3DB, "osm-s3db-parts.geojson"), "utf8")).features;
const outlines = JSON.parse(fs.readFileSync(path.join(S3DB, "osm-s3db-outlines.geojson"), "utf8")).features;
const byB = new Map(); for (const f of parts) { const k = f.properties.building_id; if (!byB.has(k)) byB.set(k, []); byB.get(k).push(f); }
const add = new Map(), st = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 }; let skipped = 0;
for (const [, fs_] of byB) {
	let ox = 0, oy = 0, n = 0; for (const f of fs_) for (const pg of f.geometry.coordinates) for (const q of pg[0]) { ox += q[0]; oy += q[1]; n++; } ox /= n; oy /= n;
	const kx = 111320 * Math.cos(oy * Math.PI / 180), ky = 110540, lon = [], lat = [], h = [], idx = [];
	const tri = (...ps) => { for (const q of ps) { lon.push(ox + q[0] / kx); lat.push(oy + q[1] / ky); h.push(q[2]); idx.push(idx.length); } };
	for (const f of fs_) for (const pg of f.geometry.coordinates) {
		const rings = pg.map(r => open(r).map(q => [(q[0] - ox) * kx, (q[1] - oy) * ky])).filter(r => r.length >= 3);
		if (!rings.length) continue; if (area(rings[0]) < 0) rings[0].reverse();   // 外周は左回り（面積の符号をそろえるだけ・巻きは後で外向きに直す）
		try { partMesh(rings, f.properties, tri); } catch (e) { skipped++; if (process.env.S3DB_DEBUG) console.log(f.properties.building_name, f.properties.roof_shape, e.message); }
	}
	if (!idx.length) continue;
	meshToHpxTiles({ lon: Float64Array.from(lon), lat: Float64Array.from(lat), h: Float32Array.from(h), idx: Uint32Array.from(idx) }, ORDER, EXTENT, Z_UNIT_M, add, { whole: true, stats: st });
}
console.log(`[s3db] 部位 ${parts.length}・棟 ${byB.size} → ${st.buildings} 棟・三角形 ${st.tris}（巻きを直した ${st.flipped}・つぶれ ${st.dropped}・面をまたいだ ${st.offFace}・作れなかった部位 ${skipped}）・タイル ${add.size} 枚`);

// ── 外形の型抜き：外形が掛かるタイル → そのタイルの PLATEAU の棟のうち代表点が外形に入るものを外す ──
const inRing = (x, y, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
const inPoly = (x, y, g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates).some(pg => inRing(x, y, pg[0]) && !pg.slice(1).some(r => inRing(x, y, r)));
const cut = new Map(), f0 = { face: 0, x: 0, y: 0 };
for (const o of outlines) {
	const cs = (o.geometry.type === "Polygon" ? [o.geometry.coordinates] : o.geometry.coordinates).flatMap(pg => pg[0]);
	let w = 180, s = 90, e = -180, nn = -90; for (const q of cs) { w = Math.min(w, q[0]); e = Math.max(e, q[0]); s = Math.min(s, q[1]); nn = Math.max(nn, q[1]); }
	const pad = 0.004;   // 代表点が外形の中でも、棟の重心の属すタイルは外形の外のこともある＝周りのタイルも見る（N12 ≒ 1.5 km）
	for (let x = w - pad; x <= e + pad; x += 0.002) for (let y = s - pad; y <= nn + pad; y += 0.002) { lonLatToXYF(x, y, f0); const k = nestOf(ORDER, f0.face, Math.min(N - 1, Math.floor(f0.x * N)), Math.min(N - 1, Math.floor(f0.y * N))); if (!cut.has(k)) cut.set(k, []); if (!cut.get(k).includes(o)) cut.get(k).push(o); }
}
fs.rmSync(OUT, { recursive: true, force: true });
const list = new Set(ix.tiles); let removed = 0, changed = 0;
for (const rel of ix.tiles) { const d = path.join(OUT, rel); fs.mkdirSync(path.dirname(d), { recursive: true }); fs.linkSync(path.join(PL, rel), d); }
const face = npix => Math.floor(npix / 4 ** ORDER);
for (const npix of new Set([...cut.keys(), ...add.keys()])) {
	const rel = hpxPath(ORDER, npix, "mlt"), src = path.join(PL, rel), byLayer = new Map();
	if (fs.existsSync(src)) for (const [ln, L] of Object.entries(decodeMLT(new Uint8Array(fs.readFileSync(src))))) { if (!L?.features) continue; byLayer.set(ln, L.features.map(ft => ({ xy: ft.geom.coords, z: ft.geom.mesh.z, tris: ft.geom.mesh.tris }))); }
	const os = cut.get(npix);
	if (os && byLayer.has(LAYER)) {
		const { face: fc, ix: ix_, iy: iy_ } = cellOf(ORDER, npix);
		const keep = byLayer.get(LAYER).filter(m => {
			let sx = 0, sy = 0; const nv = m.z.length; for (let i = 0; i < nv; i++) { sx += m.xy[2 * i]; sy += m.xy[2 * i + 1]; }
			const ll = xyfToLonLat(fc, (ix_ + sx / nv / EXTENT) / N, (iy_ + sy / nv / EXTENT) / N);
			const hit = os.some(o => inPoly(ll[0], ll[1], o.geometry)); if (hit) removed++; return !hit;
		});
		byLayer.set(LAYER, keep);
	}
	if (add.has(npix)) byLayer.set(LAYER, [...(byLayer.get(LAYER) ?? []), ...add.get(npix)]);
	const enc = [...byLayer].filter(([, ms]) => ms.length).sort(([a], [b]) => a < b ? -1 : 1).map(([ln, ms]) => encodeMltMeshLayer(ln, EXTENT, ms));
	const out = path.join(OUT, rel); fs.rmSync(out, { force: true });   // ハードリンクを切ってから書く（元を書き換えない）
	if (!enc.length) { list.delete(rel); continue; }
	const u8 = new Uint8Array(enc.reduce((s, e) => s + e.length, 0)); enc.reduce((o, e) => (u8.set(e, o), o + e.length), 0);
	fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, u8); list.add(rel); changed++;
}
const ix2 = { ...ix, made: new Date().toISOString(), source: ix.source + "・OSM の building:part（Simple 3D Buildings）で見栄えのいい " + st.buildings + " 棟を入れ替え", attribution: ix.attribution + "・© OpenStreetMap contributors（ODbL）", tiles: [...list].sort() };
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(ix2));
console.log(`[s3db] PLATEAU の棟を外した ${removed}・書き換えたタイル ${changed} 枚 → ${OUT}`);
