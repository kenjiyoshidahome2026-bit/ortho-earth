// Surfel Block version 6 と MLT の枠＝EqualTiles の kind "surfels" の束の中身（EqualTiles SPEC 7 節・encoding "surfel-block-v6"・2026-12-23）。
// 形の定義＝dwg7/dorayaki の documents/format.md（CC0・実験）。ここはその文書だけから書いた読み手と書き手。タイルの番地と置き方は持たない（使う側が決める）。
//   タイル＝枠の並び [varint 長さ][u8 札][中身]。0xD0＝Surfel Block（円盤）・0xD1＝分類（円盤 1 つに 1 byte）。知らない札は飛ばす。
//   円盤＝12 byte（96 bit・下の位から）：x13 y13 z14 sx7 sy7 sz7 回転17 r6 g6 b6

export const SURFEL_ENCODING = "surfel-block-v6";
export const FRAME_SURFELS = 0xd0, FRAME_CLASSES = 0xd1;
const MAGIC = 0x46525344 /* "DSRF" */, CLS_MAGIC = 0x534c4344 /* "DCLS" */, HEAD = 40, REC = 12;

/** 枠ごとの中身（入力への窓）。長さが合わない＝投げる */
export function surfelFrames(tile: Uint8Array): { tag: number; body: Uint8Array }[] {
	const out: { tag: number; body: Uint8Array }[] = [];
	for (let p = 0; p < tile.length;) {
		let size = 0, mul = 1, b: number, k = 0;
		do { if (p >= tile.length || k++ > 4) throw new Error("surfels: bad frame size"); b = tile[p++]; size += (b & 127) * mul; mul *= 128; } while (b & 128);
		if (size < 1 || p + size > tile.length) throw new Error("surfels: frame runs past the tile");
		out.push({ tag: tile[p], body: tile.subarray(p + 1, p + size) }); p += size;
	}
	return out;
}
export function wrapFrame(tag: number, body: Uint8Array): Uint8Array<ArrayBuffer> {
	const v: number[] = []; let n = body.length + 1;
	do { v.push(n > 127 ? (n % 128) | 128 : n); n = Math.floor(n / 128); } while (n);
	const o = new Uint8Array(v.length + 1 + body.length); o.set(v); o[v.length] = tag; o.set(body, v.length + 1); return o;
}

/** 解いた円盤。u, v＝タイルの中の 0..1・z＝m。rot（17 bit）と rgb（18 bit）は詰めたまま＝書き直しても値が変わらない */
export interface Surfels { n: number; alpha: number; u: Float64Array; v: Float64Array; z: Float64Array; /** 標準偏差（m）n×3 */ s: Float32Array; rot: Uint32Array; rgb: Uint32Array }

export function decodeSurfels(b: Uint8Array): Surfels {
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
	if (b.length < HEAD || dv.getUint32(0, true) !== MAGIC) throw new Error("surfels: not a Surfel Block");
	const ver = dv.getUint16(4, true); if (ver !== 6 || dv.getUint16(6, true) !== REC) throw new Error(`surfels: unsupported version ${ver}`);
	const n = dv.getUint32(8, true), L = dv.getUint32(12, true), z0 = dv.getFloat64(16, true), dz = dv.getFloat64(24, true), s0 = dv.getFloat32(32, true);
	if (L < 1 || L > 64 || b.length !== HEAD + 4 * L + REC * n) throw new Error("surfels: length does not match the header");
	if (!Number.isFinite(z0) || !(dz > 0) || !Number.isFinite(dz) || !Number.isFinite(s0)) throw new Error("surfels: bad z or scale grid");
	const o: Surfels = { n, alpha: b[36], u: new Float64Array(n), v: new Float64Array(n), z: new Float64Array(n), s: new Float32Array(n * 3), rot: new Uint32Array(n), rgb: new Uint32Array(n) };
	const st = Float32Array.from({ length: 128 }, (_, c) => 2 ** (s0 + c / 6));
	for (let i = 0, p = HEAD + 4 * L; i < n; i++, p += REC) {
		const a = dv.getUint32(p, true), c = dv.getUint32(p + 4, true), d = dv.getUint32(p + 8, true);
		o.u[i] = (a & 8191) / 8192; o.v[i] = ((a >>> 13) & 8191) / 8192; o.z[i] = z0 + ((a >>> 26) | ((c & 255) << 6)) * dz;
		o.s[i * 3] = st[(c >>> 8) & 127]; o.s[i * 3 + 1] = st[(c >>> 15) & 127]; o.s[i * 3 + 2] = st[(c >>> 22) & 127];
		o.rot[i] = (c >>> 29) | ((d & 16383) << 3); o.rgb[i] = d >>> 14;
	}
	return o;
}

export function encodeSurfels(d: Surfels): Uint8Array<ArrayBuffer> {
	const n = d.n; let zl = Infinity, zh = -Infinity, sl = Infinity;
	for (let i = 0; i < n; i++) { zl = Math.min(zl, d.z[i]); zh = Math.max(zh, d.z[i]); }
	for (let i = 0; i < n * 3; i++) sl = Math.min(sl, d.s[i]);
	if (!n) { zl = zh = 0; sl = 1; }
	if (!Number.isFinite(zl) || !Number.isFinite(zh) || !(sl > 0)) throw new Error("surfels: positions and scales must be finite, scales > 0");
	const o = new Uint8Array(HEAD + 4 + REC * n), dv = new DataView(o.buffer), dz = Math.max(0.001, (zh - zl) / 16383), s0 = Math.fround(Math.log2(sl));
	dv.setUint32(0, MAGIC, true); dv.setUint16(4, 6, true); dv.setUint16(6, REC, true); dv.setUint32(8, n, true); dv.setUint32(12, 1, true);
	dv.setFloat64(16, zl, true); dv.setFloat64(24, dz, true); dv.setFloat32(32, s0, true); o[36] = d.alpha; dv.setUint32(HEAD, n, true);
	const q13 = (t: number): number => { if (!(t >= 0 && t < 1)) throw new Error("surfels: x and y must be in [0, 1)"); return Math.min(8191, Math.round(t * 8192)); };
	const qs = (s: number): number => Math.max(0, Math.min(127, Math.round((Math.log2(s) - s0) * 6)));
	for (let i = 0, p = HEAD + 4; i < n; i++, p += REC) {
		const z = Math.min(16383, Math.round((d.z[i] - zl) / dz));
		dv.setUint32(p, (q13(d.u[i]) | (q13(d.v[i]) << 13) | ((z & 63) << 26)) >>> 0, true);
		dv.setUint32(p + 4, ((z >>> 6) | (qs(d.s[i * 3]) << 8) | (qs(d.s[i * 3 + 1]) << 15) | (qs(d.s[i * 3 + 2]) << 22) | ((d.rot[i] & 7) << 29)) >>> 0, true);
		dv.setUint32(p + 8, ((d.rot[i] >>> 3) | (d.rgb[i] << 14)) >>> 0, true);
	}
	return o;
}

/** 詰めた回転 → 四元数 (x, y, z, w)。軸＝円盤の軸 → 東・南・上（format.md の枠） */
export function surfelQuat(rot: number, out: number[] = [0, 0, 0, 1]): number[] {
	const m = rot & 3, q = [0, 0, 0, 0]; let r = 1;
	for (let k = 0, sh = 2; k < 4; k++) { if (k === m) continue; const c = (rot >>> sh) & 31; if (c === 31) throw new Error("surfels: invalid rotation code"); q[k] = (c - 15) / 15 * Math.SQRT1_2; r -= q[k] * q[k]; sh += 5; }
	q[m] = Math.sqrt(Math.max(0, r)); const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
	out[0] = q[1] / l; out[1] = q[2] / l; out[2] = q[3] / l; out[3] = q[0] / l; return out;
}

/** 分類の枠（0xD1）→ 円盤ごとの符号（ASPRS＋64＝空からの複数反射＝植生）。gunzip は使う側が渡す（ブラウザ＝DecompressionStream・node＝zlib） */
export async function decodeClasses(b: Uint8Array, n: number, gunzip: (b: Uint8Array) => Uint8Array | Promise<Uint8Array>): Promise<Uint8Array> {
	const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
	if (b.length < 12 || dv.getUint32(0, true) !== CLS_MAGIC || b[4] !== 1 || b[5] > 1) throw new Error("surfels: bad class plane");
	if (dv.getUint32(8, true) !== n) throw new Error("surfels: class plane count differs from the block");
	const c = b[5] ? await gunzip(b.subarray(12)) : b.subarray(12);
	if (c.length !== n) throw new Error("surfels: class plane length differs from its count");
	return c;
}
export function encodeClasses(cls: Uint8Array, gz: Uint8Array | null = null): Uint8Array<ArrayBuffer> {
	const c = gz ?? cls, o = new Uint8Array(12 + c.length), dv = new DataView(o.buffer);
	dv.setUint32(0, CLS_MAGIC, true); o[4] = 1; o[5] = gz ? 1 : 0; dv.setUint32(8, cls.length, true); o.set(c, 12); return o;
}
/** 植生の符号（LAS 3・4・5 と 64） */
export const isVegetation = (c: number): boolean => (c >= 3 && c <= 5) || c === 64;
