// 平面の地図：Norder 12 の升を重ね、押した升を返す。世界のどこでも（升は番地の式から作る＝一覧を持たない）
import { Map as MlMap, NavigationControl, ScaleControl } from "maplibre-gl";
import type { GeoJSONSource, MapMouseEvent } from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { hpxBoundary, hpxNeighbors, nestToLonLat, cellOf } from "@ortho-earth/core/healpix";
import { tileAt } from "@ortho-earth/bldgedit";

const GRID_ZOOM = 10.5, MAX_CELLS = 2500;
export interface TileMap { map: MlMap; setStatus(cover: Iterable<number>, edited: Iterable<number>): void; go(lon: number, lat: number, zoom?: number): void; resize(): void }

export function createTileMap(el: HTMLElement, order: number, on: { pick(npix: number): void; hover(npix: number | null): void; grid(shown: boolean): void }): TileMap {
	setWorkerUrl(workerUrl);
	const map = new MlMap({
		container: el, center: [139.75, 35.69], zoom: 11.6, maxZoom: 18, hash: "map", dragRotate: false, pitchWithRotate: false, attributionControl: { compact: false },
		style: { version: 8, sources: { osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors' } },
			layers: [{ id: "bg", type: "background", paint: { "background-color": "#e6eaee" } }, { id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -0.75, "raster-contrast": -0.1, "raster-brightness-min": 0.12 } }] },
	});
	map.touchZoomRotate.disableRotation(); map.addControl(new NavigationControl({ showCompass: false }), "top-right"); map.addControl(new ScaleControl({ maxWidth: 120 }), "bottom-left");
	let cover = new Set<number>(), edited = new Set<number>(), hover: number | null = null;

	/** 画面に掛かる升：真ん中から隣へ広げる */
	function cells(): number[] {
		const b = map.getBounds(), W = b.getWest(), E = b.getEast(), S = b.getSouth(), N = b.getNorth(), c = map.getCenter(), start = tileAt(order, c.lng, c.lat), seen = new Set([start]), out: number[] = [];
		for (let i = 0, q = [start]; i < q.length && out.length < MAX_CELLS; i++) {
			const ring = ringOf(q[i], c.lng), xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
			if (Math.max(...xs) < W || Math.min(...xs) > E || Math.max(...ys) < S || Math.min(...ys) > N) continue;
			out.push(q[i]); for (const n of hpxNeighbors(order, q[i])) if (n >= 0 && !seen.has(n)) { seen.add(n); q.push(n); }
		}
		return out;
	}
	/** 升の縁。経度は near の側へ寄せる（日付変更線・地図を何周もした所） */
	function ringOf(n: number, near: number): [number, number][] { return hpxBoundary(order, n, 2).map(([x, y]) => [x + 360 * Math.round((near - x) / 360), y]); }
	function draw(): void {
		const src = map.getSource<GeoJSONSource>("cells"); if (!src) return;
		const show = map.getZoom() >= GRID_ZOOM, near = map.getCenter().lng; on.grid(show);
		src.setData({ type: "FeatureCollection", features: show ? cells().map(n => { const r = ringOf(n, near); return { type: "Feature", id: n, properties: { n, s: edited.has(n) ? 2 : cover.has(n) ? 1 : 0 }, geometry: { type: "Polygon", coordinates: [[...r, r[0]]] } }; }) : [] });
	}
	function drawEdited(): void { map.getSource<GeoJSONSource>("edited")?.setData({ type: "FeatureCollection", features: [...edited].map(n => { const p = nestToLonLat(order, n); return { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [p[0], p[1]] } }; }) }); }
	map.on("load", () => {
		const empty = { type: "FeatureCollection" as const, features: [] };
		map.addSource("cells", { type: "geojson", data: empty }); map.addSource("edited", { type: "geojson", data: empty });
		map.addLayer({ id: "cell-fill", type: "fill", source: "cells", paint: { "fill-color": ["match", ["get", "s"], 2, "#1f9d63", 1, "#2f6fed", "#2f6fed"], "fill-opacity": ["case", ["boolean", ["feature-state", "hover"], false], 0.34, ["match", ["get", "s"], 2, 0.34, 1, 0.1, 0]] } });
		map.addLayer({ id: "cell-line", type: "line", source: "cells", paint: { "line-color": ["match", ["get", "s"], 2, "#12764a", "#2a4f96"], "line-width": ["interpolate", ["linear"], ["zoom"], 11, 0.6, 14, 1.6], "line-opacity": 0.75 } });
		map.addLayer({ id: "edited-dot", type: "circle", source: "edited", maxzoom: GRID_ZOOM, paint: { "circle-radius": 6, "circle-color": "#1f9d63", "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
		draw(); drawEdited();
	});
	map.on("moveend", draw);
	const setHover = (n: number | null): void => { if (n === hover) return; if (hover !== null) map.setFeatureState({ source: "cells", id: hover }, { hover: false }); hover = n; if (n !== null) map.setFeatureState({ source: "cells", id: n }, { hover: true }); map.getCanvas().style.cursor = n === null ? "" : "pointer"; on.hover(n); };
	const at = (e: MapMouseEvent): number | null => map.getZoom() >= GRID_ZOOM ? tileAt(order, e.lngLat.lng, e.lngLat.lat) : null;
	map.on("mousemove", e => setHover(at(e))); map.on("mouseout", () => setHover(null));
	map.on("click", e => { const n = at(e); if (n === null) map.easeTo({ center: e.lngLat, zoom: Math.max(12.5, map.getZoom() + 2) }); else on.pick(n); });
	return {
		map,
		setStatus(c, e) { cover = new Set(c); edited = new Set(e); draw(); drawEdited(); },
		go(lon, lat, zoom = 13) { map.jumpTo({ center: [lon, lat], zoom }); },
		resize() { map.resize(); },
	};
}
export function cellName(order: number, n: number): string { const c = cellOf(order, n); return `${c.face}/${c.ix}-${c.iy}`; }
