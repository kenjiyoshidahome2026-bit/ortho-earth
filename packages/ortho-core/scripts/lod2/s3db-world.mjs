#!/usr/bin/env node
// 全球の OSM の Simple 3D Buildings（building:part）→ 三角形の面の GeoJSONSeq（mesh3d-equaltiles.mjs --id=id に流す）。2026-12-13 Kenji「全部入れるです」
// 入力＝osmium export の GeoJSONSeq（building:part の面）。棟の親（building の外形）は読まない：部位どうしを「片方の重心がもう片方の箱に入る」でつないで 1 棟とみなす
//   （塔と基壇・ドームと胴＝重なる部位はつながり、壁を共有する長屋の隣家は重心が箱に入らないのでつながらない）。1 棟の箱が MAX_M を超える所ではつながない。
// 高さ（OSM の約束・日本の osm-s3db と同じ順）：height → building:levels×3 m＋roof:height → 3 m。下端：min_height → building:min_level×3 m → 0。
// 三角形は lib/s3db-mesh.mjs（日本の名建築と同じ屋根の作り）。
//   1 回目：箱と重心を集めてつなぐ → 2 回目：棟の番号ごとに部位を集めて三角形を出す（棟の番号 % SPLIT 本の出口に分ける）
//   node s3db-world.mjs --in=parts.geojsonl --out=<dir> [--split=8]   →  <dir>/tri-<k>.geojsonl
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { partMesh, area, open } from "../lib/s3db-mesh.mjs";

const arg = (k, d) => { const a = process.argv.find(s => s.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : d; };
const IN = arg("in"), OUT = arg("out"), SPLIT = +arg("split", 8), MAX_M = +arg("max-m", 600);
if (!IN || !OUT) { console.error("使い方：--in=<geojsonl> --out=<dir> [--split=8]"); process.exit(1); }
fs.mkdirSync(OUT, { recursive: true });

const num = v => { if (v == null) return null; const m = /^\s*(-?[0-9]*\.?[0-9]+)\s*(m|ft|')?/i.exec(String(v).replace(",", ".")); if (!m) return null; const x = +m[1]; return Number.isFinite(x) ? (m[2] && /ft|'/i.test(m[2]) ? x * 0.3048 : x) : null; };
const CARD = { n: 0, nne: 22.5, ne: 45, ene: 67.5, e: 90, ese: 112.5, se: 135, sse: 157.5, s: 180, ssw: 202.5, sw: 225, wsw: 247.5, w: 270, wnw: 292.5, nw: 315, nnw: 337.5 };
export function partProps(t) {
	const lv = num(t["building:levels"]), rh0 = num(t["roof:height"]), rl = num(t["roof:levels"]);
	const roof_height = rh0 ?? (rl != null ? rl * 3 : null);
	let height = num(t.height) ?? (lv != null ? lv * 3 + (roof_height ?? 0) : null), height_src = t.height ? "height" : lv != null ? "levels" : "default";
	if (!(height > 0)) { height = 3; height_src = "default"; }
	const min_height = num(t.min_height) ?? (num(t["building:min_level"]) != null ? num(t["building:min_level"]) * 3 : 0);
	const dir = t["roof:direction"], d = dir == null ? null : CARD[String(dir).trim().toLowerCase()] ?? num(dir);
	return { height, min_height, roof_shape: (t["roof:shape"] || "flat").toLowerCase(), roof_height, roof_direction: d, roof_orientation: t["roof:orientation"] ?? null, height_src };
}
const polys = g => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);
const isPart = p => p && p["building:part"] && p["building:part"] !== "no";

async function* lines(file) { for await (const l of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) { const s = l.replace(/^\x1e/, ""); if (s) yield s; } }

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
	const t0 = Date.now(), log = s => console.error(`[s3db-world] ${s}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
	// ── 1 回目：箱と重心 ──
	let bx = new Float64Array(1 << 22), n = 0;   // [minx, miny, maxx, maxy, cx, cy] × n
	const grow = () => { const b = new Float64Array(bx.length * 2); b.set(bx); bx = b; };
	for await (const s of lines(IN)) {
		const f = JSON.parse(s); if (!isPart(f.properties)) continue;
		let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, sx = 0, sy = 0, k = 0;
		for (const pg of polys(f.geometry)) for (const q of pg[0]) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; sx += q[0]; sy += q[1]; k++; }
		if (!k) continue;
		if ((n + 1) * 6 > bx.length) grow();
		bx.set([x0, y0, x1, y1, sx / k, sy / k], n * 6); n++;
	}
	log(`部位 ${n}`);
	// つなぐ：0.0005°（約 50 m）の升に箱を登録 → 各部位の重心が入る箱を探す
	const G = 0.0005, cell = new Map(), key = (i, j) => i * 1e7 + j;
	for (let i = 0; i < n; i++) { const o = i * 6; for (let a = Math.floor(bx[o] / G); a <= Math.floor(bx[o + 2] / G) && a - Math.floor(bx[o] / G) < 40; a++) for (let b = Math.floor(bx[o + 1] / G); b <= Math.floor(bx[o + 3] / G) && b - Math.floor(bx[o + 1] / G) < 40; b++) { const k = key(a, b); let L = cell.get(k); if (!L) cell.set(k, L = []); L.push(i); } }
	const par = new Int32Array(n).map((_, i) => i), find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
	const gb = new Float64Array(n * 4); for (let i = 0; i < n; i++) gb.set(bx.subarray(i * 6, i * 6 + 4), i * 4);   // 棟の箱（根に持つ）
	const mPerDeg = 111320; let joins = 0, capped = 0;
	for (let i = 0; i < n; i++) {
		const o = i * 6, cx = bx[o + 4], cy = bx[o + 5], L = cell.get(key(Math.floor(cx / G), Math.floor(cy / G))); if (!L) continue;
		for (const j of L) {
			if (j === i) continue; const p = j * 6;
			if (cx < bx[p] || cx > bx[p + 2] || cy < bx[p + 1] || cy > bx[p + 3]) continue;
			const a = find(i), b = find(j); if (a === b) continue;
			const nx0 = Math.min(gb[a * 4], gb[b * 4]), ny0 = Math.min(gb[a * 4 + 1], gb[b * 4 + 1]), nx1 = Math.max(gb[a * 4 + 2], gb[b * 4 + 2]), ny1 = Math.max(gb[a * 4 + 3], gb[b * 4 + 3]);
			if ((nx1 - nx0) * mPerDeg * Math.cos(cy * Math.PI / 180) > MAX_M || (ny1 - ny0) * mPerDeg > MAX_M) { capped++; continue; }
			par[a] = b; gb.set([nx0, ny0, nx1, ny1], b * 4); joins++;
		}
	}
	cell.clear();
	let groups = 0; for (let i = 0; i < n; i++) if (find(i) === i) groups++;
	log(`棟 ${groups}（つないだ ${joins}・大きすぎてつながなかった ${capped}）`);
	// ── 2 回目：棟ごとに部位を集める（棟の番号でいったん書き出してから 1 つずつ）──
	// 部位の行を棟の根の番号で SPLIT 本の中間ファイルへ（同じ棟は同じファイル）→ ファイルごとに棟でまとめて三角形
	const mid = Array.from({ length: SPLIT }, (_, k) => fs.createWriteStream(path.join(OUT, `mid-${k}.txt`)));
	let i = 0;
	for await (const s of lines(IN)) {
		const f = JSON.parse(s); if (!isPart(f.properties)) continue;
		let ok = false; for (const pg of polys(f.geometry)) if (pg[0]?.length) { ok = true; break; } if (!ok) continue;
		const r = find(i++); if (!mid[r % SPLIT].write(`${r}\t${JSON.stringify({ g: f.geometry, p: partProps(f.properties) })}\n`)) await new Promise(res => mid[r % SPLIT].once("drain", res));
	}
	await Promise.all(mid.map(w => new Promise(res => w.end(res))));
	log(`中間ファイルを書いた（${i} 部位）`);
	let tris = 0, skipped = 0, bld = 0;
	for (let k = 0; k < SPLIT; k++) {
		const by = new Map();
		for await (const s of lines(path.join(OUT, `mid-${k}.txt`))) { const t = s.indexOf("\t"), r = +s.slice(0, t); let L = by.get(r); if (!L) by.set(r, L = []); L.push(s.slice(t + 1)); }
		const w = fs.createWriteStream(path.join(OUT, `tri-${k}.geojsonl`));
		for (const [r, L] of by) {
			const fs_ = L.map(s => JSON.parse(s));
			let ox = 0, oy = 0, m = 0; for (const f of fs_) for (const pg of polys(f.g)) for (const q of pg[0]) { ox += q[0]; oy += q[1]; m++; } ox /= m; oy /= m;
			const kx = 111320 * Math.cos(oy * Math.PI / 180), ky = 110540, id = `s${r}`; let any = false, buf = "";
			const tri = (...ps) => { buf += `{"type":"Feature","properties":{"id":"${id}"},"geometry":{"type":"Polygon","coordinates":[[${ps.map(q => `[${(ox + q[0] / kx).toFixed(8)},${(oy + q[1] / ky).toFixed(8)},${q[2].toFixed(2)}]`).join(",")},[${(ox + ps[0][0] / kx).toFixed(8)},${(oy + ps[0][1] / ky).toFixed(8)},${ps[0][2].toFixed(2)}]]]}}\n`; tris++; any = true; };
			for (const f of fs_) for (const pg of polys(f.g)) {
				const rings = pg.map(rr => open(rr).map(q => [(q[0] - ox) * kx, (q[1] - oy) * ky])).filter(rr => rr.length >= 3);
				if (!rings.length) continue; if (area(rings[0]) < 0) rings[0].reverse();
				try { partMesh(rings, f.p, tri); } catch { skipped++; }
			}
			if (any) bld++;
			if (buf && !w.write(buf)) await new Promise(res => w.once("drain", res));
		}
		await new Promise(res => w.end(res)); fs.rmSync(path.join(OUT, `mid-${k}.txt`));
		log(`出口 ${k + 1}/${SPLIT}：棟 ${bld}・三角形 ${tris}・作れなかった部位 ${skipped}`);
	}
	fs.writeFileSync(path.join(OUT, "stats.json"), JSON.stringify({ parts: n, groups, joins, capped, buildings: bld, triangles: tris, skipped }) + "\n");
	log(`済み：部位 ${n}・棟 ${bld}・三角形 ${tris}`);
}
