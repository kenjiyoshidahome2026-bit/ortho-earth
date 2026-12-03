// t-ground-tile-col: 地面の色をタイルごとの絵に焼く部品（src/ground-tile-col.ts・シェーダ hpxTileUV の JS 版）と WGSL の文面。
// 守るもの＝①経緯度 → タイルの上の位置は HEALPix の正しい写し（lonLatToXYF と同じ）・極の際も赤道も ±180° も
// ②面の縁を越えた点も途切れず続く（隣の面に丸められた縁の頂点で三角形が裂けない）③反対側・反対の極の点は有効 0
// ④外接は経度を面の中心からの差で持ち、極に触れる 1 枚は 1 周・束の選びは経度 1 周ずれても当たる ⑤シェーダの派生の錨が当たる
// node tests/ground-tile-col.mjs
import { groundTileGeo, bbHits, hpxTileUV, faceCenterLon } from "../src/ground-tile-col.ts";
import { lonLatToXYF, lonLatToNest, xyfToLonLat, nestOf } from "../src/healpix.ts";
const W = await import("../src/gpu/wgsl.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const wrap = d => d - 360 * Math.floor((d + 180) / 360);

{	// ① 正しい写し：乱数の点を、その点を含む order 10 のタイルで
	let bad = 0, maxE = 0, seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
	for (let i = 0; i < 4000; i++) {
		const lon = rnd() * 360 - 180, lat = i < 300 ? (i % 2 ? 1 : -1) * (89.9 + rnd() * 0.0999) : Math.asin(rnd() * 2 - 1) * 180 / Math.PI;
		const o = 10, n = 2 ** o, t = groundTileGeo(o, lonLatToNest(lon, lat, o)), f = lonLatToXYF(lon, lat);
		const r = hpxTileUV(wrap(lon - t.cLon), lat, t.face, n, t.ix, t.iy);
		const e = Math.max(Math.abs(r[0] - (f.x * n - t.ix)), Math.abs(r[1] - (f.y * n - t.iy)));
		if (!(e < 1e-6) || r[2] !== 1 || r[0] < -1e-6 || r[0] > 1 + 1e-6 || r[1] < -1e-6 || r[1] > 1 + 1e-6) bad++;
		maxE = Math.max(maxE, e);
	}
	ok(bad === 0, `経緯度 → タイルの上の位置は lonLatToXYF と同じ（極の際・4000 点・最大差 ${maxE.toExponential(1)} タイル）`);
}
{	// ② 面の縁を越えても続く：面の縁の点を隣の面側へ少し出しても、位置は縁の値から滑らかに出るだけ
	let bad = 0;
	for (const face of [0, 1, 5, 6, 9, 11]) for (const [x, y] of [[0, 0.3], [1, 0.6], [0.4, 0], [0.7, 1], [0.5, 0.5]]) {
		const ll = xyfToLonLat(face, x, y), r = hpxTileUV(wrap(ll[0] - faceCenterLon(face)), ll[1], face, 1, 0, 0);
		if (Math.abs(r[0] - x) > 1e-9 || Math.abs(r[1] - y) > 1e-9) bad++;
		const r2 = hpxTileUV(wrap(ll[0] + 0.01 - faceCenterLon(face)), ll[1] + 0.01, face, 1, 0, 0);
		if (Math.hypot(r2[0] - r[0], r2[1] - r[1]) > 1e-3 || r2[2] !== 1) bad++;
	}
	ok(bad === 0, "面の縁（隣の面に丸められる頂点）でも同じ面の式で続く＝三角形が裂けない");
}
{	// ③ 遠い点は有効 0
	const t = groundTileGeo(9, nestOf(9, 0, 511, 511));   // 北極の隅
	ok(hpxTileUV(180, 60, 0, 512, 511, 511)[2] === 0, "反対側の経度（面の中心から 180°）は有効 0");
	ok(hpxTileUV(0, -80, 0, 512, 511, 511)[2] === 0 && hpxTileUV(0, 80, 8, 512, 0, 0)[2] === 0, "反対の極の冠の点は有効 0");
	// 北極の隅の 1 枚：隣の象限の極の近くの点はタイルの外へ出る（極を回り込んで重ならない）
	let inside = 0;
	for (let d = -135; d <= 135; d += 5) { const r = hpxTileUV(d, 89.99, 0, 512, 511, 511); if (r[2] && r[0] >= 0 && r[0] <= 1 && r[1] >= 0 && r[1] <= 1 && Math.abs(d) > 46) inside++; }
	ok(inside === 0 && t.ring, "極の隅の 1 枚に、隣の象限の点は入らない・外接は 1 周");
}
{	// ④ 外接と束の選び
	const o = 9, lon = 179.95, lat = 10, t = groundTileGeo(o, lonLatToNest(lon, lat, o));
	ok(!t.ring && t.bb[2] - t.bb[0] < 1 && t.bb[0] <= wrap(lon - t.cLon) && t.bb[2] >= wrap(lon - t.cLon), "±180° の近くの 1 枚の外接は狭いまま（経度は面の中心からの差）");
	const dl = wrap(-179.9 - t.cLon);
	ok(bbHits(t, dl - 0.05, 9.9, dl + 0.05, 10.1) && bbHits(t, dl - 0.05 + 360, 9.9, dl + 0.05 + 360, 10.1) && !bbHits(t, dl + 20, 9.9, dl + 21, 10.1), "束の外接は 1 周ずれていても当たり、離れた束は外す");
}
{	// ⑤ シェーダの文面
	ok(W.RASTER_TILE_WGSL.includes("hpxTileUV(A.off.xy + a_delta, A.off.z, A.off.w, A.p.yz)") && W.ATLAS_FILL_TILE_WGSL.includes("hpxTileUV(A.off.xy + a_delta, A.off.z, A.off.w, A.p.zw)"), "画像と塗りの焼きは面の座標へ写す");
	const md = W.mdFillWgsl(W.ATLAS_FILL_TILE_WGSL, "AFOut", "t");
	ok(md.includes("let a_delta = a_tile + a_delta0") && md.includes("hpxTileUV("), "md（常駐プール）の派生も掛かる");
	const s = W.terrTileWgsl(), fs = s.slice(s.indexOf("@fragment fn fs("));
	ok(s.includes("@group(3) @binding(2) var gColTex") && fs.includes("textureDimensions(gColTex, 0).x > 1u") && fs.includes("textureSample(gColTex, gColSamp, in.tuv)"), "タイルの地面は焼いた絵から色を引き、焼く前（1×1）は地面アトラスから");
}
process.exit(fails ? 1 : 0);
