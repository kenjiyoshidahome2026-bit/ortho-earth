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
//      manifest に cut（OSM_CUT_VER）を刻む＝ブラウザの IDB の古い焼きを捨てる印（meshworker の BLD_CUT_VER と揃える）。
// 入力＝OSM の三角形（packages/ortho-core/scripts/lod2/s3db-world.mjs の出口 tri-*.geojsonl・properties.id＝棟）。
//   --override＝同じ形の手で足した棟（新横浜プリンス＝s3db-extra）：その足元に代表点が入る入力の棟を捨てて、こちらを立てる。
//   node apps/japan-map/scripts/s3db-plq.mjs --tri=<a.geojsonl,…> [--override=<b.geojsonl>] --out=<dir> [--wards=13101,13103,14109] [--src=<R2 の plateau/ の URL>] [--cell=0.1]
//   出口：<out>/plateau/v5/<slug>/[ell/]{manifest.json,b*.plq}（R2 の GIS/plateau/ と同じ並び）・<out>/plateau-sets.osm.json（台帳に足すセット）・<out>/s3db-plq.json（数）
//   --wards＝試し焼き（その区の bbox に代表点がある OSM の棟だけ・重なる PLATEAU は全部のセットから探す）
import { readFileSync, writeFileSync, mkdirSync, existsSync, createReadStream } from "node:fs";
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
export const OSM_CUT_VER = 1;   // ＝meshworker の BLD_CUT_VER（建物の IDB の焼きに刻む・上げると全部の区の IDB が捨てられる）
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
async function getBytes(rel) {
	const f = join(cache, rel); if (existsSync(f)) return readFileSync(f);
	for (let a = 0; a < 5; a++) {
		try { const r = await fetch(SRC + rel); if (r.status === 404) return null; if (r.ok) { let b = Buffer.from(await r.arrayBuffer()); if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, b); return b; } } catch {}
		await new Promise(z => setTimeout(z, 2000 * (a + 1)));
	}
	throw new Error("fetch " + SRC + rel);
}
// 焼きの 1 バッチの棟（頂点の位置でつないだ連結成分）：{ root（三角形ごと）, comps: Map(root → { nt, lon, lat }) }
function compsOf(mesh, ell) {
	const { pos, idx, origin } = mesh, nv = pos.length / 3, q = 0.05 / (ell ? 6378137 : 6371000);
	const par = new Int32Array(nv).map((_, i) => i), find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
	const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
	const first = new Map();
	for (let i = 0; i < nv; i++) { const k = `${Math.round(pos[i * 3] / q)},${Math.round(pos[i * 3 + 1] / q)},${Math.round(pos[i * 3 + 2] / q)}`; const f = first.get(k); if (f === undefined) first.set(k, i); else uni(f, i); }
	for (let t = 0; t < idx.length; t += 3) { uni(idx[t], idx[t + 1]); uni(idx[t], idx[t + 2]); }
	const acc = new Map();
	for (let i = 0; i < nv; i++) { const r = find(i); let a = acc.get(r); if (!a) acc.set(r, a = { nt: 0, sx: 0, sy: 0, sz: 0, n: 0 }); a.sx += pos[i * 3] + origin[0]; a.sy += pos[i * 3 + 1] + origin[1]; a.sz += pos[i * 3 + 2] + origin[2]; a.n++; }
	const triRoot = new Int32Array(idx.length / 3);
	for (let t = 0; t < triRoot.length; t++) { const r = find(idx[t * 3]); triRoot[t] = r; acc.get(r).nt++; }
	const comps = new Map();
	for (const [r, a] of acc) { const x = a.sx / a.n, y = a.sy / a.n, z = a.sz / a.n, h = Math.hypot(x, z), lon = Math.atan2(z, x) * R2D;
		const lat = (ell ? Math.atan(Math.tan(Math.atan2(y, h)) / ELL_RAX) : Math.atan2(y, h)) * R2D;   // 楕円体の焼き＝β 単位球（y＝RAX·sinφ/w）→ 測地緯度
		comps.set(r, { nt: a.nt, lon, lat }); }
	return { triRoot, comps };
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
const hitOsm = footIndex(osm), mine = new Map();   // OSM の棟 → [{ set, batch, root, nt }]
const manifests = new Map();   // base → { sph, ell }
for (const s of touch) {
	const dS = bakeDir(s.base, DECODE_VER, false), dE = bakeDir(s.base, DECODE_VER, true);
	const mS = await getBytes(dS + "manifest.json"), mE = await getBytes(dE + "manifest.json");
	if (!mS) { console.warn(`  ${s.name}: 焼きが無い（生経路の区）＝競わない`); continue; }
	const man = { sph: JSON.parse(mS), ell: mE ? JSON.parse(mE) : null }; manifests.set(s.base, man);
	for (const b of man.sph.batches) {
		if (b.bbox && (b.bbox[0] > oxy[2] || b.bbox[2] < oxy[0] || b.bbox[1] > oxy[3] || b.bbox[3] < oxy[1])) continue;
		const mesh = unpackPLQ(await getBytes(dS + b.f)); if (!mesh) continue;
		const { comps } = compsOf(mesh, false);
		for (const [r, c] of comps) for (const o of hitOsm(c.lon, c.lat)) { let L = mine.get(o); if (!L) mine.set(o, L = []); L.push({ base: s.base, f: b.f, r, nt: c.nt }); }
	}
	log(`  ${s.name}: 読んだ`);
}
const winners = [], keepOsm = []; let nWin = 0, nLose = 0, nFree = 0, nDropPlateau = 0;
for (const o of osm) {
	const L = mine.get(o);
	if (!L) { keepOsm.push(o); nFree++; continue; }
	const sum = L.reduce((a, q) => a + q.nt, 0);
	if (o.nt > sum) { keepOsm.push(o); winners.push(o); nWin++; nDropPlateau += L.length; } else nLose++;
}
log(`OSM：勝った ${nWin}・負けた ${nLose}・重なる PLATEAU 無し ${nFree}（外す PLATEAU の棟 ${nDropPlateau}）`);

// ═══ 3. PLATEAU の焼きから勝った OSM の足元の棟を落とす（球・楕円体とも・その焼きの座標で代表点を出し直す）═══
const hitWin = footIndex(winners), outSets = [];
let nBatchW = 0;
for (const [base, man] of manifests) {
	let changed = false;
	for (const ell of [false, true]) {
		const m = ell ? man.ell : man.sph; if (!m) continue;
		const dir = bakeDir(base, DECODE_VER, ell), od = join(OUT, "plateau", dir); const nb = [];
		for (const b of m.batches) {
			if (b.bbox && (b.bbox[0] > oxy[2] || b.bbox[2] < oxy[0] || b.bbox[1] > oxy[3] || b.bbox[3] < oxy[1])) { nb.push(b); continue; }
			const mesh = unpackPLQ(await getBytes(dir + b.f)); if (!mesh) { nb.push(b); continue; }
			const { triRoot, comps } = compsOf(mesh, ell), drop = new Set();
			for (const [r, c] of comps) if (hitWin(c.lon, c.lat).length) drop.add(r);
			if (!drop.size) { nb.push(b); continue; }
			const dropTri = new Uint8Array(triRoot.length); for (let t = 0; t < triRoot.length; t++) if (drop.has(triRoot[t])) dropTri[t] = 1;
			const cut = dropTris(mesh, dropTri); mkdirSync(od, { recursive: true }); changed = true; nBatchW++;
			if (!cut) { (m.empty ||= []).push(...b.t); continue; }   // バッチが丸ごと空＝その葉は「描く物が無い」（生経路で拾い直さない）
			const u8 = packPLQ(cut); writeFileSync(join(od, b.f), u8);
			nb.push({ ...b, tris: cut.idx.length / 3, bytes: u8.length });
		}
		m.batches = nb;
	}
	if (!changed) continue;
	for (const ell of [false, true]) { const m = ell ? man.ell : man.sph; if (!m) continue; m.cut = OSM_CUT_VER; m.ts = Date.now(); writeFileSync(join(OUT, "plateau", bakeDir(base, DECODE_VER, ell), "manifest.json"), JSON.stringify(m)); }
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
	osmSets.push({ name, base, bbox, osm: 1 });
}
setDecodeEnv({ ell: false });
osmSets.sort((a, b) => a.base < b.base ? -1 : 1);
writeFileSync(join(OUT, "plateau-sets.osm.json"), JSON.stringify(osmSets, null, 0).replace(/\},\{/g, "},\n{") + "\n");
const stats = { osm: osm.length, override: nOver, replaced: nReplaced, win: nWin, lose: nLose, free: nFree, dropPlateau: nDropPlateau, plateauSets: outSets.length, plateauBatches: nBatchW, osmSets: osmSets.length, osmTris: nOsmTris, osmBytes };
writeFileSync(join(OUT, "s3db-plq.json"), JSON.stringify({ ...stats, wards: WARDS, rewritten: outSets }, null, 1));
log(`済み：${JSON.stringify(stats)}`);
