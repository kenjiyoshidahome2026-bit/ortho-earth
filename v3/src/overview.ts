// 引いた時の重ねるデータ（worker の中）：地物が升をどれだけ覆うかの集計（`geopbf equalsplit` の overview.geopbf）を、色の濃さで描く。
import { cellOf, lonLatToNest, nestOf } from "equaltiles";
import type { Shape } from "./geopbf.ts";

/** 色 1 つ分の升。at[段]＝升 → 覆う割合 0〜1（粗い段は、要る時に平均して作る） */
export interface Cells {
	rgb: [number, number, number];
	at: (Map<number, number> | undefined)[];
}
/** 絵 1 枚の 1 辺に並べる升の数（2 の何乗か） */
const ACROSS = 6;
/** これだけ覆えば、いちばん濃い・その濃さ */
const FULL = 0.25,
	DARK = 0.9;

/** 集計の地物（升の中心の点の集まり）→ 升。color＝属性から色を決める（null＝描かない）。返す順＝描く順 */
export function readCells(
	shapes: Shape[],
	order: number,
	color: (props: Shape["props"]) => { rank: number; rgb: Cells["rgb"] } | null,
): Cells[] {
	const by = new Map<string, Cells & { rank: number }>();
	for (const s of shapes) {
		const c = color(s.props),
			share = Number(s.props.share);
		if (!c || !(share > 0)) continue;
		const k = c.rank + ":" + c.rgb;
		let l = by.get(k);
		if (!l) {
			by.set(k, (l = { ...c, at: [] }));
			l.at[order] = new Map();
		}
		const m = l.at[order]!;
		for (const p of s.parts)
			for (let i = 0; i < p.length; i += 2) {
				const id = lonLatToNest(p[i], p[i + 1], order);
				m.set(id, Math.min(1, (m.get(id) ?? 0) + share));
			}
	}
	return [...by.values()].sort((a, b) => a.rank - b.rank);
}
/** 段 o の升 */
export function cellsAt(c: Cells, o: number): Map<number, number> {
	const got = c.at[o];
	if (got) return got;
	const m = new Map<number, number>();
	for (const [id, v] of cellsAt(c, o + 1)) {
		const up = Math.floor(id / 4);
		m.set(up, (m.get(up) ?? 0) + v / 4);
	}
	return (c.at[o] = m);
}
/** 割合 → 濃さ。まばらな所も見えて、多い所との差も付く曲がり方（全国の土砂災害で決めた） */
export const shade = (share: number): number => DARK * Math.min(1, share / FULL) ** 0.8;

/** タイル 1 枚を描く。描く物が無ければ false。finest＝集計の一番細かい段 */
export function paintCells(
	g: OffscreenCanvasRenderingContext2D,
	list: Cells[],
	finest: number,
	order: number,
	npix: number,
	size: number,
): boolean {
	const o = Math.min(finest, order + ACROSS);
	if (o < order) return false;
	const n = 2 ** (o - order),
		side = 2 ** o,
		c = cellOf(order, npix),
		w = n + 2,
		px = new Uint8ClampedArray(w * w * 4),
		maps = list.map((l) => cellsAt(l, o));
	let any = false;
	const clip = (v: number) => Math.min(side - 1, Math.max(0, v));
	// 周りに 1 升ずつ余分に塗る＝引き伸ばしても隣のタイルとつながる
	for (let r = 0; r < w; r++)
		for (let k = 0; k < w; k++) {
			const id = nestOf(o, c.face, clip(c.ix * n + k - 1), clip(c.iy * n + r - 1));
			let R = 0,
				G = 0,
				B = 0,
				A = 0;
			list.forEach((l, i) => {
				const v = maps[i].get(id);
				if (!v) return;
				const a = shade(v);
				R = R * (1 - a) + l.rgb[0] * a;
				G = G * (1 - a) + l.rgb[1] * a;
				B = B * (1 - a) + l.rgb[2] * a;
				A = A * (1 - a) + a;
			});
			if (A) {
				any = true;
				const i = (r * w + k) * 4;
				px[i] = R / A;
				px[i + 1] = G / A;
				px[i + 2] = B / A;
				px[i + 3] = A * 255;
			}
		}
	if (!any) return false;
	const cv = new OffscreenCanvas(w, w),
		s = size / n;
	cv.getContext("2d")!.putImageData(new ImageData(px, w, w), 0, 0);
	g.imageSmoothingEnabled = true;
	g.drawImage(cv, -s, -s, w * s, w * s);
	return true;
}
