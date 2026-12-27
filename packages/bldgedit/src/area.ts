// 広い範囲をまとめて LoD2 にする時の決まり：範囲の中の升を近い順に並べ、直す棟だけを選び、組めた形を採るかどうかを決める。
// すでに LoD2 の棟は触らない（2026-12-26 Kenji）。
import { tileFrame, tileAt, metresPerDegree } from "./frame.ts";
import { classifyMesh } from "./lod.ts";
import { centre, inParts, partsOn } from "./attach.ts";
import { outlineOf, ringArea, zRange } from "./mesh.ts";
import type { EditMesh } from "./mesh.ts";
import type { TileBuilding, TileModel } from "./tile.ts";

export type LonLat = [number, number];
export const inPolygon = (r: readonly LonLat[], x: number, y: number): boolean => inParts([[r as LonLat[]]], x, y);

export interface AreaCell { npix: number; lon: number; lat: number; /** 起点から升の中心まで（m） */ distance: number }
/** 範囲（経緯度の輪）に掛かる升を、from に近い順に並べる */
export function cellsIn(ring: readonly LonLat[], order: number, from: LonLat): AreaCell[] {
	const lons = ring.map(p => p[0]), lats = ring.map(p => p[1]), x0 = Math.min(...lons), x1 = Math.max(...lons), y0 = Math.min(...lats), y1 = Math.max(...lats), [mx, my] = metresPerDegree(from[1]);
	const step = 6.4e6 / 2 ** order / 40, ids = new Set<number>();   // 升の一辺の 40 分の 1 ほど
	for (let y = y0; y <= y1; y += step / my) for (let x = x0; x <= x1; x += step / mx) if (inPolygon(ring, x, y)) ids.add(tileAt(order, x, y));
	for (let i = 0; i < ring.length; i++) {   // 縁だけが掛かる升も落とさない
		const a = ring[i], b = ring[(i + 1) % ring.length], n = Math.ceil(Math.hypot((b[0] - a[0]) * mx, (b[1] - a[1]) * my) / step) + 1; for (let k = 0; k <= n; k++) ids.add(tileAt(order, a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n));
	}
	return [...ids].map(npix => { const f = tileFrame(order, npix); return { npix, lon: f.lon, lat: f.lat, distance: Math.hypot((f.lon - from[0]) * mx, (f.lat - from[1]) * my) }; }).sort((a, b) => a.distance - b.distance || a.npix - b.npix);
}

/** target＝直す・lod2＝すでに LoD2・stepped＝箱だが屋上の部品が載っている（元データが部品を分けた LoD2）・covered＝LoD2 の立体と重なる足形や箱（組み直すと二重になる）・part＝浮いた部品・outside＝範囲の外 */
export type PickState = "target" | "lod2" | "stepped" | "covered" | "part" | "outside";
/** 升の棟ごとの扱い。ring を渡すと、中心が範囲の外の棟を外す */
export function pickBuildings(model: Pick<TileModel, "frame" | "buildings">, ring?: readonly LonLat[]): Map<string, PickState> {
	const bs = model.buildings, parts = bs.filter(b => b.info.raised && b.info.lod > 0), low = bs.filter(b => b.info.lod < 2 && !b.info.raised), lod2 = bs.filter(b => b.info.lod >= 2 && !b.info.raised), covered = new Set<TileBuilding>();
	for (const b of lod2) for (const f of partsOn(b.mesh, low)) covered.add(f);
	for (const b of low) if (!covered.has(b) && partsOn(b.mesh, lod2).length) covered.add(b);   // LoD2 の塔が立つ低い箱
	const state = (b: TileBuilding): PickState => {
		if (ring) { const [e, n] = centre(b.mesh); if (!inPolygon(ring, ...model.frame.toLonLat(e, n))) return "outside"; }
		if (b.info.raised) return "part"; if (b.info.lod >= 2) return "lod2"; if (covered.has(b)) return "covered";
		return b.info.lod === 1 && partsOn(b.mesh, parts).length ? "stepped" : "target";
	};
	return new Map(bs.map(b => [b.id, state(b)]));
}

/** 直す棟を一辺 size m の区画に分ける（点群を一度に読む量を抑える）。升の中心に近い区画から */
export function blocksOf<T extends { mesh: EditMesh }>(bs: readonly T[], size = 300): T[][] {
	const by = new Map<string, { d: number; list: T[] }>();
	for (const b of bs) { const [e, n] = centre(b.mesh), i = Math.floor(e / size), j = Math.floor(n / size), k = `${i},${j}`; let g = by.get(k); if (!g) by.set(k, g = { d: Math.hypot(i + 0.5, j + 0.5), list: [] }); g.list.push(b); }
	return [...by.values()].sort((a, b) => a.d - b.d).map(g => g.list);
}

const areaOf = (m: EditMesh): number => outlineOf(m).reduce((s, rs) => s + rs.reduce((q, r) => q + ringArea(r), 0), 0);
/** lod2＝屋根に形がある・flat＝平らな屋根（高さは点群の実測）・same＝元の箱と変わらない＝元のまま・review＝人が見てから */
export interface Judged { state: "lod2" | "flat" | "same" | "review"; why?: string }
/** 点群から組んだ形を採るか。広さや高さが元と大きく違う棟は、建て替えや組み間違いの疑いがあるので人に回す */
export function judge(before: TileBuilding, after: EditMesh): Judged {
	const h1 = zRange(after)[1], a0 = areaOf(before.mesh), a1 = areaOf(after), r = a0 > 0 ? a1 / a0 : 1;
	if (r < 0.7 || r > 1.3) return { state: "review", why: `広さが元の ${Math.round(r * 100)}%` };
	if (h1 > 400) return { state: "review", why: `高さ ${Math.round(h1)} m` };
	const h0 = before.info.lod === 0 ? before.props.height : zRange(before.mesh)[1];   // 高さの属性が無い足形は比べない
	if (typeof h0 === "number" && Math.abs(h1 - h0) > Math.max(8, h0 * 0.5)) return { state: "review", why: `高さが ${Math.round(h0)} m から ${Math.round(h1)} m` };
	if (classifyMesh(after).lod >= 2) return { state: "lod2" };
	return { state: before.info.lod === 0 ? "flat" : "same" };
}

/** 点群の控えを残す範囲（西・南・東・北）：まだ済んでいない升の外接の枠 */
export function cellBounds(order: number, npix: number): [number, number, number, number] {
	const f = tileFrame(order, npix), c = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => f.toLonLat(...f.toLocal(x, y)));
	return [Math.min(...c.map(p => p[0])), Math.min(...c.map(p => p[1])), Math.max(...c.map(p => p[0])), Math.max(...c.map(p => p[1]))];
}

/** 範囲の定義（areas/*.json）。rings＝離れた輪がいくつもある範囲（島や飛び地）。from＝近い順に並べる起点 */
export interface Area { name: string; from: LonLat; fromName?: string; ring?: LonLat[]; rings?: LonLat[][] }
export function areaCells(a: Area, order: number): AreaCell[] {
	const by = new Map<number, AreaCell>(); for (const r of a.rings ?? (a.ring ? [a.ring] : [])) for (const c of cellsIn(r, order, a.from)) by.set(c.npix, c);
	return [...by.values()].sort((x, y) => x.distance - y.distance || x.npix - y.npix);
}
