// 引いた世界の基底＝EqualTiles の標高（HEALPix NESTED）から作る「段彩の絵」（2026-12-03・docs/design/healpix.md §9）。
// 基底の 12 面（Norder 0 のタイル 12 枚）の標高を標高の段の色へ直し、面ごとの正方形の絵にして 4×3 に並べた 1 枚（＋粗い写し）を作る。
// 描き手（gpu/renderer.ts の set("hpxHypso")）はこの 1 枚を球に貼るだけ＝画素ごとに 経緯度 → 面と面内の (x, y) → 絵の上の位置（gpu/wgsl.ts の hpxHypsoUV）。
// 絵の中の座標は HEALPix の面の (x, y) のまま（列＝ix・行＝iy）＝経緯度の格子にも、メルカトルにも直さない。
// DOM にも GPU にも触れない純関数＝ worker と Node の検定からそのまま使える。
//   並べ方：面 f は 列 f % 4・行 floor(f / 4)（北 N0〜N3・赤道 E0〜E3・南 S0〜S3 の段）。1 面の枠＝絵 size ＋ 両側の縁取り gutter（縁の画素を伸ばした帯）。
//   粗い写し（mip）は枠ごとに閉じる（枠と縁取りが 2 の冪で割り切れる段まで）＝隣の面の色が混ざらない。

/** 色の段（globe の colorrelief.ts の reliefRamp と同じ形）：elev＝段の標高（昇順・m）・rgba＝段の色（事前乗算 0〜1・段ごとに 4）・n＝段の数 */
export interface HpxHypsoRamp { elev: ArrayLike<number>; rgba: ArrayLike<number>; n: number }
export interface HpxHypsoOptions {
	ramp: HpxHypsoRamp;
	/** 陸の地色（0〜1）＝段の色が透ける所（低地の縁）と、濃さ opacity の残りに出る */
	land: ArrayLike<number>;
	/** 海の色（0〜1）＝標高 0 以下の画素 */
	sea: ArrayLike<number>;
	/** 海の段彩（深さの段・elev は負の標高 m を昇順に＝深い方から 0 へ）。在れば標高 0 未満の画素を海の色の上にこの段で塗る（無ければ海は 1 色） */
	seaRamp?: HpxHypsoRamp | null;
	/** 段彩の濃さ（0〜1・既定 1）＝陸の地色の上に段の色をこの濃さで重ねる */
	opacity?: number;
	/** 陰影の強さ（0＝無し・既定 0）。光は面の y の向き（北西寄り）から。引いた世界で山脈が読める程度の薄い物 */
	shade?: number;
	/** 縁取りの幅（画素・2 の冪・既定 8＝粗い写し 4 段ぶん） */
	gutter?: number;
	/** 写実の色の絵も作る（引いた地球＝宇宙から見た色：海は深さの青・氷床は白・陸は気候と標高）。在れば絵は 4×6＝上 3 段が地図の色・下 3 段が写実の色 */
	real?: HpxHypsoReal | null;
}
/** 気候場（経緯度の正距円筒・RGBA8・左端＝西経 180°・上端＝北緯 90°）：R＝乾燥度・G＝極地（氷床）＝globe の koppen-clim.png と同じ */
export interface HpxClim { data: ArrayLike<number>; width: number; height: number }
export interface HpxHypsoReal {
	/** 気候場。無ければ緯度からの近似（乾燥帯＝緯度 10〜45°・氷床＝南緯 60° より南の陸） */
	clim?: HpxClim | null;
	/** 陰影の強さ（既定 1） */
	shade?: number;
	/** 写真（面ごとの RGBA・W×W・行＝面の y・列＝面の x＝h と同じ並び）。在る面は写真の α で写実の色の上に重ねる（透明＝海・写真の無い所は写実の色のまま・2026-12-17 Kenji「z<2も写真から作ってスムーズに繋げよう」） */
	photo?: ArrayLike<ArrayLike<number> | null | undefined> | null;
}
export interface HpxHypsoAtlas {
	/** 全体の幅と高さ（画素）＝4·cell × rows·cell */
	width: number; height: number;
	/** 面の段の数＝3（地図の色だけ）か 6（下 3 段に写実の色） */
	rows: number;
	/** 写実の色の低地の色（0〜1・rows 6 の時） */
	lowReal?: [number, number, number];
	/** 1 面の絵の一辺・縁取りの幅・1 面の枠の一辺（size + 2·gutter） */
	size: number; gutter: number; cell: number;
	/** 絵（RGBA8・行優先）。levels[0]＝等倍・以降は半分ずつ */
	levels: Uint8Array[];
	/** 低地の色（0〜1）＝標高 1 m の陸の色。海面下の陸（標高 0 以下だが陸）を塗る色 */
	low: [number, number, number];
}

import { xyfToLonLat } from "./healpix.ts";
/** 1 面の辺の長さ（m）＝球の面積の 1/12 の正方形の一辺 */
export const HPX_FACE_SIDE_M = 6378137 * Math.sqrt(Math.PI / 3);

// 標高 v（> 0）の陸の色（0〜1）を out[o..o+2] へ：地色の上に、段の色（事前乗算）を濃さ op で重ねる
function landColor(R: HpxHypsoRamp, v: number, land: ArrayLike<number>, op: number, out: Float32Array | number[], o: number): void {
	const { elev, rgba, n } = R;
	let r: number, g: number, b: number, a: number;
	if (v <= elev[0] || v >= elev[n - 1]) { const k = v <= elev[0] ? 0 : (n - 1) * 4; r = rgba[k]; g = rgba[k + 1]; b = rgba[k + 2]; a = rgba[k + 3]; }
	else {
		let l = 0, h = n - 1;
		while (h - l > 1) { const m = (l + h) >> 1; if (v < elev[m]) h = m; else l = m; }
		const t = (v - elev[l]) / (elev[h] - elev[l]), p = l * 4, q = h * 4;
		r = rgba[p] + (rgba[q] - rgba[p]) * t; g = rgba[p + 1] + (rgba[q + 1] - rgba[p + 1]) * t; b = rgba[p + 2] + (rgba[q + 2] - rgba[p + 2]) * t; a = rgba[p + 3] + (rgba[q + 3] - rgba[p + 3]) * t;
	}
	const k = 1 - a * op;
	out[o] = land[0] * k + r * op; out[o + 1] = land[1] * k + g * op; out[o + 2] = land[2] * k + b * op;
}

/** 1 面（またはタイル 1 枚）の標高 h（W×W・m・列＝ix・行＝iy）→ 段彩の絵（RGBA8・W×W・同じ並び）。0 以下と無効な値は海 */
export function hpxHypsoFace(h: ArrayLike<number>, W: number, o: HpxHypsoOptions): Uint8Array {
	const out = new Uint8Array(W * W * 4), op = Math.max(0, Math.min(1, o.opacity ?? 1)), sh = Math.max(0, o.shade ?? 0), c = [0, 0, 0];
	const sea = [Math.round(o.sea[0] * 255), Math.round(o.sea[1] * 255), Math.round(o.sea[2] * 255)];
	const texelM = HPX_FACE_SIDE_M / W, up = (v: number): number => v > 0 ? v : 0;
	for (let row = 0; row < W; row++) for (let col = 0; col < W; col++) {
		const i = row * W + col, v = h[i], p = i * 4;
		out[p + 3] = 255;
		if (!(v > 0)) {
			if (o.seaRamp && v < 0) { landColor(o.seaRamp, v, o.sea, 1, c, 0); out[p] = Math.round(c[0] * 255); out[p + 1] = Math.round(c[1] * 255); out[p + 2] = Math.round(c[2] * 255); }
			else { out[p] = sea[0]; out[p + 1] = sea[1]; out[p + 2] = sea[2]; }
			continue;
		}
		landColor(o.ramp, v, o.land, op, c, 0);
		let k = 1;
		if (sh > 0) {   // 北西寄り（面の y の向き）からの光：y の先へ登る斜面＝光に背を向ける＝暗く
			const r0 = row > 0 ? row - 1 : row, r1 = row < W - 1 ? row + 1 : row;
			const slope = (up(h[r1 * W + col]) - up(h[r0 * W + col])) / ((r1 - r0 || 1) * texelM);
			k = Math.max(0.72, Math.min(1.08, 1 - sh * 2.2 * slope));
		}
		out[p] = Math.max(0, Math.min(255, Math.round(c[0] * k * 255))); out[p + 1] = Math.max(0, Math.min(255, Math.round(c[1] * k * 255))); out[p + 2] = Math.max(0, Math.min(255, Math.round(c[2] * k * 255)));
	}
	return out;
}

// ── 写実の色（宇宙から見た地球に寄せた色・2026-12-03）──
const mix3 = (a: ArrayLike<number>, b: ArrayLike<number>, t: number, o: number[]): number[] => { o[0] = a[0] + (b[0] - a[0]) * t; o[1] = a[1] + (b[1] - a[1]) * t; o[2] = a[2] + (b[2] - a[2]) * t; return o; };
const sstep = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** 海の色の段（深さ m → 色）：浅い棚は明るい青・深海は濃紺 */
const REAL_SEA: [number, number[]][] = [[0, [0.17, 0.43, 0.62]], [-200, [0.085, 0.27, 0.50]], [-3000, [0.04, 0.15, 0.36]], [-7000, [0.02, 0.07, 0.21]]];
const REAL = { lowHumid: [0.19, 0.35, 0.16], lowArid: [0.78, 0.68, 0.47], midHumid: [0.32, 0.42, 0.21], midArid: [0.74, 0.61, 0.42], hiHumid: [0.42, 0.42, 0.28], hiArid: [0.66, 0.54, 0.40], rock: [0.52, 0.46, 0.38], peak: [0.80, 0.79, 0.78], tundra: [0.45, 0.47, 0.36], ice: [0.95, 0.965, 0.98] };
function realSea(d: number, o: number[]): number[] {
	for (let i = 1; i < REAL_SEA.length; i++) if (d >= REAL_SEA[i][0]) return mix3(REAL_SEA[i - 1][1], REAL_SEA[i][1], (REAL_SEA[i - 1][0] - d) / (REAL_SEA[i - 1][0] - REAL_SEA[i][0]), o);
	const l = REAL_SEA[REAL_SEA.length - 1][1]; o[0] = l[0]; o[1] = l[1]; o[2] = l[2]; return o;
}
const _a = [0, 0, 0], _b = [0, 0, 0];
function realLand(e: number, arid: number, pol: number, lat: number, o: number[]): number[] {
	mix3(mix3(REAL.lowHumid, REAL.lowArid, arid, _a), mix3(REAL.midHumid, REAL.midArid, arid, _b), sstep(0, 600, e), o);
	mix3(o, mix3(REAL.hiHumid, REAL.hiArid, arid, _a), sstep(600, 1800, e), o);
	mix3(o, REAL.rock, sstep(1800, 3200, e), o); mix3(o, REAL.peak, sstep(4200, 6000, e), o);
	const al = Math.abs(lat);
	mix3(o, REAL.tundra, sstep(58, 72, al) * (1 - arid) * 0.6, o);   // 高緯度の湿った低地＝ツンドラ寄り
	return mix3(o, REAL.ice, Math.max(0, Math.min(1, sstep(0.6, 0.95, pol) + sstep(60, 68, al) * sstep(900, 1700, e))), o);
}
// 気候場を 2 点の線形で引く → out＝[乾燥度, 極地]。無ければ緯度からの近似
function climAt(c: HpxClim | null | undefined, lon: number, lat: number, out: number[]): number[] {
	if (!c) { const al = Math.abs(lat); out[0] = sstep(10, 17, al) * (1 - sstep(32, 45, al)); out[1] = 1 - sstep(-64, -58, lat); return out; }
	const W = c.width, H = c.height, d = c.data, x = (((lon / 360 + 0.5) % 1) + 1) % 1 * W - 0.5, y = Math.max(0, Math.min(H - 1, (0.5 - lat / 180) * H - 0.5)), x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
	const xa = ((x0 % W) + W) % W, xb = (xa + 1) % W, ya = y0 * W, yb = Math.min(H - 1, y0 + 1) * W;
	for (let k = 0; k < 2; k++) out[k] = ((d[(ya + xa) * 4 + k] * (1 - fx) + d[(ya + xb) * 4 + k] * fx) * (1 - fy) + (d[(yb + xa) * 4 + k] * (1 - fx) + d[(yb + xb) * 4 + k] * fx) * fy) / 255;
	return out;
}
/** 1 面（face）の標高 h（W×W）→ 写実の色の絵（RGBA8）。海は深さの青・陸は気候と標高・氷床（気候場の極地）は白。南極の棚氷（海面下でも極地）は氷の色 */
export function hpxHypsoRealFace(face: number, h: ArrayLike<number>, W: number, r: HpxHypsoReal = {}): Uint8Array {
	const out = new Uint8Array(W * W * 4), sh = Math.max(0, r.shade ?? 1), c = [0, 0, 0], ll = [0, 0], cl = [0, 0], tm = HPX_FACE_SIDE_M / W;
	for (let row = 0; row < W; row++) for (let col = 0; col < W; col++) {
		const i = row * W + col, v0 = h[i], v = v0 === v0 ? v0 : -1, p = i * 4;
		xyfToLonLat(face, (col + 0.5) / W, (row + 0.5) / W, ll); climAt(r.clim, ll[0], ll[1], cl);
		const land = v > 0 || (ll[1] < -60 && cl[1] > 0.9 && v > -1200);
		if (land) realLand(Math.max(v, 1), cl[0], cl[1], ll[1], c); else realSea(r.photo ? Math.min(v, 0) - 1500 : v, c);   // 写真の時は海を 1500 m 深い側へずらした段彩（浅い所も落ち着いた紺・同日「もっと深く」「海に段彩欲しい」）（写真の層の海と同じ・2026-12-17 Kenji「写真になれば、0m」）
		let k = 1;
		if (sh > 0) {   // 面の y の向き（北西寄り）からの光。海の底も薄く（海嶺・海溝が読める程度）
			const r0 = row > 0 ? row - 1 : row, r1 = row < W - 1 ? row + 1 : row, c0 = col > 0 ? col - 1 : col, c1 = col < W - 1 ? col + 1 : col;
			const sl = ((h[r1 * W + col] - h[r0 * W + col]) / (r1 - r0 || 1) + 0.5 * (h[row * W + c0] - h[row * W + c1]) / (c1 - c0 || 1)) / tm;
			k = sl === sl && (land || !r.photo) ? Math.max(0.6, Math.min(1.15, 1 - sh * (land ? 3.0 : 1.2) * sl)) : 1;
		}
		out[p] = Math.max(0, Math.min(255, Math.round(c[0] * k * 255))); out[p + 1] = Math.max(0, Math.min(255, Math.round(c[1] * k * 255))); out[p + 2] = Math.max(0, Math.min(255, Math.round(c[2] * k * 255))); out[p + 3] = 255;
		const ph = r.photo?.[face];
		if (ph && ph[p + 3] > 0) { const a = ph[p + 3] / 255; for (let j = 0; j < 3; j++) out[p + j] = Math.round(ph[p + j] * a + out[p + j] * (1 - a)); }
	}
	return out;
}

/** 基底 12 面の標高（faces[f]＝W×W・無い面は null＝海）→ 4×3 に並べた段彩の絵と、その粗い写し。o.real が在れば下にもう 3 段＝写実の色の絵 */
export function buildHpxHypsoAtlas(faces: ArrayLike<ArrayLike<number> | null | undefined>, W: number, o: HpxHypsoOptions): HpxHypsoAtlas {
	const g = o.gutter ?? 8;
	if (!(W > 0) || (W & (W - 1)) || !(g > 0) || (g & (g - 1))) throw new Error("buildHpxHypsoAtlas: size and gutter must be powers of two");
	const rows = o.real ? 6 : 3, cell = W + 2 * g, width = cell * 4, height = cell * rows, a0 = new Uint8Array(width * height * 4);
	const deep = realSea(-4000, [0, 0, 0]).map(v => Math.round(v * 255));
	const sea0 = [Math.round(o.sea[0] * 255), Math.round(o.sea[1] * 255), Math.round(o.sea[2] * 255)];
	for (let f = 0; f < 12 * (rows / 3); f++) {
		const real = f >= 12, fc = f % 12, h = faces[fc], img = h ? real ? hpxHypsoRealFace(fc, h, W, o.real!) : hpxHypsoFace(h, W, o) : null, x0 = (f % 4) * cell, y0 = (f >> 2) * cell, sea = real ? deep : sea0;
		for (let y = 0; y < cell; y++) {
			const sy = Math.max(0, Math.min(W - 1, y - g)), d = ((y0 + y) * width + x0) * 4;
			for (let x = 0; x < cell; x++) {
				const q = d + x * 4;
				if (img) { const s = (sy * W + Math.max(0, Math.min(W - 1, x - g))) * 4; a0[q] = img[s]; a0[q + 1] = img[s + 1]; a0[q + 2] = img[s + 2]; }
				else { a0[q] = sea[0]; a0[q + 1] = sea[1]; a0[q + 2] = sea[2]; }
				a0[q + 3] = 255;
			}
		}
	}
	// 粗い写し：2×2 の平均。枠と縁取りが割り切れる段まで＝枠の境が画素の境に乗り続ける（隣の面と混ざらない）
	const levels = [a0];
	for (let w = width, hgt = height, gg = g, cc = cell; gg > 1 && cc % 2 === 0; ) {
		const src = levels[levels.length - 1], w2 = w >> 1, h2 = hgt >> 1, dst = new Uint8Array(w2 * h2 * 4);
		for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
			const s = (2 * y * w + 2 * x) * 4, d = (y * w2 + x) * 4;
			for (let k = 0; k < 4; k++) dst[d + k] = (src[s + k] + src[s + 4 + k] + src[s + w * 4 + k] + src[s + w * 4 + 4 + k] + 2) >> 2;
		}
		levels.push(dst); w = w2; hgt = h2; gg >>= 1; cc >>= 1;
	}
	const low: [number, number, number] = [0, 0, 0];
	landColor(o.ramp, 1, o.land, Math.max(0, Math.min(1, o.opacity ?? 1)), low, 0);
	if (!o.real) return { width, height, rows, size: W, gutter: g, cell, levels, low };
	const lr = realLand(1, 0.3, 0, 0, [0, 0, 0]);   // 写実の低地の色＝海面下の陸（カスピ海の北・死海）を塗る色＝やや乾いた低地
	return { width, height, rows, size: W, gutter: g, cell, levels, low, lowReal: [lr[0], lr[1], lr[2]] };
}

/** 絵の上の位置（0〜1）＝描き手のシェーダ（hpxHypsoUV）と同じ式。検定と下見（絵を経緯度へ引き直す）用。real＝写実の色の段（下 3 段）を引く */
export function hpxHypsoAtlasUV(face: number, x: number, y: number, a: Pick<HpxHypsoAtlas, "size" | "gutter" | "cell"> & { rows?: number }, real = false): [number, number] {
	const sF = a.size / a.cell, gF = a.gutter / a.cell, rows = a.rows ?? 3;
	return [((face % 4) + gF + Math.max(0, Math.min(1, x)) * sF) / 4, ((face >> 2) + (real ? 3 : 0) + gF + Math.max(0, Math.min(1, y)) * sF) / rows];
}
/** 写実の色の割合（0〜1）：zoom が z0 以下で 1・z1 以上で 0（その間はなめらかに地図の色へ） */
export function hpxHypsoRealK(zoom: number, z0 = 3, z1 = 4.5): number { return 1 - sstep(z0, z1, zoom); }
/** 描き手が使う粗さの段（0＝等倍）：画面の 1 画素（radPerPx ラジアン）に絵の画素がいくつ入るかの log2。levels＝絵の段の数 */
export function hpxHypsoLod(radPerPx: number, size: number, levels: number): number {
	const l = Math.log2(Math.max(1e-12, radPerPx * 6378137 * size / HPX_FACE_SIDE_M));
	return Math.max(0, Math.min(levels - 1, l));
}
