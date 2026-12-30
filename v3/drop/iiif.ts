// 位置を付けた IIIF の絵の注記（?iiif=<URL> か、落とした .json）を開く。画素は、描く worker が要る所だけを読む（src/georef.ts）。
import { infoUrl, parseGeoreference } from "geopbf/georef";
import { openChart } from "../src/georef.ts";
import type { Chart, IiifInfo } from "../src/georef.ts";
import type { Mercator } from "../src/mercator.ts";
import { boundsOf, plain } from "./tiles.ts";

type Words = string | null | undefined | Words[] | { [k: string]: Words };
const words = (v: Words): string =>
	v == null
		? ""
		: typeof v === "string"
			? v
			: Array.isArray(v)
				? v.map(words).filter(Boolean).join(" ")
				: words(v.none ?? v.en ?? v["@value"] ?? v.value ?? Object.values(v)[0]);
const load = async <T>(u: string): Promise<T> => {
	const r = await fetch(u, { credentials: "omit" });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return r.json() as Promise<T>;
};
/** 注記らしい JSON か（頭だけでは分からないので、全文の中の決まった語を見る） */
export const isGeoreference = (text: string): boolean =>
	/"motivation"\s*:\s*"georeferencing"/.test(text) && /"(resourceCoords|pixelCoords)"/.test(text);
/** base＝中の相対の URL の基準 */
export async function fromGeoreference(json: unknown, base: string, name: string): Promise<Mercator> {
	const maps = parseGeoreference(json);
	if (!maps.length) throw new Error("no georeferenced image in the annotation");
	const charts = await Promise.all(
			maps.map(async (map): Promise<Chart> => {
				const at = infoUrl(new URL(map.image.id!, base).href);
				return { map, info: await load<IiifInfo>(at), at };
			}),
		),
		open = charts.map(openChart),
		lon = (x: number) => x * 360 - 180,
		lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
	const papers = [...new Set(maps.flatMap((m) => (m.image.manifest ? [new URL(m.image.manifest, base).href] : [])))],
		said = await Promise.all(
			papers.map((u) =>
				load<{ requiredStatement?: { value?: Words }; attribution?: Words }>(u).then(
					(m) => words(m.requiredStatement?.value ?? m.attribution),
					() => "",
				),
			),
		); // 出典：manifest → 絵 → 絵の置き場
	const credit =
			plain(said.filter(Boolean).join(" · ")) ??
			plain(
				open
					.map((o) => o.img.attribution)
					.filter(Boolean)
					.join(" · "),
			) ??
			[...new Set(charts.map((c) => new URL(c.at).host))].join(" · "),
		at = (k: number, f: (...v: number[]) => number) => f(...open.map((o) => o.box[k]));
	return {
		name,
		type: "image",
		minZoom: 0,
		maxZoom: Math.max(0, Math.min(22, Math.ceil(Math.max(...open.map((o) => o.native))))),
		size: 256,
		bounds: boundsOf([lon(at(0, Math.min)), lat(at(3, Math.max)), lon(at(2, Math.max)), lat(at(1, Math.min))]),
		credit,
		charts,
	};
}
