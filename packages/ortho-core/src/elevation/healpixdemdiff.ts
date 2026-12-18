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
// extend＝親の縁の外の半画素は、縁の 2 画素の傾きのまま延ばす（表示用・2026-12-17）。既定（偽）は縁の値で止める＝符号化の予測と同じ（変えると束が読めない）。
//   止めると、親の縁に接する子の 1 列目の傾きが半分になり、引き伸ばしたタイル（束に無い段）の陰影の縁に白い細線が出た（富士山の東斜面・Kenji 2026-12-17）
export function hpxUpsampleQuadrant(parent: ArrayLike<number> | null | undefined, i: number, W: number, div = 1, extend = false): Float32Array {
	const out = new Float32Array(W * W);
	if (!parent) return out.fill(NaN);
	const ox = (i & 1) * (W >> 1), oy = (i >> 1) * (W >> 1), M = W - 1;
	const lo = extend ? -1 : 0, hi = extend ? M + 1 : M;   // extend＝縁の外へ延ばす分だけ位置を止めない（下の x0・y0 は 0〜M−1 に収める）
	// 列ごとの位置（x0・x1・fx）は行によらない＝先に 1 度だけ求める（2026-12-18・M1 の worker で 1 割。値は前と同じ式＝同じ値）
	const X0 = new Int32Array(W), X1 = new Int32Array(W), FX = new Float64Array(W);
	for (let x = 0; x < W; x++) {
		const px = Math.min(hi, Math.max(lo, ox + (x + 0.5) / 2 - 0.5)), x0 = extend ? Math.min(M - 1, Math.max(0, Math.floor(px))) : Math.floor(px);
		X0[x] = x0; X1[x] = Math.min(M, x0 + 1); FX[x] = px - x0;
	}
	for (let y = 0; y < W; y++) {
		const py = Math.min(hi, Math.max(lo, oy + (y + 0.5) / 2 - 0.5)), y0 = extend ? Math.min(M - 1, Math.max(0, Math.floor(py))) : Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0;
		const r0 = y0 * W, r1 = y1 * W, row = y * W;
		for (let x = 0; x < W; x++) {
			const x0 = X0[x], x1 = X1[x], fx = FX[x];
			const a = parent[r0 + x0], b = parent[r0 + x1], c = parent[r1 + x0], d = parent[r1 + x1];
			let v: number;
			if (a === a && b === b && c === c && d === d) { const t = a + (b - a) * fx, u = c + (d - c) * fx; v = t + (u - t) * fy; }
			else if (extend && (fx < 0 || fx > 1 || fy < 0 || fy > 1)) {   // 延ばす所に無効な画素＝延ばさずに縁で止めた値（重みが負にならない）
				const cx = Math.min(1, Math.max(0, fx)), cy = Math.min(1, Math.max(0, fy));
				let s = 0, w = 0, k: number;
				k = (1 - cx) * (1 - cy); if (a === a) { s += a * k; w += k; }
				k = cx * (1 - cy); if (b === b) { s += b * k; w += k; }
				k = (1 - cx) * cy; if (c === c) { s += c * k; w += k; }
				k = cx * cy; if (d === d) { s += d * k; w += k; }
				v = w > 1e-9 ? s / w : NaN;
			}
			else {
				let s = 0, w = 0;
				if (a === a) { const k = (1 - fx) * (1 - fy); s += a * k; w += k; }
				if (b === b) { const k = fx * (1 - fy); s += b * k; w += k; }
				if (c === c) { const k = (1 - fx) * fy; s += c * k; w += k; }
				if (d === d) { const k = fx * fy; s += d * k; w += k; }
				v = w > 1e-9 ? s / w : NaN;
			}
			out[row + x] = v === v ? (div === 1 ? Math.round(v) : Math.round(v * div) / div) : NaN;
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
	// 列ごとの位置は行によらない＝先に 1 度だけ（hpxUpsampleQuadrant と同じ・値は前と同じ式）
	const X0 = new Int32Array(W), X1 = new Int32Array(W), FX = new Float64Array(W);
	for (let x = 0; x < W; x++) { const px = Math.min(M, Math.max(0, ox + (x + 0.5) / S - 0.5)), x0 = Math.floor(px); X0[x] = x0; X1[x] = Math.min(M, x0 + 1); FX[x] = px - x0; }
	for (let y = 0; y < W; y++) {
		const py = Math.min(M, Math.max(0, oy + (y + 0.5) / S - 0.5)), y0 = Math.floor(py), y1 = Math.min(M, y0 + 1), fy = py - y0, r0 = y0 * W, r1 = y1 * W;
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

// 版 4（2026-12-12・Kenji「精度を保ちつつ圧縮」「平らな場所はもっと圧縮できるはず」→ ±1 m・新しい符号化で 28 GB の見込み）：
//   頭は版 3 と同じ 9 バイト（版＝4）・マスクも同じ。残差（予測＝版 3 と同じ祖先の引き伸ばし）を、同じタイルの先に復号した隣の画素から
//   CALIC の GAP で予測し直し、その差を刻み（2·tol+1）で量子化する。量子化した値は、周りの勾配で選ぶ 12 の表（適応する頻度表）で
//   レンジ符号（Subbotin の桁上がりなし）に書く＝平らな所は 1 画素 0.1 ビットほど。大きい値（zigzag 31 以上）は逃がしの記号＋指数ゴロム。
//   符号化と復号で同じ整数の演算＝同じ値（文脈の段も整数の比較で決める）。

const V4K = 12, V4S = 32, V4ESC = V4S - 1, V4INC = 24, V4MAX = 1 << 16;
// 文脈の段：g（隣の勾配の和・刻みの単位の整数）を step と比べる。10·g ≥ step·T[k] の数（g＝0 は段 0）
const V4T = [4, 10, 18, 30, 47, 70, 103, 150, 216, 310];
function v4ctx(g: number, step: number): number { if (g === 0) return 0; let k = 1; const g10 = 10 * g; for (let j = 0; j < V4T.length && g10 >= step * V4T[j]; j++) k++; return k; }
function v4gap(A: number, B: number, C: number, D: number, AA: number, BB: number, BD: number): number {
	const dh = Math.abs(A - AA) + Math.abs(B - C) + Math.abs(B - D), dv = Math.abs(A - C) + Math.abs(B - BB) + Math.abs(D - BD);
	if (dv - dh > 80) return A;
	if (dh - dv > 80) return B;
	let p = (A + B) / 2 + (D - C) / 4;
	if (dv - dh > 32) p = (p + A) / 2; else if (dv - dh > 8) p = (3 * p + A) / 4; else if (dh - dv > 32) p = (p + B) / 2; else if (dh - dv > 8) p = (3 * p + B) / 4;
	return Math.round(p);
}
class V4Model { f = new Uint32Array(V4K * V4S).fill(1); t = new Uint32Array(V4K).fill(V4S);
	bump(c: number, s: number): void { const o = c * V4S; this.f[o + s] += V4INC; this.t[c] += V4INC; if (this.t[c] > V4MAX) { let t = 0; for (let i = 0; i < V4S; i++) { const v = (this.f[o + i] + 1) >>> 1; this.f[o + i] = v; t += v; } this.t[c] = t; } } }
const RC_TOP = 1 << 24, RC_BOT = 1 << 16;
class RcEnc { low = 0; range = 0xffffffff; out: number[] = [];
	enc(cum: number, freq: number, tot: number): void { this.range = Math.floor(this.range / tot); this.low = (this.low + cum * this.range) >>> 0; this.range = (this.range * freq) >>> 0; this.norm(); }
	norm(): void { for (;;) { if (((this.low ^ ((this.low + this.range) >>> 0)) >>> 0) >= RC_TOP) { if (this.range >= RC_BOT) break; this.range = (-this.low) & (RC_BOT - 1); } this.out.push(this.low >>> 24); this.low = (this.low << 8) >>> 0; this.range = (this.range << 8) >>> 0; } }
	finish(): void { for (let i = 0; i < 4; i++) { this.out.push(this.low >>> 24); this.low = (this.low << 8) >>> 0; } } }
function v4encSym(rc: RcEnc, m: V4Model, c: number, z: number): void {
	const s = z < V4ESC ? z : V4ESC, o = c * V4S; let cum = 0; for (let i = 0; i < s; i++) cum += m.f[o + i];
	rc.enc(cum, m.f[o + s], m.t[c]); m.bump(c, s);
	if (s === V4ESC) { const v = z - V4ESC + 1; let nb = 0; while ((v >>> (nb + 1)) > 0) nb++; for (let i = 0; i < nb; i++) rc.enc(0, 1, 2); rc.enc(1, 1, 2); for (let i = nb - 1; i >= 0; i--) rc.enc((v >>> i) & 1, 1, 2); }
}
/** 版 4 の 1 画素：rr（残差の場・刻みの単位の整数・NaN＝無効）の左・上などから予測と文脈を出す */
function v4at(rr: Float64Array, x: number, y: number, W: number): [number, number] {
	const i = y * W + x, nan = NaN;
	const a = x > 0 ? rr[i - 1] : nan, b = y > 0 ? rr[i - W] : nan, c = x > 0 && y > 0 ? rr[i - W - 1] : nan, d = y > 0 && x < W - 1 ? rr[i - W + 1] : nan;
	const aa = x > 1 ? rr[i - 2] : nan, bb = y > 1 ? rr[i - 2 * W] : nan, bd = y > 1 && x < W - 1 ? rr[i - 2 * W + 1] : nan;
	const A = a === a ? a : b === b ? b : 0, B = b === b ? b : A, C = c === c ? c : A, D = d === d ? d : B, AA = aa === aa ? aa : A, BB = bb === bb ? bb : B, BD = bd === bd ? bd : D;
	return [v4gap(A, B, C, D, AA, BB, BD), Math.abs(D - B) + Math.abs(B - C) + Math.abs(C - A)];
}

/** 版 4 で 1 枚を符号化（引数は版 3 と同じ）。全部無効＝null */
export function encodeHpxDemDiff4(h: ArrayLike<number>, pred: ArrayLike<number> | null, W: number, e: number, gap: number, tol = 1): { bytes: Uint8Array; recon: Float32Array } | null {
	if (!(Number.isInteger(e) && e >= -4 && e <= 6 && Number.isInteger(gap) && gap >= 1 && gap <= 4 && Number.isInteger(tol) && tol >= 0 && tol <= 255)) throw new Error("encodeHpxDemDiff4: bad e / gap / tol");
	const n = W * W, unit = 2 ** e, step = 2 * tol + 1, recon = new Float32Array(n).fill(NaN), rr = new Float64Array(n).fill(NaN);
	let valid = 0;
	for (let i = 0; i < n; i++) if (h[i] === h[i]) valid++;
	if (!valid) return null;
	const M = 9, hasMask = valid < n, head = new Uint8Array(M + (hasMask ? n >> 3 : 0));
	head[0] = 72; head[1] = 68; head[2] = 4; head[3] = hasMask ? 1 : 0; head[4] = tol; head[5] = W & 255; head[6] = W >>> 8; head[7] = e & 255; head[8] = gap;
	const rc = new RcEnc(), m = new V4Model();
	for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
		const i = y * W + x, v = h[i]; if (v !== v) continue;
		if (hasMask) head[M + (i >> 3)] |= 1 << (i & 7);
		const pr = pred ? pred[i] : NaN, bu = pr === pr ? Math.round(pr / unit) : 0, r = Math.round(v / unit) - bu;
		const [p, g] = v4at(rr, x, y, W), q = Math.round((r - p) / step);
		v4encSym(rc, m, v4ctx(g, step), q >= 0 ? q * 2 : -q * 2 - 1);
		rr[i] = p + q * step; recon[i] = (bu + rr[i]) * unit;
	}
	rc.finish();
	const bytes = new Uint8Array(head.length + rc.out.length); bytes.set(head); bytes.set(rc.out, head.length);
	return { bytes, recon };
}

// 復号（2026-12-18・M1 で止めてから揃うまでの worker の 6 割がここ）：符号化と同じ整数の演算をそのまま、1 つの関数の中に並べた形。
// 画素ごとの配列（v4at の戻り）・関数の呼び出し（v4ctx・v4gap・RcDec・V4Model）を作らない＝値は前の形とビットまで同じ（tests/healpix-demdiff-v4.mjs）
function decodeV4(bytes: Uint8Array, pred: ArrayLike<number> | null): Float32Array {
	const M = 9, unit = 2 ** ((bytes[7] << 24) >> 24), hasMask = (bytes[3] & 1) === 1, step = 2 * bytes[4] + 1, W = bytes[5] | (bytes[6] << 8), n = W * W;
	const out = new Float32Array(n).fill(NaN), rr = new Float64Array(n).fill(NaN), H = M + (hasMask ? n >> 3 : 0), L = bytes.length;
	if (H + 4 > L) throw new Error("decodeHpxDemDiff: truncated payload");
	// 文脈の段（v4ctx）を勾配 g ごとの表に＝g が最後のしきいより大きければ最上段（2026-12-18・同じ値）
	const NT = V4T.length, GL = Math.ceil(step * V4T[NT - 1] / 10) + 1, ctxT = new Uint8Array(GL);
	for (let g = 1; g < GL; g++) { let k = 1; for (let j = 0; j < NT && 10 * g >= step * V4T[j]; j++) k++; ctxT[g] = k; }
	const f = new Uint32Array(V4K * V4S).fill(1), tt = new Uint32Array(V4K).fill(V4S);
	let low = 0, range = 0xffffffff, code = 0, p = H;
	for (let k = 0; k < 4; k++) code = ((code << 8) | (p < L ? bytes[p++] : (p++, 0))) >>> 0;
	for (let y = 0; y < W; y++) {
		const row = y * W, inner = !hasMask && y > 1;
		for (let x = 0; x < W; x++) {
			const i = row + x;
			if (hasMask && !(bytes[M + (i >> 3)] & (1 << (i & 7)))) continue;
			// 隣（左 a・上 b・左上 c・右上 d・左 2 つ aa・上 2 つ bb・右上の上 bd）＝v4at と同じ代わりの値
			let A: number, B: number, C: number, D: number, AA: number, BB: number, BD: number;
			if (inner && x > 1 && x < W - 1) { A = rr[i - 1]; B = rr[i - W]; C = rr[i - W - 1]; D = rr[i - W + 1]; AA = rr[i - 2]; BB = rr[i - 2 * W]; BD = rr[i - 2 * W + 1]; }   // マスク無しの内側＝隣は全部在る
			else {
				const a = x > 0 ? rr[i - 1] : NaN, b = y > 0 ? rr[i - W] : NaN, c = x > 0 && y > 0 ? rr[i - W - 1] : NaN, d = y > 0 && x < W - 1 ? rr[i - W + 1] : NaN;
				const aa = x > 1 ? rr[i - 2] : NaN, bb = y > 1 ? rr[i - 2 * W] : NaN, bd = y > 1 && x < W - 1 ? rr[i - 2 * W + 1] : NaN;
				A = a === a ? a : b === b ? b : 0; B = b === b ? b : A; C = c === c ? c : A; D = d === d ? d : B; AA = aa === aa ? aa : A; BB = bb === bb ? bb : B; BD = bd === bd ? bd : D;
			}
			// 予測（v4gap）
			const dh = Math.abs(A - AA) + Math.abs(B - C) + Math.abs(B - D), dv = Math.abs(A - C) + Math.abs(B - BB) + Math.abs(D - BD);
			let pr: number;
			if (dv - dh > 80) pr = A;
			else if (dh - dv > 80) pr = B;
			else {
				let q = (A + B) / 2 + (D - C) / 4;
				if (dv - dh > 32) q = (q + A) / 2; else if (dv - dh > 8) q = (3 * q + A) / 4; else if (dh - dv > 32) q = (q + B) / 2; else if (dh - dv > 8) q = (3 * q + B) / 4;
				pr = Math.round(q);
			}
			// 文脈の段（v4ctx）
			const g = Math.abs(D - B) + Math.abs(B - C) + Math.abs(C - A);
			let cx = 0;
			if (g !== 0) cx = g < GL ? ctxT[g] : NT + 1;
			// 記号（v4decSym・RcDec.freq/dec・V4Model.bump）
			const o = cx * V4S, tot = tt[cx];
			range = Math.floor(range / tot);
			let fv = Math.floor(((code - low) >>> 0) / range); if (fv >= tot) fv = tot - 1;
			let s = 0, cum = 0;
			while (s < V4ESC && cum + f[o + s] <= fv) { cum += f[o + s]; s++; }
			low = (low + cum * range) >>> 0; range = (range * f[o + s]) >>> 0;
			for (;;) { if (((low ^ ((low + range) >>> 0)) >>> 0) >= RC_TOP) { if (range >= RC_BOT) break; range = (-low) & (RC_BOT - 1); } code = ((code << 8) | (p < L ? bytes[p++] : (p++, 0))) >>> 0; low = (low << 8) >>> 0; range = (range << 8) >>> 0; }
			f[o + s] += V4INC; tt[cx] += V4INC;
			if (tt[cx] > V4MAX) { let t = 0; for (let k = 0; k < V4S; k++) { const v = (f[o + k] + 1) >>> 1; f[o + k] = v; t += v; } tt[cx] = t; }
			let z = s;
			if (s === V4ESC) {
				// 逃がし：指数ゴロム（1 ビットずつ・確率 1/2）
				let nb = 0, v = 1;
				for (let phase = 0; ; ) {
					// 確率 1/2 の 1 ビット：range/2 は右へ 1 つずらすのと同じ・floor((code−low)/range) は 0 か 1（2 以上は 1 に丸めていた）＝比べるだけ
					range >>>= 1;
					const bit = ((code - low) >>> 0) >= range ? 1 : 0;
					if (bit) low = (low + range) >>> 0;
					for (;;) { if (((low ^ ((low + range) >>> 0)) >>> 0) >= RC_TOP) { if (range >= RC_BOT) break; range = (-low) & (RC_BOT - 1); } code = ((code << 8) | (p < L ? bytes[p++] : (p++, 0))) >>> 0; low = (low << 8) >>> 0; range = (range << 8) >>> 0; }
					if (phase === 0) { if (bit) { phase = 1; if (nb === 0) break; continue; } if (++nb > 30) throw new Error("decodeHpxDemDiff: bad escape"); }
					else { v = v * 2 + bit; if (++phase > nb) break; }
				}
				z = v - 1 + V4ESC;
			}
			const q = z & 1 ? -(z + 1) / 2 : z / 2, pv = pred ? pred[i] : NaN, bu = pv === pv ? Math.round(pv / unit) : 0;
			rr[i] = pr + q * step; out[i] = (bu + rr[i]) * unit;
		}
	}
	if (p > L + 4) throw new Error("decodeHpxDemDiff: truncated payload");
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
	if (bytes[0] !== 72 || bytes[1] !== 68 || (ver !== 1 && ver !== 2 && ver !== 3 && ver !== 4)) throw new Error("decodeHpxDemDiff: not hpxd version 1 to 4");
	if (ver === 3) return decodeV3(bytes, pred);
	if (ver === 4) return decodeV4(bytes, pred);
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
/** 版 3・4 の刻み（m）と予測の祖先までの段数。版 1・2＝null */
export const hpxDemDiffV3 = (bytes: Uint8Array): { unit: number; gap: number } | null => bytes[2] === 3 || bytes[2] === 4 ? { unit: 2 ** ((bytes[7] << 24) >> 24), gap: bytes[8] } : null;
/** 幅を中身の頭から読む（読む側が親より先に幅を知りたい時） */
export const hpxDemDiffWidth = (bytes: Uint8Array): number => bytes[5] | (bytes[6] << 8);
/** 高さの単位（1/div m）を中身の頭から読む＝親を引き伸ばす時の丸め（版 1＝1） */
export const hpxDemDiffDiv = (bytes: Uint8Array): number => (bytes[2] === 2 ? bytes[7] : 1);
