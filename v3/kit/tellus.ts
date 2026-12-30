// 衛星画像の台帳と検索：Sentinel-2（Earth Search の公開 STAC を直に読む）と、Tellus の JAXA のデータ（v2 と同じ代理口 api.ortho-earth.com を通す）。DOM は使わない。
import type { Mercator } from "../src/mercator.ts";

type Look = NonNullable<Mercator["cog"]>["look"];
export interface Source {
	key: string;
	label: string;
	credit: string;
	/** 雲量で並べる（光学）。無ければ新しい順 */ cloud?: boolean;
	/** 既定の期間：遡る日数か、決まった期間 */ days?: number;
	period?: [string, string];
	/** Tellus のデータの番号 */ ds?: string;
	/** 行の添え書き */ note?: string;
	look?: Look;
}
export interface Scene {
	id: string;
	date: string;
	note: string;
	/** 上昇・下降 */ orbit?: "asc" | "desc";
	/** 雲量（%）。無ければ null */ cloud: number | null;
	/** 写っている範囲の輪 */ ring: [number, number][] | null;
	thumb?: string;
	/** COG の URL（Sentinel-2）。無ければ、開く時に作ってもらう */ href?: string;
}
export const SOURCES: Source[] = [
	{ key: "s2", label: "Sentinel-2", credit: "Sentinel-2 © Copernicus / Earth Search", cloud: true, days: 90 },
	{
		key: "palsar2",
		label: "PALSAR-2 (Tellus)",
		credit: "PALSAR-2 © JAXA / Tellus",
		ds: "45ff087d-be02-4788-bc4c-28cd947a1167",
		days: 3 * 365,
		look: { composite: "dualpol" },
	},
	{
		key: "palsar",
		label: "PALSAR (Tellus)",
		credit: "PALSAR © JAXA/METI / Tellus",
		ds: "654421f9-695b-4a81-9659-735445adee88",
		period: ["2006-05-16", "2011-04-22"],
	},
	{
		key: "avnir2",
		label: "AVNIR-2 (Tellus)",
		credit: "AVNIR-2 © JAXA / Tellus",
		ds: "ea71ef6e-9569-49fc-be16-ba98d876fb73",
		cloud: true,
		period: ["2006-01-01", "2011-04-30"],
	},
	{
		key: "sst",
		label: "GCOM-C SST (Tellus)",
		credit: "GCOM-C/SGLI SST © JAXA / Tellus",
		ds: "000eb404-1f69-4735-a966-2f3115269ee3",
		days: 400,
		note: "8-day mean",
		look: { stretch: [0, 32], colormap: "thermal" },
	},
];
const STAC = "https://earth-search.aws.element84.com/v1/search",
	TELLUS = "https://api.ortho-earth.com/tellus/",
	DAY = 864e5,
	ymd = (t: number): string => new Date(t).toISOString().slice(0, 10);
export const rangeOf = (s: Source, now = Date.now()): [string, string] => s.period ?? [ymd(now - s.days! * DAY), ymd(now)];

interface Item {
	id: string;
	geometry?: { type?: string; coordinates?: unknown } | null;
	properties?: Record<string, unknown>;
	assets?: Record<string, { href?: string } | undefined>;
}
const text = (v: unknown): string => (typeof v === "string" ? v : ""),
	ringOf = (g: Item["geometry"]): Scene["ring"] => {
		const c = g?.coordinates as never[] | undefined,
			r = g?.type === "Polygon" ? c?.[0] : g?.type === "MultiPolygon" ? (c as never[][] | undefined)?.[0]?.[0] : null;
		return Array.isArray(r) ? (r as [number, number][]) : null;
	};
const secure = (u: unknown): string | undefined => (/^https:\/\//.test(text(u)) ? text(u) : undefined),
	cloudOf = (p: Record<string, unknown>): number | null => (typeof p["eo:cloud_cover"] === "number" ? p["eo:cloud_cover"] : null);
export function fromS2(list: Item[]): Scene[] {
	return list.flatMap(({ id, geometry, properties: p = {}, assets }) => {
		const href = secure(assets?.visual?.href);
		return href
			? [
					{
						id,
						date: text(p.datetime).slice(0, 10),
						note: text(p["grid:code"]).replace(/^MGRS-/, ""),
						cloud: cloudOf(p),
						ring: ringOf(geometry),
						thumb: secure(assets?.thumbnail?.href),
						href,
					},
				]
			: [];
	});
}
export function fromTellus(s: Source, list: Item[]): Scene[] {
	return list.map(({ id, geometry, properties: p = {} }) => ({
		id,
		date: text(p.start_datetime).slice(0, 10),
		note: s.cloud
			? text(p["tellus:name"])
			: (s.note ?? [p["sar:polarizations"], p["palsar2:beam"] || p["palsar:beam"]].filter(Boolean).join(" ")),
		orbit: ({ ascending: "asc", descending: "desc" } as const)[text(p["sat:orbit_state"]) as "ascending"],
		cloud: cloudOf(p),
		ring: ringOf(geometry),
	}));
}
async function ask(url: string, body: unknown, signal: AbortSignal): Promise<Item[]> {
	const r = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		signal,
		credentials: "omit",
		body: JSON.stringify(body),
	});
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return ((await r.json()) as { features?: Item[] }).features ?? [];
}
/** その地点が写っている物を探す（範囲で探すと、端がかすっただけの物が混ざる） */
export async function search(s: Source, [lon, lat]: [number, number], [from, to]: [string, string], signal: AbortSignal): Promise<Scene[]> {
	if (!s.ds)
		return fromS2(
			await ask(
				STAC,
				{
					collections: ["sentinel-2-l2a"],
					intersects: { type: "Point", coordinates: [lon, lat] },
					datetime: `${from}T00:00:00Z/${to}T23:59:59Z`,
					limit: 40,
					sortby: [{ field: "properties.eo:cloud_cover", direction: "asc" }],
				},
				signal,
			),
		);
	const e = 5e-4,
		w = lon - e,
		n = lat + e,
		box = [
			[w, lat - e],
			[lon + e, lat - e],
			[lon + e, n],
			[w, n],
			[w, lat - e],
		]; // Tellus は点では探せない＝ごく小さい四角で
	return fromTellus(
		s,
		await ask(
			`${TELLUS}datasets/${s.ds}/data-search/`,
			{
				intersects: { type: "Polygon", coordinates: [box] },
				query: { start_datetime: { gte: `${from}T00:00:00Z`, lte: `${to}T23:59:59Z` } },
				sortby: [
					s.cloud
						? { field: "properties.eo:cloud_cover", direction: "asc" }
						: { field: "properties.start_datetime", direction: "desc" },
				],
				paginate: { size: 40, cursor: null },
			},
			signal,
		),
	);
}
/** Tellus の絵の、署名の付いた URL を作ってもらう口（1 時間で切れる＝読む側が、切れたらもう一度頼む） */
export const renewOf = (s: Source, id: string): string => `${TELLUS}webcog?dataset=${s.ds}&data=${encodeURIComponent(id)}`;
