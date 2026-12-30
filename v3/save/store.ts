// 端末の置き場（IndexedDB）。public/sw.js も同じ置き場を読む＝名前と鍵の形を変える時は両方を直す。
import type { Box } from "./plan.ts";

/** 地名の 1 件（検索に使う） */
export interface SavedPlace {
	name: string;
	en?: string;
	kind: string;
	lon: number;
	lat: number;
}
export interface Area {
	id: string;
	box: Box;
	zoom: number;
	at: number;
	/** 全部そろったか */ done: boolean;
	bytes: number;
	/** 使う中身の鍵。範囲どうしで共に使う物もある */ keys: string[];
	/** 束の URL → 焼いた版 */ made: Record<string, string>;
	places: SavedPlace[];
}

let db: Promise<IDBDatabase> | null = null;
const open = (): Promise<IDBDatabase> =>
	(db ??= new Promise((ok, no) => {
		const r = indexedDB.open("ortho-v3-saved", 1);
		r.onupgradeneeded = () => {
			r.result.createObjectStore("bytes");
			r.result.createObjectStore("areas", { keyPath: "id" });
		};
		r.onsuccess = () => ok(r.result);
		r.onerror = () => {
			db = null;
			no(r.error);
		};
	}));
type Name = "bytes" | "areas";
async function run<T>(name: Name, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
	const t = (await open()).transaction(name, mode),
		q = work(t.objectStore(name));
	return new Promise((ok, no) => {
		t.oncomplete = () => ok(q?.result as T);
		t.onabort = t.onerror = () => no(t.error);
	});
}
export const areas = (): Promise<Area[]> => run("areas", "readonly", (s) => s.getAll() as IDBRequest<Area[]>);
export const putArea = (a: Area): Promise<unknown> => run("areas", "readwrite", (s) => s.put(a));
export const bytes = (key: string): Promise<ArrayBuffer | undefined> => run("bytes", "readonly", (s) => s.get(key));
export const putBytes = (list: [string, ArrayBuffer][]): Promise<unknown> =>
	run("bytes", "readwrite", (s) => {
		for (const [k, b] of list) s.put(b, k);
	});
export const keys = async (): Promise<Set<string>> => new Set((await run("bytes", "readonly", (s) => s.getAllKeys())) as string[]);
export const dropArea = (id: string): Promise<unknown> =>
	run("areas", "readwrite", (s) => {
		s.delete(id);
	});
/** どの範囲も使わない中身を捨てる */
export async function sweep(): Promise<void> {
	const used = new Set((await areas()).flatMap((a) => a.keys)),
		old = [...(await keys())].filter((k) => !used.has(k));
	if (old.length)
		await run("bytes", "readwrite", (s) => {
			for (const k of old) s.delete(k);
		});
}
/** 中身の鍵：URL（毎回変わる印 t は除く）と、読む所 */
export function keyOf(url: string, range: string | null): string {
	const u = new URL(url),
		m = /^bytes=(\d+-\d+)$/.exec(range ?? "");
	u.searchParams.delete("t");
	u.hash = "";
	return u.href + (m ? "|" + m[1] : "");
}
