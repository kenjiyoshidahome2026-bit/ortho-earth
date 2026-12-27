// 公開版の口：手元のサーバー（server.mjs）が受ける頼みのうち、読む・比べる・3D Tiles の書き出しを、頁の中で片付ける。
//   タイル＝公開の束を直に読む。編集と GLB＝この端末のブラウザ（IndexedDB）に置く。保存先へは書けない（鍵を頁に置かない）＝点群と MLT も手元の版だけ
import { createHpxVtSource } from "@ortho-earth/core/healpix-vt-flow";
import { cellOf } from "@ortho-earth/core/healpix";
import { decodeMLT } from "@ortho-earth/tile-formats/decode";
import { checkEdits, hasEdits, editCount, handOver, readBuildings, readGlb, LOD3 } from "@ortho-earth/bldgedit";
import type { TileEdits, Lod3Item, TileModel } from "@ortho-earth/bldgedit";
import { cellNow, compareCell, zipTileset } from "@ortho-earth/bldgedit/cellops";
import type { CellNow } from "@ortho-earth/bldgedit/cellops";
import { SRC } from "./map.ts";
import type { Job, State, Version } from "./api.ts";

interface PatchIndex { made: string; minOrder: number; attribution?: string; cover: { order: number; cells: number[] } }
const V3 = "https://api.ortho-earth.com/bucket/GIS/hpx/jtrial/world/";   // 目録と履歴：この口は、無い時も読みを許す印つきで 404 を返す
const base = createHpxVtSource({ baseUrl: SRC.bld! }), patch = createHpxVtSource({ baseUrl: SRC.bldPatch! });
let cover: Set<number> | null = null;
const indexNow = async (): Promise<PatchIndex> => { const j = await patch.index() as unknown as PatchIndex; cover ??= new Set(j.cover.cells); return j; };

const sha256 = async (b: Uint8Array): Promise<string> => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as Uint8Array<ArrayBuffer>))].map(x => x.toString(16).padStart(2, "0")).join("");
const gunzip = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
const isGzip = (b: Uint8Array): boolean => b[0] === 0x1f && b[1] === 0x8b;
/** 置き場の物。無ければ null */
async function get(path: string): Promise<Uint8Array | null> { const r = await fetch(V3 + path, { cache: "no-cache" }); if (r.status === 404) return null; if (!r.ok) throw new Error(`${path}：HTTP ${r.status}`); return new Uint8Array(await r.arrayBuffer()); }
async function getJson<T>(path: string): Promise<T | null> { const b = await get(path); return b && JSON.parse(new TextDecoder().decode(isGzip(b) ? await gunzip(b) : b)) as T; }

// ── この端末に置く物（IndexedDB）──
let db: Promise<IDBDatabase> | null = null;
const wait = <T>(r: IDBRequest<T>): Promise<T> => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error ?? new Error("ブラウザの保存場所を使えません")); });
const openDb = (): Promise<IDBDatabase> => db ??= (() => { const r = indexedDB.open("ortho-earth-studio", 1); r.onupgradeneeded = () => { r.result.createObjectStore("edits"); r.result.createObjectStore("glb"); }; return wait(r); })();
const read = async <T>(store: "edits" | "glb", key: IDBValidKey): Promise<T | undefined> => wait((await openDb()).transaction(store).objectStore(store).get(key) as IDBRequest<T | undefined>);
/** 書き終えるまで待つ（value＝undefined は消す） */
async function write(store: "edits" | "glb", key: IDBValidKey, value: unknown): Promise<void> {
	const t = (await openDb()).transaction(store, "readwrite"), s = t.objectStore(store); if (value === undefined) s.delete(key); else s.put(value, key);
	await new Promise<void>((ok, no) => { t.oncomplete = () => ok(); t.onabort = t.onerror = () => no(new Error(`ブラウザに保存できませんでした：${t.error?.message ?? "空きが足りないかもしれません"}`)); });
}
const allEdits = async (): Promise<TileEdits[]> => (await wait((await openDb()).transaction("edits").objectStore("edits").getAll() as IDBRequest<TileEdits[]>)).filter(hasEdits);
const editsOf = async (n: number): Promise<TileEdits | null> => { const e = await read<TileEdits>("edits", n); return e && hasEdits(e) ? checkEdits(e) : null; };

// ── 升 ──
async function tile(n: number): Promise<{ bytes: Uint8Array; sha: string; from: string }> {
	const { cover: c } = await indexNow(), mine = cover!.has(n), bytes = await (mine ? patch : base).raw(c.order, n) ?? new Uint8Array();
	return { bytes, sha: await sha256(bytes), from: mine ? "buildings-patch" : "buildings" };
}
const modelOf = (bytes: Uint8Array, order: number, n: number): TileModel => readBuildings(bytes.length ? decodeMLT(bytes) : {}, order, n);
const history = async (n: number): Promise<(Version & { file: string | null })[]> => (await getJson<{ versions: (Version & { file: string | null })[] }>(`buildings-history/${n}/index.json`))?.versions ?? [];
async function version(n: number, v: number): Promise<{ row: Version; bytes: Uint8Array }> {
	const row = (await history(n)).find(x => x.v === v); if (!row) throw new Error(`版 ${v} は無い`); if (!row.file) return { row, bytes: new Uint8Array() };
	let b = await get(`buildings-history/${n}/${row.file}`); if (!b) throw new Error(`版 ${v} の中身が無い`); if (await sha256(b) !== row.sha && isGzip(b)) b = await gunzip(b);
	if (await sha256(b) !== row.sha) throw new Error(`版 ${v} の中身が目録と違う`); return { row, bytes: b };
}
/** 手で動かして升の外へ出た建物を、行き先の升の記録へ渡した後の形 */
const settle = async (): Promise<Awaited<ReturnType<typeof handOver>>> => { const order = (await indexNow()).minOrder; return handOver(await allEdits(), async n => { const t = await tile(n); return { sha: t.sha, model: modelOf(t.bytes, order, n) }; }); };
async function cell(n: number): Promise<{ now: CellNow; order: number; edits: TileEdits | null }> {
	const order = (await indexNow()).minOrder, t = await tile(n), edits = await editsOf(n); if (edits && edits.sha !== t.sha) throw new Error("タイルが置き場で変わりました。開き直してください");
	return { now: cellNow(modelOf(t.bytes, order, n), edits), order, edits };
}
let lod3: Promise<Lod3Item[]> | null = null;
const lod3Items = (): Promise<Lod3Item[]> => lod3 ??= getJson<{ items: Lod3Item[] }>(`${LOD3}/index.json`).then(j => j?.items ?? []).catch(e => { lod3 = null; throw e; });
async function glb(sha: string): Promise<Uint8Array> {
	const own = await read<Uint8Array>("glb", sha); if (own) return own;
	const it = (await lod3Items()).find(i => i.file.endsWith(`/${sha}.glb`)), b = it && await get(`${LOD3}/${it.file}`); if (!b) throw new Error("GLB が見つかりません。もう一度読み込んでください"); return b;
}

// ── 時間のかかる処理：手元の版と同じ形（始める → 進みを聞く）──
const jobs = new Map<string, Job<unknown>>(), files = new Map<string, Uint8Array>();
function start(kind: string, fn: (log: (s: string) => void, id: string) => Promise<unknown>): { id: string } {
	const j: Job<unknown> = { id: crypto.randomUUID(), kind, state: "running", log: [], result: null, error: null }; jobs.clear(); jobs.set(j.id, j);
	void (async () => { await new Promise(r => setTimeout(r, 30)); try { j.result = await fn(s => { j.log.push(s); }, j.id); j.state = "done"; } catch (e) { j.error = (e as Error).message; j.state = "failed"; } })();
	return { id: j.id };
}

type Handler = (q: URLSearchParams, body: unknown) => Promise<unknown>;
const num = (s: unknown): number => { const n = Number(s); if (!Number.isInteger(n) || n < 0) throw new Error("番号が違います"); return n; };
const routes: Record<string, Handler> = {
	"GET /api/state": async (): Promise<State> => {
		const j = await indexNow(); return { order: j.minOrder, made: j.made, cover: j.cover.cells, edits: (await allEdits()).map(e => ({ npix: e.npix, count: editCount(e) })), canUpload: false, target: "", sources: [], surfels: [], sourcesError: null, job: null } as State;
	},
	"GET /api/tile": async q => { const n = num(q.get("n")), t = await tile(n); return new Response(t.bytes as Uint8Array<ArrayBuffer>, { headers: { "X-Sha": t.sha, "X-From": t.from } }); },
	"GET /api/edits": async q => editsOf(num(q.get("n"))),
	"PUT /api/edits": async (q, body) => { const e = checkEdits(body); await write("edits", num(q.get("n")), hasEdits(e) ? e : undefined); return { ok: true }; },
	"GET /api/incoming": async q => { const n = num(q.get("n")); return (await settle()).handed.filter(x => x.to === n); },
	"GET /api/lod3": async q => { const n = num(q.get("n")); return (await lod3Items()).filter(i => i.npix === n); },
	"GET /api/glb": async q => new Response(await glb(q.get("sha") ?? "") as Uint8Array<ArrayBuffer>),
	"PUT /api/glb": async (_q, body) => { const b = body as Uint8Array; if (b.length > 100e6) throw new Error("GLB は 100 MB までです"); readGlb(b); const sha = (await sha256(b)).slice(0, 16); await write("glb", sha, b); return { sha, bytes: b.length }; },
	"GET /api/history": async q => history(num(q.get("n"))),
	"POST /api/diff": async (_q, body) => { const { npix, v } = body as { npix: number; v: number }; return start("diff", async log => { const { now, order } = await cell(npix), old = modelOf((await version(npix, v)).bytes, order, npix); log("棟ごとの重なりを比べています"); return compareCell(old, now); }); },
	"POST /api/export": async (_q, body) => { const { npix, format, levels } = body as { npix: number; format: string; levels: number[] }; return start("export", async (log, id) => {
		if (format !== "3dtiles") throw new Error("MLT の書き出しは、手元の版だけです");
		const order = (await indexNow()).minOrder, t = await tile(npix), edits = (await settle()).edits.find(e => e.npix === npix) ?? null; if (edits && edits.sha !== t.sha) throw new Error("タイルが置き場で変わりました。開き直してください"); const now = cellNow(modelOf(t.bytes, order, npix), edits), c = cellOf(order, npix), mine = [...new Set(Object.values(edits?.items ?? {}).map(i => i.source).filter(Boolean))].join(" · ");
		const r = await zipTileset(now, { order, name: `${c.ix}-${c.iy}`, levels, copyright: [(await indexNow()).attribution, mine].filter(Boolean).join(" · "), log }); files.clear(); files.set(id, r.bytes);
		return { name: r.name, bytes: r.bytes.length, buildings: r.buildings, structures: r.structures, trees: r.trees, notes: r.notes, file: "", url: `/api/file?job=${id}` };
	}); },
	"GET /api/file": async q => { const b = files.get(q.get("job") ?? ""); if (!b) throw new Error("そのファイルはありません"); return new Response(b as Uint8Array<ArrayBuffer>); },
	"GET /api/job": async q => { const j = jobs.get(q.get("id") ?? ""); if (!j) throw new Error("その処理はありません"); return new Response(JSON.stringify({ ...j, log: j.log.slice(-12) })); },
};
export async function call(method: string, path: string, body?: unknown): Promise<Response> {
	const u = new URL(path, location.origin), h = routes[`${method} ${u.pathname}`]; if (!h) throw new Error("この操作は、手元の版だけです");
	const r = await h(u.searchParams, body); return r instanceof Response ? r : new Response(JSON.stringify(r));
}
