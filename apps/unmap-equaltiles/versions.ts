// 保存したセルの版の確かめ（unmap の M5 の EqualTiles 版・2026-12-04）。
// 保存の目録（areas.json）の各範囲は、切り出した時の束の版（目録 index.json の made）を覚えている。オンラインの束の made と違えば「新しい地図がある」＝札に「全部を切り直す」を出す。
// 切り直し＝同じ範囲（同じ id・同じセル・同じ細かさ）の面のファイルを今の束から書き直す（古いファイルを先に消す＝続きの「書き上がった物は済み」に掛からない）。
// 全部の範囲を同じ版に揃える＝セルの縁で道がずれない。DOM 不使用の部分（staleAreas）は node で検定（tests/t-areas.mjs）。
import { BUNDLES, bundleDir, jobsFor, parseFaceFile } from "./area-cells.ts";
import type { Bundle, BundleIndex, SaveJob, SavedArea } from "./area-cells.ts";
import type { SaveProgress, SaveResult } from "./save-run.ts";

/** 版の違う範囲（その範囲が持つ束のうち、どれか 1 つでもオンラインの made と違う）。オンラインの made が分からない束は比べない */
export function staleAreas(areas: SavedArea[], online: Partial<Record<Bundle, string | null | undefined>>): SavedArea[] {
	return areas.filter(a => BUNDLES.some(b => a.maxOrder[b] != null && online[b] && a.made?.[b] && a.made[b] !== online[b]));
}
/** 切り直しの仕事の列（範囲ごと）。世界の土台は足さない（範囲だけ） */
export function recutJobs(a: SavedArea, src: Partial<Record<Bundle, { base: string; index: BundleIndex }>>): SaveJob[] {
	return jobsFor({ cells: a.cells, maxOrder: recutOrders(a, src), world: false }, src, a.id, a.savedAt);
}
/** 切り直す細かさ。建物を基図から分ける前（2026-12-05 より前）に保存した範囲は建物の束を持たない＝基図の細かさが建物の段に届くなら建物の束も切る（切り直しで建物が消えない） */
export function recutOrders(a: SavedArea, src: Partial<Record<Bundle, { base: string; index: BundleIndex }>>): SavedArea["maxOrder"] {
	const m = { ...a.maxOrder }, b = src.bld?.index, osm = m.osm;
	if (m.bld === undefined && b && osm != null && osm >= b.minOrder) m.bld = Math.min(osm, b.maxOrder);
	return m;
}
/** 範囲の面のファイルを消す（切り直しの前） */
export async function removeAreaFiles(id: string): Promise<void> {
	for (const b of BUNDLES) {
		let d: FileSystemDirectoryHandle;
		try { d = await navigator.storage.getDirectory(); for (const p of bundleDir(b).split("/")) d = await d.getDirectoryHandle(p); } catch { continue; }
		const names: string[] = [];
		for await (const [n] of (d as unknown as AsyncIterable<[string, FileSystemHandle]>)) if (parseFaceFile(n)?.[1] === id) names.push(n);
		for (const n of names) await d.removeEntry(n).catch(() => {});
	}
}
/** オンラインの束の目録（版の確かめと切り直しに）。読めない束は入れない */
export async function onlineIndexes(sources: Partial<Record<Bundle, string | null>>): Promise<Partial<Record<Bundle, { base: string; index: BundleIndex }>>> {
	const { readHpxIndex } = await import("@ortho-earth/core/hpx-local");
	const out: Partial<Record<Bundle, { base: string; index: BundleIndex }>> = {};
	await Promise.all(BUNDLES.map(async b => {
		const base = sources[b]; if (!base) return;
		try { const index = await readHpxIndex(base, null, (u, i) => fetch(u, i), b) as BundleIndex; if (Array.isArray(index?.faces)) out[b] = { base, index }; } catch { /* 比べない */ }
	}));
	return out;
}
/** 版の違う範囲を順に切り直す（範囲ごとに古いファイルを消し、同じ id で書き直す・目録の made を今の版に） */
export async function updateAll(stale: SavedArea[], src: Partial<Record<Bundle, { base: string; index: BundleIndex }>>, onProgress: (p: SaveProgress, area: number, areas: number) => void): Promise<SaveResult> {
	const { runSave } = await import("./save-run.ts");
	for (let i = 0; i < stale.length; i++) {
		const a = stale[i];
		await removeAreaFiles(a.id);
		const made = Object.fromEntries(BUNDLES.map(b => [b, src[b]?.index.made ?? a.made?.[b] ?? null]));
		const r = await runSave(recutJobs(a, src), { ...a, maxOrder: recutOrders(a, src), made, bytes: 0 }, p => onProgress(p, i, stale.length));
		if (!r.ok) return r;
	}
	return { ok: true };
}
