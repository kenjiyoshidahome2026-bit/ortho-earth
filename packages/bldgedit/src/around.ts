// 升のまわりの升：辺で接する 4 つと、角で接する 8 つまで（面の角では、角の隣が 1 つ無い所がある）
import { hpxNeighbors } from "@ortho-earth/core/healpix";
import { tileFrame } from "./frame.ts";
import type { TileFrame } from "./frame.ts";

export interface Neighbour {
	npix: number; frame: TileFrame;
	/** 辺で接する（false＝角だけ） */
	edge: boolean;
	/** 真ん中の升から見た向き（北＝0・東＝90 の度） */
	azimuth: number;
}
const WIND = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];
export const windName = (azimuth: number): string => WIND[Math.round((azimuth % 360 + 360) % 360 / 45) % 8];

export function neighboursOf(f: TileFrame): Neighbour[] {
	const seen = new Set([f.npix]), out: Neighbour[] = [];
	// hpxNeighbors は、辺・角・辺・角…の順に並ぶ
	hpxNeighbors(f.order, f.npix).forEach((npix, i) => {
		if (npix < 0 || seen.has(npix)) return; seen.add(npix); const frame = tileFrame(f.order, npix), [e, n] = f.fromLonLat(frame.lon, frame.lat);
		out.push({ npix, frame, edge: i % 2 === 0, azimuth: (Math.atan2(e, n) * 180 / Math.PI + 360) % 360 });
	});
	return out;
}
