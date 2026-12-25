// core の worker の便り（main ⇄ worker の入口）の形＝型だけ（TS 化 段 3・batch G2・実行時は空のモジュール）。
// 送り手（pipeline.ts・elevation/createGetHeight.ts・globe の gint/layers.js＝まだ JS）と受け手（workers/*.ts・elevation/worker.ts・gint/bakeworker.ts）が同じ名前で読む。
// worker の入口は別の tsc（tsconfig.worker.json・lib webworker）で検査する＝main 側と型を分け合うのはこのファイル経由だけ。
import type { Style } from "./build.ts";
import type { FetchInit } from "./decode.ts";
import type { TilePayload } from "./tilepayload.ts";
import type { HpxBuildInit, HpxBuildKind } from "./hpxbuild.ts";
import type { BuildingsGeom, DrawOp, LineTex, MergedScene } from "./scene.ts";
import type { PaintZoom } from "./paintzoom.ts";
import type { ElevTile } from "./elevation/worldatlas.ts";
import type { BakeBaseResult, BakedTier, GintData, GintPayload } from "./gint/bake.ts";
export type { MergedScene };   // scene の便り（ScenePortMessage の "scene"）の中身＝受け手（globe の renderworker）がこの口だけで読めるように

// ── ortho:tile（workers/tileworker.ts）＝fetch→decode→tessellation
/** main → tile worker：起動（style・配信圏・楕円体・形式・drape＝地形にドレープする＝線を細分する・既定 true・vt perf plan §3.2） */
export interface TileInitRequest { type: "init"; style: Style; coverage?: number[] | null; ell?: unknown; encoding?: string; drape?: boolean; noLabels?: boolean; /** HTTP の PMTiles から読んだ範囲を端末に残す（既定で入・`?tilecache=0` で切） */ rangeMerge?: boolean; rangeCache?: boolean; scenePort?: MessagePort; bldMinZ?: number; /** 線の細分をタイルの辺の 1/N より細かくしない（0＝700m 固定） */ lineSub?: number; /** 線の間引きの許容（タイル単位・0＝間引かない） */ lineSimp?: number; /** 間引くタイルの z の上限（これより上は間引かない＝引き伸ばして使う最細段を守る） */ lineSimpMaxZ?: number }
/** main → tile worker：配色テーマ／基図の生き替え（coverage は据置・形式と drape は来た時だけ） */
export interface TileSetStyleRequest { type: "setStyle"; style: Style; encoding?: string; drape?: boolean; lineSimpMaxZ?: number }
/** main → tile worker：視野外の in-flight を中断 */
export interface TileAbortRequest { type: "abort"; id: number }
/** main → tile worker：タイル 1 枚の要求（type 無し）。init＝{headers,credentials}・bytes＝addProtocol が main で取った本体（#37） */
export interface TileBuildRequest { type?: undefined; id: number; url: string; z: number; x: number; y: number; init?: FetchInit; bytes?: ArrayBuffer | null }
/** main → tile worker：EqualTiles（HEALPix のベクタタイル）の組み役の設定（hpxbuild.ts）。以後の "hpx" はこの設定で組む */
export interface TileHpxInitRequest extends HpxBuildInit { type: "hpxInit"; /** main が後から目録を渡す置き場（hpx-index-seed.ts）＝worker は取りに出ずに待つ */ seedIndex?: string[] }
/** main が読んだ目録（生の JSON）を渡す。null＝読めなかった＝worker が自分で取る */
export interface TileHpxIndexSeedRequest { type: "hpxIndexSeed"; base: string; json: unknown }
/** main が読んだ EqualTiles の目録（index.json の中身）を配る＝worker ごとに取り直さない。which＝足しの束 */
export interface TileHpxIndexRequest { type: "hpxIndex"; index: import("./healpix-vt-src.ts").HpxVtIndex; which?: "extra" | number }
/** main → tile worker：EqualTiles のタイル 1 枚（kind＝e 普通・b 建物だけ・u 下敷き＝s 番目）。buildings＝建物の幾何も預ける */
export interface TileHpxRequest { type: "hpx"; id: number; order: number; npix: number; kind: HpxBuildKind; s: number; buildings: boolean; /** 頼んだ時刻（performance.timeOrigin＋now・ms）＝worker が受け取るまでの待ち（lag）を測る */ ta?: number }
/** main → tile worker：標高（DEM）の頼みの口（2026-12-10・Kenji「DEM も共通の worker で」）。この port に届く hpxground-remote の頼みに、この worker の読み口（基図の高さ焼きと同じ控え）で答える。
 *  cacheBytes＝この worker の標高の控えの予算（全体を worker の本数で割った分・最初の 1 回だけ効く） */
export interface TileGroundPortRequest { type: "groundPort"; port: MessagePort; cacheBytes?: number }
export type TileRequest = TileInitRequest | TileSetStyleRequest | TileAbortRequest | TileBuildRequest | TileHpxInitRequest | TileHpxIndexRequest | TileHpxIndexSeedRequest | TileHpxRequest | TileGroundPortRequest | TileDemPeersRequest;
/** 標高の復号済みを worker の間で貸し借りする口（2026-12-18）：me＝この worker の番号・ports＝仲間への口（番号順・自分の所は null） */
export interface TileDemPeersRequest { type: "demPeers"; me: number; ports: (MessagePort | null)[] }
/** タイル 1 枚の worker 内の時間（ms・計器 e＝`docs/notes/vt-perf-plan.md` §2）：fetch＝取得＋復号（fetchMVT）・build＝組み立て（buildTilePayload）。main が要求→応答の往復から待ち時間を引き算する */
export interface TileTimings { fetch: number; build: number; /** EqualTiles：fetch のうち通信（ms・束を重ねた時は長い方） */ net?: number; /** 同・解読（ms） */ dec?: number; /** fetch のうち解読の分（ms） */ decode?: number; /** 解読器に渡した大きさ（kB・PMTiles は展開後） */ kb?: number; /** EqualTiles：main が頼んでから worker が受け取るまで（ms）＝その worker が他の仕事で塞がっていた待ち */ lag?: number; /** EqualTiles：タイルの前に標高タイルを読んだ時間（ms・DEM を先に） */ dem?: number }
/** tile worker → main：成功＝描画の荷（op 列・建物の typed array は transfer）。t＝worker 内の時間（計器 e） */
/** dl・buildings＝scenePort の無い旧経路だけ main に来る。direct＝geometry は scenePort で scene worker へ直送済み（main は commit を送るだけ・2026-11-04） */
export interface TileOkResponse extends Omit<TilePayload, "dl" | "buildings"> { id: number; ok: true; error?: undefined; t?: TileTimings; dl?: TilePayload["dl"]; buildings?: BuildingsGeom | null; direct?: boolean; /** "hpx" の答え：空のタイル（幾何は送っていない）・建物を持つ */ empty?: boolean; hasB?: boolean }
/** tile worker → scene worker（scenePort 直送）：geometry の荷。key は知らない＝main の commit（id→key）で確定する */
export interface TileGeomMessage { type: "geom"; id: number; ops: DrawOp[]; buildings: BuildingsGeom | null }
/** tile worker → main：失敗（abort を含む＝error に "abort" の文字） */
export interface TileErrorResponse { id: number; ok: false; error: string }
export type TileResponse = TileOkResponse | TileErrorResponse;

// ── ortho:scene（workers/sceneworker.ts）＝タイル geometry の保持と結合
/** merge の order の 1 件（tilemanager の OrderItem のうち scene worker が読む分） */
export interface SceneOrderItem { key: string; origin: number[]; z?: number; /** 建物の役（tilemanager OrderItem.bld） */ bld?: "no" | "only"; /** このタイルでは描かない層（li）＝scene.ts MergeOrderItem.skip */ skip?: number[]; /** 建物は高い物だけ＝MergeOrderItem.tall */ tall?: boolean }
export type SceneRequest =
	| { type: "relayCtl"; msg: unknown }   // iOS轍の中継（page→scene worker→renderPort→render worker）。msg.port があれば転送
	| { type: "connect"; port: MessagePort }   // render worker への直結ポート
	| { type: "tile"; key: string; ops: DrawOp[]; buildings: BuildingsGeom | null }
	| { type: "tilePort"; port: MessagePort }   // tile worker からの geometry 直送ポート（worker 1 本につき 1 本）
	| { type: "commit"; id: number; key: string }   // main が受け入れた直送 geometry（id）を key として保持させる
	| { type: "drop"; id: number }   // main が捨てた（中断済み）直送 geometry
	| { type: "evict"; keys: string[] }
	| { type: "debugFailNext" }
	| { type: "stats" }
	| { type: "merge"; slot: string; sig: unknown; order: SceneOrderItem[]; origin?: number[] | null; hidden?: number[] | null };
export type SceneResponse =
	| { type: "relayCtlN"; n: number }   // iOS診断：hop1 の受信数
	| { type: "merged"; slot: string; sig: unknown };   // fallback（CPU 結合）の ack

/** プールの名（単位は要素数＝renderer 側が unit→byte/texel を知る） */
export type ScenePoolName = "fillV" | "fillI" | "line" | "bldV" | /** 頂点がタイルの中の座標（tilelocal.ts）のタイル＝塗り 8B・線分 6 語・位置の格子（1 単位＝1 枚） */ "fillQ" | "lineQ" | "ctl" | /** 建物（20B） */ "bldQ";
/** multi_draw の draw list の 1 束（fill＝offsets・line＝firsts） */
export interface SceneDrawLayer { kind: "fill" | "line"; li: number; /** 1＝頂点がタイルの中の座標（fillQ・lineQ のプール・origins は 3 値＝[ox, oy, 位置の格子の番号]・WebGPU だけ） */ q?: 1; cj?: number; dash?: number[]; fx?: number[]; pat?: string; pz?: PaintZoom; pt?: number; lt?: LineTex; offsets?: Int32Array<ArrayBuffer>; firsts?: Int32Array<ArrayBuffer>; counts: Int32Array<ArrayBuffer>; origins: Float32Array<ArrayBuffer>; /** 塗りの束ごとの外接 [西, 南, 東, 北]（シーンの原点からの度） */ bbs?: Float32Array<ArrayBuffer> }
export interface SceneDrawBld { firsts: Int32Array<ArrayBuffer>; counts: Int32Array<ArrayBuffer>; origins: Float32Array<ArrayBuffer>; /** 1＝頂点がタイルの中の座標（bldQ・origins は 3 値） */ q?: 1 }
/** scene worker → render worker（直結ポート・FIFO＝grow → up → dl の順が崩れない） */
export type ScenePortMessage =
	| { type: "grow"; pool: ScenePoolName; units: number }
	| { type: "up"; key: string; fill?: { base: number; buf: ArrayBuffer }; /** タイルの中の座標のタイル（tilelocal.ts）：塗りの頂点（8B）・線分（6 語）・位置の格子（(K+1)²×2 の f32） */ fillQ?: { base: number; buf: ArrayBuffer }; bldQ?: { base: number; buf: ArrayBuffer }; /** 森の木（1 本 8 B・trees.ts）＝bldQ の base から nv 頂点へ GPU が開く（treeshape.ts の treeExpandWgsl）・j＝[2×2, m → 高さの単位] */ treeX?: { base: number; w: ArrayBuffer; nCon: number; nv: number; j: number[] }; /** 鉄塔と電線（1 基 12 B・1 径間 8 B・towershape.ts）＝bldQ の base から nv 頂点へ GPU が広げる（powerExpandWgsl） */ powerX?: { base: number; w: ArrayBuffer; s: ArrayBuffer; nT: number; nv: number; j: number[] }; lineQ?: { base: number; arr: Uint32Array<ArrayBuffer> }; ctl?: { base: number; arr: Float32Array<ArrayBuffer> }; idx?: { base: number; arr: Uint32Array<ArrayBuffer> }; line?: { base: number; arr: Uint32Array<ArrayBuffer> }; /** 線分ごとの焼いた高さ（line と同じ並び・2 値/線分・トンネルだけ・tunnel.ts） */ lineH?: Float32Array<ArrayBuffer>; bld?: { base: number; arr: Float32Array<ArrayBuffer> }; rows?: [number, string, string[], unknown[], number, number?][] }   // rows＝新しい表の行・色か半幅が変わった行 [通しの行, 層 id, 鍵の名, 組, 焼いた色（RGBA8 の語）, 焼いた線の半幅（表に置ける線幅の層＝段 2b）]（paint 表の (b) 類）
	| { type: "dl"; slot: string; sig: unknown; origin: number[]; layers: SceneDrawLayer[]; bld: SceneDrawBld[] | null }
	| { type: "scene"; slot: string; scene: MergedScene }
	| { type: "relayCtl"; msg: unknown };
/** render worker → scene worker（直結ポート）：renderer の能力表明 */
export interface RenderModeMessage { type: "mode"; md?: boolean; maxDraws?: number; perf?: boolean; mdDash?: boolean; pt?: boolean; /** 建物の焼いた足元の高さを読める（WebGPU） */ bldBase?: boolean }   // pt＝色の語を表の行として読める（paint 表の (b) 類・GL2 の md）   // mdDash＝線分プールの語 6 の距離をシェーダが読む（S-P1-3・GL2）。無ければ scene worker が刻んでから常駐させる

// ── ortho:height（elevation/worker.ts）＝標高タイルの復号
/** bakedOnly＝R01 を bucket（申告域の焼き直し）だけで引く＝JAXA へ行かない（AW3D30 一覧に無いセル・一覧が届かない間） */
export interface HeightRequest { name: string; apiUrl?: string; bakedOnly?: boolean }
/** 復号済みタイル（data は transfer）｜null＝失敗 */
export type HeightResponse = ElevTile | null;

// ── gintbake（gint/bakeworker.ts・globe の worker.js の役 "gintbake"）＝GintBUF のメタ／tier 梯子の全ベイク
export interface GintBakeRequest { id: number; data: GintPayload; /** tier を焼く層の下限（辺数・?ginttier=N・0/未指定＝既定 20 万） */ tierMin?: number }
/** bakeBase の戻りから下流不要の weightHist を落としたもの */
export type GintBakeArtifacts = Omit<BakeBaseResult, "weightHist">;
export type GintBakeResponse =
	| { id: number; kind: "done"; gint: GintData; artifacts: GintBakeArtifacts; tiers: BakedTier[] }   // 全 TypedArray は transfer（SAB の view は共有のまま）
	| { id: number; kind: "error"; message: string };   // 呼び手は同期経路へフォールバック

/** 役割 → { request, response }（WorkerRole の 3 つ＋globe が立てる gintbake） */
export interface WorkerMessages {
	"ortho:tile": { request: TileRequest; response: TileResponse };
	"ortho:scene": { request: SceneRequest; response: SceneResponse };
	"ortho:height": { request: HeightRequest; response: HeightResponse };
	"gintbake": { request: GintBakeRequest; response: GintBakeResponse };
}
