// 建物に載る部品（屋上の機械室・塔屋など。元データでは別の地物で、足元が地面から浮いている）を、下の建物と一緒に扱う。
import { outlineOf, placeMesh, zRange } from "./mesh.ts";
import { boxOf } from "./glb.ts";
import type { EditMesh, Rings } from "./mesh.ts";

const inRing = (r: readonly [number, number][], x: number, y: number): boolean => { let k = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) k = !k; return k; };
/** 点が足形の中か（穴の中は外） */
export const inParts = (parts: readonly Rings[], x: number, y: number): boolean => parts.some(rs => rs.reduce((k, r) => k !== inRing(r, x, y), false));
export const centre = (m: Pick<EditMesh, "p">): [number, number] => { const n = m.p.length / 3; let x = 0, y = 0; for (let i = 0; i < m.p.length; i += 3) { x += m.p[i] / n; y += m.p[i + 1] / n; } return [x, y]; };

/** owner の足形の上に載る部品。raised＝浮いている棟だけを渡す */
export function partsOn<T extends { mesh: EditMesh }>(owner: EditMesh, raised: readonly T[]): T[] {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < owner.p.length; i += 3) { x0 = Math.min(x0, owner.p[i]); x1 = Math.max(x1, owner.p[i]); y0 = Math.min(y0, owner.p[i + 1]); y1 = Math.max(y1, owner.p[i + 1]); }
	const near = raised.filter(b => { if (b.mesh === owner) return false; const [x, y] = centre(b.mesh); return x > x0 && x < x1 && y > y0 && y < y1; }); if (!near.length) return [];
	const o = outlineOf(owner); return near.filter(b => inParts(o, ...centre(b.mesh)));
}
/** 屋上に立体が載っている箱と、その部品の番号。こういう建物は LoD2 と数える（2026-12-27 Kenji「屋上に立体がある建物は LoD2 換算」）。boxes＝LoD1 の棟・parts＝載る部品 */
export function steppedBoxes(boxes: readonly { id: string; mesh: EditMesh }[], parts: readonly { id: string; mesh: EditMesh }[]): Map<string, string[]> {
	const at = parts.map(p => centre(p.mesh)), out = new Map<string, string[]>();
	for (const b of boxes) {
		const [x0, y0, x1, y1] = boxOf(b.mesh), near = parts.filter((p, i) => p.mesh !== b.mesh && at[i][0] > x0 && at[i][0] < x1 && at[i][1] > y0 && at[i][1] < y1); if (!near.length) continue;
		const on = partsOn(b.mesh, near); if (on.length) out.set(b.id, on.map(p => p.id));
	}
	return out;
}
/** 下の建物の変化に部品を付いて行かせる：横へ・回す（下の建物の中心まわり）・屋根の上がり下がり */
export function followOwner(part: EditMesh, before: EditMesh, after: EditMesh, de = 0, dn = 0, deg = 0): EditMesh {
	const dz = (zRange(after)[1] + after.ground) - (zRange(before)[1] + before.ground), m = placeMesh(part, de, dn, deg, centre(before));
	m.ground += after.ground - before.ground; const up = dz - (after.ground - before.ground); for (let i = 2; i < m.p.length; i += 3) m.p[i] += up; return m;
}
