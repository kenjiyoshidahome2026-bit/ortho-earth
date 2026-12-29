// 開いたファイルを読む worker：V2 と同じ geopbf で、どの形式も GeoPBF にしてから、描ける形に分ける。
import { createGeopbf } from "geopbf";
import type { Local } from "../src/overlay.ts";
import type { Mercator } from "../src/mercator.ts";
import { pack } from "./pack.ts";
import { fromMBTiles, fromPMTiles } from "./tiles.ts";

export type Report = { type: "progress"; share: number } | { type: "done"; local: Local } | { type: "tiles"; tiles: Mercator } | { type: "error"; message: string };
const port = self as unknown as { postMessage(m: Report): void; onmessage: (e: MessageEvent<File>) => void };
const events = new EventTarget(), geopbf = createGeopbf(undefined, { workerFactory: name => new Worker(new URL("./decode.ts", import.meta.url), /* @vite-ignore */ { type: "module", name }) }); let why = "";
events.addEventListener("ConvertProgress", e => { const { loaded, total } = (e as CustomEvent).detail ?? {}; if (total) port.postMessage({ type: "progress", share: loaded / total }); });
events.addEventListener("ConvertEnd", e => { why = (e as CustomEvent).detail?.error ?? why; });
port.onmessage = ({ data: file }) => void (async () => {
	if (/\.(pm|mb)tiles$/i.test(file.name)) return port.postMessage({ type: "tiles", tiles: await (/\.pmtiles$/i.test(file.name) ? fromPMTiles : fromMBTiles)(file, file.name) });   // メルカトルのタイル＝GeoPBF にはせず、そのまま敷く
	const pbf = await geopbf(file, { gint: false, nocache: true, eventTarget: events }), local = pack(new Uint8Array(pbf.arrayBuffer as ArrayBuffer), file.name);
	if (!local.count) throw new Error("no shapes"); port.postMessage({ type: "done", local });
})().catch(e => port.postMessage({ type: "error", message: String(e?.message ?? e) + (why ? ` (${why})` : "") }));
