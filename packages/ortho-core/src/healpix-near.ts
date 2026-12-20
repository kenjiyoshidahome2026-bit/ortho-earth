// HEALPix（EqualTiles）で近くの点を探す部品（2026-12-08・設計＝「EqualTiles の近傍探索の設計」）。
//   ・鍵＝面 4 bit ＋ Norder 14 の面内 Morton 28 bit＝u32 1 本（セル約 400 m）。gint の Morton と同じく、展開せずビットのまま比べられる
//   ・距離は楕円体（WGS84）の上の直線距離（ECEF の弦・m）で測る。HEALPix は候補を絞るだけ＝緯度の版（geodetic／authalic）に依らない
//   ・円の被覆は 2 通り：窓（点の周りの正方形を面の外へ伸ばし、はみ出しを hpxWrap で隣の面へ畳む＝半径が小さい時）と、上から（基底 12 面から四分木を下る＝半径が大きい時）
//   ・点の索引＝鍵で並べた配列＋二分探索（どの段のどのセルも連続区間）。k 近傍＝四分木を「あり得る最小の距離」の小さい順にたどる（面の境の処理は要らない）
// 取りこぼさないための物差し（面内の座標 1 が地面で何 m か）は実測の定数（HPX_SCALE_MIN_M／MAX_M）。tests/healpix-near.mjs が測り直して守る。
import { ELLIPSOID } from "./ellipsoid.ts";
import { lonLatToXYF, xyfToLonLat, lonLatToNest, hpxWrap, nestOf, cellOf, type HpxCell } from "./healpix.ts";

/** 鍵の段（面 4 bit＋Morton 28 bit＝32 bit ちょうど） */
export const HPX_KEY_ORDER = 14;
/** 面内の座標 1 あたりの地面の長さ（m）の下限＝実測 4,180,474（緯度の版 2 つの小さい方）× 0.995。半径 r の円は面内で半幅 r÷これ の窓に収まる */
export const HPX_SCALE_MIN_M = 4.159e6;
/** 同じく上限＝実測 10,213,051 × 1.005。order k のセルの中心から隅までは これ×√½÷2^k 以下 */
export const HPX_SCALE_MAX_M = 1.0265e7;

const A = ELLIPSOID.a, F = ELLIPSOID.f, E2 = F * (2 - F), D2R = Math.PI / 180;
/** 経緯度（度・測地緯度・楕円体面上） → ECEF（m） */
export function hpxEcef(lon: number, lat: number, out: { [i: number]: number } = [0, 0, 0]): { [i: number]: number } {
	const s = Math.sin(lat * D2R), c = Math.cos(lat * D2R), N = A / Math.sqrt(1 - E2 * s * s);
	out[0] = N * c * Math.cos(lon * D2R); out[1] = N * c * Math.sin(lon * D2R); out[2] = N * (1 - E2) * s;
	return out;
}
/** 2 点の直線距離（ECEF の弦・m）。近い所では地面の上の距離とほぼ同じ（100 km で 1 m 短い程度）・大小の順は地面の上の距離と同じ */
export function hpxChordM(lon0: number, lat0: number, lon1: number, lat1: number): number {
	const a = hpxEcef(lon0, lat0, P0), b = hpxEcef(lon1, lat1, P1);
	return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
const P0 = [0, 0, 0], P1 = [0, 0, 0];

/** 点の鍵（u32）＝Norder 14 の NESTED 番号 */
export const hpxKey = (lon: number, lat: number): number => lonLatToNest(lon, lat, HPX_KEY_ORDER);
/** 2 つの鍵が order k の同じセル（面も含めて）か。展開しない */
export const hpxKeySameCell = (a: number, b: number, order: number): boolean => ((a ^ b) >>> (2 * (HPX_KEY_ORDER - order))) === 0;
/** 2 つの鍵を含む一番細かい共通のセルの段（同じ鍵＝14・面が違う＝−1） */
export function hpxKeyCommonOrder(a: number, b: number): number {
	const bits = 32 - Math.clz32(a ^ b);   // 違う桁のうち一番上の位置＋1（同じ＝0）
	return bits > 2 * HPX_KEY_ORDER ? -1 : HPX_KEY_ORDER - ((bits + 1) >> 1);
}
/** order k のセルに入る鍵の区間 [lo, hi)（hi は 2^32 になり得る＝数として比べる） */
export function hpxKeyRange(order: number, npix: number): [number, number] {
	const s = 4 ** (HPX_KEY_ORDER - order);
	return [npix * s, (npix + 1) * s];
}

/** 半径 r（m）の円の被覆に向く段＝窓が 2〜4 セル幅になる段（0〜14） */
export const hpxCoverOrder = (radiusM: number): number => Math.max(0, Math.min(HPX_KEY_ORDER, Math.floor(Math.log2(HPX_SCALE_MIN_M / Math.max(radiusM, 1e-9))) + 1));

/** 円の被覆・窓の方式：点の周りの正方形の窓（半幅 r÷HPX_SCALE_MIN_M）を面の外へ伸ばし、はみ出しを隣の面へ畳む。
 *  3 面しか集まらない角の斜めの先は捨てる（そこの点は x 側か y 側の隣の面の窓に必ず入る）。窓の半幅が面の半分以上＝null（上からの方式を使う） */
export function hpxWindowCells(lon: number, lat: number, radiusM: number, order: number): number[] | null {
	const w = radiusM / HPX_SCALE_MIN_M;
	if (!(w < 0.5)) return null;
	const f = lonLatToXYF(lon, lat), n = 2 ** order;
	const x0 = Math.floor((f.x - w) * n), x1 = Math.floor((f.x + w) * n), y0 = Math.floor((f.y - w) * n), y1 = Math.floor((f.y + w) * n);
	const out: number[] = [], c: HpxCell = { face: 0, ix: 0, iy: 0 };
	for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) if (hpxWrap(order, f.face, ix, iy, c)) out.push(nestOf(order, c.face, c.ix, c.iy));
	return out;
}
const cellCenter = (order: number, npix: number, out: { [i: number]: number }): { [i: number]: number } => {
	const c = cellOf(order, npix, CC), n = 2 ** order, ll = xyfToLonLat(c.face, (c.ix + 0.5) / n, (c.iy + 0.5) / n, LL);
	return hpxEcef(ll[0], ll[1], out);
};
const CC: HpxCell = { face: 0, ix: 0, iy: 0 }, LL = [0, 0], CT = [0, 0, 0];
/** order k のセルの中心から隅までの距離の上限（m） */
export const hpxCellRadiusM = (order: number): number => HPX_SCALE_MAX_M * Math.SQRT1_2 / 2 ** order;

/** 円の被覆・上からの方式：基底 12 面から四分木を下り、中心までの距離が r＋（中心から隅までの上限）を越えるセルを捨てる。面の表も畳みも要らない＝半径に上限なし */
export function hpxDiscCells(lon: number, lat: number, radiusM: number, order: number): number[] {
	const q = hpxEcef(lon, lat), out: number[] = [], so: number[] = [], sp: number[] = [];
	for (let f = 11; f >= 0; f--) { so.push(0); sp.push(f); }
	while (so.length) {
		const o = so.pop()!, np = sp.pop()!, c = cellCenter(o, np, CT);
		if (Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]) > radiusM + hpxCellRadiusM(o)) continue;
		if (o === order) out.push(np); else for (let j = 3; j >= 0; j--) { so.push(o + 1); sp.push(np * 4 + j); }
	}
	return out;
}
/** 円に掛かり得るセル（余分を含む＝距離の検算は呼び手）。段を省くと hpxCoverOrder。半径が小さければ窓・大きければ上から */
export function hpxDiscCover(lon: number, lat: number, radiusM: number, order = hpxCoverOrder(radiusM)): { order: number; cells: number[] } {
	return { order, cells: hpxWindowCells(lon, lat, radiusM, order) ?? hpxDiscCells(lon, lat, radiusM, order) };
}

/** 探した点：i＝作る時に渡した並びでの番号・d＝直線距離（m） */
export interface HpxHit { i: number; d: number }
export interface HpxPointIndex {
	/** 点の数 */
	readonly size: number;
	/** 半径 r（m）以内の点（近い順） */
	within(lon: number, lat: number, radiusM: number): HpxHit[];
	/** 近い順に k 個（maxM より遠い点は返さない）。同じ距離の点の順は決めない */
	nearest(lon: number, lat: number, k: number, maxM?: number): HpxHit[];
}
/** 点の索引を作る。lons／lats＝度（測地緯度）。鍵（u32）で並べた配列＋ECEF の控え＝1 点 32 バイト */
export function createHpxPointIndex(lons: ArrayLike<number>, lats: ArrayLike<number>): HpxPointIndex {
	const n = Math.min(lons.length, lats.length), raw = new Uint32Array(n);
	for (let i = 0; i < n; i++) raw[i] = hpxKey(lons[i], lats[i]);
	const ids = new Uint32Array(n); for (let i = 0; i < n; i++) ids[i] = i;
	ids.sort((a, b) => raw[a] - raw[b] || a - b);
	const keys = new Uint32Array(n), xyz = new Float64Array(n * 3), p = [0, 0, 0];
	for (let j = 0; j < n; j++) { const i = ids[j]; keys[j] = raw[i]; hpxEcef(lons[i], lats[i], p); xyz[j * 3] = p[0]; xyz[j * 3 + 1] = p[1]; xyz[j * 3 + 2] = p[2]; }
	const lb = (v: number): number => { let lo = 0, hi = n; while (lo < hi) { const m = (lo + hi) >>> 1; if (keys[m] < v) lo = m + 1; else hi = m; } return lo; };
	const dist = (q: { [i: number]: number }, j: number): number => Math.hypot(q[0] - xyz[j * 3], q[1] - xyz[j * 3 + 1], q[2] - xyz[j * 3 + 2]);
	const byD = (a: HpxHit, b: HpxHit): number => a.d - b.d || a.i - b.i;
	return {
		size: n,
		within(lon, lat, radiusM) {
			const q = hpxEcef(lon, lat), { order, cells } = hpxDiscCover(lon, lat, radiusM), out: HpxHit[] = [];
			for (const np of cells) {
				const r = hpxKeyRange(order, np);
				for (let j = lb(r[0]), e = lb(r[1]); j < e; j++) { const d = dist(q, j); if (d <= radiusM) out.push({ i: ids[j], d }); }
			}
			return out.sort(byD);
		},
		nearest(lon, lat, k, maxM = Infinity) {
			const q = hpxEcef(lon, lat), out: HpxHit[] = [];
			if (!(k > 0) || !n) return out;
			// 優先度つきの列（二分ヒープ）：hp＝下限の距離・ho＝段（−1＝点）・hv＝セルの番号か点の位置
			const hp: number[] = [], ho: number[] = [], hv: number[] = [];
			const push = (pr: number, o: number, v: number): void => {
				let i = hp.length; hp.push(pr); ho.push(o); hv.push(v);
				while (i > 0) { const u = (i - 1) >> 1; if (hp[u] <= pr) break; hp[i] = hp[u]; ho[i] = ho[u]; hv[i] = hv[u]; i = u; }
				hp[i] = pr; ho[i] = o; hv[i] = v;
			};
			const pop = (): void => {   // 先頭を捨てる（読むのは呼び手が先に）
				const pr = hp.pop()!, o = ho.pop()!, v = hv.pop()!, m = hp.length;
				if (!m) return;
				let i = 0;
				for (;;) { let c = 2 * i + 1; if (c >= m) break; if (c + 1 < m && hp[c + 1] < hp[c]) c++; if (hp[c] >= pr) break; hp[i] = hp[c]; ho[i] = ho[c]; hv[i] = hv[c]; i = c; }
				hp[i] = pr; ho[i] = o; hv[i] = v;
			};
			// セルを列へ：空＝捨てる・点が少ない（か最も細かい段）＝点を距離つきで・多い＝セルを下限の距離で
			const cell = (o: number, np: number): void => {
				const r = hpxKeyRange(o, np), a = lb(r[0]), e = lb(r[1]);
				if (a === e) return;
				if (e - a <= 16 || o === HPX_KEY_ORDER) { for (let j = a; j < e; j++) push(dist(q, j), -1, j); return; }
				const c = cellCenter(o, np, CT);
				push(Math.max(0, Math.hypot(q[0] - c[0], q[1] - c[1], q[2] - c[2]) - hpxCellRadiusM(o)), o, np);
			};
			for (let f = 0; f < 12; f++) cell(0, f);
			while (hp.length && out.length < k) {
				const pr = hp[0], o = ho[0], v = hv[0];
				if (pr > maxM) break;
				pop();
				if (o < 0) out.push({ i: ids[v], d: pr }); else for (let j = 0; j < 4; j++) cell(o + 1, v * 4 + j);
			}
			return out;
		},
	};
}
