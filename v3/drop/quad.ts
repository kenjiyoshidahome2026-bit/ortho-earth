// 写真の四隅（左上・右上・右下・左下）。描き方は geopbf の imagequad と同じ物。
import { drawImageQuad, placeCorners } from "geopbf/edit/imagequad";
import type { Corners, QuadImage } from "geopbf/edit/imagequad";
export { drawImageQuad, placeCorners };
export type { Corners, QuadImage };
/** 四隅が、へこみもねじれもしていない */
export function cornersIn(c: Corners): boolean {
	let s = 0;
	for (let i = 0; i < 4; i++) {
		const [a, b, d] = [c[i], c[(i + 1) % 4], c[(i + 2) % 4]],
			k = (b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]);
		if (!k || (s && Math.sign(k) !== s)) return false;
		s = Math.sign(k);
	}
	return true;
}
