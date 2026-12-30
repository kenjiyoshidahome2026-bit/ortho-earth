// GeoPBF の面を頁で使う：どの面の中かを調べ、縁を引き、塗るための形にする。
import { inside } from "../data/bake.ts";
import type { FocusShape } from "../data/focus.ts";
import { readGeoPBF } from "../src/geopbf.ts";
import type { Shape } from "../src/geopbf.ts";
import { gunzip } from "../src/mercator.ts";

export interface Area {
	props: Record<string, unknown>;
	box: [number, number, number, number];
	shape: FocusShape & { coordinates: number[][][][] };
	has(lon: number, lat: number): boolean;
}
const pairs = (r: Float64Array): number[][] => {
	const out = Array.from({ length: r.length / 2 }, (_, i) => [r[2 * i], r[2 * i + 1]]);
	return [...out, out[0]];
};
export function area({ parts, outer = [0], props }: Shape): Area {
	const rings = parts.map(pairs),
		box: Area["box"] = [180, 90, -180, -90];
	for (const [x, y] of rings.flat()) {
		box[0] = Math.min(box[0], x);
		box[1] = Math.min(box[1], y);
		box[2] = Math.max(box[2], x);
		box[3] = Math.max(box[3], y);
	}
	const coordinates = outer.map((a, i) => rings.slice(a, outer[i + 1])),
		tests = coordinates.map(inside);
	return {
		props,
		box,
		shape: { type: "MultiPolygon", coordinates },
		has: (x, y) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3] && tests.some((f) => f(x, y)),
	};
}
/** GeoPBF（gzip でもよい）の面を全部読む */
export const areasOf = async (url: string): Promise<Area[]> => {
	const r = await fetch(url, { credentials: "omit" });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return readGeoPBF(await gunzip(new Uint8Array(await r.arrayBuffer())))
		.filter((s) => s.type === 2)
		.map(area);
};
