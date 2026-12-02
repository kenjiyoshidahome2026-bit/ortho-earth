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
	/** 段彩の濃さ（0〜1・既定 1）＝陸の地色の上に段の色をこの濃さで重ねる */
	opacity?: number;
	/** 陰影の強さ（0＝無し・既定 0）。光は面の y の向き（北西寄り）から。引いた世界で山脈が読める程度の薄い物 */
	shade?: number;
	/** 縁取りの幅（画素・2 の冪・既定 8＝粗い写し 4 段ぶん） */
	gutter?: number;
}
export interface HpxHypsoAtlas {
	/** 全体の幅と高さ（画素）＝4·cell × 3·cell */
	width: number; height: number;
	/** 1 面の絵の一辺・縁取りの幅・1 面の枠の一辺（size + 2·gutter） */
	size: number; gutter: number; cell: number;
	/** 絵（RGBA8・行優先）。levels[0]＝等倍・以降は半分ずつ */
	levels: Uint8Array[];
	/** 低地の色（0〜1）＝標高 1 m の陸の色。海面下の陸（標高 0 以下だが陸）を塗る色 */
	low: [number, number, number];
}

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
		if (!(v > 0)) { out[p] = sea[0]; out[p + 1] = sea[1]; out[p + 2] = sea[2]; continue; }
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

/** 基底 12 面の標高（faces[f]＝W×W・無い面は null＝海）→ 4×3 に並べた段彩の絵と、その粗い写し */
export function buildHpxHypsoAtlas(faces: ArrayLike<ArrayLike<number> | null | undefined>, W: number, o: HpxHypsoOptions): HpxHypsoAtlas {
	const g = o.gutter ?? 8;
	if (!(W > 0) || (W & (W - 1)) || !(g > 0) || (g & (g - 1))) throw new Error("buildHpxHypsoAtlas: size and gutter must be powers of two");
	const cell = W + 2 * g, width = cell * 4, height = cell * 3, a0 = new Uint8Array(width * height * 4);
	const sea = [Math.round(o.sea[0] * 255), Math.round(o.sea[1] * 255), Math.round(o.sea[2] * 255)];
	for (let f = 0; f < 12; f++) {
		const h = faces[f], img = h ? hpxHypsoFace(h, W, o) : null, x0 = (f % 4) * cell, y0 = (f >> 2) * cell;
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
	return { width, height, size: W, gutter: g, cell, levels, low };
}

/** 絵の上の位置（0〜1）＝描き手のシェーダ（hpxHypsoUV）と同じ式。検定と下見（絵を経緯度へ引き直す）用 */
export function hpxHypsoAtlasUV(face: number, x: number, y: number, a: Pick<HpxHypsoAtlas, "size" | "gutter" | "cell">): [number, number] {
	const sF = a.size / a.cell, gF = a.gutter / a.cell;
	return [((face % 4) + gF + Math.max(0, Math.min(1, x)) * sF) / 4, ((face >> 2) + gF + Math.max(0, Math.min(1, y)) * sF) / 3];
}
/** 描き手が使う粗さの段（0＝等倍）：画面の 1 画素（radPerPx ラジアン）に絵の画素がいくつ入るかの log2。levels＝絵の段の数 */
export function hpxHypsoLod(radPerPx: number, size: number, levels: number): number {
	const l = Math.log2(Math.max(1e-12, radPerPx * 6378137 * size / HPX_FACE_SIDE_M));
	return Math.max(0, Math.min(levels - 1, l));
}
