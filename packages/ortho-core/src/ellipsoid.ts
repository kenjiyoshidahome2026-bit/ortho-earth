// 地図の楕円体（WGS84／GRS80）。既定は WGS84、GRS80 も選べる（2026-12-20・Kenji「既定は WGS84 で、GRS80 も選べる形」・国土地理院から測量法上 GRS80 への対応を求められて）。
// 2 つは赤道半径 a が同じ（6378137 m）で、扁平率の逆数だけが違う（298.257223563／298.257222101）。極半径の差は 0.1 mm、
// 等積緯度の差は全緯度で最大 1.1×10⁻¹¹ rad（地面の上で 0.07 mm）＝タイルの刻みよりずっと小さい。束（焼いたタイル）は どちらで読んでも同じ。
//
// 楕円体はプロセス（頁・worker）に 1 つ：組む時の定数 __ORTHO_ELLIPSOID__（vite の define）＞ 環境変数 ORTHO_ELLIPSOID=GRS80（Node の焼き器・worker_threads にも届く）＞ 既定（WGS84）。
// 途中で切り替える口は作らない（worker とシェーダに届かせるのが危ない・healpix.ts の緯度の版と同じ考え）。
//
// ここの楕円体を使うのは「地図の楕円体」＝楕円体表示の b/a・測地線と面積・HEALPix の等積緯度・HEALPix の ECEF。
// 形式が WGS84 と決めている座標（3D Tiles・glTF・CZML の ECEF、SGP4 の軌道、EPSG の CRS の定義）は WGS84 のまま（その形式の仕様どおり）。
declare const __ORTHO_ELLIPSOID__: string | undefined;

export type EllipsoidName = "WGS84" | "GRS80" | "Moon";
export interface Ellipsoid { name: EllipsoidName; a: number; invF: number; f: number; b: number; e2: number }

const make = (name: EllipsoidName, a: number, invF: number): Ellipsoid => {
	const f = 1 / invF;
	return Object.freeze({ name, a, invF, f, b: a * (1 - f), e2: f * (2 - f) });
};
/** 選べる楕円体（WGS84＝NIMA TR8350.2・GRS80＝IUGG 1979／測量法施行令の世界測地系・Moon＝月の球） */
// Moon（2026-12-21・Kenji「WGS84／GRS80 を作っているので、球体持たせる」）＝IAU の月の平均半径 1737.4 km の球（扁平率 0）。
//   LOLA・SLDEM・SVS CGI Moon Kit の基準球と同じ。球では等積緯度＝測地緯度＝asin(z)（級数の係数は全部 0）＝月の束は authalic と書いても geodetic と書いても同じ。
//   体固定の座標は IAU の月（平均地球方向・東経が正）＝packages/ephem の orientation("moon") と同じ約束。
export const ELLIPSOIDS: Readonly<Record<EllipsoidName, Ellipsoid>> = Object.freeze({
	WGS84: make("WGS84", 6378137, 298.257223563),
	GRS80: make("GRS80", 6378137, 298.257222101),
	Moon: make("Moon", 1737400, Infinity),
});
/** 地球の楕円体どうし（WGS84・GRS80）は束を互いに読める（差 0.07 mm）。違う天体（地球と月）は読めない */
export const ellipsoidBody = (name: EllipsoidName): "earth" | "moon" => name === "Moon" ? "moon" : "earth";

/** 名前（大文字小文字・"WGS 84"・"GRS 1980" などの書き方を許す）→ 楕円体の名前。分からなければ null */
export function parseEllipsoidName(s: unknown): EllipsoidName | null {
	if (typeof s !== "string") return null;
	const k = s.toUpperCase().replace(/[\s_-]/g, "");
	if (k === "WGS84" || k === "WGS1984") return "WGS84";
	if (k === "GRS80" || k === "GRS1980") return "GRS80";
	if (k === "MOON" || k === "IAUMOON" || k === "MOONSPHERE") return "Moon";
	return null;
}

const pick = (): EllipsoidName => {
	const raw = typeof __ORTHO_ELLIPSOID__ !== "undefined" ? __ORTHO_ELLIPSOID__
		: (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.ORTHO_ELLIPSOID;
	if (raw == null || raw === "") return "WGS84";
	const n = parseEllipsoidName(raw);
	if (!n) throw new Error(`ORTHO_ELLIPSOID: unknown ellipsoid "${raw}" (use WGS84, GRS80 or Moon)`);
	return n;
};

/** いまの地図の楕円体 */
export const ELLIPSOID: Ellipsoid = ELLIPSOIDS[pick()];
/** いまの地図の楕円体の名前＝束の目録（index.json）の ellipsoid に書く値 */
export const ellipsoidName = (): EllipsoidName => ELLIPSOID.name;
/** b/a（楕円体表示の世界＝β 単位球 × diag(1, b/a, 1)） */
export const ELL_AXIS_RATIO: number = 1 - ELLIPSOID.f;
