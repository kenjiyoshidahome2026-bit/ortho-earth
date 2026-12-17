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
export function decodeIntGeom(u8: Uint8Array, row: number, scale: number, sink: IntGeomSink): boolean {
	let p = 0;
	const uv = (): number => { let v = 0, m = 1, b: number; do { b = u8[p++]; v += (b & 0x7f) * m; m *= 128; } while (b & 0x80); return v; };
	const sv = (): number => { const v = uv(); return v % 2 ? -(v + 1) / 2 : v / 2; };
	const ni = uv(); if (!ni) return false;
	const plan: { type: number; parts: { kind: number; n: number }[] }[] = [];
	for (let i = 0; i < ni; i++) {
		const t = uv(), parts: { kind: number; n: number }[] = [];
		if (t === 0) parts.push({ kind: KIND.POINT, n: 1 });
		else if (t === 1) { const n = uv(); for (let k = 0; k < n; k++) parts.push({ kind: KIND.POINT, n: 1 }); }
		else if (t === 2) parts.push({ kind: KIND.LINE, n: uv() });
		else if (t === 3) { const n = uv(); for (let k = 0; k < n; k++) parts.push({ kind: KIND.LINE, n: uv() }); }
		else if (t === 4) { const n = uv(); for (let k = 0; k < n; k++) parts.push({ kind: k ? KIND.HOLE : KIND.OUTER, n: uv() }); }
		else if (t === 5) { const np = uv(); for (let a = 0; a < np; a++) { const nr = uv(); for (let k = 0; k < nr; k++) parts.push({ kind: k ? KIND.HOLE : KIND.OUTER, n: uv() }); } }
		plan.push({ type: t, parts });
	}
	sink.beginFeature(row, ni === 1 ? plan[0].type : 6);
	let x = 0, y = 0;
	for (const it of plan) for (const pt of it.parts) {
		if (pt.kind === KIND.POINT) { x += sv(); y += sv(); sink.point(x * scale, y * scale); continue; }
		sink.beginPart(pt.kind);
		for (let k = 0; k < pt.n; k++) { x += sv(); y += sv(); sink.vertex(x * scale, y * scale); }
		sink.endPart();
	}
	sink.endFeature();
	return true;
}
