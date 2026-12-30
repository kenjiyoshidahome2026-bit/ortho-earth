// 別の標高データを開く口：?dem=<{z}/{x}/{y} の URL・.pmtiles・layer.json>（&demenc=terrarium|mapbox|gsi|quantized-mesh &demmin= &demmax= &demheights=orthometric &demattr=<出典>）。名前と決まりは V2 と同じ。
import type { Encoding, Relief } from "../src/relief.ts";
import { remote } from "./remote.ts";

export function fromQuery(q: URLSearchParams, here: string, geoid: string): Relief {
	const u = remote(q.get("dem")!, here),
		url = u.href.replace(/%7B/gi, "{").replace(/%7D/gi, "}"),
		how = q.get("demenc"),
		zoom = (k: string): number | undefined => {
			const v = q.get(k);
			return v && /^\d+$/.test(v) ? Math.min(24, +v) : undefined;
		},
		credit = q.get("demattr")?.slice(0, 200) || undefined,
		maxZoom = zoom("demmax");
	if (how === "quantized-mesh" || /\/layer\.json$/.test(u.pathname))
		return { type: "mesh", url, credit, maxZoom, ...(q.get("demheights") !== "orthometric" && { geoid }) };
	if (!/\.pmtiles$/i.test(u.pathname) && !(/\{z\}/.test(url) && /\{x\}/.test(url) && /\{-?y\}/.test(url)))
		throw new Error("the elevation URL needs {z}, {x} and {y}");
	if (how && !["terrarium", "mapbox", "gsi"].includes(how)) throw new Error(`unknown elevation encoding: ${how}`);
	return {
		type: "raster",
		url,
		credit: credit ?? (u.origin === new URL(here).origin ? undefined : u.host),
		encoding: (how ?? "terrarium") as Encoding,
		minZoom: zoom("demmin"),
		maxZoom,
	};
}
