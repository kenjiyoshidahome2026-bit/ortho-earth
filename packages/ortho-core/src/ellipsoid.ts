// 地図の楕円体（WGS84／GRS80）。既定は WGS84、GRS80 も選べる（2026-12-20・Kenji「既定は WGS84 で、GRS80 も選べる形」・国土地理院から測量法上 GRS80 への対応を求められて）。
// 2 つは赤道半径 a が同じ（6378137 m）で、扁平率の逆数だけが違う（298.257223563／298.257222101）。極半径の差は 0.1 mm、
// 等積緯度の差は全緯度で最大 1.1×10⁻¹¹ rad（地面の上で 0.07 mm）＝タイルの刻みよりずっと小さい。束（焼いたタイル）は どちらで読んでも同じ。
//
// 楕円体はプロセス（頁・worker）に 1 つ：組む時の定数 __ORTHO_ELLIPSOID__（vite の define）＞ 環境変数 ORTHO_ELLIPSOID=GRS80（Node の焼き器・worker_threads にも届く）＞ 既定（WGS84）。
// 途中で切り替える口は作らない（worker とシェーダに届かせるのが危ない・healpix.ts の緯度の版と同じ考え）。
//
// ここの楕円体を使うのは「地図の楕円体」＝楕円体表示の b/a・測地線と面積・HEALPix の等積緯度・HEALPix の ECEF。
// 球（扁平率 0）も同じ口で持つ（2026-12-21・Kenji「WGS84／GRS80 を作っているので、球体も持たせる」）：MOON＝月の IAU の基準球（半径 1737.4 km・IAU WGCCRE 2015）。
//   球では等積緯度＝測地緯度（級数の係数が全部 0）・b/a＝1。月の束はこの楕円体で焼いて、目録の ellipsoid に "MOON" と書く。
// MARS＝火星の IAU の基準楕円体（赤道 3396.19 km・極 3376.20 km・扁平率 1/169.89・IAU WGCCRE 2015＝USGS の火星図と同じ・2026-12-22 Kenji「火星の HEALPix も揃えよう」）。
//   緯度は測地（planetographic）＝等積緯度の級数は地球と同じ形（係数は healpix.ts）。元の多くは惑星中心緯度（planetocentric）＝焼き器が tanψ＝(b/a)² tanφ で直す。
// MERCURY＝水星の球（半径 2439.4 km＝MESSENGER の DEM の基準球・USGS）・VENUS＝金星の球（半径 6051.8 km＝IAU・Magellan の高さは 6051.0 km からなので焼き器が −800 m する）（2026-12-22 Kenji「データが小さいので、HF/R2共に焼いて」）。
// 形式が WGS84 と決めている座標（3D Tiles・glTF・CZML の ECEF、SGP4 の軌道、EPSG の CRS の定義）は WGS84 のまま（その形式の仕様どおり）。
declare const __ORTHO_ELLIPSOID__: string | undefined;

export type EllipsoidName = "WGS84" | "GRS80" | "MOON" | "MARS" | "MERCURY" | "VENUS";
export interface Ellipsoid { name: EllipsoidName; a: number; invF: number; f: number; b: number; e2: number }

const make = (name: EllipsoidName, a: number, invF: number): Ellipsoid => {
	const f = invF === Infinity ? 0 : 1 / invF;   // 球＝invF Infinity
	return Object.freeze({ name, a, invF, f, b: a * (1 - f), e2: f * (2 - f) });
};
/** 選べる楕円体（WGS84＝NIMA TR8350.2・GRS80＝IUGG 1979／測量法施行令の世界測地系） */
export const ELLIPSOIDS: Readonly<Record<EllipsoidName, Ellipsoid>> = Object.freeze({
	WGS84: make("WGS84", 6378137, 298.257223563),
	GRS80: make("GRS80", 6378137, 298.257222101),
	MOON: make("MOON", 1737400, Infinity),
	MARS: make("MARS", 3396190, 3396190 / (3396190 - 3376200)),   // b＝3376200 m（IAU 2015）
	MERCURY: make("MERCURY", 2439400, Infinity),
	VENUS: make("VENUS", 6051800, Infinity),
});
/** 楕円体が球（扁平率 0）か */
export const isSphere = (e: Ellipsoid): boolean => e.f === 0;
/** 楕円体の天体（WGS84・GRS80＝地球・他は名前がそのまま天体） */
export const bodyOf = (n: EllipsoidName): "EARTH" | Exclude<EllipsoidName, "WGS84" | "GRS80"> => n === "WGS84" || n === "GRS80" ? "EARTH" : n;
/** 同じ天体の楕円体か（WGS84 と GRS80 は同じ地球＝束はどちらで読んでも同じ・MOON・MARS・MERCURY・VENUS は別）。名前は parseEllipsoidName が分かる書き方 */
export function sameBody(a: EllipsoidName, b: EllipsoidName): boolean { return bodyOf(a) === bodyOf(b); }

/** 名前（大文字小文字・"WGS 84"・"GRS 1980" などの書き方を許す）→ 楕円体の名前。分からなければ null */
export function parseEllipsoidName(s: unknown): EllipsoidName | null {
	if (typeof s !== "string") return null;
	const k = s.toUpperCase().replace(/[\s_-]/g, "");
	if (k === "WGS84" || k === "WGS1984") return "WGS84";
	if (k === "GRS80" || k === "GRS1980") return "GRS80";
	if (k === "MOON" || k === "IAUMOON" || k === "IAUMOON2015") return "MOON";
	if (k === "MARS" || k === "IAUMARS" || k === "IAUMARS2015") return "MARS";
	if (k === "MERCURY" || k === "IAUMERCURY") return "MERCURY";
	if (k === "VENUS" || k === "IAUVENUS" || k === "IAUVENUS2015") return "VENUS";
	return null;
}

const pick = (): EllipsoidName => {
	const raw = typeof __ORTHO_ELLIPSOID__ !== "undefined" ? __ORTHO_ELLIPSOID__
		: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.ORTHO_ELLIPSOID;
	if (raw == null || raw === "") return "WGS84";
	const n = parseEllipsoidName(raw);
	if (!n) throw new Error(`ORTHO_ELLIPSOID: unknown ellipsoid "${raw}" (use WGS84, GRS80, MOON, MARS, MERCURY or VENUS)`);
	return n;
};

/** いまの地図の楕円体 */
export const ELLIPSOID: Ellipsoid = ELLIPSOIDS[pick()];
/** いまの地図の楕円体の名前＝束の目録（index.json）の ellipsoid に書く値 */
export const ellipsoidName = (): EllipsoidName => ELLIPSOID.name;
/** b/a（楕円体表示の世界＝β 単位球 × diag(1, b/a, 1)） */
export const ELL_AXIS_RATIO: number = 1 - ELLIPSOID.f;

// ---- 天体の大きさ（2026-12-21・月の頁）。描画・タイルの段・標高の読み口に散っていた地球の半径の決め打ちの正本。
// 地球（WGS84／GRS80）は今までの値のまま＝ビット同値（平均半径 6371008.8・球の世界単位 6371000・赤道半径 6378137・赤道一周 40075016.686）。
// 月（球）はどれも 1737400 m（一周＝2π×1737400）。「z」は角度の段（画面 1 画素＝一周の 1/(256·2^z)）のまま＝同じ z で見える範囲の角度は地球と同じ・m は天体の大きさに比例
// 火星は平均半径 3389500 m（IAU 2015）・赤道一周＝2π×3396190。水星・金星は月と同じ球（どれも半径 a）
const EARTH = bodyOf(ELLIPSOID.name) === "EARTH", MARS = ELLIPSOID.name === "MARS";
/** 平均半径（MapLibre と同じ 6371008.8・HEALPix の面の辺の換算）[m] */
export const BODY_MEAN_R_M: number = EARTH ? 6371008.8 : MARS ? 3389500 : ELLIPSOID.a;
/** 球表示の世界単位（単位球 1 ＝この m）[m] */
export const BODY_SPHERE_M: number = EARTH ? 6371000 : MARS ? 3389500 : ELLIPSOID.a;
/** 赤道半径 a [m] */
export const BODY_A_M: number = ELLIPSOID.a;
/** 赤道一周（ウェブメルカトルの z の換算と同じ値）[m] */
export const BODY_CIRC_M: number = EARTH ? 40075016.686 : 2 * Math.PI * ELLIPSOID.a;
