// 手元のサーバー（server.mjs）との口。公開版（__STUDIO_WEB__）では、同じ口を web.ts が頁の中で受ける
import { decodeMLT } from "@ortho-earth/tile-formats/decode";
import { readBuildings, emptyEdits } from "@ortho-earth/bldgedit";
import type { TileEdits, TileModel, EditMesh, Lod3Item, CellDiff, TreeDiff, LicenseId, SourceUse, Handed } from "@ortho-earth/bldgedit";

export interface Source { id: string; name: string; bbox: [number, number, number, number]; attribution: string; license: LicenseId }
export interface State { order: number; made: string; cover: number[]; edits: { npix: number; count: number; restore?: number }[]; canUpload: boolean; target: string; sources: Source[]; /** 円盤の束（点群の surfels） */ surfels: Source[]; sourcesError: string | null; job: { id: string; kind: string } | null; /** このコンピューターで Blender を開けるか */ blender?: boolean }
export interface Job<T> { id: string; kind: string; state: "running" | "done" | "failed"; log: string[]; result: T | null; error: string | null }
export interface LidarResult { built: Record<string, EditMesh>; skipped: Record<string, string>; points: string; /** 点が 5 個ずつの並び（円盤の色つき） */ colored?: boolean; attribution: string; license: LicenseId; count: number }
export interface BuiltTile { npix: number; name: string; dropped: number; added: number; before: Record<string, number>; after: Record<string, number>; /** 木を直した時だけ：本数の [前, 後] */ trees?: [number, number]; /** 橋などを直した時だけ：その層 */ structs?: string[]; /** 外から来た形の出どころ */ uses: SourceUse[] }
export interface BuildResult { /** 隣の升へ渡した物 */ handed: Omit<Handed, "mesh">[]; /** CC BY の形があり、人の確かめが要る */ ask: boolean; tiles: BuiltTile[]; faces: number[]; /** 出す LoD3 の GLB の数と大きさ */ lod3: number; lod3Bytes: number; target: string; canUpload: boolean; bytes: number }
export interface UploadResult { made: string; backup: string; /** 束は上がったが、履歴の行を足せなかった訳 */ historyError: string | null }
/** 升の履歴の 1 行（決まりは packages/bldgedit/node/history.mjs の頭） */
export interface Version { v: number; made: string | null; kind: "base" | "edit" | "restore" | "outside"; sha: string; bytes: number; counts: Record<string, number>; lod3: Lod3Item[]; from?: string; sources?: string[]; restored?: number; edits?: { dropped: number; added: number; /** 木の数の [前, 後] */ trees?: [number, number] } }
export interface DiffResult { diff: CellDiff; /** 建物以外（橋など） */ structures: CellDiff; trees: TreeDiff; /** 前の版の形（変わった棟と消えた棟） */ old: EditMesh[] }
export interface ExportResult { name: string; bytes: number; buildings: number; structures: number; trees: number; notes: string[]; file: string; url: string }

async function call(method: string, path: string, body?: unknown): Promise<Response> {
	if (__STUDIO_WEB__) return (await import("./web.ts")).call(method, path, body);   // 公開版＝サーバー無し：同じ頼みを頁の中で片付ける
	const raw = body instanceof Uint8Array;
	const r = await fetch(path, { method, headers: method === "GET" ? {} : { "X-Studio": "1", "Content-Type": raw ? "application/octet-stream" : "application/json" }, body: method === "GET" ? undefined : raw ? body as Uint8Array<ArrayBuffer> : JSON.stringify(body ?? {}) }).catch(() => { throw new Error("手元のサーバーにつながらない。npm start が動いているか確かめてください"); });
	if (!r.ok) { const t = await r.text(); let m = t; try { m = JSON.parse(t).error; } catch { /* 地の文のまま */ } throw new Error(m); }
	return r;
}
const get = async <T>(p: string): Promise<T> => (await call("GET", p)).json() as Promise<T>, post = async <T>(p: string, b?: unknown): Promise<T> => (await call("POST", p, b)).json() as Promise<T>;

export const getState = (): Promise<State> => get<State>("/api/state");
export const refresh = (): Promise<{ made: string }> => post("/api/refresh");
export interface OpenTile { npix: number; sha: string; /** model の元のバイト列の sha256（前の版に戻す時は、その版） */ baseSha: string; from: string; model: TileModel; edits: TileEdits; /** 前の版のタイルに付けた編集（当てられない） */ stale: TileEdits | null; /** 公開済みの LoD3 */ lod3: Lod3Item[] }
export async function openTile(order: number, npix: number): Promise<OpenTile> {
	const r = await call("GET", `/api/tile?n=${npix}`), bytes = new Uint8Array(await r.arrayBuffer()), sha = r.headers.get("X-Sha")!, saved = await get<TileEdits | null>(`/api/edits?n=${npix}`), ok = saved?.sha === sha;
	const back = ok ? saved!.restore : undefined, old = back && new Uint8Array(await (await call("GET", `/api/tile?n=${npix}&v=${back.v}`)).arrayBuffer());
	return { npix, sha, baseSha: back?.sha ?? sha, from: r.headers.get("X-From")!, model: readBuildings(decodeMLT(old || bytes), order, npix), edits: ok ? saved! : emptyEdits(order, npix, sha), stale: saved && !ok ? saved : null, lod3: back ? (await getHistory(npix)).find(x => x.v === back.v)?.lod3 ?? [] : await get<Lod3Item[]>(`/api/lod3?n=${npix}`) };
}
/** ほかの升から、この升へ移ってくる物（まだ公開していない） */
export const getIncoming = (npix: number): Promise<Handed[]> => get<Handed[]>(`/api/incoming?n=${npix}`);
export const getHistory = (npix: number): Promise<Version[]> => get<Version[]>(`/api/history?n=${npix}`);
export const startDiff = (npix: number, v: number): Promise<{ id: string }> => post("/api/diff", { npix, v });
export const startExport = (npix: number, format: "mlt" | "3dtiles", levels: number[]): Promise<{ id: string }> => post("/api/export", { npix, format, levels });
export const getFile = async (url: string): Promise<Blob> => (await call("GET", url)).blob();
/** 保存してある編集（無ければ null） */
export const getEdits = (npix: number): Promise<TileEdits | null> => get<TileEdits | null>(`/api/edits?n=${npix}`);
/** いま置き場にあるタイルの sha256 */
export const tileSha = async (npix: number): Promise<string> => { const r = await call("GET", `/api/tile?n=${npix}`); await r.arrayBuffer(); return r.headers.get("X-Sha")!; };
export const saveEdits = (e: TileEdits): Promise<unknown> => call("PUT", `/api/edits?n=${e.npix}`, e);
export const putGlb = async (b: Uint8Array): Promise<{ sha: string; bytes: number }> => (await call("PUT", "/api/glb", b)).json() as Promise<{ sha: string; bytes: number }>;
export const getGlb = async (sha: string): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await (await call("GET", `/api/glb?sha=${sha}`)).arrayBuffer());
/** 外の道具（Blender など）に渡している建物。saved＝まだ取り込んでいない保存の印 */
export interface Outside { id: string; file: string; saved: string | null; info: { npix: number; main: string; ids: string[]; sha: string; lod3: boolean } }
export const sendOutside = (b: Outside["info"] & { glb: string; around: string | null }): Promise<{ id: string; file: string; launched: boolean }> => post("/api/outside", b);
export const listOutside = (npix: number): Promise<Outside[]> => get<Outside[]>(`/api/outside?n=${npix}`);
export const outsideGlb = async (id: string): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await (await call("GET", `/api/outside/glb?id=${id}`)).arrayBuffer());
export const outsideSeen = (id: string, saved: string): Promise<unknown> => post("/api/outside/seen", { id, saved });
export const closeOutside = (id: string): Promise<unknown> => post("/api/outside/close", { id });
export const startLidar = (b: { npix: number; sha: string; ids: string[]; source: unknown }): Promise<{ id: string }> => post("/api/lidar", b);
export interface SurfelResult { count: number; /** 間引く前の数 */ total: number; order: number; points: string }
/** 円盤の束を重ねる。near＝[東, 北] m の周りだけを細かく */
export const startSurfels = (b: { npix: number; id: string; near?: [number, number] }): Promise<{ id: string }> => post("/api/surfels", b);
export const startBuild = (): Promise<{ id: string }> => post("/api/build");
export const startUpload = (licenseOk = false): Promise<{ id: string }> => post("/api/upload", { licenseOk });
export const cancelJob = (id: string): Promise<unknown> => post("/api/cancel", { id });
export const getPoints = async (p: string): Promise<Float32Array> => new Float32Array(await (await call("GET", p)).arrayBuffer());
/** 終わるまで聞きに行く */
export async function waitJob<T>(id: string, onLog: (last: string) => void): Promise<T> {
	for (;;) {
		const j = await get<Job<T>>(`/api/job?id=${id}`); if (j.log.length) onLog(j.log[j.log.length - 1]);
		if (j.state === "done") return j.result!; if (j.state === "failed") throw new Error(j.error ?? "失敗した");
		await new Promise(r => setTimeout(r, 600));
	}
}
