// 範囲の保存の書き手（unmap の save-worker の EqualTiles 版・2026-12-04）＝module worker。OPFS の SyncAccessHandle は worker でしか開けない（Safari も同じ）。
// 1 本ずつ：束の面の PMTiles のヘッダと索引を Range で読む → 選んだセルの祖先と子孫だけの計画（core hpxCellRanges）→ タイルを近い物どうしまとめて読み <名>.part へ → 索引・ヘッダ → 読み直して確かめる → 正式名へ。
// 覚え（<名>.json）＝仕事の中身＋元の etag＋書き終えたチャンクの数。チャンクごとに書き直す＝電波が切れても・タブを閉じても続きから。元の etag が違えば最初から。
// 目録の写し（index.json）は回線が無い時に読む口が使う（core hpx-local.ts）。全部書けたら保存の目録（areas.json）に範囲を足す。
import { openExtractSource, planExtract, writeExtract, hpxCellRanges, worldRanges, archiveVersion } from "@ortho-earth/core/pmtiles-extract";
import type { ExtractSink } from "@ortho-earth/core/pmtiles-extract";
import { AREA_ORDER, CATALOG, PENDING, PLACES_DIR, bundleDir, checkCatalog, parseFaceFile } from "./area-cells.ts";
import { indexHpxPlaces } from "./places.ts";
import type { Place } from "./places.ts";
import type { SaveJob, SavedArea } from "./area-cells.ts";

interface SaveState { job: SaveJob; etag: string | null; chunk: number; area?: SavedArea | null }
export type WorkerIn = { type: "run"; jobs: SaveJob[]; area?: SavedArea | null } | { type: "cancel" };
export type WorkerOut =
	| { type: "progress"; index: number; count: number; name: string; dir: string; phase: "plan" | "data" | "finish" | "index"; bytes: number; total: number }
	| { type: "done"; index: number; size: number }
	| { type: "finished" }
	| { type: "error"; message: string; cancelled?: boolean };

const post = (m: WorkerOut) => (self as unknown as Worker).postMessage(m);
let ac: AbortController | null = null;

async function dirOf(path: string): Promise<FileSystemDirectoryHandle> {
	let d = await navigator.storage.getDirectory();
	for (const p of path.split("/").filter(Boolean)) d = await d.getDirectoryHandle(p, { create: true });
	return d;
}
type SyncHandle = { read(b: Uint8Array, o: { at: number }): number; write(b: Uint8Array, o: { at: number }): number; truncate(n: number): void; flush(): void; close(): void; getSize(): number };
const openSync = async (d: FileSystemDirectoryHandle, name: string): Promise<SyncHandle> => (await d.getFileHandle(name, { create: true }) as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle();
async function writeWhole(d: FileSystemDirectoryHandle, name: string, b: Uint8Array): Promise<void> {
	const h = await openSync(d, name);
	try { h.truncate(0); let w = 0; while (w < b.byteLength) w += h.write(b.subarray(w), { at: w }); h.flush(); } finally { h.close(); }
}
async function readState(d: FileSystemDirectoryHandle, name: string): Promise<SaveState | null> {
	try { return JSON.parse(await (await (await d.getFileHandle(name + ".json")).getFile()).text()) as SaveState; } catch { return null; }
}
const writeState = (d: FileSystemDirectoryHandle, name: string, s: SaveState) => writeWhole(d, name + ".json", new TextEncoder().encode(JSON.stringify(s)));
const sameJob = (a: SaveJob, b: SaveJob) => JSON.stringify([a.url, a.cells, a.minZoom, a.maxZoom]) === JSON.stringify([b.url, b.cells, b.minZoom, b.maxZoom]);

/** 目録の写し：オンラインの index.json をそのまま（置き場の JSON は gzip のまま届く事がある＝解いて置く） */
async function copyIndex(job: SaveJob, signal: AbortSignal): Promise<number> {
	const r = await fetch(`${job.url}?t=${Math.floor(Date.now() / 300000)}`, { cache: "no-cache", signal });
	if (!r.ok) throw new Error(`index.json HTTP ${r.status}`);
	let b = new Uint8Array(await r.arrayBuffer());
	if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
	JSON.parse(new TextDecoder().decode(b));   // 壊れた物は置かない
	await writeWhole(await dirOf(job.dir), job.name, b);
	return b.byteLength;
}

async function runOne(job: SaveJob, index: number, count: number, signal: AbortSignal, area: SavedArea | null): Promise<number> {
	const progress = (phase: "plan" | "data" | "finish", bytes = 0, total = 0) => post({ type: "progress", index, count, name: job.name, dir: job.dir, phase, bytes, total });
	progress("plan");
	if (job.kind === "index") { const n = await copyIndex(job, signal); progress("finish", n, n); return n; }
	const d = await dirOf(job.dir), part = job.name + ".part";
	// 続き（PENDING の仕事の列を頭からやり直す）：書き上がったファイルが在り覚えが無い＝済み
	if (!(await readState(d, job.name)) && await d.getFileHandle(job.name).then(f => f.getFile()).then(f => f.size > 0, () => false)) { progress("finish"); return (await (await d.getFileHandle(job.name)).getFile()).size; }
	const src = await openExtractSource(job.url);
	const ranges = job.cells ? hpxCellRanges(AREA_ORDER, job.cells, job.minZoom, job.maxZoom) : worldRanges(job.minZoom, job.maxZoom);
	const plan = await planExtract(src, ranges, { minZoom: job.minZoom, maxZoom: job.maxZoom, bbox: [-180, -90, 180, 90], signal });
	const prev = await readState(d, job.name);
	let start = prev && sameJob(prev.job, job) && prev.etag === src.etag && src.etag ? prev.chunk : 0;
	const h = await openSync(d, part);
	try {
		if (start > 0 && h.getSize() === 0) start = 0;
		if (start === 0) h.truncate(0);
		const state: SaveState = { job, etag: src.etag, chunk: start, area };
		await writeState(d, job.name, state);
		const sink: ExtractSink = {
			write: (b, at) => { let w = 0; while (w < b.byteLength) w += h.write(b.subarray(w), { at: at + w }); },
			read: (at, n) => { const b = new Uint8Array(n); const got = h.read(b, { at }); return got === n ? b : b.subarray(0, got); },
			truncate: n => h.truncate(n), flush: () => h.flush(),
		};
		let last = 0;
		const size = await writeExtract(src, plan, sink, {
			startChunk: start, signal, metadata: { ...src.metadata, unmapEqualTiles: { ...job.tag, cells: job.cells, source: job.url, version: archiveVersion(src.header), minOrder: job.minZoom, maxOrder: job.maxZoom } },
			onProgress: async p => {
				progress(p.chunk === p.chunks ? "finish" : "data", p.bytes, p.total);
				state.chunk = p.chunk;
				const now = Date.now(); if (now - last > 1000 || p.chunk === p.chunks) { last = now; h.flush(); await writeState(d, job.name, state); }
			},
		});
		h.close();
		await finalize(d, part, job.name);
		await d.removeEntry(job.name + ".json").catch(() => {});
		return size;
	} catch (e) { try { h.flush(); h.close(); } catch { /* 閉じ済み */ } throw e; }
}
// .part → 正式名（move の無い版は写して消す）。move は (行き先のフォルダ, 名前) の 2 引数で呼ぶ＝Safari は名前だけの形を持たない（unmap 2026-11-14）
async function finalize(d: FileSystemDirectoryHandle, part: string, name: string): Promise<void> {
	await d.removeEntry(name).catch(() => {});
	const fh = await d.getFileHandle(part) as FileSystemFileHandle & { move?: (dir: FileSystemDirectoryHandle, n: string) => Promise<void> };
	if (typeof fh.move === "function") { await fh.move(d, name); return; }
	const src = await openSync(d, part), dst = await openSync(d, name);
	try {
		const n = src.getSize(), CH = 8 << 20, b = new Uint8Array(CH);
		dst.truncate(0);
		for (let at = 0; at < n; at += CH) { const got = src.read(b, { at }); dst.write(b.subarray(0, got), { at }); }
		dst.flush();
	} finally { src.close(); dst.close(); }
	await d.removeEntry(part);
}
/** 範囲の地名の索引（places/<id>.json）：その範囲の「緑と地名」の面のファイルの places 層。束が無い（?plus=0）＝空の索引 */
async function indexArea(id: string, signal: AbortSignal): Promise<void> {
	const d = await dirOf(bundleDir("plus")), names: string[] = [];
	for await (const [n, h] of (d as unknown as AsyncIterable<[string, FileSystemHandle]>)) if (h.kind === "file" && parseFaceFile(n)?.[1] === id) names.push(n);
	const out: Place[] = [];
	for (let i = 0; i < names.length; i++) {
		const file = await (await d.getFileHandle(names[i])).getFile();
		const src = await openExtractSource(async (o, l) => new Uint8Array(await file.slice(o, o + l).arrayBuffer()));
		out.push(...await indexHpxPlaces(src, parseFaceFile(names[i])![0], { signal, onProgress: (done, total) => post({ type: "progress", index: i, count: names.length, name: names[i], dir: PLACES_DIR, phase: "index", bytes: done, total }) }));
	}
	await writeWhole(await dirOf(PLACES_DIR), `${id}.json`, new TextEncoder().encode(JSON.stringify(out)));
}
/** 保存の目録（areas.json）に範囲を足す（同じ id は差し替え） */
async function addToCatalog(area: SavedArea, bytes: number): Promise<void> {
	const parts = CATALOG.split("/"), name = parts.pop()!, d = await dirOf(parts.join("/"));
	let cur: SavedArea[] = [];
	try { cur = checkCatalog(JSON.parse(await (await (await d.getFileHandle(name)).getFile()).text())); } catch { /* 初めて */ }
	cur = cur.filter(a => a.id !== area.id).concat({ ...area, bytes });
	await writeWhole(d, name, new TextEncoder().encode(JSON.stringify(cur)));
}

self.onmessage = async (e: MessageEvent<WorkerIn>) => {
	const m = e.data;
	if (m.type === "cancel") { ac?.abort(); return; }
	if (m.type !== "run" || ac) return;
	ac = new AbortController();
	try {
		// 仕事の列そのものを覚える（まだ始めていない仕事も続きに入る）。全部済んだら消す
		const root = CATALOG.split("/").slice(0, -1).join("/");
		await writeWhole(await dirOf(root), PENDING.split("/").pop()!, new TextEncoder().encode(JSON.stringify({ jobs: m.jobs, area: m.area ?? null })));
		let bytes = 0;
		for (let i = 0; i < m.jobs.length; i++) { const size = await runOne(m.jobs[i], i, m.jobs.length, ac.signal, m.area ?? null); bytes += m.jobs[i].tag.area ? size : 0; post({ type: "done", index: i, size }); }
		if (m.area) { await indexArea(m.area.id, ac.signal); await addToCatalog(m.area, bytes); }
		await (await dirOf(root)).removeEntry(PENDING.split("/").pop()!).catch(() => {});
		post({ type: "finished" });
	} catch (err) {
		const cancelled = ac.signal.aborted;
		post({ type: "error", message: cancelled ? "cancelled" : String((err as Error)?.message || err), cancelled });
	} finally { ac = null; }
};
