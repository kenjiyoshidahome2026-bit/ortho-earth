// 配色テーマと、表示の入り切り。タイルの絵は標準の色のまま持ち、描く時に「陸・水・緑」を見分けて塗り替える（shaders.ts の themed）＝切り替えても、タイルを作り直さない。
// 色は v2（packages/globe/src/palettes.ts・style-mono/dark/gsi/sepia.ts）から。名前も v2 の URL（c=）と同じ。
import { ROADS } from "./style.ts";

export interface Theme {
	land: string;
	water: string;
	green: string;
	building: string;
	/** 字と、その縁・川の名前 */
	ink: string;
	halo: string;
	river: string;
	contour: string;
	/** 高い所ほど寄せる色・寄せ切る高さ（m）・濃さ */
	high?: readonly [string, number, number];
	/** 陰影の濃さ（標準の倍）・夜の暗さ（標準の倍） */
	shade: number;
	night: number;
	/** 空と霞、木に掛ける色 */
	sky: string;
	tree: string;
	/** 線の色 */
	line: {
		ne_river: string;
		border: string;
		path: string;
		minor_road: string;
		rail: string;
		major_road: string;
		highway: string;
		aerialway: string;
	};
	/** 道の縁 */ edge: { major_road: string; highway: string };
}
export type ThemeName = "mono" | "dark" | "topo" | "sepia";
export const THEMES: Record<ThemeName, Theme> = {
	mono: {
		land: "#f6f6f4",
		water: "#e2e6ea",
		green: "#f0f1ec",
		building: "#e4e4e1",
		ink: "#6e6e68",
		halo: "rgba(246,246,244,.92)",
		river: "#7f93a6",
		contour: "#6b4d2e",
		shade: 0.6,
		night: 1,
		sky: "#ffffff",
		tree: "#f0ecee",
		line: {
			ne_river: "#cdd6de",
			border: "#aa7878",
			path: "#e0e0dd",
			minor_road: "#dcdcda",
			rail: "#c0c0be",
			major_road: "#cacac7",
			highway: "#b4b4b1",
			aerialway: "#b4b4b1",
		},
		edge: { major_road: "#b8b8b5", highway: "#9d9d9a" },
	},
	dark: {
		land: "#191d24",
		water: "#090c12",
		green: "#1b231f",
		building: "#343944",
		ink: "#b4bbc4",
		halo: "rgba(16,19,25,.9)",
		river: "#5f9fb3",
		contour: "#b89466",
		high: ["#544a3d", 3000, 0.5],
		shade: 0.55,
		night: 0.35,
		sky: "#39445c",
		tree: "#4a5550",
		line: {
			ne_river: "#2b6d80",
			border: "#a03a42",
			path: "#31373f",
			minor_road: "#3b424c",
			rail: "#58b57b",
			major_road: "#6a559e",
			highway: "#3f6fd8",
			aerialway: "#7c8490",
		},
		edge: { major_road: "#40365e", highway: "#2a4583" },
	},
	topo: {
		land: "#fefeff",
		water: "#bed2ff",
		green: "#e8f3df",
		building: "#ffe6be",
		ink: "#444444",
		halo: "rgba(255,255,255,.92)",
		river: "#0086b8",
		contour: "#c8a03c",
		shade: 0.8,
		night: 1,
		sky: "#ffffff",
		tree: "#ffffff",
		line: {
			ne_river: "#4fc0ea",
			border: "#440080",
			path: "#cfcfcf",
			minor_road: "#b8b8b8",
			rail: "#6f6f6f",
			major_road: "#e69212",
			highway: "#3d9738",
			aerialway: "#6f6f6f",
		},
		edge: { major_road: "#b87410", highway: "#2c7028" },
	},
	sepia: {
		land: "#f0e6d3",
		water: "#d6ddd7",
		green: "#e6dfc2",
		building: "#e6d1ab",
		ink: "#6a5c46",
		halo: "rgba(244,235,217,.92)",
		river: "#7d9189",
		contour: "#8c6b45",
		high: ["#a38057", 2500, 0.35],
		shade: 0.9,
		night: 1,
		sky: "#fff0d8",
		tree: "#fff0c8",
		line: {
			ne_river: "#b9c8c1",
			border: "#a4685a",
			path: "#dccaa9",
			minor_road: "#cfbd9a",
			rail: "#8f8a6a",
			major_road: "#93a8bd",
			highway: "#5f82a0",
			aerialway: "#8f8a6a",
		},
		edge: { major_road: "#768ca2", highway: "#476880" },
	},
};
/** v2 の古い名前も読む */
export const themeOf = (name: string | null | undefined): ThemeName | null =>
	name === "gsi" ? "topo" : name && Object.hasOwn(THEMES, name) ? (name as ThemeName) : null;

/** 表示の入り切り：地名（と国境・川の名前）・道路・鉄道・等高線・道路番号の標識・施設の名前・地形の名前（後の 2 つは、頁が setNames で足す字） */
export const LAYERS = ["place", "road", "rail", "contour", "shield", "facility", "landform"] as const;
export type LayerName = (typeof LAYERS)[number];
export type Shown = Record<LayerName, boolean>;
export const SHOWN: Shown = { place: true, road: true, rail: true, contour: false, shield: false, facility: false, landform: false };
/** URL の l=（出す物の並び）。無ければ標準。v2 の terrain は、等高線と地形の名前 */
export const parseLayers = (l: string | null): Shown =>
	l === null
		? { ...SHOWN }
		: (Object.fromEntries(
				LAYERS.map((k) => [
					k,
					l.split(/[,.\s]+/).some((w) => w === k || ((k === "contour" || k === "landform") && w === "terrain")),
				]),
			) as Shown);
/** 標準のままなら null */
export const layersToText = (s: Shown): string | null =>
	LAYERS.every((k) => s[k] === SHOWN[k]) ? null : LAYERS.filter((k) => s[k]).join(",");

const LAYER_OF: Record<string, LayerName> = {
	admin1: "place",
	maritime: "place",
	disputed: "place",
	border: "place",
	path: "road",
	minor_road: "road",
	major_road: "road",
	highway: "road",
	rail: "rail",
	aerialway: "rail",
};
/** 道の種類（ROADS の番号）ごとに、描くか */
export const roadShown = (s: Shown): boolean[] =>
	ROADS.map((r) => {
		const l = LAYER_OF[r.kinds[0]];
		return !l || s[l];
	});

export const rgb01 = (c: string): number[] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);
/** ROADS の番号と、縁か → 色（標準なら null） */
export function lineColor(t: Theme | null, i: number, edge: boolean): number[] | null {
	if (!t) return null;
	const k = ROADS[i].kinds[0];
	if (edge) return k in t.edge ? rgb01(t.edge[k as keyof Theme["edge"]]) : null;
	return rgb01(t.line[LAYER_OF[k] === "place" ? "border" : (k as keyof Theme["line"])]);
}
/** shaders.ts の Frame.skin（vec4 × 8） */
export function skinOf(t: Theme | null, contour: boolean): number[] {
	const c = (h: string): number[] => rgb01(h),
		[high, top, much] = t?.high ?? ["#000000", 1, 0],
		line = +contour;
	if (!t) return [0, 0, 0, 0, 0, 0, 0, line, 0, 0, 0, 1, ...c("#6b4d2e"), 1, 0, 0, 0, 0, 1, 1, 1, 0, 1, 1, 1, 0];
	return [
		...c(t.land),
		1,
		...c(t.water),
		line,
		...c(t.green),
		t.night,
		...c(t.contour),
		t.shade,
		...c(high),
		much / top,
		...c(t.sky),
		top,
		...c(t.tree),
		0,
	];
}
