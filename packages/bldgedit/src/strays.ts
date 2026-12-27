// 升の境で親と別れた屋上の部品（2026-12-27 Kenji「隣の屋根のうえにある立体が越境しています」）。
// 部品は建物と別の地物なので、部品の中心で升に入れると、建物は隣の升・部品だけこの升になり、升を 1 枚で開くと宙に浮く。部品を建物の升へ移す。
import { centre, inParts, onFloor, partsOn } from "./attach.ts";
import type { TileEdits } from "./edits.ts";
import type { TileFrame } from "./frame.ts";
import { cloneMesh, footprintOf, joinMesh, zRange } from "./mesh.ts";
import type { EditMesh } from "./mesh.ts";
import type { TileBuilding, TileModel } from "./tile.ts";

/** 1 升の元の形と、いまの編集（無ければ null） */
export interface CellShapes { npix: number; model: Pick<TileModel, "frame" | "buildings">; edits: Pick<TileEdits, "items"> | null }
/** move＝親は元のまま＝部品を親の升へ移す・drop＝親は組み直したか外した＝部品は要らない（屋根は新しい形に入っている） */
export interface Stray { id: string; to: number; owner: string; how: "move" | "drop"; mesh: EditMesh }
/** none＝どの升にも載る建物が無い部品の id（触らない） */
export interface StrayPlan { strays: Stray[]; none: string[]; /** この升の中に親がある部品。join＝親に足す・drop＝組み直した親の屋根に、もう入っている */ own: { id: string; owner: string; how: "join" | "drop" }[] }

/** 部品の下端が、載る先の一番上からこれ（m）より上にあれば、載っているとは見ない（低い棟の上空にある、隣の塔の部品を取り違えない） */
const GAP = 3, GRID = 50;
const isPart = (b: TileBuilding): boolean => b.info.raised && b.info.lod > 0;

/** 別の升の座標へ写す（海抜はそのまま） */
export function reframe(m0: EditMesh, from: TileFrame, to: TileFrame): EditMesh {
	const m = cloneMesh(m0); for (let i = 0; i < m.p.length; i += 3) { const q = to.fromLonLat(...from.toLonLat(m.p[i], m.p[i + 1])); m.p[i] = q[0]; m.p[i + 1] = q[1]; } return m;
}
interface Node { c: CellShapes; b: TileBuilding; lo: number; hi: number; x0: number; y0: number; x1: number; y1: number }
/** 升 home の部品のうち、親がほかの升にある物。around＝まわりの升。塔の胴も低層の屋根に載る「部品」なので、部品の上の部品は、地面に建つ棟までたどる */
export function planStrays(home: CellShapes, around: readonly CellShapes[]): StrayPlan {
	const H = home.model.frame, out: StrayPlan = { strays: [], none: [], own: [] }, mine = home.model.buildings.filter(b => isPart(b) && !home.edits?.items[b.id]); if (!mine.length) return out;
	const node = (c: CellShapes, b: TileBuilding): Node => {   // 広さは home の座標で
		const [z0, z1] = zRange(b.mesh), n: Node = { c, b, lo: b.mesh.ground + z0, hi: b.mesh.ground + z1, x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }, p = b.mesh.p, F = c.model.frame;
		for (let i = 0; i < p.length; i += 3) { n.x0 = Math.min(n.x0, p[i]); n.x1 = Math.max(n.x1, p[i]); n.y0 = Math.min(n.y0, p[i + 1]); n.y1 = Math.max(n.y1, p[i + 1]); }
		if (c !== home) { const a = H.fromLonLat(...F.toLonLat(n.x0, n.y0)), d = H.fromLonLat(...F.toLonLat(n.x1, n.y1)); n.x0 = a[0]; n.y0 = a[1]; n.x1 = d[0]; n.y1 = d[1]; } return n;
	};
	const nodes = [home, ...around].flatMap(c => c.model.buildings.map(b => node(c, b))), of = new Map<TileBuilding, Node>(nodes.map(n => [n.b, n])), under = new Map<Node, Node | null>();
	for (let ask = mine.map(b => of.get(b)!); ask.length;) {   // 載る先が部品なら、次の回でその載る先も探す
		const grid = new Map<string, { n: Node; mesh: EditMesh }[]>(), best = new Map<Node, { o: Node; gap: number }>();
		for (const n of ask) { const mesh = n.c === home ? n.b.mesh : reframe(n.b.mesh, n.c.model.frame, H), q = centre(mesh), k = `${Math.floor(q[0] / GRID)},${Math.floor(q[1] / GRID)}`, l = grid.get(k); if (l) l.push({ n, mesh }); else grid.set(k, [{ n, mesh }]); }
		for (const o of nodes) {
			const near: { n: Node; mesh: EditMesh }[] = [];
			for (let x = Math.floor(o.x0 / GRID); x <= Math.floor(o.x1 / GRID); x++) for (let y = Math.floor(o.y0 / GRID); y <= Math.floor(o.y1 / GRID); y++) for (const e of grid.get(`${x},${y}`) ?? []) if (e.n !== o && o.lo < e.n.lo - 0.1 && o.hi >= e.n.lo - GAP) near.push(e);
			if (near.length) for (const { n } of partsOn(o.c === home ? o.b.mesh : reframe(o.b.mesh, o.c.model.frame, H), near)) { const gap = Math.abs(o.hi - n.lo), was = best.get(n); if (!was || gap < was.gap) best.set(n, { o, gap }); }
		}
		for (const [, l] of grid) for (const { n, mesh } of l) if (!best.has(n)) {   // 中心の真下に何も無い部品（輪の形・縁から張り出した物）は、頂点の 3 割以上が載る物のうち、一番多く載る物へ
			let most = 0.3; for (const o of nodes) {
				if (o === n || o.lo >= n.lo - 0.1 || o.hi < n.lo - GAP || o.x0 > n.x1 || o.x1 < n.x0 || o.y0 > n.y1 || o.y1 < n.y0) continue;
				const m = o.c === home ? o.b.mesh : reframe(o.b.mesh, o.c.model.frame, H), f = footprintOf(m); let on = 0; for (let i = 0; i < mesh.p.length; i += 3) if (inParts(f, mesh.p[i], mesh.p[i + 1]) || onFloor(m, mesh.p[i], mesh.p[i + 1])) on++;
				const share = on / (mesh.p.length / 3); if (share >= most && (share > most || !best.has(n))) { most = share; best.set(n, { o, gap: Math.abs(o.hi - n.lo) }); }
			}
		}
		const next = new Set<Node>(); for (const n of ask) { const o = best.get(n)?.o ?? null; under.set(n, o); if (o && isPart(o.b)) next.add(o); } ask = [...next].filter(n => !under.has(n));
	}
	let edited: { id: string; mesh: EditMesh }[] | null = null;
	for (const b of mine) {
		let n = of.get(b)!, touched = false; if (!under.get(n)) { out.none.push(b.id); continue; }
		for (let o = under.get(n); o; o = under.get(o)) { n = o; if (o.c.edits?.items[o.b.id]) touched = true; }
		if (n.c !== home) out.strays.push({ id: b.id, to: n.c.npix, owner: n.b.id, how: touched ? "drop" : "move", mesh: reframe(b.mesh, H, n.c.model.frame) });
		else if (!touched) out.own.push({ id: b.id, owner: n.b.id, how: "join" });
		else { const o = rebuiltUnder(b.mesh, edited ??= Object.entries(home.edits!.items).flatMap(([id, e]) => e.mesh && /^(new|buildings|buildings3d)\|/.test(id) ? [{ id, mesh: e.mesh }] : [])); if (o) out.own.push({ id: b.id, ...o }); else out.none.push(b.id); }
	}
	return out;
}
/** 組み直した棟のうち、部品の下にある物。新しい屋根が部品の下端より 0.5 m を超えて高ければ、部品はもう屋根に入っている（drop） */
function rebuiltUnder(part: EditMesh, shapes: readonly { id: string; mesh: EditMesh }[]): { owner: string; how: "join" | "drop" } | null {
	const [x, y] = centre(part), low = part.ground + zRange(part)[0]; let best: { owner: string; z: number } | null = null;
	for (const s of shapes) { const z = roofAt(s.mesh, x, y); if (z !== null && z >= low - GAP && (!best || z > best.z)) best = { owner: s.id, z }; }
	return best && { owner: best.owner, how: best.z > low + 0.5 ? "drop" : "join" };
}
/** その点の真上から見た屋根の海抜 */
function roofAt(m: EditMesh, x: number, y: number): number | null {
	const { p, t } = m; let z: number | null = null;
	for (let i = 0; i < t.length; i += 3) {
		const a = 3 * t[i], b = 3 * t[i + 1], c = 3 * t[i + 2], s = (p[b] - p[a]) * (p[c + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[c] - p[a]); if (Math.abs(s) < 1e-6) continue;
		const u = ((p[b] - x) * (p[c + 1] - y) - (p[b + 1] - y) * (p[c] - x)) / s, v = ((p[c] - x) * (p[a + 1] - y) - (p[c + 1] - y) * (p[a] - x)) / s, w = 1 - u - v; if (u < 0 || v < 0 || w < 0) continue;
		const h = m.ground + u * p[a + 2] + v * p[b + 2] + w * p[c + 2]; if (z === null || h > z) z = h;
	}
	return z;
}
/** 建物に、載っている部品を合わせて 1 つの立体にする（2026-12-27 Kenji「屋根の上の立体を含めて一つの LoD2 かと思っていました」「建物に乗る部品という範疇がなくなることを望みます」）。海抜は変えない */
export const withParts = (owner: EditMesh, parts: readonly EditMesh[]): EditMesh => parts.reduce(joinMesh, owner);
