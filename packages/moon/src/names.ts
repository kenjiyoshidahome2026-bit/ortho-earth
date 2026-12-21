// 月の地名（2026-12-21）＝/solar/ と同じ置き場・同じ形（正本 packages/world/sky/moon.json＝IAU 採択の主な地名 2,023・USGS GPN）。
// sky/moon_nomenclature.geopbf（英語＝IAU 名）＋ sky/moon_nomenclature.i18n/<lang>.json（{ GPN id: 名前 }・26 言語・欠けは英語へ落とす）。
// 出す順と大きさの閾値は /solar/ の drawMoonNames に揃える：海・大洋・湖・入江・沼＝最優先・斜体（画面で 16px から）／着陸地点＝橙／
// 細長い地形（谷・尾根・断崖・クレーター列）＝70px から／他（クレーター等）＝36px から。ティコ（GPN 6163）だけは全体表示から・衝突で譲らない（Kenji「ティコだけは優先順位を上げて」）
import { geopbf } from "geopbf";
import { gunzip, isGzip } from "geopbf/gzip";

export const MOON_SKY_DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/sky/";
export const MOON_R_KM = 1737.4;
/** 格上げする地名（IAU GPN の番号＝どの言語でも同じ） */
export const TYCHO_ID = 6163;
const SEAS = new Set(["ME", "OC", "LC", "SI", "PA"]), SITES = new Set(["ST", "PL"]), LINES = new Set(["RI", "DO", "VA", "CA", "RU"]);
const skyGet = (url: string) => fetch(url).catch(() => fetch(url, { cache: "force-cache" }));

export interface MoonNameProps { id: number; label: string; name: string; code: string; /** 0＝海など・1＝着陸地点・2＝他・3＝格上げ */ rank: number; /** この z から出す */ mz: number; sort: number }
export interface MoonNamesOptions { /** 置き場（moon_nomenclature.geopbf と .i18n/ の親）。既定＝ortho-data */ base?: string; /** 格上げする GPN の番号（既定＝ティコだけ） */ promote?: number[] }

/** 月の地名の FeatureCollection（label＝その言語・無ければ IAU 名） */
export async function moonNames(lang: string, o: MoonNamesOptions = {}): Promise<{ type: "FeatureCollection"; features: { type: "Feature"; geometry: unknown; properties: MoonNameProps }[] }> {
	const base = (o.base ?? MOON_SKY_DATA).replace(/\/?$/, "/"), promote = new Set(o.promote ?? [TYCHO_ID]);
	const [pbf, pack] = await Promise.all([
		skyGet(base + "moon_nomenclature.geopbf").then(async r => {
			if (!r.ok) throw new Error(`moon_nomenclature: HTTP ${r.status}`);
			const b = await r.blob();
			return geopbf(await (await isGzip(b) ? await gunzip(b) : b).arrayBuffer(), { name: "moon_nomenclature", gint: false });
		}),
		lang === "en" ? null : skyGet(`${base}moon_nomenclature.i18n/${lang}.json`).then(r => r.ok ? r.json() : null).catch(() => null),
	]);
	const L: Record<string, string> = (pack as { names?: Record<string, string> } | null)?.names || {};
	// 画面での直径 dPx＝d/(2πR)×256×2^z（z の定義＝WORLD_PX 256 の正射スケール）→ 閾値 thr を越える z＝mz
	const mz = (d: number, thr: number) => Math.max(0, Math.log2(thr * 2 * Math.PI * MOON_R_KM / (Math.max(d, 0.1) * 256)));
	const feats = ((pbf as unknown as { geojson: { features: { properties: { id: number; name: string; code: string; diameter: number }; geometry: unknown }[] } }).geojson.features).map(f => {
		const p = f.properties, up = promote.has(+p.id);
		const rank = up ? 3 : SEAS.has(p.code) ? 0 : SITES.has(p.code) ? 1 : 2;
		const z = rank === 3 ? 0 : rank === 0 ? mz(p.diameter, 16) : rank === 1 ? 3.5 : mz(p.diameter, LINES.has(p.code) ? 70 : 36);
		return { type: "Feature" as const, geometry: f.geometry, properties: { id: p.id, label: L[p.id] || p.name, name: p.name, code: p.code, rank, mz: Math.round(z * 100) / 100, sort: up ? -1e9 : rank * 1e5 - p.diameter } };
	});
	return { type: "FeatureCollection", features: feats };
}

/** 地名の symbol 層（MapLibre の形）。source＝moonNames の geojson を足した source の id。格上げ→海→着陸地点→他の順（sort が小さいほど先に置く＝譲らない） */
export function moonNameLayers(source: string, prefix = "moon-names"): Record<string, unknown>[] {
	const shown = [">=", ["zoom"], ["get", "mz"]];
	const layout = { "text-field": ["get", "label"], "symbol-sort-key": ["get", "sort"], "text-allow-overlap": false }, paint = { "text-halo-color": "rgba(0,0,0,0.85)", "text-halo-width": 1.5 };
	const L = (id: string, filter: unknown, lay: Record<string, unknown>, color: string) => ({ id: `${prefix}-${id}`, type: "symbol", source, filter, layout: { ...layout, ...lay }, paint: { ...paint, "text-color": color } });
	return [
		L("tycho", ["==", ["get", "rank"], 3], { "text-size": 12.5, "text-anchor": "bottom", "text-offset": [0, -0.2] }, "rgba(255,255,255,0.98)"),
		L("seas", ["all", ["==", ["get", "rank"], 0], shown], { "text-size": 13, "text-font": ["Noto Sans Italic"], "text-letter-spacing": 0.05 }, "rgba(235,240,250,0.92)"),
		L("sites", ["all", ["==", ["get", "rank"], 1], shown], { "text-size": 11.5, "text-anchor": "bottom", "text-offset": [0, -0.4] }, "rgba(255,214,140,0.95)"),
		L("other", ["all", ["==", ["get", "rank"], 2], shown], { "text-size": 11 }, "rgba(215,222,235,0.85)"),
	];
}
