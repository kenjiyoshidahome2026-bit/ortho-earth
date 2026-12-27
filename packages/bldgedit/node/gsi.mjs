#!/usr/bin/env node
// 地理院ベクターの建物の足形（EqualTiles の束 gsi-japan-buildings・Norder 13・1 棟は 1 枚に丸ごと）を、経緯度の枠で切り出す。
//   node gsi.mjs --box=西,南,東,北 --out=<JSON> [--gsi=<束の根>]    出力＝[[輪, 穴, …], …]（経緯度・輪は閉じない）
// 束の緯度は geodetic で、建物の束（authalic）と版が違う＝同じプロセスでは読めないので、別のプロセスにして経緯度で渡す。
process.env.HPX_AUTHALIC = "0";
import fs from "node:fs";
const { openDir } = await import("./store.mjs"), { cellOf, lonLatToNest, hpxLatMismatch } = await import("../../ortho-core/src/healpix.ts"), { hpxTilePointLonLat } = await import("../../ortho-core/src/healpixvt.ts"), { decodeMVT } = await import("../../ortho-core/src/decode.ts");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d, [W, S, E, N] = opt("box").split(",").map(Number), dir = openDir(opt("gsi", "https://r2.equaltiles.org/GIS/hpx/gsi-japan-buildings/"));
const idx = await dir.json("index.json"); if (!idx) throw new Error("地理院の建物の束が見つからない"); const bad = hpxLatMismatch(idx.lat, idx.ellipsoid); if (bad) throw new Error(bad);
const O = idx.maxOrder, pm = new Map(), out = [], ids = new Set(), step = 0.0012; for (let y = S; y <= N + step; y += step) for (let x = W; x <= E + step; x += step) ids.add(lonLatToNest(x, y, O));
for (const n of ids) {
	const c = cellOf(O, n), f = idx.faces.find(f => f.face === c.face); if (!f) continue; if (!pm.has(c.face)) pm.set(c.face, await dir.pmtiles(f.file, idx.made));
	const t = await pm.get(c.face).get(O, c.ix, c.iy), L = t && decodeMVT(new Uint8Array(t.data)).buildings; if (!L) continue;
	for (const g of L.features) {
		if (g.type !== "Polygon" && g.type !== 3) continue; const q = g.geom.coords, polys = []; let s = 0, sign = 0;
		for (const e of g.geom.ends) {
			const r = []; for (let i = s; i + 1 < e; i += 2) { const p = hpxTilePointLonLat(O, n, q[i], q[i + 1], L.extent, [0, 0]); r.push([p[0], p[1]]); } s = e;
			if (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1]) r.pop(); if (r.length < 3) continue;
			let a = 0; r.forEach((p, i) => { const w = r[(i + 1) % r.length]; a += (p[0] - r[0][0]) * (w[1] - r[0][1]) - (w[0] - r[0][0]) * (p[1] - r[0][1]); }); sign ||= Math.sign(a);
			if (Math.sign(a) === sign) polys.push([r]); else polys.at(-1)?.push(r);
		}
		out.push(...polys);
	}
}
for (const p of pm.values()) p.close?.(); fs.writeFileSync(opt("out"), JSON.stringify(out)); console.log(`地理院の足形 ${out.length} 棟`);
