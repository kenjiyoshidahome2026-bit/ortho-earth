// 画像タイル層を HEALPix（EqualTiles）のタイルのまま貼る時の部品（2026-12-03・docs/design/healpix.md §9.2）。
// 標高から作る絵（段彩・陰影）を、メルカトルのタイルへ引き直さずに EqualTiles の番地（Norder, Npix）のまま描く＝緯度 85° の先も極まで同じ作りで届く。
// 画像タイル層（raster.ts）の在庫・祖先の部分 uv・到着フェードは z/x/y の鍵のまま使う：
//   z＝Norder・x＝面 × 2^z ＋ ix・y＝iy。親＝(z−1, x>>1, y>>1)（NESTED の親と同じ）・祖先の中の位置＝(x, y) の下位ビット（ancestorUV がそのまま合う）。
//   絵の向き＝列が ix・行が iy（EqualTiles の標高タイルと同じ）。
// DOM にも GPU にも触れない純関数。
import { cellOf, nestOf, xyfToLonLat } from "./healpix.ts";
import { BODY_A_M } from "./ellipsoid.ts";   // 天体の大きさ（地球は今までの値・月は 1737.4 km）

/** EqualTiles の番地 → 画像タイル層の鍵 */
export function hpxToXYZ(order: number, npix: number): { z: number; x: number; y: number } {
	const c = cellOf(order, npix);
	return { z: order, x: c.face * 2 ** order + c.ix, y: c.iy };
}
/** 画像タイル層の鍵 → EqualTiles の番地（面と面内の升目も）。範囲の外は null */
export function hpxOfXYZ(z: number, x: number, y: number): { order: number; npix: number; face: number; ix: number; iy: number } | null {
	const n = 2 ** z, face = Math.floor(x / n), ix = x - face * n;
	if (!(z >= 0) || face < 0 || face > 11 || y < 0 || y >= n) return null;
	return { order: z, npix: nestOf(z, face, ix, y), face, ix, iy: y };
}
/** 1 枚を何分割の格子で貼るか（粗い段ほど辺が曲がる＝細かく） */
export const hpxSubdivOf = (z: number): number => z < 2 ? 32 : z < 5 ? 16 : 8;

export interface HpxTileGeo {
	/** 頂点の基準＝[経度の最小, 緯度の最大]（度） */
	nw: [number, number];
	/** 外接の [西, 南, 東, 北]（度）。経度は中心の経度から ±180° に開いた値＝東が 180 を越える・西が −180 を下回ることがある（呼び手が ±360 の写しも出す） */
	bounds: [number, number, number, number];
	/** 頂点＝nw からの (経度の差, 緯度の差) 度・uv＝絵の上の位置（u＝ix の向き・v＝iy の向き）・idx＝三角形 */
	pos: Float32Array; uv: Float32Array; idx: Uint16Array; n: number;
}

/** 1 枚の貼り方。地面の窓は経緯度の平面＝三角形の中は経緯度で線形に補間される。極に近い 1 枚は経度の幅が広く、辺が経緯度の平面で大きく曲がるので：
 *   ・極に触れない 1 枚＝格子 (n+1)²。n は経度の幅に合わせて増やす（1 区間が約 1.5° 以内・上限 64）
 *   ・極の隅の 1 枚＝極から放射の格子（経線 K 本 × 輪 M 本）。経線は経緯度の平面でまっすぐ・極は経線ごとに頂点を持つ（経緯度の平面では極は 1 点でなく線）＝極の際まで正しく埋まる
 *  添字の数は偶数に揃える（Uint16 の添字バッファは 4 バイトの倍数で上げる） */
export function hpxTileGeo(z: number, x: number, y: number, n0 = hpxSubdivOf(z)): HpxTileGeo | null {
	const t = hpxOfXYZ(z, x, y);
	if (!t) return null;
	const N = 2 ** z, ll = [0, 0], Wt = 1 / N, x0 = t.ix / N, y0 = t.iy / N;
	const lon0 = xyfToLonLat(t.face, (t.ix + 0.5) / N, (t.iy + 0.5) / N, ll)[0];
	const near = (lo: number): number => { while (lo - lon0 > 180) lo -= 360; while (lo - lon0 < -180) lo += 360; return lo; };
	const north = t.face < 4 && t.ix === N - 1 && t.iy === N - 1, south = t.face >= 8 && t.ix === 0 && t.iy === 0;
	const lon: number[] = [], lat: number[] = [], uv: number[] = [], idx: number[] = [];
	let n = n0;
	if (north || south) {
		// 極の隅 p から、面の座標で p ＋ t·((1−s)·ax, s·ay)（ax・ay＝タイルの内向き）。s＝一定の線が経線・t の上限＝タイルの辺（Wt ÷ max(s, 1−s)）
		const K = 64, M = 16, sg = north ? -1 : 1, p = north ? 1 : 0;
		n = K;
		for (let i = 0; i <= K; i++) {
			const s = i / K, tmax = Wt / Math.max(s, 1 - s);
			for (let m = 0; m <= M; m++) {
				const tt = m / M * tmax, xf = p + sg * tt * (1 - s), yf = p + sg * tt * s;
				if (m === 0) xyfToLonLat(t.face, p + sg * tmax * 0.5 * (1 - s), p + sg * tmax * 0.5 * s, ll); else xyfToLonLat(t.face, Math.max(0, Math.min(1, xf)), Math.max(0, Math.min(1, yf)), ll);
				lon.push(near(ll[0])); lat.push(m === 0 ? (north ? 90 : -90) : ll[1]);
				uv.push(Math.max(0, Math.min(1, (xf - x0) / Wt)), Math.max(0, Math.min(1, (yf - y0) / Wt)));
			}
		}
		for (let i = 0; i < K; i++) for (let m = 0; m < M; m++) { const a = i * (M + 1) + m, b = a + 1, c = a + M + 1, d = c + 1; idx.push(a, b, c, b, d, c); }
	} else {
		// 経度の幅（隅と辺の中点）に合わせて分割を増やす
		let w0 = Infinity, e0 = -Infinity;
		for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0, 0.5], [1, 0.5], [0.5, 1]]) { const lo = near(xyfToLonLat(t.face, x0 + u * Wt, y0 + v * Wt, ll)[0]); if (lo < w0) w0 = lo; if (lo > e0) e0 = lo; }
		while (n < 64 && (e0 - w0) / n > 1.5) n *= 2;
		for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
			xyfToLonLat(t.face, x0 + i / n * Wt, y0 + j / n * Wt, ll);
			lon.push(near(ll[0])); lat.push(ll[1]); uv.push(i / n, j / n);
		}
		for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i, b = a + 1, c = a + n + 1, d = c + 1; idx.push(a, b, c, b, d, c); }
	}
	if (idx.length & 1) idx.push(0, 0, 0);
	let w = Infinity, e = -Infinity, so = Infinity, no = -Infinity;
	for (let k = 0; k < lon.length; k++) { if (lon[k] < w) w = lon[k]; if (lon[k] > e) e = lon[k]; if (lat[k] < so) so = lat[k]; if (lat[k] > no) no = lat[k]; }
	const pos = new Float32Array(lon.length * 2);
	for (let k = 0; k < lon.length; k++) { pos[k * 2] = lon[k] - w; pos[k * 2 + 1] = lat[k] - no; }
	return { nw: [w, no], bounds: [w, so, e, no], pos, uv: Float32Array.from(uv), idx: Uint16Array.from(idx), n };
}

const M_PER_DEG = BODY_A_M * Math.PI / 180;
/** 1 枚（z, x, y の鍵・幅 W）の標高 h（列＝ix・行＝iy）→ 画素ごとの勾配（東, 北・m/m）＝陰影の材料。
 *  タイルの格子の軸（ix＝北東寄り・iy＝北西寄り）は東西南北に沿わないので、画素の 1 歩が東・北へ何 m 進むか（局所のヤコビアン）で直す。
 *  ヤコビアンは 64 画素ごとの格子で取って線形に補間（極に近い 1 枚＝緯度 84° より先は、東の向きが速く回るので画素ごと）。縁の画素は片側の差（隣のタイルは見ない）。無効な値（NaN）は 0 m */
export function hpxTileGrad(z: number, x: number, y: number, h: ArrayLike<number>, W: number): Float32Array | null {
	const t = hpxOfXYZ(z, x, y);
	if (!t) return null;
	const N = 2 ** z, out = new Float32Array(W * W * 2), a = [0, 0], b = [0, 0];
	// 画素 (pc, pr)（小数）での、列 1 歩・行 1 歩の (東, 北) m → j[0..3]＝(列の東, 列の北, 行の東, 行の北)
	const jac = (pc: number, pr: number, j: number[] | Float64Array, o: number): void => {
		const u = (t.ix + (pc + 0.5) / W) / N, v = (t.iy + (pr + 0.5) / W) / N, d = 0.25 / (W * N);
		for (let k = 0; k < 2; k++) {
			xyfToLonLat(t.face, u + (k ? 0 : d), v + (k ? d : 0), a); xyfToLonLat(t.face, u - (k ? 0 : d), v - (k ? d : 0), b);
			let dl = a[0] - b[0]; if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;
			const c = Math.cos((a[1] + b[1]) * 0.5 * Math.PI / 180);
			j[o + k * 2] = dl * c * M_PER_DEG * 2; j[o + k * 2 + 1] = (a[1] - b[1]) * M_PER_DEG * 2;   // 0.5 画素の差 → 1 画素あたり
		}
	};
	const G = Math.max(1, W >> 6), S = W / G, grid = new Float64Array((G + 1) * (G + 1) * 4);
	xyfToLonLat(t.face, (t.ix + 0.5) / N, (t.iy + 0.5) / N, a);
	const exact = Math.abs(a[1]) > 84 - 60 / N;   // 極に近い 1 枚（粗い段は広いので早めに）
	if (!exact) for (let gy = 0; gy <= G; gy++) for (let gx = 0; gx <= G; gx++) jac(Math.min(W - 1, gx * S), Math.min(W - 1, gy * S), grid, (gy * (G + 1) + gx) * 4);
	const at = (c: number, r: number): number => { const q = h[r * W + c]; return q === q ? q : 0; }, J = [0, 0, 0, 0];
	for (let r = 0; r < W; r++) {
		const r0 = r > 0 ? r - 1 : r, r1 = r < W - 1 ? r + 1 : r, gy = Math.min(G - 1, Math.floor(r / S)), fy = Math.min(1, (r - gy * S) / S);
		for (let c = 0; c < W; c++) {
			const c0 = c > 0 ? c - 1 : c, c1 = c < W - 1 ? c + 1 : c;
			const hc = (at(c1, r) - at(c0, r)) / (c1 - c0 || 1), hr = (at(c, r1) - at(c, r0)) / (r1 - r0 || 1);
			if (exact) jac(c, r, J, 0);
			else {
				const gx = Math.min(G - 1, Math.floor(c / S)), fx = Math.min(1, (c - gx * S) / S), p = (gy * (G + 1) + gx) * 4, q = p + (G + 1) * 4;
				for (let k = 0; k < 4; k++) J[k] = (grid[p + k] * (1 - fx) + grid[p + 4 + k] * fx) * (1 - fy) + (grid[q + k] * (1 - fx) + grid[q + 4 + k] * fx) * fy;
			}
			// (hc, hr) = [[列の東, 列の北], [行の東, 行の北]] · (東の勾配, 北の勾配)
			const det = J[0] * J[3] - J[1] * J[2], o = (r * W + c) * 2;
			if (Math.abs(det) > 1e-9) { out[o] = (hc * J[3] - hr * J[1]) / det; out[o + 1] = (hr * J[0] - hc * J[2]) / det; }
		}
	}
	return out;
}
