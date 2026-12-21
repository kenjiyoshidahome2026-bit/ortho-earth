#!/usr/bin/env node
// MLT の束（EqualTiles・index.json と face*.pmtiles）の層 1 つを、別の焼き（タイルの山）の同じ層と丸ごと差し替える（2026-12-14）。
// 用途：PLATEAU の束（plateau-japan-v2＝層 buildings3d と bridges3d）の橋梁だけを焼き直した時（plateau-equaltiles.mjs --all --bridges-only）。
//   ・束のタイルのうち、その層を持つ物は層を外す（ほかの層は解いて同じ形で書き直す＝mlt-mesh の約束どおり）
//   ・焼きの山にあるタイルは、その層を足す（束に無いタイルは新しく作る）
//   ・その層に関わらないタイルはバイト列のまま写す
// 出力はタイルの山＋index.json＝pack-healpix-pmtiles.mjs --in=<出力> で束ねる。
//
//   node packages/ortho-core/scripts/patch-mlt-layer.mjs --base=<束（index.json と face*.pmtiles）> --layer-src=<焼き（index.json と Norder*/…/Npix*.mlt）> --out=<出力> [--layer=bridges3d]
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { openPMTiles } from "./lib/pm-read.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { nestOf, hpxPath, hpxLatMismatch } from "../src/healpix.ts";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

/** 解いた層（mlt-mesh の約束のメッシュ）→ そのまま書ける列 */
const meshesOf = L => L.features.map(ft => ({ xy: ft.geom.coords, z: ft.geom.mesh.z, tris: ft.geom.mesh.tris }));
const cat = parts => { const u8 = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); parts.reduce((o, p) => (u8.set(p, o), o + p.length), 0); return u8; };

async function main() {
	const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
	const BASE = opt("base"), SRC = opt("layer-src"), OUT = opt("out"), LAYER = opt("layer") ?? "bridges3d";
	if (!BASE || !SRC || !OUT) { console.error("--base= --layer-src= --out= が要ります"); process.exit(2); }
	const bi = JSON.parse(fs.readFileSync(path.join(BASE, "index.json"), "utf8")), si = JSON.parse(fs.readFileSync(path.join(SRC, "index.json"), "utf8"));
	for (const j of [bi, si]) { const m = hpxLatMismatch(j.lat, j.ellipsoid); if (m) { console.error(`[patch-mlt-layer] ${m}（HPX_AUTHALIC=1 を付ける・外すで合わせる）`); process.exit(1); } }
	if ((bi.lat ?? "geodetic") !== (si.lat ?? "geodetic")) { console.error(`[patch-mlt-layer] 緯度の版が違う：束 ${bi.lat ?? "geodetic"}・焼き ${si.lat ?? "geodetic"}`); process.exit(1); }
	if (bi.extent !== si.extent || bi.minOrder !== si.minOrder || bi.maxOrder !== si.maxOrder) { console.error(`[patch-mlt-layer] 段・extent が違う：束 ${bi.minOrder}〜${bi.maxOrder}/${bi.extent}・焼き ${si.minOrder}〜${si.maxOrder}/${si.extent}`); process.exit(1); }
	const EXT = bi.extent, t0 = Date.now();
	const src = new Map(si.tiles.map(rel => [+/Npix(\d+)\./.exec(rel)[1], rel]));   // npix → 焼きのタイル
	fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
	const list = []; let bytes = 0, nTiles = 0, nRemoved = 0, nAdded = 0, nNew = 0, oldFeat = 0, newFeat = 0;
	const put = (z, npix, u8) => { const rel = hpxPath(z, npix, "mlt"), f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, u8); list.push(rel); bytes += u8.length; };
	const srcLayer = npix => { const L = decodeMLT(new Uint8Array(fs.readFileSync(path.join(SRC, src.get(npix)))))[LAYER]; return L?.features?.length ? L : null; };
	for (const f of bi.faces) {
		const pm = await openPMTiles(path.join(BASE, f.file)), ids = await pm.list();
		for (const id of ids) {
			const [z, x, y] = tileIdToZxy(id), npix = nestOf(z, f.face, x, y), t = await pm.get(z, x, y); if (!t) continue;
			nTiles++;
			let data = new Uint8Array(t.data);
			const layers = decodeMLT(data), has = !!layers[LAYER], add = src.has(npix) ? srcLayer(npix) : null;
			src.delete(npix);
			if (has || add) {
				if (has) { nRemoved++; oldFeat += layers[LAYER].features.length; }
				const keep = Object.entries(layers).filter(([ln, L]) => ln !== LAYER && L?.features?.length).sort(([a], [b]) => a < b ? -1 : 1);
				const parts = keep.map(([ln, L]) => encodeMltMeshLayer(ln, EXT, meshesOf(L)));
				if (add) { parts.push(encodeMltMeshLayer(LAYER, EXT, meshesOf(add))); nAdded++; newFeat += add.features.length; }
				if (!parts.length) continue;   // 橋だけのタイルで、橋が無くなった
				data = cat(parts);
			}
			put(z, npix, data);
			if (nTiles % 10000 === 0) console.log(`  ${nTiles} 枚・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
		}
		pm.close();
	}
	for (const npix of src.keys()) {   // 束に無いタイル（新しく橋だけのタイル）
		const L = srcLayer(npix); if (!L) continue;
		put(bi.maxOrder, npix, encodeMltMeshLayer(LAYER, EXT, meshesOf(L))); nNew++; newFeat += L.features.length;
	}
	const { faces, tiles, bytes: _b, made, ...rest } = bi;
	fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ ...rest, made: new Date().toISOString(), source: `${bi.source ?? ""}・層 ${LAYER} を差し替え（${si.source ?? SRC}）`, tiles: list, bytes }) + "\n");
	console.log(`済み（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${nTiles} 枚・層 ${LAYER} を外した ${nRemoved} 枚（${oldFeat} 個）・足した ${nAdded + nNew} 枚（うち新しいタイル ${nNew}・${newFeat} 個）・${(bytes / 1e6).toFixed(1)} MB（gzip 前）`);
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
