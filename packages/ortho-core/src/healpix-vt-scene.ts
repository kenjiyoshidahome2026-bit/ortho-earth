// HEALPix のベクタタイル数枚を「結合済みの scene」にする（docs/design/healpix.md §6 の 3 段目＝決め打ちの数枚を地球に置く・2026-11-27）。
// 読み口（healpix-vt-src）→ 枠の合わせ（hpxToTileFrame）→ 組み立て（buildHpxTilePayload）→ 結合（mergeTiles）を 1 本にしただけ。
// タイル選び（視野・段の切り替え）は無い＝真ん中の 1 枚とその隣（最大 9 枚）を、頼まれた段で一度だけ取る。globe の ?hpxvt= がこれを呼び、"user" の枠へ流す。
import { lonLatToNest, hpxNeighbors, type HpxTile } from "./healpix.ts";
import { createHpxVtSource, type HpxVtSource } from "./healpix-vt-src.ts";
import { hpxToTileFrame, healpixGrid } from "./tilegrid.ts";
import { buildHpxTilePayload, type TilePayload } from "./tilepayload.ts";
import { mergeTiles, type MergedScene } from "./scene.ts";
import { SMALL_BUILDING } from "./bldheight.ts";
import type { Style } from "./build.ts";
import type { DecodedTile } from "./tileformat.ts";

// 線の太さは段で変える（2026-11-29）：どの段も同じ太さだと、粗い段（Norder 6＝style の z9）で都心が主要道の線で塗りつぶされる（本番の実測）。
//   style の z＝Norder＋3。粗い段は細く・細かい段で今までの太さに近づく（普通の基図と同じ考え方）。
const zw = (...stops: [number, number][]): unknown => ["interpolate", ["linear"], ["zoom"], ...stops.flat()];
/** 焼いた層（bake-healpix-osm.mjs：water・roads・buildings）に合わせた、確かめ用の地味な style。色は下地（地形の色）の上で見分けが付く程度 */
export const HPX_OSM_TRIAL_STYLE: Style = { layers: [
	{ id: "hpx-water", type: "fill", "source-layer": "water", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#7fb2e5" } },
	{ id: "hpx-waterway", type: "line", "source-layer": "water", filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": "#7fb2e5", "line-width": zw([10, 0.7], [12, 1.1], [15, 1.8]) } },
	{ id: "hpx-buildings", type: "fill", "source-layer": "buildings", paint: { "fill-color": "#c9b8a6" } },
	{ id: "hpx-roads-minor", type: "line", "source-layer": "roads", filter: ["!", ["in", ["get", "kind"], ["literal", ["highway", "major_road", "rail"]]]], paint: { "line-color": "#ffffff", "line-width": zw([13, 0.7], [14, 1.0], [15, 1.5]) } },
	{ id: "hpx-roads-major", type: "line", "source-layer": "roads", filter: ["==", ["get", "kind"], "major_road"], paint: { "line-color": "#ffd24d", "line-width": zw([9, 0.5], [11, 1.0], [13, 1.8], [15, 3.0]) } },
	{ id: "hpx-roads-highway", type: "line", "source-layer": "roads", filter: ["==", ["get", "kind"], "highway"], paint: { "line-color": "#e8743b", "line-width": zw([7, 0.8], [10, 1.4], [13, 2.6], [15, 4.0]) } },
	{ id: "hpx-rail", type: "line", "source-layer": "roads", filter: ["==", ["get", "kind"], "rail"], paint: { "line-color": "#555555", "line-width": zw([9, 0.5], [12, 1.0], [15, 1.6]) } },
] };

/** 試しの style の水（水面の塗り・水路の線）の色だけを替えた写し。基図の海の色に合わせるのに使う（2026-11-29・本人「川と海の色を同じにしましょう」）。
 *  OSM の川の多角形は河口の先の海の上まで直線で閉じてある事がある（荒川＝若洲の南端まで）＝海と違う色だと、その閉じ線が三角に見える */
export function hpxOsmTrialStyle(opts: { water?: string | null; only?: boolean } = {}): Style {
	const w = opts.water;
	let st: Style = HPX_OSM_TRIAL_STYLE;
	if (w) st = { ...st, layers: st.layers.map(L => L.id === "hpx-water" ? { ...L, paint: { ...L.paint, "fill-color": hpxWaterLineColor(w, HPX_WATER_FILL_T) } } : L.id === "hpx-waterway" ? { ...L, paint: { ...L.paint, "line-color": hpxWaterLineColor(w) } } : L) };
	// only＝下地は白に近い陸だけ＝白い細道が溶けて住宅地の道の網が消える（2026-11-29 本番）→ 細道は薄い灰にする（基図の上に重ねる無印は白のまま）
	if (opts.only) st = { ...st, layers: [...st.layers.map(L => L.id === "hpx-roads-minor" ? { ...L, paint: { ...L.paint, "line-color": HPX_ONLY_MINOR } } : L), ...hpxNameLayers(w ? hpxWaterLineColor(w, 0.8) : "#3f6fa8")], schema: HPX_ONLY_SCHEMA };
	return st;
}
/** ?hpxvt=only（基図を隠して HEALPix だけで描く・2026-11-29 本人裁定）で足す物：建物の押し出しの申告と、線に沿う名前。
 *  焼いた建物は属性を持たない（bake-healpix-osm.mjs）＝高さは一律（基図の GSI も実の高さは使っていない＝既定 10 m で立つ）。建物は最も細かい段（Norder 12＝style の z15）にだけある */
export const HPX_ONLY_MINOR = "#cfcfcf";
export const HPX_ONLY_SCHEMA = { buildings: { layer: "buildings", defaultHeight: 10, ...SMALL_BUILDING, heightKey: "height", minHeightKey: "min_height", groundKey: "ground" } };
/** 線に沿う名前（道・鉄道・川）。名前は焼きで Norder 9〜10（style の z12〜13）から持つ。字の大きさ・縁取りは基図の注記に近い地味な物 */
function hpxNameLayers(waterText: string): Style["layers"] {
	const halo = { "text-halo-color": "#ffffff", "text-halo-width": 1.5 };
	// 縦に近い線（南北の道）の和文は縦書き＝いつも上から下へ（横書きのまま寝かせると、道の僅かな傾きで読む向きが上向き・下向きに混ざった・2026-12-02）。ラテンだけの名前は横書きのまま
	const WM = ["horizontal", "vertical"];
	return [
		{ id: "hpx-waterway-name", type: "symbol", "source-layer": "water", minzoom: 13, filter: ["all", ["==", ["geometry-type"], "LineString"], ["has", "name"]], layout: { "text-field": ["get", "name"], "symbol-placement": "line", "text-writing-mode": WM, "text-size": 12, "symbol-spacing": 300 }, paint: { "text-color": waterText, ...halo } },
		{ id: "hpx-rail-name", type: "symbol", "source-layer": "roads", minzoom: 14, filter: ["all", ["==", ["get", "kind"], "rail"], ["has", "name"]], layout: { "text-field": ["get", "name"], "symbol-placement": "line", "text-writing-mode": WM, "text-size": 11, "symbol-spacing": 350 }, paint: { "text-color": "#444444", ...halo } },
		{ id: "hpx-road-name", type: "symbol", "source-layer": "roads", minzoom: 13, filter: ["all", ["in", ["get", "kind"], ["literal", ["highway", "major_road"]]], ["has", "name"]], layout: { "text-field": ["get", "name"], "symbol-placement": "line", "text-writing-mode": WM, "text-size": 12, "symbol-spacing": 300 }, paint: { "text-color": "#333333", ...halo } },
		{ id: "hpx-minor-name", type: "symbol", "source-layer": "roads", minzoom: 15, filter: ["all", ["==", ["get", "kind"], "minor_road"], ["has", "name"]], layout: { "text-field": ["get", "name"], "symbol-placement": "line", "text-writing-mode": WM, "text-size": 11, "symbol-spacing": 300 }, paint: { "text-color": "#555555", ...halo } },
	] as Style["layers"];
}
/** 水面の塗りを海の色から青へ寄せる割合（2026-11-29・本人がカードで「線も面も少し濃くする」）。海と全く同じ色（0）だと濠・湖・川が陸に溶ける（陸 #f6f6f5 に対して #e2e6ea）。
 *  寄せるほど内陸の水は読みやすいが、河口の閉じ線（荒川）がその分だけ見えてくる＝ごく薄く出る程度に留める */
export const HPX_WATER_FILL_T = 0.12;
/** 水路の線の色＝水面（＝海）の色を元の水の青へ 45% 寄せた色（2026-11-29）。面を海と同じ色にすると、陸の上の川筋の線まで淡くて追えなくなる（本番の z9〜z13）。
 *  線は河口の閉じ線と関係が無い＝濃くしても三角は出ない。#rrggbb でない色（式・名前）はそのまま返す */
export function hpxWaterLineColor(water: string, t = 0.45): string {
	const m = /^#([0-9a-f]{6})$/i.exec(water);
	if (!m) return water;
	const a = parseInt(m[1], 16), b = 0x5f8fc4, ch = (sh: number) => Math.round(((a >> sh) & 255) * (1 - t) + ((b >> sh) & 255) * t);
	return "#" + ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, "0");
}
/** 基図の style から「海・水面の塗り」の色を拾う（最初に見つかった、色が文字列の fill 層）。GSI＝source-layer "WA"・Protomaps／OpenMapTiles＝"water"／"ocean"。無ければ null */
export function baseWaterColor(style: Style | null | undefined): string | null {
	for (const L of style?.layers ?? []) {
		if (L.type !== "fill" || !["WA", "water", "ocean"].includes(L["source-layer"] as string)) continue;
		const c = L.paint?.["fill-color"];
		if (typeof c === "string") return c;
	}
	return null;
}

export interface HpxVtSceneOptions {
	apiUrl?: string; source?: HpxVtSource;
	/** 段（Norder）。範囲の外は目録の最小・最大に寄せる */
	order: number;
	/** 真ん中のタイルを決める点 */
	lon: number; lat: number;
	/** 真ん中だけ（false）か、隣の 8 枚も（true・既定） */
	neighbors?: boolean;
	style?: Style;
	/** op の li に足す値（globe の利用者の層の帯＝vtops.USER_LI0）。層の順は style の並びのまま */
	li0?: number;
	signal?: AbortSignal | null;
}
export interface HpxVtSceneResult { scene: MergedScene; order: number; tiles: HpxTile[]; found: number; payloads: Map<number, TilePayload> }

/** 真ん中のタイルと隣を取って組み、1 つの scene に結合する。1 枚も無ければ scene.layers は空 */
export async function loadHpxVtScene({ apiUrl, source, order, lon, lat, neighbors = true, style = HPX_OSM_TRIAL_STYLE, li0 = 0, signal = null }: HpxVtSceneOptions): Promise<HpxVtSceneResult> {
	const src = source ?? createHpxVtSource({ apiUrl: apiUrl! }), idx = await src.index();
	const k = Math.max(idx.minOrder, Math.min(idx.maxOrder, Math.round(order))), home = lonLatToNest(lon, lat, k);
	const npixs = [...new Set([home, ...(neighbors ? hpxNeighbors(k, home).filter(n => n >= 0) : [])])];
	const payloads = new Map<number, TilePayload>();
	await Promise.all(npixs.map(async npix => {
		const data = await src.tile(k, npix, signal);
		if ((data as { __empty?: true }).__empty) return;
		const p = buildHpxTilePayload(hpxToTileFrame(data as DecodedTile), { order: k, npix }, style);
		if (li0) for (const op of p.dl.ops) op.li += li0;
		payloads.set(npix, p);
	}));
	// 結合の鍵は "z/x/y" の形で読まれる（子孫に覆われるタイルの線を伏せる判定）＝同じ z・別々の x にして、どれも「覆われない」にする
	const z = healpixGrid.styleZoom({ order: k, npix: home }), list = npixs.filter(n => payloads.has(n));
	const order_ = list.map((npix, i) => ({ key: `${z}/${i}/0`, origin: payloads.get(npix)!.origin, bld: "no" as const })), byKey = new Map(list.map((npix, i) => [`${z}/${i}/0`, payloads.get(npix)!]));
	const center = healpixGrid.center({ order: k, npix: home });
	const scene = mergeTiles(order_, key => { const p = byKey.get(key); return p ? { ops: p.dl.ops, buildings: null } : null; }, { origin: center });
	return { scene, order: k, tiles: npixs.map(npix => ({ order: k, npix })), found: list.length, payloads };
}
/** scene の配列の下の ArrayBuffer（worker へ transfer する分） */
export function hpxSceneBuffers(s: MergedScene): ArrayBuffer[] {
	const b = new Set<ArrayBuffer>();
	for (const L of s.layers) for (const v of Object.values(L)) if (ArrayBuffer.isView(v)) b.add(v.buffer as ArrayBuffer);
	if (s.buildings) for (const v of [s.buildings.pos, s.buildings.shade, s.buildings.anchor]) b.add(v.buffer as ArrayBuffer);   // 建物（?hpxvt=only）
	return [...b];
}
