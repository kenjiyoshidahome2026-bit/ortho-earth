// GeoPBF を読む（描くのに要る所だけ：名前・キー・精度と、地物の形と属性）。形式の正本は packages/geopbf の「pbf spec.md」。
/** 形：0 点・1 線・2 面（穴も部品の 1 つ＝偶奇で塗る）。parts＝経度, 緯度 の列 */
export interface Shape {
	type: 0 | 1 | 2;
	parts: Float64Array[];
	props: Record<string, unknown>;
	/** 面の外の輪の番号（その後ろは、次の外の輪まで穴） */ outer?: number[];
}

const text = new TextDecoder();
class Reader {
	pos: number;
	end: number;
	private b: Uint8Array;
	constructor(b: Uint8Array, pos = 0, end = b.length) {
		this.b = b;
		this.pos = pos;
		this.end = end;
	}
	varint(): number {
		let v = 0,
			k = 1;
		for (;;) {
			if (this.pos >= this.end) throw new Error("the GeoPBF is cut short");
			const c = this.b[this.pos++];
			v += (c & 127) * k;
			if (c < 128) return v;
			k *= 128;
		}
	}
	svarint(): number {
		const v = this.varint();
		return v % 2 ? -(v + 1) / 2 : v / 2;
	}
	/** 長さの付いた欄の中身。読む位置はその後ろへ進む */
	sub(): Reader {
		const n = this.varint(),
			at = this.pos;
		this.pos += n;
		if (this.pos > this.end) throw new Error("the GeoPBF is cut short");
		return new Reader(this.b, at, this.pos);
	}
	bytes(): Uint8Array {
		return this.b.subarray(this.pos, this.end);
	}
	list(): number[] {
		const out: number[] = [];
		while (this.pos < this.end) out.push(this.varint());
		return out;
	}
	/** 座標の列。ほとんどが 1〜4 バイト＝整数の演算だけで読む */
	deltas(): Float64Array {
		const { b, end } = this,
			out = new Float64Array(end - this.pos);
		let n = 0,
			p = this.pos;
		while (p < end) {
			const from = p;
			let c = b[p++],
				v = c & 127,
				k = 7;
			while (c > 127 && k < 28 && p < end) {
				c = b[p++];
				v |= (c & 127) << k;
				k += 7;
			}
			if (c > 127) {
				this.pos = from;
				out[n++] = this.svarint();
				p = this.pos;
			} else out[n++] = v & 1 ? -(v + 1) / 2 : v / 2;
		}
		this.pos = end;
		return out.subarray(0, n);
	}
	/** 欄を順に渡す。fn が読まなかった欄は飛ばす */
	each(fn: (tag: number, r: Reader) => void): void {
		while (this.pos < this.end) {
			const k = this.varint(),
				wire = k % 8,
				at = this.pos;
			this.wire = wire;
			fn(Math.floor(k / 8), this);
			if (this.pos !== at) continue;
			this.skip();
		}
	}
	private wire = 2;
	/** 今の欄を飛ばす */
	skip(): void {
		const { wire } = this;
		if (wire === 0) this.varint();
		else if (wire === 1) this.pos += 8;
		else if (wire === 2) this.sub();
		else if (wire === 5) this.pos += 4;
		else throw new Error("this is not a GeoPBF");
	}
	double(): number {
		const v = new DataView(this.b.buffer, this.b.byteOffset + this.pos, 8).getFloat64(0, true);
		this.pos += 8;
		return v;
	}
}
/** 属性の値。色・絵・関数などは描くのに要らない＝undefined */
function value(r: Reader): unknown {
	let v: unknown;
	r.each((type, q) => {
		if (type === 0) {
			q.pos = q.end;
			v = null;
		} else if (type === 1) v = !!q.varint();
		else if (type === 2) v = q.svarint();
		else if (type === 3) v = q.double();
		else if (type === 4) v = text.decode(q.sub().bytes());
		else if (type === 5) v = new Date(q.svarint() * 1000).toISOString();
		else if (type === 8) v = JSON.parse(text.decode(q.sub().bytes()));
	});
	return v;
}
/** 極を囲む輪（1 周して 360 度ずれる）を、極まで上がって戻る形に閉じる。GeoPBF の輪は、閉じる点を持たないことが在る */
function capped(p: Float64Array): Float64Array {
	const n = p.length,
		gap = p[0] - p[n - 2];
	if (n < 6 || Math.abs(gap) <= 180 || Math.abs(gap) > 360) return p;
	let lat = 0;
	for (let i = 0; i < n; i += 2) {
		lat += p[i + 1];
		if (i && Math.abs(p[i] - p[i - 2]) === 360) return p; // 世界を囲む四角など、360 度の辺を書いてある輪
	}
	const end = p[0] - Math.sign(gap) * 360,
		pole = lat > 0 ? 90 : -90;
	const q = new Float64Array(n + 6);
	q.set(p);
	q.set([end, p[1], end, pole, p[0], pole], n);
	return q;
}
/** 穴を、日付変更線の向こうへ続けた外の輪と同じ周に置く */
function beside(hole: Float64Array, ring: Float64Array): void {
	let w = Infinity,
		e = -Infinity;
	for (let i = 0; i < ring.length; i += 2) {
		w = Math.min(w, ring[i]);
		e = Math.max(e, ring[i]);
	}
	const turn = w < -180 || e > 180 ? Math.round(((w + e) / 2 - hole[0]) / 360) * 360 : 0;
	if (turn) for (let i = 0; i < hole.length; i += 2) hole[i] += turn;
}
/** 形 1 つを部品に分けて足す */
function geometry(r: Reader, scale: number, out: Shape[], props: Shape["props"]): void {
	let kind = -1,
		sizes: number[] | null = null,
		coords: Float64Array | null = null;
	const inner: Reader[] = [];
	r.each((tag, q) => {
		if (tag === 8) kind = q.varint();
		else if (tag === 9) sizes = q.sub().list();
		else if (tag === 10) coords = q.sub().deltas();
		else if (tag === 13)
			q.sub().each((t, g) => {
				if (t === 7) inner.push(g.sub());
			});
	});
	if (kind === 6) {
		for (const g of inner) geometry(g, scale, out, props);
		return;
	}
	const list = coords as Float64Array | null;
	if (kind < 0 || kind > 5 || !list?.length) return;
	let at = 0;
	const parts: Float64Array[] = [],
		outer = [0];
	const half = 180 * scale;
	/** 差分は部品ごとに (0, 0) から始まる。180 度を超えて跳ぶ辺は、日付変更線をまたぐ近い方へ続ける（179 → -179 は 181。V2 と同じ）。ちょうど 360 度の辺はそのまま */
	const take = (n: number): void => {
		const p = new Float64Array(n * 2);
		let x = 0,
			y = 0;
		if (at + n * 2 > list.length) throw new Error("the GeoPBF has a broken shape");
		for (let i = 0; i < n; i++) {
			const d = list[at++],
				far = i > 0 && kind > 1 && Math.abs(d) > half && Math.abs(d) < 2 * half;
			p[2 * i] = (x += far ? d - Math.sign(d) * 2 * half : d) / scale;
			p[2 * i + 1] = (y += list[at++]) / scale;
		}
		parts.push(p);
	};
	const s = sizes as number[] | null;
	if (kind === 5 && s) {
		let i = 1;
		outer.pop();
		for (let p = 0; p < s[0]; p++) {
			outer.push(parts.length);
			for (let n = s[i++]; n > 0; n--) take(s[i++]);
		}
	} else if ((kind === 3 || kind === 4) && s) s.forEach(take);
	else take(list.length / 2);
	if (kind > 3)
		outer.forEach((from, i) => {
			for (let k = from; k < (outer[i + 1] ?? parts.length); k++) {
				parts[k] = capped(parts[k]);
				if (k > from) beside(parts[k], parts[from]);
			}
		});
	out.push({ type: kind < 2 ? 0 : kind < 4 ? 1 : 2, parts, props, ...(kind > 3 ? { outer } : {}) });
}
/** 地物 1 つの範囲（欄の印から終わりまで）と形 */
export interface Piece {
	from: number;
	to: number;
	shapes: Shape[];
}
/** only＝読む属性（1 つだけ・字の復号が重いので）。無ければ全部。each＝地物ごとに受け取る */
export function readGeoPBF(b: Uint8Array, only?: string | readonly string[], each?: (p: Piece) => void): Shape[] {
	const keys: string[] = [],
		out: Shape[] = [],
		wanted = typeof only === "string" ? [only] : only;
	let scale = 1e6;
	const feature = (r: Reader): Shape[] => {
		const shapes: Reader[] = [],
			values: Reader[] = [],
			got: Shape[] = [];
		let index: number[] = [];
		r.each((tag, q) => {
			if (tag === 7) shapes.push(q.sub());
			else if (tag === 11) values.push(q.sub());
			else if (tag === 12) index = q.sub().list();
		});
		const props: Shape["props"] = {};
		index.forEach((k, i) => {
			if (!values[i] || (wanted && !wanted.includes(keys[k]))) return;
			const v = value(values[i]);
			if (v !== undefined) props[keys[k]] = v;
		});
		for (const g of shapes) geometry(g, scale, got, props);
		return got;
	};
	new Reader(b).each((tag, r) => {
		if (tag === 2) keys.push(text.decode(r.sub().bytes()));
		else if (tag === 3) scale = 10 ** r.varint();
		else if (tag === 5)
			r.sub().each((t, q) => {
				if (t !== 6) return;
				const from = q.pos - 1,
					shapes = feature(q.sub());
				if (each) each({ from, to: q.pos, shapes });
				else for (const s of shapes) out.push(s);
			});
	});
	return out;
}
/** 地物の並びより前（名前・キー・精度など） */
export function headOf(b: Uint8Array): Uint8Array {
	const r = new Reader(b),
		out: Uint8Array[] = [];
	let at = 0;
	r.each((tag, q) => {
		q.skip();
		if (tag !== 5) out.push(b.subarray(at, q.pos));
		at = q.pos;
	});
	return join(out);
}
const join = (l: Uint8Array[]): Uint8Array => {
	const out = new Uint8Array(l.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of l) {
		out.set(p, at);
		at += p.length;
	}
	return out;
};
const varint = (v: number, out: number[]): void => {
	while (v > 127) {
		out.push((v % 128) + 128);
		v = Math.floor(v / 128);
	}
	out.push(v);
};
const field = (tag: number, body: Uint8Array): Uint8Array => {
	const h: number[] = [tag * 8 + 2];
	varint(body.length, h);
	return join([new Uint8Array(h), body]);
};
/** 頭と、地物の範囲を写した物から、1 つの GeoPBF を作る */
export const buildGeoPBF = (head: Uint8Array, features: Uint8Array): Uint8Array => join([head, field(5, features)]);
/** 属性の名前だけの頭（writeShape の names と同じ並び） */
export const keysHead = (names: readonly string[]): Uint8Array => join(names.map((n) => field(2, new TextEncoder().encode(n))));
/** 地物 1 つ（引いた時の間引いた形を書く）。精度は小数 6 桁。属性は names の物だけ（字と数） */
export function writeShape(
	{ type, parts, props }: Pick<Shape, "type" | "parts"> & Partial<Shape>,
	names: readonly string[] = [],
): Uint8Array {
	const nums: number[] = [],
		sizes: number[] = [];
	for (const p of parts) {
		let x = 0,
			y = 0;
		varint(p.length / 2, sizes);
		for (let i = 0; i < p.length; i += 2) {
			const a = Math.round(p[i] * 1e6),
				b = Math.round(p[i + 1] * 1e6);
			for (const d of [a - x, b - y]) varint(d < 0 ? -2 * d - 1 : 2 * d, nums);
			x = a;
			y = b;
		}
	}
	const at: number[] = [],
		values: Uint8Array[] = [];
	names.forEach((n, i) => {
		const v = props?.[n];
		if (typeof v === "string") values.push(field(11, field(4, new TextEncoder().encode(v))));
		else if (typeof v === "number")
			values.push(field(11, join([new Uint8Array([3 * 8 + 1]), new Uint8Array(new Float64Array([v]).buffer)])));
		else return;
		at.push(i);
	});
	const shape = field(
		7,
		join([
			new Uint8Array([8 * 8, type === 0 ? 1 : type === 1 ? 3 : 4]),
			...(type ? [field(9, new Uint8Array(sizes))] : []),
			field(10, new Uint8Array(nums)),
		]),
	);
	return field(6, at.length ? join([shape, ...values, field(12, new Uint8Array(at))]) : shape);
}
