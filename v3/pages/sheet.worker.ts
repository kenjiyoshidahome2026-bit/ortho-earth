// 大きい GeoPBF（か面の GeoJSON）を読み、升ごとに分ける。頁の操作を止めないよう worker で（公園の地種区分＝1.1 万面、気候区分＝35 万点）。
import { pack } from "../drop/pack.ts";
import { buildGeoPBF, keysHead, readGeoPBF, writeShape } from "../src/geopbf.ts";
import type { Shape } from "../src/geopbf.ts";
import { gunzip } from "../src/mercator.ts";

interface Feature {
	properties: Record<string, string | number>;
	geometry: { type: string; coordinates: number[][][] | number[][][][] };
}
/** 面の GeoJSON → GeoPBF */
function fromJSON(text: string): Uint8Array<ArrayBuffer> {
	const { features } = JSON.parse(text) as { features: Feature[] },
		names = [...new Set(features.flatMap((f) => Object.keys(f.properties)))],
		rows = features.map(({ properties: props, geometry: g }) => {
			const outer: number[] = [],
				parts: Float64Array[] = [];
			for (const polygon of (g.type === "Polygon" ? [g.coordinates] : g.coordinates) as number[][][][]) {
				outer.push(parts.length);
				for (const ring of polygon) parts.push(Float64Array.from(ring.flatMap((p) => [p[0], p[1]])));
			}
			return writeShape({ type: 2, parts, outer, props }, names);
		}),
		all = new Uint8Array(rows.reduce((n, r) => n + r.length, 0));
	let at = 0;
	for (const r of rows) {
		all.set(r, at);
		at += r.length;
	}
	return buildGeoPBF(keysHead(names), all) as Uint8Array<ArrayBuffer>;
}
/** keep＝読んだ形も返す（頁が、どの面の中かを調べる） */
onmessage = async ({ data: { url, by, keep } }: MessageEvent<{ url: string; by: string; keep: boolean }>): Promise<void> => {
	try {
		const r = await fetch(url, { credentials: "omit" });
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		const b = /\.geojson$/.test(url) /* blob: の URL には、頁が後ろに #.geojson を付ける */
			? fromJSON(await r.text())
			: ((await gunzip(new Uint8Array(await r.arrayBuffer()))) as Uint8Array<ArrayBuffer>);
		const shapes: Shape[] | undefined = keep ? readGeoPBF(b) : undefined;
		postMessage({ local: pack(b, "sheet", undefined, { off: true }, by), shapes });
	} catch (e) {
		postMessage({ error: (e as Error).message });
	}
};
