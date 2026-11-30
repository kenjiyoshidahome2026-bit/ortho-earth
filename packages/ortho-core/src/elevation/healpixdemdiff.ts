// 標高の EqualTiles を「親との差」で持つ形（hpxd・2026-11-30・docs/design/healpix.md §7）。
// 本人（2026-11-30）「100G は大きすぎ」「相対値とか」「高低差の大きいものは、それなりに持つ」→ 実タイルで比べてカードで「親との差・誤差 1m」。
// 子のタイル＝親（1 段粗い・復号した値）の象限を 2 倍にバイリニアで引き伸ばし、整数 m に丸めた物を予測にして、残差 r＝h−予測 を刻み 2·tol+1 で量子化する。
//   元が整数 m なので、刻み 3（tol 1）でも誤差は ±1 m に収まる。予測は「復号した親」から作る＝段を下っても誤差はたまらない（閉ループ）。
//   親の無い所（いちばん粗い段・親が NaN の画素）は予測 0＝高さそのものを同じ刻みで持つ。
// 1 枚の中身（deflate-raw で縮める前）：
//   "HD" ・版 1 ・旗（bit0＝無効の画素あり＝マスクが続く） ・tol（u8） ・幅（u16 LE） ・[マスク：幅²/8 バイト・1＝有効・行優先・bit は下位から]
//   ・有効な画素ごとに量子化した残差 q を zigzag の varint で（行優先）。全部無効のタイルは作らない（null）。
// 依存なし＝焼き手（scripts/encode-healpix-demdiff.mjs）・読む側・検定（tests/healpix-demdiff.mjs）が使う。

/** 親（W×W・復号した値・NaN＝無効）の象限 i（NESTED の順＝列 (i&1)・行 (i>>1)）を 2 倍に引き伸ばした予測（整数 m・NaN＝親が無い） */
export function hpxUpsampleQuadrant(parent: ArrayLike<number> | null | undefined, i: number, W: number): Float32Array {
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
			out[y * W + x] = v === v ? Math.round(v) : NaN;
		}
	}
	return out;
}

/** 1 枚を符号化：h＝標高（m・NaN＝無効）・pred＝予測（hpxUpsampleQuadrant・null＝親なし）。戻り＝中身（縮める前）と復号した値（子の予測に使う）。全部無効＝null */
export function encodeHpxDemDiff(h: ArrayLike<number>, pred: ArrayLike<number> | null, W: number, tol = 1): { bytes: Uint8Array; recon: Float32Array } | null {
	if (!(tol >= 0 && tol <= 255 && Number.isInteger(tol))) throw new Error("encodeHpxDemDiff: tol must be an integer 0..255");
	const n = W * W, step = 2 * tol + 1, recon = new Float32Array(n).fill(NaN);
	let valid = 0;
	for (let i = 0; i < n; i++) if (h[i] === h[i]) valid++;
	if (!valid) return null;
	const hasMask = valid < n, H = 7 + (hasMask ? n >> 3 : 0), buf = new Uint8Array(H + valid * 5);
	buf[0] = 72; buf[1] = 68; buf[2] = 1; buf[3] = hasMask ? 1 : 0; buf[4] = tol; buf[5] = W & 255; buf[6] = W >>> 8;
	let p = H;
	for (let i = 0; i < n; i++) {
		const v = h[i]; if (v !== v) continue;
		if (hasMask) buf[7 + (i >> 3)] |= 1 << (i & 7);
		const pr = pred ? pred[i] : NaN, base = pr === pr ? pr : 0;
		const r = Math.round(v) - base, q = Math.round(r / step);
		recon[i] = base + q * step;
		let z = q >= 0 ? q * 2 : -q * 2 - 1;
		while (z >= 128) { buf[p++] = (z & 127) | 128; z = Math.floor(z / 128); }
		buf[p++] = z;
	}
	return { bytes: buf.subarray(0, p), recon };
}

/** 中身（縮めを解いた後）→ 標高（m・NaN＝無効）。pred は符号化の時と同じ物（復号した親から hpxUpsampleQuadrant） */
export function decodeHpxDemDiff(bytes: Uint8Array, pred: ArrayLike<number> | null): Float32Array {
	if (bytes[0] !== 72 || bytes[1] !== 68 || bytes[2] !== 1) throw new Error("decodeHpxDemDiff: not hpxd version 1");
	const hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN);
	let p = 7 + (hasMask ? n >> 3 : 0);
	for (let i = 0; i < n; i++) {
		if (hasMask && !(bytes[7 + (i >> 3)] & (1 << (i & 7)))) continue;
		let z = 0, mul = 1, b: number;
		do { b = bytes[p++]; z += (b & 127) * mul; mul *= 128; } while (b & 128);
		const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
		out[i] = (pr === pr ? pr : 0) + q * step;
	}
	if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
	return out;
}

/** 幅を中身の頭から読む（読む側が親より先に幅を知りたい時） */
export const hpxDemDiffWidth = (bytes: Uint8Array): number => bytes[5] | (bytes[6] << 8);
