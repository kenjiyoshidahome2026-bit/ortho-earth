// 保存の worker（save-worker.ts）を動かす口と、書きかけ（PENDING）の続き・破棄（unmap の save-run の EqualTiles 版・2026-12-04）。
import type { WorkerIn, WorkerOut } from "./save-worker.ts";
import { PENDING, BUNDLES, bundleDir, checkCatalog } from "./area-cells.ts";
import type { SaveJob, SavedArea } from "./area-cells.ts";

export interface SaveProgress { index: number; count: number; name: string; dir: string; phase: "plan" | "data" | "finish" | "index"; bytes: number; total: number }
export type SaveResult = { ok: true } | { ok: false; cancelled: boolean; message: string };

/** 仕事の列を worker で順に書く。area＝書き終えたら保存の目録に足す範囲。onStop＝止める関数を受け取る（「止める」釦に結ぶ） */
export function runSave(jobs: SaveJob[], area: SavedArea | null, onProgress: (p: SaveProgress) => void, onStop?: (stop: () => void) => void): Promise<SaveResult> {
	return new Promise(resolve => {
		const w = new Worker(new URL("./save-worker.ts", import.meta.url), { type: "module" });
		const end = (r: SaveResult) => { w.terminate(); resolve(r); };
		w.onmessage = (e: MessageEvent<WorkerOut>) => {
			const m = e.data;
			if (m.type === "progress") onProgress(m);
			else if (m.type === "finished") end({ ok: true });
			else if (m.type === "error") end({ ok: false, cancelled: !!m.cancelled, message: m.message });
		};
		w.onerror = e => end({ ok: false, cancelled: false, message: e.message || "save worker failed" });
		onStop?.(() => w.postMessage({ type: "cancel" } satisfies WorkerIn));
		w.postMessage({ type: "run", jobs, area } satisfies WorkerIn);
	});
}

async function dirOf(path: string): Promise<FileSystemDirectoryHandle | null> {
	try { let d = await navigator.storage.getDirectory(); for (const p of path.split("/").filter(Boolean)) d = await d.getDirectoryHandle(p); return d; } catch { return null; }
}
const split = (path: string): [string, string] => { const p = path.split("/"); const n = p.pop()!; return [p.join("/"), n]; };
/** 書きかけの保存（無ければ null） */
export async function pendingSave(): Promise<{ jobs: SaveJob[]; area: SavedArea | null } | null> {
	if (!navigator.storage?.getDirectory) return null;
	const [dir, name] = split(PENDING), d = await dirOf(dir);
	try {
		const j = JSON.parse(await (await (await d!.getFileHandle(name)).getFile()).text()) as { jobs?: SaveJob[]; area?: SavedArea | null };
		if (!Array.isArray(j.jobs) || !j.jobs.length) return null;
		return { jobs: j.jobs, area: j.area ? checkCatalog([j.area])[0] ?? null : null };
	} catch { return null; }
}
/** 書きかけを捨てる（仕事の列・各仕事の覚えと .part・書き上がった範囲のファイル） */
export async function discardSave(p: { jobs: SaveJob[]; area: SavedArea | null }): Promise<void> {
	for (const j of p.jobs) {
		if (j.kind !== "face" || !j.tag.area) continue;   // 世界の土台・目録の写しは残す（他の範囲も使う）
		const d = await dirOf(j.dir); if (!d) continue;
		for (const n of [j.name, j.name + ".json", j.name + ".part"]) await d.removeEntry(n).catch(() => {});
	}
	for (const b of BUNDLES) { const d = await dirOf(bundleDir(b)); if (!d) continue; for (const j of p.jobs) if (j.dir === bundleDir(b)) { await d.removeEntry(j.name + ".json").catch(() => {}); await d.removeEntry(j.name + ".part").catch(() => {}); } }
	const [dir, name] = split(PENDING);
	await (await dirOf(dir))?.removeEntry(name).catch(() => {});
}
