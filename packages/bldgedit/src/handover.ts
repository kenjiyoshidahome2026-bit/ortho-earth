// 手で動かして中心が升の外へ出た物を、行き先の升へ渡す。
//   建物は切らずに、中心のある升が持つ（2026-12-27 Kenji「建物を片側に寄せたのは効果的です」）。動かした後もこの決まりを守る。
//   編集の記録は、動かした升に残したまま変えない＝取り消しが効く。公開・書き出しの直前に、ここで 2 つの升の記録へ分けて使う。
import { centre, partsOn } from "./attach.ts";
import { emptyEdits, isNewId, newId, newStructId, structLayer } from "./edits.ts";
import type { EditEntry, TileEdits } from "./edits.ts";
import { tileAt, tileFrame } from "./frame.ts";
import type { TileFrame } from "./frame.ts";
import { boxOf } from "./glb.ts";
import { classifyMesh } from "./lod.ts";
import { zRange } from "./mesh.ts";
import type { EditMesh } from "./mesh.ts";
import { planStrays, reframe } from "./strays.ts";
import type { TileModel } from "./tile.ts";

/** 渡した物 1 つ。mesh は行き先の升の座標 */
export interface Handed { from: number; id: string; to: number; toId: string; mesh: EditMesh }
/** 升の中身。sha＝いまのタイル・model＝編集の土台（前の版に戻す記録があれば、その版） */
export type LoadCell = (npix: number, edits: TileEdits | null) => Promise<{ sha: string; model: TileModel }>;

const middle = (m: EditMesh): [number, number] => { const b = boxOf(m); return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]; };
const inside = (f: TileFrame, p: readonly [number, number]): boolean => f.toTile(p[0], p[1]).every(v => v >= 0 && v < 1);
/** 升の外の物か。頂点の平均と外枠の中心の両方が外＝形を細かく直しただけで、境目の建物が行き来しない */
export const isOutside = (f: TileFrame, m: EditMesh): boolean => !inside(f, centre(m)) && !inside(f, middle(m));
const FAR = 10;   // 元から境の外に中心がある建物は、これ（m）より動かした時だけ渡す

/** 動いて升の外へ出たか（before＝元の形。新しく置いた物は null） */
export function hasLeft(f: TileFrame, before: EditMesh | null, after: EditMesh): boolean {
	if (!isOutside(f, after)) return false; if (!before || !isOutside(f, before)) return true;
	const a = middle(before), b = middle(after); return Math.hypot(a[0] - b[0], a[1] - b[1]) > FAR;
}
/** 物の行き先の升 */
export const cellFor = (f: TileFrame, m: EditMesh): number => tileAt(f.order, ...f.toLonLat(...middle(m)));

/** 記録の列 → 渡した後の記録の列（元の記録は変えない）と、渡した物の一覧。手で直した物だけを見る＝点群で組み直した棟は動かない */
export async function handOver(list: readonly TileEdits[], load: LoadCell): Promise<{ edits: TileEdits[]; handed: Handed[] }> {
	const out = new Map(list.map(e => [e.npix, { ...e, items: { ...e.items } }])), handed: Handed[] = [];
	for (const e of list) {
		const hand = Object.entries(e.items).filter((x): x is [string, EditEntry & { mesh: EditMesh }] => !!x[1].mesh && x[1].how === "manual"), at = tileFrame(e.order, e.npix); if (!hand.some(([, it]) => isOutside(at, it.mesh))) continue;
		const cell = await load(e.npix, e); if (cell.sha !== e.sha) continue;   // 古い記録は、組み立ての側が訳を出して止める
		const f = cell.model.frame, base = new Map([...cell.model.buildings, ...cell.model.structures].map(b => [b.id, b])), left = hand.filter(([id, it]) => hasLeft(f, base.get(id)?.mesh ?? null, it.mesh)); if (!left.length) continue;
		// 屋上の立体は、下の建物と同じ升へ。立体だけでは渡さない
		const boss = new Map(planStrays({ npix: e.npix, model: cell.model, edits: null }, []).own.map(o => [o.id, o.owner])), shape = (id: string): EditMesh | null => (id in e.items ? e.items[id].mesh : base.get(id)?.mesh ?? null);
		for (const [id, it] of hand) {
			if (!isNewId(id) || structLayer(id)) continue; const i = classifyMesh(it.mesh); if (!i.raised || !i.lod) continue; const low = it.mesh.ground + zRange(it.mesh)[0]; let gap = 3;
			for (const o of new Set([...base.keys(), ...Object.keys(e.items)])) { const m = o === id || structLayer(o) ? null : shape(o); if (!m) continue; const [z0, z1] = zRange(m), d = Math.abs(m.ground + z1 - low); if (d < gap && m.ground + z0 < low - 0.1 && partsOn(m, [{ mesh: it.mesh }]).length) { boss.set(id, o); gap = d; } }
		}
		const root = (id: string): string => { let k = id; for (let n = 0; n < 9; n++) { const o = boss.get(k); if (!o || !shape(o)) break; k = o; } return k; };
		const goes = new Map(left.filter(([id]) => root(id) === id).map(([id, it]) => [id, cellFor(f, it.mesh)]));
		for (const [id, it] of hand) {
			const to = goes.get(root(id)); if (to === undefined || to === e.npix) continue;
			let dst = out.get(to); if (!dst) out.set(to, dst = emptyEdits(e.order, to, (await load(to, null)).sha));
			const g = tileFrame(e.order, to), layer = structLayer(id), toId = layer ? newStructId(dst, layer) : newId(dst), mesh = reframe(it.mesh, f, g), was = it.was ?? base.get(id)?.props?.source;
			const next: EditEntry = { ...it, mesh, ...(typeof was === "string" ? { was } : {}) }; if (it.glb) { const [x, y] = g.fromLonLat(...f.toLonLat(it.glb.e, it.glb.n)); next.glb = { ...it.glb, e: x, n: y }; }
			dst.items[toId] = next; const src = out.get(e.npix)!; if (isNewId(id)) delete src.items[id]; else src.items[id] = { mesh: null, how: "manual" };
			handed.push({ from: e.npix, id, to, toId, mesh });
		}
	}
	return { edits: [...out.values()], handed };
}
