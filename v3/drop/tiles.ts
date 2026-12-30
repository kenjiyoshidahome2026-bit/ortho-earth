// メルカトルのタイルを開く口：落とした .pmtiles・.mbtiles・.gpkg と、URL（?xyz= ・?pmtiles= ・?cog=）。読んで描くのは src/mercator.ts。
import { openPMTiles, tileKey } from "../src/mercator.ts";
import type { Mercator, Packed } from "../src/mercator.ts";
import type { SqliteDb } from "geopbf/sqlite";
import type { CogLook } from "./images.ts";
import type { Report } from "./worker.ts";
import { remote } from "./remote.ts";

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** 出典は HTML で書かれていることがある＝字だけにする（worker の中でも使うので DOM は使わない） */
export const plain = (v: unknown): string | undefined =>
	text(
		text(v)
			?.split("<")
			.map((p, i) => (i ? p.slice(p.indexOf(">") + 1) : p))
			.join("")
			.replace(
				/&(copy|amp|lt|gt|quot|#39|nbsp);/g,
				(_, k: string) => ({ copy: "©", amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " })[k]!,
			)
			.replace(/\s+/g, " "),
	);
const image = async (b: Uint8Array): Promise<number> => {
	const im = await createImageBitmap(new Blob([b as BlobPart])),
		w = im.width;
	im.close();
	return w;
};

/** 範囲が壊れている（逆さ・世界の外）か、世界全体なら、無い物とする */
export const boundsOf = (b: number[] | null | undefined): Mercator["bounds"] =>
	b &&
	b.length === 4 &&
	b.every(Number.isFinite) &&
	b[2] > b[0] &&
	b[3] > b[1] &&
	b[0] >= -180.01 &&
	b[2] <= 180.01 &&
	!(b[2] - b[0] > 359 && b[3] - b[1] > 160)
		? (b as [number, number, number, number])
		: undefined;

export async function fromPMTiles(from: string | Blob, name: string): Promise<Mercator> {
	const p = await openPMTiles(from);
	if (!p.type) throw new Error("the tiles are neither images nor MVT");
	const bounds = boundsOf(p.bounds),
		c = bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : [0, 0];
	let size = 256;
	if (p.type === "image") {
		const n = 2 ** p.minZoom,
			y = 0.5 - Math.asinh(Math.tan((c[1] * Math.PI) / 180)) / (2 * Math.PI),
			b = await p.read(p.minZoom, Math.min(n - 1, Math.floor((c[0] / 360 + 0.5) * n)), Math.min(n - 1, Math.floor(y * n)));
		if (b) size = await image(b);
	}
	return {
		name: text(p.metadata.name) ?? name,
		type: p.type,
		mlt: p.mlt,
		minZoom: p.minZoom,
		maxZoom: p.maxZoom,
		bounds,
		credit: plain(p.metadata.attribution),
		size,
		pmtiles: from,
	};
}

interface Address {
	z: number;
	x: number;
	y: number;
	/** 同じ物を指す番地は、1 つの中身を分け合う */ id: unknown;
}
/** 番地の順に並べた 1 つの Blob にする（どの worker も、要る所だけを切り出して読む） */
export function gather(list: Address[], get: (a: Address) => Uint8Array | null): { packed: Packed; first: Uint8Array | null } {
	const all = list.map((a) => ({ ...a, key: tileKey(a.z, a.x, a.y) })).sort((a, b) => a.key - b.key),
		keys = new Float64Array(all.length),
		at = new Float64Array(all.length * 2),
		body: Blob[] = [],
		same = new Map<unknown, [number, number]>();
	let part: Uint8Array[] = [],
		waiting = 0,
		end = 0,
		n = 0,
		first: Uint8Array | null = null;
	for (const a of all) {
		let p = a.id === null ? undefined : same.get(a.id);
		if (!p) {
			const b = get(a);
			if (!b?.length) continue;
			first ??= b.slice();
			part.push(b.slice());
			waiting += b.length;
			p = [end, b.length];
			end += b.length;
			if (a.id !== null) same.set(a.id, p);
			if (waiting > 3.2e7) {
				body.push(new Blob(part as BlobPart[]));
				part = [];
				waiting = 0;
			}
		}
		keys[n] = a.key;
		at.set(p, 2 * n++);
	}
	body.push(new Blob(part as BlobPart[]));
	return { first, packed: { keys: keys.slice(0, n), at: at.slice(0, 2 * n), body: new Blob(body) } };
}
/** 番地の一覧は表から直接読む。south＝下から数えた番地 */
function addresses(db: SqliteDb, table: string, south: boolean, shared: boolean): Address[] {
	const names = db.table(table).columns.map((c) => c.name),
		[z, x, y, id] = ["zoom_level", "tile_column", "tile_row", "tile_id"].map((k) => names.indexOf(k)),
		out: Address[] = [];
	for (const { values: v } of db.rowsProjected(table, [z, x, y, ...(shared ? [id] : [])])) {
		const Z = Number(v[z]),
			Y = Number(v[y]);
		out.push({ z: Z, x: Number(v[x]), y: south ? 2 ** Z - 1 - Y : Y, id: shared ? v[id] : null });
	}
	return out;
}
/** MBTiles（SQLite）は一部だけを読めない＝1 度だけ全部を読み、並べ直す */
export async function fromMBTiles(file: Blob, name: string): Promise<Mercator> {
	const [{ openMBTiles }, { openSqlite }] = await Promise.all([import("geopbf/mbtiles"), import("geopbf/sqlite")]),
		u8 = new Uint8Array(await file.arrayBuffer()),
		t = openMBTiles(u8),
		db = openSqlite(u8),
		plainTable = db.tables.has("tiles");
	const { packed, first } = gather(addresses(db, plainTable ? "tiles" : "map", true, !plainTable), (a) => t.get(a.z, a.x, a.y));
	if (!first) throw new Error("no shapes");
	const format = String(t.format ?? "").toLowerCase(),
		type = format === "pbf" || format === "mvt" || format === "mlt" || !/^image\//.test(t.mimeOf(first)) ? "vector" : "image";
	return {
		name: text(t.name) ?? name,
		type,
		mlt: format === "mlt",
		minZoom: t.zooms[0],
		maxZoom: t.zooms.at(-1)!,
		bounds: boundsOf(t.bboxLonLat),
		credit: plain(t.metadata.attribution),
		size: type === "image" ? await image(first) : undefined,
		packed,
	};
}
/** GeoPackage の絵のタイル。タイルの表が無ければ null（＝図形として読む） */
export async function fromGeoPackage(file: Blob, name: string): Promise<Mercator | null> {
	const { openGpkgTiles, readGeoPackage } = await import("geopbf/gpkg"),
		u8 = new Uint8Array(await file.arrayBuffer()),
		g = readGeoPackage(u8);
	if (!g.tiles.length) return null;
	const t = openGpkgTiles(u8);
	if (!t.xyz) {
		if (g.layers.length) return null;
		throw new Error("tile grid");
	}
	const { packed, first } = gather(addresses(g.db, t.table, false, false), (a) => t.get(a.z, a.x, a.y));
	if (!first) {
		if (g.layers.length) return null;
		throw new Error("no shapes");
	}
	const zooms = [...new Set(addresses(g.db, t.table, false, false).map((a) => a.z))].sort((a, b) => a - b);
	return {
		name: text(t.identifier) ?? name,
		type: "image",
		minZoom: zooms[0],
		maxZoom: zooms.at(-1)!,
		bounds: boundsOf(t.bboxLonLat),
		size: await image(first),
		packed,
	};
}

/** URL の GeoTIFF を、worker で開く */
export const fromCog = (cog: string, more: { name?: string } & CogLook = {}, signal?: AbortSignal): Promise<Mercator> =>
	new Promise((ok, no) => {
		const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
			end = (): void => {
				signal?.removeEventListener("abort", stop);
				w.terminate();
			},
			stop = (): void => {
				end();
				no(signal!.reason);
			};
		signal?.addEventListener("abort", stop);
		w.onerror = (e) => {
			end();
			no(new Error(e.message || "worker"));
		};
		w.onmessage = ({ data: m }: MessageEvent<Report>) => {
			if (m.type === "progress") return;
			end();
			if (m.type === "tiles") ok(m.tiles);
			else no(new Error(m.type === "error" ? m.message : "no shapes"));
		};
		w.postMessage({ cog, ...more });
	});

/** 頁の URL の ?xyz=<{z}/{x}/{y} の URL>（&xyzmin= &xyzmax= &xyzattr=<出典>）と ?pmtiles=<URL>・?cog=<GeoTIFF の URL>・?wms=<入口>（&wmslayers=）・?wmts=<GetCapabilities>（&wmtslayer=）・?iiif=<位置の注記>。https（手元の試しは同じ置き場も）だけ */
export async function fromQuery(q: URLSearchParams): Promise<Mercator | null> {
	const map = q.get("wms"),
		matrix = q.get("wmts"),
		notes = q.get("iiif"),
		xyz = q.get("xyz") ?? map,
		pm = q.get("pmtiles"),
		tif = q.get("cog"),
		spec = xyz ?? pm ?? tif ?? matrix ?? notes;
	if (!spec) return null;
	const u = remote(spec, location.href),
		get = async () => {
			const r = await fetch(u, { credentials: "omit" });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			return r;
		};
	if (spec === notes) return (await import("./iiif.ts")).fromGeoreference(await (await get()).json(), u.href, u.host);
	if (spec === matrix) {
		const m = (await import("./ogc.ts")).wmts(
			new DOMParser().parseFromString(await (await get()).text(), "text/xml"),
			u.href,
			q.get("wmtslayer"),
		);
		return {
			name: m.name,
			type: "image",
			minZoom: m.minZoom,
			maxZoom: m.maxZoom,
			bounds: boundsOf(m.bounds),
			credit: plain(q.get("xyzattr")?.slice(0, 200)) ?? u.host,
			url: new URL(m.url, u).href.replace(/%7B/gi, "{").replace(/%7D/gi, "}"),
			ids: m.ids,
		};
	}
	if (!xyz && pm) return fromPMTiles(u.href, u.host);
	if (!xyz) return fromCog(u.href);
	const url = (spec === map ? (await import("./ogc.ts")).wms(u.href, q.get("wmslayers")) : u.href)
		.replace(/%7B/gi, "{")
		.replace(/%7D/gi, "}");
	if (!(/\{z\}/.test(url) && /\{x\}/.test(url) && /\{-?y\}/.test(url)) && !/\{(q|quadkey|bbox-epsg-3857|TileMatrix)\}/.test(url))
		throw new Error("the URL needs {z}, {x} and {y}");
	const zoom = (k: string, or: number) => {
			const v = q.get(k);
			return v !== null && /^\d+$/.test(v) ? Math.min(24, +v) : or;
		},
		minZoom = zoom("xyzmin", 0);
	return {
		name: u.host,
		type: /\.(pbf|mvt|mlt)(\?|$)/i.test(url) ? "vector" : "image",
		mlt: /\.mlt(\?|$)/i.test(url),
		minZoom,
		maxZoom: Math.max(minZoom, zoom("xyzmax", 18)),
		credit: plain(q.get("xyzattr")?.slice(0, 200)) ?? u.host,
		url,
	};
}
