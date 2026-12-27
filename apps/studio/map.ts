// 平面の地図：升の枠を Norder 0 から重ね（寄るほど細かく）、Norder 12 で押した升を返す。世界のどこでも（升は番地の式から作る＝一覧を持たない）
//   組み立ては unmap-equaltiles（v3 の雛形）と同じ：EqualTiles の OSM ベクタタイル・エンジンは WebGPU だけ。引いた世界から升まで、同じ地球儀（OrthoEarth）で続けて寄れる。傾き・回転・起伏は無し（2026-12-27 Kenji）
import { hpxBoundary, hpxNeighbors, cellOf } from "@ortho-earth/core/healpix";
import { tileAt } from "@ortho-earth/bldgedit";
import { sourcesFrom, probeTiles, LAND_MAX_ORDER, LANDUSE_MAX_ORDER, TILES_ATTRIBUTION, DEM_ATTRIBUTION, buildingsAttribution } from "@ortho-earth/hpxmap/sources";
import { VIEWER_SEA, viewerStyle } from "@ortho-earth/hpxmap/viewer-look";
import { backdropStyle, setNameLang, COLORS, SEA, SEA_HYPSO_COLOR, HYPSO, HYPSO_COLOR, WORLD_SHADE, WORLD_REAL_ZOOM, OSM_MINZOOM, BUILDINGS_MINZOOM, MINOR_ORDER, MINOR_VIEW_ZOOM } from "@ortho-earth/hpxmap/style";

/** Norder 12 の升を出し、選べるようになる zoom（エンジンの z＝256 px の世界） */
const GRID_ZOOM = 11.5, MAX_CELLS = 3000, PICK_ZOOM = 13;
/** 引ける限り（球が小さくなり過ぎる手前）と、画面の外の升も全部描く段の上限 */
const ZOOM_MIN = 1.6, ALL_ORDER = 3;
/** R2 は手元の頁からの読み取りを CORS で断る＝手元のサーバーの中継（/r2/…・bldgedit/node/relay.mjs）で読む。公開版は R2 が読みを許す番地にある＝直に読む */
const R2 = "https://r2.equaltiles.org/", near = <T extends string | null>(u: T): T => (!__STUDIO_WEB__ && u?.startsWith(R2) ? new URL("/r2/" + u.slice(R2.length), location.origin).href : u) as T;
export const SRC = ((s: ReturnType<typeof sourcesFrom>) => ({ tiles: near(s.tiles), plus: near(s.plus), roadPatch: near(s.roadPatch), dem: near(s.dem), bld: near(s.bld), bldPatch: near(s.bldPatch) }))(sourcesFrom(location.href));
/** 3D の地面に敷く OSM の地図の束（地図と同じ物） */
export const MAP_TILES = { tiles: SRC.tiles, extra: [SRC.plus, SRC.roadPatch] };
/** 標高の束の置き場（3D の地面と建物の足元） */
export const DEM_URL: string | null = SRC.dem;
export interface TileMap { setStatus(cover: Iterable<number>, edited: Iterable<number>): void; go(lon: number, lat: number, zoom?: number): void; view(): { lon: number; lat: number; zoom: number } }
type Ring = [number, number][];

export async function createTileMap(el: HTMLElement, order: number, on: { pick(npix: number): void; hover(npix: number | null): void; grid(order: number): void; trouble(reason: string): void }): Promise<TileMap> {
	const { createGlobe } = await import("@ortho-earth/globe"), src = SRC, bld = src.bld;
	setNameLang("ja", null);
	const late = new Promise<null>(ok => setTimeout(ok, 2500, null)), note = (u: string | null): Promise<string | null> => u ? Promise.race([probeTiles(u).then(r => r.attribution ?? null), late]) : Promise.resolve(null);
	const [demAttr, bldAttr, patchAttr] = await Promise.all([note(src.dem), note(bld), note(src.bldPatch)]);
	// 基図の束が Norder 0 から在れば、引いた世界も OSM の陸と海で描く。Norder 4 からの束なら、z5.5 より下だけ EqualTiles の標高の絵で埋める
	const baseMin = await Promise.race([probeTiles(src.tiles).then(r => { if (!r.ok) on.trouble(r.reason ?? ""); return r.ok ? r.minOrder : null; }), late]), fromSpace = baseMin === 0;
	const extraUrl = [src.plus, src.roadPatch, bld, bld ? src.bldPatch : null].filter((u): u is string => !!u);
	const map = await createGlobe({
		target: el, view: location.hash || "#2.2/30/138", region: null, style: backdropStyle(fromSpace ? VIEWER_SEA : SEA), webgpuOnly: true, maxPitch: 0, zoomMax: 19, chips: false, mesh: false, lang: "ja",
		equalTiles: {
			url: src.tiles, elevation: true, ...(extraUrl.length ? { extraUrl } : {}), style: viewerStyle(),
			...(!fromSpace && src.dem ? { hypso: { url: src.dem, color: HYPSO_COLOR, land: COLORS.earth, sea: SEA, seaColor: SEA_HYPSO_COLOR, opacity: HYPSO, shade: WORLD_SHADE, real: { zoom: WORLD_REAL_ZOOM } } } : {}),
			underlay: [{ layers: ["earth"], maxOrder: LAND_MAX_ORDER }, { layers: ["landuse"], maxOrder: LANDUSE_MAX_ORDER }], buildingsMinZoom: BUILDINGS_MINZOOM, orderMinZoom: { [MINOR_ORDER]: MINOR_VIEW_ZOOM },
			attribution: [TILES_ATTRIBUTION, !fromSpace && src.dem ? demAttr ?? DEM_ATTRIBUTION : "", ...buildingsAttribution([bldAttr, patchAttr])].filter(Boolean).join(" · "),
		},
		...(fromSpace ? { coastline: false } : { worldBelow: OSM_MINZOOM, worldContent: { lang: "ja", minZoom: WORLD_REAL_ZOOM[0] } }),
		instruments: ["pos", "attr", "scale"], urlHash: true, persistView: false, night: false, terrain: false,   // 夜の面と起伏は出さない＝真上から見るだけ
	} as Parameters<typeof createGlobe>[0]);
	map.setZoomMin(ZOOM_MIN);
	map.setCameraUpdate(() => ({ pitch: 0, bearing: 0 }));   // 平面＝真上から・北が上
	let cover = new Set<number>(), edited = new Set<number>(), hover: number | null = null;

	const zoom = (): number => map.cam.zoom, centre = (): [number, number] => [map.cam.center[0], map.cam.center[1]];
	/** いまの枠の段。引いた世界＝Norder 0 から、升を選べる zoom で order に着くまで等間隔に細かくする */
	const gridOrder = (): number => zoom() >= GRID_ZOOM ? order : Math.max(0, Math.min(order - 1, Math.floor((zoom() - ZOOM_MIN) / (GRID_ZOOM - ZOOM_MIN) * order)));
	/** 升の縁。経度は near の側へ寄せ、点から点へつなぐ（日付変更線）。極は経度が決まらない＝前後の点の経度で 2 点に分ける */
	function ringOf(o: number, n: number, near: number): Ring {
		const raw = hpxBoundary(o, n, Math.max(2, 128 >> o)), pole = (p: [number, number]): boolean => Math.abs(p[1]) > 89.9999, from = raw.findIndex(p => !pole(p)), out: Ring = []; let last = near;
		const put = (x: number, y: number): void => { last = x + 360 * Math.round((last - x) / 360); out.push([last, y]); };
		for (let i = 0; i < raw.length; i++) { const p = raw[(from + i) % raw.length]; if (!pole(p)) put(p[0], p[1]); else { put(last, p[1]); put(raw[(from + i + 1) % raw.length][0], p[1]); } }
		return out;
	}
	/** 画面に掛かる升：真ん中から隣へ広げる。画面の真ん中を正面に見た平面で比べる＝極と日付変更線でも同じ式。粗い段は全部（回しても途切れない） */
	function cells(o: number): number[] {
		if (o <= ALL_ORDER) return Array.from({ length: 12 * 4 ** o }, (_, i) => i);
		const [c, lat] = centre(), D = Math.PI / 180, s0 = Math.sin(lat * D), c0 = Math.cos(lat * D);
		const face = (x: number, y: number): [number, number, number] => { const l = (x - c) * D, s = Math.sin(y * D), k = Math.cos(y * D); return [k * Math.sin(l), c0 * s - s0 * k * Math.cos(l), s0 * s + c0 * k * Math.cos(l)]; };
		const r = el.getBoundingClientRect(), corners = [[0, 0], [r.width, 0], [r.width, r.height], [0, r.height]].map(q => map.unproject(q as [number, number])).map(p => p ? face(p.lng, p.lat) : [1, 1, 0]);
		const X = Math.max(...corners.map(p => Math.abs(p[0]))) * 1.05, Y = Math.max(...corners.map(p => Math.abs(p[1]))) * 1.05, first = tileAt(o, c, lat), seen = new Set([first]), out: number[] = [];
		for (let i = 0, q = [first]; i < q.length && out.length < MAX_CELLS; i++) {
			const ps = hpxBoundary(o, q[i], 1).map(p => face(p[0], p[1])), xs = ps.map(p => p[0]), ys = ps.map(p => p[1]);
			if (Math.max(...xs) < -X || Math.min(...xs) > X || Math.max(...ys) < -Y || Math.min(...ys) > Y || ps.every(p => p[2] < 0)) continue;
			out.push(q[i]); for (const n of hpxNeighbors(o, q[i])) if (n >= 0 && !seen.has(n)) { seen.add(n); q.push(n); }
		}
		return out;
	}
	/** 選べる段だけ面（塗りと押す所）、粗い段は線だけ */
	const fc = (o: number, list: number[]): unknown => { const near = centre()[0]; return { type: "FeatureCollection", features: list.map(n => { const r = ringOf(o, n, near), ring = [...r, r[0]]; return { type: "Feature", id: n, properties: { s: o < order ? 0 : edited.has(n) ? 2 : cover.has(n) ? 1 : 0 }, geometry: o < order ? { type: "LineString", coordinates: ring } : { type: "Polygon", coordinates: [ring] } }; }) }; };
	const put = (id: string, o: number, list: number[]): void => { (map.getSource(id) as { setData(d: unknown): void } | undefined)?.setData(fc(o, list)); };
	let key = "";
	function draw(force = false): void {
		const o = gridOrder(); on.grid(o); const list = cells(o), k = o + ":" + list.join(); if (k === key && !force) return; key = k; put("cells", o, list);
	}
	const empty = { type: "FeatureCollection", features: [] };
	map.addSource("cells", { type: "geojson", data: empty as never }); map.addSource("cell-hover", { type: "geojson", data: empty as never });
	map.addLayer({ id: "cell-fill", type: "fill", source: "cells", paint: { "fill-color": ["match", ["get", "s"], 2, "#1f9d63", "#2f6fed"], "fill-opacity": ["match", ["get", "s"], 2, 0.34, 1, 0.12, 0] } });
	map.addLayer({ id: "cell-hover", type: "fill", source: "cell-hover", paint: { "fill-color": "#2f6fed", "fill-opacity": 0.3 } });
	map.addLayer({ id: "cell-line", type: "line", source: "cells", paint: { "line-color": ["match", ["get", "s"], 2, "#12764a", "#2a4f96"], "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 15, 1.6], "line-opacity": 0.75 } });

	const at = (e: MouseEvent): { n: number | null; ll: [number, number] } | null => { const r = el.getBoundingClientRect(), p = map.unproject([e.clientX - r.left, e.clientY - r.top]); return p && { n: zoom() >= GRID_ZOOM ? tileAt(order, p.lng, p.lat) : null, ll: [p.lng, p.lat] }; };
	const setHover = (n: number | null): void => { if (n === hover) return; hover = n; put("cell-hover", order, n === null ? [] : [n]); el.style.cursor = n === null ? "" : "pointer"; on.hover(n); };
	const canvas = (e: Event): boolean => e.target instanceof HTMLCanvasElement;
	el.addEventListener("pointermove", e => { if (canvas(e) && e.buttons === 0) setHover(at(e)?.n ?? null); }); el.addEventListener("pointerleave", () => setHover(null));
	map.on("click", e => {
		if (!e?.lngLat) return; const [lng, lat] = e.lngLat; if (zoom() >= GRID_ZOOM) on.pick(tileAt(order, lng, lat)); else void map.flyTo(lng, lat, Math.max(PICK_ZOOM, zoom() + 2));
	});

	map.on("settle", () => draw());
	draw(true);
	return {
		setStatus(c, e) { cover = new Set(c); edited = new Set(e); draw(true); },
		go(lon, lat, z = PICK_ZOOM) { map.jumpTo({ center: [lon, lat], zoom: z }); draw(); },
		view: () => { const [lon, lat] = centre(); return { lon, lat, zoom: zoom() }; },
	};
}
export function cellName(order: number, n: number): string { const c = cellOf(order, n); return `${c.face}/${c.ix}-${c.iy}`; }
