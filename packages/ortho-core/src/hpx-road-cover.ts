// 立体の道（橋の 3 次元のメッシュなど）の下に描かれる、地面に貼り付いた道路の線を消す（2026-12-23・河津七滝ループ橋）。
// 足しの束の目録の roadCover＝{ r, lines, layer? }：lines＝メッシュが描く道の中心線（経緯度の列）・r＝中心線からの幅（m）・layer＝相手の層（既定 "roads"）。
//   相手の線のうち、中心線から r 以内で、向きがほぼ同じ所だけを切り取る＝橋の下をくぐる道・川・トンネルは残る。線の途中で切れる（地物ごと捨てない）＝橋の外で道がつながる。
// 名前の字は別の層（roads@base）なので消えない。座標は HEALPix のタイルの枠（y 上向き・hpxToTileFrame の前）
import type { DecodedLayer } from "./tileformat.ts";
import { cellOf, xyfToLonLat } from "./healpix.ts";

export interface HpxRoadCover { r: number; lines: number[][][]; layer?: string }
/** 目録の値を確かめる（形が違えば undefined＝何も消さない） */
export function parseRoadCover(v: unknown): HpxRoadCover | undefined {
	const c = v as Partial<HpxRoadCover> | null | undefined;
	if (!c || typeof c.r !== "number" || !(c.r > 0) || !Array.isArray(c.lines)) return undefined;
	const lines = c.lines.filter(l => Array.isArray(l) && l.length > 1 && l.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])));
	return lines.length ? { r: c.r, lines, ...(typeof c.layer === "string" ? { layer: c.layer } : {}) } : undefined;
}
/** 線を切った道のメッシュを渡す層の名前（combineHpxVtSources が付け替える）。建物の層と別にする訳：道の線はタイルに焼き込まれて切れているので、
 *  メッシュは建物の出し方（出し始める z・立てる高さの下限・低い建物の円）に関係なく、線を切ったタイルと必ず一緒に出さないと道が消える（2026-12-23・z16.5 の斜めで河津の南東の道が消えた） */
export const ROAD_MESH_LAYER = "roads3d";
/** 切り取った線（メッシュの下の区間）を渡す層の名前。引いた視点ではメッシュを隠し、この層をふつうの道の色で描く（切替えは描き手が視点の z で＝style の "ortho:viewMaxzoom" と view.roadMeshMinZoom・2026-12-23） */
export const ROAD_COVERED_LAYER = "roads2d";
const PAR = 0.8;   // 向きの揃い（|cos|）＝約 37° まで
const STEP = 2;    // 線を調べる刻み（m）

/** 層 L（タイル order/npix）から、中心線に沿う所を切り取った層。変わらなければ同じ L・全部消えたら features が空。covered を渡すと、切り取った区間の線をそこへ足す（属性は元のまま） */
export function cutCoveredRoads(L: DecodedLayer, order: number, npix: number, cover: HpxRoadCover, covered?: DecodedLayer["features"]): DecodedLayer {
	const c = cellOf(order, npix), n = 2 ** order, E = L.extent, ref = cover.lines[0][0], kx = 111320 * Math.cos(ref[1] * Math.PI / 180), ky = 110950, r2 = cover.r * cover.r, G = Math.max(32, cover.r * 2);
	const m = (lon: number, lat: number): [number, number] => { let d = lon - ref[0]; if (d > 180) d -= 360; else if (d < -180) d += 360; return [d * kx, (lat - ref[1]) * ky]; };
	const at = [0, 0], toM = (x: number, y: number): [number, number] => { xyfToLonLat(c.face, (c.ix + x / E) / n, (c.iy + y / E) / n, at); return m(at[0], at[1]); };
	// 中心線の線分を格子へ（r だけ広げて入れる）
	const segs: number[] = [], grid = new Map<string, number[]>(); let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (const l of cover.lines) for (let i = 1; i < l.length; i++) {
		const a = m(l[i - 1][0], l[i - 1][1]), b = m(l[i][0], l[i][1]), len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!len) continue;
		const s = segs.length, lx = Math.min(a[0], b[0]) - cover.r, hx = Math.max(a[0], b[0]) + cover.r, ly = Math.min(a[1], b[1]) - cover.r, hy = Math.max(a[1], b[1]) + cover.r;
		segs.push(a[0], a[1], (b[0] - a[0]) / len, (b[1] - a[1]) / len, len); x0 = Math.min(x0, lx); x1 = Math.max(x1, hx); y0 = Math.min(y0, ly); y1 = Math.max(y1, hy);
		for (let u = Math.floor(lx / G); u <= Math.floor(hx / G); u++) for (let v = Math.floor(ly / G); v <= Math.floor(hy / G); v++) { const k = u + "," + v, g = grid.get(k); if (g) g.push(s); else grid.set(k, [s]); }
	}
	const hit = (x: number, y: number, dx: number, dy: number): boolean => {
		for (const s of grid.get(Math.floor(x / G) + "," + Math.floor(y / G)) ?? []) {
			const tx = segs[s + 2], ty = segs[s + 3]; if (Math.abs(dx * tx + dy * ty) < PAR) continue;
			const px = x - segs[s], py = y - segs[s + 1], t = Math.max(0, Math.min(segs[s + 4], px * tx + py * ty)), ex = px - t * tx, ey = py - t * ty;
			if (ex * ex + ey * ey <= r2) return true;
		}
		return false;
	};
	let changed = false;
	const features: DecodedLayer["features"] = [];
	for (const f of L.features) {
		const g = f.geom, tun = f.props?.is_tunnel;
		if (f.type !== "LineString" || !g || tun === true || tun === 1) { features.push(f); continue; }
		const co = g.coords, out: number[] = [], ends: number[] = [], cOut: number[] = [], cEnds: number[] = []; let s = 0, cut = false;
		for (const e of g.ends) {
			let open = false;   // out の最後の点から続けて書けるか
			const close = () => { if (open) ends.push(out.length); open = false; };
			let cOpen = false;   // cOut（切り取った側）も同じ
			const cClose = () => { if (cOpen) cEnds.push(cOut.length); cOpen = false; };
			for (let i = s + 2; i < e; i += 2) {
				const ax = co[i - 2], ay = co[i - 1], bx = co[i], by = co[i + 1], A = toM(ax, ay), B = toM(bx, by), dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy);
				const far = !len || Math.max(A[0], B[0]) < x0 || Math.min(A[0], B[0]) > x1 || Math.max(A[1], B[1]) < y0 || Math.min(A[1], B[1]) > y1;
				const k = far ? 1 : Math.max(1, Math.ceil(len / STEP));
				let from = -1;   // 残す区間の始まり（刻みの番号）
				const put = (a: number, b: number): void => {
					if (!open || a > 0) { close(); out.push(ax + (bx - ax) * a / k, ay + (by - ay) * a / k); open = true; }
					out.push(ax + (bx - ax) * b / k, ay + (by - ay) * b / k);
				};
				for (let j = 0; j < k; j++) {
					const h = !far && hit(A[0] + dx * (j + 0.5) / k, A[1] + dy * (j + 0.5) / k, dx / len, dy / len);
					if (!h) { cClose(); if (from < 0) from = j; continue; }
					cut = true;
					if (!cOpen) { cOut.push(ax + (bx - ax) * j / k, ay + (by - ay) * j / k); cOpen = true; }
					if (j === k - 1 || !hit(A[0] + dx * (j + 1.5) / k, A[1] + dy * (j + 1.5) / k, dx / len, dy / len)) cOut.push(ax + (bx - ax) * (j + 1) / k, ay + (by - ay) * (j + 1) / k);
					if (from >= 0) { put(from, j); from = -1; }
					close();
				}
				if (from >= 0) put(from, k);
			}
			close(); cClose(); s = e;
		}
		if (!cut) { features.push(f); continue; }
		changed = true;
		if (covered && cEnds.length) covered.push({ ...f, geom: { ...g, coords: Int32Array.from(cOut, Math.round), ends: cEnds } });
		if (ends.length) features.push({ ...f, geom: { ...g, coords: Int32Array.from(out, Math.round), ends } });
	}
	return changed ? { ...L, features } : L;
}
