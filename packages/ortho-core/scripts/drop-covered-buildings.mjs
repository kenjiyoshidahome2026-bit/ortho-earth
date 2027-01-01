#!/usr/bin/env node
// 地理院の建物の束（MVT・EqualTiles）から、PLATEAU のメッシュの建物（MLT・plateau-equaltiles.mjs の出力）と重なる棟を外す（2026-12-06・Kenji「全国の本焼きまで進める」）。
// 描く時は 2 つの束を両方読む：地理院の束（replaces ["buildings"]＝OSM の建物を置き換える）と PLATEAU の束（層 buildings3d・replaces なし）。
// 同じ建物が地理院の箱と PLATEAU のメッシュで 2 重に立たないように、地理院の棟の代表点が PLATEAU の建物の足元（三角形を真上から見た形）に入れば外す。
// 加えて（2026-12-09 Kenji「二重を面積で外す直しをお願いします」）代表点が外れても、足形の面積の --min-area（既定 0.7）以上が足元に入れば外す
//   ＝代表点が中庭・吹き抜け・棟のすき間・競技場のフィールドに落ちて残った棟（街なか 8 都市で残った足形の 4.5% が半分以上重なっていた）。--min-area=0 で旧（代表点だけ）
// MVT は解いて組み直さない：protobuf の地物のバイト列をそのまま残すか捨てるだけ（属性・座標は 1 ビットも変えない）。
//
//   node packages/ortho-core/scripts/drop-covered-buildings.mjs --gsi=<地理院の建物の束（index.json と face*.pmtiles）> --plateau=<PLATEAU の焼き（index.json と Norder*/…/Npix*.mlt）> --out=<出力（タイルの山＋index.json）>
//        [--min-area=0.7]
//   出力を pack-healpix-pmtiles.mjs --in=<出力> で束ねる。PLATEAU の段（Norder 13）のタイルだけを見る（ほかの段はそのまま写す）
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { openPMTiles } from "./lib/pm-read.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { nestOf, hpxPath, cellOf, hpxLatMismatch } from "../src/healpix.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

// ── MVT を地物のバイト列のまま扱う ──
function* fields(b, s = 0, e = b.length) {   // [field, wire, value | [start, end]]
	let p = s;
	const vi = () => { let v = 0, m = 1, x; do { x = b[p++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
	while (p < e) {
		const st = p, key = vi(), f = Math.floor(key / 8), w = key & 7;
		if (w === 0) yield { f, w, v: vi(), st, en: p };
		else if (w === 2) { const n = vi(); yield { f, w, a: p, b: p + n, st, en: p + n }; p += n; }
		else if (w === 1) { p += 8; yield { f, w, st, en: p }; }
		else if (w === 5) { p += 4; yield { f, w, st, en: p }; }
		else throw new Error(`MVT: 読めない wire ${w}`);
	}
}
const unzig = v => (v % 2 ? -(v + 1) / 2 : v / 2);
function packed(b, a, e) { const out = []; let p = a; while (p < e) { let v = 0, m = 1, x; do { x = b[p++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); out.push(v); } return out; }
/** 地物の幾何（MVT の命令列）の最初の輪 → 点の列 */
function firstRing(cmds) {
	const pts = []; let x = 0, y = 0, i = 0, rings = 0;
	while (i < cmds.length) {
		const c = cmds[i] & 7, n = cmds[i] >> 3; i++;
		if (c === 1) { if (rings++ > 0) break; for (let k = 0; k < n; k++) { x += unzig(cmds[i++]); y += unzig(cmds[i++]); pts.push([x, y]); } }
		else if (c === 2) for (let k = 0; k < n; k++) { x += unzig(cmds[i++]); y += unzig(cmds[i++]); pts.push([x, y]); }
		else if (c === 7) { /* 閉じる */ }
	}
	return pts;
}
const inRing = (pt, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
/** 輪の代表点：重心が中ならそれ・外（L 字など）なら横の線で輪の中を探す */
export function repPoint(r) {
	let a = 0, cx = 0, cy = 0; const ox = r[0][0], oy = r[0][1];
	for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length], px = p[0] - ox, py = p[1] - oy, qx = q[0] - ox, qy = q[1] - oy, c = px * qy - qx * py; a += c; cx += (px + qx) * c; cy += (py + qy) * c; }
	const c = a ? [ox + cx / (3 * a), oy + cy / (3 * a)] : [ox, oy];
	if (inRing(c, r)) return c;
	const y = c[1], xs = [];
	for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const p = r[i], q = r[j]; if ((p[1] > y) !== (q[1] > y)) xs.push(p[0] + (y - p[1]) * (q[0] - p[0]) / (q[1] - p[1])); }
	xs.sort((u, v) => u - v); let best = c, w = -1;
	for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > w) { w = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, y]; }
	return best;
}

/** 足元の三角形の引き（タイルの枠の座標）：格子に三角形を入れる */
export function footIndex(tris /* Float64Array [ax,ay,bx,by,cx,cy,…] */, lo, hi, n = 128) {
	const cell = (hi - lo) / n, grid = new Map();
	for (let t = 0; t < tris.length; t += 6) {
		// 真上から見て面の無い三角形（壁・点につぶれた物）は入れない：点につぶれた三角形は下の判定がいつも真になり、同じ格子（約 38 m）の足形を、上に何も無いのに消した（2027-01-02・プラハで 282 棟）
		if ((tris[t + 2] - tris[t]) * (tris[t + 5] - tris[t + 1]) === (tris[t + 4] - tris[t]) * (tris[t + 3] - tris[t + 1])) continue;
		const x0 = Math.min(tris[t], tris[t + 2], tris[t + 4]), x1 = Math.max(tris[t], tris[t + 2], tris[t + 4]), y0 = Math.min(tris[t + 1], tris[t + 3], tris[t + 5]), y1 = Math.max(tris[t + 1], tris[t + 3], tris[t + 5]);
		for (let gx = Math.max(0, Math.floor((x0 - lo) / cell)); gx <= Math.min(n - 1, Math.floor((x1 - lo) / cell)); gx++) for (let gy = Math.max(0, Math.floor((y0 - lo) / cell)); gy <= Math.min(n - 1, Math.floor((y1 - lo) / cell)); gy++) { const k = gx * n + gy; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(t); }
	}
	return (x, y) => {
		const gx = Math.floor((x - lo) / cell), gy = Math.floor((y - lo) / cell); if (gx < 0 || gy < 0 || gx >= n || gy >= n) return false;
		for (const t of grid.get(gx * n + gy) ?? []) {
			const ax = tris[t], ay = tris[t + 1], bx = tris[t + 2], by = tris[t + 3], cx = tris[t + 4], cy = tris[t + 5];
			const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by), d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy), d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
			if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
		}
		return false;
	};
}

/** 輪 r のうち hit(x, y) が真の割合（輪の外接箱に n×n の格子の点を打ち、輪の中の点だけ数える・輪の中の点が無ければ 0） */
export function coveredFraction(r, hit, n = 14) {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const p of r) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
	let inside = 0, cov = 0;
	for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
		const pt = [x0 + (i + 0.5) * (x1 - x0) / n, y0 + (j + 0.5) * (y1 - y0) / n];
		if (!inRing(pt, r)) continue; inside++; if (hit(pt[0], pt[1])) cov++;
	}
	return inside ? cov / inside : 0;
}

/** MVT のタイルから、層 layer の地物のうち drop(代表点, 輪) が真の物を外したバイト列と、外した数 */
export function dropFeatures(tile, layer, drop) {
	const out = []; let dropped = 0, kept = 0;
	for (const L of fields(tile)) {
		if (L.f !== 3 || L.w !== 2) { out.push(tile.subarray(L.st, L.en)); continue; }
		let name = null; for (const g of fields(tile, L.a, L.b)) if (g.f === 1) { name = new TextDecoder().decode(tile.subarray(g.a, g.b)); break; }
		if (name !== layer) { out.push(tile.subarray(L.st, L.en)); continue; }
		const parts = [];
		for (const g of fields(tile, L.a, L.b)) {
			if (g.f === 2) {
				let geom = null, type = 0;
				for (const h of fields(tile, g.a, g.b)) { if (h.f === 4) geom = packed(tile, h.a, h.b); else if (h.f === 3) type = h.v; }
				if (type === 3 && geom) { const r = firstRing(geom); if (r.length >= 3 && drop(repPoint(r), r)) { dropped++; continue; } }
				kept++;
			}
			parts.push(tile.subarray(g.st, g.en));
		}
		if (!kept) continue;   // 層が空になった＝層ごと捨てる
		const body = Buffer.concat(parts), head = [0x1a]; let n = body.length; while (n > 0x7f) { head.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); } head.push(n);
		out.push(Uint8Array.from(head), body);
	}
	return { bytes: new Uint8Array(Buffer.concat(out)), dropped, kept };
}

async function main() {
	const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
	const GSI = opt("gsi"), PL = opt("plateau"), OUT = opt("out"), LAYER = opt("layer") ?? "buildings", MLAYER = opt("mesh-layer") ?? "buildings3d", MIN_AREA = +(opt("min-area") ?? 0.7);
	if (!GSI || !PL || !OUT) { console.error("--gsi= --plateau= --out= が要ります"); process.exit(2); }
	const gi = JSON.parse(fs.readFileSync(path.join(GSI, "index.json"), "utf8")), pi = JSON.parse(fs.readFileSync(path.join(PL, "index.json"), "utf8"));
	for (const j of [gi, pi]) { const m = hpxLatMismatch(j.lat, j.ellipsoid); if (m) { console.error(`[drop-covered] ${m}（HPX_AUTHALIC=1 を付ける・外すで合わせる）`); process.exit(1); } }
	const P = pi.maxOrder, EP = pi.extent, EG = gi.extent ?? 4096, k = EG / EP, t0 = Date.now();
	const ptiles = new Set(pi.tiles.map(rel => +/Npix(\d+)\./.exec(rel)[1]));
	const meshCache = new Map();
	const meshesOf = npix => { if (!ptiles.has(npix)) return null; let m = meshCache.get(npix); if (!m) { m = decodeMLT(new Uint8Array(fs.readFileSync(path.join(PL, hpxPath(P, npix, "mlt")))))[MLAYER]?.features ?? []; meshCache.set(npix, m); if (meshCache.size > 64) meshCache.delete(meshCache.keys().next().value); } return m; };
	fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
	const list = []; let bytes = 0, nDrop = 0, nKeep = 0, nTouched = 0, nTiles = 0, nArea = 0;
	for (const f of gi.faces) {
		const pm = await openPMTiles(path.join(GSI, f.file)), ids = await pm.list();
		for (const id of ids) {
			const [z, x, y] = tileIdToZxy(id), npix = nestOf(z, f.face, x, y), t = await pm.get(z, x, y); if (!t) continue;
			let data = t.data; nTiles++;
			if (z === P) {
				// この升と、同じ面の 8 つの隣の PLATEAU の三角形を、この升の枠（PLATEAU の刻み）へ
				const tris = [];
				for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
					const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= 2 ** z || ny >= 2 ** z) continue;
					const ms = meshesOf(nestOf(z, f.face, nx, ny)); if (!ms) continue;
					for (const ft of ms) { const c = ft.geom.coords, tr = ft.geom.mesh.tris; for (let i = 0; i < tr.length; i += 3) for (let j = 0; j < 3; j++) tris.push(c[tr[i + j] * 2] + dx * EP, c[tr[i + j] * 2 + 1] + dy * EP); }
				}
				if (tris.length) {
					const hit = footIndex(Float64Array.from(tris), -EP, 2 * EP);
					const hitG = (gx, gy) => hit(gx / k, gy / k);
					const r = dropFeatures(data, LAYER, (p, ring) => hitG(p[0], p[1]) || (MIN_AREA > 0 && coveredFraction(ring, hitG) >= MIN_AREA && ++nArea > 0));
					nDrop += r.dropped; nKeep += r.kept; nTouched++; data = r.bytes;
					if (!data.length) continue;
				}
			}
			const rel = hpxPath(z, npix, "mvt"), fo = path.join(OUT, rel); fs.mkdirSync(path.dirname(fo), { recursive: true }); fs.writeFileSync(fo, data); list.push(rel); bytes += data.length;
			if (nTiles % 100000 === 0) console.log(`  ${nTiles} 枚・外した ${nDrop} 棟・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
		}
		pm.close();
	}
	const { faces, tiles, bytes: _b, made, ...rest } = gi;
	fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ ...rest, lat: gi.lat ?? "geodetic", made: new Date().toISOString(), source: `${gi.source ?? ""}・PLATEAU と重なる建物を外した（代表点か面積 ${MIN_AREA} 以上）`, tiles: list, bytes }) + "\n");
	console.log(`済み（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${nTiles} 枚（PLATEAU と重なる升 ${nTouched}）・外した ${nDrop} 棟（うち面積 ${MIN_AREA} 以上で ${nArea}）・残した ${nKeep} 棟（その升の中）・${(bytes / 1e6).toFixed(1)} MB（gzip 前）`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
