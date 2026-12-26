// タイルの中の座標（面の x, y・タイル 1 枚＝0〜1）と、タイルの中心を原点にした東・北の m の行き来。
// m への写しは glb-equaltiles.mjs の錨と同じ式（楕円体の曲率半径 × 経緯度の差）＝点群から組んだ形とそのまま重なる。
import { cellOf, nestOf, xyfToLonLat, lonLatToXYF } from "@ortho-earth/core/healpix";

const D = Math.PI / 180, A = 6378137, E2 = 0.00669438002290;

/** 緯度 lat での 1 度の長さ（m）：[東西, 南北] */
export function metresPerDegree(lat: number): [number, number] {
	const w = 1 - E2 * Math.sin(lat * D) ** 2;
	return [A / Math.sqrt(w) * Math.cos(lat * D) * D, A * (1 - E2) / w ** 1.5 * D];
}

export interface TileFrame {
	order: number; npix: number; face: number; ix: number; iy: number;
	/** 原点（タイルの中心）の経緯度 */
	lon: number; lat: number;
	/** 1 度の長さ（m） */
	mx: number; my: number;
	/** タイルの中の座標（0〜1・枠の外へはみ出してよい）→ 東・北 m */
	toLocal(x: number, y: number): [number, number];
	/** 東・北 m → タイルの中の座標 */
	toTile(e: number, n: number): [number, number];
	toLonLat(e: number, n: number): [number, number];
	fromLonLat(lon: number, lat: number): [number, number];
}

export function tileFrame(order: number, npix: number): TileFrame {
	const c = cellOf(order, npix), N = 2 ** order, { face, ix, iy } = c;
	const at = (x: number, y: number): [number, number] => { const o = xyfToLonLat(face, (ix + x) / N, (iy + y) / N); return [o[0], o[1]]; };
	const [lon, lat] = at(0.5, 0.5), [mx, my] = metresPerDegree(lat);
	const wrap = (d: number): number => d > 180 ? d - 360 : d < -180 ? d + 360 : d;
	const fromLonLat = (lo: number, la: number): [number, number] => [wrap(lo - lon) * mx, (la - lat) * my];
	const toLonLat = (e: number, n: number): [number, number] => [lon + e / mx, lat + n / my];
	// 面の外へはみ出した点は、面の縁の傾きをまっすぐ延ばす（隣の面の座標は別の向き＝そのままでは使えない）
	const lo = (i: number): number => -i, hi = (i: number): number => N - i;
	const inner = (x: number, y: number): [number, number] => { const g = at(x, y); return fromLonLat(g[0], g[1]); };
	const toLocal = (x: number, y: number): [number, number] => {
		const e = 1e-9 * N, cx = Math.min(hi(ix) - e, Math.max(lo(ix), x)), cy = Math.min(hi(iy) - e, Math.max(lo(iy), y)), p = inner(cx, cy);
		if (cx === x && cy === y) return p;
		const h = 1e-3, sx = cx > 0.5 ? -h : h, sy = cy > 0.5 ? -h : h, a = inner(cx + sx, cy), b = inner(cx, cy + sy);
		return [p[0] + (a[0] - p[0]) / sx * (x - cx) + (b[0] - p[0]) / sy * (y - cy), p[1] + (a[1] - p[1]) / sx * (x - cx) + (b[1] - p[1]) / sy * (y - cy)];
	};
	const f = { face: 0, x: 0, y: 0 };
	const toTile = (e: number, n: number): [number, number] => {
		const g = toLonLat(e, n); lonLatToXYF(g[0], g[1], f);
		if (f.face === face) return [f.x * N - ix, f.y * N - iy];
		let x = 0.5, y = 0.5;   // 別の面へ出た点：toLocal の逆をニュートン法で
		for (let k = 0; k < 20; k++) {
			const h = 1e-4, p = toLocal(x, y), a = toLocal(x + h, y), b = toLocal(x, y + h);
			const j0 = (a[0] - p[0]) / h, j1 = (b[0] - p[0]) / h, j2 = (a[1] - p[1]) / h, j3 = (b[1] - p[1]) / h, d = j0 * j3 - j1 * j2, r0 = e - p[0], r1 = n - p[1];
			const dx = (r0 * j3 - r1 * j1) / d, dy = (r1 * j0 - r0 * j2) / d; x += dx; y += dy;
			if (Math.abs(dx) + Math.abs(dy) < 1e-10) break;
		}
		return [x, y];
	};
	return { order, npix, face, ix, iy, lon, lat, mx, my, toLocal, toTile, toLonLat, fromLonLat };
}

/** 経緯度を含むタイルの番号 */
export function tileAt(order: number, lon: number, lat: number): number {
	const f = lonLatToXYF(lon, lat), N = 2 ** order;
	return nestOf(order, f.face, Math.min(N - 1, Math.floor(f.x * N)), Math.min(N - 1, Math.floor(f.y * N)));
}
