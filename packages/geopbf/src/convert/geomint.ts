// convert/geomint.ts ── 描く用の整数の幾何（GeoParquet の追加の列・BYTE_ARRAY・1 行 1 値）。WKB（倍精度）の代わりに読む（2026-12-17・Kenji「整数列を入れて比べてみよう」）。
// 形（v1）：varint 要素数 → 要素ごとに varint 型（GeoPBF と同じ 0 Point・1 MultiPoint・2 LineString・3 MultiLineString・4 Polygon・5 MultiPolygon）＋長さの並び
//   （1/2: 頂点数・3/4: 部分数＋各長さ・5: 多角形数＋各（環数＋各長さ））→ 全頂点の座標を 10^-precision 度の整数の差分（zigzag varint・x,y の順・行の頭は 0 から）。
//   環は閉じる点を持たない。行どうしは独立（その行だけ解ける）。
/** 1 要素（GeoPBF の FeaturePlan の要素と同じ形） */
export interface IntGeomItem { type: number; lens: number[]; n: number; off: number }

class W { a = new Uint8Array(256); n = 0;
	byte(b: number) { if (this.n === this.a.length) { const b2 = new Uint8Array(this.n * 2); b2.set(this.a); this.a = b2; } this.a[this.n++] = b; }
	uv(v: number) { while (v >= 0x80) { this.byte((v & 0x7f) | 0x80); v = Math.floor(v / 128); } this.byte(v); }
	sv(v: number) { this.uv(v < 0 ? -2 * v - 1 : 2 * v); }
	out() { return this.a.slice(0, this.n); } }

/** xy＝整数の頂点（GeoPBF の精度）・div＝割る数（1＝そのまま・10＝1 桁落とす） */
export function encodeIntGeom(items: IntGeomItem[], xy: Int32Array, div = 1): Uint8Array {
	const w = new W();
	w.uv(items.length);
	for (const it of items) {
		w.uv(it.type);
		if (it.type === 1 || it.type === 2) w.uv(it.n);
		else if (it.type === 3 || it.type === 4) { w.uv(it.lens.length); for (const l of it.lens) w.uv(l); }
		else if (it.type === 5) for (const l of it.lens) w.uv(l);   // [多角形数, 環数, 長さ…, 環数, 長さ…]
	}
	let px = 0, py = 0;
	for (const it of items) for (let v = it.off; v < it.off + it.n; v++) {
		const x = div === 1 ? xy[v * 2] : Math.round(xy[v * 2] / div), y = div === 1 ? xy[v * 2 + 1] : Math.round(xy[v * 2 + 1] / div);
		w.sv(x - px); w.sv(y - py); px = x; py = y;
	}
	return w.out();
}

/** 解く側の受け口（columnar の flatBuilder と同じ呼び方） */
export interface IntGeomSink { beginFeature(row: number, type: number): void; point(x: number, y: number): void; beginPart(kind: number): void; vertex(x: number, y: number): void; endPart(): void; endFeature(): void }
const KIND = { POINT: 0, LINE: 1, OUTER: 2, HOLE: 3 };
/** u8 を解いて sink へ（座標は整数×scale＝度）。型は 1 要素ならその型・複数なら GeometryCollection(6) */
let PK = new Int32Array(256);   // 部分の (種類, 頂点数) の控え（使い回し）
export function decodeIntGeom(u8: Uint8Array, row: number, scale: number, sink: IntGeomSink): boolean {
	let p = 0;
	const uv = (): number => { let b = u8[p++]; if (b < 0x80) return b; let v = b & 0x7f, m = 128; do { b = u8[p++]; v += (b & 0x7f) * m; m *= 128; } while (b & 0x80); return v; };
	const ni = uv(); if (!ni) return false;
	let np = 0, type0 = 6;
	const put = (kind: number, n: number): void => { if (np * 2 + 2 > PK.length) { const b = new Int32Array(PK.length * 2); b.set(PK); PK = b; } PK[np * 2] = kind; PK[np * 2 + 1] = n; np++; };
	for (let i = 0; i < ni; i++) {
		const t = uv(); if (i === 0) type0 = t;
		if (t === 0) put(KIND.POINT, 1);
		else if (t === 1) { const n = uv(); for (let k = 0; k < n; k++) put(KIND.POINT, 1); }
		else if (t === 2) put(KIND.LINE, uv());
		else if (t === 3) { const n = uv(); for (let k = 0; k < n; k++) put(KIND.LINE, uv()); }
		else if (t === 4) { const n = uv(); for (let k = 0; k < n; k++) put(k ? KIND.HOLE : KIND.OUTER, uv()); }
		else if (t === 5) { const n = uv(); for (let a = 0; a < n; a++) { const nr = uv(); for (let k = 0; k < nr; k++) put(k ? KIND.HOLE : KIND.OUTER, uv()); } }
	}
	sink.beginFeature(row, ni === 1 ? type0 : 6);
	let x = 0, y = 0;
	for (let q = 0; q < np; q++) {
		const kind = PK[q * 2], n = PK[q * 2 + 1];
		if (kind !== KIND.POINT) sink.beginPart(kind);
		for (let k = 0; k < n; k++) {
			let b = u8[p++], v = b & 0x7f, m = 128; while (b & 0x80) { b = u8[p++]; v += (b & 0x7f) * m; m *= 128; } x += (v & 1) ? -(v + 1) / 2 : v / 2;
			b = u8[p++]; v = b & 0x7f; m = 128; while (b & 0x80) { b = u8[p++]; v += (b & 0x7f) * m; m *= 128; } y += (v & 1) ? -(v + 1) / 2 : v / 2;
			if (kind === KIND.POINT) sink.point(x * scale, y * scale); else sink.vertex(x * scale, y * scale);
		}
		if (kind !== KIND.POINT) sink.endPart();
	}
	sink.endFeature();
	return true;
}
