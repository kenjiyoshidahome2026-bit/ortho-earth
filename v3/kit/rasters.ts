// 公共の画像タイル（地理院・ハザードマップポータル）の一覧と、選んだ物を 1 つの敷物にまとめる所。並び・範囲・濃さは v2（packages/jp の region.ts）と同じ。
import type { Mercator } from "../src/mercator.ts";

/** over＝下敷きの上に透かして重ねる（濃さ）。無ければ下敷き＝どれか 1 つ */
export interface Raster {
	id: string;
	name: string;
	credit: string;
	url: string;
	zooms: [number, number];
	over?: number;
}
const GSI = "https://cyberjapandata.gsi.go.jp/xyz/";
export const RASTERS: Raster[] = [
	{
		id: "gsi-photo",
		name: "GSI Aerial Photo",
		credit: "GSI Tiles (Seamless Photo)",
		url: GSI + "seamlessphoto/{z}/{x}/{y}.jpg",
		zooms: [2, 18],
	},
	{ id: "gsi-std", name: "GSI Standard Map", credit: "GSI Tiles (Standard Map)", url: GSI + "std/{z}/{x}/{y}.png", zooms: [5, 18] },
	{ id: "gsi-pale", name: "GSI Pale Map", credit: "GSI Tiles (Pale Map)", url: GSI + "pale/{z}/{x}/{y}.png", zooms: [5, 18] },
	{ id: "gsi-relief", name: "GSI Relief Map", credit: "GSI Tiles (Relief Map)", url: GSI + "relief/{z}/{x}/{y}.png", zooms: [5, 15] },
	{
		id: "gsi-hillshade",
		name: "GSI Hillshade",
		credit: "GSI Tiles (Hillshade Map)",
		url: GSI + "hillshademap/{z}/{x}/{y}.png",
		zooms: [2, 16],
		over: 0.45,
	},
	{
		id: "flood-max",
		name: "Flood inundation (maximum assumed)",
		credit: "Hazard Map Portal Site (MLIT)",
		url: "https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png",
		zooms: [2, 17],
		over: 0.7,
	},
];
const JAPAN: Mercator["bounds"] = [122, 20, 154, 46],
	made = new WeakMap<Mercator, string[]>();
/** 今の敷物が、この一覧から作った物なら、その id */
export const idsOf = (m: Mercator | null): string[] => (m && made.get(m)) || [];
/** URL の字 → 在る id だけ（下敷きは 1 つ・下敷きが先） */
export const parseIds = (text: string | null): string[] => {
	const asked = (text ?? "").split(","),
		l = RASTERS.filter((r) => asked.includes(r.id)),
		base = l.find((r) => !r.over);
	return [...(base ? [base.id] : []), ...l.filter((r) => r.over).map((r) => r.id)];
};
/** 1 つを入れるか切った後の並び */
export const flip = (ids: string[], id: string): string[] =>
	ids.includes(id)
		? ids.filter((i) => i !== id)
		: parseIds([id, ...ids.filter((i) => RASTERS.find((r) => r.id === id)!.over || RASTERS.find((r) => r.id === i)!.over)].join(","));
/** 選んだ物を 1 つに。無ければ null。t＝名前と出典の訳 */
export function stack(ids: string[], t: (s: string) => string): Mercator | null {
	const [first, ...upon] = parseIds(ids.join(",")).map((id) => {
		const r = RASTERS.find((r) => r.id === id)!;
		return {
			name: t(r.name),
			type: "image",
			url: r.url,
			minZoom: r.zooms[0],
			maxZoom: r.zooms[1],
			bounds: JAPAN,
			credit: t(r.credit),
			...(r.over && { alpha: r.over, sparse: true }),
		} as Mercator;
	});
	if (!first) return null;
	const all = [first, ...upon],
		m = { ...first, name: all.map((r) => r.name).join(" · "), credit: all.map((r) => r.credit).join(" · "), upon };
	made.set(m, parseIds(ids.join(",")));
	return m;
}
