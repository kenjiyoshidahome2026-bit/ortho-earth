// 変換の worker：開いたファイルを geopbf で GeoPBF にして持ち、頼まれた形式で書き出す。頁の操作を止めない。
import { createGeopbf } from "geopbf";
import type { GeoPBF } from "geopbf";
import { pack } from "../../drop/pack.ts";
import type { Local } from "../../src/overlay.ts";
import { readGeoPBF } from "../../src/geopbf.ts";
import { csv, narrow, withShapes } from "./rows.ts";
import type { Shape } from "./rows.ts";

export interface Options {
	gz: boolean;
	kmz: boolean;
	kmlVersion: string;
	encoding: string;
	maxZoom: number;
}
/** 読み方。by＝色を決める属性・format と crs＝形式と、.prj の無い Shapefile の座標系・as＝URL の物の、ファイルとしての名前 */
export interface Reading {
	by?: string;
	format?: "moj";
	crs?: string | number;
	as?: string;
}
export type Ask = ({ open: File | string } & Reading) | { table: true } | ({ write: string } & Options);
export type Answer =
	| { type: "share"; share: number }
	| {
			type: "open";
			name: string;
			count: number;
			kinds: string[];
			bytes: number;
			local?: Local;
			/** 日付変更線をまたぐ物の、見せる範囲（東の端は 180 を超える） */ box?: Local["bounds"];
	  }
	| { type: "table"; rows: unknown[][] }
	| { type: "file"; file: Blob; name: string; cut: number }
	| { type: "error"; message: string };
const port = self as unknown as { postMessage(m: Answer): void; onmessage: (e: MessageEvent<Ask>) => void },
	events = new EventTarget(),
	geopbf = createGeopbf(undefined, {
		workerFactory: (name) => new Worker(new URL("../../drop/decode.ts", import.meta.url), /* @vite-ignore */ { type: "module", name }),
	}),
	PROXY = "https://api.ortho-earth.com/proxy/?url=";
let why = "",
	pbf: GeoPBF | null = null;
for (const type of ["FetchProgress", "ConvertProgress"])
	events.addEventListener(type, (e) => {
		const { loaded, total } = (e as CustomEvent).detail ?? {};
		if (total) port.postMessage({ type: "share", share: loaded / total });
	});
events.addEventListener("ConvertEnd", (e) => {
	why = (e as CustomEvent).detail?.error ?? why;
});
/** URL のファイル。ほかの頁からの読み取りを許さない配布元は、V2 と同じ中継を通す。#の後ろ＝zip の中のファイル（要る所だけを読む） */
async function fetched(spec: string, as?: string): Promise<File> {
	const u = new URL(spec),
		inner = decodeURIComponent(u.hash.slice(1)),
		plain: RequestInit = { credentials: "omit", referrerPolicy: "no-referrer" };
	u.hash = "";
	const relay = PROXY + encodeURIComponent(u.href);
	if (inner) {
		// 1 バイトだけ頼んで、直に読めるかと、全体の大きさを知る
		const ask = (url: string): Promise<Response> => fetch(url, { ...plain, headers: { Range: "bytes=0-0" } }),
			direct = await ask(u.href).catch(() => null),
			r = direct ?? (await ask(relay));
		void r.body?.cancel();
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		return within(direct ? u.href : relay, inner, Number(r.headers.get("content-range")?.split("/")[1]) || 0);
	}
	const r = await fetch(u, plain).catch(() => fetch(relay, plain));
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	const name = as || decodeURIComponent(u.pathname.split("/").pop() || u.host);
	if (/html/.test(r.headers.get("content-type") ?? "") && !/\.html?$/i.test(name))
		throw new Error("the server sent a web page, not a file");
	return new File([await r.blob()], name);
}
/** zip の中の 1 つ。Shapefile は、組のファイルをまとめて */
async function within(zip: string, inner: string, totalLength: number): Promise<File> {
	const { decodeZIP } = await import("geopbf/decodeZIP"),
		all = (await decodeZIP(zip, { target: false, totalLength } as never)) ?? [],
		found = all.find((f) => f.name === inner || f.name.endsWith(`/${inner}`))?.name,
		short = (name: string): string => name.split("/").pop()!;
	if (!found) throw new Error(`${inner}?`);
	const stem = found.replace(/\.[^.]*$/, "."),
		wanted = /\.shp$/i.test(found) ? all.map((f) => f.name).filter((n) => n.startsWith(stem)) : [found],
		files: File[] = [];
	for (const n of wanted) {
		const f = await decodeZIP(zip, { target: n, eventTarget: events, totalLength });
		if (!(f instanceof File)) throw new Error(`${short(n)}?`);
		files.push(new File([f], short(n)));
	}
	return files.length > 1 ? (await import("geopbf/encodeZIP")).encodeZIP(files, `${short(stem)}zip`) : files[0];
}
/** zip の中に zip だけが並ぶ＝法務省の地図 XML（配布のまま） */
async function isRegistry(file: File): Promise<boolean> {
	if (!/\.zip$/i.test(file.name)) return false;
	const { decodeZIP } = await import("geopbf/decodeZIP"),
		names = ((await decodeZIP(file, false).catch(() => null)) ?? []).map((f) => f.name.toLowerCase());
	return !names.some((n) => /\.(shp|gdbtable)$/.test(n)) && names.some((n) => n.endsWith(".zip"));
}
async function open({ open: from, by, format, crs, as }: { open: File | string } & Reading): Promise<void> {
	why = "";
	pbf?.destroy();
	pbf = null;
	const file = typeof from === "string" ? await fetched(from, as) : from,
		kind = format ?? ((await isRegistry(file)) ? ("moj" as const) : undefined),
		p = await geopbf(file, { nocache: true, eventTarget: events, ...(kind && { format: kind }), ...(crs && { crs }) });
	if (!p?.length) throw new Error(why || "no features");
	pbf = p;
	const bytes = new Uint8Array(p.arrayBuffer as ArrayBuffer),
		local = pack(bytes, file.name, undefined, by ? { off: true } : {}, by);
	const [w, , e] = local.bounds,
		lons = e - w > 180 ? readGeoPBF(bytes).flatMap((s) => s.parts) : null;
	port.postMessage({
		type: "open",
		...(lons && { box: narrow(local.bounds, lons) }),
		name: p.name() || file.name,
		count: p.length,
		kinds: [...new Set(p.getType() as string[])],
		bytes: bytes.length,
		local: local.count ? { ...local, style: { fill: 0 } } : undefined,
	});
}
async function write(p: GeoPBF, key: string, o: Options): Promise<{ file: Blob | null; cut?: number }> {
	const name = p.name(),
		gz = { gz: o.gz },
		packed = async (f: File): Promise<Blob> => (o.gz ? (await import("geopbf/gzip")).gzip(f) : f),
		shapeOf = (i: number): Shape | null => p.getGeometry(i) as Shape | null,
		// 属性は、読む時まで解かれていない＝表を作ると全部そろう
		table = p.propertiesTable as unknown[][];
	switch (key) {
		case "geopbf":
			return { file: await p.geopbfFile() };
		case "geojson":
			return { file: await p.geojsonFile(gz) };
		case "topojson":
			return { file: await p.topojsonFile(gz) };
		case "fgb":
			return { file: await p.fgbFile(gz) };
		case "gml":
			return { file: await p.gmlFile(gz) };
		case "gpx":
			return { file: await p.gpxFile(gz) };
		case "czml":
			return { file: await p.czmlFile(gz) };
		case "kmz":
			return { file: await p.kmzFile({ kmz: o.kmz, version: o.kmlVersion } as never) };
		case "shape":
			return { file: await p.shapeFile({ encoding: o.encoding } as never) };
		case "ndjson": {
			const lines: string[] = [];
			for (let i = 0; i < p.length; i++) {
				const f = p.getFeature(i);
				lines.push(JSON.stringify({ type: "Feature", geometry: f.geometry ?? null, properties: f.properties ?? {} }), "\n");
			}
			return { file: await packed(new File(lines, `${name}.ndjson`, { type: "application/geo+json-seq" })) };
		}
		case "parquet": {
			const { buffer } = await (await import("geopbf/geoparquet")).toGeoParquet(p);
			return { file: new File([buffer as BlobPart], `${name}.parquet`, { type: "application/vnd.apache.parquet" }) };
		}
		case "pmtiles": {
			const { buffer } = await (await import("geopbf/pmtiles")).toPMTiles(p, { maxZoom: o.maxZoom });
			return { file: new File([buffer as BlobPart], `${name}.pmtiles`, { type: "application/vnd.pmtiles" }) };
		}
		case "csv":
			return { file: new File([csv(withShapes(table, shapeOf).rows)], `${name}.csv`, { type: "text/csv" }) };
		case "xlsx": {
			const { rows, cut } = withShapes(table, shapeOf, true);
			return { file: await (await import("geopbf/encodeXLSX")).encodeXLSX(rows, `${name}.xlsx`, { sheetName: name }), cut };
		}
	}
	throw new Error(key);
}
port.onmessage = async ({ data }) => {
	try {
		if ("open" in data) return await open(data);
		if (!pbf) return;
		if ("table" in data)
			return port.postMessage({
				type: "table",
				rows: (pbf.propertiesTable as unknown[][]).map((r) => r.map((v) => (v && typeof v === "object" ? JSON.stringify(v) : v))),
			});
		const { file, cut = 0 } = await write(pbf, data.write, data);
		if (!file) throw new Error("empty");
		port.postMessage({ type: "file", file, name: (file as File).name || pbf.name(), cut });
	} catch (e) {
		port.postMessage({ type: "error", message: String((e as Error)?.message ?? e) + (why ? ` (${why})` : "") });
	}
};
