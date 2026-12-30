// 地形の種類・色・物理量・比べる題目・名前を出し始める zoom。日本と世界で違う所は LANDS。値は v2 の apps/terrain・apps/physical と同じ。
import type { Words } from "../page.ts";

export type Where = "world" | "jp";
export type Metric = "elevation" | "prominence" | "height" | "depth" | "length" | "area" | "basin" | "volume" | "discharge";
export interface Item extends Partial<Record<Metric, number>> {
	qid: string;
	category: string;
	rank?: number | null;
	name: { ja?: string; en?: string };
	wiki?: Record<string, string>;
	coord: [number, number];
	kana?: string;
}
export interface Group {
	id: string;
	color: string;
	ink: string;
	cats: string[];
}
export interface Preset {
	id: string;
	name: string;
	cats: string[];
	metrics: Metric[];
	mountains?: boolean;
}
const RELIEF = { id: "relief", color: "#8f4a14", ink: "#6e3810" },
	WATER = { id: "water", color: "#2f78c4", ink: "#1f5ea4" },
	SEA = { id: "sea", color: "#2f78c4", ink: "#23609c" },
	LAND = { id: "land", color: "#5a6472", ink: "#4a5058" },
	/* 「重ねる」で出す */ CURRENT: Group = { id: "current", color: "#d4553a", ink: "#a8402a", cats: ["current"] };
export interface Land {
	home: { lon: number; lat: number; zoom: number };
	title: string;
	data: string;
	list: string;
	shapes: string;
	names: (lang: string) => string | null;
	source: string;
	groups: Group[];
	groupNames: Record<string, string>;
	overlays: Group[];
	presets: string[];
	/** 名前を出し始める zoom と、字の大きさ */ from(d: Item): number;
	size(d: Item): number;
	/** 形の無い物へ寄る zoom */ near(d: Item): number;
	/** 形へ寄る zoom の端 */ zooms: [number, number];
	/** 山脈の幅が無い時（km）・海流の矢印の長さ（km） */ band: number;
	step: number;
}
const DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/";
export const WORLD = `${DATA}globe/`;
const NEAR: Record<string, number> = {
	sea: 5.5,
	bay: 8,
	strait: 9,
	reef: 9,
	island: 9,
	islands: 7,
	peninsula: 8,
	cape: 11,
	beach: 11,
	dune: 12,
	range: 7,
	peak: 11,
	volcano: 10.5,
	pass: 12,
	plateau: 9,
	hills: 9,
	plain: 8,
	basin: 8.5,
	trench: 5.5,
	ridge: 5,
	seamount: 7,
	cave: 13,
	river: 8,
	lake: 10,
	waterfall: 13,
	wetland: 10,
	current: 5,
	plate: 4.5,
	fault: 7,
};
export const landsOf = (t: Words): Record<Where, Land> => ({
	world: {
		home: { lon: 62, lat: 26, zoom: 3 },
		title: t("Physical world"),
		data: WORLD,
		list: "TerrainDB.json",
		shapes: "ne-physical.geopbf",
		names: (l) => (l === "en" ? null : `TerrainDB.i18n/${l}.json`),
		source: t("Data: Wikidata (CC0), Natural Earth"),
		groups: [
			{
				...RELIEF,
				cats: ["range", "peak", "volcano", "pass", "plateau", "plain", "basin", "valley", "shield", "region", "trench", "ridge"],
			},
			{ ...WATER, cats: ["river", "lake", "waterfall", "delta", "wetland", "canal"] },
			{ ...SEA, cats: ["ocean", "sea", "bay", "strait", "reef"] },
			{ id: "dry", color: "#e0a020", ink: "#8a6410", cats: ["desert", "saltflat", "ice", "pole"] },
			{ ...LAND, cats: ["continent", "island", "islands", "peninsula", "cape", "isthmus"] },
		],
		groupNames: {
			relief: t("Mountains & relief"),
			water: t("Rivers & lakes"),
			sea: t("Seas & oceans"),
			dry: t("Deserts & ice"),
			land: t("Continents & islands"),
		},
		overlays: [{ id: "plate", color: "#b04a9c", ink: "#8e3a7e", cats: ["plate"] }, CURRENT],
		presets: ["peaks", "rivers", "lakes", "waterfalls", "islands", "deserts", "seas", "trenches"],
		from: (d) =>
			d.category === "continent" || d.category === "ocean"
				? 0
				: d.category === "ridge"
					? 1.8
					: d.rank == null
						? 3.2
						: [1, 1.8, 2.6, 3.4, 4.2, 5, 5.6][Math.min(6, d.rank)],
		size: (d) =>
			d.category === "continent" ? 15 : d.category === "ocean" ? 14 : d.rank == null ? 11 : Math.max(10.5, 13.5 - d.rank * 0.6),
		near: (d) => (d.category === "continent" || d.category === "ocean" ? 2 : 5),
		zooms: [1.5, 6],
		band: 60,
		step: 2000,
	},
	jp: {
		home: { lon: 137.2, lat: 36.8, zoom: 4.8 },
		title: t("Landforms of Japan"),
		data: `${DATA}japan/`,
		list: "terrain.json",
		shapes: "terrain.geopbf",
		names: (l) => (l === "ja" || l === "en" ? null : `terrain.i18n/${l}.json`),
		source: t(
			"Data: Wikidata (CC0), GSI vector tiles, MLIT National Land Numerical Information (lakes), rivers © OpenStreetMap contributors (ODbL)",
		),
		groups: [
			{
				...RELIEF,
				cats: ["range", "peak", "volcano", "pass", "plateau", "hills", "plain", "basin", "trench", "ridge", "seamount", "cave"],
			},
			{ ...WATER, cats: ["river", "lake", "waterfall", "wetland"] },
			{ ...SEA, cats: ["sea", "bay", "strait", "reef"] },
			{ ...LAND, cats: ["island", "islands", "peninsula", "cape", "beach", "dune"] },
		],
		groupNames: { relief: t("Mountains & relief"), water: t("Rivers & lakes"), sea: t("Seas & bays"), land: t("Coasts & islands") },
		overlays: [{ id: "plate", color: "#b04a9c", ink: "#8e3a7e", cats: ["plate", "fault"] }, CURRENT],
		presets: ["peaks", "volcanoes", "rivers", "lakes", "waterfalls", "islands", "passes", "plains", "trenches"],
		from: ({ category: c, rank }) => {
			const r = rank ?? 99,
				z = ({ 4: 3.4, 6: 4.8, 7: 5.8, 8: 7, 9: 8.4 } as Record<number, number>)[r] ?? (r >= 99 ? 11 : 8.4);
			return c === "island" || c === "islands" ? z + (r <= 4 ? 1.2 : 0.6) : c === "cape" ? z + 0.8 : z;
		},
		size: (d) =>
			d.category === "sea" && (d.rank ?? 99) <= 4
				? 15
				: (({ 4: 14, 6: 13, 7: 12.5, 8: 12, 9: 11.2 } as Record<number, number>)[d.rank ?? 99] ?? 11),
		near: (d) => NEAR[d.category] ?? 9,
		zooms: [4, 12],
		band: 20,
		step: 400,
	},
});
export const UNITS: Record<Metric, string> = {
	elevation: "m",
	prominence: "m",
	height: "m",
	depth: "m",
	length: "km",
	area: "km²",
	basin: "km²",
	volume: "km³",
	discharge: "m³/s",
};
export const METRICS = Object.keys(UNITS) as Metric[];
export const metricNames = (t: Words): Record<Metric, string> => ({
	elevation: t("Elevation"),
	prominence: t("Prominence"),
	height: t("Height"),
	depth: t("Depth"),
	length: t("Length"),
	area: t("Area"),
	basin: t("Drainage basin"),
	volume: t("Volume"),
	discharge: t("Discharge"),
});
/** 海溝・海盆は標高が負＝深さとして読む */
export const valueOf = (d: Item, k: Metric): number | null =>
	k === "depth" ? (d.depth ?? ((d.elevation ?? 0) < 0 ? -d.elevation! : null)) : (d[k] ?? null);
export const presetsOf = (t: Words, where: Where): Record<string, Preset> =>
	Object.fromEntries(
		(
			[
				["peaks", t("Highest mountains"), ["peak", "volcano"], ["elevation", "prominence"], true],
				["volcanoes", t("Highest volcanoes"), ["volcano"], ["elevation"], true],
				["rivers", t("Longest rivers"), ["river"], ["length", where === "world" ? "discharge" : "basin"]],
				["lakes", t("Largest lakes"), ["lake"], ["area", "depth"]],
				["waterfalls", t("Tallest waterfalls"), ["waterfall"], ["height"]],
				["islands", t("Largest islands"), ["island"], ["area", "elevation"]],
				["passes", t("Highest passes"), ["pass"], ["elevation"]],
				["plains", t("Largest plains and basins"), ["plain", "basin"], ["area"]],
				["deserts", t("Largest deserts"), ["desert"], ["area"]],
				["seas", t("Seas and oceans"), ["sea", "ocean"], ["area", "depth"]],
				["trenches", t("Deepest trenches"), ["trench"], ["depth"]],
			] as [string, string, string[], Metric[], boolean?][]
		).map(([id, name, cats, metrics, mountains]) => [id, { id, name, cats, metrics, mountains }]),
	);
/** 一覧で、初めに並べる量 */
export const MAIN: Record<string, Metric> = {
	lake: "area",
	river: "length",
	canal: "length",
	waterfall: "height",
	island: "area",
	islands: "area",
	desert: "area",
	ice: "area",
	sea: "area",
	ocean: "area",
	bay: "area",
	strait: "length",
	peninsula: "area",
	trench: "depth",
	basin: "area",
	plain: "area",
	wetland: "area",
	reef: "area",
	dune: "area",
	beach: "length",
	continent: "area",
};
/** 点で示す物：色と、半径（px） */
export const spotOf = (d: Item): { color: string; r: number } | undefined => {
	const high = 2.5 + Math.min(3, Math.max(0, d.elevation ?? 0) / 2500);
	return (
		{
			peak: { color: "#8f4a14", r: high },
			volcano: { color: "#e0480c", r: high },
			pass: { color: "#c79a6b", r: 3 },
			waterfall: { color: "#2f78c4", r: 3.5 },
			trench: { color: "#b04a9c", r: 3.5 },
			cape: { color: "#4a5058", r: 2.5 },
			reef: { color: "#4a5058", r: 2.5 },
			cave: { color: "#4a5058", r: 2.5 },
			seamount: { color: "#4a5058", r: 2.5 },
			pole: { color: "#4a5058", r: 2.5 },
		} as Record<string, { color: string; r: number }>
	)[d.category];
};
export const PLATE_KINDS: [id: string, color: string, name: string][] = [
	["divergent", "#e0a020", "Spreading (ridges, rifts)"],
	["convergent", "#b04a9c", "Converging (subduction, collision)"],
	["transform", "#5a6472", "Sliding (transform faults)"],
];
export const plateColor = (cls: unknown): string =>
	(({ OSR: "#e0a020", CRB: "#e0a020", SUB: "#b04a9c", OCB: "#b04a9c", CCB: "#b04a9c" }) as Record<string, string>)[String(cls)] ??
	"#5a6472";
/** ケッペン気候区分の大区分 */
export const CLIMATES: [id: string, color: string, name: string][] = [
	["A", "#1e60c8", "Tropical (A)"],
	["B", "#de6028", "Arid (B)"],
	["C", "#4ca83c", "Temperate (C)"],
	["D", "#8c48b0", "Continental (D)"],
	["E", "#8cb8ce", "Polar (E)"],
];
/** 分類の名前（英語）。ほかの言語は言葉の表に在る */
export const KINDS: Record<string, string> = {
	continent: "continent",
	plate: "tectonic plate",
	ocean: "ocean",
	current: "ocean current",
	region: "region",
	shield: "shield",
	sea: "sea",
	bay: "bay",
	strait: "strait",
	reef: "reef",
	island: "island",
	islands: "archipelago",
	peninsula: "peninsula",
	cape: "cape",
	isthmus: "isthmus",
	range: "mountain range",
	peak: "mountain",
	volcano: "volcano",
	pass: "mountain pass",
	plateau: "plateau",
	plain: "plain",
	basin: "basin",
	valley: "valley",
	desert: "desert",
	saltflat: "salt pan",
	delta: "river delta",
	wetland: "wetland",
	ice: "glacier",
	lake: "lake",
	river: "river",
	waterfall: "waterfall",
	canal: "canal",
	trench: "oceanic trench",
	ridge: "mid-ocean ridge",
	pole: "geographical pole",
	beach: "beach",
	fault: "fault",
	seamount: "seamount",
	dune: "dune",
	hills: "hill",
	cave: "cave",
};
