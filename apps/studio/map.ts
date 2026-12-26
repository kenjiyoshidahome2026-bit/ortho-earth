// 平面の地図：Norder 12 の升を重ね、押した升を返す。世界のどこでも（升は番地の式から作る＝一覧を持たない）
//   組み立ては unmap-equaltiles（v3 の雛形）と同じ：基図も標高も EqualTiles・エンジンは WebGPU だけ。引いた世界から升まで、同じ地球儀（OrthoEarth）で続けて寄れる（2026-12-27 Kenji）
import { hpxBoundary, hpxNeighbors, cellOf, nestToLonLat } from "@ortho-earth/core/healpix";
import { tileAt } from "@ortho-earth/bldgedit";
import { sourcesFrom, equalTilesTerrain, probeTiles, LAND_MAX_ORDER, LANDUSE_MAX_ORDER, TILES_ATTRIBUTION, DEM_ATTRIBUTION, buildingsAttribution } from "@ortho-earth/hpxmap/sources";
import { backdropStyle, equalTilesStyle, setNameLang, COLORS, SEA, SEA_HYPSO_COLOR, HYPSO, HYPSO_COLOR, WORLD_SHADE, WORLD_REAL_ZOOM, OSM_MINZOOM, BUILDINGS_MINZOOM, MINOR_ORDER, MINOR_VIEW_ZOOM } from "@ortho-earth/hpxmap/style";

/** 升を出し始める zoom（エンジンの z＝256 px の世界） */
const GRID_ZOOM = 11.5, MAX_CELLS = 2500, PICK_ZOOM = 13;
/** 標高の束の置き場（地図の起伏と、3D の地面・建物の足元が同じ物を読む） */
export const DEM_URL: string | null = sourcesFrom(location.href).dem;
export interface TileMap { setStatus(cover: Iterable<number>, edited: Iterable<number>): void; go(lon: number, lat: number, zoom?: number): void; view(): { lon: number; lat: number; zoom: number } }
type Ring = [number, number][];

export async function createTileMap(el: HTMLElement, order: number, on: { pick(npix: number): void; hover(npix: number | null): void; grid(shown: boolean): void }): Promise<TileMap> {
	const { createGlobe } = await import("@ortho-earth/globe"), src = sourcesFrom(location.href), bld = src.bld;
	setNameLang("ja", null);
	const late = new Promise<null>(ok => setTimeout(ok, 2500, null)), note = (u: string | null): Promise<string | null> => u ? Promise.race([probeTiles(u).then(r => r.attribution ?? null), late]) : Promise.resolve(null);
	const [demAttr, bldAttr, patchAttr] = await Promise.all([note(src.dem), note(bld), note(src.bldPatch)]);
	const extraUrl = [src.plus, src.roadPatch, bld, bld ? src.bldPatch : null].filter((u): u is string => !!u);
	const map = await createGlobe({
		target: el, view: location.hash || "#2.2/30/138", region: null, style: backdropStyle(), webgpuOnly: true, maxPitch: 0, zoomMax: 19, chips: false, mesh: false, lang: "ja",
		equalTiles: {
			url: src.tiles, elevation: true, ...(extraUrl.length ? { extraUrl } : {}), style: equalTilesStyle("local"),
			...(src.dem ? { hypso: { url: src.dem, color: HYPSO_COLOR, land: COLORS.earth, sea: SEA, seaColor: SEA_HYPSO_COLOR, opacity: HYPSO, shade: WORLD_SHADE, real: { zoom: WORLD_REAL_ZOOM } } } : {}),
			underlay: [{ layers: ["earth"], maxOrder: LAND_MAX_ORDER }, { layers: ["landuse"], maxOrder: LANDUSE_MAX_ORDER }], buildingsMinZoom: BUILDINGS_MINZOOM, orderMinZoom: { [MINOR_ORDER]: MINOR_VIEW_ZOOM },
			attribution: [TILES_ATTRIBUTION, ...buildingsAttribution([bldAttr, patchAttr])].filter(Boolean).join(" · "),
		},
		...(src.dem ? { terrain: equalTilesTerrain(src.dem, demAttr ?? DEM_ATTRIBUTION) } : {}),
		worldBelow: OSM_MINZOOM, worldContent: { lang: "ja", minZoom: WORLD_REAL_ZOOM[0] }, instruments: ["pos", "attr", "scale"], urlHash: true, persistView: false, night: false,   // 升を選ぶ地図＝夜の側も明るいまま
	} as Parameters<typeof createGlobe>[0]);
	map.setZoomMin(1.6);   // 球が小さくなり過ぎる手前で止める
	map.setCameraUpdate(() => ({ pitch: 0, bearing: 0 }));   // 平面＝真上から・北が上
	let cover = new Set<number>(), edited = new Set<number>(), hover: number | null = null;

	/** 升の縁。経度は near の側へ寄せる（日付変更線） */
	const ringOf = (n: number, near: number): Ring => hpxBoundary(order, n, 2).map(([x, y]) => [x + 360 * Math.round((near - x) / 360), y]);
	const zoom = (): number => map.cam.zoom, centre = (): [number, number] => [map.cam.center[0], map.cam.center[1]];
	/** 画面に掛かる升：真ん中から隣へ広げる */
	function cells(): number[] {
		const b = map.getBounds(); if (!b) return []; const [c, lat] = centre(), span = (x: number): number => c + ((x - c + 540) % 360 - 180);
		const W = span(b[0]), E = span(b[2]), S = b[1], N = b[3], first = tileAt(order, c, lat), seen = new Set([first]), out: number[] = [];
		for (let i = 0, q = [first]; i < q.length && out.length < MAX_CELLS; i++) {
			const ring = ringOf(q[i], c), xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
			if (Math.max(...xs) < W || Math.min(...xs) > E || Math.max(...ys) < S || Math.min(...ys) > N) continue;
			out.push(q[i]); for (const n of hpxNeighbors(order, q[i])) if (n >= 0 && !seen.has(n)) { seen.add(n); q.push(n); }
		}
		return out;
	}
	const fc = (list: number[]): unknown => { const near = centre()[0]; return { type: "FeatureCollection", features: list.map(n => { const r = ringOf(n, near); return { type: "Feature", id: n, properties: { s: edited.has(n) ? 2 : cover.has(n) ? 1 : 0 }, geometry: { type: "Polygon", coordinates: [[...r, r[0]]] } }; }) }; };
	const put = (id: string, list: number[]): void => { (map.getSource(id) as { setData(d: unknown): void } | undefined)?.setData(fc(list)); };
	/** 引いた時：直した升と差し替えのある升を点で見せる */
	const dots = (list: number[]): void => { (map.getSource("cell-dots") as { setData(d: unknown): void } | undefined)?.setData({ type: "FeatureCollection", features: list.sort((a, b) => +edited.has(a) - +edited.has(b)).map(n => { const p = nestToLonLat(order, n); return { type: "Feature", properties: { s: edited.has(n) ? 2 : 1 }, geometry: { type: "Point", coordinates: [p[0], p[1]] } }; }) }); };
	let key = "", shown = false;
	function draw(force = false): void {
		const show = zoom() >= GRID_ZOOM; on.grid(show); if (show) dots([]); else if (force || shown) dots([...new Set([...cover, ...edited])]); shown = show; const list = show ? cells() : [], k = list.join(); if (k === key && !force) return; key = k; put("cells", list);
	}
	const empty = { type: "FeatureCollection", features: [] };
	map.addSource("cells", { type: "geojson", data: empty as never }); map.addSource("cell-hover", { type: "geojson", data: empty as never });
	map.addSource("cell-dots", { type: "geojson", data: empty as never });
	map.addLayer({ id: "cell-dots", type: "circle", source: "cell-dots", paint: { "circle-radius": ["match", ["get", "s"], 2, 6, 2.5], "circle-color": ["match", ["get", "s"], 2, "#1f9d63", "#2f6fed"], "circle-opacity": 0.85, "circle-stroke-width": ["match", ["get", "s"], 2, 2, 0], "circle-stroke-color": "#ffffff" } });
	map.addLayer({ id: "cell-fill", type: "fill", source: "cells", paint: { "fill-color": ["match", ["get", "s"], 2, "#1f9d63", "#2f6fed"], "fill-opacity": ["match", ["get", "s"], 2, 0.34, 1, 0.12, 0] } });
	map.addLayer({ id: "cell-hover", type: "fill", source: "cell-hover", paint: { "fill-color": "#2f6fed", "fill-opacity": 0.3 } });
	map.addLayer({ id: "cell-line", type: "line", source: "cells", paint: { "line-color": ["match", ["get", "s"], 2, "#12764a", "#2a4f96"], "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.6, 15, 1.6], "line-opacity": 0.75 } });

	const at = (e: MouseEvent): { n: number | null; ll: [number, number] } | null => { const r = el.getBoundingClientRect(), p = map.unproject([e.clientX - r.left, e.clientY - r.top]); return p && { n: zoom() >= GRID_ZOOM ? tileAt(order, p.lng, p.lat) : null, ll: [p.lng, p.lat] }; };
	const setHover = (n: number | null): void => { if (n === hover) return; hover = n; put("cell-hover", n === null ? [] : [n]); el.style.cursor = n === null ? "" : "pointer"; on.hover(n); };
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
