// 粗い段の控え：標高と衛星の絵の粗いタイルだけを IndexedDB に残し、次に開いた時は通信せずに読む。
// 起動でいつも要る物だけを持つ＝段の上限が、そのまま大きさの上限（標高は段 3 までの全球で約 115 MB・衛星の絵は段 6 までで約 11 MB。使った所だけが入る）。
import type { Bundle } from "equaltiles/reader";

/** 種類ごとの、控える一番細かい段 */
export const COARSE: Record<string, number> = { "raster-dem": 3, raster: 6 };
/** 置き場。鍵＝[束の URL, 版, 段, 番号] */
export type Key = [string, string, number, number];
export interface Shelf { get(key: Key): Promise<Uint8Array | undefined>; put(key: Key, bytes: Uint8Array): Promise<unknown>; /** この束の、版の違う物を捨てる */ sweep(url: string, version: string): Promise<unknown> }

let db: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> => db ??= new Promise((ok, no) => {
	const r = indexedDB.open("ortho-v3-coarse", 1);
	r.onupgradeneeded = () => { r.result.createObjectStore("tiles"); };
	r.onsuccess = () => { r.result.onversionchange = r.result.onclose = () => { r.result.close(); db = null; }; ok(r.result); }; r.onerror = () => no(r.error);
});
async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const t = (await open()).transaction("tiles", mode), q = work(t.objectStore("tiles"));
	return new Promise((ok, no) => { t.oncomplete = () => ok(q.result); t.onabort = t.onerror = () => no(t.error); });
}
const idb: Shelf = {
	get: key => run("readonly", s => s.get(key)),
	put: (key, bytes) => run("readwrite", s => s.put(bytes, key)),
	sweep: async (url, version) => {
		// 配列の鍵は初めの要素から順に比べる＝この URL の、版が前の物と後の物
		await run("readwrite", s => s.delete(IDBKeyRange.bound([url], [url, version], false, true)));
		await run("readwrite", s => s.delete(IDBKeyRange.bound([url, version, []], [url, []], false, true)));
	},
};
/** 束の粗い段を控えから読むようにする。控えが使えない時（プライベートの窓・容量切れ）は、いつも通り通信で読む */
export function keepCoarse(b: Bundle, url: string, shelf: Shelf = idb): Bundle {
	const max = COARSE[b.kind] ?? -1, c = b.catalog as { made?: string; bytes?: number }, version = `${c.made ?? ""}-${c.bytes ?? 0}`, read = b.tile.bind(b);
	if (!c.made) return b;   // 版が分からない束は、上げ直しに気付けない
	void shelf.sweep(url, version).catch(() => {});
	b.tile = async (order, npix) => {
		if (order > max) return read(order, npix);
		const key: Key = [url, version, order, npix], kept = await shelf.get(key).catch(() => undefined); if (kept) return kept;
		const got = await read(order, npix); if (got) void shelf.put(key, got.slice()).catch(() => {});   // slice＝大きい塊の一部だった時に、塊ごと残さない
		return got;
	};
	return b;
}
