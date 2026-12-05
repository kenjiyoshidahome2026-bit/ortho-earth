// 端末に保存したセル（OPFS）の一覧・読み口への印・データの札（unmap の local-data の EqualTiles 版・2026-12-04）。
// 読み口への印＝束の置き場の URL の #hpxlocal=（core hpx-local.ts）。面ごとに端末の切り出しを先に、オンラインの束を最後に束ねる＝保存したセルは回線なしで描ける。
import { listPMTiles, storageInfo } from "@ortho-earth/core/opfs-store";
import type { StoredPMTiles } from "@ortho-earth/core/opfs-store";
import { withHpxLocal } from "@ortho-earth/core/hpx-local";
import { AREA_ORDER, BUNDLES, CATALOG, PLACES_DIR, bundleDir, cellsCenter, cellsKm2, checkCatalog, human, localFaces, parseFaceFile } from "./area-cells.ts";
import type { Bundle, SavedArea } from "./area-cells.ts";

export type LocalFiles = Record<Bundle, StoredPMTiles[]>;
/** OPFS が使えるか（古いブラウザ・非安全な文脈では無い） */
export const opfsAvailable = (): boolean => typeof navigator !== "undefined" && !!navigator.storage?.getDirectory;

async function dirOf(path: string): Promise<FileSystemDirectoryHandle | null> {
	try { let d = await navigator.storage.getDirectory(); for (const p of path.split("/").filter(Boolean)) d = await d.getDirectoryHandle(p); return d; } catch { return null; }
}
const exists = async (path: string): Promise<boolean> => { const p = path.split("/"), n = p.pop()!; const d = await dirOf(p.join("/")); return !!d && await d.getFileHandle(n).then(() => true, () => false); };

export interface LocalState { files: LocalFiles; areas: SavedArea[]; hasIndex: Record<Bundle, boolean> }
export async function listLocal(): Promise<LocalState> {
	const empty = { files: { osm: [], plus: [], dem: [], bld: [] }, areas: [], hasIndex: { osm: false, plus: false, dem: false, bld: false } } as LocalState;
	if (!opfsAvailable()) return empty;
	const files = Object.fromEntries(await Promise.all(BUNDLES.map(async b => [b, await listPMTiles(bundleDir(b)).catch(() => [])]))) as LocalFiles;
	const hasIndex = Object.fromEntries(await Promise.all(BUNDLES.map(async b => [b, await exists(`${bundleDir(b)}/index.json`)]))) as Record<Bundle, boolean>;
	return { files, areas: await readCatalog(), hasIndex };
}
export async function readCatalog(): Promise<SavedArea[]> {
	const p = CATALOG.split("/"), n = p.pop()!, d = await dirOf(p.join("/"));
	try { return checkCatalog(JSON.parse(await (await (await d!.getFileHandle(n)).getFile()).text())); } catch { return []; }
}
/** 束の置き場に端末の切り出しの印を付けた URL（端末に何も無ければ置き場のまま）。online＝false＝オンラインを読まない */
export function localUrl(base: string, b: Bundle, s: LocalState, online = true): string {
	const faces = localFaces(s.files[b].map(f => f.name), bundleDir(b));
	if (!Object.keys(faces).length) return base;
	return withHpxLocal(base, { index: s.hasIndex[b] ? `${bundleDir(b)}/index.json` : null, faces, online });
}
/** 世界の土台（face*-world）が揃っているか＝次の保存で足すかどうか */
export const hasWorld = (s: LocalState): boolean => (["osm", "dem"] as const).every(b => s.files[b].some(f => parseFaceFile(f.name)?.[1] === "world"));
/** 範囲のファイルの大きさの和 */
const areaBytes = (s: LocalState, id: string): number => BUNDLES.reduce((t, b) => t + s.files[b].filter(f => parseFaceFile(f.name)?.[1] === id).reduce((u, f) => u + f.size, 0), 0);

/** 範囲を消す（束ごとの face*-<id>.pmtiles と目録の行）。目録の書き換えは worker が要らない小さな JSON＝createWritable（無い版は行だけ残る＝ファイルが無い行は一覧で落とす） */
export async function removeArea(s: LocalState, id: string): Promise<void> {
	for (const b of BUNDLES) { const d = await dirOf(bundleDir(b)); if (!d) continue; for (const f of s.files[b]) if (parseFaceFile(f.name)?.[1] === id) await d.removeEntry(f.name).catch(() => {}); }
	await (await dirOf(PLACES_DIR))?.removeEntry(`${id}.json`).catch(() => {});   // 地名の索引
	const p = CATALOG.split("/"), n = p.pop()!, d = await dirOf(p.join("/"));
	const rest = s.areas.filter(a => a.id !== id);
	try {
		const w = await (await d!.getFileHandle(n)).createWritable();
		await w.write(JSON.stringify(rest)); await w.close();
	} catch { /* Safari の古い版＝行は残る（ファイルが無いので一覧に出ない） */ }
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const dateOf = (iso: string | null): string => { if (!iso) return ""; const d = new Date(iso); return isNaN(+d) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };
const fmtLL = ([lon, lat]: [number, number]) => `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? "E" : "W"}`;

export interface PanelHooks {
	saveHere(): void; choose(): void;
	pending: { count: number } | null; resume(): void; discard(): void;
	show(cells: number[]): void;
	notice?: string | null;
	/** 束が新しくなった範囲（版の確かめ）＝「Update all」で全部を切り直す */
	update?: { count: number; run(): void } | null;
}
/** 札の「Saved areas」の段を組む。範囲ごとに 1 行（中心・セルの数と面積・細かさ・大きさ・日付） */
export async function mountLocalPanel(el: HTMLElement, s: LocalState, hooks: PanelHooks): Promise<void> {
	if (!opfsAvailable()) { el.innerHTML = `<div class="ng">This browser cannot store files (OPFS).</div>`; return; }
	const st = await storageInfo();
	const areas = s.areas.filter(a => a.order === AREA_ORDER && BUNDLES.some(b => s.files[b].some(f => parseFaceFile(f.name)?.[1] === a.id)));
	const rows = areas.map((a, i) => {
		const sub = [`${a.cells.length} cell${a.cells.length > 1 ? "s" : ""} · ≈ ${Math.round(cellsKm2(a.cells.length)).toLocaleString("en")} km²`, a.maxOrder.osm != null ? `map Norder ${a.maxOrder.osm}` : "", a.maxOrder.dem != null ? `terrain Norder ${a.maxOrder.dem}` : "", human(areaBytes(s, a.id)), dateOf(a.savedAt)].filter(Boolean).join(" · ");
		return `<li class="area"><div class="area-name">📍 Area around ${esc(fmtLL(cellsCenter(a.cells)))}</div><div class="note">${esc(sub)}</div>
			<div class="area-act"><button type="button" class="show" data-area="${i}">Show on map</button><button type="button" class="del" data-area="${i}" aria-label="Delete this area">🗑 Delete</button></div></li>`;
	});
	const worldBytes = BUNDLES.reduce((t, b) => t + s.files[b].filter(f => parseFaceFile(f.name)?.[1] === "world").reduce((u, f) => u + f.size, 0), 0);
	const world = worldBytes ? `<li class="note">🌍 World overview for offline use · ${human(worldBytes)}</li>` : "";
	const pend = hooks.pending ? `<div class="pending">Unfinished save (${hooks.pending.count} file${hooks.pending.count > 1 ? "s" : ""}) <button type="button" class="resume">Resume</button> <button type="button" class="discard">Discard</button></div>` : "";
	const upd = hooks.update?.count ? `<div class="pending">Newer map data is available for ${hooks.update.count} saved area${hooks.update.count > 1 ? "s" : ""}. <button type="button" class="update">Update all</button></div>` : "";
	el.innerHTML = `<div class="sect">Saved areas</div>
		${hooks.notice ? `<div class="ok">✓ ${esc(hooks.notice)}</div>` : ""}
		<ul>${rows.join("") || "<li>Nothing saved yet. Save cells to use the map without a connection.</li>"}${world}</ul>
		<div class="save-btns"><button type="button" class="add save-here">📍 Save area around me</button> <button type="button" class="add choose">Choose cells on map</button></div>${pend}${upd}
		<div class="note">Storage used: ${human(st.usage)} of ${human(st.quota)}${st.persisted ? " · kept by the browser" : ""}</div>
		<div class="msg"></div>`;
	const msg = el.querySelector(".msg") as HTMLElement;
	el.querySelector(".save-here")!.addEventListener("click", () => hooks.saveHere());
	el.querySelector(".choose")!.addEventListener("click", () => hooks.choose());
	el.querySelector(".resume")?.addEventListener("click", () => hooks.resume());
	el.querySelector(".discard")?.addEventListener("click", () => hooks.discard());
	el.querySelector(".update")?.addEventListener("click", () => hooks.update?.run());
	el.querySelectorAll<HTMLButtonElement>("button.show").forEach(b => b.addEventListener("click", () => hooks.show(areas[+b.dataset.area!].cells)));
	el.querySelectorAll<HTMLButtonElement>("button.del").forEach(b => b.addEventListener("click", async () => {
		if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Tap again to delete"; setTimeout(() => { b.dataset.sure = ""; b.textContent = "🗑 Delete"; }, 4000); return; }   // 押し間違いで消さない
		try { await removeArea(s, areas[+b.dataset.area!].id); location.reload(); }
		catch (err) { msg.textContent = `Failed: ${(err as Error).message}`; }
	}));
}
