// 立体の道（橋の 3 次元のメッシュなど）の下に描かれる、地面に貼り付いた道路の線を消す（2026-12-23・河津七滝ループ橋）。
// 足しの束の目録の roadCover＝{ r, lines, layer? }：lines＝メッシュが描く道の中心線（経緯度の列）・r＝中心線からの幅（m）・layer＝相手の層（既定 "roads"）。
//   相手の線のうち、中心線から r 以内で、向きがほぼ同じ所だけを切り取る＝橋の下をくぐる道・川・トンネルは残る。線の途中で切れる（地物ごと捨てない）＝橋の外で道がつながる。
// 切り取った線は捨てない＝層 <layer>@covered（例 roads@covered）に分ける：立体の橋は建物の出る倍率からしか描かれない＝それより引いた倍率では、この層を地面の上に描いて道をつなぐ
//   （style が metadata "ortho:viewMaxzoom" で橋の出る倍率から隠す）。style がこの層を読まない地図では、線を切らない（道が消えたままになるため・2026-12-23 Kenji「ズーム13.5~16.5で道が消える」）。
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
/** 書きかけの線の束（open＝最後の点から続けて書ける） */
interface Run { out: number[]; ends: number[]; open: boolean; close: () => void }
const run = (): Run => { const r: Run = { out: [], ends: [], open: false, close: () => { if (r.open) r.ends.push(r.out.length); r.open = false; } }; return r; };
const PAR = 0.8;   // 向きの揃い（|cos|）＝約 37° まで
const STEP = 2;    // 線を調べる刻み（m）

/** 切り取った線の層の名前の尾 */
export const COVERED = "@covered";
/** 層 L（タイル order/npix）を、中心線に沿う所（covered）と残り（rest）に分ける。沿う所が無ければ null */
export function cutCoveredRoads(L: DecodedLayer, order: number, npix: number, cover: HpxRoadCover): { rest: DecodedLayer; covered: DecodedLayer } | null {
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
	const features: DecodedLayer["features"] = [], covered: DecodedLayer["features"] = [];
	for (const f of L.features) {
		const g = f.geom, tun = f.props?.is_tunnel;
		if (f.type !== "LineString" || !g || tun === true || tun === 1) { features.push(f); continue; }
		const co = g.coords, keep = run(), under = run(); let s = 0;
		for (const e of g.ends) {
			for (let i = s + 2; i < e; i += 2) {
				const ax = co[i - 2], ay = co[i - 1], bx = co[i], by = co[i + 1], A = toM(ax, ay), B = toM(bx, by), dx = B[0] - A[0], dy = B[1] - A[1], len = Math.hypot(dx, dy);
				const far = !len || Math.max(A[0], B[0]) < x0 || Math.min(A[0], B[0]) > x1 || Math.max(A[1], B[1]) < y0 || Math.min(A[1], B[1]) > y1;
				const k = far ? 1 : Math.max(1, Math.ceil(len / STEP));
				let from = 0, was: boolean | null = null;   // 同じ側（下か外か）が続く区間の始まり（刻みの番号）
				const put = (h: boolean, a: number, b: number): void => {
					const [to, off] = h ? [under, keep] : [keep, under]; off.close();
					if (!to.open) { to.out.push(ax + (bx - ax) * a / k, ay + (by - ay) * a / k); to.open = true; }
					to.out.push(ax + (bx - ax) * b / k, ay + (by - ay) * b / k);
				};
				for (let j = 0; j < k; j++) {
					const h = !far && hit(A[0] + dx * (j + 0.5) / k, A[1] + dy * (j + 0.5) / k, dx / len, dy / len);
					if (was !== null && h !== was) { put(was, from, j); from = j; }
					was = h;
				}
				put(was!, from, k);
			}
			keep.close(); under.close(); s = e;
		}
		if (!under.ends.length) { features.push(f); continue; }
		const part = (r: Run): DecodedLayer["features"][number] => ({ ...f, geom: { ...g, coords: Int32Array.from(r.out, Math.round), ends: r.ends } });
		covered.push(part(under));
		if (keep.ends.length) features.push(part(keep));
	}
	return covered.length ? { rest: { ...L, features }, covered: { ...L, features: covered } } : null;
}
