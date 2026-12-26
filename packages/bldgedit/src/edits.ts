// 1 タイル分の編集の記録。元のタイルは書き換えず「外す棟」と「足す棟」だけを持つ＝やめたければ捨てるだけ・上げる時に最新の束へ当てる。
import type { EditMesh } from "./mesh.ts";
import type { GlbRef } from "./lod3.ts";

/** how＝どう作った形か（manual＝手・lidar＝点群） */
export interface EditEntry { /** 新しい形（null＝建物を消す） */ mesh: EditMesh | null; how: "manual" | "lidar"; /** 元の形の出どころ（出典の表記に使う） */ source?: string; /** 作った人が決めた LoD。無ければ形から見分ける。タイルの形式には書けない＝LoD3 は glb で、ほかは編集の記録にだけ残る */ lod?: 2 | 3; /** LoD3 の元の GLB と置き方（mesh はタイルに入れる、減らした形） */ glb?: GlbRef }
/** sha＝編集を始めたタイル（解いたバイト列）の sha256。違うタイルには当てない＝番号がずれて別の建物を消すのを防ぐ */
export interface TileEdits { version: 1; order: number; npix: number; sha: string; items: Record<string, EditEntry> }

export const emptyEdits = (order: number, npix: number, sha: string): TileEdits => ({ version: 1, order, npix, sha, items: {} });
export const isNewId = (id: string): boolean => id.startsWith("new|");
/** 新しく建てる棟の id */
export function newId(e: TileEdits): string { let n = 1; while (e.items[`new|${n}`]) n++; return `new|${n}`; }

/** 外から来た JSON を確かめる。悪ければ訳を投げる */
export function checkEdits(x: unknown): TileEdits {
	const e = x as Partial<TileEdits> | null, bad = (s: string): never => { throw new Error(`編集の記録が壊れている：${s}`); };
	if (!e || e.version !== 1 || !Number.isInteger(e.order) || !Number.isInteger(e.npix) || !/^[0-9a-f]{64}$/.test(e.sha ?? "") || !e.items || typeof e.items !== "object") return bad("頭");
	for (const [id, it] of Object.entries(e.items)) {
		if (!/^(buildings3d|buildings|new)\|\d+$/.test(id)) bad(id);
		if (it.how !== "manual" && it.how !== "lidar") bad(`${id} の how`); if (it.lod !== undefined && it.lod !== 2 && it.lod !== 3) bad(`${id} の lod`);
		const g = it.glb; if (g && (!/^[0-9a-f]{16}$/.test(g.sha) || ![g.bytes, g.scale, g.deg, g.e, g.n, g.z].every(Number.isFinite) || !(g.scale > 0))) bad(`${id} の glb`);
		const m = it.mesh; if (m === null) continue;
		if (!Array.isArray(m?.p) || !Array.isArray(m.t) || m.p.length % 3 || m.t.length % 3 || !m.t.length || !Number.isFinite(m.ground)) bad(`${id} の形`);
		if (!m.p.every(v => Number.isFinite(v) && Math.abs(v) < 1e5) || !m.t.every(v => Number.isInteger(v) && v >= 0 && v < m.p.length / 3)) bad(`${id} の座標`);
	}
	return e as TileEdits;
}
