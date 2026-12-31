/** PNG（8 bit の RGB / RGBA・間引き無し）→ RGBA：伸長は workerd の DecompressionStream、残りは JS */
export async function decode(buf: Uint8Array) {
	const d = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
	let p = 8,
		w = 0,
		h = 0,
		n = 4,
		key: number[] | null = null;
	const parts: Uint8Array[] = [];
	while (p < buf.length) {
		const L = d.getUint32(p),
			ty = d.getUint32(p + 4),
			q = p + 8;
		if (ty === 0x49484452) {
			w = d.getUint32(q);
			h = d.getUint32(q + 4);
			n = buf[q + 9] === 6 ? 4 : 3;
			if (buf[q + 8] !== 8 || (buf[q + 9] !== 6 && buf[q + 9] !== 2) || buf[q + 12]) throw new Error("png kind");
		} else if (ty === 0x49444154) parts.push(buf.subarray(q, q + L));
		else if (ty === 0x74524e53) key = [buf[q + 1], buf[q + 3], buf[q + 5]];
		p = q + L + 4;
	}
	const raw = new Uint8Array(
		await new Response(
			new Blob(parts as Uint8Array<ArrayBuffer>[]).stream().pipeThrough(new DecompressionStream("deflate")),
		).arrayBuffer(),
	);
	const st = w * n;
	for (let y = 0, o = 0; y < h; y++, o += st + 1) {
		const f = raw[o],
			a = o + 1,
			u = a - st - 1;
		if (f === 1) for (let i = n; i < st; i++) raw[a + i] += raw[a + i - n];
		else if (f === 2) {
			if (y) for (let i = 0; i < st; i++) raw[a + i] += raw[u + i];
		} else if (f === 3) for (let i = 0; i < st; i++) raw[a + i] += ((i < n ? 0 : raw[a + i - n]) + (y ? raw[u + i] : 0)) >> 1;
		else if (f === 4)
			for (let i = 0; i < st; i++) {
				const A = i < n ? 0 : raw[a + i - n],
					B = y ? raw[u + i] : 0,
					C = i < n || !y ? 0 : raw[u + i - n];
				const pa = Math.abs(B - C),
					pb = Math.abs(A - C),
					pc = Math.abs(A + B - 2 * C);
				raw[a + i] += pa <= pb && pa <= pc ? A : pb <= pc ? B : C;
			}
	}
	const out = new Uint8ClampedArray(w * h * 4);
	for (let y = 0, k = 0; y < h; y++)
		for (let x = 0, q = y * (st + 1) + 1; x < w; x++, q += n, k += 4) {
			out[k] = raw[q];
			out[k + 1] = raw[q + 1];
			out[k + 2] = raw[q + 2];
			out[k + 3] = n === 4 ? raw[q + 3] : key && raw[q] === key[0] && raw[q + 1] === key[1] && raw[q + 2] === key[2] ? 0 : 255;
		}
	return out;
}
const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
	for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
	return n;
});
const chunk = (ty: string, b: Uint8Array) => {
	const o = new Uint8Array(b.length + 12),
		d = new DataView(o.buffer);
	d.setUint32(0, b.length);
	for (let i = 0; i < 4; i++) o[4 + i] = ty.charCodeAt(i);
	o.set(b, 8);
	let c = ~0;
	for (let i = 4; i < b.length + 8; i++) c = CRC[(c ^ o[i]) & 255] ^ (c >>> 8);
	d.setUint32(b.length + 8, ~c);
	return o;
};
export function filterBand(a: Uint8Array, w: number, h: number, last: Uint8Array | null) {
	const raw = new Uint8Array((w + 1) * h),
		t = [0, 1, 2, 3, 4].map(() => new Uint8Array(w));
	for (let y = 0; y < h; y++) {
		let bf = 0,
			bs = Infinity;
		for (let f = 1; f < 5; f++) {
			let s = 0;
			const r = t[f];
			for (let x = 0; x < w; x++) {
				const i = y * w + x,
					A = x ? a[i - 1] : 0,
					B = y ? a[i - w] : last ? last[x] : 0,
					C = x ? (y ? a[i - w - 1] : last ? last[x - 1] : 0) : 0;
				let P = A;
				if (f === 2) P = B;
				else if (f === 3) P = (A + B) >> 1;
				else if (f === 4) {
					const pa = Math.abs(B - C),
						pb = Math.abs(A - C),
						pc = Math.abs(A + B - 2 * C);
					P = pa <= pb && pa <= pc ? A : pb <= pc ? B : C;
				}
				const v = (a[i] - P) & 255;
				r[x] = v;
				s += v < 128 ? v : 256 - v;
			}
			if (s < bs) {
				bs = s;
				bf = f;
			}
		}
		raw[y * (w + 1)] = bf;
		raw.set(t[bf], y * (w + 1) + 1);
	}
	return raw;
}
export async function pngOf(z: Uint8Array, w: number, h: number) {
	const hd = new Uint8Array(13),
		d = new DataView(hd.buffer);
	d.setUint32(0, w);
	d.setUint32(4, h);
	hd[8] = 8;
	const ps = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", hd), chunk("IDAT", z), chunk("IEND", new Uint8Array(0))];
	const o = new Uint8Array(ps.reduce((s, p) => s + p.length, 0));
	let q = 0;
	for (const p of ps) {
		o.set(p, q);
		q += p.length;
	}
	return o;
}
