// メルカトルのタイルを開く口：落とした .pmtiles・.mbtiles と、URL（?xyz= ・?pmtiles=）。読んで描くのは src/mercator.ts。
import { openPMTiles, tileKey } from "../src/mercator.ts";
import type { Mercator } from "../src/mercator.ts";

const text = (v: unknown): string | undefined => typeof v === "string" && v.trim() ? v.trim() : undefined;
/** 出典は HTML で書かれていることがある＝字だけにする（worker の中でも使うので DOM は使わない） */
export const plain = (v: unknown): string | undefined => text(text(v)?.split("<").map((p, i) => i ? p.slice(p.indexOf(">") + 1) : p).join("").replace(/&(copy|amp|lt|gt|quot|#39|nbsp);/g, (_, k: string) => ({ copy: "©", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " })[k]!).replace(/\s+/g, " "));
const image = async (b: Uint8Array): Promise<number> => { const im = await createImageBitmap(new Blob([b as BlobPart])), w = im.width; im.close(); return w; };

/** 範囲が壊れている（逆さ・世界の外）か、世界全体なら、無い物とする */
export const boundsOf = (b: number[] | null | undefined): Mercator["bounds"] => b && b.length === 4 && b.every(Number.isFinite) && b[2] > b[0] && b[3] > b[1] && b[0] >= -180.01 && b[2] <= 180.01 && !(b[2] - b[0] > 359 && b[3] - b[1] > 160) ? b as [number, number, number, number] : undefined;

export async function fromPMTiles(from: string | Blob, name: string): Promise<Mercator> {
	const p = await openPMTiles(from); if (!p.type) throw new Error("the tiles are neither images nor MVT");
	const bounds = boundsOf(p.bounds), c = bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : [0, 0]; let size = 256;
	if (p.type === "image") { const n = 2 ** p.minZoom, y = 0.5 - Math.asinh(Math.tan(c[1] * Math.PI / 180)) / (2 * Math.PI), b = await p.read(p.minZoom, Math.min(n - 1, Math.floor((c[0] / 360 + 0.5) * n)), Math.min(n - 1, Math.floor(y * n))); if (b) size = await image(b); }
	return { name: text(p.metadata.name) ?? name, type: p.type, minZoom: p.minZoom, maxZoom: p.maxZoom, bounds, credit: plain(p.metadata.attribution), size, pmtiles: from };
}

/** MBTiles（SQLite）は一部だけを読めない＝1 度だけ全部を読み、番地の順に並べ直した Blob にする（どの worker も、要る所だけを切り出して読む） */
export async function fromMBTiles(file: Blob, name: string): Promise<Mercator> {
	const [{ openMBTiles }, { openSqlite }] = await Promise.all([import("geopbf/mbtiles"), import("geopbf/sqlite")]), u8 = new Uint8Array(await file.arrayBuffer()), t = openMBTiles(u8), db = openSqlite(u8);
	// 番地の一覧は表から直接読む（tiles が無ければ map。同じ絵を指す番地は、1 つの中身を分け合う）
	const table = db.tables.has("tiles") ? "tiles" : "map", names = db.table(table).columns.map(c => c.name), [z, x, y, id] = ["zoom_level", "tile_column", "tile_row", "tile_id"].map(k => names.indexOf(k)), all: { key: number; z: number; x: number; y: number; id: unknown }[] = [];
	for (const { values: v } of db.rowsProjected(table, [z, x, y, ...table === "map" ? [id] : []])) { const Z = Number(v[z]), X = Number(v[x]), Y = 2 ** Z - 1 - Number(v[y]); all.push({ key: tileKey(Z, X, Y), z: Z, x: X, y: Y, id: table === "map" ? v[id] : null }); }
	all.sort((a, b) => a.key - b.key); const keys = new Float64Array(all.length), at = new Float64Array(all.length * 2), body: Blob[] = [], same = new Map<unknown, [number, number]>(); let part: Uint8Array[] = [], waiting = 0, end = 0, n = 0, first: Uint8Array | null = null;
	for (const a of all) {
		let p = a.id === null ? undefined : same.get(a.id);
		if (!p) { const b = t.get(a.z, a.x, a.y); if (!b?.length) continue; first ??= b.slice(); part.push(b.slice()); waiting += b.length; p = [end, b.length]; end += b.length; if (a.id !== null) same.set(a.id, p); if (waiting > 3.2e7) { body.push(new Blob(part as BlobPart[])); part = []; waiting = 0; } }
		keys[n] = a.key; at.set(p, 2 * n++);
	}
	if (!first) throw new Error("no shapes"); body.push(new Blob(part as BlobPart[]));
	const format = String(t.format ?? "").toLowerCase(), type = format === "pbf" || format === "mvt" || !/^image\//.test(t.mimeOf(first)) ? "vector" : "image";
	return { name: text(t.name) ?? name, type, minZoom: t.zooms[0], maxZoom: t.zooms.at(-1)!, bounds: boundsOf(t.bboxLonLat), credit: plain(t.metadata.attribution), size: type === "image" ? await image(first) : undefined, packed: { keys: keys.slice(0, n), at: at.slice(0, 2 * n), body: new Blob(body) } };
}

/** 頁の URL の ?xyz=<{z}/{x}/{y} の URL>（&xyzmin= &xyzmax= &xyzattr=<出典>）と ?pmtiles=<URL>。https（手元の試しは同じ置き場も）だけ */
export async function fromQuery(q: URLSearchParams): Promise<Mercator | null> {
	const xyz = q.get("xyz"), pm = q.get("pmtiles"), spec = xyz ?? pm; if (!spec) return null;
	const u = new URL(spec, location.href); if (u.protocol !== "https:" && u.origin !== location.origin) throw new Error("only https URLs can be opened");
	if (!xyz) return fromPMTiles(u.href, u.host);
	const url = u.href.replace(/%7B/gi, "{").replace(/%7D/gi, "}"); if (!["{z}", "{x}"].every(k => url.includes(k)) || !/\{-?y\}/.test(url)) throw new Error("the URL needs {z}, {x} and {y}");
	const zoom = (k: string, or: number) => { const v = q.get(k); return v !== null && /^\d+$/.test(v) ? Math.min(24, +v) : or; }, minZoom = zoom("xyzmin", 0);
	return { name: u.host, type: /\.(pbf|mvt)(\?|$)/i.test(url) ? "vector" : "image", minZoom, maxZoom: Math.max(minZoom, zoom("xyzmax", 18)), credit: plain(q.get("xyzattr")?.slice(0, 200)) ?? u.host, url };
}
