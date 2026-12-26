// 升の建物を、決めた LoD の形にそろえる（書き出し用）。
//   2＝いまの形のまま（LoD3 はタイルに入れる減らした形・LoD0 と LoD1 は箱のまま）
//   1＝全部を箱に。高さ＝屋根の広さの真ん中の値（尖った塔や狭い塔屋に引っ張られない）。建物に載る部品は落とす
import { partsOn } from "./attach.ts";
import type { Lod } from "./lod.ts";
import { outlineOf, zRange } from "./mesh.ts";
import type { EditMesh } from "./mesh.ts";
import { buildBox } from "./roof.ts";

export type Level = 1 | 2;
/** raised＝地面から浮いている（classifyMesh の raised） */
export interface LevelShape { id: string; mesh: EditMesh; lod: Lod; raised?: boolean }

/** 屋根の高さ（足元から m）：上を向いた面の広さで重みを付けた真ん中の値。屋根が無ければ一番上 */
export function roofLevel(m: Pick<EditMesh, "p" | "t">): number {
	const { p, t } = m, [lo, hi] = zRange(m), floor = lo + Math.min(1, (hi - lo) * 0.3), s: [number, number][] = []; let all = 0;
	for (let i = 0; i < t.length; i += 3) {
		const a = 3 * t[i], b = 3 * t[i + 1], c = 3 * t[i + 2], z = (p[a + 2] + p[b + 2] + p[c + 2]) / 3; if (z < floor) continue;
		const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
		const flat = Math.abs(ux * vy - uy * vx), full = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, flat); if (!(flat > full * 0.1)) continue;   // 壁
		s.push([z, flat]); all += flat;
	}
	s.sort((a, b) => a[0] - b[0]); let w = 0; for (const [z, k] of s) if ((w += k) >= all / 2) return z;
	return hi;
}

/** 戻り：shapes＝そろえた形（変えない棟は元の mesh をそのまま指す）・dropped＝落とした部品・kept＝足形を取れず元の形で残した棟 */
export function atLevel(list: readonly LevelShape[], level: Level): { shapes: LevelShape[]; dropped: string[]; kept: string[] } {
	if (level === 2) return { shapes: [...list], dropped: [], kept: [] };
	const up = list.filter(s => s.raised), gone = new Set<LevelShape>(), shapes: LevelShape[] = [], kept: string[] = [];
	if (up.length) for (const s of list) if (!s.raised) for (const r of partsOn(s.mesh, up)) gone.add(r);
	for (const s of list) {
		if (gone.has(s)) continue; if (s.lod < 2) { shapes.push(s); continue; }
		const o = outlineOf(s.mesh), lo = zRange(s.mesh)[0], hi = roofLevel(s.mesh); if (!o.length || !(hi > lo)) { kept.push(s.id); shapes.push(s); continue; }
		shapes.push({ ...s, lod: 1, mesh: buildBox(o, hi, s.mesh.ground, lo) });
	}
	return { shapes, dropped: [...gone].map(s => s.id), kept };
}
