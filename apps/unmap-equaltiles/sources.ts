// unmap の EqualTiles 版のデータ源（2026-11-29）。
// 地図＝EqualTiles（HEALPix NESTED の等面積タイル・基底 12 面ごとの PMTiles＝z: Norder・x: ix・y: iy・docs/design/healpix.md §5）。
//   置き場には index.json と face{f}.pmtiles が並ぶ。既定はアプリのバケット（日本から Hugging Face は遅い）。?tiles=<置き場の URL> で差し替える。
// 地形＝unmap と同じ GEL（Smart Maps Global Elevation Tiles・メルカトルのラスタ）。?gel=<pmtiles の URL> で差し替える。
// アプリは他のアプリの src を読まない（verify:app-imports）＝unmap と同じ小さな関数はここに写す
export const DEFAULT_GEL = "https://data.source.coop/smartmaps/gel/gel.pmtiles";
export const GEL_ATTRIBUTION = '<a href="https://source.coop/smartmaps/gel" target="_blank">Smart Maps GEL (NASADEM, Global Map) CC0</a>';
/** URL の門：https だけ（localhost と同じオリジンの http は可）。ダメなら null＝既定へ */
export function safeUrl(q: string | null, base: string): string | null {
	if (!q) return null;
	try {
		const u = new URL(q, base);
		const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
		if (u.protocol === "https:" || (u.protocol === "http:" && (local || u.origin === new URL(base).origin))) return u.href;
	} catch { /* 下で null */ }
	return null;
}
/** GEL の地形（MapLibre の raster-dem と同じ形・tiles は pmtiles:// のアーカイブ 1 つ） */
export const gelTerrain = (gel: string) => ({
	source: { type: "raster-dem" as const, tiles: [gel.startsWith("pmtiles://") ? gel : "pmtiles://" + gel], encoding: "mapbox" as const, tileSize: 512, minzoom: 2, maxzoom: 12, attribution: GEL_ATTRIBUTION },
});
/** GEL の頭（PMTiles v3 の 127 バイト）を Range で読めるか */
export async function probeGel(url: string, fetchFn: typeof fetch = fetch): Promise<{ ok: boolean; reason?: string; minZoom?: number; maxZoom?: number; ms: number }> {
	const t0 = performance.now(), ms = () => Math.round(performance.now() - t0);
	try {
		const r = await fetchFn(url, { headers: { Range: "bytes=0-126" }, credentials: "omit", signal: AbortSignal.timeout(15000) });
		if (r.status !== 206) { r.body?.cancel().catch(() => {}); return { ok: false, reason: r.ok ? "Range ignored (200)" : `HTTP ${r.status}`, ms: ms() }; }
		const b = new Uint8Array(await r.arrayBuffer());
		if (b.length < 127 || new TextDecoder().decode(b.subarray(0, 7)) !== "PMTiles" || b[7] !== 3) return { ok: false, reason: "not a PMTiles v3 archive", ms: ms() };
		return { ok: true, minZoom: b[100], maxZoom: b[101], ms: ms() };
	} catch (e) { return { ok: false, reason: `network or CORS (${(e as Error).name})`, ms: ms() }; }
}

/** 全球の EqualTiles（OSM：earth・water・roads・buildings／Norder 4〜12）の置き場 */
export const DEFAULT_TILES = "https://api.ortho-earth.com/bucket/GIS/hpx/osm-world/";
/** 陸（earth）を持つ最も細かい段。それより細かいタイルの下には、この段の祖先の陸を敷く（焼きの --land-max） */
export const LAND_MAX_ORDER = 9;
/** 追加の束（土地利用 landuse＝Norder 10 まで・地名と駅の点 places）の置き場。主の束（45 GB）を焼き直さずに層を足す。?plus=<URL> で差し替え、?plus=0 で読まない */
export const DEFAULT_PLUS = "https://api.ortho-earth.com/bucket/GIS/hpx/osm-world-plus/";
/** 土地利用（landuse）を持つ最も細かい段（焼きの --landuse-max）。それより細かいタイルの下には、この段の祖先の緑を敷く */
export const LANDUSE_MAX_ORDER = 10;
export const TILES_ATTRIBUTION = '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap</a> · EqualTiles';

export interface Sources { tiles: string; plus: string | null; gel: string }
/** 頁の URL（?tiles=・?plus=・?gel=）から読む源を決める。置き場は必ず / で終える */
export function sourcesFrom(href: string): Sources {
	const q = new URL(href).searchParams, slash = (u: string) => u.replace(/\/?$/, "/");
	const plus = q.get("plus") === "0" ? null : slash(safeUrl(q.get("plus"), href) ?? DEFAULT_PLUS);
	return { tiles: slash(safeUrl(q.get("tiles"), href) ?? DEFAULT_TILES), plus, gel: safeUrl(q.get("gel"), href) ?? DEFAULT_GEL };
}

export interface TilesProbe { ok: boolean; reason?: string; minOrder?: number; maxOrder?: number; faces?: number; bytes?: number; made?: string; ms: number }
/** 置き場の目録（index.json）を読んで札に出す。バケットの JSON は gzip のまま届く事がある＝自分で解く（core の読み口と同じ） */
export async function probeTiles(base: string, fetchFn: typeof fetch = fetch): Promise<TilesProbe> {
	const t0 = performance.now(), ms = () => Math.round(performance.now() - t0);
	try {
		const r = await fetchFn(base + "index.json", { credentials: "omit", signal: AbortSignal.timeout(15000) });
		if (!r.ok) return { ok: false, reason: `index.json HTTP ${r.status}`, ms: ms() };
		let b = new Uint8Array(await r.arrayBuffer());
		if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
		const j = JSON.parse(new TextDecoder().decode(b)) as { minOrder?: number; maxOrder?: number; made?: string; faces?: { bytes?: number }[] };
		if (!Number.isInteger(j.minOrder) || !Number.isInteger(j.maxOrder) || !Array.isArray(j.faces)) return { ok: false, reason: "index.json is not an EqualTiles index", ms: ms() };
		return { ok: true, minOrder: j.minOrder, maxOrder: j.maxOrder, faces: j.faces.length, bytes: j.faces.reduce((s, f) => s + (f.bytes ?? 0), 0), made: j.made, ms: ms() };
	} catch (e) { return { ok: false, reason: `network or CORS (${(e as Error).name})`, ms: ms() }; }
}
