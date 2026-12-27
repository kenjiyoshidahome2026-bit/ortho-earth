// EqualTiles のビューア（equaltiles.org/viewer・equaltiles リポジトリ site/viewer/sources.js・MIT）の OSM の地図の色（2026-12-27 Kenji）
import { COLORS, equalTilesStyle, type NameLang } from "./style.ts";

export const VIEWER_SEA = "#a9cbe0", VIEWER_LAND = "#f3f0e8";
export const VIEWER = { park: "#cde8b5", forest: "#b5d69a", grass: "#d6ebbd", highway: "#e8925a", highwayCasing: "#b8683c", major: "#f6d58a", majorCasing: "#c9a25a", path: "#b9a68e", rail: "#8a8a8a" };
const SWAP: Record<string, string> = {
	[COLORS.earth]: VIEWER_LAND, [COLORS.water]: VIEWER_SEA, "#9dbbd0": VIEWER_SEA, [COLORS.park]: VIEWER.park, [COLORS.forest]: VIEWER.forest, [COLORS.grass]: VIEWER.grass,
	[COLORS.highway]: VIEWER.highway, [COLORS.casingHighway]: VIEWER.highwayCasing, [COLORS.major]: VIEWER.major, [COLORS.casing]: VIEWER.majorCasing, [COLORS.path]: VIEWER.path, [COLORS.rail]: VIEWER.rail,
};
/** equalTilesStyle の色だけをビューアの色に替えた物 */
export const viewerStyle = (names: NameLang = "local"): ReturnType<typeof equalTilesStyle> => JSON.parse(JSON.stringify(equalTilesStyle(names)), (_, v) => typeof v === "string" ? SWAP[v] ?? v : v);
