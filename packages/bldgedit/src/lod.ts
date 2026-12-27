// 建物の細かさの見分け（2026-12-26 Kenji「OSM 等の由来のものは LoD0」）。
//   LoD0＝足形だけ（層 buildings・OSM／Overture／地理院。高さの属性で立てて見せているだけ）
//   LoD1＝立体だが屋根が 1 つの高さの箱
//   LoD2＝屋根に傾きか段がある立体。屋上に立体（塔屋など）が載る箱も LoD2
// 形だけで決める＝本物の平らな屋根の LoD2 で段の無い棟は LoD1 と見分けられない（データに LoD の欄は無い）。
import type { EditMesh } from "./mesh.ts";

/** LoD3＝窓・扉・庇まである形。形からは決めず、作った人の申告（EditEntry.lod）で持つ */
export type Lod = 0 | 1 | 2 | 3;
export interface LodInfo { lod: Lod; /** 屋根の広さのうち、一番広い高さに載る割合 */ share: number; /** 屋根の広さ（真上から見た m²） */ area: number; /** 足元から一番上まで（m） */ height: number; /** 地面から浮いている＝建物に載る部品（屋上の機械室など）。LoD の集計や点群の対象から外す */ raised: boolean }
/** 同じ高さとみなす幅（m）・LoD1 とみなす割合 */
export const LOD1_BAND_M = 0.3, LOD1_SHARE = 0.95, RAISED_M = 2;
/** 屋根より 2 m を超えて高い所がこの広さ（m²）以上あれば、屋上に立体がある＝LoD2（2026-12-27 Kenji「屋上に立体がある建物は LOD2 換算でいい」）。煙突やアンテナは数えない */
export const ROOFTOP_M2 = 2;

export function classifyMesh(m: Pick<EditMesh, "p" | "t">): LodInfo {
	const { p, t } = m; let lo = Infinity, hi = -Infinity;
	for (let i = 2; i < p.length; i += 3) { if (p[i] < lo) lo = p[i]; if (p[i] > hi) hi = p[i]; }
	const height = hi - lo, raised = lo > RAISED_M; if (!(height > 0)) return { lod: 1, share: 1, area: 0, height: 0, raised };
	const floor = lo + Math.min(1, height * 0.3), seg: [number, number, number][] = []; let area = 0;   // [面の最低, 最高, 広さ]
	for (let i = 0; i < t.length; i += 3) {
		const a = 3 * t[i], b = 3 * t[i + 1], c = 3 * t[i + 2];
		const s = Math.abs((p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[c] - p[a]) * (p[b + 1] - p[a + 1])) / 2; if (s < 0.05) continue;
		const z0 = Math.min(p[a + 2], p[b + 2], p[c + 2]), z1 = Math.max(p[a + 2], p[b + 2], p[c + 2]); if (z1 < floor) continue;   // 床
		// 縦の壁が座標の丸めで少しだけ寝た物は屋根に数えない
		const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
		const full = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2; if (s < full * 0.1) continue;
		seg.push([z0, z1, s]); area += s;
	}
	if (!area) return { lod: 1, share: 1, area: 0, height, raised };
	const mid = seg.map(s => [(s[0] + s[1]) / 2, s[2]]).sort((a, b) => a[0] - b[0]); let best = 0, main = 0;
	for (let i = 0, j = 0, w = 0; j < mid.length; j++) { w += mid[j][1]; while (mid[j][0] - mid[i][0] > LOD1_BAND_M) w -= mid[i++][1]; if (w > best) { best = w; main = mid[j][0]; } }
	let above = 0; for (const [z, s] of mid) if (z > main + RAISED_M) above += s;
	let tilted = 0; for (const [z0, z1, s] of seg) if (z1 - z0 > LOD1_BAND_M) tilted += s;
	const share = Math.min(best, area - tilted) / area;
	return { lod: share >= LOD1_SHARE && above < ROOFTOP_M2 ? 1 : 2, share, area, height, raised };
}
