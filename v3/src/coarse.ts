// 粗い段の控え：標高と絵（地球の衛星の絵・訪れた他の星の色）の粗いタイルだけを IndexedDB に残し、次に開いた時は通信せずに読む。
// 引いた地球の絵（昼・夜・雲）などの、頁と一緒に置いた絵も残す（keptPicture）。
// 起動でいつも要る物だけを持つ＝段の上限が、そのまま大きさの上限（標高は段 3 までの全球で約 115 MB・衛星の絵は段 6 までで約 11 MB。使った所だけが入る）。
import { missed } from "./missed.ts";
import type { Bundle } from "equaltiles/reader";

/** 種類ごとの、控える一番細かい段 */
export const COARSE: Record<string, number> = { "raster-dem": 3, raster: 6 };
/** 他の星の色は、同じ段でも 1 枚が重い（火星は段 6 まで持つと約 500 MB）。段 4 までなら、どの星も 60 MB より小さい */
export const COARSE_BODY: Record<string, number> = { ...COARSE, raster: 4 };
/** 置き場。鍵＝[束の URL, 版, 段, 番号] */
export type Key = [string, string, number, number];
export interface Shelf {
	get(key: Key): Promise<Uint8Array | undefined>;
	put(key: Key, bytes: Uint8Array): Promise<unknown>;
	/** この束の、版の違う物を捨てる */ sweep(url: string, version: string): Promise<unknown>;
}

let db: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> =>
	(db ??= new Promise((ok, no) => {
		const r = indexedDB.open("ortho-v3-coarse", 1);
		r.onupgradeneeded = () => {
			r.result.createObjectStore("tiles");
		};
		r.onsuccess = () => {
			r.result.onversionchange = r.result.onclose = () => {
				r.result.close();
				db = null;
			};
			ok(r.result);
		};
		r.onerror = () => no(r.error);
	}));
async function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	const t = (await open()).transaction("tiles", mode),
		q = work(t.objectStore("tiles"));
	return new Promise((ok, no) => {
		t.oncomplete = () => ok(q.result);
		t.onabort = t.onerror = () => no(t.error);
	});
}
const idb: Shelf = {
	get: (key) => run("readonly", (s) => s.get(key)),
	put: (key, bytes) => run("readwrite", (s) => s.put(bytes, key)),
	sweep: async (url, version) => {
		// 配列の鍵は初めの要素から順に比べる＝この URL の、版が前の物と後の物
		await run("readwrite", (s) => s.delete(IDBKeyRange.bound([url], [url, version], false, true)));
		await run("readwrite", (s) => s.delete(IDBKeyRange.bound([url, version, []], [url, []], false, true)));
	},
};
/** 絵の中身の印（ファイルの名前 → 印。vite.config.ts が組み立てる時に入れる） */
declare const __PICTURES__: Record<string, string> | undefined;
const marks = typeof __PICTURES__ === "undefined" ? {} : __PICTURES__;
/** 頁と一緒に置いた絵を読む。1 度読んだ絵は端末から＝差し替えたかを確かめる往復も要らない。中身が替われば印が替わり、取り直す */
export async function keptPicture(
	url: string,
	mark: string | undefined = marks[url.slice(url.lastIndexOf("/") + 1)],
	shelf: Shelf = idb,
): Promise<Blob> {
	const key: Key = [url, mark ?? "", 0, 0],
		kept = mark && (await shelf.get(key).catch(missed(undefined, "shelf read")));
	if (kept) return new Blob([kept as BlobPart]);
	const r = await fetch(url);
	if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
	const b = await r.blob();
	if (mark)
		void b
			.arrayBuffer()
			.then((a) => shelf.put(key, new Uint8Array(a)))
			.then(() => shelf.sweep(url, mark))
			.catch(missed(undefined, "shelf write"));
	return b;
}
/** 束の粗い段を控えから読むようにする。控えが使えない時（プライベートの窓・容量切れ）は、いつも通り通信で読む */
export function keepCoarse(b: Bundle, url: string, shelf: Shelf = idb, limits = COARSE): Bundle {
	const max = limits[b.kind] ?? -1,
		c = b.catalog as { made?: string; bytes?: number },
		version = `${c.made ?? ""}-${c.bytes ?? 0}`,
		read = b.tile.bind(b);
	if (!c.made) return b; // 版が分からない束は、上げ直しに気付けない
	void shelf.sweep(url, version).catch(missed(undefined, "shelf sweep"));
	b.tile = async (order, npix) => {
		if (order > max) return read(order, npix);
		const key: Key = [url, version, order, npix],
			kept = await shelf.get(key).catch(missed(undefined, "shelf read"));
		if (kept) return kept;
		const got = await read(order, npix);
		if (got) void shelf.put(key, got.slice()).catch(missed(undefined, "shelf write")); // slice＝大きい塊の一部だった時に、塊ごと残さない
		return got;
	};
	return b;
}
