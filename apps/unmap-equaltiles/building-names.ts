// 大きなビルの名前（2026-12-28・Kenji「大きなビルはビル名、高さも入れましょう」）。形の束には混ぜず、別の小さな JSON に持つ（名前は OSM と Wikidata＝ODbL 1.0）。
// 高いビルを初めて押した時に 1 度だけ取る。1 件＝足形の中に入る点（分かれた立体は複数）と、名前の表。押した棟の形に点が入れば、その名前
import { getLang } from "@ortho-earth/globe/i18n.js";
import type { NameLang } from "./style.ts";

export const BUILDING_NAMES_URL = "https://r2.equaltiles.org/GIS/hpx/building-names/tokyo.json";
/** これより低い棟は名前の表を見ない（表は 60 m 以上のビルと 50 m 以上の煙突） */
const NAMED_MIN_M = 45;
/** p＝点 [経度, 緯度]…・name＝現地の名前・names＝言語 → 名前・kind＝建物でない物の種類（煙突。名前が無くてもよい） */
export interface NamedBuilding { p: [number, number][]; name?: string; names?: Record<string, string>; kind?: string }
/** local＝現地の名前（name）の言語・credit＝名前の出典の文（札の正式な出典に足す） */
export interface BuildingNames { local?: string; credit?: string; buildings: NamedBuilding[] }
type Geom = { type: string; coordinates: unknown } | null | undefined;

const inRings = (x: number, y: number, rings: number[][][]): boolean => {
	let inside = false;
	for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) inside = !inside;
	return inside;
};
/** 棟の形（Polygon／MultiPolygon＝立体は三角形の集まり）に点が入る名前 */
export function findBuildingName(g: Geom, t: BuildingNames): NamedBuilding | null {
	const polys = (g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : []) as number[][][][];
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const p of polys) for (const [x, y] of p[0] ?? []) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
	for (const b of t.buildings) for (const [x, y] of b.p) if (x >= x0 && x <= x1 && y >= y0 && y <= y1 && polys.some(p => inRings(x, y, p))) return b;
	return null;
}
/** 出す名前：その言語 → 英語 → 現地（現地の言語の人には現地の名前が先）。機械では訳さない */
export function buildingLabel(b: NamedBuilding, lang: NameLang, ui: string, local?: string): string | null {
	return (lang === "local" ? b.name : b.names?.[ui] ?? (ui === local ? b.name : b.names?.en) ?? b.name) ?? null;
}

let table: Promise<BuildingNames | null> | null = null;
const load = (): Promise<BuildingNames | null> => table ??= fetch(BUILDING_NAMES_URL, { cache: "no-cache" }).then(async r => {
	if (!r.ok) return null;
	const b = new Uint8Array(await r.arrayBuffer());   // R2 の置き場は gzip のまま返すことがある＝頭の 1f 8b を見てほどく
	const j = JSON.parse(b[0] === 0x1f && b[1] === 0x8b ? await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("gzip"))).text() : new TextDecoder().decode(b)) as BuildingNames;
	return Array.isArray(j?.buildings) ? j : null;
}).catch(() => null);

/** 押した棟の名前・種類と出典。表が無い・低い棟・表に無い棟は null */
export async function nameOfBuilding(f: { properties?: Record<string, unknown> | null; geometry?: unknown }, lang: NameLang): Promise<{ name: string | null; kind?: string; credit: string } | null> {
	if (!(Number(f.properties?.height) >= NAMED_MIN_M)) return null;
	const t = await load(), b = t && findBuildingName(f.geometry as Geom, t);
	return b ? { name: buildingLabel(b, lang, getLang(), t.local), kind: b.kind, credit: t.credit ?? "" } : null;
}
