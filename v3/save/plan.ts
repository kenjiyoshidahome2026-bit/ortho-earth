// 保存する範囲と、そこに要るタイルの番地。画面も通信も使わない。
import { nestToLonLat } from "equaltiles";
import { metersPerPixel } from "../src/camera.ts";
import { TEX, hasPhoto } from "../src/ground.ts";
import { D2R, clamp, wrapLon } from "../src/math.ts";

/** 範囲の中心と、中心から端まで（度） */
export interface Box {
	lon: number;
	lat: number;
	dx: number;
	dy: number;
}
/** 今の画面の範囲：中心の真上から、北を上に見た時の画面の大きさ（傾けていても、地平線までは入れない） */
export function boxOf(v: { lon: number; lat: number; zoom: number }, w: number, h: number): Box {
	const m = metersPerPixel(v.zoom) / 2,
		dy = Math.min(90, (h * m) / 111320),
		dx = Math.min(180, (w * m) / 111320 / Math.max(0.02, Math.cos(v.lat * D2R)));
	return { lon: v.lon, lat: v.lat, dx, dy };
}
/** 範囲の幅と高さ（km） */
export const sizeOf = (b: Box): [number, number] => [b.dx * 222.64 * Math.cos(b.lat * D2R), b.dy * 222.64];

/** 段 order で範囲に掛かるタイル。縁の 1 枚は余分に入る（標高は隣のタイルも見る）。max 枚を超えたら null */
export function cells(b: Box, order: number, max = Infinity): number[] | null {
	const rad = (k: number) => (0.9 * Math.sqrt((4 * Math.PI) / 12)) / 2 ** k; // 中心から角まで（実際より少し大きい）
	const near = (k: number, id: number): boolean => {
		const at = nestToLonLat(k, id),
			lon = at[0],
			lat = at[1],
			east = clamp(wrapLon(lon - b.lon), -b.dx, b.dx) + b.lon,
			north = clamp(lat, Math.max(-90, b.lat - b.dy), Math.min(90, b.lat + b.dy));
		const s = Math.sin(((lat - north) * D2R) / 2),
			t = Math.sin(((lon - east) * D2R) / 2),
			d = 2 * Math.asin(Math.min(1, Math.sqrt(s * s + Math.cos(lat * D2R) * Math.cos(north * D2R) * t * t)));
		return d <= rad(k);
	};
	let at = Array.from({ length: 12 }, (_, i) => i).filter((i) => near(0, i));
	for (let k = 1; k <= order; k++) {
		at = at.flatMap((p) => [0, 1, 2, 3].map((i) => p * 4 + i)).filter((i) => near(k, i));
		if (at.length > max) return null;
	}
	return at;
}
/** 段 12（地図と建物の一番細かい段・1 枚は約 1.6 km 角）で、1 度に保存できる枚数 */
export const LIMIT = 3000;
export const fits = (b: Box): boolean => cells(b, 12, LIMIT) !== null;

export type Kind = "map" | "coast" | "dem" | "places" | "buildings" | "power" | "satellite";
/** 範囲の外でも、地球が抜けないように置く粗い段（ここまで全部） */
const WORLD: Record<Kind, number> = { map: 2, coast: -1, dem: 3, places: -1, buildings: -1, power: -1, satellite: 2 };
/** 1 つの束から要るタイル [段, 番地]。orders＝束が持つ段・width＝衛星の絵の 1 辺 */
export function wanted(kind: Kind, orders: number[], b: Box, dpr: number, width = 256): [number, number][] {
	const all = (k: number): [number, number][] => Array.from({ length: 12 * 4 ** k }, (_, i) => [k, i]),
		out: [number, number][] = [];
	const top = orders.at(-1) ?? -1,
		seen = new Set<string>(),
		put = (t: [number, number][]) => {
			for (const c of t) {
				const key = c.join("/");
				if (!seen.has(key)) {
					seen.add(key);
					out.push(c);
				}
			}
		};
	for (const k of orders) if (k <= WORLD[kind]) put(all(k));
	if (kind !== "satellite") {
		for (const k of orders) if (k > WORLD[kind]) put(cells(b, k)!.map((i) => [k, i]));
		return out;
	}
	// 衛星の絵は、地面の 1 枚に細かい段の子を並べて使う＝地面の 1 枚ごとに子をそろえる（data.ts の photo と同じ決まり）
	for (let o = 0; hasPhoto(o, dpr); o++) {
		const d = Math.min(top, o + Math.max(0, Math.round(Math.log2(TEX / width)))) - o;
		put(
			cells(b, o)!.flatMap((i): [number, number][] =>
				d <= 0 ? [[o + d, Math.floor(i / 4 ** -d)]] : Array.from({ length: 4 ** d }, (_, j) => [o + d, i * 4 ** d + j]),
			),
		);
	}
	return out;
}
/** バイトを読める形に */
export const human = (n: number): string =>
	n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : n >= 1e7 ? Math.round(n / 1e6) + " MB" : (n / 1e6).toFixed(1) + " MB";
