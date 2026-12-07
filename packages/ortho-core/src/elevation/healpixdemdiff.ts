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
// 依存なし＝焼き手（scripts/encode-healpix-demdiff.mjs）・読む側・検定（tests/healpix-demdiff.mjs）が使う。

// 2 倍の引き伸ばしで読む親の画素と端数は、列（行）ごとに決まる＝幅と象限の寄せ（0 か W/2）ごとに 1 度だけ作る（2026-12-07）。
// 旧＝画素ごとに min／max／floor を計算（512² で 26 万回×2）。値の式と演算の順は同じ＝ビット同値
interface UpAxis { i0: Int32Array; i1: Int32Array; f: Float64Array }
const upAxes = new Map<number, UpAxis>();
function upAxis(W: number, o: number): UpAxis {
	const key = W * 2 + (o ? 1 : 0);
	let ax = upAxes.get(key);
	if (!ax) {
		const M = W - 1, i0 = new Int32Array(W), i1 = new Int32Array(W), f = new Float64Array(W);
		for (let x = 0; x < W; x++) { const p = Math.min(M, Math.max(0, o + (x + 0.5) / 2 - 0.5)); i0[x] = Math.floor(p); i1[x] = Math.min(M, i0[x] + 1); f[x] = p - i0[x]; }
		upAxes.set(key, ax = { i0, i1, f });
	}
	return ax;
}
/** 親（W×W・復号した値・NaN＝無効）の象限 i（NESTED の順＝列 (i&1)・行 (i>>1)）を 2 倍に引き伸ばした予測（1/div m に丸める・既定＝整数 m・NaN＝親が無い） */
export function hpxUpsampleQuadrant(parent: ArrayLike<number> | null | undefined, i: number, W: number, div = 1): Float32Array {
	const out = new Float32Array(W * W);
	if (!parent) return out.fill(NaN);
	const ax = upAxis(W, (i & 1) * (W >> 1)), ay = upAxis(W, (i >> 1) * (W >> 1)), X0 = ax.i0, X1 = ax.i1, FX = ax.f, one = div === 1;
	for (let y = 0; y < W; y++) {
		const r0 = ay.i0[y] * W, r1 = ay.i1[y] * W, fy = ay.f[y], row = y * W;
		for (let x = 0; x < W; x++) {
			const x0 = X0[x], x1 = X1[x], fx = FX[x];
			const a = parent[r0 + x0], b = parent[r0 + x1], c = parent[r1 + x0], d = parent[r1 + x1];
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
			out[row + x] = v === v ? (one ? Math.round(v) : Math.round(v * div) / div) : NaN;
		}
	}
	return out;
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
	if (bytes[0] !== 72 || bytes[1] !== 68 || (ver !== 1 && ver !== 2)) throw new Error("decodeHpxDemDiff: not hpxd version 1 or 2");
	const M = ver === 2 ? 8 : 7, div = ver === 2 ? bytes[7] : 1;
	if (!div) throw new Error("decodeHpxDemDiff: div is 0");
	const hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN);
	let p = M + (hasMask ? n >> 3 : 0);
	for (let i = 0; i < n; i++) {
		if (hasMask && !(bytes[M + (i >> 3)] & (1 << (i & 7)))) continue;
		// varint：4 バイトまで（2^28 未満＝ほぼ全部）は整数のビット演算で読む。それを越える分だけ旧の足し上げ（値は同じ・2026-12-07）
		let b = bytes[p++], z = b & 127;
		if (b & 128) { b = bytes[p++]; z |= (b & 127) << 7;
			if (b & 128) { b = bytes[p++]; z |= (b & 127) << 14;
				if (b & 128) { b = bytes[p++]; z |= (b & 127) << 21;
					if (b & 128) { let mul = 268435456; do { b = bytes[p++]; z += (b & 127) * mul; mul *= 128; } while (b & 128); } } } }
		const q = z & 1 ? -(z + 1) / 2 : z / 2, pr = pred ? pred[i] : NaN;
		out[i] = ((pr === pr ? Math.round(pr * div) : 0) + q * step) / div;
	}
	if (p > bytes.length) throw new Error("decodeHpxDemDiff: truncated payload");
	return out;
}

/** 幅を中身の頭から読む（読む側が親より先に幅を知りたい時） */
export const hpxDemDiffWidth = (bytes: Uint8Array): number => bytes[5] | (bytes[6] << 8);
/** 高さの単位（1/div m）を中身の頭から読む＝親を引き伸ばす時の丸め（版 1＝1） */
export const hpxDemDiffDiv = (bytes: Uint8Array): number => (bytes[2] === 2 ? bytes[7] : 1);
