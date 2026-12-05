#!/usr/bin/env node
// PLATEAU の焼き（R2 の GIS/plateau/v{DECODE_VER}/{slug}/・PLQ＝球の世界座標のメッシュ）から、屋根の高さの点を取り出す
// （2026-12-05・Kenji「R2に焼いてあるplateauデータでいいと思います」）。用途＝地理院の建物（BldA）に PLATEAU の高さを移す
// （bake-healpix-osm.mjs --gsi-plateau=<出力の置き場>・lib/gsi-height.mjs＝建物の中にある点の最大の高さ）。
//
// 焼きは建物（連結成分）ごとに剛体接地済み＝基部が単位球の面（r＝1）に乗る（meshdecode.finishMesh・geoWorld）。
// よって頂点の高さ＝(r−1)×6371000。棟を分ける必要がない（隣り合う建物が角を共有していても混ざらない）。
// 上を向いた三角形（屋根・勾配屋根を含む）の重心＝[経度, 緯度, その三角形の最高点の高さ] を 1 点として、メルカトル z12 の升ごとの
// ファイル（<out>/<x>_<y>.ndjson・行＝[lon,lat,h,面積 m²]）へ書く。同じ 1 m 四方・同じ高さ（0.5 m 刻み）の点は 1 つにまとめる（面積は足す）。
//
//   node apps/japan-map/scripts/plateau-heights.mjs --out=<置き場> [--src=<焼きの URL か手元の bake-out/plateau>] [--only=名前] [--jobs=8]
//   既定の src＝https://api.ortho-earth.com/bucket/GIS/plateau/（本番の Worker 経由＝リクエストは課金の数に入る）。
//   同じ市区町村に LOD1 と LOD2 の両方があれば LOD の高い方だけ。橋（noMask）と bldg 以外は飛ばす。
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unpackPLQ, bakeDir } from "@ortho-earth/globe/meshq.js";
import { DECODE_VER } from "@ortho-earth/globe/meshdecode.js";

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (k, d = null) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const OUT = arg("out"), SRC = (arg("src", "https://api.ortho-earth.com/bucket/GIS/plateau/")).replace(/\/?$/, "/"), ONLY = arg("only"), JOBS = +arg("jobs", 8);
const R = 6371000;   // 球の焼きの世界単位（meshdecode の EARTH_W）

export function setsToRead(sets) {
	const best = new Map();
	for (const s of sets) {
		if (s.noMask || !/-bldg-/.test(s.base)) continue;
		const code = /\/(\d{5})-bldg-/.exec(s.base)?.[1] ?? s.base;
		const o = best.get(code); if (!o || (s.lod ?? 0) > (o.lod ?? 0)) best.set(code, s);
	}
	return [...best.values()];
}

/** PLQ 1 本（unpackPLQ の戻り）→ 屋根の点の列 [lon, lat, h, 面積]（度・m・m²） */
export function roofPointsOfMesh(m) {
	const o = m.origin ?? [0, 0, 0], idx = m.idx, P = m.pos, out = [];
	const w = i => [o[0] + P[i * 3], o[1] + P[i * 3 + 1], o[2] + P[i * 3 + 2]];
	for (let t = 0; t < idx.length; t += 3) {
		const a = w(idx[t]), b = w(idx[t + 1]), c = w(idx[t + 2]);
		const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
		const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.hypot(nx, ny, nz); if (!nl) continue;
		const gx = (a[0] + b[0] + c[0]) / 3, gy = (a[1] + b[1] + c[1]) / 3, gz = (a[2] + b[2] + c[2]) / 3, gr = Math.hypot(gx, gy, gz);
		const up = Math.abs(nx * gx + ny * gy + nz * gz) / (nl * gr); if (up < 0.7) continue;   // 壁・急な面は捨てる（巻き順に依らない）
		const h = (Math.max(Math.hypot(...a), Math.hypot(...b), Math.hypot(...c)) - 1) * R; if (!(h >= 1)) continue;   // 1 m 未満＝底面・地面の板
		out.push([Math.atan2(gz, gx) * 180 / Math.PI, Math.asin(gy / gr) * 180 / Math.PI, Math.round(h * 2) / 2, nl / 2 * R * R]);   // 4 つ目＝三角形の面積（m²）
	}
	return out;
}
const SZ = 12, tileKey = (lon, lat) => { const n = 2 ** SZ, s = Math.sin(lat * Math.PI / 180); return `${Math.floor((lon + 180) / 360 * n)}_${Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)}`; };

// R2 の焼きは gzip のまま置いてある＝Worker が content-encoding を付けて fetch が 1 重ほどいても、まだ gzip のことがある（Mac の実測 2026-12-05）
const gunz = u8 => u8.length > 2 && u8[0] === 0x1f && u8[1] === 0x8b ? new Uint8Array(zlib.gunzipSync(u8)) : u8;
async function get(rel) {
	if (!/^https?:/.test(SRC)) { const f = path.join(SRC, rel); return fs.existsSync(f) ? gunz(new Uint8Array(fs.readFileSync(f))) : null; }
	for (let a = 0; a < 4; a++) {
		try { const r = await fetch(SRC + rel); if (r.ok) return gunz(new Uint8Array(await r.arrayBuffer())); if (r.status === 404) return null; } catch { /* 再試行 */ }
		await new Promise(r => setTimeout(r, 1000 * (a + 1)));
	}
	throw new Error(`取れない：${SRC + rel}`);
}

async function main() {
	if (!OUT) { console.error("--out=<置き場> が要ります"); process.exit(2); }
	let sets = setsToRead(JSON.parse(fs.readFileSync(path.join(APP, "public/plateau-sets.json"), "utf8")));
	if (ONLY) sets = sets.filter(s => s.name.includes(ONLY) || s.base.includes(ONLY));
	console.log(`[plateau-heights] ${sets.length} 市区町村 ← ${SRC}v${DECODE_VER}/ → ${OUT}`);
	fs.mkdirSync(OUT, { recursive: true });
	let nP = 0, nReq = 0, miss = 0; const t0 = Date.now(), done = new Set(fs.existsSync(path.join(OUT, "done.txt")) ? fs.readFileSync(path.join(OUT, "done.txt"), "utf8").split("\n").filter(Boolean) : []);
	for (const s of sets) {
		if (done.has(s.base)) continue;   // 済んだ市区町村は飛ばす（途中で止めても続きから）
		const dir = bakeDir(s.base, DECODE_VER, false), mf = await get(dir + "manifest.json"); nReq++;
		if (!mf) { miss++; console.log(`  ${s.name}：焼きが無い`); continue; }
		const man = JSON.parse(new TextDecoder().decode(mf)), buf = new Map(), seen = new Map(); let n = 0, i = 0;
		await Promise.all(Array.from({ length: JOBS }, async () => {
			while (i < man.batches.length) {
				const b = man.batches[i++], u8 = await get(dir + b.f); nReq++; if (!u8) continue;
				const m = unpackPLQ(u8); if (!m) continue;
				for (const p of roofPointsOfMesh(m)) {
					const d = `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)},${p[2]}`, o = seen.get(d); if (o) { o[3] += p[3]; continue; }   // 1 m 四方・同じ高さは 1 点（面積は足す）
					seen.set(d, p); const k = tileKey(p[0], p[1]); (buf.get(k) ?? buf.set(k, []).get(k)).push(p); n++;
				}
			}
		}));
		for (const [k, a] of buf) fs.appendFileSync(path.join(OUT, `${k}.ndjson`), a.map(p => `[${p[0].toFixed(7)},${p[1].toFixed(7)},${p[2]},${Math.max(1, Math.round(p[3]))}]\n`).join(""));
		fs.appendFileSync(path.join(OUT, "done.txt"), s.base + "\n");
		nP += n; console.log(`  ${s.name}（LOD${s.lod}）：${man.batches.length} バッチ・屋根の点 ${n}（計 ${nP}・${((Date.now() - t0) / 1000).toFixed(0)} 秒）`);
	}
	console.log(`済み：屋根の点 ${nP}・${sets.length - miss}/${sets.length} 市区町村・読み ${nReq} 回`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
