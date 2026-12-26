// 径間の両端を鉄塔から引く（2026-12-25・Kenji の裁定「刻みを粗く＋径間は鉄塔から引く」＝束を 26.3 → 約 20 MB）。
// 束の径間（power 層の kind＝span・2 点の線・中点の N12 タイル）は n と voltage だけを持ち、両端の高さ h・腕の向き az・型 t・足元 gnd は
// 端の鉄塔（kind＝tower の点）が持つ。端の鉄塔は隣のタイルにあることがある＝この読み口（healpix-vt-src の足しの束）で隣のタイルも読み、
// 径間に ha/hb/aza/azb/ta/tb/ga/gb を書き足してから描き手（buildings.ts）へ渡す。端の鉄塔が見つからない径間は捨てる（宙に変な線を出さない）。
import { cellOf, xyfToLonLat, lonLatToNest } from "./healpix.ts";
import type { TileData, DecodedLayer, DecodedFeature } from "./tileformat.ts";

export const POWER_SPAN_LAYER = "power";
/** 端の点と鉄塔を同じと見る距離（m）：タイルごとの座標の刻み（N12・4096＝約 0.4 m）の違いを吸う */
export const SPAN_END_TOL_M = 1.5;

type LL = [number, number];
interface Tower { ll: LL; p: Record<string, unknown> }
const cell = { face: 0, ix: 0, iy: 0 };
function toLL(order: number, npix: number, extent: number, x: number, y: number): LL {
	const c = cellOf(order, npix, cell), n = 2 ** order, o = xyfToLonLat(c.face, (c.ix + x / extent) / n, (c.iy + y / extent) / n);
	return [o[0], o[1]];
}
const distM = (a: LL, b: LL): number => { let dx = a[0] - b[0]; if (dx > 180) dx -= 360; else if (dx < -180) dx += 360; return Math.hypot(dx * 111320 * Math.cos(a[1] * Math.PI / 180), (a[1] - b[1]) * 110950); };

/** 径間に端の属性が無い（＝鉄塔から引く束）か */
export function needsSpanEnds(d: TileData): boolean {
	const L = (d as Record<string, DecodedLayer | undefined>)[POWER_SPAN_LAYER];
	return !!L?.features?.some(f => f.props.kind === "span" && f.props.ha == null);
}
/** タイルの鉄塔の一覧（経緯度） */
export function towersOf(d: TileData | null, order: number, npix: number): Tower[] {
	const L = d && (d as Record<string, DecodedLayer | undefined>)[POWER_SPAN_LAYER];
	if (!L?.features) return [];
	const ext = L.extent || 4096, out: Tower[] = [];
	for (const f of L.features) if (f.props.kind === "tower" && f.props.h != null && f.geom) out.push({ ll: toLL(order, npix, ext, f.geom.coords[0], f.geom.coords[1]), p: f.props });
	return out;
}
/** 径間の端を鉄塔で埋める。tile＝隣のタイルを読む口（同じ束・同じ段）。返すのは書き換えた新しい TileData（元は触らない） */
export async function resolveSpanEnds(d: TileData, order: number, npix: number, tile: (order: number, npix: number) => Promise<TileData | null>): Promise<TileData> {
	const L = (d as Record<string, DecodedLayer>)[POWER_SPAN_LAYER], ext = L.extent || 4096;
	const byTile = new Map<number, Promise<Tower[]>>([[npix, Promise.resolve(towersOf(d, order, npix))]]);
	const towersAt = (np: number): Promise<Tower[]> => { let p = byTile.get(np); if (!p) byTile.set(np, p = tile(order, np).then(t => towersOf(t, order, np))); return p; };
	const find = async (ll: LL): Promise<Record<string, unknown> | null> => {
		const near = (ts: Tower[]) => { let best: Tower | null = null, bd = SPAN_END_TOL_M; for (const t of ts) { const dd = distM(t.ll, ll); if (dd <= bd) { bd = dd; best = t; } } return best?.p ?? null; };
		const own = near(await towersAt(npix)); if (own) return own;
		// 端の点が入るタイル（境のすぐ外は隣）。境の線の上の鉄塔は、丸めでどちらのタイルにも入り得る＝点のまわり SPAN_END_TOL_M の 4 点の分も見る（全国で 70 本の電線が片端を引けずに消えていた・2026-12-26）
		const dx = SPAN_END_TOL_M / (111320 * Math.cos(ll[1] * Math.PI / 180)), dy = SPAN_END_TOL_M / 110950, seen = new Set([npix]);
		for (const [u, v] of [[0, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
			const np = lonLatToNest(ll[0] + u * dx, ll[1] + v * dy, order); if (seen.has(np)) continue; seen.add(np);
			const hit = near(await towersAt(np)); if (hit) return hit;
		}
		return null;
	};
	const feats: DecodedFeature[] = [];
	for (const f of L.features) {
		if (f.props.kind !== "span" || f.props.ha != null) { feats.push(f); continue; }
		const c = f.geom?.coords; if (!c || c.length < 4) continue;
		const n = c.length / 2, [A, B] = await Promise.all([find(toLL(order, npix, ext, c[0], c[1])), find(toLL(order, npix, ext, c[(n - 1) * 2], c[(n - 1) * 2 + 1]))]);
		if (!A || !B) continue;   // 端が引けない＝描かない
		const p: Record<string, unknown> = { ...f.props, ha: A.h, hb: B.h, aza: A.az, azb: B.az, ta: A.t, tb: B.t };
		if (A.gnd != null && B.gnd != null) { p.ga = A.gnd; p.gb = B.gnd; }
		feats.push({ ...f, props: p });
	}
	return { ...d, [POWER_SPAN_LAYER]: { ...L, features: feats } } as TileData;
}
