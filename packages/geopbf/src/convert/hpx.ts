// convert/hpx.ts ── HEALPix（EqualTiles）の番号で GeoParquet の行を並べる・切る・選ぶ（依存ゼロ）。
// 書き手（toGeoParquet の order: "healpix"）と読み手（geopbf/parquet の openHpxParquet）が共有する。
//
// 決まり（EqualTiles の SPEC と同じ番号）：
//   ・番号＝HEALPix NESTED の Norder 24 のセル番号（face·4^24 ＋ Morton）。face·4^24 < 2^53＝JS の数で落ちない・Parquet は INT64。
//     上位のビットがそのままタイルの番号＝Norder k のタイルは「番号 >> 2(24−k)」（＝ floor(番号 / 4^(24−k))）。
//   ・緯度の版：authalic（等積緯度・既定）／geodetic。目録（key-value の "equaltiles:hpx"）に書く。混ぜると東京で約 12 km ずれる。
//   ・地物の代表点＝面は面積の重み付きの重心・線は長さの重み付きの中点・点は平均。地物は切らない（建物の決まりと同じ）。
//   ・段（level）＝地物の大きさから決める「ゆるい四分木」：その段のセルの幅 ≥ 地物の広がり。読む時は視野をその段のセルの幅だけ広げて選ぶ
//     ＝縁をまたぐ地物も取りこぼさない。段は粗い順にまとまり（行のまとまりは段をまたがない）・段の中は番号順。
const D2R = Math.PI / 180, TWO_PI = Math.PI * 2;
export const HPX_KEY_ORDER = 24;
const KEY_PER_FACE = 4 ** HPX_KEY_ORDER;
/** Norder 0 のセルの幅（度）＝√(4π/12) rad */
export const HPX_CELL0_DEG = Math.sqrt(Math.PI / 3) / D2R;

// 等積緯度（WGS84）＝ortho-core/healpix.ts と同じ級数 4 項（定義との差 1 µm 未満）
const FWD = [-0.0022392098386785, 0.0000021308606512693746, -2.5592576170105476e-9, 3.3701305628530044e-12];
const authalic = (latRad: number): number => latRad + FWD[0] * Math.sin(2 * latRad) + FWD[1] * Math.sin(4 * latRad) + FWD[2] * Math.sin(6 * latRad) + FWD[3] * Math.sin(8 * latRad);
export type HpxLat = "authalic" | "geodetic";

const spread13 = (v: number): number => { v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f; v = (v | (v << 2)) & 0x33333333; return (v | (v << 1)) & 0x55555555; };
const interleave = (ix: number, iy: number): number => (spread13(ix >>> 13) | (spread13(iy >>> 13) << 1)) * 0x4000000 + ((spread13(ix & 0x1fff) | (spread13(iy & 0x1fff) << 1)) >>> 0);

/** 経緯度（度・測地緯度）→ Norder order のセル番号（NESTED）。healpy.ang2pix(nest=True) と同じ（緯度は版で変換してから） */
export function hpxNest(lon: number, lat: number, order: number, latMode: HpxLat = "authalic"): number {
	const la = Math.max(-90, Math.min(90, lat)) * D2R, z = Math.sin(latMode === "authalic" ? authalic(la) : la), za = Math.abs(z);
	let tt = ((lon * D2R) % TWO_PI) * 2 / Math.PI; if (tt < 0) tt += 4; if (tt >= 4) tt = 0;
	let face: number, x: number, y: number;
	if (za <= 2 / 3) {
		const jP = 0.5 + tt - 0.75 * z, jM = 0.5 + tt + 0.75 * z, ifp = Math.floor(jP), ifm = Math.floor(jM);
		face = ifp === ifm ? (ifp | 4) : ifp < ifm ? ifp : ifm + 8; x = jM - ifm; y = 1 - (jP - ifp);
	} else {
		const ntt = Math.min(3, Math.floor(tt)), tp = tt - ntt, tmp = Math.sqrt(3 * (1 - za)), jP = tp * tmp, jM = (1 - tp) * tmp;
		if (z > 0) { face = ntt; x = 1 - jM; y = 1 - jP; } else { face = ntt + 8; x = jP; y = jM; }
	}
	const n = 2 ** order, ix = Math.min(n - 1, Math.max(0, Math.floor(x * n))), iy = Math.min(n - 1, Math.max(0, Math.floor(y * n)));
	return face * 4 ** order + interleave(ix, iy);
}
/** 番号（Norder 24）→ Norder k のタイル番号 */
export const hpxKeyTile = (key: number, order: number): number => Math.floor(key / 4 ** (HPX_KEY_ORDER - order));
/** Norder k のタイル → 番号（Norder 24）の範囲 [lo, hi]（両端含む） */
export function hpxTileKeys(order: number, npix: number): [number, number] { const s = 4 ** (HPX_KEY_ORDER - order); return [npix * s, (npix + 1) * s - 1]; }
/** 地物の広がり（度・経度は cos 緯度を掛けた値）→ 段。maxLevel より細かくしない */
export function hpxLevelOf(extentDeg: number, maxLevel: number): number {
	if (!(extentDeg > 0)) return maxLevel;
	return Math.max(0, Math.min(maxLevel, Math.floor(Math.log2(HPX_CELL0_DEG / extentDeg))));
}
/** 段のセルの幅（度） */
export const hpxLevelDeg = (level: number): number => HPX_CELL0_DEG / 2 ** level;

/** 代表点と広がり（整数座標の頂点列 xy・頂点 off から n 個・lens は GeoPBF の長さの並び）。out＝[x, y, 重み] に足し込む */
export function accumulateRep(type: number, lens: number[], xy: Int32Array, off: number, n: number, acc: Float64Array): void {
	const X = (v: number): number => xy[v * 2], Y = (v: number): number => xy[v * 2 + 1];
	const ring = (s: number, k: number): void => {   // 面積の重み（外環も穴も絶対値で足す＝環の向きに頼らない・穴は小さいので近似で十分）
		let a = 0, cx = 0, cy = 0;
		const x0 = X(s), y0 = Y(s);
		for (let i = 0; i < k; i++) { const j = (i + 1) % k, xi = X(s + i) - x0, yi = Y(s + i) - y0, xj = X(s + j) - x0, yj = Y(s + j) - y0, c = xi * yj - xj * yi; a += c; cx += (xi + xj) * c; cy += (yi + yj) * c; }
		if (a !== 0) { const w = Math.abs(a / 2); acc[0] += (x0 + cx / (3 * a)) * w; acc[1] += (y0 + cy / (3 * a)) * w; acc[2] += w; }
		else line(s, k);
	};
	const line = (s: number, k: number): void => {
		let any = false;
		for (let i = 0; i + 1 < k; i++) { const w = Math.hypot(X(s + i + 1) - X(s + i), Y(s + i + 1) - Y(s + i)); if (w > 0) { any = true; acc[0] += (X(s + i) + X(s + i + 1)) / 2 * w; acc[1] += (Y(s + i) + Y(s + i + 1)) / 2 * w; acc[2] += w; } }
		if (!any) for (let i = 0; i < k; i++) { acc[3] += X(s + i); acc[4] += Y(s + i); acc[5] += 1; }
	};
	if (type === 0 || type === 1) { for (let i = 0; i < n; i++) { acc[3] += X(off + i); acc[4] += Y(off + i); acc[5] += 1; } return; }
	if (type === 2) { line(off, n); return; }
	if (type === 3) { let s = off; for (const l of lens) { line(s, l); s += l; } return; }
	if (type === 4) { let s = off, first = true; for (const l of lens) { if (first) ring(s, l); s += l; first = false; } return; }
	if (type === 5) { let s = off, p = 0; const np = lens[p++]; for (let i = 0; i < np; i++) { const nr = lens[p++]; for (let j = 0; j < nr; j++) { const l = lens[p++]; if (j === 0) ring(s, l); s += l; } } }
}

/** 行のまとまりの切り方：番号順（段の中）の行を、セルの境でだけ切る。1 まとまり≦target 行（1 つのセルが target を超えてもそれ以上は割らない＝maxOrder のセル 1 つ） */
export function hpxRowGroups(levels: ArrayLike<number>, keys: ArrayLike<number>, target: number, maxOrder = HPX_KEY_ORDER): number[] {
	const out: number[] = [];
	const N = keys.length;
	let i = 0;
	while (i < N) {
		const L = levels[i];
		let j = i; while (j < N && levels[j] === L) j++;   // 段の区間 [i, j)
		// 段の中：セルを粗い方から割る（target を超える間・maxOrder まで）→ 小さな塊を並び順に詰める
		const pieces: number[] = [];
		const split = (a: number, b: number, order: number): void => {
			if (b - a <= target || order >= maxOrder) { pieces.push(b - a); return; }
			const o = order + 1;
			let s = a;
			while (s < b) { const t = hpxKeyTile(keys[s], o); let e = s; while (e < b && hpxKeyTile(keys[e], o) === t) e++; split(s, e, o); s = e; }
		};
		// 段の区間を面ごと（Norder 0）に割ってから
		let s = i;
		while (s < j) { const f = hpxKeyTile(keys[s], 0); let e = s; while (e < j && hpxKeyTile(keys[e], 0) === f) e++; split(s, e, 0); s = e; }
		// 詰める（隣り合う塊を target まで）
		let cur = 0;
		for (const p of pieces) { if (cur && cur + p > target) { out.push(cur); cur = 0; } cur += p; }
		if (cur) out.push(cur);
		i = j;
	}
	return out;
}

/** 目録（Parquet の key-value "equaltiles:hpx"） */
export interface HpxParquetMeta {
	version: 1;
	/** 番号の列の名前（INT64・Norder 24 の NESTED） */
	key: string;
	/** 段の列の名前（INT64） */
	level: string;
	keyOrder: number;
	lat: HpxLat;
	/** 段ごとの行のまとまりの範囲 [最初, 最後の次]（段は粗い順） */
	levels: { level: number; rowGroups: [number, number]; rows: number }[];
}
export const HPX_META_KEY = "equaltiles:hpx";

/** 視野の bbox（度）→ order のセル番号の集合（標本で拾う＝セルの幅の 1/3 刻み＋縁 1 刻み）。経度の ±180 またぎは呼び手が 2 つに割る */
export function hpxCoverBbox(bbox: readonly number[], order: number, latMode: HpxLat = "authalic", limit = 1 << 16): number[] {
	const [w, s, e, n] = bbox, d = hpxLevelDeg(order) / 3, out = new Set<number>();
	const lat0 = Math.max(-90, s - d), lat1 = Math.min(90, n + d);
	for (let y = lat0; ; y = Math.min(lat1, y + d)) {
		const c = Math.max(0.05, Math.cos(Math.min(89.9, Math.abs(y)) * D2R)), dx = d / c;
		for (let x = w - dx; ; x = Math.min(e + dx, x + dx)) { out.add(hpxNest(x, y, order, latMode)); if (out.size > limit) throw new Error("hpxCoverBbox: too many cells"); if (x >= e + dx) break; }
		if (y >= lat1) break;
	}
	return [...out].sort((a, b) => a - b);
}
/** セル番号（order）の並び → 番号（Norder 24）の範囲の並び（隣り合うものは繋ぐ） */
export function hpxRanges(cells: readonly number[], order: number): [number, number][] {
	const out: [number, number][] = [];
	for (const c of cells) { const [lo, hi] = hpxTileKeys(order, c); const last = out[out.length - 1]; if (last && last[1] + 1 >= lo) last[1] = Math.max(last[1], hi); else out.push([lo, hi]); }
	return out;
}
/** 経緯度 → 面 face の座標 (x, y)（面の一辺＝1）。面の外へはみ出してよい（面の境をまたぐ地物を切らずに持つ・ortho-core healpixvt.ts の toFace と同じ式・逆は healpix.ts の xyfToLoc）。
 *  面座標の整数の列（geom_hpx・2026-12-17 Kenji「HEALPix-NESTED に緯度経度を焼くのは？」「入力 GeoJSON/GeoPBF で内部持ちなら問題ない」）に使う */
export function hpxToFace(face: number, lon: number, lat: number, latMode: HpxLat = "authalic", out: number[] = [0, 0]): number[] {
	const k = face & 3, la = lat * D2R, z = Math.sin(latMode === "authalic" ? authalic(la) : la);
	let tt = lon / 90;
	// 経度の巻き：面の中心の経度から ±180° に収める（面 k の中心＝赤道の面は 90k・冠の面は 90k+45）
	const c = face >= 4 && face < 8 ? k : k + 0.5;
	while (tt - c > 2) tt -= 4; while (tt - c < -2) tt += 4;
	if (face >= 4 && face < 8 || Math.abs(z) <= 2 / 3) {
		const jP = 0.5 + tt - 0.75 * z, jM = 0.5 + tt + 0.75 * z;
		if (face < 4) { out[0] = jM - (k + 1); out[1] = 1 - (jP - k); } else if (face < 8) { out[0] = jM - k; out[1] = 1 - (jP - k); } else { out[0] = jM - k; out[1] = k + 2 - jP; }
		return out;
	}
	const tp = tt - k, tmp = Math.sqrt(3 * (1 - Math.abs(z)));
	if (face < 4) { out[0] = 1 - (1 - tp) * tmp; out[1] = 1 - tp * tmp; } else { out[0] = tp * tmp; out[1] = (1 - tp) * tmp; }
	return out;
}
export { KEY_PER_FACE };
