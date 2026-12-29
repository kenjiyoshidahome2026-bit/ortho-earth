// 開いたファイルを読む worker：V2 と同じ geopbf で、どの形式も GeoPBF にしてから、描ける形に分ける。
import { createGeopbf } from "geopbf";
import type { ImageFeatureLike } from "geopbf/edit/imagequad";
import type { Local } from "../src/overlay.ts";
import type { Mercator } from "../src/mercator.ts";
import { pack } from "./pack.ts";
import { fromGeoPackage, fromMBTiles, fromPMTiles, plain } from "./tiles.ts";

export type Report = { type: "progress"; share: number } | { type: "done"; local: Local } | { type: "tiles"; tiles: Mercator; /** 同じファイルに図形も在る（KML の重ね絵） */ local?: Local } | { type: "error"; message: string };
/** at・width＝写真を置く所と横の長さ（メートル） */
export type Ask = { file: File; at: [number, number]; width: number } | { cog: string };
const port = self as unknown as { postMessage(m: Report): void; onmessage: (e: MessageEvent<Ask>) => void };
const events = new EventTarget(), geopbf = createGeopbf(undefined, { workerFactory: name => new Worker(new URL("./decode.ts", import.meta.url), /* @vite-ignore */ { type: "module", name }) }); let why = "";
events.addEventListener("ConvertProgress", e => { const { loaded, total } = (e as CustomEvent).detail ?? {}; if (total) port.postMessage({ type: "progress", share: loaded / total }); });
events.addEventListener("ConvertEnd", e => { why = (e as CustomEvent).detail?.error ?? why; });
const tiles = (t: Mercator, local?: Local): void => port.postMessage({ type: "tiles", tiles: t, local });
port.onmessage = ({ data }) => void (async () => {
	if ("cog" in data) return tiles(await (await import("./images.ts")).fromTiff(data.cog, new URL(data.cog).pathname.split("/").pop() || data.cog));
	const { file } = data, { name } = file;   // メルカトルのタイルと絵は、GeoPBF にはせず、そのまま敷く
	if (/\.(pm|mb)tiles$/i.test(name)) return tiles(await (/\.pmtiles$/i.test(name) ? fromPMTiles : fromMBTiles)(file, name));
	if (/\.tiff?$/i.test(name)) return tiles(await (await import("./images.ts")).fromTiff(file, name));
	if (/\.(png|jpe?g|webp|gif|avif)$/i.test(name)) return tiles(await (await import("./images.ts")).fromPhoto(file, name, data.at, data.width));
	if (/\.gpkg$/i.test(name)) { const t = await fromGeoPackage(file, name); if (t) return tiles(t); }
	let pbf = await geopbf(file, { gint: false, nocache: true, eventTarget: events }), placed: Mercator | undefined;
	if (pbf.keys?.includes("@image")) {   // KML の重ね絵＝四隅と絵。残りの図形だけを GeoPBF に戻す
		const [{ fromPictures }, { cornersOf, isImageFeature }] = await Promise.all([import("./images.ts"), import("geopbf/edit/imagequad")]), is = (f: ImageFeatureLike) => isImageFeature(f) && f.properties?.["@image"] instanceof Blob, { features } = pbf.geojson as { features: ImageFeatureLike[] }, own = features.filter(is), rest = features.filter(f => !is(f));
		if (own.length) placed = await fromPictures(own.map(f => { const o = Number(f.properties!["@opacity"]); return { image: f.properties!["@image"] as Blob, corners: cornersOf(f.geometry)!, alpha: o > 0 && o <= 1 ? o : 1 }; }), name, plain(own[0].properties!.attribution));
		if (placed && !rest.length) return tiles(placed); if (placed) pbf = await geopbf({ type: "FeatureCollection", features: rest } as never, { gint: false, nocache: true, name });
	}
	const local = pack(new Uint8Array(pbf.arrayBuffer as ArrayBuffer), name); if (placed) return tiles(placed, local.count ? local : undefined);
	if (!local.count) throw new Error("no shapes"); port.postMessage({ type: "done", local });
})().catch(e => port.postMessage({ type: "error", message: String(e?.message ?? e) + (why ? ` (${why})` : "") }));
