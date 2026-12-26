// 標高アトラス（altpbf 多解像度）：ズームで R90/R10/R01 を選び、視野を覆うセル群を1枚のアトラスへ。
// R01(1°・秒単位)まで寄れるので城下の地形が正確＝建物が実地形に接地する。
// DOM に触れない純ロジック＝ render worker（OffscreenCanvas側）からそのまま使える。読込インジケータは
// onPending コールバックで外へ通知し、DOM を持つ側（main）が表示する。
import { unproject, cameraState, lonlatTo3D, betaToLonLat, WORLD_PX } from "./camera.ts";
import { downsampleFlipped, cropResample, SEA_FLOOR } from "./elevation.ts";
import { createTileLoader, WORLD_ATLAS, WORLD_ATLAS_CELL, worldAtlasCell, sampleWorldAtlas } from "./elevation/index.ts";
import { createHpxElevSource } from "./elevation/healpixsrc.ts";   // 標高の HEALPix タイル（?hpx=1・docs/design/healpix.md）
import type { HpxElevSource } from "./elevation/healpixsrc.ts";
import { createDemSource } from "./dem-src.ts";   // 外来の標高タイル（raster-dem・#36）＝最も細かい段（R01）のセルを上書き
import type { CameraPose, CameraState, LonLat } from "./camera.ts";
import type { ElevGrid, ElevTileGrid } from "./elevation.ts";
import type { DtmDecl, TileLoader, ElevTile } from "./elevation/index.ts";
import type { DemCell, DemSource, DemSpecInput } from "./dem-src.ts";
import type { QmeshSpecInput } from "./qmesh-src.ts";

/** アトラスへ上げる標高タイル（altpbf の生タイル・または DEM で上書きしたセル） */
export type TerrainTile = ElevTile | DemCell;
/** renderer へ渡すセルの中身：CPU 再標本化の Float32・または GPU 再標本化の記述子（renderer.gpuResample） */
export type CellPayload = Float32Array | { tile: ElevTileGrid; mode: "down"; edge: number; sea?: boolean } | { tile: ElevTileGrid; mode: "crop"; lng0: number; lat0: number; span: number; sea?: boolean } | { atlas: ElevGrid; mode: "world"; cx: number; cy: number };
/** 地形の renderer 契約（gl/renderer.js・gpu/renderer.js が実装） */
export interface TerrainRenderer { set(slot: string, data?: unknown, extra?: unknown): void; gpuResample?: boolean }
export type PendingCallback = (n: number, range: number, stat?: string | null) => void;
export interface TerrainOptions {
	renderer: TerrainRenderer; requestDraw: () => void; exag: number; earthM: number; apiUrl?: string; onPending?: PendingCallback | null;
	lowMem?: boolean; noMixed?: boolean; noFar?: boolean; noNear?: boolean;
	/** R01（1°・細密）へ切り替えるズーム（既定 13）。上げると R01 の読み込み（1 窓 9 枚・1 枚数十 MB のデコード）が始まる段が深くなり、混成窓・近景層の段も同じ幅だけずれる（?r01z=N・LOW_MEM 向け） */
	r01Zoom?: number; dtm?: DtmDecl | null; dem?: DemSpecInput | QmeshSpecInput | null; gMax?: number | null;
	/** 検定用：標高タイルの読み手を直に渡す（無ければ createTileLoader＝altpbf） */
	tileLoader?: TileLoader | null;
	/** R10 のセル（近窓・遠景層）を HEALPix の標高タイル（GIS/hpx/elev）から埋める（既定は従来の R10 の生タイル）。true＝HEALPix の方が取り寄せが軽い密度だけ（Norder 3・4＝?hpx=1）・2＝R10 のセル全部（Norder 5 まで＝?hpx=2・継ぎ目の目視用）。源を直に渡すのは検定用 */
	hpx?: boolean | 2 | HpxElevSource | null;
	/** 全球の床（R90 の固定窓 4×2＝全球ハイプソと z<8 の遠景の床）を HEALPix の標高タイル（Norder 0〜2）から埋める（既定は全球アトラス WORLD_ATLAS）。
	 *  取れない時は従来の全球アトラスへ落ちる。源を直に渡すのは検定用（EqualTiles の頁＝opts.equalTiles.elevation・?hpxfloor=1） */
	hpxFloor?: boolean | HpxElevSource | null;
	/** 地面をタイルごとに描いている（hpxground）＝その間アトラスは粗い段（R10・R90）だけ＝近景（R01・混成・足元）は地面のタイルが担う（2026-12-19） */
	groundTiles?: ((zoom: number) => boolean) | null;
}
/** 視野を覆うセル窓（range 刻みの原点セルと枚数・cellRes＝1 セルの texel） */
export interface CellWindow { range: number; originCX: number; originCY: number; cellsX: number; cellsY: number; cellRes: number; wanted?: Set<string> | null }
export interface TerrainSize { w: number; h: number }
export interface TerrainDebug {
	gen: string; loader: string | null; atlasKey: string; staging: boolean; stagePending: number; pendingElev: number; loaded: number; written: number; fails: [string, number][];
	farKey: string; farLoaded: number; farWritten: number; farFails: [string, number][]; nearKey: string; nearFails: [string, number][]; fineKey: string; lru: number; bytes: number; world: string;
	lastCam: { z: number; c: number[]; p: number } | null; lastSize: TerrainSize | null;
}
export interface Terrain {
	ensure(cam: CameraPose, size: TerrainSize): boolean; sampleElev(lon: number, lat: number): number; /** sampleElev を 1 セルに束ねた速い版（建物の接地リフトの焼き込み＝数万頂点/バッチ）：始点のセルで引き、外れた点は sampleElev へ */ elevSampler(lon: number, lat: number): (lon: number, lat: number) => number; /** 直近の ensure が決めた DTM 保証域（メッシュ接地リフトが有効な経緯度域・無し＝null） */ liftBounds(): number[] | null; prefetch(cellLng: number, cellLat: number, range: number): Promise<TerrainTile | null>;
	prefetchWorld(): Promise<void>; bytes(): number; debug(): TerrainDebug; /** 遠景層（R10 の far アトラス）に載った最大標高（m）・遠景層なし＝0 */ farMaxElev(): number; setDem(spec: DemSpecInput | QmeshSpecInput | null): void; demHeight(lon: number, lat: number, zHint?: number | null): Promise<number | null>;
}
interface PerfHitch { elev: number; scene: number; resMs?: number; resMax?: number; upMs?: number; upMax?: number; cellN?: number }
interface PerfSelf { __perfElev?: boolean; __perfElevLast?: { gpu?: boolean; raw: number; f16: number; write: number } | null; __perfHitch?: PerfHitch }
interface WindowChoice { ax: number; bx: number; ay: number; by: number; score: number; coversAll: boolean }

// 申告された裸地標高(DTM)域と、リフト窓の重なりを取る（[lng0,lat0,spanLng,spanLat]・重なり無し=null）。
// 純関数＝Node で検定できる（tests/t-dtm.mjs）。dtm 未申告＝裸地の保証がない＝リフトしない。
export function clipToDTM(box: number[] | null | undefined, dtm: number[] | null | undefined): number[] | null {
	if (!box || !dtm) return null;
	const x0 = Math.max(box[0], dtm[0]), y0 = Math.max(box[1], dtm[1]);
	const x1 = Math.min(box[0] + box[2], dtm[2]), y1 = Math.min(box[1] + box[3], dtm[3]);
	return (x1 > x0 && y1 > y0) ? [x0, y0, x1 - x0, y1 - y0] : null;
}

// dtm＝呼び出し側が申告する裸地標高の域 { bbox:[西,南,東,北], range, brand }。段(range)だけでは
// その段が裸地か表層かを決められない＝日本の R01 は DEM10B(裸地) だが国外の R01 は AW3D30(表層)。
// 未申告＝保証なし＝接地リフトをしない（建物は海面高に置く）。地域の知識はアプリが持つ（2026-09-17）。
// dem＝外来の標高タイル（raster-dem の spec・#36）。R01・R10 のセルを上書きする（DEM が有効な画素だけ・無い所は altpbf の標高のまま）。
//   dem.dtm＝true（裸地の申告）なら、地域の申告が無い所ではその範囲で接地リフトしてよい。setDem(spec|null) で生き替え。
export function createTerrain({ renderer, requestDraw, exag, earthM, apiUrl, onPending, lowMem = false, noMixed = false, noFar = false, noNear = false, r01Zoom = 13, dtm = null, dem = null, gMax = null, tileLoader = null, hpx = null, hpxFloor = null, groundTiles = null }: TerrainOptions): Terrain {   // gMax＝地形メッシュ格子の天井（?gmax=・perf plan §1 計器 c・null＝既定 1536/lowMem 1024）
	const dtmDecl = dtm || null;
	const hpxSrc: HpxElevSource | null = hpx === true || hpx === 2 ? createHpxElevSource({ apiUrl, lowMem, skipAbove: hpx === 2 ? null : 4 }) : hpx || null;
	if (hpxSrc) console.log(`[terrain] hpx=${hpx === 2 ? 2 : 1} (R10 cells from HEALPix elevation tiles)`);
	// 全球の床の源＝粗い段だけ（90° のセル 1024 texel＝Norder 1・512 texel＝Norder 0）。R10 の源（hpxSrc＝Norder 3〜5）とは別の器＝セルの控えを食い合わない
	const floorSrc: HpxElevSource | null = hpxFloor === true ? createHpxElevSource({ apiUrl, lowMem, minOrder: 0, maxOrder: 2 }) : hpxFloor || null;
	if (floorSrc) console.log("[terrain] hpxFloor=1 (world floor from HEALPix elevation tiles)");
	const S = self as unknown as PerfSelf;
	// 計器 a（perf plan §1・?perf=1）：セル 1 枚の再標本化（resample）と GPU への上げ（upload＝f16 変換＋writeTexture 発行）の時間。
	// どちらも描画スレッド＝4ms 超は 1 フレーム落ちの引っ掛かり＝即 console・累計は self.__perfHitch.elev（mem テレメトリで main へ）。
	// upload 行には renderer（WebGPU）の writeCell が残す f16／write の内訳を添える（GL は f16 変換が無い＝内訳なし）
	const perfT = <T,>(what: "resample" | "upload", N: number, fn: () => T): T => {
		if (!S.__perfElev) return fn();
		const t0 = performance.now(), r = fn(), ms = performance.now() - t0, d = what === "upload" ? S.__perfElevLast : null;
		const H = (S.__perfHitch ||= { elev: 0, scene: 0 });
		// 累計（mem テレメトリ→ベンチ台）：resample／upload の合計 ms・最大・上げたセル数＝「セル 1 枚あたりの実測 ms」を前後で比べる物差し（perf plan P1）
		if (what === "resample") { H.resMs = (H.resMs || 0) + ms; H.resMax = Math.max(H.resMax || 0, ms); }
		else { H.upMs = (H.upMs || 0) + ms; H.upMax = Math.max(H.upMax || 0, ms); H.cellN = (H.cellN || 0) + 1; }
		if (ms > 4) { H.elev++; console.log(`[elev] ${what} N=${N} ${ms.toFixed(1)}ms${d ? (d.gpu ? ` (gpu raw ${(d.raw / 1048576).toFixed(1)}MB)` : ` (f16 ${d.f16.toFixed(1)} write ${d.write.toFixed(1)})`) : ""}`); }
		return r;
	};
	const putCell = (slot: string, data: CellPayload, cx: number, cy: number, N: number): void => perfT("upload", N, () => renderer.set(slot, data, { cx, cy, cellRes: N }));
	// GPU 再標本化（perf plan P1 step 1・2026-09-27）：renderer が gpuResample を掲げる（WebGPU・?cpuelev=1 でない）なら生タイルの記述子を渡し、
	// 再標本化＋f16 変換を GPU で（描画スレッドの N² ループが消える）。無ければ従来＝ここで Float32 セルを作って上げる（GL・逃げ道）。
	// 記述子の CPU 退避（型が想定外など）は renderer 側＝同じ式（elevation.js）＝絵は同じ。
	const gpuRs = !!renderer.gpuResample;
	// 縁の除外（downsampleFlipped の M）＝fill の縁を持つ ALOS の R01 だけ 2。GEBCO の R10/R90・brand 銘（DEM10B）の R01 は 0＝
	// 10° の境で両側 2 画素をクランプして継ぎ目の帯を作らない（2026-10-02・東北 140°E）
	const edgeOf = (tile: TerrainTile): number => (tile.range === 1 && !(dtm?.brand && String(tile.source || "").startsWith(dtm.brand))) ? 2 : 0;
	// 海底（seafloor）＝外来の DEM の spec が seafloor:true（Cesium の createWorldBathymetryAsync）の間だけ、R10／R90（GEBCO）と DEM の負値を
	// 通す（既定は 0 へ寄せる＝海面の地面）。R01（ALOS・DEM10B）は陸だけ＝縁の fill など負の異常があり得るので従来どおり（2026-10-28）
	let seafloor = !!(dem as { seafloor?: unknown } | null)?.seafloor;
	// negative＝外来の DEM の負値だけを通す（GEBCO の海底は出さない）：楕円体高のまま載せる Cesium World Terrain（heights:"orthometric"＝ジオイドを引かない）の海面は
	// ジオイド高 N（サンフランシスコ湾で約 −29m）＝0 へ寄せると湾の面が楕円体の 0m に浮く（2026-10-30）
	let negative = !!(dem as { negative?: unknown } | null)?.negative;
	const seaOf = (tile: TerrainTile): boolean => (seafloor && tile.range !== 1) || ((seafloor || negative) && /^(dem|qmesh)/.test(String(tile.source || "")));
	const rsDown = (tile: TerrainTile, N: number): CellPayload => gpuRs ? { tile, mode: "down", edge: edgeOf(tile), sea: seaOf(tile) } : perfT("resample", N, () => downsampleFlipped(tile, N, edgeOf(tile), seaOf(tile)));
	const rsCrop = (tile: TerrainTile, lng0: number, lat0: number, span: number, N: number): CellPayload => gpuRs ? { tile, mode: "crop", lng0, lat0, span, sea: seaOf(tile) } : perfT("resample", N, () => cropResample(tile, lng0, lat0, span, N, seaOf(tile)));
	let demSrc: DemSource | null = dem ? createDemSource(dem) : null;
	// 全球の外来 DEM（月など・DemSource.global）＝R90 の床も R10・R01 の穴埋めもこの源だけ＝地球の全球アトラス（WORLD_ATLAS）・地球のタイル・floorSrc を読まない
	const demGlobal = (): boolean => !!demSrc?.global;
	let dtmBounds = dtmDecl?.bbox || (demSrc?.spec.dtm ? demSrc.spec.bounds : null);
	console.log(`[terrain] DTM declared: ${dtmBounds ? dtmBounds.join(",") + " (" + (dtmDecl?.brand ?? "dem") + ")" : "none (no ground lift)"}`);
	let atlasKey = "", loadedCells = new Set<string>();
	let demGen = 0;   // 外来の DEM の世代（setDem ごとに +1）＝差し替え前に出たセルの取得を、新しい窓・キャッシュに混ぜない
	let cellFails = new Map<string, number>();   // ck → 取得失敗回数（窓の世代ごとにリセット。上限内は次の ensure で再挑戦）
	// 遠景層（far）＝近窓が R01 級（cap4=4°）へ縮む深ズーム×チルトで、粗い R10 を第2アトラスへ常設。
	// 特定の山の特別扱いはしない一般則：ズームインで近窓の外へ出た遠方の山（富士・アルプス・筑波…）は
	// 全てこの層が受け持ち、シェーダ elev() が近窓の縁フェードで遠層の値へ溶ける（0 へ落とさない）。
	let farKey = "", farLoaded = new Set<string>(), farWritten = new Set<string>(), farFails = new Map<string, number>();
	let farMax = 0;   // 遠景層（R10）に載った最大標高（m）＝持ち上がった遠景は海面球の地平線より先まで見える＝画像タイルの選抜（groundR）と地面アトラスの地平線窓を其処まで伸ばす（2026-10-27・Cesium 例の門＝地平線の手前に下地色の帯）
	// 近景層（near）＝第 3 アトラス（1 セル・2026-10-28・順 1a）：深ズーム（z≥13.5）の R01 窓は 1°/1024≈108m/texel＝崖の縁に立つカメラ
	// （cesium-world-terrain：目の高さ 26m）では地形がぼやけて目を飲み込む。外来の DEM（CWT の z14-15・raster-dem）や R01 の生タイル
	// （30m）から、目の足元を含む 1/64°〜1/2° の窓を 1024² へ焼き直して重ねる＝elev() が近窓の値へ縁で溶かす（far と同じ一般則の内側版）。
	// 窓は 2 の冪の幅（カメラ高さ×3）・原点は幅/8 の格子に丸める＝微動で焼き直さない。焼けてから張る（舞台裏なし・古い近窓は焼き上がりまで残す）
	let nearKey = "", nearFails = new Map<string, number>();
	const nearCache = new Map<string, CellPayload>();   // "lng0,lat0,span,res" → 焼いたセル（直近 12 窓＝行き来で再焼きしない）
	// 足元層（fine・2026-10-31）＝近景層の窓の内側にもう一段：画面下端の視線が目から 1.5 km 以内で地面に当たる時（fog・high-dynamic-range＝目から 170〜270 m の山）、
	// その当たり所を含む 1/512°〜1/32° の窓（≈1〜7 m/texel・CWT の最深段）を近景アトラスの右半分（cx=1）へ焼く＝新しいテクスチャ束縛を増やさない。
	// 近景層（13〜27 m/texel）は目から数百 m では 1 texel が数十画素＝崖が団子だった。elev() が近景層の値へ縁で溶かす（near と同じ一般則）
	let nearReady = false, fineKey = "", fineSent = "", fineFails = new Map<string, number>();
	const fineCache = new Map<string, CellPayload>();
	let nearWin: { lng0: number; lat0: number; span: number; res: number } | null = null;   // 今の近景窓（焼いたセルを足元の判定に引く）
	const gridMax = (t: { data: ArrayLike<number> }): number => { let m = 0; const d = t.data; for (let i = 0; i < d.length; i += 2) if (d[i] > m) m = d[i]; return m; };
	console.log("[terrain] gen=far2-20260902c (R90 floor = world band z<8, R90/R10 boundary = 5.5)");   // 版印＝タブが古い世代を掴んだままの切り分け用（HMR跨ぎ事故の実績 9/2）
	let writtenCells = new Set<string>();   // 実際にアトラスへ書き込めたセル（検札の突合対象。世代ごとにリセット）
	let lastEnsureCam: CameraPose | null = null, lastEnsureSize: TerrainSize | null = null, auditT: ReturnType<typeof setTimeout> | 0 = 0, auditTries = 0;   // 検札＝静止中の自己修復用
	let hasAtlas = false, staging = false, stagePending = new Set<string>();   // ダブルバッファ状態（山影がパッと消えるのを防ぐ）
	// "range,cx,cy" → 解決した生タイル（アトラスセル切り出し＋ラベル標高のCPUサンプル用）。
	// 【LRUバイト予算】デコード済み標高タイルは R01(DEM10B)=1°で数十MB級。無制限だと混成窓(8×8セル)の
	// settle 毎取得×地域移動で renderer プロセスが単調成長する（z9チルト75の zoom往復で 0.9→2.2GB/20秒、
	// 実機では 13GB 到達を実測＝「drawn のたびにメモリ爆発」の正体）。ヒットで末尾へ回す挿入順 LRU。
	const r10Tiles = new Map<string, TerrainTile>();
	// 常駐上限：デスクトップ256MB＝現窓の R01 一式＋R10/R90 が収まる（IDB があるので再取得は安い）。
	// 低メモリ端末（iOS＝タブ~1.4GBでjetsam）は64MB＝タブ予算の2割弱を1キャッシュに渡さない（不足分はIDB再取得）。
	const TILE_CACHE_BYTES = (lowMem ? 64 : 256) << 20;
	let tileBytes = 0;
	const tileSize = (t: TerrainTile | null | undefined): number => (t?.data?.byteLength ?? 0) + 64;
	function cacheTile(k: string, tile: TerrainTile): void {
		const old = r10Tiles.get(k);
		if (old) { r10Tiles.delete(k); tileBytes -= tileSize(old); }   // 同キー競合（並行fetch）は差し替え＝二重計上しない
		r10Tiles.set(k, tile); tileBytes += tileSize(tile);
		for (const [ok, ot] of r10Tiles) {
			if (tileBytes <= TILE_CACHE_BYTES || ok === k) break;   // 予算内 or 自分（今入れた分）まで来たら終了
			r10Tiles.delete(ok); tileBytes -= tileSize(ot);
		}
	}
	let loadTile: TileLoader | null = null;          // altpbf createTileLoader（非同期セットアップ）
	// 【一発死の禁止】旧・単発 await＝setup が一度落ちると標高システム全体が永久沈黙（loadTile=null →
	// ensure が何もしない → トーストすら出ない → 山が平ら。借り物 iPhone13 のプライベートブラウズで実症状）。
	// IDB 起因は altpbf 側で「キャッシュ無しで続行」へ縮退済み＝ここは残る失敗（index_alos のネットワーク断）
	// を指数バックオフで再試行。成立時の requestDraw → 次の settle の ensure が自然に拾って自己回復する。
	let loaderTries = 0;
	let loaderStat: string | null = "初期化中…";   // ⛰トーストに出す自己申告（借り物端末＝インスペクタ不可でも画面から死因が読める）
	const tLoader = performance.now();
	const setupLoader = (): Promise<void> => createTileLoader({ apiUrl, dtm: dtmDecl })   // dtm＝古い表層キャッシュの失効判定（申告が無ければ判定しない）
		.then(fn => { loadTile = fn; loaderStat = null; onPending && onPending(0, 0, null); requestDraw(); console.log(`[tileLoader] ready in ${(performance.now() - tLoader) | 0} ms`); })   // stat トーストの残留も消す。所要＝起動の計器（モバイルの「初期化中…」の長さ・2026-11-05）
		.catch((e: unknown) => {
			const retry = loaderTries++ < 8;
			loaderStat = `初期化失敗: ${((e as Error)?.message ?? e)}${retry ? "（再試行中）" : "（打ち切り）"}`;
			console.error("[tileLoader] setup failed", e, retry ? "-> retry" : "-> giving up");
			if (retry) setTimeout(setupLoader, Math.min(30000, 1000 * 2 ** loaderTries));
		});
	if (tileLoader) { loadTile = tileLoader; loaderStat = null; } else setupLoader();

	// 地形読込インジケータ：R01 初回は JAXA から数秒かかるので「何が起きているか」を明示（表示自体は呼び出し側=DOMを持つ側の責務）。
	let pendingElev = 0;
	function notifyPending(range: number): void { onPending && onPending(pendingElev, range); }

	// R90=全球〜大陸眺め / R10=中 / R01=城下。
	// R90/R10境界=z5.5（旧6.5→9/2本人裁定「遅くはなるが海岸のギザギザが消えて綺麗」）：
	// R90(3.7km格子)はz5.5+で海岸縁に格子量子化の階段が見える（日本z5.7実測）＋陰影が磨りガラス化。
	// 代償=帯5.5-6.5はカメラ追従R10窓（z5.7で~12枚45-55MB・初回のみ、IDB再訪はタダ）。
	// z<5.5はR90固定窓のまま＝全球ぐるぐるの巡航コストゼロ設計は無傷（星空劇場z<5も内側）。
	// 高チルト(>0.9rad)の山岳帯は R10 へ落とす：R01 は cap4=4° で地平線(z13で~4°先)まで届かず、
	// 覆いの切れ目が「遠方の青い帯」になる（R10 なら広域を一括カバー＝地平線までフォグ内で連続）。
	function selectRange(cam: CameraPose): number {
		const z = cam.zoom;
		if (z < 5.5) return 90;
		if (z < r01Zoom || ((cam.pitch || 0) > 0.9 && z < r01Zoom + 1)) return 10;
		return 1;
	}
	// DEM のセル（格子点・row0＝北）に、無効（NaN）の画素だけ altpbf のタイルの値を入れる（無ければ 0＝海）
	function mergeDemCell(d: DemCell, base: ElevGrid | null): DemCell {
		const { data, width: N } = d;
		for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
			const i = r * N + c; if (data[i] === data[i]) continue;
			if (!base) { data[i] = 0; continue; }
			const w = base.width, h = base.height, gx = Math.max(0, c / (N - 1) * w - 0.5), gy = Math.max(0, r / (N - 1) * h - 0.5), x0 = Math.min(w - 2, gx | 0), y0 = Math.min(h - 2, gy | 0), fx = Math.min(1, gx - x0), fy = Math.min(1, gy - y0), B = base.data;   // 格子点 → タイルの画素中心（elevation.js と同じ規約）
			const a = B[y0 * w + x0], b = B[y0 * w + x0 + 1], cc = B[(y0 + 1) * w + x0], dd = B[(y0 + 1) * w + x0 + 1];
			data[i] = (a + (b - a) * fx) * (1 - fy) + (cc + (dd - cc) * fx) * fy;
		}
		return d;
	}
	// 外来の DEM の生き替え（null＝外す）。R01 のキャッシュとアトラスの世代を捨てて組み直す
	function setDem(spec: DemSpecInput | QmeshSpecInput | null): void {
		const wasGlobal = demGlobal();
		demSrc = spec ? createDemSource(spec) : null;
		if (wasGlobal || demGlobal()) { farKey = ""; farLoaded = new Set(); farWritten = new Set(); for (const [k, t] of [...r10Tiles]) if (k.startsWith("90,")) { r10Tiles.delete(k); tileBytes -= tileSize(t); } }   // 全球の DEM の出し入れ＝R90 の床の中身が変わる
		const sea = !!(spec as { seafloor?: unknown } | null)?.seafloor;
		negative = !!(spec as { negative?: unknown } | null)?.negative;
		if (sea !== seafloor) { seafloor = sea; farKey = ""; farLoaded = new Set(); farWritten = new Set(); for (const [k, t] of [...r10Tiles]) if (k.startsWith("90,")) { r10Tiles.delete(k); tileBytes -= tileSize(t); } }   // 海底の出し入れ＝遠景層・R90 のセルも焼き直す
		dtmBounds = dtmDecl?.bbox || (demSrc?.spec.dtm ? demSrc.spec.bounds : null);
		for (const [k, t] of [...r10Tiles]) if (k.startsWith("1,") || k.startsWith("10,")) { r10Tiles.delete(k); tileBytes -= tileSize(t); }
		inflightCells.clear();   // 取りに行っている最中の物も古い世代＝新しい要求は取り直す（古い方は gen の門で捨てられる）
		demGen++;   // 窓の鍵に世代を入れる＝外す前と同じ窓でも別の窓（古い世代の .then は atlasKey === key に当たらない）
		atlasKey = ""; nearKey = ""; nearCache.clear(); nearFails = new Map(); requestDraw();
	}
	// 1 点の標高（DEM の最大ズームから・範囲外や無効は null）＝main の getHeight・計測が使う
	const demHeight = (lon: number, lat: number, zHint: number | null = null): Promise<number | null> => demSrc ? demSrc.height(lon, lat, zHint).then(v => (v === v ? v : null)) : Promise.resolve(null);
	// 取りに行っている最中のセル＝同じセルの並行要求は 1 回の取得を分け合う（2026-10-26）。mixed の窓は R01 のセルごとに親の R10 を頼む＝
	// 同じ R10 が十数回並行に走り、外来 DEM の焼き直し・mergeDemCell・GPU への生タイル転送（rawTex は tile オブジェクトが鍵）まで十数回だった
	const inflightCells = new Map<string, Promise<TerrainTile | null>>();
	function getCell(cellLng: number, cellLat: number, range: number): Promise<TerrainTile | null> {
		if (!loadTile) return Promise.resolve(null);
		// 経度は周期正規化：日付変更線を跨いだ窓のセルは cellLng が 180 や -270 になり、そのまま
		// タイル名にすると実在しない（E180等）＝空振りで陰影が欠けていた（実測: lat70の北極海チルト）。
		const lngN = ((cellLng % 360) + 540) % 360 - 180;
		const k = range + "," + lngN + "," + cellLat;
		const hit = r10Tiles.get(k);
		if (hit) { r10Tiles.delete(k); r10Tiles.set(k, hit); return Promise.resolve(hit); }   // ヒット＝LRU 末尾へ（追い出され順の更新）
		let p = inflightCells.get(k);
		if (!p) { p = loadCell(k, lngN, cellLat, range).finally(() => { inflightCells.delete(k); }); inflightCells.set(k, p); }
		return p;
	}
	// 粗い起伏を先に（2026-12-22 Kenji「画像が先に到着した場合も存在する DEM を使って凹凸を描画する」）：源が cellNow を持つ時だけ（EqualTiles の coarseFirst＝月の頁）。
	// 控えに無いセルを、源の手元のタイル（常駐・先読み・前に読んだ粗い段）だけで仮に作る＝すぐ窓に書き、本物（getCell）が届いたら同じ所へ書き直す。仮は控えに入れない
	function coarseNow(cellLng: number, cellLat: number, range: number, N: number): Promise<CellPayload | null> | null {
		const src = demSrc;
		if (!src?.cellNow || !(range === 1 || range === 10 || (range === 90 && demGlobal()))) return null;
		const lngN = ((cellLng % 360) + 540) % 360 - 180;
		if (r10Tiles.has(range + "," + lngN + "," + cellLat) || !src.covers(lngN, cellLat, range)) return null;
		return src.cellNow(lngN, cellLat, range, range === 90 ? 513 : 1025).then(d => d && src === demSrc ? rsDown(d, N) : null, () => null);
	}
	async function loadCell(k: string, lngN: number, cellLat: number, range: number): Promise<TerrainTile | null> {
		const gen = demGen;   // 取りに行っている間に setDem が来たら、この結果は捨てる（キャッシュに入れると新しい DEM の窓がずっと古い標高を引く）
		// 失敗は null に畳む＝getCell は絶対に reject しない（呼び出し側の pending デクリメントが
		// .then 購読のみのため、reject が漏れると読込インジケータが永久に残る）
		const own = (noRemote = false): Promise<TerrainTile | null> => loadTile!(lngN, cellLat, range, noRemote).catch((e: unknown) => { console.warn("[terrain] cell fetch failed", k, e); return null; });
		let tile: TerrainTile | null;
		if ((range === 1 || range === 10 || (range === 90 && demGlobal())) && demSrc?.covers(lngN, cellLat, range)) {   // 外来の DEM（#36）＝有効な画素だけ上書き（R01・R10。R90＝全球の眺めは既定のまま・全球の DEM＝月などは R90 も）
			// 外来の DEM を先に：全部の画素が有効なら既定のタイルは取らない（バケット未収録の R01＝JAXA の 5° zip の取り寄せで 1 分前後待たされ、その間の地面は 0 m だった・フランスの CWT 2026-10-29）
			// R90（全球の DEM の床）は 513 点＝約 0.18° 間隔＝束の粗い段（Norder 0 前後・全球で十数枚）だけを読む＝全球アトラスと同じ軽さ
			const src = demSrc, d = await src.cell(lngN, cellLat, range, range === 90 ? 513 : undefined).catch((e: unknown) => { console.warn("[terrain] dem cell failed", k, (e as Error)?.message); return null; });
			if (src !== demSrc) return null;   // 待っている間に差し替えられた
			if (d && (d.valid ?? 0) >= 1) tile = d;
			else if (src.global) tile = d;   // 全球の DEM（月など）＝穴も地球のタイルで埋めない（取れない＝null・次の ensure で取り直す）
			else { const t = await own(true); tile = d ? mergeDemCell(d, t && t.data && t.width ? t : null) : t; }   // 外来の DEM が覆うセル＝無効な画素の埋めに JAXA の 5° zip までは取りに行かない（控え・bucket にあれば使う・無ければ 0）
		} else tile = await own();
		if (gen !== demGen && (range === 1 || range === 10 || demGlobal())) return null;   // 待っている間に DEM が差し替えられた（外した・付けた）＝R01・R10 は DEM で中身が変わる
		if (tile && !(tile.data && tile.width)) { console.warn("[terrain] malformed tile (Blob-contaminated cache?) -> treated as null", k); return null; }   // クラッシュ保険＝描画ループを絶対に落とさない（根治はローダ側の形検札）
		if (tile) cacheTile(k, tile);
		return tile;
	}
	// 近景層のセルを焼く：外来の DEM（CWT の quantized-mesh・raster-dem）があれば span の窓を直接（段＝タイル幅≈窓/4＝CWT なら z13-16）・
	// 無効画素は R01 の生タイルで埋める。外来の DEM が無ければ null（近景層なし＝近窓のまま・下の注）
	async function bakeNear(lng0: number, lat0: number, span: number, res: number, live: () => boolean): Promise<CellPayload | null> {
		const c1x = Math.floor(lng0), c1y = Math.floor(lat0);   // 窓は 1° セルを跨ぎうる＝左下のセルだけを床に使う（跨いだ分は DEM 無しなら切り出しが縁で止まる）
		const base = await getCell(c1x, c1y, 1);
		if (!live()) return null;   // 待っている間に窓が替わった＝細かいタイルを取りに行かない（遅い置き場で、もう要らない窓の分まで読んでいた・2026-12-26）
		const src = demSrc;
		if (src && src.covers(c1x, c1y, 1)) {
			const d = await src.cell(lng0, lat0, span, res + 1, undefined, live).catch((e: unknown) => { console.warn("[terrain] near dem cell failed", (e as Error)?.message); return null; });
			if (src !== demSrc) return null;
			if (d) {
				// 無効画素＝R01 の生タイルの同じ場所（窓は 1° セルの内側に無い事もある＝そこは 0）
				if (base && base.data && base.width && (d.valid ?? 1) < 1) {
					const B = base.data, w = base.width, h = base.height, N = d.width, dat = d.data;
					for (let r = 0; r < N; r++) {
						const la = lat0 + span - r / (N - 1) * span, gy = (c1y + 1 - la) * (h - 1);
						for (let c = 0; c < N; c++) {
							const i = r * N + c; if (dat[i] === dat[i]) continue;
							const lo = lng0 + c / (N - 1) * span, gx = (lo - c1x) * (w - 1);
							if (gx < 0 || gy < 0 || gx > w - 1 || gy > h - 1) { dat[i] = 0; continue; }
							const x0 = Math.min(w - 2, gx | 0), y0 = Math.min(h - 2, gy | 0), fx = gx - x0, fy = gy - y0;
							let a = B[y0 * w + x0], b = B[y0 * w + x0 + 1], cc = B[(y0 + 1) * w + x0], dd = B[(y0 + 1) * w + x0 + 1];
							const bad = seafloor && base.range !== 1 ? SEA_FLOOR : -420;
							if (a < bad || a > 9000) a = 0; if (b < bad || b > 9000) b = 0; if (cc < bad || cc > 9000) cc = 0; if (dd < bad || dd > 9000) dd = 0;
							dat[i] = (a + (b - a) * fx) * (1 - fy) + (cc + (dd - cc) * fx) * fy;
						}
					}
				} else if ((d.valid ?? 1) < 1) mergeDemCell(d, null);
				return rsDown(d, res);
			}
		}
		// 外来の DEM が無ければ近景層は焼かない（2026-10-28）：R01 の生タイル（ALOS 30m＝DSM）を目の足元に素のまま出すと、街では建物が地面の瘤になり、
		// 頂点ごとに標高を引くドレープ（列チャンク層・注記）が瘤の下に沈む（t-columnar?g=depth の手前の面が消えた）。近窓（108m/texel）は従来どおり
		return null;
	}
	// 足元層（fine）の窓替え：画面下端の視線が目から 1.5 km 以内で地面に当たる時だけ。窓は当たり所から視線方向へ幅/4 寄せ・原点は幅/8 の格子。
	// 地面は近景層の焼いたセル（CWT z13〜14）で引く（R01 の生タイルは外来 DEM の時は LRU に無く 0 だった）＝近景が焼けてから判定が立つ（put が呼び直す）
	function ensureFine(cam: CameraPose, size: TerrainSize): void {
		const st = cameraState(cam, size.w, size.h), res = lowMem ? 512 : 1024;
		const fw = footWindow(st, size, cam, earthM, sampleNearElev);
		const fkey = fw ? ["F", demGen, fw.span, fw.lng0.toFixed(6), fw.lat0.toFixed(6), res].join(",") : "";
		if (fkey !== fineKey && (!fkey || (fineFails.get(fkey) || 0) < 3)) {
			fineKey = fkey; fineSent = "";
			console.log(`[terrain] fine ${fkey ? `${fw!.span}° at ${fw!.lng0.toFixed(4)},${fw!.lat0.toFixed(4)} (ground ${fw!.dist.toFixed(0)} m from the eye)` : "off"}`);   // 足元層の窓替え（門の切り分け用・近景と同じ頻度）
			if (!fkey) { renderer.set("elevFineOff"); requestDraw(); }
			else if (fineCache.has(fkey)) putFine();
			else {
				pendingElev++; notifyPending(1);
				bakeNear(fw!.lng0, fw!.lat0, fw!.span, res, () => fineKey === fkey).then(payload => {
					pendingElev--; notifyPending(1);
					if (fineKey !== fkey) return;
					if (!payload) { fineFails.set(fkey, (fineFails.get(fkey) || 0) + 1); fineKey = ""; return; }
					fineCache.set(fkey, payload); if (fineCache.size > 12) fineCache.delete(fineCache.keys().next().value!);
					putFine();
				});
			}
		}
	}
	// 近景層の焼いたセルで標高を引く（足元の判定用）：CPU 再標本化（Float32・row0=南・画素中心）と GPU 再標本化の記述子（DemCell・row0=北・格子点）の両方。窓の外・未焼きは sampleElev
	function sampleNearElev(lon: number, lat: number): number {
		const w = nearWin, payload = w ? nearCache.get(nearKey) : null;
		if (w && payload) {
			const u = (lon - w.lng0) / w.span, v = (lat - w.lat0) / w.span;
			if (u >= 0 && u <= 1 && v >= 0 && v <= 1) {
				if (payload instanceof Float32Array) {
					const n = w.res, gx = Math.min(n - 1, Math.max(0, u * n - 0.5)), gy = Math.min(n - 1, Math.max(0, v * n - 0.5));
					const x0 = Math.min(n - 2, gx | 0), y0 = Math.min(n - 2, gy | 0), tx = gx - x0, ty = gy - y0;
					const H = (x: number, y: number): number => payload[(n - 1 - y) * n + x];
					const top = H(x0, y0) + (H(x0 + 1, y0) - H(x0, y0)) * tx, bot = H(x0, y0 + 1) + (H(x0 + 1, y0 + 1) - H(x0, y0 + 1)) * tx;
					return top + (bot - top) * ty;
				}
				const t = (payload as { tile?: ElevTileGrid }).tile;
				if (t && t.data && t.width) {
					const N = t.width, D = t.data, gx = Math.min(N - 1, Math.max(0, u * (N - 1))), gy = Math.min(N - 1, Math.max(0, (1 - v) * (N - 1)));
					const x0 = Math.min(N - 2, gx | 0), y0 = Math.min(N - 2, gy | 0), tx = gx - x0, ty = gy - y0;
					const a = D[y0 * N + x0], b = D[y0 * N + x0 + 1], c = D[(y0 + 1) * N + x0], d = D[(y0 + 1) * N + x0 + 1];
					const v0 = (a + (b - a) * tx) * (1 - ty) + (c + (d - c) * tx) * ty;
					if (v0 === v0) return v0;
				}
			}
		}
		return sampleElev(lon, lat);
	}
	// 足元層のセルを張る：近景テクスチャがあり（nearReady）・焼けていて・まだ張っていない時。近景の窓替えで張り直す（fineSent を空に）
	function putFine(): void {
		if (!fineKey || !nearReady || fineSent === fineKey) return;
		const payload = fineCache.get(fineKey); if (!payload) return;
		const [, , spanS, lng0S, lat0S, resS] = fineKey.split(","), span = +spanS, res = +resS;
		renderer.set("elevFineOn", { originLng: +lng0S, originLat: +lat0S, span, edgeFade: span / 8 });
		putCell("elevCellNear", payload, 1, 0, res);
		fineSent = fineKey; requestDraw();
	}
	// 全球アトラス（WORLD_ATLAS＝uploader が R90 8 枚から焼いた 1 本・4096×2048 Int16・row0=北・3.25MB）：
	// R90 固定窓（z<5.5 の近窓・z<8 の far 床）はこれ 1 本で埋める＝従来の R90 8 枚（55MB・復号 8 回・downsampleFlipped 8 回）が
	// 1 本（復号 1 回・切り出しだけ）に。bucket に無い（焼き前）・取得失敗なら cell90 が従来の 8 枚経路へ退避＝絵は同じ（Int16 丸め ±0.5m）。
	// 常駐 16MB は LRU 予算の外（R90 8 枚の生 117MB を LRU に持つ従来より軽い）。sampleElev の最後の床にも使う。
	let worldAtlas: ElevTile | null = null, worldP: Promise<ElevTile | null> | null = null;
	function getWorldAtlas(): Promise<ElevTile | null> {
		if (worldAtlas) return Promise.resolve(worldAtlas);
		if (!loadTile) return Promise.resolve(null);
		return worldP ??= loadTile.byName(WORLD_ATLAS).catch(() => null).then(a => {
			if (a?.data && a.width === 4 * WORLD_ATLAS_CELL && a.height === 2 * WORLD_ATLAS_CELL) worldAtlas = a;
			else { console.warn(`[terrain] ${WORLD_ATLAS} unavailable -> R90 tiles`); setTimeout(() => { worldP = null; }, 60000); }   // 無い＝60 秒は退避経路のまま（焼き前の bucket をセル毎に叩かない）
			return worldAtlas;
		});
	}
	// R90 セル（cx 0..3 西から・cy 0..1 南から）を N² Float32（row0=南）で。アトラス優先・無ければ生 R90＋downsampleFlipped（従来経路）
	async function cell90(cx: number, cy: number, N: number): Promise<CellPayload | null> {
		if (demGlobal()) { const t = await getCell(-180 + cx * 90, -90 + cy * 90, 90); return t ? rsDown(t, N) : null; }   // 全球の DEM（月など）＝床もその DEM から（地球の全球アトラスへ落ちない）
		if (floorSrc) {   // 全球アトラスと同じ規約＝負値（海底・海面下の陸）は 0。取れない＝下の従来の経路
			const c = await floorSrc.cell(-180 + cx * 90, -90 + cy * 90, 90, N, false);
			if (c) return c.grid;
		}
		const a = await getWorldAtlas();
		if (a && WORLD_ATLAS_CELL % N === 0) return gpuRs ? { atlas: a, mode: "world", cx, cy } : worldAtlasCell(a, cx, cy, N);   // GPU＝箱平均をシェーダで（P1 step 1）
		const tile = await getCell(-180 + cx * 90, -90 + cy * 90, 90);
		return tile ? rsDown(tile, N) : null;
	}
	// R10 のセル（近窓・遠景層）＝?hpx=1 なら HEALPix の標高タイルから（セルの密度に合う order・docs/design/healpix.md）。
	// 外来の DEM が掛かるセル・HEALPix が取れない時（未アップロード・通信断）は従来の R10 の生タイル＝絵は欠けない。max＝そのセルの最大標高（遠景層の地平の見積もり）
	async function cell10(cellLng: number, cellLat: number, N: number): Promise<{ payload: CellPayload; max: number } | null> {
		const lngN = ((cellLng % 360) + 540) % 360 - 180;
		if (hpxSrc && !demSrc?.covers(lngN, cellLat, 10)) {
			const gen = demGen, c = await hpxSrc.cell(lngN, cellLat, 10, N, seafloor);
			if (c && gen === demGen) return { payload: c.grid, max: c.max };
		}
		const t = await getCell(cellLng, cellLat, 10);
		return t ? { payload: rsDown(t, N), max: gridMax(t) } : null;
	}
	// 全球の先読み＝アトラス 1 本（16MB）。無ければ従来の R90 8 枚（lowMem は 117MB＝従来どおり見送り＝オンデマンド）
	const prefetchWorld = (): Promise<void> => floorSrc || demGlobal() ? Promise.resolve() : getWorldAtlas().then(a => { if (!a && !lowMem) for (const lng of [-180, -90, 0, 90]) for (const lat of [-90, 0]) getCell(lng, lat, 90); });
	// ラベル位置の標高(m)。キャッシュ済みの最も細かいセルから（R01→R10→R90 フォールバック→全球アトラス）
	// downsampleFlipped と同じ南上げ規約でバイリニア。R10(約900m格子)だけだと谷の街に隣の山の標高が
	// 滲み、チルト時にラベルが浮く。
	function sampleElev(lon: number, lat: number): number {
		let tile: TerrainTile | null | undefined = null;
		for (const range of [1, 10, 90]) {
			const cx0 = Math.floor(lon / range) * range, cy0 = Math.floor(lat / range) * range;
			tile = r10Tiles.get(range + "," + cx0 + "," + cy0);
			if (tile) break;
		}
		if (!tile && demGlobal()) { const v = demSrc!.heightSync?.(lon, lat) ?? NaN; return v === v ? v : 0; }   // 全球の DEM（月など）＝地球の床を引かない
		if (hpxSrc && !demGlobal() && (!tile || tile.range === 90)) { const v = hpxSrc.sample(lon, lat); if (v !== null) return v; }   // ?hpx=1＝R10 の生タイルは手元に無い＝HEALPix から埋めたセルで引く
		if (!tile) return floorSrc?.sample(lon, lat) ?? (worldAtlas ? sampleWorldAtlas(worldAtlas, lon, lat) : 0);   // R90 生タイルはアトラス運用では LRU に来ない＝床はアトラス
		const cx = tile.lng, cy = tile.lat, range = tile.range;
		const { data, width: w, height: h } = tile;
		const gx = Math.min(w - 1, Math.max(0, (lon - cx) / range * w - 0.5));   // 画素中心（elevation.js と同じ規約・旧 (w-1) は境界で 1 画素の段差）
		const gy = Math.min(h - 1, Math.max(0, (lat - cy) / range * h - 0.5));
		const x0 = Math.min(w - 2, gx | 0), y0 = Math.min(h - 2, gy | 0), tx = gx - x0, ty = gy - y0;
		const H = (x: number, y: number): number => data[(h - 1 - y) * w + x];   // y:0=南（downsampleFlippedと同規約）
		const top = H(x0, y0) + (H(x0 + 1, y0) - H(x0, y0)) * tx;
		const bot = H(x0, y0 + 1) + (H(x0 + 1, y0 + 1) - H(x0, y0 + 1)) * tx;
		const v = top + (bot - top) * ty;
		return v < 0 && !seaOf(tile) ? 0 : v;
	}
	let lastLiftBounds: number[] | null = null;
	// sampleElev の 1 セル束ね版：Map 検索と文字列キーを頂点ごとに払わない（建物 1 バッチ＝数万頂点を転送時に焼く・2026-11-04）。
	// 始点のセル（最も細かい段）に束ね、そのセルから外れた点だけ sampleElev へ落とす＝値は sampleElev と同一。
	function elevSampler(lon0: number, lat0: number): (lon: number, lat: number) => number {
		let tile: TerrainTile | null | undefined = null;
		for (const range of [1, 10, 90]) {
			tile = r10Tiles.get(range + "," + Math.floor(lon0 / range) * range + "," + Math.floor(lat0 / range) * range);
			if (tile) break;
		}
		if (!tile || (hpxSrc && tile.range === 90)) return sampleElev;   // ?hpx=1＝R90 しか無い所は HEALPix のセルを先に見る（sampleElev）
		const cx = tile.lng, cy = tile.lat, range = tile.range, { data, width: w, height: h } = tile, sea = seaOf(tile);
		return (lon: number, lat: number): number => {
			if (lon < cx || lon >= cx + range || lat < cy || lat >= cy + range) return sampleElev(lon, lat);
			const gx = Math.min(w - 1, Math.max(0, (lon - cx) / range * w - 0.5)), gy = Math.min(h - 1, Math.max(0, (lat - cy) / range * h - 0.5));
			const x0 = Math.min(w - 2, gx | 0), y0 = Math.min(h - 2, gy | 0), tx = gx - x0, ty = gy - y0;
			const r0 = (h - 1 - y0) * w + x0, r1 = r0 - w;   // y:0=南
			const top = data[r0] + (data[r0 + 1] - data[r0]) * tx, bot = data[r1] + (data[r1 + 1] - data[r1]) * tx;
			const v = top + (bot - top) * ty;
			return v < 0 && !sea ? 0 : v;
		};
	}
	// R10 親タイルから 1°セルを切り出して cellRes² に再標本化＝cropResample（elevation.js へ移設・2026-09-27・門＝tests/elevation-resample.mjs）
	// 窓縁の標高フェード幅(deg)。viewCellRange の隣セル強制包含と ensure の renderer.set で共用（値ズレ防止）。
	const EDGE_FADE = (r: number): number => r === 90 ? 0 : r === 10 ? 1.5 : 0.4;
	function viewCellRange(cam: CameraPose, size: TerrainSize, range: number, mixed: boolean): CellWindow {
		if (mixed) {
			// 混成窓は決定的に：カメラセル基準＋方位ベクトルで前方（視線方向）へ2セル寄せる。
			// unproject スパンの中点は高チルトの grazing 標本に引きずられて窓が海へ飛ぶ（実測: 富士で lat19 に飛んだ）。
			const camCX = Math.floor(cam.center[0]), camCY = Math.floor(cam.center[1]);
			const fx = Math.sin(cam.bearing || 0), fy = Math.cos(cam.bearing || 0);
			const cells = 8, half = cells - 1 >> 1;
			return { range: 1, originCX: camCX - half + Math.round(fx * 2), originCY: Math.max(-90, Math.min(90 - cells, camCY - half + Math.round(fy * 2))), cellsX: cells, cellsY: cells, cellRes: 400 };   // 緯度は極で止める（極の先のセルは無い＝格子が極を越えて折り返す・2026-12-03）
		}
		if (range === 90) {
			// 全球〜大陸ビュー（z<6.5）は窓を固定＝世界8セル（4×2）常駐。窓をカメラに追従させると
			// versor回転のたびに atlasKey が変わり再構築→縁のセルが見え隠れ（没入感を壊す）。
			// R90一式は先読み/IDB常備＝8セル固定のコストは初回のみ。4×2@1024=4096×2048で予算内。
			// cellRes だけはズームの1オクターブ毎に追従（回転・パンではkey不変）。
			const radPerDevPx = 2 * Math.PI / (Math.pow(2, cam.zoom) * WORLD_PX * (cam.dpr || 1));
			const useful = 90 * Math.PI / 180 / (radPerDevPx * 1.2);
			const usefulQ = Math.pow(2, Math.ceil(Math.log2(Math.max(1, useful))));
			return { range, originCX: -2, originCY: -1, cellsX: 4, cellsY: 2, cellRes: Math.max(512, Math.min(usefulQ, 1024)) };
		}
		const st = cameraState(cam, size.w, size.h);
		// 「必要なセル」は画素の実需で計算する：画面を等間隔サンプルし、各サンプル（＝等しい画面面積の代表）が
		// 落ちるセルへ1票。旧実装の min/max 窓は、地球の縁の掠りサンプル（1pxに数十km）や視界に入った極が
		// 窓を全球規模に爆発させ、セル予算を縁へ浪費して中心の解像度を潰していた（高緯度×チルトで顕著）。
		// 窓は「カバーした票 × セル解像度」を最大化する連続矩形（cap以内・カメラセルを必ず含む）＝
		// 画素が多い場所ほど細かく塗られ、掠りしか見えないセルは票が少なく自然に切り捨てられる。
		const cellsPerWorld = Math.round(360 / range);
		const camCX = Math.floor(cam.center[0] / range), camCY = Math.floor(cam.center[1] / range);
		const wrapDx = (d: number): number => { d %= cellsPerWorld; return d > cellsPerWorld / 2 ? d - cellsPerWorld : d < -cellsPerWorld / 2 ? d + cellsPerWorld : d; };
		// フォグの彼方は票に数えない：完全に霞んだ先のセルのために窓を広げない＝解像度の守り。
		// 式は renderer の地形フォグ終端（max(camDist×5, 0.026×pfFog)）と同じ＋余白15%。
		// これがあるから下の vmin=2（見えているセルはほぼ全部must）が安全になる（旧: 総票1%閾値では
		// 広域チルトで票2-3の「見えている大地」が切り捨てられ、標高抜けの帯が残った＝シベリア実測）。
		const pfFog = Math.max(0, Math.min(1, ((cam.pitch || 0) - 0.35) / 0.45));
		const fogFar = Math.max(st.camDist * 5.0, 0.026 * pfFog) * 1.15;
		const votes = new Map<string, number>();   // "dx,dy"（カメラセル相対・経度は最短ラップ）→ 票
		const NX = 32, NY = 22;    // 格子は密に（terrainGate=静止時のみ実行になったので704回のunprojectは安い）
		for (let jy = 0; jy <= NY; jy++) for (let ix = 0; ix <= NX; ix++) {
			const p = unproject(st, size.w * ix / NX, size.h * jy / NY);
			if (!p) continue;
			const q = lonlatTo3D(p[0], p[1]);
			if (Math.hypot(q[0] - st.eye[0], q[1] - st.eye[1], q[2] - st.eye[2]) > fogFar) continue;
			// 緯度は極でクランプ：lat=90ちょうどは floor で「90..180」の実在しないセルを指す
			const dx = wrapDx(Math.floor(p[0] / range) - camCX), dy = Math.floor(Math.min(89.999, Math.max(-90, p[1])) / range) - camCY;
			const k = dx + "," + dy;
			votes.set(k, (votes.get(k) || 0) + 1);
		}
		votes.set("0,0", (votes.get("0,0") || 0) + 1);   // カメラセルは錨（全サンプル空振りでも1×1が立つ）
		// カメラ近傍の縁フェード対策：カメラがセル境界から edgeFade+α 以内なら隣セルを必ず窓へ（票ブースト＝must化）。
		// 窓の縁＝標高が0へ落ちるフェード帯が視界のど真ん中へ来るのを防ぐ。実測: z15 R01 で窓が1セルに縮み、
		// カメラが南縁から0.014°＝視界(1-2km)全域がフェード帯(0.4°)内＝「z~15で高度が消える」（札幌 2026-07-26）。
		const fadeFrac = EDGE_FADE(range) / range + 0.05;
		if (fadeFrac < 0.5) {
			const fx = cam.center[0] / range - camCX, fy = cam.center[1] / range - camCY;
			if (fx < fadeFrac)     votes.set("-1,0", (votes.get("-1,0") || 0) + 999);
			if (fx > 1 - fadeFrac) votes.set("1,0",  (votes.get("1,0")  || 0) + 999);
			// 極の先のセルは無い（緯度 −90° より南・90° より北）＝票を入れない。旧＝止めが無く、極の近くで傾けると緯度 −100…−90° の段を読み、
			// 格子が極を越えて経度＋180° の側へ折り返した（地面の絵が無い＝南極点に灰色のハートと帯・2026-12-03 実機）
			if (fy < fadeFrac && (camCY - 1) * range >= -90)    votes.set("0,-1", (votes.get("0,-1") || 0) + 999);
			if (fy > 1 - fadeFrac && (camCY + 2) * range <= 90) votes.set("0,1",  (votes.get("0,1")  || 0) + 999);
		}
		// セル上限：R01 は近景特化で小さく高精細に（遠景まで広げると grazing で粗いメッシュの壁が出る）。
		const cap = range === 1 ? 4 : 8;
		let lox = 0, hix = 0, loy = 0, hiy = 0;
		for (const k of votes.keys()) { const [dx, dy] = k.split(",").map(Number); lox = Math.min(lox, dx); hix = Math.max(hix, dx); loy = Math.min(loy, dy); hiy = Math.max(hiy, dy); }
		// アトラス解像度の予算：総テクスチャ辺≤4096（実用機のMAX_TEXTURE_SIZE下限）・下限512・
		// 上限①ソース密度（R90=2700/90°(3.7km)・R10=2400/10°(463m)・R01=1024運用）＝水増しのぼけをしない。
		// 上限②画面が使い切れる密度（≈1.2 device px/texel）＝過剰割当でGPUメモリと票を浪費しない。
		// ②は2の冪へ量子化＝ズーム微動で atlasKey が揺れて再構築が頻発しない（1オクターブ1回）。
		// 旧予算(2048/一律400)はR90を8.8km/texelに潰し「R90の実力=3.7km」すら出ていなかった。
		const srcMax = range === 90 ? 2700 : range === 10 ? 2400 : 1024;
		const radPerDevPx = 2 * Math.PI / (Math.pow(2, cam.zoom) * WORLD_PX * (cam.dpr || 1));
		const useful = range * Math.PI / 180 / (radPerDevPx * 1.2);   // 画面が使い切れる密度（生値＝スコア用）
		const edgeBudget = lowMem ? 2048 : 4096;   // 低メモリ端末＝アトラス総辺半分（面積1/4＝GPU+アップロード過渡も1/4。アトラスは R16F＝2B/texel）
		const resOf = (cx: number, cy: number): number => Math.min(srcMax, useful, Math.max(512, Math.floor(edgeBudget / Math.max(cx, cy))));
		// 0を含む窓 [a..b]（幅≤cap）の全組合せから「票×√解像度」最大を選ぶ。候補は高々 cap²×cap² 程度＝安い。
		// 解像度は useful（画面が使い切れる密度）で頭打ち。√＝解像度の知覚は平方根程度の効きで、
		// カバー欠けは「陰影が死ぬ継ぎ目」の崖＝僅差の精細のために画面の一部を切り捨てない
		//（実例: ハドソン湾チルトで90°セル境界を跨ぐ西側18%が、2700vs2048の僅差で落ちた）。
		// ただし√の傾斜だけでは境界ケースを守り切れない（実測: z9.6チルト39°×1920x1080で票7%の東隣セルが
		// 2400vs2048の0.4%僅差で落ちた）＝「確実に見えているセル（票≥総数の1%）は必ず覆う」を制約に格上げし、
		// 覆える窓の中からスコア最良を選ぶ。cap内に収まらない時だけ従来スコアへ退避。掠り（1-2票）は制約にしない。
		// must の閾値は票2固定：フォグ内で確実に見えているセルは必ず覆う（1票＝サンプリングノイズだけ除外）。
		// 旧 max(2, 総票1%) は広域ビューで実質3-4票となり、見えている遠方セルを落としていた。
		const vmin = 2;
		const must = [...votes.entries()].filter(([, v]) => v >= vmin).map(([k]) => k.split(",").map(Number));
		let best: WindowChoice | null = null;
		for (let ax = Math.max(lox, -cap + 1); ax <= 0; ax++) for (let bx = 0; bx <= Math.min(hix, ax + cap - 1); bx++)
			for (let ay = Math.max(loy, -cap + 1); ay <= 0; ay++) for (let by = 0; by <= Math.min(hiy, ay + cap - 1); by++) {
				let s = 0;
				for (const [k, v] of votes) { const [dx, dy] = k.split(",").map(Number); if (dx >= ax && dx <= bx && dy >= ay && dy <= by) s += v; }
				const coversAll = must.every(([dx, dy]) => dx >= ax && dx <= bx && dy >= ay && dy <= by);
				const score = s * Math.sqrt(resOf(bx - ax + 1, by - ay + 1));
				if (!best || (coversAll && !best.coversAll) || (coversAll === best.coversAll && score > best.score)) best = { ax, bx, ay, by, score, coversAll };
			}
		const cellsX = best!.bx - best!.ax + 1, cellsY = best!.by - best!.ay + 1;
		const originCX = camCX + best!.ax, originCY = camCY + best!.ay;
		// 割当は useful を2の冪へ量子化＝ズーム微動で atlasKey が揺れて再構築が頻発しない（1オクターブ1回）。
		// 実確保も edgeBudget（lowMem=2048）に従う：従来ここだけ 4096 直書きで「lowMem はアトラス総辺半分」が
		// スコア計算にしか効いていなかった（far/R10 窓が 3GB 機でも最大 33.5MB 確保）＝意図どおり面積1/4へ。
		const usefulQ = Math.pow(2, Math.ceil(Math.log2(Math.max(1, useful))));
		const allocRes = Math.max(512, Math.min(srcMax, usefulQ, Math.max(512, Math.floor(edgeBudget / Math.max(cellsX, cellsY)))));
		// 窓の中でも票ゼロのセル（対角ビューの角など画面に映らないセル）はフェッチしない＝必要なタイルだけ払う。
		const wanted = new Set<string>();
		for (const [k, v] of votes) {
			const [dx, dy] = k.split(",").map(Number);
			if (v > 0 && dx >= best!.ax && dx <= best!.bx && dy >= best!.ay && dy <= best!.by) wanted.add((dx - best!.ax) + "," + (dy - best!.ay));
		}
		return { range, originCX, originCY, cellsX, cellsY, cellRes: allocRes, wanted };
	}
	// 検札（カメラ静止でも自己修復）：wanted なのに書き込めなかったセル（fetch失敗・worker詰まり・部分commit）を
	// 未読込へ戻して ensure を掛け直す。従来は「次の窓替え／カメラ移動」まで平らなセルが直らず、静止して
	// 眺めている限りリロードしか回復手段が無かった（実測: チルトで標高抜けの帯が残る）。
	function scheduleAudit(): void {
		clearTimeout(auditT);
		auditT = setTimeout(() => {
			if (staging || pendingElev > 0) return scheduleAudit();   // 取り込み中＝結果が出てから検札（tryは消費しない）
			const missing = [...loadedCells].filter(ck => !ck.endsWith("hi") && !writtenCells.has(ck));
			const missingFar = [...farLoaded].filter(ck => !farWritten.has(ck));   // 遠景層も同じ検札（失敗セル＝遠方が平らなまま静止、を自己修復）
			if (!missing.length && !missingFar.length) { auditTries = 0; return; }
			if (auditTries >= 5) return;   // データが本当に無いセル（ALOS未整備の海等）は諦める＝リフェッチのスパムをしない
			auditTries++;
			console.warn("[terrain] audit: refetching unwritten cells", [...missing, ...missingFar.map(k => "F" + k)].join(" "), `(${auditTries}/5)`);
			for (const ck of missing) loadedCells.delete(ck);
			for (const ck of missingFar) farLoaded.delete(ck);
			if (lastEnsureCam) ensure(lastEnsureCam, lastEnsureSize!);
		}, 1000);
	}
	function ensure(cam: CameraPose, size: TerrainSize): boolean {   // 戻り値 false＝ローダ未準備で何もしていない（呼び出し側はスロットル記憶を消して再試行すること）
		if (!loadTile) {
			// 沈黙禁止：ローダ未成立のまま地形が要求されている＝状態をトーストへ（stat 付き onPending）。
			// 旧・黙って false は「山が平ら・トーストも出ない・理由は誰にも見えない」を生んだ（借り物iPhone13実症状）。
			onPending && onPending(1, 0, loaderStat ?? "初期化中…");
			return false;
		}
		// 検札の再実行用に最後の視点を控える（cam はアプリ側で毎フレーム書き換わる共有オブジェクト＝必ずコピー）
		lastEnsureCam = { center: [cam.center[0], cam.center[1]], zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, dpr: cam.dpr, fovy: cam.fovy };
		lastEnsureSize = { w: size.w, h: size.h };
		// 混成モード（高チルト×中ズーム）：1°グリッドで近傍3×3=R01（富士の近景ディテール）、
		// 遠方セル=R10切り出し（地平線までのカバー）。単一アトラス＝レンダラ側は無変更。
		// 旧・低メモリ端末は混成OFF＝全面R10だった：R01近傍9枚（1°タイル=数十MB級デコード）＋R32Fアトラス二重化の
		// +1GBスパイクが富士3Dで iOSタブ予算(~1.4GB)を突破していた（80170b8）。→ アトラスR16F化（2B/texel＝半減）＋
		// iOS 4GB実機で peak 84MB・完走を実測して安全確認＝lowMemでも既定ON（全端末で近景R01）。
		// 逃げ道＝?nor01=1（過渡デコードで落ちる端末が出たら無効化＝全面R10へ）。
		// 地面をタイルごとに描いている間は粗い段だけ：近景（R01・混成・足元）は地面のタイルと同じ標高を別に読み直していた（2026-12-19 タブで止まってから標高待ち 9〜15 秒の大半）。
		//   アトラスは地面のタイルがまだ無い所の下敷き・遠景・引いた視点の地形だけ
		const gt = !!groundTiles?.(cam.zoom);
		const mixed = !gt && !noMixed && (cam.pitch || 0) > 0.9 && cam.zoom >= r01Zoom - 1.5 && cam.zoom < r01Zoom + 1;   // 段は r01Zoom（既定 13）基準＝11.5〜14
		const range = mixed ? 1 : gt ? Math.max(10, selectRange(cam)) : selectRange(cam);
		const r = viewCellRange(cam, size, range, mixed);
		const key = [demGen, mixed ? "M" : range, r.originCX, r.originCY, r.cellsX, r.cellsY, r.cellRes].join(",");
		if (key !== atlasKey) {
			atlasKey = key; loadedCells = new Set(); cellFails = new Map(); writtenCells = new Set(); auditTries = 0;
			// 2枚目以降はダブルバッファ：舞台裏(stage)で構築し、初回分のセルが揃ったら一括スワップ。
			// 直接張り替えるとゼロ初期化の瞬間に山影が全画面で消える（ズーム静止・R01/R10切替のたびに発症していた）。
			staging = hasAtlas; stagePending = new Set();
			// edgeFade＝窓の縁で標高を滑らかに0へ落とす幅(deg)。R90全球窓は縁が極/±180のみ＝無効(0)。
			// R10/R01窓は「窓の外＝標高0」との崖と陰影の切れ目（地球の淵の標高抜け）をこの幅で馴染ませる。
			// 窓選定（票×√解像度・掠りは制約外）はそのまま＝中心の解像度は犠牲にしない、見た目だけの解。
			const edgeFade = EDGE_FADE(range);
			// liftBounds＝「裸地標高(DTM)が保証される経緯度域」。メッシュ接地リフトはこの中でだけ有効：
			// R10/R90 や国外の R01＝表層(DSM・ビル天端込み)でリフトすると屋根が斜面に裂ける（東新橋/汐留 z<13 高チルトで実測）。
			// 純R01窓=窓全域 / 混成窓=近傍3×3（nearCam=camセル±1）/ R10・R90窓=なし(null)。最後に申告域(dtmBounds)で切る。
			// ※混成の近傍セルは R01 到着までの数秒だけ R10 切り出しが入る＝過渡の歪みは許容（すぐ直る）。
			const c1x = Math.floor(cam.center[0]), c1y = Math.floor(cam.center[1]);
			// 窓は段が R01 の時だけ裸地になり得る＝そのうえで申告域と重なった分だけがリフト可。
			const liftBounds = clipToDTM(mixed ? [c1x - 1, c1y - 1, 3, 3]
				: range === 1 ? [r.originCX, r.originCY, r.cellsX, r.cellsY] : null, dtmBounds);
			lastLiftBounds = liftBounds;
			// gMax＝地形メッシュ格子の上限（renderer が窓形状から G を決める時の天井）。lowMem=1024 で
			// 頂点+index を 75MB→33.5MB（-42MB）。メッシュは GPU 固定常駐の最大項＝3GB 機の一番効く一枠。
			// 見た目の代償＝quad が 1.5 倍粗くなるが、スマホ/タブレットの画面密度では絵の破綻はない側。
			renderer.set(staging ? "elevAtlasStage" : "elevAtlas",
				{ originLng: r.originCX * range, originLat: r.originCY * range, cellsX: r.cellsX, cellsY: r.cellsY, cellRes: r.cellRes, cellSpan: range, exag, edgeFade, liftBounds, gMax: gMax || (lowMem ? 1024 : 1536), negative: seafloor || negative }, exag / earthM);   // negative＝負の標高をそのまま描く（海底・楕円体高の CWT）＝地形面の低地フェード（海抜 1m 未満は透かして 0m の球に任せる）を止める
			hasAtlas = true;
			if (staging) {   // 保険：セルの一部が失敗しても4秒で必ずスワップ（古いアトラスが永久に残らない）
				const k0 = key;
				setTimeout(() => { if (staging && atlasKey === k0) { staging = false; renderer.set("elevAtlasCommit"); requestDraw(); } }, 4000);
			}
			requestDraw();
		}
		// セル書き込み先：staging 中は舞台裏へ。全セル解決で commit（スワップ）し、以降は表アトラスへ直書き。
		const cellSlot = (): string => staging ? "elevCellStage" : "elevCell";
		const doneOne = (ck2: string): void => {
			if (!staging) return;
			stagePending.delete(ck2);
			if (!stagePending.size) { staging = false; renderer.set("elevAtlasCommit"); }
		};
		const camCX = Math.floor(cam.center[0] / range), camCY = Math.floor(cam.center[1] / range);
		for (let cy = 0; cy < r.cellsY; cy++) for (let cx = 0; cx < r.cellsX; cx++) {
			const ck = cx + "," + cy;
			if (loadedCells.has(ck)) continue;
			// 票ゼロ（画面に映らない）セルは取りに行かない。ただし「読込済み」には記録しない：wanted は
			// ensure のたびに現視点の票で作り直されるので、同じ窓のままパン/回転で映り込めば次の ensure で
			// 普通にフェッチされる。ここで loadedCells に入れると「窓は生きている・セルは未読込・二度と
			// 取りに行かない」が成立し、回転後に標高が平らな帯として残る（実測: z7/チルト46°/回転-25°）。
			if (r.wanted && !r.wanted.has(ck)) continue;
			loadedCells.add(ck);
			if (staging) stagePending.add(ck);
			const cellLng = (r.originCX + cx) * range, cellLat = (r.originCY + cy) * range;
			const nearCam = Math.abs(r.originCX + cx - camCX) <= 1 && Math.abs(r.originCY + cy - camCY) <= 1;
			pendingElev++; notifyPending(range);
			if (mixed) {
				// 全セルまず R10 切り出しで即座に埋める（近傍も）＝R01 初回フェッチ(数秒×9)の間の平坦を防ぐ。
				coarseNow(cellLng, cellLat, 1, r.cellRes)?.then(pre => {   // 粗い起伏を先に（coarseFirst の源だけ）＝本物（R10 の切り出し・R01）が先に書いていたら書かない
					if (pre && atlasKey === key && !writtenCells.has(ck)) { putCell(cellSlot(), pre, cx, cy, r.cellRes); requestDraw(); }
				});
				getCell(Math.floor(cellLng / 10) * 10, Math.floor(cellLat / 10) * 10, 10).then(parent => {
					pendingElev--; notifyPending(range);
					if (parent && atlasKey === key && !(loadedCells.has(ck + "hi"))) {
						putCell(cellSlot(), rsCrop(parent, cellLng, cellLat, range, r.cellRes), cx, cy, r.cellRes);
						writtenCells.add(ck);
					}
					if (!parent && atlasKey === key) {   // 親R10失敗も未読込へ戻す（非mixed経路と同じ再挑戦則）
						const n = (cellFails.get(ck) || 0) + 1; cellFails.set(ck, n);
						if (n <= 3) loadedCells.delete(ck);
					}
					if (atlasKey === key) doneOne(ck);
					requestDraw();
				});
				if (nearCam) {   // 近傍3×3は R01 が届き次第上書き（富士の近景ディテール）。commit は待たせない
					pendingElev++; notifyPending(range);
					getCell(cellLng, cellLat, 1).then(tile => {
						pendingElev--; notifyPending(range);
						if (tile && atlasKey === key) {
							loadedCells.add(ck + "hi");   // 以降 R10 切り出しで上書きさせない
							writtenCells.add(ck);
							putCell(cellSlot(), rsDown(tile, r.cellRes), cx, cy, r.cellRes); requestDraw();
						}
					});
				}
			} else {
				// R90（世界 4×2 固定窓・originCX=-2/originCY=-1）＝全球アトラスの切り出し。R10/R01＝生タイル→downsampleFlipped
				coarseNow(cellLng, cellLat, range, r.cellRes)?.then(pre => {   // 粗い起伏を先に（coarseFirst の源だけ）＝書いたら舞台裏の待ちも解く（全セルに仮の起伏が入れば表へ出す）。本物が先なら書かない
					if (pre && atlasKey === key && !writtenCells.has(ck)) { putCell(cellSlot(), pre, cx, cy, r.cellRes); doneOne(ck); requestDraw(); }
				});
				const cellP: Promise<CellPayload | null> = range === 90 ? cell90(r.originCX + cx + 2, r.originCY + cy + 1, r.cellRes)
					: range === 10 ? cell10(cellLng, cellLat, r.cellRes).then(c => c ? c.payload : null)
					: getCell(cellLng, cellLat, range).then(t => t ? rsDown(t, r.cellRes) : null);
				cellP.then(tile => {
					pendingElev--; notifyPending(range);
					if (tile && atlasKey === key) { putCell(cellSlot(), tile, cx, cy, r.cellRes); writtenCells.add(ck); }
					// 取得失敗は「未読込」へ戻す（上限3回）＝次の ensure（カメラが動けば必ず来る）で再挑戦。
					// 従来は窓替えまで平らなセルが直らなかった。上限は恒久欠損セル（データ無し域）への
					// 毎移動リフェッチのスパム防止。
					if (!tile && atlasKey === key) {
						const n = (cellFails.get(ck) || 0) + 1; cellFails.set(ck, n);
						if (n <= 3) loadedCells.delete(ck);
					}
					if (atlasKey === key) doneOne(ck);
					requestDraw();
				});
			}
		}
		// ── 遠景層（far）＝第2アトラス。二形態（elev()は近窓外→far参照＝カバーの床）──────
		//   A) 深ズーム（近窓がR01級×チルト>0.9）＝R10視界窓（従来）：真俯瞰は近窓(4°)が視界を覆う＝
		//      遠層は見えないのに 10-16MB のアトラスと遠景メッシュ2度描きを払わない。
		//   B) 世界帯（近窓がR10・z<8）＝R90全球固定窓(4×2)：R10窓はcap=8(80°角)＝広域・高緯度・回転で
		//      視界を覆い切れず、窓外の陸が標高0＝ハイプソが海色に落ちて国境だけ海に浮く
		//      （ウクライナ #5.71/48/29/-17r 実測 9/2＝R90/R10境界を5.5へ下げて顕在化。旧6.5の隠れた
		//      安全根拠がこれ＝R90全球固定窓はカバー欠けの原理が無い）。R90をfarの床に敷けば根治。
		//      R90一式はworld下地用に先読み/IDB常備＝追加はGPU 16MB(lowMem 4MB)のみ。z≥8は近窓80°で十分。
		const farSpan = noFar ? 0 : range === 1 && (cam.pitch || 0) > 0.9 ? 10 : range === 10 && cam.zoom < 8 ? 90 : 0;
		if (farSpan) {
			const fr: CellWindow = farSpan === 90
				? { range: 90, originCX: -2, originCY: -1, cellsX: 4, cellsY: 2, cellRes: lowMem ? 512 : 1024, wanted: null }
				: viewCellRange(cam, size, 10, false);
			// 低メモリ端末＝R10遠層は 256/セル（926m/texel）へクランプ：遠層の仕事はフォグ越しの山のシルエット＝
			// 精細は近窓の領分。8セル窓は 512 下限で edgeBudget が効かないため、ここで直接絞る
			//（例 8×4 窓 16.8MB→4.2MB。3GB 機の飛行中 jetsam 対策の一部）。
			if (farSpan === 10 && lowMem) fr.cellRes = Math.min(fr.cellRes, 256);
			const fkey = ["F", farSpan, fr.originCX, fr.originCY, fr.cellsX, fr.cellsY, fr.cellRes].join(",");
			if (fkey !== farKey) {
				farKey = fkey; farLoaded = new Set(); farWritten = new Set(); farFails = new Map(); farMax = 0; renderer.set("elevFarMax", 0);
				// ダブルバッファ無し（近窓の staging と違い）：R10/R90 は LRU・IDB に居ることが多く、
				// ゼロ初期化→同フレーム内のキャッシュヒット書込で埋まる。コールドはセル到着順にせり上がる（許容）。
				renderer.set("elevAtlasFar", { originLng: fr.originCX * farSpan, originLat: fr.originCY * farSpan, cellsX: fr.cellsX, cellsY: fr.cellsY, cellRes: fr.cellRes, cellSpan: farSpan, edgeFade: EDGE_FADE(farSpan) });
				requestDraw();
			}
			for (let cy = 0; cy < fr.cellsY; cy++) for (let cx = 0; cx < fr.cellsX; cx++) {
				const ck = cx + "," + cy;
				if (farLoaded.has(ck)) continue;
				if (fr.wanted && !fr.wanted.has(ck)) continue;   // 票ゼロ（画面に映らない）セルは取りに行かない（近窓と同じ規約＝映り込めば次の ensure で拾う）
				farLoaded.add(ck);
				const cellLng = (fr.originCX + cx) * farSpan, cellLat = (fr.originCY + cy) * farSpan;
				pendingElev++; notifyPending(farSpan);
				coarseNow(cellLng, cellLat, farSpan, fr.cellRes)?.then(pre => {   // 粗い起伏を先に（coarseFirst の源だけ）。本物が先なら書かない
					if (pre && farKey === fkey && !farWritten.has(ck)) { putCell("elevCellFar", pre, cx, cy, fr.cellRes); requestDraw(); }
				});
				const farP: Promise<CellPayload | null> = farSpan === 90 ? cell90(fr.originCX + cx + 2, fr.originCY + cy + 1, fr.cellRes)   // 世界帯の床＝全球アトラス
					: cell10(cellLng, cellLat, fr.cellRes).then(c => { if (c && farKey === fkey && c.max > farMax) { farMax = c.max; renderer.set("elevFarMax", farMax); } return c ? c.payload : null; });
				farP.then(tile => {
					pendingElev--; notifyPending(farSpan);
					if (tile && farKey === fkey) { putCell("elevCellFar", tile, cx, cy, fr.cellRes); farWritten.add(ck); }
					if (!tile && farKey === fkey) {   // 取得失敗は未読込へ戻す（上限3回）＝近窓と同じ再挑戦則
						const n = (farFails.get(ck) || 0) + 1; farFails.set(ck, n);
						if (n <= 3) farLoaded.delete(ck);
					}
					requestDraw();
				});
			}
		} else if (farKey) {   // 深ズーム離脱／真俯瞰・世界帯離脱へ＝遠層を畳んで GPU メモリを返す
			farKey = ""; farLoaded = new Set(); farWritten = new Set(); farFails = new Map(); farMax = 0;
			renderer.set("elevAtlasFarOff");
			requestDraw();
		}
		// ── 近景層（near）＝目の足元の細密窓（1 セル）。純 R01 窓×z≥13.5 でだけ（混成・R10・R90 は近窓自体が粗い＝対象外）
		const nearOn = !noNear && range === 1 && !mixed && cam.zoom >= r01Zoom + 0.5;
		if (nearOn) {
			const st = cameraState(cam, size.w, size.h);
			const camDeg = st.camDist * 180 / Math.PI;
			let span = 1 / 64; while (span < 0.5 && span < camDeg * 3) span *= 2;   // 2 の冪（1/64°〜1/2°）＝カメラ高さの 3 倍を覆う
			// 窓の中心＝画面下端中央の地面（最も近い見えている地面）。空なら目の足元。そこから注視点へ幅/4 だけ寄せる
			// 下端の地面は注視点の地面の高さの球（centerAlt）で取る：海面球（R=1）だと山岳（fog＝目 3,640 m・地面 2,836 m）で下端の交点が
			// 実際の手前の尾根より数 km 先へ飛び、窓が目の足元を外して手前の山が R01（108 m/texel）の団子になった（2026-10-31）
			const groundR = 1 + Math.max(0, cam.centerAlt || 0) / earthM;
			const foot = betaToLonLat(st.eye), bot = unproject(st, size.w / 2, size.h, groundR) || foot;   // 目の足元（eye は β空間＝betaToLonLat）
			const dx = cam.center[0] - bot[0], dy = cam.center[1] - bot[1], dd = Math.hypot(dx, dy), reach = Math.min(dd, span / 4);
			const cx0 = bot[0] + (dd > 1e-9 ? dx / dd * reach : 0), cy0 = bot[1] + (dd > 1e-9 ? dy / dd * reach : 0);
			const q = span / 8, lng0 = Math.round((cx0 - span / 2) / q) * q, lat0 = Math.max(-90, Math.min(90 - span, Math.round((cy0 - span / 2) / q) * q));
			const res = lowMem ? 512 : 1024;
			const nkey = ["N", demGen, span, lng0.toFixed(6), lat0.toFixed(6), res].join(",");
			if (nkey !== nearKey && (nearFails.get(nkey) || 0) < 3) {
				nearKey = nkey; nearReady = false; fineSent = ""; nearWin = { lng0, lat0, span, res };   // 近景テクスチャが作り直される＝足元層のセルも張り直す
				const put = (payload: CellPayload): void => {
					renderer.set("elevAtlasNear", { originLng: lng0, originLat: lat0, cellsX: 1, cellsY: 1, cellRes: res, cellSpan: span, edgeFade: span / 8 });
					putCell("elevCellNear", payload, 0, 0, res);
					nearReady = true; putFine();
					ensureFine(cam, size);   // 近景のセルが焼けた＝足元の判定（近景のセルで地面を引く）をやり直す
					requestDraw();
				};
				const hit = nearCache.get(nkey);
				if (hit) put(hit);
				else {
					pendingElev++; notifyPending(1);
					bakeNear(lng0, lat0, span, res, () => nearKey === nkey).then(payload => {
						pendingElev--; notifyPending(1);
						if (nearKey !== nkey) return;   // 焼いている間に窓が替わった
						if (!payload) { nearFails.set(nkey, (nearFails.get(nkey) || 0) + 1); nearKey = ""; return; }   // 次の ensure で再挑戦（上限 3）
						nearCache.set(nkey, payload); if (nearCache.size > 12) nearCache.delete(nearCache.keys().next().value!);
						put(payload);
					});
				}
			}
			ensureFine(cam, size);   // 足元層（fine）：画面下端の視線が近くの地面に当たる時だけ
		} else if (nearKey) {   // 深ズーム離脱＝近景層（と足元層）を畳む
			nearKey = ""; nearReady = false; fineKey = ""; fineSent = ""; renderer.set("elevAtlasNearOff"); requestDraw();
		}
		scheduleAudit();   // 取り込みの顛末を後から突合＝失敗セルを静止中でも埋め直す（リロード不要の自己修復）
		return true;
	}
	// prefetch＝視野に関係なくセルをRAM/IDBへ温める（例: 全球R90の先読み＝地球ぐるぐるが最初から途切れない）
	// debug()＝内部状態の覗き穴（__terr()＝dev実地の遠隔診断用 2026-09-02。雫形残留の追跡で必要になった）
	const debug = (): TerrainDebug => ({
		gen: "far2-20260902c", loader: loadTile ? "ready" : loaderStat,
		atlasKey, staging, stagePending: stagePending.size, pendingElev,
		loaded: loadedCells.size, written: writtenCells.size, fails: [...cellFails.entries()],
		farKey, farLoaded: farLoaded.size, farWritten: farWritten.size, farFails: [...farFails.entries()],
		nearKey, nearFails: [...nearFails.entries()], fineKey,
		lru: r10Tiles.size, bytes: tileBytes, world: floorSrc && !worldP ? "hpx" : worldAtlas ? "atlas" : worldP ? "loading" : "none",
		lastCam: lastEnsureCam ? { z: +lastEnsureCam.zoom.toFixed(2), c: [+lastEnsureCam.center[0].toFixed(2), +lastEnsureCam.center[1].toFixed(2)], p: +(lastEnsureCam.pitch || 0).toFixed(2) } : null,
		lastSize: lastEnsureSize });
	return { ensure, sampleElev, elevSampler, liftBounds: () => lastLiftBounds, prefetch: getCell, prefetchWorld, bytes: () => tileBytes, debug, setDem, demHeight, farMaxElev: () => farMax };   // bytes: 標高LRU の常駐実バイト（?mem=1 HUD が render worker 経由で吸い上げる）
}

/** 足元層（fine）の窓：画面下端（左・中央・右）の視線を目から下へ辿り（注視点の高さの球を h ごとに下げて unproject＝同じ視線上の点）、地面（sampleElev）に当たる所を探す。
 *  最も近い当たりが目から 1.5 km 以内なら、その距離×6 を覆う 2 の冪の窓（1/512°〜1/32°）を当たり所から注視点の方へ幅/4 寄せて返す。当たらない・遠い＝null（足元層なし）。
 *  fog（目 3,639 m・下端の山 174 m 先）→ 1/64°。high-dynamic-range（左下の崖 222 m 先・中央の谷底は 1.1 km）→ 崖に合わせて 1/64°。海面近くの平地（目 2 km 上）→ null */
export function footWindow(st: CameraState, size: TerrainSize, cam: CameraPose, earthM: number, sampleElev: (lon: number, lat: number) => number): { lng0: number; lat0: number; span: number; dist: number } | null {
	const eye = st.eye, hEye = (Math.hypot(eye[0], eye[1], eye[2]) - 1) * earthM, foot = betaToLonLat(eye);   // cameraState().eye は β空間＝betaToLonLat（worldToLonLat だと楕円体で緯度が 0.1° ずれ、足元が 10 km 北に飛んだ）
	const hMin = Math.max(-500, hEye - 2500), step = Math.max(4, (hEye - hMin) / 400);
	let hit: LonLat | null = null, dist = Infinity;
	for (const sx of [size.w * 0.1, size.w / 2, size.w * 0.9]) {
		for (let h = hEye - step; h >= hMin; h -= step) {
			const p = unproject(st, sx, size.h, 1 + h / earthM);
			if (!p) continue;
			const g = sampleElev(p[0], p[1]);
			if (!(g === g && g >= h)) continue;
			const cosL = Math.cos(p[1] * Math.PI / 180), horiz = Math.hypot((p[0] - foot[0]) * cosL, p[1] - foot[1]) * earthM * Math.PI / 180;
			const d = Math.hypot(horiz, hEye - h);
			if (d < dist) { dist = d; hit = p; }
			break;
		}
	}
	if (!hit || dist > 1500) return null;
	const wantDeg = dist * 6 / (earthM * Math.PI / 180);
	let span = 1 / 512; while (span < 1 / 32 && span < wantDeg) span *= 2;
	const dx = cam.center[0] - hit[0], dy = cam.center[1] - hit[1], dd = Math.hypot(dx, dy), reach = Math.min(dd, span / 4);
	const cx0 = hit[0] + (dd > 1e-9 ? dx / dd * reach : 0), cy0 = hit[1] + (dd > 1e-9 ? dy / dd * reach : 0);
	const q = span / 8, lng0 = Math.round((cx0 - span / 2) / q) * q, lat0 = Math.max(-90, Math.min(90 - span, Math.round((cy0 - span / 2) / q) * q));
	return { lng0, lat0, span, dist };
}
