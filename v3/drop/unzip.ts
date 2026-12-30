// ZIP の中の、最初の LAS/LAZ（want で他の種類も）（図郭ごとに ZIP で配る所が多い）。無ければ null。中身は 8 MB ずつ解き、ZIP の全部は持たない。
import type { Source } from "geopbf/cog/source";

const STEP = 8 << 20;
export const isZip = (b: Uint8Array): boolean => b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
export async function pointsIn(src: Source, progress: (share: number) => void, want = /\.la[sz]$/i): Promise<File | null> {
	if (src.size === null) throw new Error("the server does not tell the size of the ZIP");
	const { size } = src,
		from = Math.max(0, size - 65633),
		tail = await src.read(from, size - from),
		t = new DataView(tail.buffer, tail.byteOffset, tail.byteLength),
		big = (d: DataView, o: number): number => Number(d.getBigUint64(o, true));
	let end = tail.length - 22;
	while (end >= 0 && t.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) return null;
	let len = t.getUint32(end + 12, true),
		at = t.getUint32(end + 16, true);
	if ((at === 0xffffffff || len === 0xffffffff) && end >= 20 && t.getUint32(end - 20, true) === 0x07064b50) {
		const o = big(t, end - 12) - from;
		if (o < 0 || t.getUint32(o, true) !== 0x06064b50) return null;
		len = big(t, o + 40);
		at = big(t, o + 48);
	} // ZIP64
	const list = await src.read(at, len),
		d = new DataView(list.buffer, list.byteOffset, list.byteLength);
	for (let p = 0; p + 46 <= list.length && d.getUint32(p, true) === 0x02014b50;) {
		const flags = d.getUint16(p + 8, true),
			method = d.getUint16(p + 10, true),
			n = d.getUint16(p + 28, true),
			more = d.getUint16(p + 30, true),
			name = new TextDecoder(flags & 0x800 ? "utf-8" : "latin1").decode(list.subarray(p + 46, p + 46 + n));
		let packed = d.getUint32(p + 20, true),
			start = d.getUint32(p + 42, true);
		const full = d.getUint32(p + 24, true) === 0xffffffff;
		for (let e = p + 46 + n, stop = e + more; e + 4 <= stop; e += 4 + d.getUint16(e + 2, true))
			if (d.getUint16(e, true) === 1) {
				let q = e + 4 + (full ? 8 : 0);
				if (packed === 0xffffffff) {
					packed = big(d, q);
					q += 8;
				}
				if (start === 0xffffffff) start = big(d, q);
			}
		p += 46 + n + more + d.getUint16(p + 32, true);
		if (!want.test(name) || /^__MACOSX\//.test(name)) continue;
		if (flags & 1) throw new Error("the ZIP is locked with a password");
		if (method !== 0 && method !== 8) throw new Error(`ZIP method ${method}`);
		const head = await src.read(start, 30),
			h = new DataView(head.buffer, head.byteOffset, 30),
			first = start + 30 + h.getUint16(26, true) + h.getUint16(28, true);
		let done = 0;
		const raw = new ReadableStream<Uint8Array<ArrayBuffer>>({
			async pull(c) {
				if (done >= packed) return c.close();
				const b = await src.read(first + done, Math.min(STEP, packed - done));
				if (!b.length) throw new Error("the ZIP ends too early");
				done += b.length;
				progress(done / packed);
				c.enqueue(b as Uint8Array<ArrayBuffer>);
			},
		});
		return new File(
			[await new Response(method ? raw.pipeThrough(new DecompressionStream("deflate-raw")) : raw).blob()],
			name.split("/").pop()!,
		);
	}
	return null;
}
