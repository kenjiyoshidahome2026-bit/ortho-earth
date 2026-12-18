// t-tilelocal: 基図の頂点をタイルの中の 16 bit で運び GPU が位置の格子で経緯度へ直す（tilelocal.ts・2026-12-18）の検定。
// 守るもの：(1) 元の整数の座標（extent 4096）は量子化で誤差 0 (2) 格子で直した位置と本来の写しの差が小さい（極の面の境 41.94° を通るタイルも）
//          (3) 隣のタイルと共有する縁の点は両側で同じ経緯度になる (4) 範囲の外は収まらないと言う
import { quantTileLocal, tileCtl, ctlLL, tileLocalFits } from "../src/tilelocal.ts";
import { hpxTileProj, healpixGrid } from "../src/tilegrid.ts";
import { lonLatToNest, hpxNeighbors } from "../src/healpix.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
const deq = q => [(q & 0xffff) / 16384 - 1, (q >>> 16) / 16384 - 1];

let bad = 0;
for (let px = -4096; px < 3 * 4096 - 1; px += 7) { const u = px / 4096, [a] = deq(quantTileLocal(u, 0)); if (a !== u) bad++; }
ok(bad === 0, "extent 4096 の整数の座標は 16 bit に誤差 0 で載る（[-1, 3)）");
ok(tileLocalFits([-1, 0, 1, 2.9]) && !tileLocalFits([3]) && !tileLocalFits([-1.0001]) && !tileLocalFits([NaN]), "範囲の外・NaN は収まらない");

const M = 111320;   // 度→m（緯度方向・経度は cos を掛ける）
const errOf = (order, lon, lat) => {
	const t = { order, npix: lonLatToNest(lon, lat, order) }, o = healpixGrid.origin(t), ex = hpxTileProj(t).toLonLat(4096, o[0], o[1]);
	const ctl = tileCtl(ex, 4096), a = [0, 0], b = new Float64Array(2), c = Math.cos(lat * Math.PI / 180);
	let mx = 0;
	for (let j = 0; j <= 64; j++) for (let i = 0; i <= 64; i++) {
		const u = i / 64, w = j / 64; ex(u * 4096, (1 - w) * 4096, a, 0); ctlLL(ctl, u, w, b, 0);
		mx = Math.max(mx, Math.hypot((a[0] - b[0]) * M * c, (a[1] - b[1]) * M));
	}
	return mx;
};
for (const [order, lim] of [[4, 400], [8, 0.5], [12, 0.01]]) {
	const e0 = errOf(order, 139.767, 35.681), e1 = errOf(order, 12.5, 41.94), e2 = errOf(order, -70, -41.94);
	ok(Math.max(e0, e1, e2) < lim, `order ${order}：格子で直した位置の差 東京 ${e0.toFixed(3)} m・41.94°N ${e1.toFixed(3)} m・41.94°S ${e2.toFixed(3)} m（< ${lim} m）`);
}

// 隣のタイルと共有する縁の点（東京 N12 と隣 8 枚）：同じ地点を両側の格子で直すと同じ経緯度（f32 の桁）
{
	const order = 12, home = lonLatToNest(139.767, 35.681, order), th = { order, npix: home };
	const oh = healpixGrid.origin(th), exH = hpxTileProj(th).toLonLat(4096, oh[0], oh[1]), cH = tileCtl(exH, 4096);
	let worst = 0, n = 0;
	for (const nb of hpxNeighbors(order, home)) {
		if (nb < 0) continue;
		const tn = { order, npix: nb }, on = healpixGrid.origin(tn), exN = hpxTileProj(tn).toLonLat(4096, on[0], on[1]), cN = tileCtl(exN, 4096);
		// 家のタイルの縁の点を経緯度にし、それが隣のタイルの縁（0 か 1）に乗る所を隣の写しで探す＝格子の縁の点で照合
		for (let k = 0; k <= 16; k++) for (const [u, w] of [[k / 16, 0], [k / 16, 1], [0, k / 16], [1, k / 16]]) {
			const a = new Float64Array(2); ctlLL(cH, u, w, a, 0); const lon = a[0] + oh[0], lat = a[1] + oh[1];
			for (let kk = 0; kk <= 16; kk++) for (const [uu, ww] of [[kk / 16, 0], [kk / 16, 1], [0, kk / 16], [1, kk / 16]]) {
				const b = new Float64Array(2); ctlLL(cN, uu, ww, b, 0);
				const d = Math.hypot((b[0] + on[0] - lon) * M * Math.cos(lat * Math.PI / 180), (b[1] + on[1] - lat) * M);
				if (d < 0.05) { worst = Math.max(worst, d); n++; }
			}
		}
	}
	ok(n > 20 && worst < 0.002, `隣と共有する縁の格子点 ${n} 組が同じ所（最大 ${(worst * 1000).toFixed(2)} mm）`);
}
if (fails) { console.error(`${fails} failed`); process.exit(1); }
console.log("t-tilelocal: ok");
