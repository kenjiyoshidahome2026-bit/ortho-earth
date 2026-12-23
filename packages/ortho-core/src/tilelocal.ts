// 基図の頂点を「タイルの中の 16 bit の整数」で運び、経緯度へは GPU が直す（2026-12-18・Kenji「GPUでチューンしてください」）。
// EqualTiles（HEALPix）のタイルだけ。組み立て（build.ts）は頂点ごとに経緯度を計算しない＝タイルの中の座標（面の向き・0〜1）のまま書き、
// タイルごとに 1 枚、位置の格子（ctl・(K+1)² 点の「タイルの原点からの経緯度の差」・CPU が f64 で）を添える。
// 描く側（WebGPU）は頂点の整数を格子の升の中で補って経緯度の差に直す。地面の 1 枚（hpxdem.ts の ctl）と同じ考え方・同じ補い方。
//
// 座標：t＝(u, w)＝(px / extent, 1 − py / extent)＝面の向き（hpxToTileFrame が裏返した y を戻す）。タイルの外（MVT の余白・丸ごとの多角形）も [−1, 3) まで持つ（収まらないタイルは経緯度の差のまま＝build.ts）。
// 補い方：升を逆対角（(1,0)–(0,1)）で 2 つの三角形に割って一次。極の面では赤道域と極域の境（等積緯度 asin(2/3)≒ 測地 41.94°）が面の逆対角（x＋y＝1）を通り、
// 写像の傾きがそこで折れる＝境は格子点を通る逆対角の線＝三角形の辺に乗る（双一次だとタイル幅の 0.85% ずれる）。K＝16 で、境の上でも order 6 で 1.8 m・order 8 で 11 cm・order 10 で 1 cm。
// 量子化：u16 ＝ (t + 1) × 16384＝タイル幅の 1/16384＝元の刻み（extent 4096）の 1/4＝元の整数の座標は誤差 0。細分・切り口の点だけ丸める（order 12 のタイル≒ 1.6 km で ±5 cm 以下）。
// 隣のタイルと共有する縁の点：縁の上の格子は両側で同じ点・縁に沿っては一次＝同じ所に描かれる（f32 の桁まで）

/** 位置の格子の升の数（一辺）。点は (K+1)² */
export const TILE_CTL_K = 16;
const QK = 16384;   // 1 単位＝タイル幅の 1/16384＝4096 の刻みの 1/4（元の整数の座標はそのまま載る＝丸めの誤差 0）・範囲 [-1, 3)

/** 升を逆対角で割った三角形の一次。p00＝(a, b)・p10＝(a＋1, b)・p01＝(a, b＋1)・p11＝(a＋1, b＋1)、(fx, fy)＝升の中の位置（外へはみ出せば同じ三角形で延ばす） */
export function ctlTriLerp(p00: number, p10: number, p01: number, p11: number, fx: number, fy: number): number {
	return fx + fy <= 1 ? p00 + fx * (p10 - p00) + fy * (p01 - p00) : p11 + (1 - fx) * (p01 - p11) + (1 - fy) * (p10 - p11);
}

/** タイルの位置の格子：exact＝MVT の枠の点 (px, py) → 経緯度の差（原点から）の写し手（TileProj.toLonLat）。戻り＝[(K+1)²]×(Δ経度, Δ緯度)（f32）・並び＝b（w）が行・a（u）が列 */
export function tileCtl(exact: (px: number, py: number, out: number[], oi: number) => void, extent: number, K = TILE_CTL_K): Float32Array {
	const N = K + 1, out = new Float32Array(N * N * 2), t = [0, 0];
	for (let b = 0; b < N; b++) for (let a = 0; a < N; a++) {
		exact((a / K) * extent, extent - (b / K) * extent, t, 0);
		const r = (b * N + a) * 2; out[r] = t[0]; out[r + 1] = t[1];
	}
	return out;
}

/** タイルの中の座標 (u, w) → 経緯度の差（原点から）。GPU（TILE_LOCAL_WGSL の tileLL）と同じ補い方 */
export function ctlLL(ctl: ArrayLike<number>, u: number, w: number, out: { [i: number]: number }, oi = 0, K = TILE_CTL_K): void {
	const N = K + 1, x = u * K, y = w * K, a = Math.min(K - 1, Math.max(0, Math.floor(x))), b = Math.min(K - 1, Math.max(0, Math.floor(y))), fx = x - a, fy = y - b;
	const r = (b * N + a) * 2, r1 = r + 2, r2 = r + N * 2, r3 = r2 + 2;
	out[oi] = ctlTriLerp(ctl[r], ctl[r1], ctl[r2], ctl[r3], fx, fy);
	out[oi + 1] = ctlTriLerp(ctl[r + 1], ctl[r1 + 1], ctl[r2 + 1], ctl[r3 + 1], fx, fy);
}

/** タイルの中の座標の列（[u, w, …]）→ 経緯度の差の列（同じ長さ・新しい配列） */
export function ctlLLArray(ctl: ArrayLike<number>, p: ArrayLike<number>, K = TILE_CTL_K): Float32Array {
	const out = new Float32Array(p.length);
	for (let i = 0; i < p.length; i += 2) ctlLL(ctl, p[i], p[i + 1], out, i, K);
	return out;
}

/** (u, w) → 1 語（下位 16 bit＝u・上位＝w） */
/** 座標の列がタイルの中の座標の範囲 [-1, 3) に収まるか（タイルの外へ大きくはみ出す丸ごとの多角形＝hpxWholeTile は収まらない時がある＝そのタイルは経緯度の差のまま） */
export const tileLocalFits = (a: ArrayLike<number>): boolean => { for (let i = 0; i < a.length; i++) { const v = a[i]; if (!(v >= -1 && v < 3 - 1 / QK)) return false; } return true; };
export const quantTileLocal = (u: number, w: number): number => {
	const qu = Math.round((u + 1) * QK), qw = Math.round((w + 1) * QK);
	return ((qu < 0 ? 0 : qu > 65535 ? 65535 : qu) | ((qw < 0 ? 0 : qw > 65535 ? 65535 : qw) << 16)) >>> 0;
};

/** 経緯度の差の外接（塗りの束の外接・度）：タイルの中の座標の外接の 4 隅と辺の中点を格子で直した点の外接に、格子の升 1 つ分の曲がりの余白 */
export function ctlBBox(ctl: ArrayLike<number>, u0: number, w0: number, u1: number, w1: number, K = TILE_CTL_K): [number, number, number, number] {
	const t = [0, 0]; let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const u of [u0, (u0 + u1) / 2, u1]) for (const w of [w0, (w0 + w1) / 2, w1]) {
		ctlLL(ctl, u, w, t, 0, K);
		if (t[0] < x0) x0 = t[0]; if (t[0] > x1) x1 = t[0]; if (t[1] < y0) y0 = t[1]; if (t[1] > y1) y1 = t[1];
	}
	const m = 0.02 * Math.max(x1 - x0, y1 - y0, 1e-9);
	return [x0 - m, y0 - m, x1 + m, y1 + m];
}

/** 1 枚の位置の格子のバイト数（GPU の CTL の 1 単位） */
export const TILE_CTL_BYTES = (TILE_CTL_K + 1) ** 2 * 8;
/** WGSL：CTL（storage・タイルごとに (K+1)² の vec2f・使う側が宣言する）から、頂点の 1 語 q と格子の先頭 base の点を経緯度の差（タイルの原点から・度）に */
export const TILE_LOCAL_WGSL = /* wgsl */`
const TL_K = ${TILE_CTL_K}.0;
const TL_N2 = ${(TILE_CTL_K + 1) ** 2}u;   // 1 枚の格子の点の数（CTL の中のタイルの先頭＝番号 × TL_N2）
fn tlTri(p00: vec2f, p10: vec2f, p01: vec2f, p11: vec2f, f: vec2f) -> vec2f {
	if (f.x + f.y <= 1.0) { return p00 + f.x * (p10 - p00) + f.y * (p01 - p00); }
	return p11 + (1.0 - f.x) * (p01 - p11) + (1.0 - f.y) * (p10 - p11);
}
fn tileLL(q: u32, base: u32) -> vec2f { return tileLLt(vec2f(f32(q & 0xffffu), f32(q >> 16u)) * (1.0 / 16384.0) - 1.0, base); }
fn tileLLt(t: vec2f, base: u32) -> vec2f {   // タイルの中の座標（量子化しない値）→ 経緯度の差
	let x = t * TL_K;
	let c = clamp(floor(x), vec2f(0.0), vec2f(TL_K - 1.0));
	let f = x - c;
	let n = u32(TL_K) + 1u;
	let r = base + u32(c.y) * n + u32(c.x);
	return tlTri(CTL[r], CTL[r + 1u], CTL[r + n], CTL[r + n + 1u], f);
}
`;
