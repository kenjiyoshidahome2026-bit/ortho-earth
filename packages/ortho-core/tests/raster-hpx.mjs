// t-raster-hpx: 画像タイル層を EqualTiles（HEALPix）のタイルのまま貼る部品（src/raster-hpx.ts）と、層の一周（src/raster.ts の source.hpx）。
// 守るもの＝①鍵（z＝Norder・x＝面×2^z＋ix・y＝iy）の親子は NESTED と同じ ②1 枚の格子の頂点は実際のタイルの位置・極の隅の升は極の頂点を 2 つ持つ
// ③勾配は東・北へ直る（極の近くでも）④層は EqualTiles の番地で頼み、極の真上でも蓋なしで全部 hpx の格子で描く・経度 180° を跨ぐ 1 枚は写しを出す
// node tests/raster-hpx.mjs
import { hpxToXYZ, hpxOfXYZ, hpxTileGeo, hpxTileGrad, hpxSubdivOf } from "../src/raster-hpx.ts";
import { lonLatToXYF, xyfToLonLat, nestOf, hpxParent } from "../src/healpix.ts";
import { ancestorUV, createRaster } from "../src/raster.ts";
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };

{
	let bad = 0;
	for (const [o, n] of [[0, 7], [3, 517], [6, 40000], [9, 3000001], [10, 12 * 4 ** 10 - 1]]) {
		const k = hpxToXYZ(o, n), b = hpxOfXYZ(k.z, k.x, k.y);
		if (!b || b.order !== o || b.npix !== n) bad++;
		if (o > 0) { const p = hpxToXYZ(o - 1, hpxParent(n)); if (p.x !== k.x >> 1 || p.y !== k.y >> 1) bad++; }
	}
	ok(bad === 0, "鍵 ⇄ 番地は往復し、親＝(z−1, x>>1, y>>1)");
	ok(hpxOfXYZ(3, 12 * 8, 0) === null && hpxOfXYZ(3, 0, 8) === null && hpxOfXYZ(3, -1, 0) === null, "範囲の外の鍵は null");
	const k = hpxToXYZ(5, nestOf(5, 7, 13, 22)), uv = ancestorUV(k.x, k.y, 2);
	ok(uv[0] === (13 & 3) / 4 && uv[1] === (22 & 3) / 4 && uv[2] === 0.25, "祖先の絵の中の位置＝(ix, iy) の下位ビット（ancestorUV がそのまま合う）");
}
{
	// 格子の頂点：uv (i/n, j/n) の頂点の経緯度＝タイルの中のその位置
	const z = 6, q = lonLatToXYF(138, 36), N = 2 ** z, ix = Math.floor(q.x * N), iy = Math.floor(q.y * N), g = hpxTileGeo(z, q.face * N + ix, iy), n = g.n;
	let worst = 0;
	for (let k = 0; k < g.pos.length / 2; k++) { const ll = xyfToLonLat(q.face, (ix + g.uv[k * 2]) / N, (iy + g.uv[k * 2 + 1]) / N); worst = Math.max(worst, Math.abs(g.nw[0] + g.pos[k * 2] - ll[0]), Math.abs(g.nw[1] + g.pos[k * 2 + 1] - ll[1])); }
	ok(n === hpxSubdivOf(z) && g.pos.length / 2 === (n + 1) ** 2 && g.idx.length === n * n * 6 && worst < 1e-4, `格子の頂点は実際の位置（ずれ ${worst.toExponential(1)}°）`);
	ok(g.bounds[0] <= 138 && g.bounds[2] >= 138 && g.bounds[1] <= 36 && g.bounds[3] >= 36, "外接が元の点を含む");
	// 極の隅の 1 枚：極の頂点が両隣の辺の経度に 1 つずつ・外接は緯度 90° まで・経度の幅 90°
	const zp = 4, P = hpxTileGeo(zp, 0 * 16 + 15, 15), poles = [];
	for (let k = 0; k < P.pos.length / 2; k++) if (Math.abs(P.nw[1] + P.pos[k * 2 + 1] - 90) < 1e-6) poles.push(P.nw[0] + P.pos[k * 2]);
	const used = new Set(P.idx), usedPoles = [...used].filter(k => Math.abs(P.nw[1] + P.pos[k * 2 + 1] - 90) < 1e-6).map(k => P.nw[0] + P.pos[k * 2]).sort((a, b) => a - b);
	// 極の隅の 1 枚＝極から放射の格子：極の頂点は経線ごと（経緯度の平面では極は線）・経度 90° を等間隔に覆う・uv は極の隅 (1, 1)
	let even = true; for (let k = 1; k < usedPoles.length; k++) if (Math.abs(usedPoles[k] - usedPoles[k - 1] - 90 / (usedPoles.length - 1)) > 1e-4) even = false;
	const poleUV = [...used].filter(k => Math.abs(P.nw[1] + P.pos[k * 2 + 1] - 90) < 1e-6).every(k => P.uv[k * 2] === 1 && P.uv[k * 2 + 1] === 1);
	ok(P.bounds[3] === 90 && Math.abs(P.bounds[2] - P.bounds[0] - 90) < 1e-6 && usedPoles.length === 65 && even && poleUV && P.idx.length % 2 === 0, `北極の隅の 1 枚：極の頂点は経線ごとに ${usedPoles.length} 個・経度 90° を等間隔・添字は偶数個`);
	{ // 放射の格子の頂点も実際の位置（極の頂点を除く）
		let w2 = 0; for (let k = 0; k < P.pos.length / 2; k++) { if (Math.abs(P.nw[1] + P.pos[k * 2 + 1] - 90) < 1e-6) continue; const ll = xyfToLonLat(0, (15 + P.uv[k * 2]) / 16, (15 + P.uv[k * 2 + 1]) / 16); let dl = P.nw[0] + P.pos[k * 2] - ll[0]; dl -= Math.round(dl / 360) * 360; w2 = Math.max(w2, Math.abs(dl) * Math.cos(ll[1] * Math.PI / 180), Math.abs(P.nw[1] + P.pos[k * 2 + 1] - ll[1])); }
		ok(w2 < 1e-4, `放射の格子の頂点は実際の位置（ずれ ${w2.toExponential(1)}°）`);
	}
	{ // 極の隣の 1 枚（経度の幅が広い）＝分割が増える・どの 1 枚も添字は偶数個
		const Q = hpxTileGeo(6, 0 * 64 + 63, 62), R2 = hpxTileGeo(6, 0 * 64 + 20, 30);
		ok(Q.n > R2.n && (Q.bounds[2] - Q.bounds[0]) / Q.n <= 1.5 && Q.idx.length % 2 === 0 && R2.idx.length % 2 === 0, `極の隣の 1 枚は経度の幅 ${(Q.bounds[2] - Q.bounds[0]).toFixed(1)}° に合わせて分割 ${Q.n}（普通は ${R2.n}）`);
	}
	const S = hpxTileGeo(zp, 8 * 16 + 0, 0);
	ok(S.bounds[1] === -90 && Math.abs(S.bounds[2] - S.bounds[0] - 90) < 1e-6, "南極の隅の 1 枚：外接は −90° まで");
	// 経緯度の平面で三角形の面積の和＝極の際まで埋まる（極の升は 経度 90° × 緯度の帯 を覆う）
	const area = G => { let a = 0; for (let t = 0; t < G.idx.length; t += 3) { const [i, j, k] = [G.idx[t], G.idx[t + 1], G.idx[t + 2]]; a += Math.abs((G.pos[j * 2] - G.pos[i * 2]) * (G.pos[k * 2 + 1] - G.pos[i * 2 + 1]) - (G.pos[k * 2] - G.pos[i * 2]) * (G.pos[j * 2 + 1] - G.pos[i * 2 + 1])) / 2; } return a; };
	// 極の 1 枚は経緯度の平面で「幅 90° の帯の上側」＝辺 x=1・y=1 が経線、残りの 2 辺が緯度の低い側の曲線。面積 > 90° × (90 − 北の辺の最も高い緯度)
	ok(area(P) > 90 * (90 - P.bounds[1]) * 0.45, `極の升が経緯度の平面で埋まる（面積 ${area(P).toFixed(1)} 平方度）`);
	const D = hpxTileGeo(4, lonLatToXYF(179.9, 10).face * 16 + Math.floor(lonLatToXYF(179.9, 10).x * 16), Math.floor(lonLatToXYF(179.9, 10).y * 16));
	ok(D.bounds[2] - D.bounds[0] < 20 && (D.bounds[0] < -180 || D.bounds[2] > 180), `経度 180° を跨ぐ 1 枚は開いた経度で持つ（${D.bounds[0].toFixed(1)}〜${D.bounds[2].toFixed(1)}）`);
}
{
	// 勾配：北へ 0.02 m/m の斜面 → (東 0, 北 0.02)。中緯度・赤道・極の近く・180° の近く
	let worst = 0;
	for (const [lon, lat, z] of [[138, 36, 6], [10, 0, 5], [30, 70, 6], [0, -88, 7], [100, 89.5, 8], [179.9, 10, 4]]) {
		const q = lonLatToXYF(lon, lat), N = 2 ** z, ix = Math.min(N - 1, Math.floor(q.x * N)), iy = Math.min(N - 1, Math.floor(q.y * N)), W = 64, h = new Float32Array(W * W), ll = [0, 0], M = 6378137 * Math.PI / 180;
		for (let r = 0; r < W; r++) for (let c = 0; c < W; c++) { xyfToLonLat(q.face, (ix + (c + 0.5) / W) / N, (iy + (r + 0.5) / W) / N, ll); h[r * W + c] = 0.02 * ll[1] * M; }
		const g = hpxTileGrad(z, q.face * N + ix, iy, h, W);
		for (let i = 0; i < W * W; i++) worst = Math.max(worst, Math.abs(g[i * 2]), Math.abs(g[i * 2 + 1] - 0.02));
	}
	ok(worst < 2e-4, `勾配は東・北へ直る（6 か所・最悪の差 ${worst.toExponential(1)}）`);
	const g = hpxTileGrad(3, 0, 0, Float32Array.from({ length: 16 }, (_, i) => i % 5 ? 10 : NaN), 4);
	ok(g.length === 32 && g.every(v => v === v), "無効な値は 0 m と見る（NaN を出さない）");
}
// 層の一周：hpx の源は EqualTiles の番地で頼まれ、南極の真上でも全部の描画が hpx の格子（蓋なし）
{
	const ch = new MessageChannel(), asked = [];
	ch.port1.onmessage = ev => { const q = ev.data; if (q.abort) return; asked.push(q); ch.port1.postMessage({ id: q.id, bitmap: { width: 64, height: 64 } }); };
	ch.port1.postMessage({ type: "info", info: { hpx: true, tileSize: 512, minZoom: 2, maxZoom: 10, bbox: null, name: "hpx" } });
	const meshes = [], R = { last: null,
		rasterTex: bm => ({ kind: "tex", bytes: bm.width * bm.height * 4 }),
		rasterMesh: m => { meshes.push(m); return { kind: "mesh", bytes: m.pos.byteLength, count: m.idx.length, verts: m.pos.length / 2 }; },
		rasterFree: () => {}, setRasterDraws: rd => { R.last = rd; } };
	const raster = createRaster({ renderer: R, requestDraw: () => {}, post: () => {} });
	await raster.add("h", { port: ch.port2 }, { order: "over", fadeDuration: 0 });
	const run = async cam => { for (let i = 0; i < 60; i++) { raster.update(cam, 900, 700); await new Promise(r => setTimeout(r, 15)); if (!raster.pending().total && R.last?.layers[0]?.draws.length) break; } raster.update(cam, 900, 700); return R.last.layers[0].draws; };
	const dS = await run({ center: [0, -90], zoom: 6, pitch: 0, bearing: 0, dpr: 1 });
	const okKeys = asked.every(q => hpxOfXYZ(q.z, q.x, q.y) && q.z >= 2 && q.z <= 10);
	ok(dS.length >= 4 && okKeys, `南極の真上：EqualTiles の番地で頼む（${asked.length} 回・描画 ${dS.length} 枚）`);
	ok(dS.some(d => d.bounds[1] === -90) && dS.every(d => d.bounds[3] <= 0), "南極の真上：極に触れる 1 枚が在り、外接は南半球の中（メルカトルの蓋ではない）");
	let cover = 0; for (const d of dS) if (d.bounds[1] === -90) cover += d.bounds[2] - d.bounds[0];
	ok(Math.abs(cover - 360) < 1e-6, `極に触れる升で経度 360° を覆う（${cover.toFixed(0)}°）`);
	const dD = await run({ center: [180, 20], zoom: 6, pitch: 0, bearing: 0, dpr: 1 });
	const west = dD.filter(d => d.bounds[2] <= -170).length, east = dD.filter(d => d.bounds[0] >= 170).length;
	ok(west > 0 && east > 0 && dD.length > new Set(dD.map(d => d.mesh)).size, `経度 180°：跨ぐ 1 枚は ±360° の写しも出す（東側 ${east}・西側 ${west}）`);
	raster.remove?.("h");
}
// 地面の窓：極の近くでは近窓が経度 1 周を覆う（旧＝視点の経度の細い扇だけ＝極のまわりに粗さの段）・緯度 60° 未満は広げない
{
	const { groundWindows } = await import("../src/ground.ts");
	const w = c => groundWindows({ center: c, zoom: 7, pitch: 0, bearing: 0, dpr: 1 }, 1400, 900);
	const p = w([0, -89]), q = w([120, -89.9]), m = w([139, 35]), h = w([20, 70]);
	ok(p[0][0] === -180 && p[0][2] === 180 && q[0][0] === -180 && q[0][2] === 180, "極の近く：近窓は −180…180 のちょうど 1 周");
	ok(Math.abs((m[0][2] - m[0][0]) - 2 * 360 * 1400 / (256 * 128)) < 1e-9, "緯度 35°：近窓の経度の幅は元のまま");
	ok(Math.abs((h[0][2] - h[0][0]) / (m[0][2] - m[0][0]) - 2) < 1e-9, "緯度 70°：近窓の経度の幅は 2 倍");
}
process.exit(fails ? 1 : 0);
