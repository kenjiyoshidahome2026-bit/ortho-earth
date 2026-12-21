#!/usr/bin/env node
// 基図の束（EqualTiles・MLT の face{f}.pmtiles）を焼き直さずに後処理で直す（2026-12-17・Kenji「面 1 の修正…お願いします」＝試し。良ければ全球は焼き手に入れて焼き直す）。
//   ①道（roads）：細い道（minor_road）と小道（path）は最も細かい段（N12）にだけ残す＝それより粗い段から抜く（N12 に同じ道がある）。
//     道は各段を見せる最も細かい z の 1 px で間引く（刻み TOL）・間引いた後 2 px 未満の切れ端を捨てる。
//   ②川の線（water の線）：同じタイルの water の面の中にある部分を切り捨てる（湖を貫く川の中心線＝傾けると塗りの上に線が見えた・琵琶湖）。
//   ③ほかの層（earth・landuse・water の面）はそのまま写す（解いて同じ形で MVT に書き直す）。
// 中身は lib/base-post.mjs（焼き手の --roads-thin と同じ）。出力は MVT のタイルの山＋index.json＝pack-healpix-pmtiles.mjs --in=<出力> --mlt で MLT の束に戻す。
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/post-base-roads.mjs --base=<束の置き場> --face=1 --out=<出力> [--tol=6] [--min-len=12] [--fine=12]
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { writeTileList } from "./lib/tile-list.mjs";
import { tileIdToZxy } from "../../geopbf/src/convert/pmtiles.ts";
import { nestOf, hpxPath, hpxLatMismatch } from "../src/healpix.ts";
import { encodeHpxVt } from "../src/healpixvt.ts";
import { postBaseTile, newPostStats } from "./lib/base-post.mjs";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const BASE = opt("base"), OUT = opt("out"), FACE = +opt("face", "-1");
const MAX = +opt("max", "0"), TOL = +opt("tol", "6"), MIN_LEN = +opt("min-len", "12"), FINE = +opt("fine", "12");
if (!BASE || !OUT || FACE < 0) { console.error("--base= --face= --out= が要ります"); process.exit(2); }

const bi = JSON.parse(fs.readFileSync(path.join(BASE, "index.json"), "utf8"));
{ const m = hpxLatMismatch(bi.lat, bi.ellipsoid); if (m) { console.error(`[post-base-roads] ${m}`); process.exit(1); } }
const fe = bi.faces.find(f => f.face === FACE); if (!fe) { console.error(`面 ${FACE} が束に無い`); process.exit(1); }
const EXT = bi.extent ?? 4096;

/** 解いた地物 → 部分（点の列）の列。面の輪は閉じ点（最初と同じ最後の点）を外す */
function partsOf(f) {
	const c = f.geom.coords, e = f.geom.ends, out = []; let s = 0;
	for (const end of e) {
		const p = []; for (let i = s; i < end; i += 2) p.push([c[i], c[i + 1]]);
		if (f.type === "Polygon" && p.length > 1 && p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1]) p.pop();
		out.push(p); s = end;
	}
	return out;
}
const typeOf = t => t === "Polygon" ? "polygon" : t === "LineString" ? "line" : "point";
const propsOf = p => { const o = {}; for (const [k, v] of Object.entries(p ?? {})) if (v !== null && v !== undefined) o[k] = v; return o; };
const st = newPostStats();
function fixTile(z, layers) {
	const lay = {};
	for (const [name, L] of Object.entries(layers)) if (L?.features?.length) lay[name] = L.features.map(f => { const v = { type: typeOf(f.type), parts: partsOf(f), props: propsOf(f.props) }; if (Number.isInteger(f.id) && f.id >= 0) v.id = f.id; return v; });
	const r = postBaseTile(z, lay, { ext: EXT, fine: FINE, tol: TOL, minLen: MIN_LEN, stats: st });
	return Object.entries(r).map(([name, features]) => ({ name, extent: layers[name].extent ?? EXT, features })).sort((a, b) => bi.layers.indexOf(a.name) - bi.layers.indexOf(b.name));
}

const t0 = Date.now(), list = [];
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const pm = await openPMTiles(path.join(BASE, fe.file)), ids = await pm.list();
for (const id of ids) {
	if (MAX && st.tiles >= MAX) break;
	const [z, x, y] = tileIdToZxy(id), npix = nestOf(z, FACE, x, y), t = await pm.get(z, x, y); if (!t) continue;
	const layers = fixTile(z, decodeMLT(new Uint8Array(t.data)));
	if (!layers.length) continue;
	const rel = hpxPath(z, npix, "mvt"), f = path.join(OUT, rel);
	fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, encodeHpxVt(layers)); list.push(rel);
	if (st.tiles % 50000 === 0) console.log(`  ${st.tiles}/${ids.length} 枚・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
}
pm.close();
const { faces, tiles, tileList, bytes, made, format, ...rest } = bi;
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ ...rest, made: new Date().toISOString(), format: "mvt", ...writeTileList(OUT, list) }) + "\n");
console.log(`済み（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${JSON.stringify(st)}`);
