#!/usr/bin/env node
// V2（PLQ）に OSM の 3D 建物（Simple 3D Buildings＝building:part）を入れる（2026-12-14 Kenji「PLQ にも OSM 由来の 3D と新横浜プリンスホテルを入れましょう」）。
// 範囲は新版（EqualTiles・2026-12-13）と同じ決まり（Kenji のカード「新版と同じ：全部＋三角形の多い方」）：
//   OSM の棟ごとに、その足元（三角形を真上から見た形）に代表点（頂点の平均）が入る PLATEAU の棟を集め、三角形の数の合計と比べる。
//   OSM の方が多い＝勝ち：その PLATEAU の棟を外して OSM を立てる。PLATEAU の方が多い（同数を含む）＝OSM を捨てる。重なる棟が無い＝OSM を立てる。
//   （packages/ortho-core/scripts/merge-lod2-buildings.mjs の --compete と同じ決め。PLATEAU の LOD1 の区も競う＝角柱は三角形が少ないので OSM が勝つ）
// 入れ方（plq-s3db-plan.md の (b)）：
//   ① OSM の 3D は別のセット（焼きだけ＝元の 3D Tiles を持たない）。0.1° の升ごとに 1 セット（寄った所だけ読む）。base は擬似 URL（読まれない）。
//      棟の部位は地物キーで一体＝棟ごとに足元（z=0）へ接地（浮いた部位＝新横浜プリンスの頭が地面に落ちない）。
//   ② 重なる PLATEAU の棟は、配信から焼き直さず、R2 の今の PLQ を読んで三角形を落として詰め直す（落とした棟のあるバッチだけ書き直す）。
//      台帳（--write-catalog）のそのセットに cut（OSM_CUT_VER）を書く＝ブラウザの IDB の古い焼きを、その区だけ捨てる印（manifest にも同じ値を残す）。
// 入力＝OSM の三角形（packages/ortho-core/scripts/lod2/s3db-world.mjs の出口 tri-*.geojsonl・properties.id＝棟）。
//   --override＝同じ形の手で足した棟（新横浜プリンス＝s3db-extra）：その足元に代表点が入る入力の棟を捨てて、こちらを立てる。
//   node apps/japan-map/scripts/s3db-plq.mjs --tri=<a.geojsonl,…> [--override=<b.geojsonl>] --out=<dir> [--wards=13101,13103,14109] [--src=<R2 の plateau/ の URL>] [--cell=0.1]
//   出口：<out>/plateau/v5/<slug>/[ell/]{manifest.json,b*.plq}（R2 の GIS/plateau/ と同じ並び）・<out>/plateau-sets.osm.json（台帳に足すセット）・<out>/s3db-plq.json（数）
//   --write-catalog＝実行時の台帳（--catalog・既定 packages/jp/assets/plateau-sets.json）に OSM のセットを入れ替えて足し、書き直した区に cut を書く（写しの public/plateau-sets.json は cut だけ・--wards の時は書かない）
//   --wards＝試し焼き（その区の bbox に代表点がある OSM の棟だけ・重なる PLATEAU は全部のセットから探す）
import { readFileSync, writeFileSync, mkdirSync, existsSync, createReadStream, realpathSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";
import zlib from "node:zlib";
import { finishMesh, setDecodeEnv, DECODE_VER } from "@ortho-earth/globe/meshdecode.js";
import { packPLQ, unpackPLQ, bakeDir, PLQ_VER } from "@ortho-earth/globe/meshq.js";

const APP = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = (k, d = null) => { const a = process.argv.find(s => s.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const TRI = (arg("tri") || "").split(",").filter(Boolean), OVERRIDE = arg("override"), OUT = arg("out"), CELL = +arg("cell", 0.1);
const SRC = arg("src", "https://api.ortho-earth.com/bucket/GIS/plateau/"), WARDS = arg("wards") ? arg("wards").split(",") : null;
const CATALOG = arg("catalog", join(APP, "../../packages/jp/assets/plateau-sets.json"));
const BATCH_TRIS = +arg("batch-tris", 60000);
export const OSM_CUT_VER = 1;
export const OSM_SET_VER = 2;   // OSM のセットの台帳の cut（中身を変えたら上げる＝IDB の古い OSM のセットを捨てる）。2＝覆われた棟を出さない（2026-12-14）
const COVER_LOSE = 0.3;   // 重なる三角形の中心は無いが、足元のこの割合以上が PLATEAU に覆われる棟＝PLATEAU の大きな面（塔の屋根・床）の中＝OSM を出さない   // 書き直した区の台帳の cut（meshworker が IDB の焼きと比べる＝外した区だけ取り直す）。焼き直すたびに上げる
const OSM_BASE = "https://ortho-earth.com/osm-s3db/jp/";   // OSM のセットの擬似 base（読まれない・bakeSlug で置き場の名前になる）
if (!TRI.length || !OUT) { console.error("使い方：--tri=<s3db-world の tri-*.geojsonl,…> --out=<dir> [--override=<geojsonl>] [--wards=13101,…]"); process.exit(2); }
const R2D = 180 / Math.PI, D2R = Math.PI / 180, ELL_RAX = 1 - 1 / 298.257223563;
const t0 = Date.now(), log = s => console.log(`[s3db-plq] ${s}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);

// ── OSM の棟：{ id, c: Float64Array（lon,lat,z ×3／三角形）, nt, cx, cy, bb } ──
async function readTri(file, pre) {
	const out = []; let cur = null, buf = [];
	const flush = () => { if (!cur) return; const c = Float64Array.from(buf); let sx = 0, sy = 0, x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; const nv = c.length / 3;
		for (let i = 0; i < c.length; i += 3) { sx += c[i]; sy += c[i + 1]; if (c[i] < x0) x0 = c[i]; if (c[i] > x1) x1 = c[i]; if (c[i + 1] < y0) y0 = c[i + 1]; if (c[i + 1] > y1) y1 = c[i + 1]; }
		out.push({ id: pre + cur, c, nt: nv / 3, cx: sx / nv, cy: sy / nv, bb: [x0, y0, x1, y1] }); buf = []; };
	for await (const l of readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
		if (!l) continue; const f = JSON.parse(l), id = f.properties.id, r = f.geometry.coordinates[0];
		if (id !== cur) { flush(); cur = id; }
		for (let k = 0; k < 3; k++) buf.push(r[k][0], r[k][1], r[k][2] ?? 0);
	}
	flush(); return out;
}
// 足元に点が入るか（三角形を真上から見た形・壁の縦の三角形は面積 0＝当たらない）
function inFoot(b, x, y) {
	if (x < b.bb[0] || x > b.bb[2] || y < b.bb[1] || y > b.bb[3]) return false;
	const c = b.c;
	for (let i = 0; i < c.length; i += 9) {
		const ax = c[i], ay = c[i + 1], bx = c[i + 3], by = c[i + 4], cx = c[i + 6], cy = c[i + 7];
		const d = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax); if (Math.abs(d) < 1e-18) continue;
		const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / d, v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / d;
		if (u >= 0 && v >= 0 && u + v <= 1) return true;
	}
	return false;
}
// 足元の縁から TOL m 以内（壁の三角形＝真上から見ると線＝中心が縁に乗る）
const TOL = 0.3;
function nearFoot(b, x, y) {
	const tx = TOL / (111320 * Math.cos(y * Math.PI / 180)), ty = TOL / 110540;
	if (x < b.bb[0] - tx || x > b.bb[2] + tx || y < b.bb[1] - ty || y > b.bb[3] + ty) return false;
	if (inFoot(b, x, y)) return true;
	const c = b.c, kx = 1 / tx, ky = 1 / ty;   // 許容を 1 とする座標で、線分までの距離
	for (let i = 0; i < c.length; i += 9) {
		const ax = c[i], ay = c[i + 1], bx = c[i + 3], by = c[i + 4], cx = c[i + 6], cy = c[i + 7];
		if ((bx - ax) * (cy - ay) - (by - ay) * (cx - ax) === 0 && ax === bx && ay === by && ax === cx && ay === cy) continue;
		for (const [p, q, r, w] of [[ax, ay, bx, by], [bx, by, cx, cy], [cx, cy, ax, ay]]) {
			const dx = (r - p) * kx, dy = (w - q) * ky, l2 = dx * dx + dy * dy, px = (x - p) * kx, py = (y - q) * ky;
			const t = l2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / l2)) : 0, ex = px - t * dx, ey = py - t * dy;
			if (ex * ex + ey * ey <= 1) return true;
		}
	}
	return false;
}
// 焼きの 1 バッチの三角形ごとに、その中心が足元に入る（壁＝縁から TOL 以内の）OSM の棟の番号（-1＝無し）
function matchTris(mesh, ell, grid) {
	const { pos, idx, origin } = mesh, nv = pos.length / 3, ll = new Float64Array(nv * 2);
	for (let v = 0; v < nv; v++) { const x = pos[v * 3] + origin[0], y = pos[v * 3 + 1] + origin[1], z = pos[v * 3 + 2] + origin[2], h = Math.hypot(x, z);
		ll[v * 2] = Math.atan2(z, x) * R2D; ll[v * 2 + 1] = (ell ? Math.atan(Math.tan(Math.atan2(y, h)) / ELL_RAX) : Math.atan2(y, h)) * R2D; }
	const nt = idx.length / 3, hit = new Int32Array(nt).fill(-1);
	for (let t = 0; t < nt; t++) {
		const a = idx[t * 3] * 2, b = idx[t * 3 + 1] * 2, c = idx[t * 3 + 2] * 2;
		const x = (ll[a] + ll[b] + ll[c]) / 3, y = (ll[a + 1] + ll[b + 1] + ll[c + 1]) / 3;
		const L = grid.at(x, y); if (!L) continue;
		const flat = Math.abs((ll[b] - ll[a]) * (ll[c + 1] - ll[a + 1]) - (ll[b + 1] - ll[a + 1]) * (ll[c] - ll[a])) > 1e-14;   // 真上から見て面積がある（屋根・床）
		for (const o of L) if (flat ? inFoot(o, x, y) : nearFoot(o, x, y)) { hit[t] = o.n; break; }
	}
	return hit;
}
function footGrid(list) {   // 0.002° の升 → 箱がかかる棟（許容の分だけ広げる）
	const G = 0.002, m = new Map(), key = (i, j) => i * 1e6 + j, e = 0.00001;
	for (const b of list) for (let i = Math.floor((b.bb[0] - e) / G); i <= Math.floor((b.bb[2] + e) / G); i++) for (let j = Math.floor((b.bb[1] - e) / G); j <= Math.floor((b.bb[3] + e) / G); j++) { const k = key(i, j); let L = m.get(k); if (!L) m.set(k, L = []); L.push(b); }
	return { at: (x, y) => m.get(key(Math.floor(x / G), Math.floor(y / G))) };
}
// 棟の箱の升の索引（0.002°）
function footIndex(list) {
	const G = 0.002, m = new Map(), key = (i, j) => i * 1e6 + j;
	for (const b of list) for (let i = Math.floor(b.bb[0] / G); i <= Math.floor(b.bb[2] / G); i++) for (let j = Math.floor(b.bb[1] / G); j <= Math.floor(b.bb[3] / G); j++) { const k = key(i, j); let L = m.get(k); if (!L) m.set(k, L = []); L.push(b); }
	return (x, y) => (m.get(key(Math.floor(x / G), Math.floor(y / G))) || []).filter(b => inFoot(b, x, y));
}

// ── PLATEAU の台帳と焼き ──
const sets = JSON.parse(readFileSync(CATALOG, "utf8"));
const bldSets = sets.filter(s => !s.noMask && /-bldg-/.test(s.base));
const wardBoxes = WARDS ? bldSets.filter(s => WARDS.some(w => s.base.includes(`/${w}-bldg-`))).map(s => s.bbox) : null;
if (WARDS && !wardBoxes.length) { console.error("--wards の区が台帳に無い"); process.exit(2); }
const cache = join(OUT, "src-cache");
async function getBytes(rel, keep = true) {
	const f = join(cache, rel); if (existsSync(f)) return readFileSync(f);
	for (let a = 0; a < 5; a++) {
		try { const r = await fetch(SRC + rel); if (r.status === 404) return null; if (r.ok) { let b = Buffer.from(await r.arrayBuffer()); if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b); if (keep) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, b); } return b; } } catch {}
		await new Promise(z => setTimeout(z, 2000 * (a + 1)));
	}
	throw new Error("fetch " + SRC + rel);
}
// 落とす棟の三角形を抜いて詰め直す（並び＝LOD の順を保つ・lodCounts は前から数え直す・maskCells はそのまま＝OSM が立つ所の基図は伏せたまま）
function dropTris(mesh, dropTri) {
	const nt = mesh.idx.length / 3, keepIdx = []; const lc = mesh.lodCounts || [mesh.idx.length], newLc = lc.map(() => 0);
	for (let t = 0; t < nt; t++) { if (dropTri[t]) continue; keepIdx.push(mesh.idx[t * 3], mesh.idx[t * 3 + 1], mesh.idx[t * 3 + 2]); for (let k = 0; k < lc.length; k++) if (t * 3 < lc[k]) newLc[k] += 3; }
	if (!keepIdx.length) return null;
	const remap = new Int32Array(mesh.pos.length / 3).fill(-1); let nv = 0; for (const v of keepIdx) if (remap[v] < 0) remap[v] = nv++;
	const pos = new Float32Array(nv * 3), nrm = new Int8Array(nv * 4);
	for (let v = 0; v < remap.length; v++) { const d = remap[v]; if (d < 0) continue; pos.set(mesh.pos.subarray(v * 3, v * 3 + 3), d * 3); nrm.set(mesh.nrm.subarray(v * 4, v * 4 + 4), d * 4); }
	return { ...mesh, pos, nrm, idx: Uint32Array.from(keepIdx, v => remap[v]), lodCounts: newLc };
}

// ═══ 1. OSM の棟を読む ═══
let osm = []; for (let i = 0; i < TRI.length; i++) for (const b of await readTri(TRI[i], `t${i}:`)) osm.push(b);
log(`OSM の棟 ${osm.length}`);
if (wardBoxes) { osm = osm.filter(b => wardBoxes.some(w => b.cx >= w[0] && b.cx <= w[2] && b.cy >= w[1] && b.cy <= w[3])); log(`試し焼きの区（${WARDS.join(",")}）に代表点がある棟 ${osm.length}`); }
let nOver = 0, nReplaced = 0;
if (OVERRIDE) {
	const ov = await readTri(OVERRIDE, "ov:"); nOver = ov.length; const hit = footIndex(ov);
	const before = osm.length; osm = osm.filter(b => !hit(b.cx, b.cy).length); nReplaced = before - osm.length;
	for (const b of ov) osm.push(b); log(`手で足した棟 ${ov.length}（入力の棟 ${nReplaced} を置き換え）`);
}
// ═══ 2. 重なる PLATEAU の棟と競う（球の焼きで決める）═══
const oxy = [Infinity, Infinity, -Infinity, -Infinity]; for (const b of osm) { oxy[0] = Math.min(oxy[0], b.bb[0]); oxy[1] = Math.min(oxy[1], b.bb[1]); oxy[2] = Math.max(oxy[2], b.bb[2]); oxy[3] = Math.max(oxy[3], b.bb[3]); }
const touch = bldSets.filter(s => !(s.bbox[0] > oxy[2] || s.bbox[2] < oxy[0] || s.bbox[1] > oxy[3] || s.bbox[3] < oxy[1]));
log(`OSM の範囲に掛かる PLATEAU の建物のセット ${touch.length}`);
// 2026-12-14：V2 の焼き（PLQ）は棟の番号（gml_id）を持たない＝頂点のつながりで棟を作ると、壁・角を接する家どうしが 1 つの塊になり
// （和歌山の家並み＝31×42 m）、塊の代表点が OSM の足元の外に落ちて重なりを見落とした（全国で 3.2 万棟が二重の疑い）。
// ＝三角形で決める：OSM の棟ごとに、中心が足元に入る（壁は縁から TOL 以内の）PLATEAU の三角形を数え、OSM の三角形の数と比べる。
// OSM の勝ち＝その三角形だけを外す（家並みの塊でも重なった家だけ）。新版の決め（棟の三角形の数で比べる）を三角形の単位に移したもの。
const grid = footGrid(osm); osm.forEach((o, n) => { o.n = n; o.np = 0; o.sets = null; });
const cand = new Set();   // OSM の足元に三角形が入ったバッチ（"base|f"）＝3. で読み直すのはここだけ
const CONC = +arg("conc", 8);
async function prefetch(rels) { let i = 0; await Promise.all(Array.from({ length: CONC }, async () => { while (i < rels.length) { const r = rels[i++]; await getBytes(r); } })); }
// 二重の疑いの検分：OSM の棟の足元に約 2 m 間隔の標本点（最大 20×20）を打ち、PLATEAU の三角形（真上から見た形）に覆われた割合を数える
for (const o of osm) {
	const [x0, y0, x1, y1] = o.bb, st = Math.max(0.00002, (x1 - x0) / 20, (y1 - y0) / 20), pts = [];
	for (let x = x0 + st / 2; x < x1; x += st) for (let y = y0 + st / 2; y < y1; y += st) if (inFoot(o, x, y)) pts.push(x, y);
	if (!pts.length) pts.push(o.cx, o.cy);
	o.pts = Float64Array.from(pts); o.cov = new Uint8Array(pts.length / 2);
}
const osmGrid = (() => { const G = 0.002, m = new Map(); for (const o of osm) for (let i = Math.floor(o.bb[0] / G); i <= Math.floor(o.bb[2] / G); i++) for (let j = Math.floor(o.bb[1] / G); j <= Math.floor(o.bb[3] / G); j++) { const k = i * 1e6 + j; let L = m.get(k); if (!L) m.set(k, L = []); L.push(o); } return { G, m }; })();
function coverSamples(mesh, bbox) {   // 球の焼きの三角形を経緯度に戻して、足元の標本点を塗る
	const os = new Set(); const { G, m } = osmGrid;
	for (let i = Math.floor(bbox[0] / G); i <= Math.floor(bbox[2] / G); i++) for (let j = Math.floor(bbox[1] / G); j <= Math.floor(bbox[3] / G); j++) for (const o of m.get(i * 1e6 + j) || []) os.add(o);
	if (!os.size) return;
	const { pos, idx, origin } = mesh, nv = pos.length / 3, ll = new Float64Array(nv * 2);
	for (let v = 0; v < nv; v++) { const x = pos[v * 3] + origin[0], y = pos[v * 3 + 1] + origin[1], z = pos[v * 3 + 2] + origin[2]; ll[v * 2] = Math.atan2(z, x) * R2D; ll[v * 2 + 1] = Math.atan2(y, Math.hypot(x, z)) * R2D; }
	const TG = 0.0002, tg = new Map();
	for (let t = 0; t < idx.length; t += 3) { const a = idx[t] * 2, b = idx[t + 1] * 2, c = idx[t + 2] * 2;
		const d = (ll[b] - ll[a]) * (ll[c + 1] - ll[a + 1]) - (ll[b + 1] - ll[a + 1]) * (ll[c] - ll[a]); if (Math.abs(d) < 1e-16) continue;
		const lx = Math.min(ll[a], ll[b], ll[c]), hx = Math.max(ll[a], ll[b], ll[c]), ly = Math.min(ll[a + 1], ll[b + 1], ll[c + 1]), hy = Math.max(ll[a + 1], ll[b + 1], ll[c + 1]);
		for (let i = Math.floor(lx / TG); i <= Math.floor(hx / TG); i++) for (let j = Math.floor(ly / TG); j <= Math.floor(hy / TG); j++) { const k = i * 1e7 + j; let L = tg.get(k); if (!L) tg.set(k, L = []); L.push(t); } }
	for (const o of os) for (let s = 0; s < o.cov.length; s++) {
		if (o.cov[s]) continue; const x = o.pts[s * 2], y = o.pts[s * 2 + 1];
		for (const t of tg.get(Math.floor(x / TG) * 1e7 + Math.floor(y / TG)) || []) { const a = idx[t] * 2, b = idx[t + 1] * 2, c = idx[t + 2] * 2;
			const d = (ll[b] - ll[a]) * (ll[c + 1] - ll[a + 1]) - (ll[b + 1] - ll[a + 1]) * (ll[c] - ll[a]);
			const u = ((x - ll[a]) * (ll[c + 1] - ll[a + 1]) - (y - ll[a + 1]) * (ll[c] - ll[a])) / d, w = ((ll[b] - ll[a]) * (y - ll[a + 1]) - (ll[b + 1] - ll[a + 1]) * (x - ll[a])) / d;
			if (u >= 0 && w >= 0 && u + w <= 1) { o.cov[s] = 1; break; } }
	}
}
const manifests = new Map();   // base → { sph, ell }
for (const s of touch) {
	const dS = bakeDir(s.base, DECODE_VER, false), dE = bakeDir(s.base, DECODE_VER, true);
	const mS = await getBytes(dS + "manifest.json"), mE = await getBytes(dE + "manifest.json");
	if (!mS) { console.warn(`  ${s.name}: 焼きが無い（生経路の区）＝競わない`); continue; }
	const man = { sph: JSON.parse(mS), ell: mE ? JSON.parse(mE) : null }; manifests.set(s.base, man);
	const need = man.sph.batches.filter(b => !(b.bbox && (b.bbox[0] > oxy[2] || b.bbox[2] < oxy[0] || b.bbox[1] > oxy[3] || b.bbox[3] < oxy[1])));
	await prefetch(need.map(b => dS + b.f));
	for (const b of need) {
		const mesh = unpackPLQ(await getBytes(dS + b.f)); if (!mesh) continue;
		const hit = matchTris(mesh, false, grid); let any = false;
		for (let t = 0; t < hit.length; t++) { if (hit[t] < 0) continue; const o = osm[hit[t]]; o.np++; (o.sets ||= new Set()).add(s.name); any = true; }
		if (any) cand.add(s.base + "|" + b.f);
		coverSamples(mesh, b.bbox || oxy);
	}
	log(`  ${s.name}: 読んだ`);
}
const winners = [], keepOsm = [], suspects = []; let nWin = 0, nLose = 0, nFree = 0, nDropPlateau = 0, nCovered = 0;
const byWard = new Map(), wardOf = o => { if (o.sets) return [...o.sets][0]; const s = bldSets.find(w => o.cx >= w.bbox[0] && o.cx <= w.bbox[2] && o.cy >= w.bbox[1] && o.cy <= w.bbox[3]); return s ? s.name + "（bbox）" : "PLATEAU 無し"; };
const wst = n => { let w = byWard.get(n); if (!w) byWard.set(n, w = { win: 0, lose: 0, free: 0, dropTris: 0, suspect: 0 }); return w; };
for (const o of osm) {
	const w = wst(wardOf(o));
	// 2026-12-14（Kenji「修正してください」）：重なる三角形の中心が足元に無くても、PLATEAU の大きな三角形（塔の屋根・広い床）が足元を覆う棟がある
	// （中野の塔の部位 4×6 m・青梅の屋根の上の棟・仙台の広い床の上の小屋＝全国 360）。大きな三角形は OSM の足元の外まで広がる＝外すと PLATEAU に穴＝OSM を出さない
	if (!o.np) { let k = 0; for (const c of o.cov) k += c; const f = k / o.cov.length;
		if (f >= COVER_LOSE) { nCovered++; nLose++; w.lose++; w.covered = (w.covered || 0) + 1; suspects.push({ id: o.id, lon: +o.cx.toFixed(5), lat: +o.cy.toFixed(5), cover: +f.toFixed(2), tris: o.nt, ward: wardOf(o) }); continue; }
		keepOsm.push(o); nFree++; w.free++; continue; }
	if (o.nt > o.np) { keepOsm.push(o); winners.push(o); o.win = true; nWin++; nDropPlateau += o.np; w.win++; w.dropTris += o.np; } else { nLose++; w.lose++; }
}
suspects.sort((a, b) => b.tris - a.tris);
writeFileSync(join(OUT, "suspects.json"), JSON.stringify(suspects));
writeFileSync(join(OUT, "by-ward.json"), JSON.stringify(Object.fromEntries([...byWard].sort((a, b) => b[1].win + b[1].free - a[1].win - a[1].free)), null, 1));
log(`覆われて出さない棟（重なる三角形の中心は無いが足元の ${COVER_LOSE * 100}% 以上が PLATEAU に覆われる）${nCovered}`);
log(`OSM：勝った ${nWin}・負けた ${nLose}・重なる PLATEAU 無し ${nFree}（外す PLATEAU の三角形 ${nDropPlateau}）`);

// ═══ 3. PLATEAU の焼きから勝った OSM の足元の棟を落とす（球・楕円体とも・その焼きの座標で代表点を出し直す）═══
const winGrid = footGrid(winners), outSets = [];
let nBatchW = 0;
for (const [base, man] of manifests) {
	let changed = false;
	for (const ell of [false, true]) {
		const m = ell ? man.ell : man.sph; if (!m) continue;
		const dir = bakeDir(base, DECODE_VER, ell), od = join(OUT, "plateau", dir); const nb = [];
		const todo = m.batches.filter(b => cand.has(base + "|" + b.f)); await prefetch(todo.map(b => dir + b.f));
		for (const b of m.batches) {
			if (!cand.has(base + "|" + b.f)) { nb.push(b); continue; }   // 球で OSM の足元に三角形が入らなかったバッチ（楕円体も同じ葉の束＝同じ名前）
			const mesh = unpackPLQ(await getBytes(dir + b.f)); if (!mesh) { nb.push(b); continue; }
			const hit = matchTris(mesh, ell, winGrid), dropTri = new Uint8Array(hit.length); let nd = 0;   // 勝った棟だけの索引＝勝った足元の三角形を外す
			for (let t = 0; t < hit.length; t++) if (hit[t] >= 0) { dropTri[t] = 1; nd++; }
			if (!nd) { nb.push(b); continue; }
			const cut = dropTris(mesh, dropTri); mkdirSync(od, { recursive: true }); changed = true; nBatchW++;
			if (!cut) { (m.empty ||= []).push(...b.t); continue; }   // バッチが丸ごと空＝その葉は「描く物が無い」（生経路で拾い直さない）
			const u8 = packPLQ(cut); writeFileSync(join(od, b.f), u8);
			nb.push({ ...b, tris: cut.idx.length / 3, bytes: u8.length });
		}
	m.batches = nb;
	}
	if (!changed) continue;
	for (const ell of [false, true]) { const m = ell ? man.ell : man.sph; if (!m) continue; m.cut = OSM_CUT_VER; m.ts = Date.now(); const od = join(OUT, "plateau", bakeDir(base, DECODE_VER, ell)); mkdirSync(od, { recursive: true }); writeFileSync(join(od, "manifest.json"), JSON.stringify(m)); }
	outSets.push(base);
}
log(`PLATEAU：書き直したセット ${outSets.length}・バッチ ${nBatchW}（球＋楕円体）`);

// ═══ 4. OSM のセット（0.1° の升ごと・バッチ＝近い棟を三角形 BATCH_TRIS まで）═══
const cells = new Map();
for (const o of keepOsm) { const i = Math.floor(o.cx / CELL + 1e-9), j = Math.floor(o.cy / CELL + 1e-9), k = `${i}_${j}`; let L = cells.get(k); if (!L) cells.set(k, L = []); L.push(o); }
const fmtC = v => (v * CELL).toFixed(2);
const osmSets = []; let nOsmTris = 0, osmBytes = 0;
for (const [k, L] of cells) {
	const [i, j] = k.split("_").map(Number), cellBox = [i * CELL, j * CELL, (i + 1) * CELL, (j + 1) * CELL];
	let x0 = cellBox[0], y0 = cellBox[1], x1 = cellBox[2], y1 = cellBox[3];   // 升をまたぐ棟の分だけ広げる（被覆マスクの格子＝wardBbox）
	for (const o of L) { x0 = Math.min(x0, o.bb[0]); y0 = Math.min(y0, o.bb[1]); x1 = Math.max(x1, o.bb[2]); y1 = Math.max(y1, o.bb[3]); }
	const bbox = [x0, y0, x1, y1].map(v => +v.toFixed(7));
	const name = `OSM 3D ${fmtC(i)}_${fmtC(j)}`, base = `${OSM_BASE}${fmtC(i)}_${fmtC(j)}/`;
	// 近い順（0.005° の升の Z 順）
	const zk = o => { const a = Math.floor((o.cx - cellBox[0]) / 0.005), b = Math.floor((o.cy - cellBox[1]) / 0.005); let z = 0; for (let s = 0; s < 8; s++) z |= ((a >> s) & 1) << (2 * s) | ((b >> s) & 1) << (2 * s + 1); return z; };
	L.sort((a, b) => zk(a) - zk(b));
	const groups = []; let g = [], gt = 0; for (const o of L) { if (gt && gt + o.nt > BATCH_TRIS) { groups.push(g); g = []; gt = 0; } g.push(o); gt += o.nt; } if (g.length) groups.push(g);
	const tiles = groups.map((_, n) => `g${n}`);
	for (const ell of [false, true]) {
		setDecodeEnv({ ell });
		const m = { ver: DECODE_VER, plq: PLQ_VER, base, ward: name, brid: false, ell, wardBbox: bbox, prefix: base, tiles, batch: 1, batches: [], unbaked: [], empty: [], pack: 3, osm: 1, ts: Date.now() };
		const od = join(OUT, "plateau", bakeDir(base, DECODE_VER, ell)); mkdirSync(od, { recursive: true });
		for (let n = 0; n < groups.length; n++) {
			const G = groups[n]; let nvT = 0; for (const o of G) nvT += o.c.length / 3;
			const geo = new Float64Array(nvT * 3), nrm = new Int8Array(nvT * 4), idx = new Uint32Array(nvT), feat = new Uint32Array(nvT), fg = new Map();
			let v = 0;
			for (let q = 0; q < G.length; q++) {
				const c = G[q].c; fg.set(q + 1, 0);   // 棟の地面＝z 0（OSM の高さは足元からの m）
				for (let t = 0; t < c.length; t += 9) {
					// 面の法線（球の外向きの東・北・上の局所で出してから世界へ＝向きは FS が視線側へ揃える）
					const la = c[t + 1] * D2R, kx = 111320 * Math.cos(la), ky = 110540;
					const ax = (c[t + 3] - c[t]) * kx, ay = (c[t + 4] - c[t + 1]) * ky, az = c[t + 5] - c[t + 2], bx = (c[t + 6] - c[t]) * kx, by = (c[t + 7] - c[t + 1]) * ky, bz = c[t + 8] - c[t + 2];
					let ne = ay * bz - az * by, nn = az * bx - ax * bz, nu = ax * by - ay * bx; const l = Math.hypot(ne, nn, nu) || 1; ne /= l; nn /= l; nu /= l;
					const lo = c[t] * D2R, sl = Math.sin(lo), cl = Math.cos(lo), sp = Math.sin(la), cp = Math.cos(la);
					// 世界（x＝cosφcosλ・y＝sinφ・z＝cosφsinλ）の東 E＝(-sinλ,0,cosλ)・北 N＝(-sinφcosλ,cosφ,-sinφsinλ)・上 U＝(cosφcosλ,sinφ,cosφsinλ)
					const wx = -sl * ne - sp * cl * nn + cp * cl * nu, wy = cp * nn + sp * nu, wz = cl * ne - sp * sl * nn + cp * sl * nu;
					for (let p = 0; p < 3; p++) {
						const s = t + p * 3; geo[v * 3] = c[s] * D2R; geo[v * 3 + 1] = c[s + 1] * D2R; geo[v * 3 + 2] = c[s + 2];
						nrm[v * 4] = Math.round(wx * 127); nrm[v * 4 + 1] = Math.round(wy * 127); nrm[v * 4 + 2] = Math.round(wz * 127);
						idx[v] = v; feat[v] = q + 1; v++;
					}
				}
			}
			const mesh = finishMesh(geo, nrm, idx, 0, null, bbox, false, null, false, false, feat, fg);
			const u8 = packPLQ(mesh); writeFileSync(join(od, `b${n}.plq`), u8);
			m.batches.push({ f: `b${n}.plq`, t: [n], bbox: mesh.bbox, tris: mesh.idx.length / 3, bytes: u8.length });
			if (!ell) { nOsmTris += mesh.idx.length / 3; } osmBytes += u8.length;
		}
		writeFileSync(join(od, "manifest.json"), JSON.stringify(m));
	}
	osmSets.push({ name, base, bbox, osm: 1, cut: OSM_SET_VER });
}
setDecodeEnv({ ell: false });
osmSets.sort((a, b) => a.base < b.base ? -1 : 1);
writeFileSync(join(OUT, "plateau-sets.osm.json"), JSON.stringify(osmSets, null, 0).replace(/\},\{/g, "},\n{") + "\n");
let plateauBytes = 0; for (const base of outSets) for (const ell of [false, true]) { const m = ell ? manifests.get(base).ell : manifests.get(base).sph; if (m) for (const b of m.batches) plateauBytes += b.bytes || 0; }
if (arg("write-catalog") !== null || process.argv.includes("--write-catalog")) {
	if (WARDS) console.warn("--wards の試し焼きは台帳を書かない");
	else {
		// 実行時の台帳（packages/jp/assets）＝OSM のセットを入れ替えて足す・書き直した区に cut。別の実体の写しがあれば cut だけ
		// （OSM のセットは元の 3D Tiles を持たない＝台帳を読む焼きの道具は osm のセットを飛ばす）
		const cut = new Set(outSets), mark = list => list.filter(s => !s.osm).map(s => { const { cut: _c, ...r } = s; return cut.has(s.base) ? { ...r, cut: OSM_CUT_VER } : r; });
		writeFileSync(CATALOG, JSON.stringify(mark(sets).concat(osmSets), null, "\t"));   // 台帳の書式（タブ・末尾改行なし）のまま
		const twin = join(APP, "public/plateau-sets.json");   // 今は packages/jp/assets への symlink＝同じ物（2026-12-14 にここで OSM のセットを消した）＝実体が違う時だけ
		if (existsSync(twin) && realpathSync(twin) !== realpathSync(CATALOG)) writeFileSync(twin, JSON.stringify(mark(JSON.parse(readFileSync(twin, "utf8"))), null, "\t"));
		log(`台帳に書いた：OSM のセット ${osmSets.length}・cut の区 ${cut.size}（${CATALOG}）`);
	}
}
const stats = { plateauBytesAfter: plateauBytes, coveredLose: nCovered, osm: osm.length, override: nOver, replaced: nReplaced, win: nWin, lose: nLose, free: nFree, dropPlateauTris: nDropPlateau, plateauSets: outSets.length, plateauBatches: nBatchW, osmSets: osmSets.length, osmTris: nOsmTris, osmBytes };
writeFileSync(join(OUT, "s3db-plq.json"), JSON.stringify({ ...stats, wards: WARDS, rewritten: outSets }, null, 1));
log(`済み：${JSON.stringify(stats)}`);
