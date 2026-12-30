// H3 の升。計算は h3-js。形は cells.ts の他の升と同じ（encode・ring・res）。解像度の選び方は V2（@ortho-earth/h3）と同じ。
import { cellToBoundary, getResolution, isValidCell, latLngToCell } from "h3-js";
import type { CellKind } from "./cells.ts";

/** 六角の平均の辺の長さ（m） */
const EDGE = [
	1281256.011, 483056.8391, 182512.9565, 68979.22179, 26071.75968, 9854.09099, 3724.532667, 1406.475763, 531.41401, 200.786148, 75.863783,
	28.663897, 10.830188, 4.09201, 1.5461, 0.584169,
];
export const h3: CellKind & { zoom(zoom: number): number } = {
	encode: (lon, lat, res) => latLngToCell(lat, lon, typeof res === "number" ? res : 7),
	ring(id) {
		if (!isValidCell(id)) throw new Error(`"${id}" is not an H3 cell`);
		const r = cellToBoundary(id, true) as number[][],
			x = r.map((p) => p[0]);
		if (Math.max(...x) - Math.min(...x) > 180) for (const p of r) if (p[0] < 0) p[0] += 360;
		return r;
	},
	res: (id) => getResolution(id),
	/** 辺が約 40 px になる解像度（256 px の世界の zoom） */
	zoom(zoom) {
		const want = (40 * 2 * Math.PI * 6378137) / 256 / 2 ** zoom;
		return EDGE.reduce((best, e, i) => (Math.abs(Math.log(e / want)) < Math.abs(Math.log(EDGE[best] / want)) ? i : best), 0);
	},
};
