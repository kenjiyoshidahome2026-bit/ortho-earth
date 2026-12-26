// EqualTiles の 1 升ぶんの OSM の地図を、升の枠にちょうど合う 1 枚の絵に描く（3D の地面に敷く・2026-12-27 Kenji「どこか分かります」）
//   絵の座標＝升の中の座標そのもの：左下が (0, 0)、右上が (1, 1)。字は「東・南」の向きの物差し（m）で描く＝菱形の升でも地面の上で歪まない
//   描く順と色は EqualTiles のビューア（equaltiles.org/viewer・MIT）に合わせた
import { createHpxVtSource, combineHpxVtSources } from "@ortho-earth/core/healpix-vt-flow";
import { cellOf, hpxParent } from "@ortho-earth/core/healpix";
import { VIEWER, VIEWER_SEA, VIEWER_LAND } from "./viewer-look.ts";

type Src = ReturnType<typeof createHpxVtSource>;
type Tile = Awaited<ReturnType<Src["tile"]>>;
interface Feature { type?: string; props: Record<string, unknown>; geom: { coords: ArrayLike<number>; ends: ArrayLike<number> } | null }
interface Layer { extent: number; features: Feature[] }
/** 升の座標（0〜1）へ直した層 */
interface Part { layer: Layer; at(x: number, y: number): [number, number] }
export interface CellFrame { order: number; npix: number; /** 東・北 m → 升の座標 */ toTile(e: number, n: number): [number, number]; toLocal(x: number, y: number): [number, number] }
export interface CellMap { canvas: HTMLCanvasElement; /** 升の真ん中に一番近い地名（無ければ null） */ place: string | null }
export interface CellMapOptions { /** 絵の一辺（px） */ size?: number; /** 基図の束と、足しの束（地名・土地利用・道の直し）の置き場 */ tiles: string; extra?: (string | null | undefined)[] }

const sources = new Map<string, Src>();
const sourceOf = (o: CellMapOptions): Src => {
	const extra = (o.extra ?? []).filter((u): u is string => !!u), key = [o.tiles, ...extra].join("|"); let s = sources.get(key);
	if (!s) { const main = createHpxVtSource({ baseUrl: o.tiles }); s = extra.length ? combineHpxVtSources(main, extra.map(baseUrl => createHpxVtSource({ baseUrl })), e => console.warn("[cellmap] 足しの束", e)) as Src : main; sources.set(key, s); }
	return s;
};
const layerOf = (t: Tile, name: string): Layer | null => { const l = (t as Record<string, unknown>)[name] as Layer | undefined; return l?.features?.length ? l : null; };

/** その層を持つ、一番細かい段のタイル（升そのもの → 祖先） */
async function finest(tileAt: (up: number) => Promise<Tile>, f: CellFrame, name: string, maxUp: number): Promise<Part | null> {
	for (let up = 0; up <= Math.min(maxUp, f.order); up++) {
		const layer = layerOf(await tileAt(up), name); if (!layer) continue;
		const n = 2 ** up, c = cellOf(f.order, f.npix), ox = c.ix % n, oy = c.iy % n, k = n / layer.extent; return { layer, at: (x, y) => [x * k - ox, y * k - oy] };
	}
	return null;
}

/** 道と川の太さ（m）。縁は両側に少し足す */
const ROAD: Record<string, [width: number, color: string, casing: string | null]> = {
	highway: [13, VIEWER.highway, VIEWER.highwayCasing], major_road: [10, VIEWER.major, VIEWER.majorCasing], minor_road: [5.5, "#ffffff", "#c8c2b8"], path: [1.8, VIEWER.path, null], rail: [2.6, VIEWER.rail, null],
};
const RANK = ["path", "minor_road", "major_road", "highway", "rail"];
const WATERWAY: Record<string, number> = { river: 10, canal: 6 };
/** 地名の字の大きさ（m）。大きい順に置く */
const PLACE: Record<string, number> = { city: 62, town: 54, village: 46, suburb: 46, station: 34, quarter: 36, hamlet: 32, neighbourhood: 30 };
const nameOf = (p: Record<string, unknown>): string => String(p["name:ja"] ?? p.name ?? "").trim();

/** 升の OSM の地図。基図のタイルが 1 枚も無ければ null */
export async function drawCellMap(f: CellFrame, o: CellMapOptions): Promise<CellMap | null> {
	const src = sourceOf(o), S = o.size ?? 4096, memo = new Map<number, Promise<Tile>>();
	const tileAt = (up: number): Promise<Tile> => { let p = memo.get(up); if (!p) { let n = f.npix; for (let i = 0; i < up; i++) n = hpxParent(n); memo.set(up, p = src.tile(f.order - up, n)); } return p; };
	// 陸と土地利用は粗い段にだけある。水と道は升の段に無ければ、2 段まで上の物で代える（段飛ばしの束）
	const [earth, landuse, water, roads, places] = await Promise.all([finest(tileAt, f, "earth", f.order), finest(tileAt, f, "landuse", 4), finest(tileAt, f, "water", 2), finest(tileAt, f, "roads", 2), finest(tileAt, f, "places", 6)]);
	if (!earth && !water && !roads) return null;

	const canvas = document.createElement("canvas"); canvas.width = canvas.height = S; const g = canvas.getContext("2d")!;
	const o0 = f.toTile(0, 0), ee = f.toTile(1, 0), nn = f.toTile(0, 1), ex = ee[0] - o0[0], ey = ee[1] - o0[1], nx = nn[0] - o0[0], ny = nn[1] - o0[1], pxPerM = S * Math.sqrt(Math.abs(ex * ny - ey * nx));
	const px = (p: [number, number]): [number, number] => [p[0] * S, (1 - p[1]) * S];
	const trace = (part: Part, ft: Feature, close: boolean): boolean => {
		if (!ft.geom) return false; const { coords, ends } = ft.geom; let s = 0; g.beginPath();
		for (let r = 0; r < ends.length; r++) { for (let i = s; i < ends[r]; i += 2) { const [x, y] = px(part.at(coords[i], coords[i + 1])); if (i === s) g.moveTo(x, y); else g.lineTo(x, y); } if (close) g.closePath(); s = ends[r]; }
		return true;
	};
	const fill = (part: Part | null, color: (ft: Feature) => string): void => { if (part) for (const ft of part.layer.features) if (ft.type === "Polygon" && trace(part, ft, true)) { g.fillStyle = color(ft); g.fill("evenodd"); } };
	const kind = (ft: Feature): string => String(ft.props.kind ?? "");
	const stroke = (color: string, metres: number, dash: number[] = []): void => { g.strokeStyle = color; g.lineWidth = Math.max(1, metres * pxPerM); g.setLineDash(dash.map(d => d * pxPerM)); g.stroke(); };

	g.fillStyle = earth ? VIEWER_SEA : VIEWER_LAND; g.fillRect(0, 0, S, S); g.lineJoin = "round"; g.lineCap = "round";
	fill(earth, () => VIEWER_LAND);
	fill(landuse, ft => ({ park: VIEWER.park, forest: VIEWER.forest } as Record<string, string>)[kind(ft)] ?? VIEWER.grass);
	if (water) for (const ft of water.layer.features) if (ft.type === "LineString" && !ft.props.is_tunnel && trace(water, ft, false)) stroke(VIEWER_SEA, WATERWAY[kind(ft)] ?? 2.5);
	fill(water, () => VIEWER_SEA);
	const lines = roads ? roads.layer.features.filter(ft => ft.type === "LineString" && ROAD[kind(ft)]).sort((a, b) => RANK.indexOf(kind(a)) - RANK.indexOf(kind(b))) : [];
	g.lineCap = "butt"; g.globalAlpha = 0.35; for (const ft of lines) if (ft.props.is_tunnel && trace(roads!, ft, false)) stroke(ROAD[kind(ft)][1], ROAD[kind(ft)][0] * 0.7, [12, 8]); g.globalAlpha = 1; g.lineCap = "round";
	const open = lines.filter(ft => !ft.props.is_tunnel);
	for (const ft of open) { const [w, , c] = ROAD[kind(ft)]; if (c && trace(roads!, ft, false)) stroke(c, w + 2); }
	for (const ft of open) { const [w, c] = ROAD[kind(ft)]; if (trace(roads!, ft, false)) stroke(c, w); if (kind(ft) === "rail" && trace(roads!, ft, false)) { g.lineCap = "butt"; stroke("#ffffff", 1.4, [9, 9]); g.lineCap = "round"; } }
	g.setLineDash([]);

	// 字：場所の取り合いは、地面の m の円で見る。升の外へはみ出す字は置かない
	const taken: [number, number, number, number][] = [], used = new Map<string, [number, number][]>();
	const put = (text: string, x: number, y: number, size: number, angle: number, color: string, gap: number): boolean => {
		const [e, n] = f.toLocal(x, y); if (used.get(text)?.some(q => Math.hypot(q[0] - e, q[1] - n) < gap)) return false;
		g.font = `600 ${size}px "Hiragino Sans", "Noto Sans JP", sans-serif`; const w = g.measureText(text).width / 2 + size * 0.3, c = Math.cos(angle), s = Math.sin(angle), hw = Math.abs(c) * w + Math.abs(s) * size * 0.6, hh = Math.abs(s) * w + Math.abs(c) * size * 0.6;
		if (taken.some(t => Math.abs(t[0] - e) < t[2] + hw && Math.abs(t[1] - n) < t[3] + hh)) return false;
		for (const k of [-w, w]) { const q = f.toTile(e + c * k, n + s * k); if (q[0] < 0.004 || q[1] < 0.004 || q[0] > 0.996 || q[1] > 0.996) return false; }
		const [cx, cy] = px([x, y]);
		// (右, 下) の 1 m が絵の何 px か＝字の向き angle（東から反時計回り）だけ回した東と南
		const rx = c * ex + s * nx, ry = c * ey + s * ny, dx = s * ex - c * nx, dy = s * ey - c * ny; g.setTransform(rx * S, -ry * S, dx * S, -dy * S, cx, cy);
		g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round"; g.strokeStyle = "rgba(255,255,255,0.92)"; g.lineWidth = size * 0.24; g.strokeText(text, 0, 0); g.fillStyle = color; g.fillText(text, 0, 0); g.setTransform(1, 0, 0, 1, 0, 0);
		taken.push([e, n, hw, hh]); used.set(text, [...(used.get(text) ?? []), [e, n]]); return true;
	};
	let place: string | null = null, best = Infinity;
	if (places) {
		const pts = places.layer.features.flatMap(ft => { const name = nameOf(ft.props), size = PLACE[kind(ft)]; if (!name || !size || !ft.geom?.coords.length) return []; const [x, y] = places.at(ft.geom.coords[0], ft.geom.coords[1]); return [{ name, size, x, y, station: kind(ft) === "station" }]; });
		for (const p of pts) if (!p.station) { const d = Math.hypot(...f.toLocal(p.x, p.y)); if (d < best && d < 3000) { best = d; place = p.name; } }
		for (const p of pts.filter(p => p.x > 0 && p.y > 0 && p.x < 1 && p.y < 1).sort((a, b) => b.size - a.size)) put(p.name, p.x, p.y, p.size, 0, p.station ? "#2f4b8f" : "#3b3a40", 600);
	}
	if (roads) {
		const named = open.filter(ft => nameOf(ft.props) && ft.geom && kind(ft) !== "path").map(ft => { const { coords, ends } = ft.geom!; let at: [number, number, number, number] | null = null, len = 0, s = 0;
			for (let r = 0; r < ends.length; r++) { for (let i = s; i + 3 < ends[r]; i += 2) { const a = f.toLocal(...roads.at(coords[i], coords[i + 1])), b = f.toLocal(...roads.at(coords[i + 2], coords[i + 3])), m = roads.at((coords[i] + coords[i + 2]) / 2, (coords[i + 1] + coords[i + 3]) / 2), l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > len && m[0] > 0 && m[1] > 0 && m[0] < 1 && m[1] < 1) { len = l; at = [m[0], m[1], b[0] - a[0], b[1] - a[1]]; } } s = ends[r]; }
			return { ft, at, len }; }).filter(r => r.at).sort((a, b) => RANK.indexOf(kind(b.ft)) - RANK.indexOf(kind(a.ft)) || b.len - a.len);
		for (const { ft, at } of named) { let a = Math.atan2(at![3], at![2]); if (a > Math.PI / 2) a -= Math.PI; if (a <= -Math.PI / 2) a += Math.PI; put(nameOf(ft.props), at![0], at![1], kind(ft) === "minor_road" ? 11 : 20, a, "#4a4850", 420); }
	}
	return { canvas, place };
}
