// 標高の EqualTiles（HEALPix の面ごとのタイル・raster-dem と同じ RGB 符号化）を、メルカトルの標高タイル（GEL など）から焼く純関数（2026-11-30・docs/design/healpix.md §7）。
// 本人（2026-11-30）「ハイプソの部分も equalTile の方式に」→「その通りです。やりましょう」＝地形と陰影の元（GEL＝メルカトル z12・196 GB）を、同じ地上解像度の等面積タイルへ。
// altpbf の標高タイル（healpixbake.ts・GEBCO の R90／R10 から・Norder 0〜5）とは別の束＝こちらは細かい段（Norder 9＝1 画素 約 25 m）まで持つ・無い所（海）は透明。
// 依存なし＝Node の検定（tests/healpix-dem.mjs）と焼き手（scripts/bake-healpix-dem.mjs）が使う。
import type { HpxPoints } from "./healpixbake.ts";

const D2R = Math.PI / 180;
/** メルカトルの緯度の限り（これより極側は元が無い） */
export const MERC_MAX_LAT = 85.0511287798066;

/** 経度 → メルカトル z 段・タイル幅 T の全球の画素の小数座標（画素中心の規約＝px = u·幅 − 0.5） */
export const mercPx = (lon: number, z: number, T: number): number => (lon + 180) / 360 * T * 2 ** z - 0.5;
/** 緯度 → 同上（北が 0） */
export const mercPy = (lat: number, z: number, T: number): number => { const s = Math.sin(lat * D2R); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * T * 2 ** z - 0.5; };

/** 標本点のバイリニアが触るメルカトルのタイル（"x,y"）。経度は巻く・緯度の限りの外は数えない */
export function mercTilesForPoints(pts: HpxPoints, z: number, T: number): Set<string> {
	const out = new Set<string>(), n = 2 ** z, size = T * n;
	let lastA = -1, lastB = -1;
	for (let i = 0; i < pts.lon.length; i++) {
		const lat = pts.lat[i];
		if (lat > MERC_MAX_LAT || lat < -MERC_MAX_LAT) continue;
		const px = mercPx(pts.lon[i], z, T), py = mercPy(lat, z, T), x0 = Math.floor(px), y0 = Math.floor(py);
		for (let d = 0; d < 4; d++) {
			const X = (((x0 + (d & 1)) % size) + size) % size, Y = Math.max(0, Math.min(size - 1, y0 + (d >> 1)));
			const tx = Math.floor(X / T), ty = Math.floor(Y / T);
			if (tx === lastA && ty === lastB) continue;
			lastA = tx; lastB = ty; out.add(tx + "," + ty);
		}
	}
	return out;
}

/** メルカトルのタイルを引く口：(x, y) → T×T の標高（行 0＝北・無効は NaN）。無いタイル＝null */
export type MercTileGetter = (x: number, y: number) => ArrayLike<number> | null | undefined;

/** 標本点の標高（m）をメルカトルのタイルからバイリニアで。無効な画素は重みから外す（4 つとも無効＝NaN）。戻り＝点ごとの Float32 */
export function sampleMercTiles(pts: HpxPoints, get: MercTileGetter, z: number, T: number): Float32Array {
	const N = pts.lon.length, out = new Float32Array(N), n = 2 ** z, size = T * n;
	let lastX = -1, lastY = -1, last: ArrayLike<number> | null | undefined = null;
	const tap = (X: number, Y: number): number => {
		X = ((X % size) + size) % size; Y = Math.max(0, Math.min(size - 1, Y));
		const tx = Math.floor(X / T), ty = Math.floor(Y / T);
		if (tx !== lastX || ty !== lastY) { lastX = tx; lastY = ty; last = get(tx, ty); }
		return last ? last[(Y - ty * T) * T + (X - tx * T)] : NaN;
	};
	for (let i = 0; i < N; i++) {
		const lat = pts.lat[i];
		if (lat > MERC_MAX_LAT || lat < -MERC_MAX_LAT) { out[i] = NaN; continue; }
		const px = mercPx(pts.lon[i], z, T), py = mercPy(lat, z, T), x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
		const a = tap(x0, y0), b = tap(x0 + 1, y0), c = tap(x0, y0 + 1), d = tap(x0 + 1, y0 + 1);
		if (a === a && b === b && c === c && d === d) { const t = a + (b - a) * fx, u = c + (d - c) * fx; out[i] = t + (u - t) * fy; continue; }
		let s = 0, w = 0;
		if (a === a) { const k = (1 - fx) * (1 - fy); s += a * k; w += k; }
		if (b === b) { const k = fx * (1 - fy); s += b * k; w += k; }
		if (c === c) { const k = (1 - fx) * fy; s += c * k; w += k; }
		if (d === d) { const k = fx * fy; s += d * k; w += k; }
		out[i] = w > 1e-9 ? s / w : NaN;
	}
	return out;
}

/** 親のタイル＝子 4 枚（NESTED の順・子 i は列 (i&1)·W/2・行 (i>>1)·W/2 の象限＝hpxParentTile と同じ）の 2×2 平均。無い子（null）と無効な画素（NaN）は外す。全部無い＝null */
export function hpxParentDem(children: readonly (ArrayLike<number> | null | undefined)[], W: number): Float32Array | null {
	if (children.length !== 4 || W % 2) throw new Error("hpxParentDem: 4 children and an even width");
	if (!children.some(c => c)) return null;
	const out = new Float32Array(W * W).fill(NaN), hw = W / 2;
	let any = false;
	for (let i = 0; i < 4; i++) {
		const c = children[i]; if (!c) continue;
		if (c.length !== W * W) throw new Error(`hpxParentDem: child ${i} is not ${W}x${W}`);
		const ox = (i & 1) * hw, oy = (i >> 1) * hw;
		for (let r = 0; r < hw; r++) for (let q = 0; q < hw; q++) {
			const s = 2 * r * W + 2 * q, a = c[s], b = c[s + 1], e = c[s + W], f = c[s + W + 1];
			let sum = 0, k = 0;
			if (a === a) { sum += a; k++; } if (b === b) { sum += b; k++; } if (e === e) { sum += e; k++; } if (f === f) { sum += f; k++; }
			if (k) { out[(oy + r) * W + ox + q] = sum / k; any = true; }
		}
	}
	return any ? out : null;
}

/** 標高（m・NaN＝無効）→ RGBA（mapbox の符号化＝−10000 + (R·65536 + G·256 + B)·0.1・無効は透明）。step＝丸めの刻み（m・既定 1＝GEL と同じ整数 m＝可逆の圧縮が効く）。全部無効＝null */
export function encodeMapboxRGBA(h: ArrayLike<number>, step = 1): Uint8Array | null {
	const out = new Uint8Array(h.length * 4);
	let any = false;
	for (let i = 0; i < h.length; i++) {
		const v = h[i]; if (v !== v) continue;
		const m = Math.round(v / step) * step, x = Math.max(0, Math.min(16777215, Math.round((m + 10000) * 10))), j = i * 4;
		out[j] = x >>> 16; out[j + 1] = (x >>> 8) & 255; out[j + 2] = x & 255; out[j + 3] = 255; any = true;
	}
	return any ? out : null;
}
/** RGBA（mapbox の符号化）→ 標高（m・透明は NaN） */
export function decodeMapboxRGBA(rgba: ArrayLike<number>): Float32Array {
	const n = rgba.length >> 2, out = new Float32Array(n);
	for (let i = 0; i < n; i++) { const j = i * 4; out[i] = rgba[j + 3] === 0 ? NaN : -10000 + (rgba[j] * 65536 + rgba[j + 1] * 256 + rgba[j + 2]) * 0.1; }
	return out;
}

/** 経緯度の箱 [西, 南, 東, 北] と、点の並び（タイルの縁）の箱が重なるか。縁の経度の幅が 180° を超える（180° 線・極をまたぐ）時は緯度だけで見る＝取りこぼさない側に倒す */
export function ringTouchesBox(ring: readonly (readonly [number, number])[], box: readonly number[]): boolean {
	let w = 999, e = -999, s = 99, n = -99;
	for (const [lon, lat] of ring) { if (lon < w) w = lon; if (lon > e) e = lon; if (lat < s) s = lat; if (lat > n) n = lat; }
	if (n < box[1] || s > box[3]) return false;
	if (e - w > 180) return true;
	return !(e < box[0] || w > box[2]);
}
