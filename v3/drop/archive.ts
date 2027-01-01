// KMZ の目録（worker の中）。中身は、要る時に 1 つずつ解く＝何千も入った書庫を一度に解くと、ブラウザが読み損なう。
import { unzip } from "../src/quilt.ts";
import type { Zipped } from "../src/quilt.ts";

export interface Entry extends Zipped {
	name: string;
	open(): Promise<Blob>;
}
/** 一緒に解く数の上限 */
const TOGETHER = 32;
function gate(free: number): <T>(f: () => Promise<T>) => Promise<T> {
	const waiting: (() => void)[] = [];
	return async (f) => {
		if (free) free--;
		else await new Promise<void>((r) => waiting.push(r));
		try {
			return await f();
		} finally {
			const next = waiting.shift();
			if (next) next();
			else free++;
		}
	};
}
/** 名前の字：UTF-8 として読めなければ Shift_JIS */
const nameIn = (b: Uint8Array): string => {
	let s: string;
	try {
		s = new TextDecoder("utf-8", { fatal: true }).decode(b);
	} catch {
		s = new TextDecoder("shift_jis").decode(b);
	}
	return s.normalize("NFC");
};
export async function entriesOf(zip: Blob): Promise<Entry[]> {
	const tail = new DataView(await zip.slice(Math.max(0, zip.size - 65557)).arrayBuffer());
	let end = tail.byteLength - 22;
	while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
	if (end < 0) throw new Error("the KMZ is cut short");
	const at = tail.getUint32(end + 16, true),
		list = new Uint8Array(await zip.slice(at, at + tail.getUint32(end + 12, true)).arrayBuffer()),
		d = new DataView(list.buffer),
		turn = gate(TOGETHER),
		out: Entry[] = [];
	for (let p = 0; p + 46 <= list.length && d.getUint32(p, true) === 0x02014b50;) {
		const method = d.getUint16(p + 10, true),
			length = d.getUint32(p + 20, true),
			n = d.getUint16(p + 28, true),
			start = d.getUint32(p + 42, true),
			name = nameIn(list.subarray(p + 46, p + 46 + n)),
			/** 頭の長さは、解く時に分かる */ z: Zipped = {
				raw: zip.slice(start, start + 30 + 2 * 65535 + length),
				length,
				full: d.getUint32(p + 24, true),
				deflated: method === 8,
			};
		const locked = d.getUint16(p + 8, true) & 1;
		p += 46 + n + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
		if (!name.endsWith("/") && !locked && (method === 0 || method === 8)) out.push({ ...z, name, open: () => turn(() => unzip(z)) });
	}
	return out;
}
