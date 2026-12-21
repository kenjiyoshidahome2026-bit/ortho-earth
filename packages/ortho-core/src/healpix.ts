// HEALPix（NESTED）の番地 ⇄ 経緯度。メルカトルの tile.ts と並ぶ「もう 1 つのタイル行列」の純関数（2026-11-26・規約＝docs/design/healpix.md）。
// 依存なし・DOM に触れない＝ worker と Node の検定からそのまま使える。式は healpix_base（C++）の loc2pix／xyf2loc／neighbors の移植で、
// 検定（tests/healpix.mjs）が healpy 1.20 の値と突き合わせる。
//
// 規約：
//   ・φ＝東経（ラジアン）・z＝sin(緯度)。この緯度は 2 通り（下の「緯度の版」）：
//       geodetic＝測地緯度をそのまま（2026-12-07 までに焼いた束。WGS84 の上のセルの面積は赤道と極で 1.35% 違う）
//       authalic＝等積緯度 ξ（sin ξ＝q(φ)/q_p）。地図の楕円体（既定 WGS84・GRS80 も選べる＝ellipsoid.ts）の上で全部のセルが同じ面積になる＝本当の等積（2026-12-08・Kenji「真の等積にしよう。楕円体が宇宙との違い」）
//     経緯度を受ける・返す関数（lonLatToXYF・xyfToLonLat など）の緯度はいつも測地緯度。版で変わるのは z との行き来だけ（hpxLatToZ・hpxZToLat）。
//   ・面（face 0..11）は単位正方形。面内の座標 (x, y) ∈ [0,1)＝ x は HEALPix の ix の軸（北東へ増える）・y は iy の軸（北西へ増える）。
//     セルの隅＝南 (0,0)・東 (1,0)・西 (0,1)・北 (1,1)。
//   ・タイル（order k・番号 npix）＝ face·4^k ＋ interleave(ix, iy)（ix のビットが偶数位・iy が奇数位）。
//   ・タイルの中の画素（幅 W＝2 の冪・列 col・行 row・行優先）＝ x = (ix + (col+0.5)/W) / 2^k・y = (iy + (row+0.5)/W) / 2^k。
//     ＝画素 (col,row) はちょうど order k+log2(W) の NESTED セル face·4^(k+w) ＋ interleave(ix·W+col, iy·W+row)。
//     子 i（0..3）は列 (i&1)·W/2・行 (i>>1)·W/2 から始まる。
import { ellipsoidName, parseEllipsoidName, sameBody, ELLIPSOID, type EllipsoidName } from "./ellipsoid.ts";
export { ellipsoidName as hpxEllipsoid } from "./ellipsoid.ts";

const D2R = Math.PI / 180, R2D = 180 / Math.PI, TWO_PI = 2 * Math.PI;
const JRLL = [2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4], JPLL = [1, 3, 5, 7, 0, 2, 4, 6, 1, 3, 5, 7];

// ── 緯度の版（geodetic／authalic）──
// 束（焼いたタイル）と読む側は同じ版でなければならない（違うと中緯度で最大 0.128°＝14 km ずれる）。束の目録（index.json）の lat がその束の版＝読み口が突き合わせて、違えば止める。
// 版はプロセス（頁・worker）に 1 つ：組む時の定数 __HPX_AUTHALIC__（vite の define）＞ 環境変数 HPX_AUTHALIC=1（Node の焼き器・worker_threads にも届く）＞ 既定（geodetic）。
// 途中で変える口（setHpxAuthalic）は検定用＝シェーダの文（HPX_LAT_WGSL）は読み込んだ時の版で固まる。
declare const __HPX_AUTHALIC__: boolean | undefined;
let authalic: boolean = typeof __HPX_AUTHALIC__ !== "undefined" ? !!__HPX_AUTHALIC__
	: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.HPX_AUTHALIC === "1";
/** いまの緯度の版が authalic（等積緯度）か */
export const hpxIsAuthalic = (): boolean => authalic;
/** 緯度の版の名前＝束の目録（index.json）の lat に書く値 */
// 球（月）では等積緯度＝測地緯度＝どちらの版でも同じ z ＝目録には "authalic" と書き、束の lat は問わない（2026-12-21・月の頁は ORTHO_ELLIPSOID=MOON だけで組める）
export const hpxLatMode = (): "geodetic" | "authalic" => authalic || ELLIPSOID.f === 0 ? "authalic" : "geodetic";
/** 緯度の版を切り替える（検定用。動いている頁では呼ばない＝worker とシェーダに届かない） */
export function setHpxAuthalic(on: boolean): void { authalic = on; }
/** 束の目録の lat（無ければ geodetic）と ellipsoid（無ければ地球）がいまの版・楕円体と合うか。合わなければ読み口が投げる文を返す（合えば null）。
 *  楕円体は天体だけ見る＝WGS84 と GRS80 は同じ（差 0.07 mm）・月（MOON）の束を地球の頁で読まない（逆も）。 */
export function hpxLatMismatch(lat: unknown, ellipsoid?: unknown): string | null {
	const e = ellipsoid == null ? "WGS84" : parseEllipsoidName(ellipsoid);   // 天体を先に見る（違う天体の束は緯度の版より先に止める）
	if (!e) return `EqualTiles: unknown ellipsoid ${JSON.stringify(ellipsoid)} in this bundle`;
	if (!sameBody(e, ellipsoidName())) return `EqualTiles: this bundle is baked on ${e} but this build reads ${ellipsoidName()}`;
	const have = lat === "authalic" ? "authalic" : "geodetic", want = hpxLatMode();
	return have === want || ELLIPSOID.f === 0 ? null : `EqualTiles: this bundle is baked with ${have} latitude but this build reads ${want} latitude`;
}
// 等積緯度 ξ ⇄ 測地緯度 φ（地図の楕円体＝既定 WGS84・ellipsoid.ts）。定義は sin ξ＝q(φ)/q_p・q(φ)＝(1−e²)[sinφ/(1−e² sin²φ) ＋ atanh(e sinφ)/e]（Snyder 1987 式 3-11・3-12）。
// 使うのは sin の級数 4 項（定義の式を数値で展開した係数＝tests/healpix-authalic.mjs が定義の式と突き合わせる・差 2×10⁻¹³ rad＝1 µm 未満・往復は 10⁻¹³ 度）。
// 級数にする訳＝極の際で桁が落ちない（asin(q/q_p) は極で落ちる）・Python（焼き器）と WGSL（f32）へ同じ式のまま写せる。
// 係数は楕円体ごと（ellipsoid.ts・既定 WGS84・GRS80 も選べる 2026-12-20）。GRS80 の係数は定義の式を 30 桁でフーリエ展開した値（tests/healpix-authalic.mjs が定義と突き合わせる）。
// WGS84 と GRS80 の差は最大 1.1×10⁻¹¹ rad＝地面で 0.07 mm＝束はどちらで読んでも同じ。
/** 楕円体ごとの級数の係数 */
export const HPX_AUTH_COEFS: Readonly<Record<EllipsoidName, { fwd: readonly number[]; inv: readonly number[] }>> = {
	WGS84: { fwd: [-0.0022392098386785, 0.0000021308606512693746, -2.5592576170105476e-9, 3.3701305628530044e-12],
		inv: [0.0022392089963541137, 0.000002883197804937909, 5.086220665351937e-9, 1.0201876552175052e-11] },
	GRS80: { fwd: [-0.002239209849674468, 2.130860672252004e-6, -2.559257724119757e-9, 3.3701965917368893e-12],
		inv: [0.0022392090073499824, 2.883197833177681e-6, 5.086220814938956e-9, 1.0201812520745118e-11] },
	MOON: { fwd: [0, 0, 0, 0], inv: [0, 0, 0, 0] },   // 球＝等積緯度は測地緯度そのもの（2026-12-21）
	// 火星（IAU 2015・1/169.89・2026-12-22）：定義の式を 40 桁でフーリエ展開した値（5 項目は 8×10⁻¹⁴ rad＝0.3 µm で切る）
	MARS: { fwd: [-0.0039363547353428676, 6.5847068112897664e-6, -1.3901691161725328e-8, 3.2179222032972262e-11],
		inv: [0.0039363501583690928, 8.9101603421374351e-6, 2.7632438415482466e-8, 9.7434848130265585e-11] },
	MERCURY: { fwd: [0, 0, 0, 0], inv: [0, 0, 0, 0] },   // 球（2026-12-22）
	VENUS: { fwd: [0, 0, 0, 0], inv: [0, 0, 0, 0] },
};
/** ξ − φ＝Σ HPX_AUTH_FWD[k]·sin(2(k+1)φ)（rad）。いまの楕円体の係数 */
export const HPX_AUTH_FWD: readonly number[] = HPX_AUTH_COEFS[ellipsoidName()].fwd;
/** φ − ξ＝Σ HPX_AUTH_INV[k]·sin(2(k+1)ξ)（rad）。いまの楕円体の係数 */
export const HPX_AUTH_INV: readonly number[] = HPX_AUTH_COEFS[ellipsoidName()].inv;
// sin 2a・4a・6a・8a を sin 2a と cos 2a の 2 回から倍角で（2026-12-18・M1 の worker で 3.6%＝基図の頂点ごとに 4 回 sin を引いていた。差は 1e-16 rad ほど）
const ser = (c: readonly number[], a: number): number => {
	const s2 = Math.sin(2 * a), c2 = Math.cos(2 * a), s4 = 2 * s2 * c2, c4 = 1 - 2 * s2 * s2, s6 = s4 * c2 + c4 * s2, s8 = 2 * s4 * c4;
	return a + c[0] * s2 + c[1] * s4 + c[2] * s6 + c[3] * s8;
};
/** 測地緯度（度）→ 等積緯度（度）。版によらない */
export const authalicLat = (lat: number): number => ser(HPX_AUTH_FWD, lat * D2R) * R2D;
/** 等積緯度（度）→ 測地緯度（度）。版によらない */
export const geodeticLatOfAuthalic = (xi: number): number => ser(HPX_AUTH_INV, xi * D2R) * R2D;
/** 測地緯度（度）→ HEALPix に渡す緯度（度）＝いまの版が authalic なら等積緯度・geodetic ならそのまま。式を自前で持つ所（面を決め打ちにした写し・シェーダの JS 版）はこれを通す */
export const hpxLat = (lat: number): number => authalic ? authalicLat(lat) : lat;
/** hpxLat の逆 */
export const hpxLatInv = (lat: number): number => authalic ? geodeticLatOfAuthalic(lat) : lat;
/** 測地緯度（度・±90 に切る）→ z（HEALPix の sin 緯度）。いまの版で */
export const hpxLatToZ = (lat: number): number => Math.sin(hpxLat(Math.max(-90, Math.min(90, lat))) * D2R);
/** z → 測地緯度（度）。いまの版で */
export const hpxZToLat = (z: number): number => hpxLatInv(Math.asin(Math.max(-1, Math.min(1, z))) * R2D);
/** WGSL：fn hpxLat(lat 度) -> 度（いまの版・f32 では 3 項で足りる）。読み込んだ時の版で固まる。name＝関数の名前（1 つのシェーダに 2 度入る時に変える） */
export const hpxLatWgsl = (name = "hpxLat"): string => authalic
	? `fn ${name}(lat: f32) -> f32 { let p = lat * 0.017453292519943295; return lat + (${HPX_AUTH_FWD[0]} * sin(2.0 * p) + ${HPX_AUTH_FWD[1]} * sin(4.0 * p) + ${HPX_AUTH_FWD[2].toExponential(9)} * sin(6.0 * p)) * 57.29577951308232; }\n`
	: `fn ${name}(lat: f32) -> f32 { return lat; }\n`;
/** GLSL 版（packages/equal の WebGL2 の描き手） */
export const hpxLatGlsl = (): string => authalic
	? `float hpxLat(float lat) { float p = lat * 0.017453292519943295; return lat + (${HPX_AUTH_FWD[0]} * sin(2.0 * p) + ${HPX_AUTH_FWD[1]} * sin(4.0 * p) + ${HPX_AUTH_FWD[2].toExponential(9)} * sin(6.0 * p)) * 57.29577951308232; }\n`
	: "float hpxLat(float lat) { return lat; }\n";

/** 扱える最大の order（face·4^k が 2^53 未満＝番号が整数で持てる） */
export const HPX_MAX_ORDER = 24;

/** 面と面内の座標（x, y ∈ [0,1)） */
export interface HpxXYF { face: number; x: number; y: number }
/** タイル（またはセル）の番地：面と面内の整数座標（0..2^order−1） */
export interface HpxCell { face: number; ix: number; iy: number }
/** タイルの番地 */
export interface HpxTile { order: number; npix: number }

// 13 bit を 1 つおきに広げる（→ 26 bit）。番号は 32 bit を超える＝下 13 bit と上の桁を別々に広げて掛け算で繋ぐ（ビット演算は 32 bit まで）
const spread13 = (v: number): number => {
	v = (v | (v << 8)) & 0x00ff00ff; v = (v | (v << 4)) & 0x0f0f0f0f; v = (v | (v << 2)) & 0x33333333; return (v | (v << 1)) & 0x55555555;
};
const squash26 = (v: number): number => {
	v &= 0x55555555; v = (v | (v >> 1)) & 0x33333333; v = (v | (v >> 2)) & 0x0f0f0f0f; v = (v | (v >> 4)) & 0x00ff00ff; return (v | (v >> 8)) & 0x1fff;
};
const P26 = 0x4000000;   // 2^26

/** (ix, iy) → 面内の NESTED 番号（ix が偶数位・iy が奇数位）。ix, iy < 2^24 */
export function interleave(ix: number, iy: number): number {
	const lo = spread13(ix & 0x1fff) | (spread13(iy & 0x1fff) << 1), hi = spread13(ix >>> 13) | (spread13(iy >>> 13) << 1);
	return hi * P26 + lo;
}
/** 面内の NESTED 番号 → [ix, iy] */
export function deinterleave(n: number, out: { [i: number]: number } = [0, 0]): { [i: number]: number } {
	const lo = n % P26, hi = Math.floor(n / P26);
	out[0] = squash26(lo) | (squash26(hi) << 13); out[1] = squash26(lo >>> 1) | (squash26(hi >>> 1) << 13);
	return out;
}

/** (z＝sin 緯度, φ＝東経 rad) → 面と面内の座標。healpix_base loc2pix の連続版 */
export function locToXYF(z: number, phi: number, out: HpxXYF = { face: 0, x: 0, y: 0 }): HpxXYF {
	const za = Math.abs(z);
	let tt = (phi * 2 / Math.PI) % 4; if (tt < 0) tt += 4; if (tt >= 4) tt = 0;
	if (za <= 2 / 3) {   // 赤道帯
		const jP = 0.5 + tt - 0.75 * z, jM = 0.5 + tt + 0.75 * z, ifp = Math.floor(jP), ifm = Math.floor(jM);
		out.face = ifp === ifm ? (ifp | 4) : ifp < ifm ? ifp : ifm + 8;
		out.x = jM - ifm; out.y = 1 - (jP - ifp);
	} else {   // 極の冠
		const ntt = Math.min(3, Math.floor(tt)), tp = tt - ntt, tmp = Math.sqrt(3 * (1 - za));
		const jP = tp * tmp, jM = (1 - tp) * tmp;
		if (z > 0) { out.face = ntt; out.x = 1 - jM; out.y = 1 - jP; } else { out.face = ntt + 8; out.x = jP; out.y = jM; }
	}
	// 面の縁ちょうど（丸めで 1 や負になる）を面の内側へ
	out.x = out.x < 0 ? 0 : out.x >= 1 ? 1 - 2 ** -53 : out.x; out.y = out.y < 0 ? 0 : out.y >= 1 ? 1 - 2 ** -53 : out.y;
	return out;
}
/** 面と面内の座標 → [z, φ]（φ ∈ [0, 2π)）。healpix_base xyf2loc。
 *  面の外へ少しはみ出した (x, y) も受ける（2026-12-06・面の境をまたぐ建物を切らずに持つ＝healpixvt.ts の toFace の逆）：
 *  赤道の面（4〜7）は外でも赤道帯の式のまま・冠の面は jr で式を選ぶ（＝z が 2/3 を超えるかどうかと同じ）・経度の巻き戻しは 8·nr（冠の式で西へはみ出した時）。面の中の値は変わらない */
export function xyfToLoc(face: number, x: number, y: number, out: { [i: number]: number } = [0, 0]): { [i: number]: number } {
	const jr = JRLL[face] - x - y, eq = face >= 4 && face < 8;
	let nr: number, z: number;
	if (jr < 1 && !eq) { nr = jr; z = 1 - nr * nr / 3; } else if (jr > 3 && !eq) { nr = 4 - jr; z = nr * nr / 3 - 1; } else { nr = 1; z = (2 - jr) * 2 / 3; }
	let tmp = JPLL[face] * nr + x - y;
	if (tmp < 0) tmp += 8 * nr; if (tmp >= 8 * nr) tmp -= 8 * nr;
	out[0] = z; out[1] = nr < 1e-15 ? 0 : (Math.PI / 4) * tmp / nr;
	return out;
}

/** 経緯度（度・測地緯度） → 面と面内の座標 */
export function lonLatToXYF(lon: number, lat: number, out?: HpxXYF): HpxXYF {
	let phi = (lon * D2R) % TWO_PI; if (phi < 0) phi += TWO_PI;
	return locToXYF(hpxLatToZ(lat), phi, out);
}
/** 面と面内の座標 → [経度, 測地緯度]（度・経度 ∈ [−180, 180)） */
export function xyfToLonLat(face: number, x: number, y: number, out: { [i: number]: number } = [0, 0]): { [i: number]: number } {
	xyfToLoc(face, x, y, out);
	const z = out[0], lon = out[1] * R2D;
	out[0] = lon >= 180 ? lon - 360 : lon; out[1] = hpxZToLat(z);
	return out;
}

/** 面と整数座標 → NESTED 番号 */
export const nestOf = (order: number, face: number, ix: number, iy: number): number => face * 4 ** order + interleave(ix, iy);
/** NESTED 番号 → 面と整数座標 */
export function cellOf(order: number, npix: number, out: HpxCell = { face: 0, ix: 0, iy: 0 }): HpxCell {
	const per = 4 ** order, face = Math.floor(npix / per), xy = deinterleave(npix - face * per);
	out.face = face; out.ix = xy[0]; out.iy = xy[1];
	return out;
}
/** 経緯度（度） → その点を含む order のタイル（セル）の NESTED 番号。healpy.ang2pix(nest=True, lonlat=True) と同じ */
export function lonLatToNest(lon: number, lat: number, order: number): number {
	const f = lonLatToXYF(lon, lat), n = 2 ** order;
	return nestOf(order, f.face, Math.min(n - 1, Math.floor(f.x * n)), Math.min(n - 1, Math.floor(f.y * n)));
}
/** タイル（セル）の中心 → [経度, 緯度]（度） */
export function nestToLonLat(order: number, npix: number, out?: { [i: number]: number }): { [i: number]: number } {
	const c = cellOf(order, npix), n = 2 ** order;
	return xyfToLonLat(c.face, (c.ix + 0.5) / n, (c.iy + 0.5) / n, out);
}
/** order のタイル（セル）の総数＝12·4^order */
export const hpxCount = (order: number): number => 12 * 4 ** order;
/** 親（order−1）の番号 */
export const hpxParent = (npix: number): number => Math.floor(npix / 4);
/** 子（order+1）の番号 4 つ（子 i は列 (i&1)・行 (i>>1) の象限） */
export const hpxChildren = (npix: number): [number, number, number, number] => [npix * 4, npix * 4 + 1, npix * 4 + 2, npix * 4 + 3];

/** タイルの隅の経緯度＝[南, 東, 北, 西] の順に [lon, lat]（反時計回り＝東経が右の地図で）。極を隅に持つタイルの極は経度 0 */
export function hpxCorners(order: number, npix: number): [number, number][] {
	const c = cellOf(order, npix), n = 2 ** order, x0 = c.ix / n, y0 = c.iy / n, d = 1 / n;
	return [[x0, y0], [x0 + d, y0], [x0 + d, y0 + d], [x0, y0 + d]].map(([x, y]) => { const ll = xyfToLonLat(c.face, x, y); return [ll[0], ll[1]] as [number, number]; });
}
/** タイルの縁を 1 辺 step 分割でなぞる（南 → 東 → 北 → 西 → 南の手前まで・4·step 点）。縁は大円でも緯線でもない曲線＝被覆の判定とメッシュ用 */
export function hpxBoundary(order: number, npix: number, step = 1): [number, number][] {
	const c = cellOf(order, npix), n = 2 ** order, x0 = c.ix / n, y0 = c.iy / n, d = 1 / n, out: [number, number][] = [];
	const put = (x: number, y: number): void => { const ll = xyfToLonLat(c.face, x, y); out.push([ll[0], ll[1]]); };
	for (let i = 0; i < step; i++) put(x0 + d * i / step, y0);
	for (let i = 0; i < step; i++) put(x0 + d, y0 + d * i / step);
	for (let i = 0; i < step; i++) put(x0 + d - d * i / step, y0 + d);
	for (let i = 0; i < step; i++) put(x0, y0 + d - d * i / step);
	return out;
}

// 面をまたぐ隣（healpix_base neighbors の表）。行＝ずれの向き（3·(y のずれ+1) + (x のずれ+1)）・列＝面
const NB_FACE = [
	[8, 9, 10, 11, -1, -1, -1, -1, 10, 11, 8, 9],     // 南
	[5, 6, 7, 4, 8, 9, 10, 11, 9, 10, 11, 8],         // 南東
	[-1, -1, -1, -1, 5, 6, 7, 4, -1, -1, -1, -1],     // 東
	[4, 5, 6, 7, 11, 8, 9, 10, 11, 8, 9, 10],         // 南西
	[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],           // 同じ面
	[1, 2, 3, 0, 0, 1, 2, 3, 5, 6, 7, 4],             // 北東
	[-1, -1, -1, -1, 7, 4, 5, 6, -1, -1, -1, -1],     // 西
	[3, 0, 1, 2, 3, 0, 1, 2, 4, 5, 6, 7],             // 北西
	[2, 3, 0, 1, -1, -1, -1, -1, 0, 1, 2, 3],         // 北
];
const NB_SWAP = [[0, 0, 3], [0, 0, 6], [0, 0, 0], [0, 0, 5], [0, 0, 0], [5, 0, 0], [0, 0, 0], [6, 0, 0], [3, 0, 0]];
/** 面の外へ 1 面ぶんまではみ出た整数座標（−n ≤ ix, iy < 2n・n＝2^order）を、隣の面の座標へ畳む。隣が無い（冠の面の東西の角の先・赤道の面の南北の角の先＝そこは 3 面しか集まらない）＝null。
 *  タイルの縁取り（隣のタイルの 1 画素を借りる）と neighbors の共通の部品 */
export function hpxWrap(order: number, face: number, ix: number, iy: number, out: HpxCell = { face: 0, ix: 0, iy: 0 }): HpxCell | null {
	const n = 2 ** order;
	let nb = 4;
	if (ix < 0) { ix += n; nb -= 1; } else if (ix >= n) { ix -= n; nb += 1; }
	if (iy < 0) { iy += n; nb -= 3; } else if (iy >= n) { iy -= n; nb += 3; }
	const f = NB_FACE[nb][face];
	if (f < 0) return null;
	const bits = NB_SWAP[nb][face >> 2];
	if (bits & 1) ix = n - ix - 1;
	if (bits & 2) iy = n - iy - 1;
	if (bits & 4) { const t = ix; ix = iy; iy = t; }
	out.face = f; out.ix = ix; out.iy = iy;
	return out;
}
const NB_DX = [-1, -1, 0, 1, 1, 1, 0, -1], NB_DY = [0, 1, 1, 1, 0, -1, -1, -1];
/** 8 近傍の番号＝[南西, 西, 北西, 北, 北東, 東, 南東, 南]（healpy.get_all_neighbours(nest=True) と同じ順）。隣が無い向きは −1。
 *  order ≤ 14（面内の番号が 28 bit）は番号のビットのまま求める（2026-12-08・約 4 倍速）：面内の隣＝マスク付きの足し算（x+1＝((c|MY)+1)&MX）・
 *  面の境＝折り返した値に x の反転（c^MX）・y の反転（c^MY）・x と y の入れ替え（偶数位と奇数位の交換）＝HEALPix の公式実装の invLSB／invMSB／swapLSBMSB と同じ演算。
 *  変換が要るのは冠の中の境（N 面どうし・S 面どうし）だけ（NB_SWAP）。それより細かい段は座標へ展開して hpxWrap */
export function hpxNeighbors(order: number, npix: number): number[] {
	if (order <= 14) return neighborsBits(order, npix);
	return hpxNeighborsWrap(order, npix);
}
/** 8 近傍の素朴な版（座標へ展開 → hpxWrap → 番号）＝ビット版の検定の基準・order > 14 の道 */
export function hpxNeighborsWrap(order: number, npix: number): number[] {
	const c = cellOf(order, npix), w: HpxCell = { face: 0, ix: 0, iy: 0 }, out: number[] = [];
	for (let i = 0; i < 8; i++) out.push(hpxWrap(order, c.face, c.ix + NB_DX[i], c.iy + NB_DY[i], w) ? nestOf(order, w.face, w.ix, w.iy) : -1);
	return out;
}
function neighborsBits(order: number, npix: number): number[] {
	const bits = 2 * order, per = 2 ** bits, face = Math.floor(npix / per), m = (npix - face * per) | 0;
	const mask = 2 ** bits - 1, MX = 0x55555555 & mask, MY = 0xaaaaaaaa & mask;
	const x = m & MX, y = m & MY, xp = ((m | MY) + 1) & MX, xm = (x - 1) & MX, yp = ((m | MX) + 1) & MY, ym = (y - 1) & MY;
	const ox = x === MX, ux = x === 0, oy = y === MY, uy = y === 0, out: number[] = [];
	for (let i = 0; i < 8; i++) {
		const dx = NB_DX[i], dy = NB_DY[i];
		let c = (dx > 0 ? xp : dx < 0 ? xm : x) | (dy > 0 ? yp : dy < 0 ? ym : y);
		const nb = 4 + (dx > 0 && ox ? 1 : dx < 0 && ux ? -1 : 0) + (dy > 0 && oy ? 3 : dy < 0 && uy ? -3 : 0);
		if (nb === 4) { out.push(face * per + c); continue; }
		const f = NB_FACE[nb][face];
		if (f < 0) { out.push(-1); continue; }
		const b = NB_SWAP[nb][face >> 2];
		if (b & 1) c ^= MX;
		if (b & 2) c ^= MY;
		if (b & 4) c = ((c & MX) << 1) | ((c & MY) >>> 1);
		out.push(f * per + c);
	}
	return out;
}

/** タイルの番号鍵＝HEALPix の UNIQ（4·4^order + npix）。order を跨いで一意＝ Set/Map の鍵（メルカトルの tileId に当たる） */
export const hpxId = (order: number, npix: number): number => 4 * 4 ** order + npix;
/** UNIQ → タイルの番地 */
export function hpxOfId(id: number): HpxTile {
	let order = 0, base = 4;
	while (base * 4 <= id) { base *= 4; order++; }
	return { order, npix: id - base };
}
/** HiPS の置き場の相対パス＝Norder{k}/Dir{⌊npix/10000⌋·10000}/Npix{npix}.{ext} */
export const hpxPath = (order: number, npix: number, ext: string): string => `Norder${order}/Dir${Math.floor(npix / 10000) * 10000}/Npix${npix}.${ext}`;

/** タイル（幅 W）の画素 (col, row) の中心 → [経度, 緯度]（度）。ss 倍の副標本なら col, row に小数を渡す */
export function hpxPixelLonLat(order: number, cell: HpxCell, W: number, col: number, row: number, out?: { [i: number]: number }): { [i: number]: number } {
	const n = 2 ** order;
	return xyfToLonLat(cell.face, (cell.ix + (col + 0.5) / W) / n, (cell.iy + (row + 0.5) / W) / n, out);
}

/** 取る順を画面の中心から（2026-12-10・Kenji「中心からだと綺麗」）：タイルの中心と地図の中心の角距離が近い順に並べ替える（その場で）。
 *  同じ距離なら細かい段が先。基図（healpix-vt-flow）と地面の標高（hpxground）の両方が使う */
export function hpxSortFromCenter<T extends HpxTile>(tiles: T[], center: readonly [number, number]): T[] {
	if (tiles.length < 2) return tiles;
	const r = Math.PI / 180, la0 = center[1] * r, c0 = Math.cos(la0);
	const d = new Map<T, number>();
	for (const t of tiles) {
		const [lon, lat] = nestToLonLat(t.order, t.npix) as number[];
		const s1 = Math.sin((lat * r - la0) / 2), s2 = Math.sin((lon - center[0]) * r / 2);
		const a = 2 * Math.asin(Math.min(1, Math.sqrt(s1 * s1 + c0 * Math.cos(lat * r) * s2 * s2))) / r;
		d.set(t, Math.max(0, a - 29.3 / 2 ** t.order));   // 縁までの距離（度）：傾けた奥の粗い大きなタイルは中心が遠くても手前の縁は近い（Kenji 2026-12-11）
	}
	return tiles.sort((a, b) => d.get(a)! - d.get(b)! || b.order - a.order);
}
