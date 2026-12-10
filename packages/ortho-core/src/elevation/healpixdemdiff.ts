// 標高の EqualTiles を「親との差」で持つ形（hpxd・2026-11-30・docs/design/healpix.md §7）。
// 本人（2026-11-30）「100G は大きすぎ」「相対値とか」「高低差の大きいものは、それなりに持つ」→ 実タイルで比べてカードで「親との差・誤差 1m」。
// 子のタイル＝親（1 段粗い・復号した値）の象限を 2 倍にバイリニアで引き伸ばし、整数 m に丸めた物を予測にして、残差 r＝h−予測 を刻み 2·tol+1 で量子化する。
//   元が整数 m なので、刻み 3（tol 1）でも誤差は ±1 m に収まる。予測は「復号した親」から作る＝段を下っても誤差はたまらない（閉ループ）。
//   親の無い所（いちばん粗い段・親が NaN の画素）は予測 0＝高さそのものを同じ刻みで持つ。
// 1 枚の中身（deflate-raw で縮める前）：
//   "HD" ・版 1 ・旗（bit0＝無効の画素あり＝マスクが続く） ・tol（u8） ・幅（u16 LE） ・[マスク：幅²/8 バイト・1＝有効・行優先・bit は下位から]
//   ・有効な画素ごとに量子化した残差 q を zigzag の varint で（行優先）。全部無効のタイルは作らない（null）。
// 版 2（2026-12-02・本人「日本は … 高さの刻みを 0.25 m 以下にしましょう」）：高さの単位を 1/div m にできる（版 1 は div＝1＝整数 m）。
//   頭の 8 バイト目に div（u8）・マスクはその後。tol も残差もこの単位で数える＝誤差 ±tol/div m・予測もこの単位に丸める。
//   div＝1 のタイルは版 1 のまま書く（既存の全球の束とバイト単位で同じ）。タイルごとに版を混ぜてよい（読む側は子の頭の div で親を引き伸ばす）。
//   無いタイル（省いた平らなタイル・日本の外の Norder 10 など）を読む側が埋める時は div＝1 で引き伸ばす（省くのは div＝1 のタイルだけ）。
// 起点（2026-12-02）：目録の rootOrder の段（無ければ minOrder）が親との差の起点＝予測なし。それより粗い段（見渡し用の Norder 0・1）も予測なしの高さそのもの。
// 版 3（2026-12-10・Kenji「DEM は N1/3/5/7/9・刻み 64/16/4/1 m・親は 2 段上」）：高さの刻みを 2^e m（e は符号付き・64 m〜1/16 m）にし、予測の元を gap 段上の祖先にできる。
//   頭の 8 バイト目に e（i8）・9 バイト目に gap（u8）・マスクはその後。予測＝祖先の 4^gap 分の 1 の升（npix の下位 2·gap ビット）を 2^gap 倍に引き伸ばし、刻みに丸めた物。
//   残差も刻み（×(2·tol+1)）で数える＝誤差 ±刻み/2（tol 0）。読む側は目録の step（段の間隔）で、間の段を引き伸ばしで出す。
// 依存なし＝焼き手（scripts/encode-healpix-demdiff.mjs）・読む側・検定（tests/healpix-demdiff.mjs）が使う。

/** 親（W×W・復号した値・NaN＝無効）の象限 i（NESTED の順＝列 (i&1)・行 (i>>1)）を 2 倍に引き伸ばした予測（1/div m に丸める・既定＝整数 m・NaN＝親が無い） */
export function hpxUpsampleQuadrant(parent: ArrayLike<number> | null | undefined, i: number, W: number, div = 1): Float32Array {
	const out = new Float32Array(W * W);
	if (!parent) return out.fill(NaN);
	const ox = (i & 1) * (W >> 1), oy = (i >> 1) * (W >> 1), M = W - 1;
	for (let y = 0; y < W; y++) {
		const py = Math.min(M, Math.max(0, oy + (y + 0.5) / 2 - 0.5)), y0 = Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0;
		for (let x = 0; x < W; x++) {
			const px = Math.min(M, Math.max(0, ox + (x + 0.5) / 2 - 0.5)), x0 = Math.floor(px), x1 = Math.min(M, x0 + 1), fx = px - x0;
			const a = parent[y0 * W + x0], b = parent[y0 * W + x1], c = parent[y1 * W + x0], d = parent[y1 * W + x1];
			let v: number;
			if (a === a && b === b && c === c && d === d) { const t = a + (b - a) * fx, u = c + (d - c) * fx; v = t + (u - t) * fy; }
			else {
				let s = 0, w = 0;
				if (a === a) { const k = (1 - fx) * (1 - fy); s += a * k; w += k; }
				if (b === b) { const k = fx * (1 - fy); s += b * k; w += k; }
				if (c === c) { const k = (1 - fx) * fy; s += c * k; w += k; }
				if (d === d) { const k = fx * fy; s += d * k; w += k; }
				v = w > 1e-9 ? s / w : NaN;
			}
			out[y * W + x] = v === v ? (div === 1 ? Math.round(v) : Math.round(v * div) / div) : NaN;
		}
	}
	return out;
}

/** 祖先（gap 段上・W×W・NaN＝無効）の升 sub（NESTED の順の下位 2·gap ビット）を 2^gap 倍に引き伸ばした予測。unit（m）の倍数に丸める（版 3） */
export function hpxUpsampleSub(parent: ArrayLike<number> | null | undefined, sub: number, gap: number, W: number, unit = 1): Float32Array {
	const out = new Float32Array(W * W);
	if (!parent) return out.fill(NaN);
	const S = 2 ** gap, M = W - 1; let ox = 0, oy = 0;
	for (let j = 0; j < gap; j++) { const i = (sub >> (2 * (gap - 1 - j))) & 3, w = W / 2 ** (j + 1); ox += (i & 1) * w; oy += (i >> 1) * w; }
	for (let y = 0; y < W; y++) {
		const py = Math.min(M, Math.max(0, oy + (y + 0.5) / S - 0.5)), y0 = Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0;
		for (let x = 0; x < W; x++) {
			const px = Math.min(M, Math.max(0, ox + (x + 0.5) / S - 0.5)), x0 = Math.floor(px), x1 = Math.min(M, x0 + 1), fx = px - x0;
			const a = parent[y0 * W + x0], b = parent[y0 * W + x1], c = parent[y1 * W + x0], d = parent[y1 * W + x1];
			let v: number;
			if (a === a && b === b && c === c && d === d) { const t = a + (b - a) * fx, u = c + (d - c) * fx; v = t + (u - t) * fy; }
			else {
				let s = 0, w = 0;
				if (a === a) { const k = (1 - fx) * (1 - fy); s += a * k; w += k; }
				if (b === b) { const k = fx * (1 - fy); s += b * k; w += k; }
				if (c === c) { const k = (1 - fx) * fy; s += c * k; w += k; }
				if (d === d) { const k = fx * fy; s += d * k; w += k; }
				v = w > 1e-9 ? s / w : NaN;
			}
			out[y * W + x] = v === v ? Math.round(v / unit) * unit : NaN;
		}
	}
	return out;
}

/** 版 3 で 1 枚を符号化：e＝刻み 2^e m（-4〜6）・gap＝予測の祖先までの段数（pred は hpxUpsampleSub(…, gap, W, 2^e)・null＝予測なし）・tol＝誤差（刻みの数）。全部無効＝null */
export function encodeHpxDemDiff3(h: ArrayLike<number>, pred: ArrayLike<number> | null, W: number, e: number, gap: number, tol = 0): { bytes: Uint8Array; recon: Float32Array } | null {
	if (!(Number.isInteger(e) && e >= -4 && e <= 6 && Number.isInteger(gap) && gap >= 1 && gap <= 4 && Number.isInteger(tol) && tol >= 0 && tol <= 255)) throw new Error("encodeHpxDemDiff3: bad e / gap / tol");
	const n = W * W, unit = 2 ** e, step = 2 * tol + 1, recon = new Float32Array(n).fill(NaN);
	let valid = 0;
	for (let i = 0; i < n; i++) if (h[i] === h[i]) valid++;
	if (!valid) return null;
	const M = 9, hasMask = valid < n, H = M + (hasMask ? n >> 3 : 0), buf = new Uint8Array(H + valid * 5);
	buf[0] = 72; buf[1] = 68; buf[2] = 3; buf[3] = hasMask ? 1 : 0; buf[4] = tol; buf[5] = W & 255; buf[6] = W >>> 8; buf[7] = e & 255; buf[8] = gap;
	let p = H;
	for (let i = 0; i < n; i++) {
		const v = h[i]; if (v !== v) continue;
		if (hasMask) buf[M + (i >> 3)] |= 1 << (i & 7);
		const pr = pred ? pred[i] : NaN, bu = pr === pr ? Math.round(pr / unit) : 0;
		const q = Math.round((Math.round(v / unit) - bu) / step);
		recon[i] = (bu + q * step) * unit;
		let z = q >= 0 ? q * 2 : -q * 2 - 1;
		while (z >= 128) { buf[p++] = (z & 127) | 128; z = Math.floor(z / 128); }
		buf[p++] = z;
	}
	return { bytes: buf.subarray(0, p), recon };
}

/** 1 枚を符号化：h＝標高（m・NaN＝無効）・pred＝予測（hpxUpsampleQuadrant を同じ div で・null＝親なし）・tol＝誤差（1/div m 単位）・div＝高さの単位 1/div m（1〜255）。
 *  戻り＝中身（縮める前）と復号した値（子の予測に使う）。全部無効＝null */
export function encodeHpxDemDiff(h: ArrayLike<number>, pred: ArrayLike<number> | null, W: number, tol = 1, div = 1): { bytes: Uint8Array; recon: Float32Array } | null {
	if (!(tol >= 0 && tol <= 255 && Number.isInteger(tol))) throw new Error("encodeHpxDemDiff: tol must be an integer 0..255");
	if (!(div >= 1 && div <= 255 && Number.isInteger(div))) throw new Error("encodeHpxDemDiff: div must be an integer 1..255");
	const n = W * W, step = 2 * tol + 1, recon = new Float32Array(n).fill(NaN);
	let valid = 0;
	for (let i = 0; i < n; i++) if (h[i] === h[i]) valid++;
	if (!valid) return null;
	const v2 = div !== 1, M = v2 ? 8 : 7, hasMask = valid < n, H = M + (hasMask ? n >> 3 : 0), buf = new Uint8Array(H + valid * 5);
	buf[0] = 72; buf[1] = 68; buf[2] = v2 ? 2 : 1; buf[3] = hasMask ? 1 : 0; buf[4] = tol; buf[5] = W & 255; buf[6] = W >>> 8;
	if (v2) buf[7] = div;
	let p = H;
	for (let i = 0; i < n; i++) {
		const v = h[i]; if (v !== v) continue;
		if (hasMask) buf[M + (i >> 3)] |= 1 << (i & 7);
		const pr = pred ? pred[i] : NaN, bu = pr === pr ? Math.round(pr * div) : 0;
		const q = Math.round((Math.round(v * div) - bu) / step);
		recon[i] = (bu + q * step) / div;
		let z = q >= 0 ? q * 2 : -q * 2 - 1;
		while (z >= 128) { buf[p++] = (z & 127) | 128; z = Math.floor(z / 128); }
		buf[p++] = z;
	}
	return { bytes: buf.subarray(0, p), recon };
}

/** 中身（縮めを解いた後）→ 標高（m・NaN＝無効）。pred は符号化の時と同じ物（復号した親から hpxUpsampleQuadrant・div は hpxDemDiffDiv で頭から） */
export function decodeHpxDemDiff(bytes: Uint8Array, pred: ArrayLike<number> | null): Float32Array {
	const ver = bytes[2];
	if (bytes[0] !== 72 || bytes[1] !== 68 || (ver !== 1 && ver !== 2 && ver !== 3)) throw new Error("decodeHpxDemDiff: not hpxd version 1, 2 or 3");
	if (ver === 3) return decodeV3(bytes, pred);
	const M = ver === 2 ? 8 : 7, div = ver === 2 ? bytes[7] : 1;
	if (!div) throw new Error("decodeHpxDemDiff: div is 0");
	const hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN);
	let p = M + (hasMask ? n >> 3 : 0);
	for (let i = 0; i < n; i++) {
		if (hasMask && !(bytes[M + (i >> 3)] & (1 << (i & 7)))) continue;
		let z = 0, mul = 1, b: number;
		do { b = bytes[p++]; z += (b & 127) * mul; mul *= 128; } while (b & 128);
		const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
		out[i] = ((pr === pr ? Math.round(pr * div) : 0) + q * step) / div;
	}
	if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
	return out;
}

function decodeV3(bytes: Uint8Array, pred: ArrayLike<number> | null): Float32Array {
	const M = 9, unit = 2 ** ((bytes[7] << 24) >> 24), hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN);
	let p = M + (hasMask ? n >> 3 : 0);
	for (let i = 0; i < n; i++) {
		if (hasMask && !(bytes[M + (i >> 3)] & (1 << (i & 7)))) continue;
		let z = 0, mul = 1, b: number;
		do { b = bytes[p++]; z += (b & 127) * mul; mul *= 128; } while (b & 128);
		const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
		out[i] = ((pr === pr ? Math.round(pr / unit) : 0) + q * step) * unit;
	}
	if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
	return out;
}
/** 版 3 の刻み（m）と予測の祖先までの段数。版 1・2＝null */
export const hpxDemDiffV3 = (bytes: Uint8Array): { unit: number; gap: number } | null => bytes[2] === 3 ? { unit: 2 ** ((bytes[7] << 24) >> 24), gap: bytes[8] } : null;
/** 幅を中身の頭から読む（読む側が親より先に幅を知りたい時） */
export const hpxDemDiffWidth = (bytes: Uint8Array): number => bytes[5] | (bytes[6] << 8);
/** 高さの単位（1/div m）を中身の頭から読む＝親を引き伸ばす時の丸め（版 1＝1） */
export const hpxDemDiffDiv = (bytes: Uint8Array): number => (bytes[2] === 2 ? bytes[7] : 1);
