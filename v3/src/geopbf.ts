// GeoPBF を読む（描くのに要る所だけ：名前・キー・精度と、地物の形と属性）。形式の正本は packages/geopbf の「pbf spec.md」。
/** 形：0 点・1 線・2 面（穴も部品の 1 つ＝偶奇で塗る）。parts＝経度, 緯度 の列 */
export interface Shape { type: 0 | 1 | 2; parts: Float64Array[]; props: Record<string, unknown> }

const text = new TextDecoder();
class Reader {
	pos: number; end: number; private b: Uint8Array;
	constructor(b: Uint8Array, pos = 0, end = b.length) { this.b = b; this.pos = pos; this.end = end; }
	varint(): number { let v = 0, k = 1; for (;;) { if (this.pos >= this.end) throw new Error("the GeoPBF is cut short"); const c = this.b[this.pos++]; v += (c & 127) * k; if (c < 128) return v; k *= 128; } }
	svarint(): number { const v = this.varint(); return v % 2 ? -(v + 1) / 2 : v / 2; }
	/** 長さの付いた欄の中身。読む位置はその後ろへ進む */
	sub(): Reader { const n = this.varint(), at = this.pos; this.pos += n; if (this.pos > this.end) throw new Error("the GeoPBF is cut short"); return new Reader(this.b, at, this.pos); }
	bytes(): Uint8Array { return this.b.subarray(this.pos, this.end); }
	list(signed = false): number[] { const out: number[] = []; while (this.pos < this.end) out.push(signed ? this.svarint() : this.varint()); return out; }
	/** 欄を順に渡す。fn が読まなかった欄は飛ばす */
	each(fn: (tag: number, r: Reader) => void): void {
		while (this.pos < this.end) {
			const k = this.varint(), wire = k % 8, at = this.pos; fn(Math.floor(k / 8), this); if (this.pos !== at) continue;
			if (wire === 0) this.varint(); else if (wire === 1) this.pos += 8; else if (wire === 2) this.sub(); else if (wire === 5) this.pos += 4; else throw new Error("this is not a GeoPBF");
		}
	}
	double(): number { const v = new DataView(this.b.buffer, this.b.byteOffset + this.pos, 8).getFloat64(0, true); this.pos += 8; return v; }
}
/** 属性の値。色・絵・関数などは描くのに要らない＝undefined */
function value(r: Reader): unknown {
	let v: unknown;
	r.each((type, q) => {
		if (type === 0) { q.pos = q.end; v = null; } else if (type === 1) v = !!q.varint(); else if (type === 2) v = q.svarint(); else if (type === 3) v = q.double(); else if (type === 4) v = text.decode(q.sub().bytes());
		else if (type === 5) v = new Date(q.svarint() * 1000).toISOString(); else if (type === 8) v = JSON.parse(text.decode(q.sub().bytes()));
	});
	return v;
}
/** 形 1 つを部品に分けて足す */
function geometry(r: Reader, scale: number, out: Shape[], props: Shape["props"]): void {
	let kind = -1, sizes: number[] | null = null, coords: number[] = []; const inner: Reader[] = [];
	r.each((tag, q) => { if (tag === 8) kind = q.varint(); else if (tag === 9) sizes = q.sub().list(); else if (tag === 10) coords = q.sub().list(true); else if (tag === 13) q.sub().each((t, g) => { if (t === 7) inner.push(g.sub()); }); });
	if (kind === 6) { for (const g of inner) geometry(g, scale, out, props); return; }
	if (kind < 0 || kind > 5 || !coords.length) return;
	let at = 0; const parts: Float64Array[] = [];
	/** 差分は部品ごとに (0, 0) から始まる */
	const take = (n: number): void => { const p = new Float64Array(n * 2); let x = 0, y = 0; if (at + n * 2 > coords.length) throw new Error("the GeoPBF has a broken shape"); for (let i = 0; i < n; i++) { p[2 * i] = (x += coords[at++]) / scale; p[2 * i + 1] = (y += coords[at++]) / scale; } parts.push(p); };
	const s = sizes as number[] | null;
	if (kind === 5 && s) { let i = 1; for (let p = 0; p < s[0]; p++) for (let n = s[i++]; n > 0; n--) take(s[i++]); }
	else if ((kind === 3 || kind === 4) && s) s.forEach(take);
	else take(coords.length / 2);
	out.push({ type: kind < 2 ? 0 : kind < 4 ? 1 : 2, parts, props });
}
export function readGeoPBF(b: Uint8Array): Shape[] {
	const keys: string[] = [], out: Shape[] = []; let scale = 1e6;
	const feature = (r: Reader): void => {
		const shapes: Reader[] = [], values: unknown[] = []; let index: number[] = [];
		r.each((tag, q) => { if (tag === 7) shapes.push(q.sub()); else if (tag === 11) values.push(value(q.sub())); else if (tag === 12) index = q.sub().list(); });
		const props = Object.fromEntries(index.flatMap((k, i) => values[i] === undefined ? [] : [[keys[k], values[i]]])); for (const g of shapes) geometry(g, scale, out, props);
	};
	new Reader(b).each((tag, r) => {
		if (tag === 2) keys.push(text.decode(r.sub().bytes())); else if (tag === 3) scale = 10 ** r.varint();
		else if (tag === 5) r.sub().each((t, q) => { if (t === 6) feature(q.sub()); });
	});
	return out;
}
