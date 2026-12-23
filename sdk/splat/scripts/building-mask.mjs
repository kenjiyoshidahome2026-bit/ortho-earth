#!/usr/bin/env node
// 建物の束（EqualTiles・MLT／MVT）から「建物のある升」（Norder --order）の一覧を作る（2026-12-24・静岡市の円盤の束で山間部を粗くするため・Kenji「2 m にまとめる」）。
//   使い方：HPX_AUTHALIC=1 node sdk/splat/scripts/building-mask.mjs <建物の束の index.json の URL か dir> <out.json> --bounds=w,s,e,n [--order=15] [--dilate=1]
//   束の一番細かい段のタイルのうち --bounds にかかる物を全部読み、どの層でも多角形・メッシュの頂点が落ちる升に印を付ける（建物は重心のタイルに丸ごと入る＝頂点はタイルの外にも出る・面の座標で数える）。
//   --dilate＝印の升のまわり何升まで印を広げるか（境の木と屋根を粗くしない）。出力＝{ order, cells: ["face/ix/iy", …] }。
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { register } from "node:module";
import { lonLatToXYF, hpxLatMismatch } from "../../../packages/ortho-core/src/healpix.ts";
import { openPMTiles } from "../../../packages/ortho-core/scripts/lib/pm-read.mjs";
register("../../../packages/tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../../packages/tile-formats/src/mlt.ts");
const { VectorTile } = await import("@mapbox/vector-tile").catch(() => ({}));
const Pbf = (await import("pbf").catch(() => ({}))).default;

const args = process.argv.slice(2), [SRC, OUT] = args.filter(a => !a.startsWith("--")), opt = (k, d) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const ORDER = +opt("order", 15), DIL = +opt("dilate", 1), B = opt("bounds")?.split(",").map(Number);
if (!SRC || !OUT || !B || B.length !== 4) { console.error("usage: building-mask.mjs <buildings index.json | dir> <out.json> --bounds=w,s,e,n"); process.exit(1); }
const remote = /^https?:\/\//.test(SRC), base = remote ? SRC.replace(/index\.json$/, "").replace(/\/?$/, "/") : SRC;
const ix = remote ? await (await fetch(base + "index.json")).json() : JSON.parse(readFileSync(join(base, "index.json"), "utf8"));
const lm = hpxLatMismatch(ix.lat, ix.ellipsoid); if (lm) { console.error(lm); process.exit(1); }
const Z = ix.maxOrder, K = 2 ** Z, D = 2 ** (ORDER - Z); if (D < 1) throw new Error(`束の段 ${Z} が --order ${ORDER} より細かい`);
// bounds にかかる Z のタイル
const want = new Map(), p = { face: 0, x: 0, y: 0 }, N = 200;
for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) { lonLatToXYF(B[0] + (B[2] - B[0]) * i / N, B[1] + (B[3] - B[1]) * j / N, p); const tx = Math.floor(p.x * K), ty = Math.floor(p.y * K); for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) want.set(`${p.face}/${tx + dx}/${ty + dy}`, [p.face, tx + dx, ty + dy]); }
const cells = new Set(), pms = new Map(); let nT = 0, nF = 0;
const mark = (face, gx, gy) => { for (let dx = -DIL; dx <= DIL; dx++) for (let dy = -DIL; dy <= DIL; dy++) cells.add(`${face}/${gx + dx}/${gy + dy}`); };
for (const [face, tx, ty] of want.values()) {
	const f = ix.faces.find(q => q.face === face); if (!f) continue;
	let pm = pms.get(face); if (!pm) pms.set(face, pm = await openPMTiles(remote ? base + f.file : join(base, f.file)));
	const t = await pm.get(Z, tx, ty); if (!t) continue; nT++;
	const layers = ix.format === "mlt" ? decodeMLT(new Uint8Array(t.data)) : null;
	const each = (extent, x, y) => mark(face, Math.floor((tx + x / extent) * D), Math.floor((ty + y / extent) * D));
	if (layers) for (const L of Object.values(layers)) for (const ft of L.features) {
		if (ft.type !== "Polygon" && !ft.geom.mesh) continue; nF++; const c = ft.geom.coords;
		for (let k = 0; k < c.length; k += 2) each(L.extent, c[k], c[k + 1]);
	}
	else {
		if (!VectorTile || !Pbf) throw new Error("MVT の束には @mapbox/vector-tile と pbf が要る");
		const vt = new VectorTile(new Pbf(t.data));
		for (const name in vt.layers) { const L = vt.layers[name]; for (let i = 0; i < L.length; i++) { const ft = L.feature(i); if (ft.type !== 3) continue; nF++; for (const ring of ft.loadGeometry()) for (const q of ring) each(L.extent, q.x, q.y); } }   // EqualTiles の MVT も y は上向き（iy の向き）のまま書いてある（healpixvt.ts）
	}
}
writeFileSync(OUT, JSON.stringify({ order: ORDER, source: base, bounds: B, cells: [...cells].sort() }) + "\n");
console.log(`束の段 ${Z}・タイル ${nT}・建物 ${nF} → 升 ${cells.size}（Norder ${ORDER}・広げ ${DIL}）`);
