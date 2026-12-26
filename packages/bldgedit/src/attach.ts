// 建物に載る部品（屋上の機械室・塔屋など。元データでは別の地物で、足元が地面から浮いている）を、下の建物と一緒に扱う。
import { outlineOf, placeMesh, zRange } from "./mesh.ts";
import type { EditMesh, Rings } from "./mesh.ts";

const inRing = (r: readonly [number, number][], x: number, y: number): boolean => { let k = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) k = !k; return k; };
/** 点が足形の中か（穴の中は外） */
export const inParts = (parts: readonly Rings[], x: number, y: number): boolean => parts.some(rs => rs.reduce((k, r) => k !== inRing(r, x, y), false));
export const centre = (m: Pick<EditMesh, "p">): [number, number] => { const n = m.p.length / 3; let x = 0, y = 0; for (let i = 0; i < m.p.length; i += 3) { x += m.p[i] / n; y += m.p[i + 1] / n; } return [x, y]; };

/** 点が建物の足元の中か。屋根を使わない＝元データが屋上の部品を分けた建物は、部品の下の屋根が抜けている（全部抜けた物もある）。床の面があれば床、無ければ壁の下端の線で見る */
export function onFloor(m: Pick<EditMesh, "p" | "t">, x: number, y: number): boolean {
	const { p, t } = m, top = zRange(m)[0] + 0.3, low = (v: number): boolean => p[3 * v + 2] <= top, pt = (v: number): [number, number] => [p[3 * v], p[3 * v + 1]]; let floor = false;
	const seg = new Map<string, [[number, number], [number, number]]>(), key = (q: [number, number]): string => `${Math.round(q[0] * 100)},${Math.round(q[1] * 100)}`;
	for (let i = 0; i < t.length; i += 3) {
		const v = [t[i], t[i + 1], t[i + 2]];
		if (v.every(low)) { const [a, b, c] = v.map(pt); if (Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) > 0.04) { floor = true; if (inRing([a, b, c], x, y)) return true; } continue; }
		for (let k = 0; k < 3; k++) { const a = v[k], b = v[(k + 1) % 3]; if (!low(a) || !low(b)) continue; const q = pt(a), r = pt(b), i0 = key(q), i1 = key(r); if (i0 !== i1) seg.set(i0 < i1 ? `${i0}|${i1}` : `${i1}|${i0}`, [q, r]); }
	}
	if (floor) return false;
	let k = false; for (const [a, b] of seg.values()) if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) k = !k; return k;
}

/** owner の足形の上に載る部品。raised＝浮いている棟だけを渡す */
export function partsOn<T extends { mesh: EditMesh }>(owner: EditMesh, raised: readonly T[]): T[] {
	let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (let i = 0; i < owner.p.length; i += 3) { x0 = Math.min(x0, owner.p[i]); x1 = Math.max(x1, owner.p[i]); y0 = Math.min(y0, owner.p[i + 1]); y1 = Math.max(y1, owner.p[i + 1]); }
	const near = raised.filter(b => { if (b.mesh === owner) return false; const [x, y] = centre(b.mesh); return x > x0 && x < x1 && y > y0 && y < y1; }); if (!near.length) return [];
	const o = outlineOf(owner); return near.filter(b => { const c = centre(b.mesh); return inParts(o, ...c) || onFloor(owner, ...c); });
}
/** 下の建物の変化に部品を付いて行かせる：横へ・回す（下の建物の中心まわり）・屋根の上がり下がり */
export function followOwner(part: EditMesh, before: EditMesh, after: EditMesh, de = 0, dn = 0, deg = 0): EditMesh {
	const dz = (zRange(after)[1] + after.ground) - (zRange(before)[1] + before.ground), m = placeMesh(part, de, dn, deg, centre(before));
	m.ground += after.ground - before.ground; const up = dz - (after.ground - before.ground); for (let i = 2; i < m.p.length; i += 3) m.p[i] += up; return m;
}
