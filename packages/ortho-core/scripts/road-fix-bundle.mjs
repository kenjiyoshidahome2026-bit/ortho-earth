#!/usr/bin/env node
// 道の種類の直しの束（2026-12-24 Kenji「道路の種類を修正して」・河津の国道 414 号に付く短い道）。
//   基図の束（面 1 つ 1〜数 GB）を焼き直さず、直す升（最も細かい段）の道の層だけを入れた小さな束を作る。読む側は目録の replaces（roads）と cover（升の番号）で
//   その升の道の層を差し替える（建物の差し替えの束 patch-bundle.mjs と同じ仕組み）。道の名前は本体の写し（roads@base）のまま。
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/road-fix-bundle.mjs --base=<今配っている基図の置き場の URL> --fixes=apps/unmap-equaltiles/road-fixes.json --out=<置き場>
// ⚠基図の束を焼き直して上げたら、この束も同じ直しの一覧から作り直す（升の道が焼き直しの前のままになる）。元の OSM が直っていれば「合う線が 0 本」で止まる＝その直しを一覧から外す
import fs from "node:fs";
import path from "node:path";
import "../../tile-formats/src/node-register.mjs";   // 今の基図は MLT＝解読器を Node で読めるようにして登録する（本体は最初の MLT タイルで読まれる）
import "../src/tileformats-mlt.ts";
import { createHpxVtSource } from "../src/healpix-vt-src.ts";
import { decodeTile, loadTileFormat } from "../src/decode.ts";
import { encodeHpxVt } from "../src/healpixvt.ts";
import { cellOf, lonLatToNest, hpxLatMode, hpxLatMismatch, hpxEllipsoid } from "../src/healpix.ts";
import { zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { createFaceWriter, openPm } from "./lib/pm-face-writer.mjs";
import { fixRoads } from "./lib/road-fix.mjs";

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const BASE = opt("base"), FIXES = opt("fixes"), OUT = opt("out");
if (!BASE || !FIXES || !OUT) { console.error("--base= --fixes= --out= が要ります"); process.exit(2); }
const src = createHpxVtSource({ baseUrl: BASE.replace(/\/?$/, "/") }), base = await src.index(), O = base.maxOrder;
{ const m = hpxLatMismatch(base.lat, base.ellipsoid); if (m) { console.error(`${m}（HPX_AUTHALIC=1 を付ける・外すで合わせる）`); process.exit(1); } }
const byTile = new Map();
for (const x of JSON.parse(fs.readFileSync(FIXES, "utf8"))) { const n = lonLatToNest(x.at[0], x.at[1], O); byTile.set(n, [...(byTile.get(n) ?? []), x]); }

fs.mkdirSync(OUT, { recursive: true });
await loadTileFormat("mvt");
const byFace = new Map();
for (const [npix, fixes] of byTile) {
	const t = await src.tile(O, npix, null, new Set(["roads"]));
	if (!t.roads?.features) throw new Error(`升 ${npix} に道の層が無い`);
	const features = fixRoads(t.roads, O, npix, fixes), u = encodeHpxVt([{ name: "roads", extent: t.roads.extent, features }]);
	const lines = L => L.features.reduce((s, f) => s + f.geom.ends.length, 0), back = decodeTile(u, null, "mvt").roads;   // 読み戻し：線の本数が同じ
	if (back.extent !== t.roads.extent || lines(back) !== lines(t.roads)) throw new Error(`升 ${npix} の読み戻しが違う`);
	const c = cellOf(O, npix); byFace.set(c.face, [...(byFace.get(c.face) ?? []), { id: zxyToTileId(O, c.ix, c.iy), x: c.ix, y: c.iy, u }]);
	console.error(`升 ${npix}：直し ${fixes.length}・線 ${lines(back)}・${u.length} バイト`);
}
const faces = [], attribution = base.attribution ?? "© OpenStreetMap contributors・ODbL", extent = base.extent;
for (const [face, ts] of [...byFace].sort((a, b) => a[0] - b[0])) {
	const file = `face${face}.pmtiles`, w = createFaceWriter(path.join(OUT, file), { face, idx: { format: "mvt", layers: ["roads"], extent }, name: "EqualTiles road fixes", attribution: attribution ?? "" });
	ts.sort((a, b) => a.id - b.id); for (const t of ts) await w.add(O, t.x, t.y, t.u);
	const r = await w.finish(), p = openPm(path.join(OUT, file));
	for (const t of ts) if (Buffer.compare(Buffer.from(p.getTile(O, t.x, t.y)), Buffer.from(t.u)) !== 0) throw new Error(`束の読み戻しが違う：${t.x}/${t.y}`);
	faces.push({ face, file, tiles: r.tiles, bytes: r.bytes });
}
const sum = k => faces.reduce((s, f) => s + f[k], 0);
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), attribution, layers: ["roads"], format: "mvt", minOrder: O, maxOrder: O, extent,
	replaces: ["roads"], cover: { order: O, cells: [...byTile.keys()].sort((a, b) => a - b) }, baseMade: base.made, faces, tiles: sum("tiles"), bytes: sum("bytes") }) + "\n");
console.log(`済み：升 ${byTile.size}・${sum("bytes")} バイト → ${OUT}`);
