// 太陽系圏（z<1）の共通の式＝main の 2D の絵（solarsky.ts）と render worker の 3D の天体（solar-bodies-gpu.ts）が同じ物を使う（DOM なし）。
// 世界系＝engine と同じ「地球固定・単位球（1＝地球半径）・y＝北極」（β 空間）。天体は 黄道→赤道→GMST 回転 で持ち込む（STARS_VS が星に掛けている回転と同式）。
import { bodyPos, satPos, satById, EPS, AU_KM } from "@ortho-earth/ephem";
import { gmstAt } from "@ortho-earth/ephem/sun";

export type V3 = number[];
export const KM_PER_UNIT = 6371;                    // engine 単位球＝地球半径
export const AU_UNIT = AU_KM / KM_PER_UNIT;         // 1AU＝約23481単位
export const MOON_R_CSS = 8;                        // 星空劇場の月の円盤の半径（labels2d の MOON_R と同じ・CSS px）
const cE = Math.cos(EPS), sE = Math.sin(EPS);

/** 黄道 XYZ（AU）→ engine の地球固定 XYZ（単位球）。cg・sg＝GMST の cos・sin。手順：黄道→赤道→軸の並べ替え（y＝北極）→GMST 回転 */
export function eclToWorld(p: ArrayLike<number>, cg: number, sg: number, unit = AU_UNIT): V3 {
	const yq = p[1] * cE - p[2] * sE, zq = p[1] * sE + p[2] * cE;
	const x = p[0] * unit, y = zq * unit, z = yq * unit;
	return [x * cg + z * sg, y, z * cg - x * sg];
}
/** 黄道の向き（単位ベクトル・距離なし）→ engine の向き */
export const eclDirToWorld = (p: ArrayLike<number>, cg: number, sg: number): V3 => eclToWorld(p, cg, sg, 1);

/** 天体の今の位置（engine の β 空間・地心・単位球）。地球＝原点 */
export function bodyWorld(id: string, now: number): V3 {
	if (id === "earth") return [0, 0, 0];
	const date = new Date(now), g = gmstAt(now), pE = bodyPos("earth", date), p = satById[id] ? satPos(id, date) : bodyPos(id, date);
	return eclToWorld([p[0] - pE[0], p[1] - pE[1], p[2] - pE[2]], Math.cos(g), Math.sin(g));
}

/** 3D の球で描く天体か（render worker の 3D の天体＝solar-bodies-gpu.ts と、main の 2D の絵＝solarsky.ts が同じ判定で受け持ちを分ける）。
 *  trueR＝本当の見かけの半径（device px）・dpr・globePx＝地球の見かけの半径（device px）。
 *  2D は小さい天体に下駄（最小の半径）を履かせて点で出す＝本当の大きさが下駄を越えたら 3D の球に交代する。
 *  惑星・冥王星＝2.5 px（従来の「円盤が見える」閾）・月＝星空劇場の月の円盤（8 CSS px か地球の 0.4 倍）・太陽＝芯の大きさ（sunCorePx）。地球は engine の球 */
export function solid3D(id: string, trueR: number, dpr: number, globePx: number, sunCorePx: number): boolean {
	if (id === "earth") return false;
	if (id === "sun") return trueR >= sunCorePx;
	if (id === "moon") return trueR >= Math.min(MOON_R_CSS * dpr, globePx * 0.4) && trueR >= dpr;
	return trueR >= 2.5 * dpr;
}
/** 太陽の芯の半径（device px）＝星空劇場（labels2d の sunRadiusCss）と同じ式（z1 で 8 CSS px・引くほど小さく） */
export const sunCorePx = (zoom: number, dpr: number): number => Math.max(3, Math.min(28, MOON_R_CSS * Math.pow(2, (zoom - 1) * 0.5))) * dpr;
/** 太陽系圏の出現の濃さ（z1→z0.5）。天体を注視中は地球が遠い＝薄めない */
export const solarFade = (zoom: number, focused: boolean): number => focused ? 1 : Math.max(0, Math.min(1, (1 - zoom) / 0.5));
