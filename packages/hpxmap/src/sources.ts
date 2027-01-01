// unmap の EqualTiles 版のデータ源（2026-11-29）。
// 地図＝EqualTiles（HEALPix NESTED の等面積タイル・基底 12 面ごとの PMTiles＝z: Norder・x: ix・y: iy・docs/design/healpix.md §5）。
//   置き場には index.json と face{f}.pmtiles が並ぶ。既定はアプリのバケット（日本から Hugging Face は遅い）。?tiles=<置き場の URL> で差し替える。
// 地形と陰影＝EqualTiles の標高（2026-12-02・同じ等面積タイルの「親との差」hpxd・基底 12 面ごとの PMTiles・Norder 2〜9・日本は束によって 10 まで）。?demtiles=<置き場の URL> で差し替える。
//   ?gel=1（または ?gel=<pmtiles の URL>）＝前の GEL（Smart Maps Global Elevation Tiles・メルカトルのラスタ）へ戻す＝見比べ用。
// アプリは他のアプリの src を読まない（verify:app-imports）＝unmap と同じ小さな関数はここに写す
import { readHpxIndex } from "@ortho-earth/core/hpx-local";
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

/** 全球の EqualTiles の基図（OSM：earth・landuse・water・roads・places／Norder 4〜12・建物なし）の置き場。
 *  2026-12-05 から建物は別の束（DEFAULT_BUILDINGS）。建物入りの旧い束は GIS/hpx/osm-world/ に残してある（?tiles= で読める・戻す時の控え） */
export const DEFAULT_TILES = "https://r2.equaltiles.org/GIS/hpx/osm-world-base-mlt/";
/** 2026-12-07 Kenji「先に MVT を MLT に変えてしまいませんか」：基図は MLT 版（HF の equaltiles-osm-mlt を R2 へ写した物・同じ層・同じタイル・33.4 GB）。
 *  M1 の物差し（東京 75°・3 往復）で CPU 95.5 → 86.3 秒。MVT 版は GIS/hpx/osm-world-base/ に残してある（?tiles= で読める・戻す時の控え） */
export const DEFAULT_TILES_MVT = "https://r2.equaltiles.org/GIS/hpx/osm-world-base/";
/** 陸（earth）を持つ最も細かい段。それより細かいタイルの下には、この段の祖先の陸を敷く（焼きの --land-max） */
export const LAND_MAX_ORDER = 9;
/** 追加の束（土地利用 landuse＝Norder 10 まで・地名と駅の点 places）の置き場。主の束（45 GB）を焼き直さずに層を足す。?plus=<URL> で差し替え、?plus=0 で読まない */
export const DEFAULT_PLUS = "https://r2.equaltiles.org/GIS/hpx/osm-world-plus/";
/** 建物の束（2026-12-05・Kenji「建物を基図から分離」）。基図の束から buildings の層だけを抜いた物（split-healpix-pmtiles.mjs）・Norder 12 だけ。
 *  建物だけを差し替えられる（日本は PLATEAU・海外は Overture など）・建物の段より引いた所では読まない。?bldtiles=<URL> で差し替え、?bldtiles=0 で読まない */
export const DEFAULT_BUILDINGS = "https://r2.equaltiles.org/GIS/hpx/osm-world-buildings/";
/** 建物の束を既定で読むか（2026-12-05 高さ入りで焼き直して R2 に置いた＝true） */
export const BUILDINGS_ON = true;
/** 地理院の束（2026-12-05・Kenji「地理院ベクターをHEALPix化しよう」）＝国土地理院最適化ベクトルタイルを焼いた物・面 N1 だけ・Norder 4〜13。
 *  目録の replaces（roads・water・places・boundaries）で、この束がタイルを持つ所（日本）だけ OSM の同じ層を置き換える。?gsitiles=<URL> で差し替え、?gsitiles=1 で既定の置き場を試す、?gsitiles=0 で読まない */
export const DEFAULT_GSI = "https://r2.equaltiles.org/GIS/hpx/gsi-japan/";
/** 日本の建物の束（地理院の建物 BldA・Norder 13・余白で切れた建物はつないで 1 棟・目録の replaces＝buildings）。地理院の束と一緒に読む。?gsibld=<URL> で差し替え、?gsibld=0 で読まない */
/** 足形を外す前の地理院の建物の束（PLATEAU を読まない時＝ローエンド機・?plateau=0） */
export const DEFAULT_GSI_BUILDINGS_FULL = "https://r2.equaltiles.org/GIS/hpx/gsi-japan-buildings/";
export const DEFAULT_GSI_BUILDINGS = "https://r2.equaltiles.org/GIS/hpx/gsi-japan-buildings-v3/";   // v3（2026-12-09）＝PLATEAU のメッシュと重なる足形を外した版（drop-covered-buildings・代表点か面積 70% 以上・v2 は代表点だけ）＝PLATEAU の束と一緒に読む
/** 地理院の束を既定で読むか（2026-12-05 基図と建物を R2 に置いた・Kenji「切り替える」＝true・?gsitiles=0 で OSM だけ） */
export const GSI_ON = true;
/** PLATEAU の建物と橋梁（LOD2 の屋根・壁の三角形・MLT・全国 440 市区町村＋橋梁 42 セット）の束（2026-12-06 Kenji「焼きあがったら plateau が出ることを既定にしましょう」） */
export const DEFAULT_PLATEAU = "https://r2.equaltiles.org/GIS/hpx/plateau-japan-v2/";   // v2（2026-12-06）＝置き換え（replaces）なし＝市区町村の境で地理院の建物が消えない。足形は地理院の v2 の束が外してある＝必ず対で切り替える
/** PLATEAU の束を既定で読む（?plateau=0 で読まない・?plateau=<URL> で差し替え） */
export const PLATEAU_ON = true;
export const PLATEAU_ATTRIBUTION = '<a href="https://www.mlit.go.jp/plateau/" target="_blank">3D都市モデル（Project PLATEAU）国土交通省</a>（CC BY 4.0）を加工して作成';
/** 国ごとの全国 LoD2 の建物の束（MLT のメッシュ・目録の covers＝下の建物の足形を棟ごとに外す＝国境で隣の国の建物が消えない・2026-12-09 オランダ 3D BAG から）。
 *  既定で読む束。?lod2=<URL>[,<URL>…] で差し替え、?lod2=0 で読まない。ローエンド機は読まない（PLATEAU と同じ） */
export const DEFAULT_LOD2: readonly string[] = [
	"https://r2.equaltiles.org/GIS/hpx/lod2-nl-3dbag/",   // オランダ 3DBAG v2025.09.03 LoD2.2（2026-12-09・1,078 万棟・1.81 GB）
	"https://r2.equaltiles.org/GIS/hpx/lod2-ch-swissbuildings3d/",   // スイス swissBUILDINGS3D 3.0 Beta（2026-12-09・232 万棟・1.04 GB・地面の欄が空の棟を直した版）
	"https://r2.equaltiles.org/GIS/hpx/lod2-lu-act/",   // ルクセンブルク ACT 3D 建物 2023 v2 LoD2.2（2026-12-09・23.8 万棟・62 MB・CC0）
	"https://r2.equaltiles.org/GIS/hpx/lod2-ee-maaruum/",   // エストニア Maa- ja Ruumiamet LOD2（2026-12-09・85.6 万棟・106 MB・出典とライセンスへのリンクが要る）
];
/** 河津七滝ループ橋（VIRTUAL SHIZUOKA の点群から起こした軽い版・bridges3d・Norder 12 の 1 枚・62 KB・2026-12-23）。新版の既定で重ねる。作り方は apps/kawazu/README.md */
export const KAWAZU_BRIDGE = "https://r2.equaltiles.org/GIS/hpx/kawazu-bridge/";
/** LoD2 の束の出典（置き場の名前で引く） */
const KAWAZU_RE = /kawazu-bridge/i;
export const LOD2_ATTRIBUTIONS: readonly [RegExp, string][] = [
	[/3dbag/i, '<a href="https://3dbag.nl/" target="_blank">3DBAG</a> by tudelft3d and 3DGI (CC BY 4.0)'],
	[/swiss/i, '<a href="https://www.swisstopo.admin.ch/" target="_blank">swissBUILDINGS3D © swisstopo</a>'],
	[/lod2-lu-act/i, '<a href="https://data.public.lu/" target="_blank">Bâtiments 3D © ACT Luxembourg</a> (CC0)'],
	[/maaruum/i, 'Building 3D model data: <a href="https://geoportaal.maaruum.ee/" target="_blank">Republic of Estonia Land and Spatial Development Board</a> 2026 (<a href="https://geoportaal.maaruum.ee/opendata-licence" target="_blank">licence</a>)'],
	[KAWAZU_RE, '<a href="https://registry.opendata.aws/virtual_shizuoka/" target="_blank">静岡県 VIRTUAL SHIZUOKA</a>（CC BY）を加工して作成'],
];
export const lod2Attribution = (urls: readonly string[]): string[] => [...new Set(urls.flatMap(u => LOD2_ATTRIBUTIONS.filter(([re]) => re.test(u)).map(([, a]) => a)))];
/** 建物の束・差し替えの束の目録の出典（地の文）を画面の出典へ。「·」「;」・改行で区切った項目ごとに重複を除き、OSM の項は基図の出典と重なるので出さない（2026-12-21 ヘッセン：dl-de/by-2-0 は出典を見せるのが条件） */
export const buildingsAttribution = (texts: readonly (string | null | undefined)[]): string[] => [...new Set(texts.flatMap(t => (t ?? "").split(/\s*(?:·|;|\n)\s*/)).map(t => t.trim()).filter(t => t && !/^©?\s*OpenStreetMap\b/i.test(t)))].map(escHtml);
/** 新版の建物の束（jtrial/world/buildings/）に焼く時に統合した各国の LoD2 の出典。建物の目録（版数 1.0＝2027-01-02 から）が国と州ごとに言うので、目録が読めないか前の版の時だけ頁が足す */
export const V3_BUILDINGS_LOD2_ATTRIBUTIONS: readonly string[] = [
	...LOD2_ATTRIBUTIONS.filter(([re]) => re !== KAWAZU_RE).map(([, a]) => a),   // 橋の束は建物の束に統合していない（束の出典の方で出る）
	'LoD2 3D-Gebäudemodelle © GeoBasis-DE / Vermessungsverwaltungen der Länder (<a href="https://www.govdata.de/dl-de/by-2-0" target="_blank">dl-de/by-2-0</a>, dl-de/zero-2-0, CC BY 4.0)',
	'Modele 3D budynków LOD2 © <a href="https://www.geoportal.gov.pl/" target="_blank">GUGiK</a>',
	'3D Building Model © <a href="https://opendata.cityofnewyork.us/" target="_blank">City of New York</a>',
];
/** 建物の目録の出典が各国の LoD2 を言っていなければ、上の文を足す */
export const v3BuildingsLod2 = (catalogs: readonly (string | null | undefined)[]): readonly string[] => catalogs.some(t => t?.includes("3DBAG")) ? [] : V3_BUILDINGS_LOD2_ATTRIBUTIONS;
export const GSI_ATTRIBUTION = '<a href="https://github.com/gsi-cyberjapan/optimal_bvmap" target="_blank">国土地理院最適化ベクトルタイル</a>を加工して作成';
/** 土地利用（landuse）を持つ最も細かい段（焼きの --landuse-max）。それより細かいタイルの下には、この段の祖先の緑を敷く */
export const LANDUSE_MAX_ORDER = 10;
export const TILES_ATTRIBUTION = '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap</a> · EqualTiles';

/** 全球の EqualTiles の標高（GEL＋極域は Copernicus GLO-30＋粗い段の海は GEBCO・束によって日本は地理院 DEM10B の Norder 10）の置き場 */
export const DEFAULT_DEM = "https://r2.equaltiles.org/GIS/hpx/dem-world/";
/** 目録（index.json）の出典が読めなかった時の表記。束の中身（日本が地理院の版か GEL の版か）は目録が正＝読めたらそちらを出す */
export const DEM_ATTRIBUTION = "EqualTiles DEM: Smart Maps GEL (NASADEM, Global Map) CC0; GEBCO Grid; produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved";
const escHtml = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** EqualTiles の標高の地形（globe の opts.terrain／addSource にそのまま渡す）。attribution＝目録の出典の文（地の文＝HTML に直して出す） */
export const equalTilesTerrain = (url: string, attribution: string | null = null) => ({
	source: { type: "equaltiles-dem" as const, url, attribution: escHtml(attribution || DEM_ATTRIBUTION) },
});

declare const __HPX_AUTHALIC__: boolean | undefined;
export const V3 = "https://r2.equaltiles.org/GIS/hpx/jtrial/world/";
/** 大きな 4 束を 512 MB 未満の parts に切った置き場（2026-12-26・Kenji「R2 に置いたら高速に」）：Cloudflare は 512 MB を超えるファイルを拠点に置かない＝面のままだと毎回 R2 本体まで行く。
 *  中身と made は V3 の同じ名前の束と同じ。V3 の束を差し替えたら、こちらも scripts/split-healpix-parts.mjs で切り直して上げる（上げないと頁には古い方が出る） */
export const V3_PARTS = "https://r2.equaltiles.org/GIS/hpx/jtrial-parts/";
/** 端末に保存する時に読む置き場：保存は面ごとのアーカイブから切り出す（area-cells.ts の faceUrl）＝parts の束は、同じ中身の面ごとの束へ読み替える */
export const wholeFaces = (base: string): string => base.startsWith(V3_PARTS) ? V3 + base.slice(V3_PARTS.length) : base;
const V3_DEFAULTS: Record<string, string> = { tiles: V3_PARTS + "base/", plus: V3 + "places/", demtiles: V3_PARTS + "dem/", bldtiles: V3_PARTS + "buildings/", bldpatch: V3_PARTS + "buildings-patch/", roadpatch: V3 + "roads-patch/", gsitiles: "0", plateau: "0", lod2: KAWAZU_BRIDGE, infra: V3 + "japan-infra/", lod3: V3 + "buildings-lod3/" };
/** 日本だけの索道（ロープウェイ・ゴンドラ・スキー場のリフト＝地理院の最適化ベクトルタイルの RailCL「索道」）と送電線（形は地理院 PwrTrnsmL・属性は OSM）・鉄塔（OSM の power=tower）の束（2026-12-25・Kenji「V2 にあった物をまとめる」）。
 *  層 aerialways（kind＝aerialway）と power（kind＝line・minor_line・tower・voltage＝kV）・面 N1・Norder 8〜12（2 段飛ばし）・replaces なし（基図に重ねるだけ）。焼き方は bake-healpix-osm.mjs の --only=aerialways,power。
 *  新版の組み（V3_DEFAULTS）では既定で読む（2026-12-25 R2 に上げた・Kenji「上げて」）。旧版の組みは等積緯度でない＝読まない（INFRA_ON）。?infra=1＝既定の置き場・?infra=<URL>＝差し替え・?infra=0＝読まない */
export const DEFAULT_INFRA = V3 + "japan-infra/";
export const INFRA_ON = false;
/** 2026-12-25 送電線を power-grid-survey の公開用の版（demo/）に替えた（Kenji のカード「公開用の版に替える」）＝線の形は地理院（PwrTrnsmL）・電圧と名前と事業者は OSM・鉄塔は OSM。電力会社の資料は入っていない */
export const INFRA_ATTRIBUTION = '索道と送電線の形：<a href="https://github.com/gsi-cyberjapan/optimal_bvmap" target="_blank">国土地理院最適化ベクトルタイル</a>を加工して作成 · 送電線の属性と鉄塔：© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors';
export interface Sources { /** LoD3 の建物の置き場（棟ごとの GLB と目録・null＝読まない）。?lod3=<URL>＝差し替え・?lod3=0＝読まない・置き場が無ければ何も起きない・2026-12-27 */ lod3: string | null; /** 索道と送電線・鉄塔の束（日本だけ・null＝読まない） */ infra: string | null; /** OSM の木の束（?treetiles=・?trees=osm で街路樹として描く・2026-12-24 の試し） */ trees: string | null; tiles: string; plus: string | null; /** 道の種類の直しの束（null＝読まない）。升の道の層を丸ごと差し替える・一覧は road-fixes.json・2026-12-24 */ roadPatch: string | null; /** 地理院の束（null＝読まない＝日本も OSM） */ gsi: string | null; /** 日本の建物の束（地理院の束を読む時だけ） */ gsiBld: string | null; /** PLATEAU LOD2 の建物と橋梁の束（MLT・屋根と壁の三角形・既定で読む・?plateau=0＝読まない＝null） */ plateau: string | null; /** 国ごとの全国 LoD2 の束（3D BAG など・covers で下の足形を棟ごとに外す） */ lod2: string[]; /** 建物の束（null＝読まない＝基図の束に建物がある時だけ建物が出る） */ bld: string | null; /** 建物の束の局所の差し替え（変わった升だけ・目録の replaces と cover で本体の升を丸ごと差し替える・patch-bundle.mjs・2026-12-19）。建物の束を読む時だけ */ bldPatch: string | null; /** EqualTiles の標高の置き場（null＝GEL を使う） */ dem: string | null; gel: string }
/** 頁の URL（?tiles=・?plus=・?gsitiles=・?bldtiles=・?demtiles=・?gel=）から読む源を決める。置き場は必ず / で終える */
/** low＝ローエンド機（boot/tier の lowMem・?lowmem=1）：PLATEAU を既定で読まない（Kenji 2026-12-07「とりあえず、ローエンド機は plateau なしで」）。?plateau= を付ければ読む */
export function sourcesFrom(href: string, { low = false }: { low?: boolean } = {}): Sources {
	const q = new URL(href).searchParams, slash = (u: string) => u.replace(/\/?$/, "/");
	// 新しい版の組み（__HPX_AUTHALIC__）は新しい版の束だけが合う（2026-12-15・Kenji「URL に何も付けずに動くように」）：付いていない項目は新しい版の置き場で埋め、
	//   まだ旧い版しか無い束（地理院・PLATEAU・各国の LoD2）は読まない（?lod2= の既定は橋の束だけ）。付ければ従来どおり差し替えられる
	if (typeof __HPX_AUTHALIC__ !== "undefined" && __HPX_AUTHALIC__) {
		if (q.has("tiles") && !q.has("roadpatch")) q.set("roadpatch", "0");   // 道の直しは既定の基図から作った物＝別の基図には重ねない
		for (const [k, v] of Object.entries(V3_DEFAULTS)) if (!q.has(k)) q.set(k, v);
	}
	const plus = q.get("plus") === "0" ? null : slash(safeUrl(q.get("plus"), href) ?? DEFAULT_PLUS);
	// BUILDINGS_ON が false なら既定で読まない（?bldtiles=1 で既定の置き場を試す）
	const bq = q.get("bldtiles"), bld = bq === "0" || (!bq && !BUILDINGS_ON) ? null : slash((bq === "1" ? null : safeUrl(bq, href)) ?? DEFAULT_BUILDINGS);
	const xq = q.get("bldpatch"), xu = !bld || !xq || xq === "0" ? null : safeUrl(xq, href), bldPatch = xu ? slash(xu) : null;   // 新版の既定は V3_DEFAULTS（旧版には差し替えの束が無い）
	const l3 = q.get("lod3"), l3u = !bld || low || !l3 || l3 === "0" ? null : safeUrl(l3, href), lod3 = l3u ? slash(l3u) : null;   // 新版の既定は V3_DEFAULTS（GLB は authalic のタイルと組）・ローエンド機は読まない
	const rq = q.get("roadpatch"), ru = !rq || rq === "0" ? null : safeUrl(rq, href), roadPatch = ru ? slash(ru) : null;   // 新版の既定は V3_DEFAULTS（旧版には無い）
	const gq = q.get("gsitiles"), gsi = gq === "0" || (!gq && !GSI_ON) ? null : slash((gq === "1" ? null : safeUrl(gq, href)) ?? DEFAULT_GSI);
	const pq = q.get("plateau"), plateau = pq === "0" || (!pq && (!PLATEAU_ON || low)) ? null : slash((pq === "1" ? null : safeUrl(pq, href)) ?? DEFAULT_PLATEAU);   // 既定で読む（2026-12-06）・ローエンド機は読まない
	// 地理院の建物：PLATEAU と一緒なら重なる足形を外した v2、PLATEAU を読まないなら外す前の束（v2 だけだと PLATEAU の所の建物が抜ける）
	const gbq = q.get("gsibld"), gsiBld = !gsi || gbq === "0" ? null : slash(safeUrl(gbq, href) ?? (plateau ? DEFAULT_GSI_BUILDINGS : DEFAULT_GSI_BUILDINGS_FULL));
	const lq = q.get("lod2"), lod2 = lq === "0" ? [] : lq ? lq.split(",").map(u => safeUrl(u, href)).filter((u): u is string => !!u).map(slash) : (low ? [] : DEFAULT_LOD2.map(slash));
	const gelQ = q.get("gel"), useGel = gelQ != null && gelQ !== "" && gelQ !== "0";
	const tq = q.get("treetiles"), tu = tq ? safeUrl(tq, href) : null;
	const iq = q.get("infra"), infra = iq === "0" || (!iq && !INFRA_ON) ? null : slash((iq === "1" || !iq ? null : safeUrl(iq, href)) ?? DEFAULT_INFRA);
	return { lod3, infra, trees: tu ? slash(tu) : null, tiles: slash(safeUrl(q.get("tiles"), href) ?? DEFAULT_TILES), plus, roadPatch, gsi, gsiBld, plateau, lod2, bld, bldPatch, dem: useGel ? null : slash(safeUrl(q.get("demtiles"), href) ?? DEFAULT_DEM), gel: (gelQ === "1" ? null : safeUrl(gelQ, href)) ?? DEFAULT_GEL };
}

export interface TilesProbe { ok: boolean; reason?: string; minOrder?: number; maxOrder?: number; faces?: number; bytes?: number; made?: string; /** 目録の出典（標高の束） */ attribution?: string; /** 建物ごとの出どころの符号（属性 source）→ 名前とライセンス */ sources?: Record<string, { name?: string; license?: string }>; ms: number }
/** 置き場の目録（index.json）を読んで札に出す。バケットの JSON は gzip のまま届く事がある＝自分で解く（core の読み口と同じ） */
export async function probeTiles(base: string, fetchFn: typeof fetch = fetch): Promise<TilesProbe> {
	const t0 = performance.now(), ms = () => Math.round(performance.now() - t0);
	try {
		// 地図の読み口と同じ読み（同じ 5 分の窓の URL を 1 本だけ取って分け合う・2026-12-17：札が別の URL で同じ目録を取り直していた）
		const timeout = AbortSignal.timeout(15000);
		const j = await readHpxIndex(base, null, (u, init) => fetchFn(u, { ...init, credentials: "omit", signal: timeout }), "index.json") as { minOrder?: number; maxOrder?: number; made?: string; attribution?: unknown; sources?: unknown; faces?: { bytes?: number }[]; parts?: { files?: unknown } };
		const pf = j.parts?.files; let partBytes = 0; if (pf instanceof Float64Array) for (let i = 3; i < pf.length; i += 4) partBytes += pf[i];   // parts に切った束の大きさ（readHpxIndex が詰めた形）
		if (!Number.isInteger(j.minOrder) || !Number.isInteger(j.maxOrder) || !Array.isArray(j.faces)) return { ok: false, reason: "index.json is not an EqualTiles index", ms: ms() };
		return { ok: true, minOrder: j.minOrder, maxOrder: j.maxOrder, faces: j.faces.length, bytes: j.faces.reduce((s, f) => s + (f.bytes ?? 0), partBytes), made: j.made, ...(typeof j.attribution === "string" ? { attribution: j.attribution } : {}), ...(j.sources && typeof j.sources === "object" && !Array.isArray(j.sources) ? { sources: j.sources as TilesProbe["sources"] } : {}), ms: ms() };
	} catch (e) { const h = /index HTTP (\d+)/.exec(String((e as Error)?.message ?? "")); return { ok: false, reason: h ? `index.json HTTP ${h[1]}` : `network or CORS (${(e as Error).name})`, ms: ms() }; }
}
