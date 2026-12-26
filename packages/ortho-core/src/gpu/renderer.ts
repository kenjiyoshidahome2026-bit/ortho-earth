// WebGPU レンダラ＝gl/renderer.js の臓器移植。
// Phase 1: globe＋基図シーン（fill/line・classic merge 経路）。Phase 2: 標高アトラス（R16F）・地形サーフェス・
// 深度（対数・尾根の遮蔽）・建物押し出し・等高線。公開面は createRenderer と同形 { set, draw, dispose, md, mdMax, gintCtx }。
// md=false＝scene worker は CPU merge フォールバック（?nomd=1 と同じ実証済み経路）で typed array シーンを送ってくる。
// 未搭載（set は握り潰し・描画は素通し）：建物メッシュ・overlay(stencil)・星空/夜面・gint。
//
// WebGL 版との設計差：
// ・uniform は 1 フレーム 1 回の UBO 書込：Frame（512B×5スロット＝base/main/terrain/bld/terrainFar。origin と fog の違いを
//   スロットで表現＝GL の setCommonUniforms＋per-program 上書きの写し）＋DrawP（役割別 6 スロット＝seaGate/lift/色ノブ）。
// ・深度は depth24plus を常設し、パイプライン変種で GL の enable/disable/depthMask を表現
//   （fill/line: off / test-only、terrain: write+polygonOffset≒depthBias、building: test+write）。
// ・標高アトラスは r16float＝CPU で f32→f16 変換（GL は texImage2D がドライバ変換。WebGPU は生バイト渡し）。
//   r16float はコアで filterable＝GL 版が R16F を選んだ理由（全デバイス線形補間）がそのまま活きる。
// ・MSAA 4x 明示（GL の canvas antialias:true と同格）。リサイズは getCurrentTexture が canvas 寸法へ自動追随。
import { pipeSet, lbl, warmPipes, warmPipesBg, pipeLog, pipeMade, pipePending } from "./pipeset.ts";
import { viewRays } from "../camera.ts";
import { cameraState, lonlatTo3D, ellNormal3D, unproject, betaOf, ellipsoidOn, sphereRayUniforms, anchorUV, floorAnchor, liftedBboxVisible, movedBbox, betaGeo } from "../camera.ts";
import { csGroundFade, csFogDensity } from "../csatmo.ts";   // Cesium の大気（view.csAtmo）
import { evalPaintZoomMemo, evalPaintZoom, viewHidden } from "../paintzoom.ts";   // ズーム連続の paint＝層の値を今の z で（gl と同じ memo）
import type { PaintZoom, PzV } from "../paintzoom.ts";
import { createPtStore, PT_ROW_F32 } from "../painttable-store.ts";   // paint 表の (b) 類＝行の評価（後の式・feature-state）は GL2 と共有の純関数（ここは storage buffer への写しだけ）
import type { PtRow } from "../painttable-store.ts";
import type { PtLayer } from "../painttable.ts";
import { seaFbReal, chopDash, bldAnchorBaked } from "../scene.ts";   // chopDash＝?nolx=1 の逃げ道（旧＝CPU で刻む）
import { resolveWorldPal, fadeWorldPal } from "../worldpal.ts";
import { hpxHypsoLod, hpxHypsoRealK } from "../hpxhypso.ts";   // EqualTiles の段彩の絵の粗さの段（set("hpxHypso")）   // 全球ハイプソの正準パレット（テーマ＝view.worldHypso の部分上書き）
import * as mat from "../mat.ts";
import { csViewMat, csPackUniforms, CS_CU_HEAD } from "../csshader.ts";   // Cesium の CustomShader（GLSL を WGSL に訳して模型の FS/VS に差し込む）
import type { CsSpec, CsMeta } from "../csshader.ts";
import { clockNow } from "@ortho-earth/ephem/clock";   // 共通の時計（#42）＝view.clock（{sim,wall,rate}）からその時刻。無ければ実時刻
import { gmstAt, sunSubpoint } from "@ortho-earth/ephem/sun";   // 恒星時と太陽直下点の正本（solar と同じ式）
import { elevCheapWgsl, lineDbgWgsl, FILL_WGSL, LINE_WGSL, GLOBE_WGSL, TERRAIN_WGSL, terrTileWgsl, terrTileSolidWgsl, BUILDING_WGSL, CONTOUR_WGSL, MESH_WGSL, MESH_LITE_WGSL, MESH_TEX_WGSL, MESH_SIL_WGSL, SKY_WGSL, OVERLAY_WGSL, RASTER_ATLAS_WGSL, ATLAS_FILL_WGSL,
	TERRAIN_SH_WGSL, FILL_SH_WGSL, LINE_SH_WGSL, BUILDING_SH_WGSL, MESH_SH_WGSL, MESH_TEX_SH_WGSL, GLOBE_SH_WGSL, BUILDING_CAST_WGSL, MESH_CAST_WGSL, MESH_TEX_CAST_WGSL, TERRAIN_CAST_WGSL, TERRAIN_CAST_NF_WGSL,
	TERRAIN_CLIP_WGSL, MESH_CLIP_WGSL, MESH_TEX_CLIP_WGSL, FILL_CLIP_WGSL, LINE_CLIP_WGSL, BUILDING_CLIP_WGSL, GLOBE_CLIP_WGSL,
	TERRAIN_SH_CLIP_WGSL, MESH_SH_CLIP_WGSL, MESH_TEX_SH_CLIP_WGSL, FILL_SH_CLIP_WGSL, LINE_SH_CLIP_WGSL, BUILDING_SH_CLIP_WGSL, GLOBE_SH_CLIP_WGSL,
	TERRAIN_CAST_CLIP_WGSL, MESH_CAST_CLIP_WGSL, MESH_TEX_CAST_CLIP_WGSL, BUILDING_CAST_CLIP_WGSL, CLIP_CAP_WGSL, OVERLAY_CLIP_WGSL } from "./wgsl.ts";
import { gndMixSlow, ELEV_RESAMPLE_WGSL, fragDepthWgsl, rzWgsl, RZ_NEAR, meshCustomWGSL, ATLAS_FOOT_WGSL, MESH_TEX_FAST_WGSL } from "./wgsl.ts";
import { TILE_CTL_BYTES } from "../tilelocal.ts";
import { mdFillWgsl, mdLineWgsl, mdFillQWgsl, mdLineQWgsl, mdBldWgsl, mdBldQWgsl, lineXWgsl, RASTER_TILE_WGSL, ATLAS_FILL_TILE_WGSL, RELIEF_TILE_WGSL } from "./wgsl.ts";
import { createLineCs } from "./linecs.ts";   // 基図の線＝線分ごとに 1 回だけ計算する計算パス（2026-12-20）
import { createUploadMap, diffItems, dirtyRects, fillHits, fillSig, mipRect, type GndItem } from "./gndsig.ts";
import { HPX_FACE_SIDE_M } from "../hpxhypso.ts";
import { groundTileGeo, bbHits, type GroundTileGeo } from "../ground-tile-col.ts";   // 地面の色をタイルごとの絵に焼く（面の座標の外接・束の選び）   // タイル GPU 常駐プールの派生（vt perf plan §4 step A）   // ?gndfast=0（perf plan P6 の逃げ道）＝gndMix0 を旧順序へ機械変換／標高セルの GPU 再標本化（P1 step 1）
import { f32ToF16, f16ToF32 } from "./f16.ts";   // 標高セルの f16 変換（Float16Array の native 変換・perf plan P1 step 0）・読み戻し（検定）
import { packResampleParams, cpuResampleCell } from "../elevcell.ts";   // 標高セルの再標本化の係数と CPU 退避（段階 3・gl と共通）
import { dashU, userAnchorPlan as planUserAnchor, hiFillOf, worldFanRuns, packCapQuads } from "../drawshared.ts";   // 描き手の共通の小物（段階 3・gl と共通）
import type { DashU, UserAnchorPlan } from "../drawshared.ts";
import { fogKOf, fogFollow, tiltFogNearK, farLowOf, fogNearOf, fogFarOf, terrainFogNearOf, fogFarCapOf, pitchFogK, pitchElevK, cityKOf, worldHypsoKOf, graticuleKOf, worldFadeOf, nightAlphaOf, skyKOf, logCoefOf, mppxOf } from "../framek.ts";   // フレームの係数（段階 3・gl と同式の正本）
import { meshLodCount, setMeshLodScale, setMeshRange, setMeshLodZoom, meshLodMppx, meshShed, meshLiteAt, liftGroundROf, pickMeshMasks, orMaskBytes, maskRows } from "../meshcull.ts";   // メッシュの束の選び（段階 3・gl と共通）
import { terrainGridUV, terrainMeshSliced } from "../terrainlod.ts";
import { buildChunkIndex, visibleChunkRuns, shadowChunkRuns, TERR_HMAX_M } from "../terrainlod.ts";   // 地形メッシュのチャンク主導 index と視錐台/地平線カリング（perf plan P4 step B）
import { sunVector, shadowWindow, shadowWindowFit, shadowCascades, shadowDarkness, shadowHalfM, shadowBias, bboxInShadowWindow, SH_CAST_HMAX_M } from "../shadow.ts";   // 建物の影（点けた時だけ）
import { SUN_COUNT_WGSL, SURFACE_WGSL, MARCH_WGSL, cellPositions, bboxPoints } from "./analysis.ts";
import type { RendererAnalysis } from "./analysis.ts";   // 日影時間・可視域の GPU 版（2026-10-24）＝影の深度パスの使い回し＋compute
import { normClip, clipPlanesFor, clipPolygonFor, packClip, CLIP_F32 } from "../clip.ts";   // 断面とクリッピング平面（#111・切った時だけ）
import { groundWindows, groundSizes, windowsKey } from "../ground.ts";
import { drapeMap, drapeUniforms } from "../drape.ts";   // 3D Tiles に重ねる絵（Cesium3DTileset.imageryLayers）の平面写像
import type { DrapeIn, DrapeMap } from "../drape.ts";   // 地面アトラスの 3 段窓（RTT ドレープ・GL と共通）
import { createDepthOutGPU } from "./depthout.ts";   // シーンの深度をオーバーレイへ（#47）＝申し出がある時だけ 1 パス足す
import { createClassifyGPU } from "./classify.ts";   // 面の貼り付け（分類・2026-10-25）＝gl/classify.ts と同じ手順の WebGPU 版
import { createAoGPU } from "./ao.ts";
import { createSsrGPU } from "./ssr.ts";
import { createSceneFxGPU } from "./scenefx.ts";   // 場面の効果（2026-11-01）＝接触影・高さ霧・光芒・雨・イラスト風（setPostChain）＝AO の後（pre）と SSR の後（post）   // SSR（画面空間の映り込み・2026-11-01）＝set("ssr") の間だけ AO の後に 3 パス
import { createPostGPU } from "./postfx.ts";
import type { StageFrameGPU } from "./poststage.ts";   // 後処理 bloom・vignette（PR-8）＝flush の終端で canvas を控えに写して合成   // AO（#46 段 3）＝fx.ao の間だけ main パスの後に 4 パス足す（AO・ぼかし縦横・合成）
import { FAR_PIVOT } from "../gint/utility.ts";   // 塗り扇の遠方の要の旗（?nofarpivot=1）
import type { CameraPose, CameraState } from "../camera.ts";
import type { WorldPal } from "../worldpal.ts";
import type { ClockAnchor } from "@ortho-earth/ephem/clock";
import type { ElevTileGrid } from "../elevation.ts";
import { groundBlocks, groundMesh, GROUND_STEPS, type GroundBlocks } from "./groundmesh.ts";
import { cellOf } from "../healpix.ts";
import type { TerrainChunk, ChunkStats } from "../terrainlod.ts";
import type { ShadowWindow, ShadowCascade } from "../shadow.ts";
import type { ClipNorm, ClipPlane } from "../clip.ts";
import type { BuildingsGeom, DrawOp, LineTex } from "../scene.ts";
import type { GpuText, MidTarget } from "./text.ts";   // 層の位置に描く注記の字（T-P2）＝型だけ（字の GPU は render worker の受け口が作って set("text") で渡す）
import type { DepthOutFrame, DepthOutGPU } from "./depthout.ts";
import type { DepthGlobe } from "../depthout.ts";
import { gpuAdapterOptions, powerPreference, type GpuPowerPreference } from "../gpupower.ts";
import type { AoGPU } from "./ao.ts";
import type { SsrGPU, SsrOptions } from "./ssr.ts";
import type { SceneFxGPU, SceneFxOptions, SceneFxFrame } from "./scenefx.ts";
import type { PostFrameOptions, PostGPU } from "./postfx.ts";
import type { GintFrame, GintDepthCtx, GintClipInfo } from "./gint.ts";
import { BODY_A_M, BODY_CIRC_M } from "../ellipsoid.ts";   // 天体の大きさ（地球は今までの値・月は 1737.4 km）
import { treeExpandWgsl, TREE_WORDS } from "../treeshape.ts";
import { powerExpandWgsl, towerTplData, POWER_SW } from "../towershape.ts";   // 鉄塔と電線を GPU で広げる計算   // 森の木を GPU で開く計算

/** createRendererGPU の起動の旗（renderworker が渡す） */
const TREE_MINZ = 18;   // 木の出る視点の z（Kenji 2026-12-24「負担の少ない z>18 ぐらい」）
/** 鉄塔と電線が平面図（真上）から立ち上がる傾き（rad・約 1°〜9°）：これより真上は高さ 0＝平面図の形・建物の平らな足形（BLD_FLAT_PITCH）と同じ頃に立つ（Kenji 2026-12-26） */
const POWER_PLAN = [0.02, 0.16];
const smooth01 = (t: number): number => { const x = Math.min(1, Math.max(0, t)); return x * x * (3 - 2 * x); };
const TOWER_MINZ = 15;   // 鉄塔と電線の出る視点の z の既定（view.towerMinZoom が無い時）。そこから 0.5 の間に背を伸ばす。EqualTiles の地図は建物と同じ z（buildingsMinZoom）を渡す（Kenji 2026-12-26「鉄塔が建つのは建物が建つタイミングと同じでいい」）
const TREE_FADE_S = 0.3;   // 木を出し入れするフェードの秒（Kenji 2026-12-25）
export interface RendererGPUOptions {
	/** 既定 "high-performance"（外付け GPU のあるノート PC で速い方を頼む・gpupower.ts）。"low-power"／"default" で戻せる */
	powerPreference?: GpuPowerPreference; adapterTries?: number; noTQ?: boolean; noFade?: boolean; msaa1?: boolean; lowMem?: boolean; fx?: Partial<RenderFx> | null;
	/** 捕まえ損ねた GPU のエラー（uncapturederror）の知らせ。kind "oom"＝GPUOutOfMemoryError（GPU のメモリ不足＝タブを大量に開いた機で起こる・2026-11-18）。
	 *  呼び手（globe の renderworker）が main へ伝え、画面に案内を出す。既定はコンソールに出すだけ（従来どおり） */
	onDeviceError?: (kind: "oom" | "validation" | "internal", message: string) => void;
	/** パイプラインを初回使用時に作る（?lazypipe=1）。既定＝起動時に全部（従来）。2026-11-06 Galaxy：GPU プロセスの直列コンパイル 9.6 秒の切り分け・短縮 */
	lazyPipes?: boolean;
	/** lazyPipes の束のうち最初のフレームに要る 10 本を起動時に先に作る（?warmpipe=1＝同期・2＝createRenderPipelineAsync で並列）。2026-11-06 Galaxy のトレース：
	 *  同じ 10 本が eager（起動直後・GPU プロセスが暇）では計 0.2 秒、lazy（初回描画の最中・タイル復号と競合）では 4.2 秒＝作る「時機」で 20 倍違う */
	warmPipes?: number;
	warmPar?: number;   // ?warmpar=N＝warmpipe=3 で同時にコンパイルする本数（0＝全部一度に・既定 0）
	gintWarm?: number;   // ?gintwarm=MS＝gint の線パイプライン 3 本を起動 MS 後に先行コンパイル（gint.ts・0＝しない）
	noMD?: boolean;   // タイル GPU 常駐プールを切る（?nomd=1・LOW_MEM＝scene worker は CPU merge フォールバック）
	/** 建物メッシュの LOD 打ち切りの倍率（?meshlod=N＝画面 N px 未満の建物を描かない・既定 1） */
	meshLod?: number;
	/** ズームアウトの坂（?meshlodz=K）：zoom < meshLodZ0 で LOD の物差しを K^(z0−zoom) 倍（1 以下＝坂なし） */
	meshLodZ?: number; meshLodZ0?: number;
	/** 注視点からこの距離（km）より遠い建物メッシュの束は描かない（?meshrange=KM・既定＝切らない） */
	meshRange?: number;
	/** 建物メッシュの裏面をラスタライザで捨てる（?meshcull=1＝back・2＝front・既定 0＝FS の判定だけ）。mesh worker が巻き順を法線に揃えて送る前提（meshwind.ts） */
	meshCull?: number;
	/** 動いている間だけの軽いピクセルシェーダ（?meshlitefs・1＝深度は画素で書く・2＝頂点だけ） */
	meshLiteFs?: number;
	/** 模型（3D Tiles・glb・I3S・押し出し）の素の束を速い道（MESH_TEX_FAST_WGSL）で描く（既定 true・?meshfast=0 で false＝従来＝全部 MESH_TEX_WGSL）。絵は同じ（2026-11-11） */
	meshFast?: boolean;
	/** 速い道の束のうち、裏面を捨てて良いと送られた束（backCull＝3D Tiles の既定・巻き順の決まった wind の束だけ）の裏面をラスタライザで捨てる（既定 1＝back・?meshfastcull=0＝捨てない＝両面・2＝front＝向きの確認用）。Cesium の backFaceCulling 既定 true・three.js と同じ扱い＝巻き順の怪しいデータは add3DTiles の backFaceCulling:false で両面へ戻す（2026-11-11 既定化・Galaxy Tab A11+ で周回 53 → 59 fps） */
	meshFastCull?: number;
	/** 素の建物メッシュの束を目に近い順（手前→奥）に描く（?meshsort=1）＝奥の束の画素を早期深度で捨てる（塗りが床の端末の実験ノブ・2026-11-08） */
	meshSort?: boolean;
	/** 建物（基図の押し出し・PLATEAU）の頂点の標高を主アトラス 1 標本で引く（?elevcheap=1・既定オフ） */
	elevCheap?: boolean;
	/** ?linedbg=語,語…（診断）＝線の頂点シェーダから仕事を抜く（wgsl.ts lineDbgWgsl・絵は崩れる） */
	lineDbg?: string;
	/** 診断：地形は描いたまま、塗り・線・建物・gint の頂点が読む標高だけ平らにする（?flatvec=1）＝「地形を消すと軽い」のうち地形メッシュ以外（頂点ごとの標高テクスチャ読み）の取り分を測る。絵は壊れる（地形に線が埋まる） */
	flatVec?: boolean;
	/** 線・overlay 塗りの頂点が引く標高の軽い版（?lineelev）：0＝elevQ（従来・最大 16 標本）、1＝格子量子化のまま 4 隅を 1 標本（4 標本）、2＝1 標本（格子に乗らない） */
	lineElev?: number;
	/** 同じ値を、カメラが動いている間（draw(opts.moving)）だけ使う（?lineelevmove）。静止では lineElev */
	lineElevMove?: number;
	/** 地面アトラスの焼き直しを、カメラが動いている間はこの ms 以上空ける（?gndhold・0＝従来＝鍵が変わるたび）。Galaxy の滑走で 1 秒に 7〜9 回焼いていた（2026-11-07） */
	gndHold?: number;
	/** 地面アトラスのミップ生成を合成と別の submit にする（?gndmipsep=1＝従来）。既定＝合成と同じエンコーダ（submit 5 → 1） */
	gndMipSep?: boolean;
	/** タイル単位の地面（?ground=tiles）の色を、タイルごとの絵に焼いて引く（?groundcol=0＝従来＝地面アトラスの経緯度の窓から）。既定＝焼く */
	groundCol?: boolean;
	/** タイル単位の地面が見える所を全部覆っている間も、標高アトラスの地形を下に描き続ける（?groundatlas=1＝従来・比べる用）。既定＝覆っている間は描かない */
	groundAtlas?: boolean;
	/** 深度を FS で書くパイプラインの頂点 z を線形にして、この距離（単位球）の near 面で GPU に切らせる（?nearclip=M・既定 0＝従来＝切らない。wgsl.ts nearClipZ） */
	nearClip?: number;
	/** clip 空間の倍率＝2^N（?clipk=N・既定 0＝倍率なし）。packFrame が mvp／clipT／clipMesh を K 倍して渡す＝斉次座標なので絵は不変、近景の極小の w を Mali の固定機能から遠ざける（wgsl.ts wTrue） */
	clipK?: number;
	meshChunk?: boolean;   // 建物メッシュの GPU 転送を小分けにして散らす（実験ノブ・既定オフ・?meshchunk=1。2026-11-04 実機 Mali で 1 バッチの転送が 100〜600ms＝画面が止まった）
	noLx?: boolean;   // 層の画面効果（S-P1-1/3/4/5＝端と継ぎ・破線・translate/blur・模様）を切る（?nolx=1＝2026-10-22 より前の WebGPU の絵：丸い端・CPU で刻む破線・模様の塗りは描かない）
	/** 逆向きの浮動小数深度（wgsl.ts rzWgsl）＝depth32float-stencil8 が要る（無い端末は対数深度のまま）。既定 true（2026-11-11）・false＝対数深度（?depth=log） */
	depthRZ?: boolean;
	fragDepth?: boolean; gndFast?: boolean; quad4?: boolean; cpuElev?: boolean; /** GPU の確保の帳簿（?gpulog=1・gpualloc.ts） */ gpuLog?: boolean; terrLod?: boolean; /** 間引きの足元（既定 true・?shedfoot=0 で false）＝ATLAS_FOOT_WGSL */ shedFoot?: boolean; requestDraw?: () => void;
	/** 動いている間の地形メッシュの間引き（頂点おき・2 か 4。0/未指定＝しない）。同じ頂点配列に粗い index を 1 本足し、draw(opts.moving) の間だけそれで描く（?terrcoarse・2026-11-07） */
	terrCoarse?: number;
	/** 粗い index を常に使う（A/B＝間引きそのものの費用を測る・?terrcoarsealways=1） */
	terrCoarseAlways?: boolean;
	/** 地形メッシュを同期で一気に作る（?terrsync=1＝従来）。既定＝粗い格子で先に描き、本番の格子は時間で切って裏で作る */
	terrSync?: boolean;
}
/** 描画の質の旗（#46） */
export interface RenderFx { atmosphere: boolean; pbr: boolean; ao: boolean }
/** 色・見た目のノブ（set("view")）＝読む物だけ */
export interface RenderView {
	clear?: number[] | null; /** clear の α を合成に使う（利用者が clearColor に透明を明示した時だけ＝下の canvas が透ける・Cesium の facade の星空） */ clearAlpha?: boolean; land?: number[] | null; atmo?: number[] | null; bldColor?: number[] | null; sea?: number[] | null;
	/** 建物を出す範囲の縁（WebGPU だけ）：主のシーンの原点から [r0, r1] 度で高さを 0 へ縮め、r1 の外は描かない（EqualTiles の流れの bldRange）。null＝切。
	 *  r0 が負＝沈める形（2026-12-20）：−r0＝低い建物（30 m 未満）も描く円・r1＝建物の円。低い建物は −r0 の 8 割から、高い建物は r1 の 9 割から背を縮めて地面の下へ沈める */
	/** 大きく傾けた時（55°→75°）に霧の近端を手前へ寄せる割合 0..1（framek.ts の tiltFogNearK）。無し＝寄せない */
	fogTilt?: number;
	/** 霧の距離の倍率（近端・遠端・地形の霧をまとめて掛ける・1＝従来）。EqualTiles の地図は 1.4（2026-12-20 Kenji「少しだけクッキリ」案 B） */
	fogScale?: number;
	bldFade?: number[] | null;
	/** 建物を立てる高さの下限［m］（WebGPU だけ・EqualTiles の buildingsHeightZoom）：これより低い建物は足形だけ（平ら）＝寄るほど下限が下がり低い建物も立つ（Kenji 2026-12-05「建物の高さで判断して建てる方がいい」）。
	 *  建物の円（bldFade）の縁へ向かって下限が 300 m 上がる＝縁は高い建物だけ。指定あり＝真上でも足形を描く。未指定＝下限なし（従来） */
	bldMinH?: number;
	/** 立体の道のメッシュ（層 roads3d）を描き始める視点の z（WebGPU だけ・無し＝いつも描く）。手前では隠し、切り取った線（層 roads2d）が代わりに出る */
	roadMeshMinZoom?: number;
	/** 建物の輪郭線の濃さ 0〜1（WebGPU だけ・壁の縦の辺と上下の辺を暗く・0／未指定＝無し）。Kenji 2026-12-05「建物のエッジを効かせてオパシティを下げるのもあり」 */
	bldEdge?: number;
	/** 建物の不透明度 0〜1（WebGPU だけ・1／未指定＝不透明）。1 未満は奥行きだけ先に描く（建物の中の奥の壁が透けない・MapLibre の fill-extrusion-opacity と同じ見え方） */
	bldAlpha?: number;
	/** 木（建物の束の層 trees・?trees=osm の束）を描くか（false＝描かない・未指定＝描く）。切り替え・z18 の境・傾き 0 の境は TREE_FADE_S 秒のフェード（Kenji 2026-12-25「出す−出さないの間に短くていいのでフェードを」） */
	trees?: boolean;
	/** 鉄塔と電線の 3D（束の層 power の kind＝tower・span・towershape.ts）を描くか（false＝描かない・未指定＝描く）。towerMinZoom から 0.5 の間に背を伸ばす */
	towers?: boolean;
	/** 鉄塔と電線が立ち始める視点の z（未指定＝TOWER_MINZ）。そこから 0.5 の間に背を伸ばす（EqualTiles は建物の buildingsMinZoom と同じ） */
	towerMinZoom?: number;
	fog?: boolean; worldHypso?: (Record<string, unknown> & { clim?: string }) | null; worldHypsoOpacity?: number; worldHypsoZ?: number; /** これより引いた所（エンジンの z）は湖（NE lakes）の塗りを描かない（既定 0＝いつも描く・天体として見せる頁） */ lakesMinZ?: number;
	underground?: { color: number[]; nf: number[] } | null;   // 地下から見た球の裏面（Cesium の globe.undergroundColor）
	globeDepth?: boolean;   // 球の床が深度を書く（不透明な地面だけ・gl/renderer.ts と同じ）＝地中の模型が陸に隠れ、色の穴（Cesium の colorToAlpha）からは見える
	globeBack?: boolean;   // 球の裏面を描く（断面で切った手前の面の向こう＝遠い根の内側・Cesium の globe.backFaceCulling=false）
	meshOverGround?: boolean;   // 模型を地形の深度で隠さない（Cesium の depthTestAgainstTerrain=false・gl/renderer.ts と同じ）
	globeAlpha?: number; baseAlpha?: number; skySolar?: boolean; clock?: ClockAnchor | null; showConst?: boolean; night?: boolean; graticule?: boolean;
	showRail?: boolean; showContour?: boolean; hypso?: { color: number[]; amount?: number; max?: number } | null; distColor?: number[] | null;
	contourColor?: number[] | null; contourAlpha?: number; gintSub?: boolean; gintFarPivot?: boolean;
	gintSubBudget?: number;   // ?subbudget=N＝gint 線の地形適応細分の 1 層 1 フレーム予算（0＝既定 SUB_BUDGET）
	gintSubMove?: number;     // ?submove=K＝運動中の細分の段下げ（1＝従来の半分・-1＝運動中は細分しない）
	gintSubBudgetMove?: number;   // ?subbudgetmove=N＝運動中だけの細分予算（0＝subBudget と同じ）
	atmSun?: number; atmScale?: number; atmGround?: number; atmExposure?: number; pbrFill?: number;
	aoStrength?: number; aoRadius?: number; aoBias?: number; aoPhase?: number;
	lzWidth?: boolean;   // 線幅と層の出し入れをその場所の z で（2026-12-16・既定 true・globe の ?lzw=0 で切る）
	dashDz?: number;   // 破線・模様（S-P1-3/4）の段の目盛り＝外来 style の z とエンジンの z の差（globe の STYLE_DZ・既定 1・gl/renderer.ts と同じ）
	csAtmo?: { ground?: boolean; sky?: boolean; skyHsb?: [number, number, number]; fogDensity?: number } | null;   // Cesium の大気（../csatmo.ts・gl と同じ）
}
/** draw の旗 */
export interface RenderDrawOptions { aa?: boolean; skipMain?: boolean; skipBase?: boolean; noBld?: boolean; noTerrain?: boolean; moving?: boolean }   // moving＝カメラが動いている（入力中・飛行中・静定前）＝地形メッシュを粗い index で描く（rOpts.terrCoarse）
type Bag = Record<string, unknown>;
/** フレームのカメラ（cameraState＋フォグ距離の追従値） */
type FrameState = CameraState & { fogDist: number };
interface TqSpan { tag: string; i0: number }
interface TqStaging { buf: GPUBuffer; busy: boolean; spans: TqSpan[] | null; n: number }
interface TimerQuery { qs: GPUQuerySet; resolve: GPUBuffer; staging: TqStaging[]; idx: number; spans: TqSpan[]; ready: { tag: string; ms: number }[] }
interface ShadowLayouts { terr: GPUPipelineLayout; fill: GPUPipelineLayout; bld: GPUPipelineLayout; mesh: GPUPipelineLayout; meshTex: GPUPipelineLayout; globe: GPUPipelineLayout }
interface ShadowMods { terr: GPUShaderModule; fill: GPUShaderModule; line: GPUShaderModule; lineX: GPUShaderModule; bld: GPUShaderModule; mesh: GPUShaderModule; meshTex: GPUShaderModule; globe: GPUShaderModule;
	bldCast: GPUShaderModule; meshCast: GPUShaderModule; meshTexCast: GPUShaderModule; terrCast: GPUShaderModule; terrCastNF?: GPUShaderModule }
interface ShadowPipes { fillOff: GPURenderPipeline; fillTest: GPURenderPipeline; lineOff: GPURenderPipeline; lineTest: GPURenderPipeline; terrain: GPURenderPipeline;
	bld: GPURenderPipeline; mesh: GPURenderPipeline; meshCull: GPURenderPipeline; meshTex: GPURenderPipeline; meshTexBlend: GPURenderPipeline; globe: GPURenderPipeline }
interface CastPipes { bld: GPURenderPipeline; mesh: GPURenderPipeline; meshTex: GPURenderPipeline; terr: GPURenderPipeline; terrNF?: GPURenderPipeline }   // terrNF＝影の段の地形（近景・足元の窓を分ける）・断面の版は持たない
interface ShBG0Key { v: GPUTextureView; fv: GPUTextureView; cv: GPUTextureView; nv: GPUTextureView; ev: GPUTextureView }
/** 落とす側の深度パスが描いた物の数（影の計器・解析の統計） */
interface CastCount { bldTris: number; meshBatches: number; meshTris: number; terrTris: number }
/** 建物の影の資源（点けている間だけ） */
// 影の深度の層（カスケードの 1 段）＝落とす側の資源は段ごと（同じフレームに段の数だけ深度パスを描くので、Frame・PB の uniform は共有できない）
interface ShadowLayer {
	view: GPUTextureView; frameB: GPUBuffer; frameT: GPUBuffer; batch: GPUBuffer; batchCPU: Float32Array; batchBG: GPUBindGroup;
	bg0: GPUBindGroup | null; bg0T: GPUBindGroup | null; castKey?: string; castBld?: SceneBld | null;
	frameN?: GPUBuffer; frameF?: GPUBuffer; bg0N?: GPUBindGroup | null; bg0F?: GPUBindGroup | null;   // 地形の近景・足元メッシュを落とす側の Frame（影の段だけ・解析の層は持たない）
}
interface ShadowRes {
	bgl: GPUBindGroupLayout; tex: GPUTexture; view: GPUTextureView; pBuf: GPUBuffer; samp: GPUSampler;
	bg: GPUBindGroup; plShBG: GPUBindGroup; bglPlSh: GPUBindGroupLayout; lay: ShadowLayouts; cast: CastPipes;
	pipes: Map<number, ShadowPipes>; cpu: Float32Array; L: ShadowLayer[];
}
interface ClipModsBase { terr: GPUShaderModule; mesh: GPUShaderModule; meshTex: GPUShaderModule; fill: GPUShaderModule; line: GPUShaderModule; lineX: GPUShaderModule; bld: GPUShaderModule; globe: GPUShaderModule; cap?: GPUShaderModule }
interface ClipMods extends ClipModsBase { cap: GPUShaderModule; ov?: GPUShaderModule; sh?: ClipModsBase; cast?: { terr: GPUShaderModule; mesh: GPUShaderModule; meshTex: GPUShaderModule; bld: GPUShaderModule } }
interface ClipLayouts { terr: GPUPipelineLayout; mesh: GPUPipelineLayout; meshTex: GPUPipelineLayout; fill: GPUPipelineLayout; bld: GPUPipelineLayout; globe: GPUPipelineLayout; cap?: GPUPipelineLayout }
interface ClipPipeSet { terrain: GPURenderPipeline; mesh: GPURenderPipeline; meshCull: GPURenderPipeline; meshTex: GPURenderPipeline; meshTexBlend: GPURenderPipeline; fillOff: GPURenderPipeline; fillTest: GPURenderPipeline;
	lineOff: GPURenderPipeline; lineTest: GPURenderPipeline; bld: GPURenderPipeline; globe: GPURenderPipeline; cap: GPURenderPipeline | null }
interface ClipOvPipes { ovCover: GPURenderPipeline; ovMaskCover: GPURenderPipeline; ovLine: GPURenderPipeline }
interface ClipShX { sh: ShadowRes | null; bg: Record<string, GPUBindGroup>; plBG: GPUBindGroup; castPlBG: GPUBindGroup[] }
/** 断面とクリッピング平面の資源（切っている間だけ） */
interface ClipRes {
	bgl: GPUBindGroupLayout; buf: GPUBuffer; capBuf: GPUBuffer; bglShCl: GPUBindGroupLayout; bglPlShCl: GPUBindGroupLayout; bglPlCl: GPUBindGroupLayout;
	slotRes: (i: number) => GPUBufferBinding; ovBuf: GPUBuffer; ovCPU: Float32Array; pipesOv: Map<number, ClipOvPipes>; ovBG: GPUBindGroup; layOv: GPUPipelineLayout;
	bg: Record<string, GPUBindGroup>; plBG: GPUBindGroup; capBG: GPUBindGroup[]; lay: ClipLayouts; laySh: ClipLayouts;
	layCast: { terr: GPUPipelineLayout; bld: GPUPipelineLayout; mesh: GPUPipelineLayout; meshTex: GPUPipelineLayout };
	pipes: Map<number, ClipPipeSet>; pipesSh: Map<number, ClipPipeSet>; cast: CastPipes | null; shx: ClipShX | null; cpu: Float32Array; capCPU: Float32Array;
}
/** 外部ベクタの地物（球体カリングの外接円＋描画レンジ） */
interface OverlayFeat { C: number[]; cosR: number; sinR: number; start: number; count: number }
/** set("overlay" 等) の入力シーン */
export interface OverlayScene { origin: number[]; fanPos: Float32Array; lineHalf?: Float32Array | null; P1: Float32Array; P2: Float32Array; lineCol: ArrayLike<number>; minZoom?: number; feats?: OverlayFeat[] | null }
interface OverlaySlot {
	origin: number[]; fill: ArrayLike<number>; minZoom: number; fanCount: number; lineCount: number; bufs: GPUBuffer[]; feats: OverlayFeat[] | null;
	fanBuf?: GPUBuffer; bP1?: GPUBuffer; bP2?: GPUBuffer; bCol?: GPUBuffer; bHalf?: GPUBuffer; mask?: boolean;
}
type OverlayFill = number[] | { mask?: boolean; color?: number[] } | null | undefined;
type PackFrameAt = (origin: number[]) => Float32Array;
interface StarBuf { buf: GPUBuffer; count: number }
interface GbMeshSrc { pos: Float32Array; shade: Float32Array; anchor: Float32Array }
interface GbMesh { bPos: GPUBuffer; bSh: GPUBuffer; bAnc: GPUBuffer; count: number }
interface GbBatchSrc { lines?: GbMeshSrc | null; points?: GbMeshSrc | null; color?: number[] | null }
/** set("gintBld") の入力（色別バッチ・または旧形の 1 本） */
export type GintBldData = GbBatchSrc & { origin: number[]; batches?: GbBatchSrc[] | null };
interface GintBld { origin: number[]; batches: { line: GbMesh | null; point: GbMesh | null; color: number[] | null }[] }
/** style の sky（B4） */
interface SkyStyle { fog: number[]; groundBlend: number; sky?: unknown }
/** set("cogTex") の入力（等経緯度の RGBA） */
export interface CogTexData { rgba: Uint8Array | Uint8ClampedArray; w: number; h: number; bboxLL: number[]; /** 見比べ＝同じ窓の 2 枚を縦に積んだ（h は 2 枚分・上＝A・下＝B） */ pair?: boolean }
interface ElevState { bounds: number[]; scale: number; has: number; exag?: number; edgeFade?: number; liftBounds?: number[] | null; neg?: number }   // neg＝負の標高をそのまま描く（低地フェード無し）
/** タイル単位の地面の 1 枚（core の HpxGroundPatch のうち描くのに要る欄）。skirtM＝スカートを垂らす深さ（m・既定 60） */
/** 地面の 1 枚（hpxground → set("groundTile")）：hq＝geoN² の角の標高（16 bit・m＝hBase＋hStep·q）＝共通の標高の束（gHArr）の 1 層へ。ctl＝ctlN² の面の座標の格子点の (経度の差, 緯度の差)。
 *  頂点は、どのタイルも同じ揃った格子の網（rtinGridMesh(geoN)）を VS が標高の束と ctl から張る。tex＝同じ角の色と陰影の絵（rgba16float・標高・勾配 東・北）・skirt＝縁に壁を垂らす・skirtM＝その深さ（m） */
export interface GroundPatchData { origin: ArrayLike<number>; hq: Uint16Array; hBase: number; hStep: number; geoN: number; ctl: Float32Array; ctlN: number; skirt: boolean; tex?: Uint16Array; texN?: number; skirtM?: number;
	/** 陰影・段彩の材料（標高の束の格子をそのままの細かさで・16 bit）と、その段 */ hf?: Uint16Array; hfN?: number; hfBase?: number; hfStep?: number; demOrder?: number;
	/** hf の穴（65535）の所の高さ＝束に在る祖先の格子（hfAN²・16 bit） */ hfA?: Uint16Array; hfAN?: number; hfABase?: number; hfAStep?: number }
/** 地面の色の絵に GPU で焼く陰影・段彩の層（set("groundRelief")）。ramp＝段彩の段（標高・事前乗算の色）・shade＝陰影（standard の式の値・色は事前乗算） */
export interface GroundReliefLayer { id: string; kind: "hypso" | "shade"; opacity: number; ramp?: { elev: number[]; rgba: number[] }; shade?: { I: number; az: number; S: number[]; H: number[]; A: number[] } }
interface FarState { bounds: number[]; has: number; edgeFade: number; maxElev?: number }   // maxElev＝遠景層の最大標高（m・terrain.ts の elevFarMax）＝地面アトラスの地平線窓を伸ばす
/** 標高アトラスの寸法と窓（terrain.js の set("elevAtlas")） */
export interface ElevAtlasMeta { originLng: number; originLat: number; cellsX: number; cellsY: number; cellRes: number; cellSpan?: number; exag?: number; edgeFade?: number; liftBounds?: number[] | null; gMax?: number; negative?: boolean }
interface TerrainMesh { vbo: GPUBuffer; ibo: GPUBuffer; count: number; G: number; mesh: number[]; chunks: TerrainChunk[]; coarse: TerrainIndex | null }
/** 地形メッシュの index 1 本（本番か粗い方）＝同じ vbo を結ぶ */
interface TerrainIndex { ibo: GPUBuffer; count: number; chunks: TerrainChunk[] }
/** 標高セルの生タイル（GPU 再標本化の素） */
type RawTile = ElevTileGrid & { data: ArrayBufferView & ArrayLike<number> };
/** 標高セルの記述子（terrain.js が渡す生タイルの切り方） */
type CellProp = { cx: number; cy: number; cellRes: number };   // set("elevCell*") の prop
export interface ElevCellSrc { mode: "down" | "crop" | "world"; tile?: RawTile; atlas?: RawTile; edge?: number; sea?: boolean; lng0?: number; lat0?: number; span?: number; cx?: number; cy?: number }
interface RawEntry { buf: GPUBuffer; bg: GPUBindGroup; bytes: number; kind: number; fresh: number }
interface ResampleRes { pipe: GPURenderPipeline; bgl: GPUBindGroupLayout; ubuf: GPUBuffer; u32: Uint32Array; f32: Float32Array; slot: number }
interface MeshTex { tex: GPUTexture; view: GPUTextureView }
type MeshTexSrc = { bitmap: ImageBitmap } | { bitmap?: undefined; w: number; h: number; rgba: Uint8Array };
interface MeshPbr { metallic: number; roughness: number; normalScale: number; occlusion: number; emissive: number[]; clearcoat?: number[] | null }   // clearcoat＝KHR_materials_clearcoat [factor, roughness]
/** set("meshSet") の入力（建物メッシュ・模型のバッチ） */
export interface MeshSetData {
	pos?: Float32Array; nrm?: Int8Array | ArrayLike<number> | null; idx?: Uint32Array; uv?: Float32Array | null; col?: Uint8Array | null;
	tex?: MeshTexSrc | null; texMR?: MeshTexSrc | null; texN?: MeshTexSrc | null; texOcc?: MeshTexSrc | null; texEm?: MeshTexSrc | null;
	pbr?: MeshPbr | null; csLit?: string; wind?: boolean; alphaMode?: string; alphaCutoff?: number; origin?: number[]; bbox?: number[]; ward?: string; lodH?: number[] | null; lodCounts?: number[] | null; liteCounts?: number[] | null; /** mesh worker が巻き順を法線に揃えた束（meshwind.ts）＝裏面をラスタライザで捨ててよい */ wound?: boolean;
	twoSided?: boolean; noCull?: boolean; colSrgb?: boolean; noLift?: boolean; drape?: boolean; keep2d?: boolean; castShadow?: boolean; backCull?: boolean;
	liftBaked?: boolean;   // 接地リフトを頂点へ焼き済み（render worker の bakeMeshLift・?bakelift=1）＝VS は標高を引かない（noLift と同じ PB.alpha.z）・可視判定の bbox は持ち上げたまま
	maskCells?: ArrayLike<number> | null; mask?: ArrayLike<number> | null; maskN?: number; maskBbox?: number[];
	uvm?: Float32Array | null; meta?: { props: Record<string, CsMeta>; texs: (MeshTexSrc | null)[] } | null;   // property texture の texCoord と読み方・画像（fsInput.metadata）
	preOpaque?: boolean;   // a BLEND batch whose opaque texels (alpha 1) also go in the opaque pass with depth (a 3D Tiles batch put up as BLEND because the style made some features translucent: Cesium draws the opaque features opaque)
	mc?: Float32Array | null; mcJ?: ArrayLike<number> | null; custom?: string | null; split?: number; sh?: ArrayLike<number> | null; outline?: ArrayLike<number> | null; noClip?: boolean; imagery?: string | null;   // imagery＝重ねる絵（set "meshDrape"）の id・outline＝CESIUM_primitive_outline の色 rgba（法線の 4 バイト目に辺の座標）   // Cesium の CustomShader：頂点の glTF 座標（xyz＋地物番号）・J＝d(世界)/d(MC)（列優先）・差し込むシェーダの id
}
/** set("customShader", spec, id) の登録＝モジュールとパイプラインは初めて描く時に非同期で組む（出来るまで・失敗は素の模型で描く） */
interface CsEntryG {
	spec: CsSpec & { values?: Record<string, unknown>; lighting?: string; translucency?: string };
	tex: Map<string, { t: MeshTex; samp: GPUSampler }>; rev: number;   // 利用者のテクスチャ（TextureUniform）・rev＝束の bind group の作り直し
	vars: Map<string, CsVarG>;   // 束の property texture の形（sig）ごと
}
interface CsVarG { code: string | null; bgl: GPUBindGroupLayout | null; textures: string[]; nMeta: number; cuSize: number; pipes: Map<number, { op: GPURenderPipeline; bl: GPURenderPipeline } | "pending">; err: boolean }
interface CsTexInG { name: string; tex: MeshTexSrc; nearest?: boolean; repeat?: boolean }
interface MeshBatch {
	vbo: GPUBuffer; nbo: GPUBuffer; ibo: GPUBuffer; textured: boolean; blend: boolean; cut: number; uvbo: GPUBuffer | null; cbo: GPUBuffer | null;
	plain?: boolean; flat?: Float32Array | null;   // 速い道（MESH_TEX_FAST_WGSL）の下調べ：plain＝模型でテクスチャも線のリボンも無い・flat＝束が 1 色ならその色（表示空間の rgb）
	pre: boolean;   // preOpaque: drawn twice, its alpha-1 texels first in the opaque pass (depth written, a slot of its own), then the whole batch blended
	texs: (MeshTex | null)[] | null; texBG: GPUBindGroup | null; pbr: MeshPbr | null; csLit: string; wind: boolean; count: number; origin: number[]; bbox: number[]; ward: string;
	lodH: number[] | null; lodCounts: number[] | null; liteCounts: number[] | null; wound: boolean; two: number; noCull: boolean; colSrgb: boolean; noLift: boolean; baked: boolean; drape: boolean; keep2d: boolean; noCast: boolean; backCull: boolean; xf?: ArrayLike<number> | null;
	tint?: Float32Array | null;   // Cesium の Model.color（set "meshTint"）＝[r,g,b,a, blend]
	paint?: MeshTex | null; paintB?: number;   // 画素ごとの地物の番号から塗った絵（set "meshPaint"・photogrammetry の分類）と混ぜ方（tint と同じ数）
	sil?: Float32Array | null;   // Cesium の Model.silhouetteColor／silhouetteSize（set "meshSil"）＝[r,g,b,a, size px]
	noClip?: boolean;   // not cut by set("clip") (Cesium: clippingPolygons belong to one tileset)
	imagery?: string | null; texBGDrape?: MeshTex | null;   // the draped imagery's id (set "meshDrape" / "meshImagery") and the drape texture texBG was made with
	ol?: Float32Array | null;   // CESIUM_primitive_outline の色 rgba（cc.zw）
	sh?: Float32Array | null;   // その模型の環境光（set "meshEnv"＝Cesium の模型ごとの環境の SH9・27 値）＝meshLight.sh より勝つ
	custom?: string | null; mcJ?: Float32Array | null; mcbo?: GPUBuffer | null; split?: number;   // Cesium の CustomShader（set "meshCustom"）の id・J・positionMC の頂点バッファ（location 4）
	cs?: { id: string; rev: number; bgl: GPUBindGroupLayout; cub: GPUBuffer; bg: GPUBindGroup; cpu: ArrayBuffer; paint: MeshTex | null; drape: MeshTex | null } | null;   // その束の CU（uniform）と group(3)
	uvmbo?: GPUBuffer | null; meta?: { props: Record<string, CsMeta>; sig: string; texs: MeshTex[] } | null;   // property texture の texCoord（location 5）・読み方・画像
}
interface MeshMask { ward: string; rev: number; tex: GPUTexture; view: GPUTextureView; bbox: number[]; n: number; bytes: Uint8Array }
interface RasterTexH { kind: "tex"; tex: GPUTexture; bg: GPUBindGroup; bgN: GPUBindGroup | null; bytes: number; w: number; h: number; bgOf?: (nearest: boolean) => GPUBindGroup }
interface RasterMeshH { kind: "mesh"; bPos: GPUBuffer; bUv: GPUBuffer; bIdx: GPUBuffer; count: number; bufs: GPUBuffer[]; bytes: number }
interface RasterDraw { bounds: number[]; nw: number[]; uvT: number[]; a?: number; tex: RasterTexH; mesh: RasterMeshH }
/** setRasterDraws の入力（raster.js） */
export interface RasterDraws { rev: number; hideFills?: boolean; layers: { order: string; opacity: number; resampling?: string; split?: number; draws: RasterDraw[] }[] }
interface GndWin { /** 今の絵の中身の印（gndsig.ts・""＝まだ焼いていない）・焼いた時の標高の印・その窓の数 */ sig: string; elev: number; tiles: number; faces: number; /** 窓の範囲と共通の鍵・今の絵に描いた陰影のタイルと塗り（差分から矩形を出す） */ base: string; rel: GndItem[]; fil: GndItem[]; /** 次に焼く矩形（画素・null＝丸ごと） */ rects: number[][] | null; tex: GPUTexture; view: GPUTextureView; view0: GPUTextureView; size: number; levels: number; win: number[]; bytes: number }
/** 地面アトラスの窓 1 枚へ gint の面を焼くフック（gint の bakeFaces） */
export type GroundHook = (cam: CameraPose, target: { enc: GPUCommandEncoder; view: GPUTextureView; size: number; win: number[]; index: number; vp?: number[] }) => number;   // vp＝[x, w]：分割時の半分（viewport）
interface GroundJob { wins: number[][]; /** 焼き直す窓 */ bake: boolean[]; rasterOn: boolean; wantFills: boolean; seaOff: boolean; baseA: number; cam: CameraPose; hook: GroundHook | null | false; userIn: boolean; baseSlots: string[]; foot: MeshMask[] }
// lxk＝層の画面効果の鍵（null＝無い＝役割の DrawP をそのまま）。fill：fx（translate）・pat（模様）。line：cj（端と継ぎ）・dash（破線）・fx（translate・ぼかし）＝S-P1-1/3/4/5（2026-10-22・WebGPU 版）
interface FillDraw { kind: "fill"; li: number; bufs: GPUBuffer[]; bPos: GPUBuffer; bCol: GPUBuffer; bIdx: GPUBuffer | null; count: number; fx: number[] | null; pat: string | null; lxk: string | null; pz: PaintZoom | null }
// pad＝端と継ぎを持つ層＝P1 の前・P2 の後ろに 1 線分の余白（同じバッファを 8B ずらして前の始点 p0・次の終点 p3 として読む＝GL2 と同じ）。bCH＝色と半幅の interleave（頂点バッファ 8 本の上限に収める）・bJd＝[jf, dist]
interface LineDraw { kind: "line"; li: number; bufs: GPUBuffer[]; bP1: GPUBuffer; bP2: GPUBuffer; bCH: GPUBuffer; bOff: GPUBuffer | null; bJd: GPUBuffer | null; pad: boolean; count: number; cj: number; dash: DashU | null; fx: number[] | null; lxk: string | null; lt: LineTex | null; pz: PaintZoom | null }
type SceneDraw = FillDraw | LineDraw;
interface SceneBld { bufs: GPUBuffer[]; bPos: GPUBuffer; bSh: GPUBuffer; bAnc: GPUBuffer; count: number }
interface SceneSlot { origin: number[]; draws: SceneDraw[]; bld: SceneBld | null; fadePrev?: { draws: SceneDraw[]; bld: SceneBld | null } | null; fadeT0?: number; md?: MDScene | null }
/** タイル GPU 常駐プールのシーン（scene worker の dl＝プール内レンジの列・vt perf plan §4）。orgOff＝origins（タイル原点−シーン原点）の頂点バッファ内 byte 位置 */
interface MDLayer { kind: "fill" | "line"; li: number; /** 頂点がタイルの中の座標（tilelocal.ts）の束＝fillQ・lineQ のプール・origins は 3 値（ox, oy, 位置の格子の番号） */ q: boolean; counts: Int32Array; offsets?: Int32Array; firsts?: Int32Array; orgOff: number; /** 計算パスで描く線（linecs.ts）の origins の値 */ org: Float32Array | null; /** 塗りの束ごとの外接（シーンの原点からの度・地面のタイルの絵へ焼く時の間引き） */ bbs?: Float32Array | null; pat?: string; cj: number; dash: DashU | null; fx: number[] | null; lxk: string | null; pz: PaintZoom | null; pt: number; lt: LineTex | null }   // pz＝ズーム連続の式（V-Ph3）・pt＝表を読む描く列（paint 表の (b) 類・1＝色・2＝色と線の半幅）
interface MDBldRun { counts: Int32Array; firsts: Int32Array; orgOff: number; /** 頂点がタイルの中の座標（bldQ） */ q: boolean }
interface MDScene { layers: MDLayer[]; bld: MDBldRun[] | null; orgBuf: GPUBuffer }
interface MDPool { buf: GPUBuffer | null; bytes: number }
interface MDUpload { fill?: { base: number; buf: ArrayBuffer } | null; bldQ?: { base: number; buf: ArrayBuffer } | null; treeX?: { base: number; w: ArrayBuffer; nCon: number; nv: number; j: number[] } | null; powerX?: { base: number; w: ArrayBuffer; s: ArrayBuffer; nT: number; nv: number; j: number[] } | null; fillQ?: { base: number; buf: ArrayBuffer } | null; lineQ?: { base: number; arr: Uint32Array } | null; ctl?: { base: number; arr: Float32Array } | null; bld?: { base: number; arr: Float32Array } | null; idx?: { base: number; arr: Uint32Array } | null; line?: { base: number; arr: Uint32Array } | null; /** 線分ごとの焼いた高さ（line と同じ並び・2 値/線分） */ lineH?: Float32Array | null; rows?: PtRow[] }   // rows＝paint 表の (b) 類の行（scene worker の ptGlobal）
interface MDSceneMsg { slot: string; origin: number[]; layers: { kind: "fill" | "line"; li: number; q?: 1; counts: Int32Array; bbs?: Float32Array; offsets?: Int32Array; firsts?: Int32Array; origins: Float32Array; pat?: string; cj?: number; dash?: number[]; fx?: number[]; pz?: PaintZoom; pt?: number; lt?: LineTex }[]; bld: { counts: Int32Array; firsts: Int32Array; origins: Float32Array; q?: 1 }[] | null }
interface MDPipes { bldQ: GPURenderPipeline; bldQPre: GPURenderPipeline; fillOff: GPURenderPipeline; fillTest: GPURenderPipeline; lineOff: GPURenderPipeline; lineTest: GPURenderPipeline; fillQOff: GPURenderPipeline; fillQTest: GPURenderPipeline; lineQOff: GPURenderPipeline; lineQTest: GPURenderPipeline; bld: GPURenderPipeline; bldPre: GPURenderPipeline }
type DrawSrc = SceneDraw[] | MDScene;
/** set("scene") の入力（classic merge のシーン） */
export interface SceneData { origin: number[]; layers?: (DrawOp | null)[] | null; buildings?: BuildingsGeom | null; noFade?: boolean }
interface AtlasFill { slot: string; gate: number; at: number; user: boolean; lo?: number; hi?: number; pick?: ((d: { li: number }) => boolean) | null }
interface RenderTargets { tex: GPUTexture | null; depth: GPUTexture; view: GPUTextureView | null; depthView: GPUTextureView; w: number; h: number }
interface ParamsIn { cityLift: number; land: number[]; bldColor: number[]; contour: { color: number[]; interval: number; major: number; alpha: number }; liftBounds?: number[] | null; fadeK?: number; worldHypsoK?: number; hasClim?: number; dpr?: number }
interface DrawDbg {
	baseFill: number; baseLine: number; mainFill: number; mainLine: number; pt: number; ptw: number; textMid: number; skipMain: boolean; skipBase: boolean; fadeK: number; terrainDepth: boolean; zoom: number; aa: number;
	readonly raster: number; readonly fillsIn: boolean; readonly gndFaces: number; shadow?: number; pl?: number;
}
interface PerfSelf { __perfElev?: boolean; __perfElevLast?: { f16: number; write: number; gpu?: number; raw?: number }; __perfScene?: boolean; __perfHitch?: { elev: number; scene: number } }

const CORNERS = new Float32Array([0, -1, 0, 1, 1, -1, 1, -1, 0, 1, 1, 1]); // 6頂点×(end,side)＝gl/renderer.js と同一（?quad4=0 の旧経路）
const CORNERS4 = new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]);            // 4 隅 A−,A+,B−,B+（perf plan P3）＝index [0,1,2,2,1,3] で旧 CORNERS の三角形 (A−,A+,B−)(B−,A+,B+) と同一
const LINE_IDX = new Uint16Array([0, 1, 2, 2, 1, 3]);
const FRAME_SLOT = 768;    // frame UBO のスロット境界（実使用528B＝FRAME_F32×4・minUniformBufferOffsetAlignment 上限256の倍数）
// 真上で建物を全部平らな足形にする傾きの上限［rad］＝地形を平らに描く所（globe の dispPf の 0.06）と同じ（2026-12-24 Kenji「チルトなしでは建物の 3D 表示をやめ、完全にフットプリントで」：
//   旧 0.02（約 1.1°）＝ドラッグで真上へ戻すと 1〜2° 残って、地面は平らなのに建物だけ全部立っていた）
const BLD_FLAT_PITCH = 0.06;
const FRAME_F32 = 148;     // 592B/4（末尾 nearBounds/nearP＝近景層・順 1a、fineBounds/fineP＝足元層 2026-10-31）（wgsl.js Frame と厳密対応。詰め順は packFrame 参照。invMvp の枠＝rayF/rayX/rayY/eyeC（#65）・末尾 mesh/farBounds/farP/ellTrig/ellP/cogP/gnd0-3/eyeO/elevOff/sun vec4f 含む）
const SLOT = { base: 0, main: 1, terrain: 2, bld: 3, terrainFar: 4, user: 5, terrainNear: 6, terrainFine: 7, terrainTile: 8 };   // terrainFine＝足元メッシュパス（farPass=3・2026-10-31）   // terrainNear＝近景メッシュパス（順 1a）   // user＝利用者の vector source の塗りと線（MapLibre 互換 段 8⑤）   // terrain/bld は main と同 origin・fog だけ違うスロット。terrainFar＝遠景メッシュパス（mesh=遠窓・farPass=1）   // terrain/bld は main と同 origin・fog だけ違うスロット。terrainFar＝遠景メッシュパス（mesh=遠窓・farPass=1）
const PARAM_SLOT = 256;    // DrawP のスロット境界
const DRAWP_B = 224;       // DrawP（14×vec4＝…＋lzF（その場所の z の出し入れ）＋lzW（その場所の z の線幅）・2026-12-16・12×vec4＝p0〜p2＋tr/lx/dashP/dashI0/dashI1/patP＋pz/pzC/pzO）の大きさ（wgsl.ts DrawP と対）
const OVERLAY_LIFT = 3;   // overlay（外部ベクタ線/面）を地形から m 単位で浮かせる＝地形メッシュとの z-fight（境界線の明滅・消失）を断つ。gint drape(2m)と同族＝高ズームで浮きが見えない最小値（15mは上げすぎ・本人指摘2026-08-12）
const ROLE = { normal: 0, water: 1, seaFb: 2, terrain: 3, bld: 4, contour: 5, mesh: 6, fadeNormal: 7, fadeWater: 8, fadeSeaFb: 9, fadeBld: 10, user: 11 };   // fade*=クロスフェード中の新シーン用（p0.w=α）・user＝利用者の vector の層（基図の濃さに従わない＝p0.w=1・段 8⑤）
const N_ROLES = 12;
const FADE_MS = 180;   // classic merge のシーン一括差し替えをフェードに（「ポンッ」→融ける。モバイルのパラパラ感対策）
const PAINT_BINDING = 99;   // group(3) の塗る絵（meshPaint）＝利用者のシェーダの束縛（6〜）と重ならない番号
/** the opaque pass of a preOpaque batch keeps the texels with alpha 1 (vertex colour alpha 255 x texture alpha; 8-bit, so under 1 by at most half a step) */
const PRE_OPAQUE_CUT = 254.5 / 255;
const PL_BATCH_SLOT = 1280; // dr0/dr1/dr2（重ねる絵・float 256〜267）で 1024 を越えた＝256 の倍数へ。 mesh per-batch UBO（meshOrigin+cullBack, clipMesh, alpha, pbr0, emis, lp, sh[9], pad/clipO＝256B・#46 段 2・#111）＋局所の光源 ln+lt[32]＝528B（W2・float 64〜195）＋xf/xt（196〜211）＋sl0/sl1/cs（212〜223・style の light と頂点色の色空間）＋csL/csC/csI（224〜235）＋eyeRel（236〜239）のスロット境界（dynamic offset）
const MAX_PL_BATCH = 512;  // 影・解析の落とす側の可視バッチ上限（超過は打ち切り）＝本体の受け皿の初期の大きさ
const PL_BATCH_CEIL = 16384;  // 本体の可視バッチの天井（受け皿は 512 から倍々に広げる・2026-10-31 cdb-yemen：CDB の地形と建物で 512 を越え、地形のタイルが落ちて平らな基図が見えた）
const MAX_MESH_MASKS = 4;

// f32→f16 は ./f16.js（Float16Array の native 変換＋旧ループのフォールバック・perf plan P1 step 0）

// ── 空の環境光（#46 段 2）＝段 1 と同じ散乱式（wgsl.js atmScatter の JS 写し・帯の幅 k と太陽の強さも同じ）で天球を積み、SH9（照度の係数 A_l 込み）と
// 太陽の強さ（地表での透過率込み）を「原点で水平な白＝1」に正規化して返す（自動露出＝屋根の明るさが時刻で大きく動かない・壁との比が動く）。
// 夜（太陽が地平線の下）は E_ref の床で割る＝空の残光がそのまま出る（黒くならないのは固定光の重み lp.w が受け持つ）。
// 鍵（太陽・原点 0.5°・ノブ）で記憶＝毎フレームは掛け算だけ。方向は Fibonacci の 96 点（上半球＝空・下半球＝地面の反射 albedo 0.3）。
const SKY_N = 96, SKY_DIRS = (() => { const d = []; const ga = Math.PI * (3 - Math.sqrt(5)); for (let i = 0; i < SKY_N; i++) { const z = 1 - 2 * (i + 0.5) / SKY_N, r = Math.sqrt(1 - z * z), t = ga * i; d.push([r * Math.cos(t), r * Math.sin(t), z]); } return d; })();
function skyEnvCompute(sun: number[], oPt: ArrayLike<number>, { k = 4, sunI = 20, fill = 0.35 }: { k?: number; sunI?: number; fill?: number } = {}): { sh: Float32Array; lp: Float32Array; Eref: number } {
	const RT = 1 + 0.0157 * k, BR = [36.9 / k, 86.0 / k, 210.9 / k], BM = 133.8 / k, BME = 147.2 / k, G = 0.76, N = 8, NS = 3;
	const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], add = (a: ArrayLike<number>, b: ArrayLike<number>, t: number) => [a[0] + b[0] * t, a[1] + b[1] * t, a[2] + b[2] * t], len = (a: ArrayLike<number>) => Math.hypot(a[0], a[1], a[2]);
	const shell = (o: ArrayLike<number>, d: ArrayLike<number>, r: number) => { const b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c; if (h < 0) return [-1, -1]; const q = Math.sqrt(h); return [-b - q, -b + q]; };
	const dens = (p: ArrayLike<number>) => { const h = Math.max(len(p) - 1, 0) / k; return [Math.exp(-h / 0.001256), Math.exp(-h / 0.000188)]; };
	const optSun = (p: ArrayLike<number>, s: ArrayLike<number>) => { const b = dot(p, s); if (b < 0 && dot(p, p) - b * b < 1) return [1e9, 1e9]; const sh = shell(p, s, RT), ds = Math.max(sh[1], 0) / NS; let r = 0, m = 0; for (let i = 0; i < NS; i++) { const q = dens(add(p, s, ds * (i + 0.5))); r += q[0] * ds; m += q[1] * ds; } return [r, m]; };
	const scatter = (o: ArrayLike<number>, d: ArrayLike<number>, t0: number, t1: number, s: ArrayLike<number>) => {   // 戻り＝放射輝度 L（rgb・sunI 込み）
		const mu = dot(d, s), phR = 3 / (16 * Math.PI) * (1 + mu * mu), g2 = G * G, phM = 3 / (8 * Math.PI) * (1 - g2) * (1 + mu * mu) / ((2 + g2) * Math.pow(1 + g2 - 2 * G * mu, 1.5));
		const ds = (t1 - t0) / N; let oR = 0, oM = 0; const sR = [0, 0, 0], sM = [0, 0, 0];
		for (let i = 0; i < N; i++) {
			const pp = add(o, d, t0 + ds * (i + 0.5)), dn = dens(pp); oR += dn[0] * ds; oM += dn[1] * ds;
			const os = optSun(pp, s), odR = oR + os[0], odM = oM + os[1];
			for (let c = 0; c < 3; c++) { const tr = Math.exp(-(BR[c] * odR + BME * odM)); sR[c] += tr * dn[0] * ds; sM[c] += tr * dn[1] * ds; }
		}
		return [0, 1, 2].map(c => (sR[c] * BR[c] * phR + sM[c] * BM * phM) * sunI);
	};
	const up = [oPt[0], oPt[1], oPt[2]], lu = len(up); for (let i = 0; i < 3; i++) up[i] /= lu;
	const e0 = [up[2], 0, -up[0]], le = len(e0), east = le > 1e-6 ? e0.map(v => v / le) : [1, 0, 0];
	const north = [up[1] * east[2] - up[2] * east[1], up[2] * east[0] - up[0] * east[2], up[0] * east[1] - up[1] * east[0]];
	const o = up.map(v => v * (1 + 1e-6));
	// 太陽：地表での透過率（sunI×T）と高度
	const sinAlt = dot(up, sun);
	const od = optSun(o, sun), Tsun = [0, 1, 2].map(c => Math.exp(-(BR[c] * od[0] + BME * od[1])));
	const Esun = Tsun.map(t => sunI * t);   // 法線に垂直な面の照度（rgb）
	// 空の放射輝度（上半球）と水平面の空の照度
	const L: (number[] | null)[] = new Array(SKY_N), w = 4 * Math.PI / SKY_N; let Eh = [0, 0, 0];
	for (let i = 0; i < SKY_N; i++) {
		const dl = SKY_DIRS[i]; if (dl[2] <= 0) { L[i] = null; continue; }
		const d = [0, 1, 2].map(c => east[c] * dl[0] + north[c] * dl[1] + up[c] * dl[2]);
		const sh = shell(o, d, RT); L[i] = scatter(o, d, 0, Math.max(sh[1], 0), sun);
		for (let c = 0; c < 3; c++) Eh[c] += L[i]![c] * dl[2] * w;
	}
	const Eg = [0, 1, 2].map(c => 0.3 / Math.PI * (Esun[c] * Math.max(sinAlt, 0) + Eh[c]));   // 地面の放射輝度（albedo 0.3・太陽＋空）
	for (let i = 0; i < SKY_N; i++) if (!L[i]) L[i] = Eg;
	// SH9 の射影→照度の係数（A0=π, A1=2π/3, A2=π/4）→E_ref で正規化
	const Y = (d: number[]) => { const [x, y, z] = d; return [0.282095, 0.488603 * y, 0.488603 * z, 0.488603 * x, 1.092548 * x * y, 1.092548 * y * z, 0.315392 * (3 * z * z - 1), 1.092548 * x * z, 0.546274 * (x * x - y * y)]; };
	const A = [Math.PI, 2 * Math.PI / 3, 2 * Math.PI / 3, 2 * Math.PI / 3, Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4, Math.PI / 4];
	const sh = new Float32Array(36);
	for (let i = 0; i < SKY_N; i++) { const y = Y(SKY_DIRS[i]); for (let j = 0; j < 9; j++) for (let c = 0; c < 3; c++) sh[j * 4 + c] += L[i]![c] * y[j] * w; }
	const Eref = Math.max((Esun[0] + Esun[1] + Esun[2]) / 3 * Math.max(sinAlt, 0.6) + (Eh[0] + Eh[1] + Eh[2]) / 3, sunI * 0.03);   // 水平な白＝1（夜は床）。低い太陽は sinAlt でなく 0.6 で割る＝朝夕に太陽を向く壁が飛ばない（屋根は暗くなる＝朝夕の読み）
	for (let j = 0; j < 9; j++) for (let c = 0; c < 3; c++) sh[j * 4 + c] *= A[j] / Eref;
	sh[3] = fill;   // sh[0].w＝fill（昼でも固定光を混ぜる割合）
	return { sh, lp: Float32Array.of(Esun[0] / Eref, Esun[1] / Eref, Esun[2] / Eref, 0), Eref };
}

export async function createRendererGPU(canvas: HTMLCanvasElement | OffscreenCanvas, rOpts: RendererGPUOptions = {}) {
	// 描き終わっていないコマ（submit の時刻）＝renderworker が「前のコマの GPU が終わるまで次を積まない」に使う（2026-12-09・gpuInFlight）
	const gpuInFlight: number[] = [];
	setMeshLodScale(rOpts.meshLod || 1); setMeshRange(rOpts.meshRange || 0); setMeshLodZoom(rOpts.meshLodZ0 || 15, rOpts.meshLodZ || 1);
	if (typeof navigator === "undefined" || !navigator.gpu) throw new Error("WebGPU unavailable");
	const tBoot0 = performance.now();   // 起動の時間割（adapter／device／init＝パイプライン等の生成）＝renderworker が frame1 で main へ（?hud=1 の boot 行）
	// 【一度の null で諦めない・2026-11-12】デスクトップ Chrome は GPU プロセスの立ち上げ直後・スリープ明け・GPU 切替の最中に requestAdapter が
	// 一時的に null を返す（例外も無い）＝旧はその一回で WebGL2 へ落ちていた。①同じ希望で 300 ms 後にもう一度 ②それでも無ければ希望なし（ブラウザ任せ）で
	const aOpts = gpuAdapterOptions(rOpts.powerPreference ?? powerPreference());
	const reqA = (o?: GPURequestAdapterOptions) => navigator.gpu.requestAdapter(o).catch((e: unknown) => { console.warn("[gpu] requestAdapter threw:", (e as Error)?.message || e); return null; });
	let adapter = await reqA(aOpts);
	// 試行回数 adapterTries（既定 2）。以前 WebGPU で描けた端末（globe の oj.gpuOk）は 6 回＝間隔を 300 ms から倍々に（合計 ~9 秒）粘る
	for (let i = 1, wait = 300; !adapter && i < (rOpts.adapterTries || 2); i++, wait *= 2) { console.warn(`[gpu] requestAdapter returned null = retrying in ${wait} ms`); await new Promise(r => setTimeout(r, wait)); adapter = await reqA(aOpts); }
	if (!adapter && aOpts && Object.keys(aOpts).length) { console.warn("[gpu] still no adapter = retrying without powerPreference"); adapter = await reqA(); }
	if (!adapter) throw new Error("WebGPU adapter unavailable (requestAdapter kept returning null)");
	const tAdapter = performance.now();
	// A/B 計測用の GPU 識別（WebGL の WEBGL_debug_renderer_info 相当）。info は環境で空の事があるので緩く。
	const ai: Partial<GPUAdapterInfo> = adapter.info || {};
	const gpuInfo = [ai.vendor, ai.architecture, ai.device, ai.description].filter(Boolean).join(" ") || "unknown";
	const wantTQ = !rOpts.noTQ && !!(adapter.features && adapter.features.has && adapter.features.has("timestamp-query"));   // noTQ＝?notq=1 の切り分けフラグ（iOS Safari 診断 2026-08-02）
	// float32-blendable＝gint コロプレス塗り(idfill)の winding 和を rg32float へ加算する前提。
	// 無いと rg16float(半精度・整数2048まで)へ落ち、市区町村1919個の fid(最大1920)×加算途中和が精度崩壊し
	// 塗りに穴が出る（GL 経路は EXT_float_blend で RG32F を選ぶのと同義・2026-08-12 実機WebGPUで判明）。
	const reqFeats: GPUFeatureName[] = [];
	if (wantTQ) reqFeats.push("timestamp-query");
	if (adapter.features?.has?.("float32-blendable")) reqFeats.push("float32-blendable");
	const wantRZ = rOpts.depthRZ ?? !/[?&]depth=log/.test((globalThis as { location?: { search?: string } }).location?.search || "");   // 頁が renderer を直に作る検定（verify:webgpu の noBoot の頁）は URL から
	const RZ = wantRZ && !!adapter.features?.has?.("depth32float-stencil8");   // 逆向きの浮動小数深度（wgsl.ts rzWgsl）＝任意機能が無い端末は対数深度のまま
	if (RZ) reqFeats.push("depth32float-stencil8");
	console.log(`[gpu] depth=${RZ ? "rz" : "log"}: ${!wantRZ ? "log depth (?depth=log)" : RZ ? "reversed float depth (near/w, depth32float-stencil8, no frag_depth)" : "depth32float-stencil8 not available = log depth"}`);
	// maxTextureDimension2D＝既定8192のままだと、縦長ウィンドウ×高dpr（ブラウザ拡大率等）でスワップチェイン/
	// 画面サイズ従属テクスチャ（gint idTex 等）が上限超えで即死する（実測 2026-09-02: 2042x9677）。アダプタの
	// 実力値（Apple系=16384）をそのまま要求＝タダで倍の頭上空間。適用失敗の互換性リスクはアダプタ自己申告値ゆえ無い
	// maxStorageBufferBindingSize／maxBufferSize も同じ理由でアダプタの実力値（既定 128 MiB＝gint の storage 経路が 16M 頂点で
	// テクスチャ経路へ落ちる壁。Apple/Windows の実力値は GiB 級＝そのまま storage で描ける。swiftshader 等は既定のまま）。
	// 超える層は gint.js が 2D 配列テクスチャ（分割送り）で受ける＝どちらにも天井が無い（2026-10-12・geopbf 改良点 ⑤）
	const AL: Partial<GPUSupportedLimits> = adapter.limits || {};
	// 実力値の要求で断られた時（ドライバの申告と実際の食い違い）は、既定の上限で 1 回だけ頼み直す＝WebGL2 へ落ちるより、上限が既定の WebGPU の方が良い
	const devDesc = {
		...(reqFeats.length ? { requiredFeatures: reqFeats } : {}),
		requiredLimits: { maxTextureDimension2D: AL.maxTextureDimension2D || 8192,
			...(AL.maxStorageBufferBindingSize ? { maxStorageBufferBindingSize: AL.maxStorageBufferBindingSize } : {}),
			...(AL.maxBufferSize ? { maxBufferSize: AL.maxBufferSize } : {}),
			// 1 段のテクスチャ・標本器の数＝既定 16 は模型（材質 5 枚＋塗る絵＋group(0) の地面・標高・鏡面の環境）に利用者のシェーダの property texture が載ると越える（Apple＝48）
			...(AL.maxSampledTexturesPerShaderStage ? { maxSampledTexturesPerShaderStage: AL.maxSampledTexturesPerShaderStage } : {}),
			...(AL.maxSamplersPerShaderStage ? { maxSamplersPerShaderStage: AL.maxSamplersPerShaderStage } : {}) },
	};
	const device = await adapter.requestDevice(devDesc).catch(async (e: unknown) => {
		console.warn("[gpu] requestDevice with adapter limits failed = retrying with default limits:", (e as Error)?.message || e);
		return adapter!.requestDevice(reqFeats.length ? { requiredFeatures: reqFeats } : {});
	});
	if (rOpts.gpuLog) (await import("./gpualloc.ts")).tallyGpuAllocs(device);   // ?gpulog=1＝確保を呼び手ごとに数える（台帳の外の確保を探す計器）
	const tDevice = performance.now();
	const ctx = (canvas as { getContext(id: "webgpu"): GPUCanvasContext | null }).getContext("webgpu");
	if (!ctx) throw new Error("webgpu context unavailable");
	const format = navigator.gpu.getPreferredCanvasFormat();
	// COPY_SRC＝snapshot（shot/print）が resolve 済みの canvas テクスチャを copyTextureToBuffer で読む。
	// alphaMode:"opaque"＝**キャンバスのα channel を合成に使わせない**（既定値でもある）。地図は画面全面を
	// 不透明に塗る＝αは常に1のはずで、premultiplied との差はゼロ……**αが1でない端末を除けば**。
	// αがどこかで落ちると、透けた先はページ背景 #0b1021（起動スプラッシュの紺）＝画面が暗転して
	// 「白黒反転」に見える。Android 実機の反転（?gl2=1では正常・?nofade/noterr/nogint すべてで再現）は
	// この形の疑いが濃い＝合成をαから切り離して構造的に断つ（2026-08-03）。
	ctx.configure({ device, format, alphaMode: "opaque", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
	// 例外：利用者が clearColor に透明を明示した地図（view.clearAlpha）だけは premultiplied へ切り替え、宇宙を透かす（GL2 の premultipliedAlpha と同じ見え方・2026-10-28）
	let seeThrough = false;
	const setSeeThrough = (on: boolean): void => { if (on === seeThrough) return; seeThrough = on; ctx.configure({ device, format, alphaMode: on ? "premultiplied" : "opaque", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC }); };
	const isBGRA = format === "bgra8unorm";   // Mac の既定＝readback は BGRA＝RGBA へ swizzle
	// WebKit(Safari) は GPUDevice の EventTarget 実装が無い版がある＝onuncapturederror 属性も併用（両対応・二重発火なし＝どちらか一方しか効かない環境前提）
	const onUncap = (e: GPUUncapturedErrorEvent) => {
		const err = e.error as GPUError | undefined, msg = String(err?.message || err || "");
		console.error("[gpu] uncaptured:", msg);
		const nm = (err as { constructor?: { name?: string } } | undefined)?.constructor?.name || "";
		const kind = (typeof GPUOutOfMemoryError !== "undefined" && err instanceof GPUOutOfMemoryError) || nm === "GPUOutOfMemoryError" ? "oom"
			: (typeof GPUInternalError !== "undefined" && err instanceof GPUInternalError) || nm === "GPUInternalError" ? "internal" : "validation";
		try { rOpts.onDeviceError?.(kind, msg); } catch {}
	};
	if (device.addEventListener) device.addEventListener("uncapturederror", onUncap);
	else if ("onuncapturederror" in device) device.onuncapturederror = onUncap;

	// --- iOS Safari 診断（2026-08-02）：沈黙故障の可視化 ---
	// パイプラインの WGSL コンパイル失敗は非同期＝環境によっては console にも uncaptured にも出ず、
	// 無効パイプラインを含む submit が丸ごと落ちて「クリアすら出ない白画面」になる。
	// ①全シェーダの getCompilationInfo で行番号つきの失敗を暴く ②init/初回フレームを errorScope で包む。
	// 発見物は gpuErrors へ＝renderworker が frame1 後に main へ転写（モバイルでも見える）。
	const gpuErrors: string[] = [];
	let frame1Scoped = 0;
	const gpuErr = (where: string, msg: string) => { const t = `${where}: ${msg}`; gpuErrors.push(t); console.error("[gpu] " + t); };
	// 深度を画素で書く本パス（#62）＝地形・押し出し建物・メッシュ・模型の main／影の受け手／断面の派生。影を落とす側（Cast）と深度を書かない層は対象外
	const FD_LABELS = new Set(["terrain", "building", "mesh", "meshTex", "meshTexFast", "terrainSh", "buildingSh", "meshSh", "meshTexSh", "terrainClip", "buildingClip", "meshClip", "meshTexClip", "terrainShClip", "buildingShClip", "meshShClip", "meshTexShClip"]);
	const fragDepthOn = rOpts.fragDepth !== false;   // ?fd=0 の逃げ道
	const mkMod = (code: string, label: string): GPUShaderModule => {
		if (rOpts.lineDbg) code = lineDbgWgsl(code, rOpts.lineDbg);   // ?linedbg（診断・既定は通さない）
		if (rOpts.elevCheap === true) code = elevCheapWgsl(code);   // 軽い標高の枝だけ残す（elevQ 側を捨てる）＝Mali のコールドコンパイルを短く（2026-11-07）。desktop は原本のまま
		if (rOpts.groundAtlas) code = code.replace("const TERR_HIDE_UNDER_GROUND = true;", "const TERR_HIDE_UNDER_GROUND = false;");   // ?groundatlas=1（比べる用）＝アトラスの地形をタイルの下にも描く（従来）
		if (rOpts.gndFast === false) code = gndMixSlow(code);   // 逃げ道（perf plan P6）＝A/B と切り分け。既定は早期 return の新順序
		if (RZ) code = rzWgsl(code, label);   // 逆向きの浮動小数深度＝頂点で書くだけ（frag_depth 無し＝early-Z が効く）
		else if (fragDepthOn && FD_LABELS.has(label)) code = fragDepthWgsl(code, label);
		const m = device.createShaderModule({ code });
		m.getCompilationInfo && m.getCompilationInfo().then(info => {
			for (const x of info.messages || []) if (x.type === "error") gpuErr(`WGSL ${label}`, `${x.lineNum}:${x.linePos} ${x.message}`);
		});
		return m;
	};
	device.pushErrorScope("validation");   // init 全体（pipeline/texture/buffer 作成）を包む＝pop は return 直前

	// --- GPU 実時間（timestamp-query）＝GL の EXT_disjoint_timer_query_webgl2 相当 ---
	// パス単位で begin/end を打ち（writeTimestamp は仕様から撤去済＝pass の timestampWrites 一択）、
	// flush で resolveQuerySet→staging コピー→mapAsync＝数フレーム遅れの非同期回収（GL と同じ運用）。
	// 消費者は renderworker の tqFeed：動的解像度の busyMs・GPU格付け(gpuFast＝静止時の手前詳細化)・
	// perf 行の gpuMap/gpuGint が WebGPU でも復活する。未対応 GPU は tq=null＝従来の壁時計フォールバック。
	// ⚠Chrome は値を~100µs に量子化＝ms 級のパス計測には十分（GL タイマも同程度のノイズ）。
	const TQ_N = 16;   // 1フレームの計測パス上限×2（begin/end）。枠切れは打たない＝計測を落とすだけで本業は止めない
	let tq: TimerQuery | null = wantTQ ? {   // 自己修復で null 化あり（下 tqOff）
		qs: device.createQuerySet({ type: "timestamp", count: TQ_N }),
		resolve: device.createBuffer({ size: TQ_N * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
		staging: Array.from({ length: 3 }, () => ({ buf: device.createBuffer({ size: TQ_N * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }), busy: false, spans: null, n: 0 })),
		idx: 0, spans: [], ready: [],
	} : null;
	// timestampWrites を受け付けない環境（WebKit の版差等）＝初回の失敗で TQ を丸ごと畳む（以後 undefined＝無計測で本業続行）
	function tqOff(err: unknown) {
		console.warn("[gpu] timestamp-query disabled (unavailable in this environment):", err && ((err as Error).message || err));
		try { tq && tq.qs.destroy && tq.qs.destroy(); } catch {}
		tq = null;
	}
	function passTS(tag: string): GPURenderPassTimestampWrites | undefined {   // beginRenderPass の timestampWrites（未対応/枠切れ＝undefined＝無計測）
		if (!tq || tq.idx + 2 > TQ_N) return undefined;
		const i0 = tq.idx; tq.idx += 2;
		tq.spans.push({ tag, i0 });
		return { querySet: tq.qs, beginningOfPassWriteIndex: i0, endOfPassWriteIndex: i0 + 1 };
	}

	// premultiplied 合成（gl.blendFunc(ONE, ONE_MINUS_SRC_ALPHA) と同じ）
	const BLEND: GPUBlendState = {
		color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
		alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
	};
	// MSAA 4x＝WebGL 版 canvas の antialias:true と同格。?msaa=0（rOpts.msaa1）＝常時 1x 直描き＝
	// 「MSAA テクスチャを複数パスで store→load し終端で resolve」という、タイル型GPU（Adreno/Mali）の
	// ドライバが最も踏み外しやすい経路を丸ごと外す切り分けノブ（Android 実機の黒背景 2026-08-03。
	// Vulkan 界の定石でも multisampled attachment の store/load は避けよ＝ARM 公式ガイダンス）。
	// 遷移時AA（2026-08-19）：この store/load/resolve 帯域が ?perf=1 実測でフレーム最大の固定費と判明＝
	// カメラ遷移中は draw(opts.aa===false) で 1x 直描きへ落とし、静止フレームだけ SAMPLES(4x) で一枚描く
	//（静止時詳細化と同じ思想。動きの最中のエッジは見えない＝実測で動的解像度の降段も消える）。
	const SAMPLES = rOpts.msaa1 ? 1 : 4;   // 品質段（静止フレームの段数）。msaa1＝常時1x（従来どおり）
	// 遅延パイプライン（?lazypipe=1・2026-11-06 Galaxy/Mali-G615 実測）：起動時に 59 本の createRenderPipeline を GPU プロセスが 1 本ずつ 9.6 秒掛けて作り（Vulkan ドライバ・
	// キャッシュ不発）、描画 worker は命令バッファ満杯で 7 秒止まった。lazy＝鍵に初めて触れた時に作る＝そのフレームで描かない段（覆い・模型・レチクル・星…）は作らない。
	// 既定は従来（全部先に作る・ゲート頁の決定性）。label＝セット名.鍵＝トレースでどれが重いか読める（従来は全部 "None"）
	const LAZY = !!rOpts.lazyPipes;
	const MESH_CULL: GPUCullMode = rOpts.meshCull === 1 ? "front" : rOpts.meshCull === 2 ? "back" : "none";   // 1＝本当の裏面を捨てる。WebGPU の frontFace ccw はフレームバッファ座標（y 下向き）で数えるので、NDC で反時計回り＝外向きに揃えた三角形は "front" 側が裏面（2026-11-08 実機：back では建物が消えた）
	const MESH_LITE_FS = rOpts.meshLiteFs || 0;   // ?meshlitefs＝間引き（meshshed）が点いている間だけ素の建物メッシュを軽いピクセルシェーダ（MESH_LITE_WGSL・cullMode front）で描く（2026-11-08）
	if (MESH_LITE_FS > 0) console.log(`[gpu] meshlitefs=${MESH_LITE_FS}: lite fragment shader while moving (${MESH_LITE_FS >= 2 ? "vertex depth" : "frag_depth"})`);
	const MESH_SORT = !!rOpts.meshSort;   // ?meshcull＝素の建物メッシュの裏面をラスタライザで捨てる（1＝back・2＝front＝向きの保険）。mesh worker が巻き順を法線に揃える（meshwind.ts）
	// 描画の質の旗（#46・2026-09-26）＝globe の opts.render と ?fx= を boot/tier.js renderFx が裁いた結果（LOW_MEM・GL2 は全部 false）。
	// 段 0 は旗を運ぶだけ＝段 1（atmosphere）・段 2（pbr）・段 3（ao）が順に読む。無指定＝全部 false＝従来の絵。
	const FX: RenderFx = { atmosphere: false, pbr: false, ao: false, ...(rOpts.fx || {}) };
	const DEPTH: GPUTextureFormat = RZ ? "depth32float-stencil8" : "depth24plus-stencil8";
	const Z_CLEAR = RZ ? 0 : 1, Z_LE: GPUCompareFunction = RZ ? "greater-equal" : "less-equal";   // 逆向き＝手前が大きい（消した値 0・比較は greater）   // stencil は gint（winding 塗り）が同一アタッチメントで使う（renderer 自身は不使用＝既定 keep で不干渉）
	const target: GPUColorTargetState = { format, blend: BLEND };
	// 素の建物メッシュ（不透明）＝置き換え（α もそのまま書く）＝夜の街明かりの窓の印（α＝1−印・後処理の夜の色 grade が読む・2026-10-24）。α＝1 の間は BLEND と同じ絵
	const alphaOneMod = device.createShaderModule({ label: "alphaOne", code: `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u)); return vec4f(p * 2.0 - 1.0, 0.0, 1.0); }
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }` });
	const targetA: GPUColorTargetState = { format, blend: { color: { srcFactor: "one", dstFactor: "zero", operation: "add" }, alpha: { srcFactor: "one", dstFactor: "zero", operation: "add" } } };
	const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, VC = GPUShaderStage.VERTEX | GPUShaderStage.COMPUTE, VFC = VF | GPUShaderStage.COMPUTE;   // C＝線の計算パス（linecs.ts）が読む物

	// 共有レイアウト：group(0)=Frame＋標高（テクスチャは VS でも引く＝ドレープ）、group(1)=DrawP（役割別）
	const bgl0 = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: VFC, buffer: {} },
		{ binding: 1, visibility: VFC, texture: { sampleType: "float" } },
		{ binding: 2, visibility: VFC, sampler: { type: "filtering" } },
		{ binding: 3, visibility: VFC, texture: { sampleType: "float" } },   // 遠景層（far）アトラス。elev() が静的参照＝FRAME を含む全モジュールのレイアウトに必須
		{ binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // ユーザ COG（FRAME 全モジュール宣言＝未使用は dummy）
		{ binding: 5, visibility: GPUShaderStage.FRAGMENT, buffer: {} },                          // Cog0P（bbox+has）
		{ binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 地面アトラス 近窓（未使用は dummy）
		{ binding: 7, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 同・中窓
		{ binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 同・遠窓
		{ binding: 9, visibility: GPUShaderStage.FRAGMENT, buffer: {} },                          // GndP（窓 bbox×3＋有効数）
		{ binding: 10, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },     // アトラスのサンプラ（mips・異方性・clamp）
		{ binding: 11, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },  // 同・4 段目（前景あり時）
		{ binding: 12, visibility: VFC, texture: { sampleType: "float" } },   // 近景層（near）アトラス（順 1a）。elev() が静的参照＝far と同じく全レイアウトに必須
		{ binding: 13, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float", viewDimension: "cube" } },   // Cesium の模型の鏡面の環境（setMeshEnvironmentMap・csLit だけが引く・無ければ dummy の立方体）
		{ binding: 14, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
		{ binding: 15, visibility: VC, texture: { sampleType: "uint", viewDimension: "2d-array" } },   // 地面のタイルの高さ（線が GPU で読む・groundAt）
		{ binding: 16, visibility: VFC, buffer: { type: "read-only-storage" } },   // 出ている地面のタイルの表（hash）。F＝アトラスの地形はタイルが覆う所を描かない（groundHas）
	] });
	// group(1)＝DrawP＋塗りの模様（S-P1-4/5・FILL_WGSL だけが binding 1/2 を宣言＝他のシェーダは余分な束縛を無視する）
	const PAT_ENTRIES: GPUBindGroupLayoutEntry[] = [{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } }];
	const bgl1 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VFC, buffer: {} }, ...PAT_ENTRIES] });
	const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1] });
	// building group(2)＝メッシュ被覆マスク（count+bbox UBO＋4テクスチャ＋sampler）。メッシュ無しでも count=0 で素通し
	const bglMask = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
		{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
	] });
	const bldLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglMask] });
	// 建物の頂点がタイルの中の座標の束（tilelocal.ts）＝group(2) に位置の格子（binding 6・頂点から読む）を足した版
	const bglMaskQ = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
		{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 5, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
		{ binding: 6, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },
	] });
	// mesh group(2)＝per-batch UBO（meshOrigin+cullBack, clipMesh）を dynamic offset で切替。
	// cullBack(meshOrigin.w) は FS が裏面判定に読む＝visibility は VERTEX|FRAGMENT 両方。
	const bglPlBatch = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } }] });
	const plLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglPlBatch] });
	// 模型（glb 直読み・2026-09-20）＝メッシュ派生パイプライン。group(3)=サンプラ＋テクスチャ（バッチごと）
	const bglPlTex = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } }] });   // ラスタのアトラス合成が流用（サンプラ＋1 枚）
	const PAINT_ENTRY: GPUBindGroupLayoutEntry = { binding: PAINT_BINDING, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } };   // 塗る絵＝textureLoad で読む（標本器なし）
	const bglPlTex5 = device.createBindGroupLayout({ entries: [...[0, 1, 2, 3, 4, 5].map(b => b === 0 ? { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" as const } } : { binding: b, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" as const } }), PAINT_ENTRY] });   // 模型＝baseColor＋MR＋法線＋AO＋発光（#46 段 2）
	const plTexLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglPlBatch, bglPlTex5] });

	const fillMod = mkMod(FILL_WGSL, "fill");
	const lineMod = mkMod(LINE_WGSL, "line");   // 基の 6 属性＝オーバーレイの線（丸い端・継ぎ）
	const lineXMod = mkMod(lineXWgsl(LINE_WGSL, "LINE_X"), "line");   // 基図の classic の線＝前後の点と旗・破線の距離を属性で（S-P1-1/3）
	const globeMod = mkMod(GLOBE_WGSL, "globe");
	const terrMod = mkMod(TERRAIN_WGSL, "terrain");
	let terrTileMod: GPUShaderModule | null = null, terrTileSolidMod: GPUShaderModule | null = null;
	const bldMod = mkMod(BUILDING_WGSL, "building");
	const contMod = mkMod(CONTOUR_WGSL, "contour");
	const plMod = mkMod(MESH_WGSL, "mesh");
	const plLiteMod = MESH_LITE_FS > 0 ? mkMod(MESH_LITE_WGSL, MESH_LITE_FS >= 2 ? "meshLite" : "mesh") : null;   // ?meshlitefs（1＝label mesh＝fragDepthWgsl が掛かる・2＝掛からない）
	const plTexMod = mkMod(MESH_TEX_WGSL, "meshTex");
	const MESH_FAST = rOpts.meshFast !== false;   // ?meshfast=0 の逃げ道
	const MESH_FAST_CULL: GPUCullMode = !MESH_FAST ? "none" : rOpts.meshFastCull === 0 ? "none" : rOpts.meshFastCull === 2 ? "front" : "back";
	const plFastMod = MESH_FAST ? mkMod(MESH_TEX_FAST_WGSL, "meshTexFast") : null;   // 模型の素の束の速い道（深度は従来どおり画素で＝FD_LABELS）
	const plSilMod = mkMod(MESH_SIL_WGSL, "meshSil");
	// 画像タイル層（raster.js・2026-09-21・RTT ドレープ）：アトラス合成パイプライン＝group(0)=per-tile UBO（dynamic offset）・group(1)=サンプラ＋テクスチャ（bglPlTex 流用）
	const rasAtlasMod = mkMod(RASTER_ATLAS_WGSL, "rasterAtlas");
	const bglRasP = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } }] });
	const rasAtlasLayout = device.createPipelineLayout({ bindGroupLayouts: [bglRasP, bglPlTex] });
	const atlasFillMod = mkMod(ATLAS_FILL_WGSL, "atlasFill");   // ベクタ塗りを地面アトラスへ（3D 限定）＝group(0)=Frame（origin/標高）・group(1)=DrawP（未使用）・group(2)=AtlP
	const atlasFillLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglRasP] });
	// 間引きの足元（ATLAS_FOOT_WGSL）＝group(2) に AtlP（dynamic offset）＋被覆マスク 4 枚＋色
	const bglAtlFoot = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } },
		{ binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
		...[2, 3, 4, 5].map(binding => ({ binding, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" as const } })),
		{ binding: 6, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" as const } },
	] });
	const SHED_FOOT = rOpts.shedFoot !== false;
	const atlasFootMod = SHED_FOOT ? mkMod(ATLAS_FOOT_WGSL, "atlasFoot") : null;
	const RASTER_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] },   // a_delta（タイル北西隅からの dLL）
		{ arrayStride: 8, attributes: [{ shaderLocation: 1, offset: 0, format: "float32x2" }] },   // a_uv
	];
	// 深度状態の変種＝GL の enable/disable/depthMask/polygonOffset の写し（深度アタッチメントは常設）
	const dsOff: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: false, depthCompare: "always" };
	const dsTest: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: false, depthCompare: Z_LE };
	const dsWrite: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: true, depthCompare: Z_LE };
	const dsTerrain: GPUDepthStencilState = { ...dsWrite, depthBias: RZ ? -4 : 4, depthBiasSlopeScale: RZ ? -1.0 : 1.0 };   // gl.polygonOffset(1.0, 4.0) 相当＝ドレープした基図が z-fight せず表に出る
	// 建物マスク（面ドレープの深度統合・2026-08-14）：建物 FS が通った画素に stencil bit7(0x80) を刻む
	//（reference は建物ドロー直前に 0x80）。gint の cover/idResolve が「建物の陰」を画素単位でスキップする根拠。
	// 扇形状の深度テストは不可（fan は winding の便法＝内部 frag は地形面に乗っていない）＝この bit が唯一の正解。
	const SBLD: GPUStencilFaceState = { compare: "always", failOp: "keep", depthFailOp: "keep", passOp: "replace" };
	const dsWriteBld: GPUDepthStencilState = { ...dsWrite, stencilFront: SBLD, stencilBack: SBLD, stencilWriteMask: 0x80 };
	const dsWriteBldNoZ: GPUDepthStencilState = { ...dsWriteBld, depthWriteEnabled: false };
	const SNOTBLD: GPUStencilFaceState = { compare: "not-equal", failOp: "keep", depthFailOp: "keep", passOp: "keep" };
	const dsNotBld: GPUDepthStencilState = { ...dsOff, stencilFront: SNOTBLD, stencilBack: SNOTBLD, stencilReadMask: 0x80, stencilWriteMask: 0 };   // 建物の画素（bit7）以外だけ（夜の色の α を揃える）   // 模型の半透明（BLEND）＝深度テストはするが書かない
	const FILL_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] },   // a_delta
		{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "unorm8x4" }] },    // a_color
	];
	const LINE_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 8, stepMode: "vertex", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] },     // corner
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 1, offset: 0, format: "float32x2" }] },   // p1
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },   // p2
		{ arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },    // color
		{ arrayStride: 4, stepMode: "instance", attributes: [{ shaderLocation: 4, offset: 0, format: "float32" }] },     // half(CSS px)
		{ arrayStride: 20, stepMode: "instance", attributes: [{ shaderLocation: 5, offset: 0, format: "float32x3" }, { shaderLocation: 9, offset: 12, format: "float32x2" }] },  // line-offset #49＝[off CSS px, tS, tE]＋焼いた高さ hab＝[端点 1, 端点 2]（m＋HAB_BIAS・0＝焼いていない・頂点バッファは 8 本で一杯なのでここへ相乗り）
	];
	// 基図の classic の線（lineXWgsl）＝8 本（maxVertexBuffers の既定）：色と半幅を interleave して p0/p3/[jf, dist] の 3 本を空ける
	const LINE_X_BUFS: GPUVertexBufferLayout[] = [
		LINE_BUFS[0], LINE_BUFS[1], LINE_BUFS[2],
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }, { shaderLocation: 4, offset: 4, format: "float32" }] },   // color＋half
		LINE_BUFS[5],
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 6, offset: 0, format: "float32x2" }] },   // p0＝前の線分の始点（P1 を 1 線分ずらして読む）
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 7, offset: 0, format: "float32x2" }] },   // p3＝次の線分の終点（P2 を 1 線分ずらして読む）
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 8, offset: 0, format: "float32x2" }] },   // [jf, dist]＝端と継ぎの旗・破線の始点までの距離
	];
	// globe は Frame 非依存＝専用レイアウト。旧 "auto" は遷移時AAのセット複製で bind group を共有できない＝明示化
	// binding1-3＝全球ハイプソ（標高R90全球窓＋気候場）。未使用時も dummy を張る（レイアウトは常に完全充足）
	const bglGlobe = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: VF, buffer: {} },
		{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
		{ binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 4, visibility: GPUShaderStage.FRAGMENT, buffer: {} },   // WorldPal（世界パレット＝terrain 側と同一バッファ）
		{ binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // far床（未使用は dummy）
		{ binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // ユーザ COG（未使用は dummy）
		{ binding: 7, visibility: GPUShaderStage.FRAGMENT, buffer: {} },                          // CogP（bbox+has）
		{ binding: 8, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 地面アトラス 近窓（球の床）
		{ binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 同・中窓
		{ binding: 10, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },  // 同・遠窓
		{ binding: 11, visibility: GPUShaderStage.FRAGMENT, buffer: {} },                         // GGndP
		{ binding: 12, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },  // 同・4 段目
		{ binding: 13, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },  // 地面の材質のランプ（setGroundMaterial・未使用は dummy）
		{ binding: 14, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },  // 地面アトラス（球の床）のサンプラ＝地形の gndSamp と同じ rasSampler（ミップ・異方性）
	] });
	const globeLayout = device.createPipelineLayout({ bindGroupLayouts: [bglGlobe] });
	// terrain group(2)＝気候場（全球ハイプソの cross-blend）。未着は dummy（DrawP p2.z=0 で不使用）
	const bglClim = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },
		{ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
		{ binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: {} },   // WorldPal（globe 側 binding(4) と同一バッファ＝同色契約）
		{ binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 地面の材質のランプ（setGroundMaterial・未使用は dummy）
	] });
	const terrLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglClim] });
	// タイル単位の地面の group(3)＝タイルごとの色と陰影の絵（rgba16float・線形）
	const bglGroundTex = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 色と陰影の絵（VS も勾配を読む）
		{ binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
		{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" } },   // 地面の色（タイルごとに焼いた絵・1×1＝まだ）
		{ binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" } },
		{ binding: 4, visibility: GPUShaderStage.VERTEX, texture: { sampleType: "unfilterable-float" } },   // 位置と高さの絵（角ごと・rgba32float）＝VS が頂点を読む
	] });
	const terrTileLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglClim, bglGroundTex] });
	const groundSamp = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
	const groundColSamp = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", maxAnisotropy: 4 });
	const groundColDummy = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
	const groundColDummyView = groundColDummy.createView();
	// 星空劇場（z<4）：Sky UBO（group0）＋星座線の色 UBO（group1）。深度無関係の背景（dsOff）
	const skyMod = mkMod(SKY_WGSL, "sky");
	const bglSky = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
	const bglSkyLine = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} }] });
	const skyLayout = device.createPipelineLayout({ bindGroupLayouts: [bglSky] });
	const skyLineLayout = device.createPipelineLayout({ bindGroupLayouts: [bglSky, bglSkyLine] });
	const STAR_BUF: GPUVertexBufferLayout[] = [{ arrayStride: 32, stepMode: "instance", attributes: [   // cel.xyz + rgba + size（GL の 8f interleave）
		{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x4" }, { shaderLocation: 2, offset: 28, format: "float32" }] }];
	// overlay（外部ベクタ）：per-scene の Frame(group0)＋DrawP(group1) を dynamic offset で切替。
	// stencil-then-cover 塗り＋境界線（線は LINE_WGSL 流用）。深度 off・stencil で巻き数塗り。
	const ovMod = mkMod(OVERLAY_WGSL, "overlay");
	const bglOvFrame = device.createBindGroupLayout({ entries: [
		{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } },
		{ binding: 1, visibility: VF, texture: { sampleType: "float" } },
		{ binding: 2, visibility: VF, sampler: { type: "filtering" } },
		{ binding: 3, visibility: VF, texture: { sampleType: "float" } },   // 遠景層（LINE/BUILDING/OVERLAY モジュールの elev() が静的参照）
		{ binding: 12, visibility: VF, texture: { sampleType: "float" } },   // 近景層（同）
		{ binding: 15, visibility: GPUShaderStage.VERTEX, texture: { sampleType: "uint", viewDimension: "2d-array" } },   // 地面のタイルの高さ（線が GPU で読む・groundAt）
		{ binding: 16, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } },   // 出ている地面のタイルの表（hash）
	] });
	const bglOvParam = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } }, ...PAT_ENTRIES] });
	const ovLayout = device.createPipelineLayout({ bindGroupLayouts: [bglOvFrame, bglOvParam] });
	const dsOvStencil: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: false, depthCompare: "always",   // fan→巻き数（FRONT+1/BACK-1）
		stencilFront: { compare: "always", failOp: "keep", depthFailOp: "keep", passOp: "increment-wrap" },
		stencilBack: { compare: "always", failOp: "keep", depthFailOp: "keep", passOp: "decrement-wrap" }, stencilWriteMask: 0xFF };
	const dsOvCover: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: false, depthCompare: "always",     // stencil≠0 を塗り→0 へ戻す
		stencilFront: { compare: "not-equal", failOp: "keep", depthFailOp: "keep", passOp: "zero" },
		stencilBack: { compare: "not-equal", failOp: "keep", depthFailOp: "keep", passOp: "zero" }, stencilWriteMask: 0xFF };
	// 周辺マスク用（overlayHi の o.mask）：stencil==0（地物の外側）を暗く塗る逆カバー＋内側stencilの後始末。
	// 「地物を塗りつぶす」でなく「周辺を暗くして地物を浮かせる」＝データ（基図・境界）が読める（本人裁定2026-08-14）。
	const dsOvMaskCover: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: false, depthCompare: "always",
		stencilFront: { compare: "equal", failOp: "keep", depthFailOp: "keep", passOp: "keep" },
		stencilBack: { compare: "equal", failOp: "keep", depthFailOp: "keep", passOp: "keep" }, stencilWriteMask: 0 };
	const dsOvZero: GPUDepthStencilState = { format: DEPTH, depthWriteEnabled: false, depthCompare: "always",
		stencilFront: { compare: "not-equal", failOp: "keep", depthFailOp: "keep", passOp: "zero" },
		stencilBack: { compare: "not-equal", failOp: "keep", depthFailOp: "keep", passOp: "zero" }, stencilWriteMask: 0xFF };
	// gintBld（moj筆ドレープ線/点）＝BUILDING_WGSL 流用・独自 origin（dynamic frame）＋DrawP(dynamic)＋mask(count0)。
	// GL_LINES/GL_POINTS → topology line-list/point-list。深度で地形/尾根に遮蔽（建物と同じ dsWrite）。
	const gbLayout = device.createPipelineLayout({ bindGroupLayouts: [bglOvFrame, bglOvParam, bglMask] });
	const GB_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },   // a_pos (dlon,dlat,hWorld)
		{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "float32" }] },      // a_shade
		{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },    // a_anchor
	];
	// ── パイプライン工場（遷移時AA）：multisample.count はパイプラインに焼き込み＝実行時切替は「セット取替」
	// でしか出来ない。セットは sampleCount 毎に遅延生成・恒久キャッシュ（1x/4x の2つが上限）。
	function buildPipes(sc: number) {
		const ms = { count: sc };
		const pipe = (mod: GPUShaderModule, bufs: GPUVertexBufferLayout[] | undefined, ds: GPUDepthStencilState, fsEntry = "fs", lay = layout, cull: GPUCullMode = "none", tgt = target) => device.createRenderPipeline({ label: lbl(),
			layout: lay,
			vertex: { module: mod, entryPoint: "vs", buffers: bufs },
			fragment: { module: mod, entryPoint: fsEntry, targets: [tgt] },
			primitive: { topology: "triangle-list", cullMode: cull },
			depthStencil: ds, multisample: ms,
		});
		return pipeSet(`main${sc}x`, LAZY, {
			fillOff: () => pipe(fillMod, FILL_BUFS, dsOff),
			fillTest: () => pipe(fillMod, FILL_BUFS, dsTest),
			lineOff: () => pipe(lineXMod, LINE_X_BUFS, dsOff),
			lineTest: () => pipe(lineXMod, LINE_X_BUFS, dsTest),
			terrain: () => pipe(terrMod, [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }], dsTerrain, "fs", terrLayout),   // group(2)=気候場（全球ハイプソ）
			// タイル単位の地面（EqualTiles の標高の RTIN・setGroundTile）＝頂点 (dlon, dlat, h)・(勾配 2, スカート)＋インスタンスごとのタイルの原点の差。モジュールは使う時に作る
			terrTile: () => pipe(terrTileMod ??= mkMod(terrTileWgsl(TERRAIN_WGSL), "terrain"), [
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },   // 塊の角 (i, j, スカート)
				{ arrayStride: 32, stepMode: "instance", attributes: [{ shaderLocation: 2, offset: 0, format: "float32x4" }, { shaderLocation: 3, offset: 16, format: "float32x4" }] },   // (タイルの原点 − 錨 2, スカートの深さ m, hBase)・(hStep, 標高の束の層, 塊の左下の角 2)
			], dsTerrain, "fs", terrTileLayout),
			terrTileSolid: () => pipe(terrTileSolidMod ??= mkMod(terrTileSolidWgsl(terrTileWgsl(TERRAIN_WGSL)), "terrain"), [   // 画素を捨てず、重ねもしない版（標高 100 m 以上のタイル）
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },   // 塊の角 (i, j, スカート)
				{ arrayStride: 32, stepMode: "instance", attributes: [{ shaderLocation: 2, offset: 0, format: "float32x4" }, { shaderLocation: 3, offset: 16, format: "float32x4" }] },   // (タイルの原点 − 錨 2, スカートの深さ m, hBase)・(hStep, 標高の束の層, 塊の左下の角 2)
			], dsTerrain, "fs", terrTileLayout, "none", { format }),
			bld: () => pipe(bldMod, [
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },   // a_pos (dlon,dlat,hWorld)
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "float32" }] },      // a_shade
				{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },    // a_anchor
			], dsWriteBld, "fs", bldLayout),   // group(2)=メッシュ被覆マスク。stencil bit7=建物マスク（gint 面ドレープの深度統合）
			bldPre: () => pipe(bldMod, [   // 半透明の建物（view.bldAlpha＜1）の奥行きだけ先に描く＝色は書かない
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "float32" }] },
				{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
			], dsWriteBld, "fs", bldLayout, "none", { format, writeMask: 0 }),
			// 建物メッシュ（LOD2 等）：頂点=重心相対 pos(f32x3)＋int8量子化法線(snorm8x4・stride4)。裏面カリングは FS（両面データ）＝cullMode none
			mesh: () => pipe(plMod, [
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },   // a_pos（重心相対 delta）
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },     // a_normal（xyz+pad・FS で normalize）
			], dsWriteBld, "fs", plLayout, "none", targetA),   // stencil bit7=建物マスク（bld と同じ）・targetA＝街明かりの窓の印（α）
			meshCull: () => pipe(plMod, [   // 同じ束で裏面をラスタライザで捨てる版（?meshcull・巻き順を揃えた束だけ＝橋梁・両面配信の区は mesh）
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
			], dsWriteBld, "fs", plLayout, MESH_CULL, targetA),
			meshLite: () => plLiteMod ? pipe(plLiteMod, [   // 動いている間だけの軽いピクセルシェーダ（?meshlitefs）＝巻き順を揃えた素の束だけ・裏面はラスタライザ（front＝meshcull=1 と同じ向き）
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
			], dsWriteBld, "fs", plLayout, "front", targetA) : (null as unknown as GPURenderPipeline),
			meshTex: () => pipe(plTexMod, [   // 模型（glb 直読み）＝メッシュ派生＋uv/頂点色＋テクスチャ group(3)
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
				{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },   // a_uv
				{ arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },    // a_col（baseColorFactor×COLOR_0）
			], dsWriteBld, "fs", plTexLayout),
			meshTexFast: () => plFastMod ? pipe(plFastMod, [   // 模型の素の束の速い道（MESH_TEX_FAST_WGSL）＝uv を結ばない・group(3) 無し（plLayout）・blend 無し（不透明だけ＝α 1 を書く）
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },    // a_col
			], dsWriteBld, "fs", plLayout, "none", targetA) : (null as unknown as GPURenderPipeline),
			meshTexFastCull: () => plFastMod ? pipe(plFastMod, [   // 同じ束で裏面をラスタライザが捨てる版（?meshfastcull・巻き順の決まった束だけ）
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },
			], dsWriteBld, "fs", plLayout, MESH_FAST_CULL, targetA) : (null as unknown as GPURenderPipeline),
			meshTexBlend: () => pipe(plTexMod, [   // 模型の半透明（alphaMode=BLEND）＝同シェーダ・深度書き込み無し（target の blend は premultiplied 既定）
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
				{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },
			], dsWriteBldNoZ, "fs", plTexLayout),
			meshSil: () => pipe(plSilMod, [   // 模型の輪郭線（Model.silhouette）＝押し出した殻・深度書き込み無し・模型の前に描く
				{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
				{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
				{ arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },
			], dsWriteBldNoZ, "fsSil", plTexLayout),
			contour: () => pipe(contMod, undefined, dsOff),
			alphaOne: () => device.createRenderPipeline({ label: lbl(), layout: "auto", vertex: { module: alphaOneMod, entryPoint: "vs" },   // 夜の色の間＝main パスの終わりに建物の画素（stencil bit7）以外の α を 1 に（窓の印だけが α<1 で残る・writeMask 0x8＝ALPHA）
				fragment: { module: alphaOneMod, entryPoint: "fs", targets: [{ format, writeMask: 0x8 }] }, primitive: { topology: "triangle-list" }, depthStencil: dsNotBld, multisample: ms }),
			globe: () => device.createRenderPipeline({ label: lbl(),
				layout: globeLayout,
				vertex: { module: globeMod, entryPoint: "vs" },
				fragment: { module: globeMod, entryPoint: "fs", targets: [target] },
				primitive: { topology: "triangle-list" },
				depthStencil: dsOff, multisample: ms,
			}),
			wdCover: () => device.createRenderPipeline({ label: lbl(),   // 海面下の陸地の cover＝landK=1 強制のハイプソ本体（globe と同一バインド・巻き数 ref のみ塗り＝球体カリング）
				layout: globeLayout,
				vertex: { module: globeMod, entryPoint: "vs" },
				fragment: { module: globeMod, entryPoint: "fsWdepr", targets: [target] },
				primitive: { topology: "triangle-list" },
				depthStencil: dsOvCover, multisample: ms,
			}),
			grat: () => device.createRenderPipeline({ label: lbl(),   // 10度レチクル（v1 geoGraticule10 移植・globe と同一バインド・出現度=G.seaC.w）
				layout: globeLayout,
				vertex: { module: globeMod, entryPoint: "vs" },
				fragment: { module: globeMod, entryPoint: "fsGrat", targets: [target] },
				primitive: { topology: "triangle-list" },
				depthStencil: dsOff, multisample: ms,
			}),
			stars: () => device.createRenderPipeline({ label: lbl(),
				layout: skyLayout, vertex: { module: skyMod, entryPoint: "vsStar", buffers: STAR_BUF },
				fragment: { module: skyMod, entryPoint: "fsStar", targets: [target] },
				primitive: { topology: "triangle-list" }, depthStencil: dsOff, multisample: ms,
			}),
			starLine: () => device.createRenderPipeline({ label: lbl(),
				layout: skyLineLayout, vertex: { module: skyMod, entryPoint: "vsLine", buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
				fragment: { module: skyMod, entryPoint: "fsLine", targets: [target] },
				primitive: { topology: "line-list" }, depthStencil: dsOff, multisample: ms,
			}),
			night: () => device.createRenderPipeline({ label: lbl(),
				layout: skyLayout, vertex: { module: skyMod, entryPoint: "vsNight" },
				fragment: { module: skyMod, entryPoint: "fsNight", targets: [target] },
				primitive: { topology: "triangle-list" }, depthStencil: dsOff, multisample: ms,
			}),
			ovStencil: () => device.createRenderPipeline({ label: lbl(),
				layout: ovLayout, vertex: { module: ovMod, entryPoint: "vsStencil", buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }] },
				fragment: { module: ovMod, entryPoint: "fsNull", targets: [{ format, writeMask: 0 }] },   // 色は書かない（stencil のみ）
				primitive: { topology: "triangle-list" }, depthStencil: dsOvStencil, multisample: ms,
			}),
			ovCover: () => device.createRenderPipeline({ label: lbl(),
				layout: ovLayout, vertex: { module: ovMod, entryPoint: "vsCover" },
				fragment: { module: ovMod, entryPoint: "fsCover", targets: [target] },
				primitive: { topology: "triangle-list" }, depthStencil: dsOvCover, multisample: ms,
			}),
			ovMaskCover: () => device.createRenderPipeline({ label: lbl(),
				layout: ovLayout, vertex: { module: ovMod, entryPoint: "vsCover" },
				fragment: { module: ovMod, entryPoint: "fsCover", targets: [target] },
				primitive: { topology: "triangle-list" }, depthStencil: dsOvMaskCover, multisample: ms,
			}),
			ovZero: () => device.createRenderPipeline({ label: lbl(),
				layout: ovLayout, vertex: { module: ovMod, entryPoint: "vsCover" },
				fragment: { module: ovMod, entryPoint: "fsNull", targets: [{ format, writeMask: 0 }] },
				primitive: { topology: "triangle-list" }, depthStencil: dsOvZero, multisample: ms,
			}),
			ovLine: () => device.createRenderPipeline({ label: lbl(),   // 境界線/N02線＝LINE_WGSL 流用（dynamic frame レイアウト）
				layout: ovLayout, vertex: { module: lineMod, entryPoint: "vs", buffers: LINE_BUFS },
				fragment: { module: lineMod, entryPoint: "fs", targets: [target] },
				primitive: { topology: "triangle-list" }, depthStencil: dsOff, multisample: ms,
			}),
			gbLine: () => device.createRenderPipeline({ label: lbl(),
				layout: gbLayout, vertex: { module: bldMod, entryPoint: "vs", buffers: GB_BUFS },
				fragment: { module: bldMod, entryPoint: "fs", targets: [target] },
				primitive: { topology: "line-list" }, depthStencil: dsWrite, multisample: ms,
			}),
			gbPoint: () => device.createRenderPipeline({ label: lbl(),
				layout: gbLayout, vertex: { module: bldMod, entryPoint: "vs", buffers: GB_BUFS },
				fragment: { module: bldMod, entryPoint: "fs", targets: [target] },
				primitive: { topology: "point-list" }, depthStencil: dsWrite, multisample: ms,
			}),
		});
	}
	const pipeSets = new Map<number, ReturnType<typeof buildPipes>>();
	// 球の床が深度を書く変種（view.globeDepth）：使う地図だけ初回に作る（起動時に全部作る束には入れない＝球のシェーダは重い）
	const globeDepthPipes = new Map<number, GPURenderPipeline>();
	const globeDepthPipe = (sc: number): GPURenderPipeline => {
		let p = globeDepthPipes.get(sc);
		if (!p) {
			p = device.createRenderPipeline({ label: "globeDepth", layout: globeLayout, vertex: { module: globeMod, entryPoint: "vs" }, fragment: { module: globeMod, entryPoint: "fsDepth", targets: [target] },
				primitive: { topology: "triangle-list" }, depthStencil: { format: DEPTH, depthWriteEnabled: true, depthCompare: "always" }, multisample: { count: sc } });
			globeDepthPipes.set(sc, p);
		}
		return p;
	};
	const pipesFor = (sc: number) => { let p = pipeSets.get(sc); if (!p) { p = buildPipes(sc); pipeSets.set(sc, p); } return p; };
	let P = pipesFor(SAMPLES);   // 品質段（既定4x）は起動時に先行コンパイル＝初回フレーム検証スコープで検札。1x は初の遷移フレームで遅延生成
	// 最初のフレームに要る本体 10 本（2026-11-06 Galaxy の lazy トレース＝初回描画で作られた main1x.* の全部）。lazy のときだけ意味がある（eager は上で全部作った）
	const LITE_KEYS = MESH_LITE_FS > 0 ? (["meshLite"] as const) : ([] as const);   // 軽いピクセルシェーダ（既定 1）＝最初の間引きで同期コンパイルの引っ掛かりを出さないよう先に作る
	const FIRST_FRAME_PIPES = ["globe", "fillOff", "lineOff", "terrain", "fillTest", "lineTest", "bld", "mesh", "meshTex", "meshTexBlend", ...LITE_KEYS] as const;
	if (LAZY && rOpts.warmPipes) {
		const tw = performance.now();
		if (rOpts.warmPipes >= 3) {   // 進行描き（2026-11-07 Galaxy）：地球と地形だけ同期で先に、残り 8 本は待たずに Async＝frame1 がコンパイル 10 本ぶんを待たない。できた層から現れる（draw は null の層を飛ばす）
			const BASE = ["globe", "terrain"] as const; for (const k of BASE) void P[k];
			// 出す順：線（いちばん目に入る・コンパイルも最長）→ 塗り → 建物 → メッシュ 3 本。同時 warmPar 本（既定 0＝全部一度に。2 本ずつは暖機の再訪で 1 組ごとの往復待ちが積もりメッシュが 2 s 遅れた）
			const ORDER = ["lineOff", "lineTest", "fillOff", "fillTest", "bld", "mesh", "meshTex", "meshTexBlend", ...LITE_KEYS] as const;
			const par = rOpts.warmPar ?? 0;
			const bg = warmPipesBg(P, device, ORDER, () => rOpts.requestDraw?.(), par);
			void bg.done.then(w => console.log(`[boot] warm pipes progressive: base ${BASE.length} sync in ${(performance.now() - tw) | 0} ms · ${w.made}/${bg.asked} async (par ${par || "all"}) done at +${w.ms | 0} ms${w.failed.length ? " failed " + w.failed.join(",") : ""}`));
		}
		else if (rOpts.warmPipes >= 2) { const w = await warmPipes(P, device, FIRST_FRAME_PIPES); console.log(`[boot] warm pipes async: ${w.made}/${w.asked} in ${w.ms | 0} ms${w.failed.length ? " failed " + w.failed.join(",") : ""}`); }
		else { for (const k of FIRST_FRAME_PIPES) void P[k]; console.log(`[boot] warm pipes sync: ${FIRST_FRAME_PIPES.length} in ${(performance.now() - tw) | 0} ms`); }
	}

	// ── 建物の影（リアルタイム shadow map・2026-09-24）。set("shadow",{on:true}) の間だけ、ここの資源・シェーダ・パイプラインを作って使う。
	// 影なしのフレームは従来と同じパイプライン・bind group・パスのまま（影響ゼロの約束）＝消したら資源を返す（パイプラインは再点灯用に保持）。
	// 流れ：太陽の正射影（shadow.js）で建物（基図の押し出し＋メッシュ）の深度を描く別パス → 受け手（地形・球の床・塗り・線・建物・メッシュ）の派生 FS が比べて暗くする。
	let shadow: { on: boolean; time?: number; darkness?: number } = { on: false };
	const sunF = new Float32Array([0, 1, 0, 1]);   // Frame.sun（#46 段 0）＝draw() が共通の時計から毎フレーム詰める（方向 xyz＋昼の度合い w）
	const envCache: { key: string; env: { sh: Float32Array; lp: Float32Array } } = { key: "", env: { sh: new Float32Array(36), lp: new Float32Array([0, 0, 0, 1]) } };   // 空の環境光（#46 段 2）＝fx.pbr off は全 0＋固定光の重み 1（PB に入るだけで読まれない）
	let sh: ShadowRes | null = null;
	const SH_N = rOpts.lowMem ? 1024 : 2048;   // 深度テクスチャの一辺（2048²×4B＝16MB／層・点けている間だけ）
	const SH_LAYERS = rOpts.lowMem ? 2 : 3;   // カスケードの段の数（層 0＝基の窓・2026-10-23）＝2048²×3＝48MB・lowMem は 1024²×2＝8MB
	const SH_PEN_K = 0.018;   // 半影の係数＝遮る物までの距離(m)あたりの幅（太陽の視直径 0.53°＝0.0093 の 2 倍＝空の光でにじむ分）
	const SH_SEARCH = 4;      // 遮る物を探す半径（その段の texel）
	const SH_FADE_R0 = 0.7;   // 縁のフェードが始まる半径（窓の半幅に対する比・#112 段 3）＝真俯瞰の画面の四隅（窓の 0.67）は薄めない
	const SH_BLD_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
		{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "float32" }] },
		{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
	];
	const SH_MESH_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
		{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
	];
	const SH_TEX_BUFS: GPUVertexBufferLayout[] = [...SH_MESH_BUFS,   // 模型の受け手（#112 段 1）＝本体 meshTex と同じ頂点（uv・頂点色）
		{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
		{ arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },
	];
	function shadowRes(): ShadowRes {
		if (sh) return sh;
		const bgl = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: VF, buffer: {} },
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth", viewDimension: "2d-array" } },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "comparison" } },
		] });
		// 深度は段の数だけの層（2026-10-23・カスケード）＝層 0 が基の窓。受け手は配列の view・落とす側は層ごとの 2d の view
		const tex = device.createTexture({ size: [SH_N, SH_N, SH_LAYERS], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
		const view = tex.createView({ dimension: "2d-array" });
		const pBuf = device.createBuffer({ size: 256, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // ShadowP＝224B（段 3 つ分の cs・cb と q）
		const L: ShadowLayer[] = [];
		for (let i = 0; i < SH_LAYERS; i++) {
			const batch = device.createBuffer({ size: PL_BATCH_SLOT * MAX_PL_BATCH, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
			L.push({
				view: tex.createView({ dimension: "2d", baseArrayLayer: i, arrayLayerCount: 1 }),
				frameB: device.createBuffer({ size: FRAME_SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
				frameT: device.createBuffer({ size: FRAME_SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),   // 地形を落とす側の Frame（#112 段 2）＝地形の窓（F.mesh）＋太陽の正射影
				frameN: device.createBuffer({ size: FRAME_SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),   // 同じく近景メッシュ（窓＝近景層・farP.z=2）
				frameF: device.createBuffer({ size: FRAME_SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),   // 同じく足元メッシュ（窓＝足元層・farP.z=3）
				batch, batchCPU: new Float32Array(PL_BATCH_SLOT / 4 * MAX_PL_BATCH),
				batchBG: device.createBindGroup({ layout: bglPlBatch, entries: [{ binding: 0, resource: { buffer: batch, offset: 0, size: PL_BATCH_SLOT } }] }),   // PB は 240B（#46 段 2＝sh[9] 込み）
				bg0: null, bg0T: null,
			});
		}
		const samp = device.createSampler({ compare: "less-equal", magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
		sh0mods ||= {
			terr: mkMod(TERRAIN_SH_WGSL, "terrainSh"), fill: mkMod(FILL_SH_WGSL, "fillSh"), line: mkMod(LINE_SH_WGSL, "lineSh"), lineX: mkMod(lineXWgsl(LINE_SH_WGSL, "LINE_SH_X"), "lineSh"),
			bld: mkMod(BUILDING_SH_WGSL, "buildingSh"), mesh: mkMod(MESH_SH_WGSL, "meshSh"), meshTex: mkMod(MESH_TEX_SH_WGSL, "meshTexSh"), globe: mkMod(GLOBE_SH_WGSL, "globeSh"),
			bldCast: mkMod(BUILDING_CAST_WGSL, "buildingCast"), meshCast: mkMod(MESH_CAST_WGSL, "meshCast"), meshTexCast: mkMod(MESH_TEX_CAST_WGSL, "meshTexCast"), terrCast: mkMod(TERRAIN_CAST_WGSL, "terrainCast"),
		};
		const lay = (a: GPUBindGroupLayout[]) => device.createPipelineLayout({ bindGroupLayouts: a });
		// 模型の受け手の group(2)＝バッチごとの PB（binding 0・dynamic offset）＋影（binding 1〜3）＝group(3) はテクスチャで埋まっている（#112 段 1）
		const bglPlSh = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } },
			{ binding: 1, visibility: VF, buffer: {} },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth", viewDimension: "2d-array" } },
			{ binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "comparison" } },
		] });
		sh = {
			bgl, tex, view, pBuf, samp, L,
			bg: device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: { buffer: pBuf } }, { binding: 1, resource: view }, { binding: 2, resource: samp }] }),
			bglPlSh, plShBG: device.createBindGroup({ layout: bglPlSh, entries: [{ binding: 0, resource: { buffer: plBatchBuf, offset: 0, size: PL_BATCH_SLOT } }, { binding: 1, resource: { buffer: pBuf } }, { binding: 2, resource: view }, { binding: 3, resource: samp }] }),   // 模型の受け手＝本体と同じ PB（plBatchBuf）＋影
			lay: { terr: lay([bgl0, bgl1, bglClim, bgl]), fill: lay([bgl0, bgl1, bgl]), bld: lay([bgl0, bgl1, bglMask, bgl]), mesh: lay([bgl0, bgl1, bglPlBatch, bgl]), meshTex: lay([bgl0, bgl1, bglPlSh, bglPlTex5]), globe: lay([bglGlobe, bgl]) },
			cast: castPipes(),
			pipes: new Map(), cpu: new Float32Array(64),
		};
		return sh;
	}
	// 落とす側（深度だけ）のパイプライン＝影（shadowRes）と解析（analysis・日影時間と可視域）が共有。初回に一度だけ作って消灯後も持つ（軽い）
	let shCast: CastPipes | null = null;
	function castPipes(): CastPipes {
		if (shCast) return shCast;
		const mods = sh0mods || (sh0mods = {
			terr: mkMod(TERRAIN_SH_WGSL, "terrainSh"), fill: mkMod(FILL_SH_WGSL, "fillSh"), line: mkMod(LINE_SH_WGSL, "lineSh"), lineX: mkMod(lineXWgsl(LINE_SH_WGSL, "LINE_SH_X"), "lineSh"),
			bld: mkMod(BUILDING_SH_WGSL, "buildingSh"), mesh: mkMod(MESH_SH_WGSL, "meshSh"), meshTex: mkMod(MESH_TEX_SH_WGSL, "meshTexSh"), globe: mkMod(GLOBE_SH_WGSL, "globeSh"),
			bldCast: mkMod(BUILDING_CAST_WGSL, "buildingCast"), meshCast: mkMod(MESH_CAST_WGSL, "meshCast"), meshTexCast: mkMod(MESH_TEX_CAST_WGSL, "meshTexCast"), terrCast: mkMod(TERRAIN_CAST_WGSL, "terrainCast"),
		});
		const dsCast: GPUDepthStencilState = { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBiasSlopeScale: 3 };
		return (shCast = pipeSet("cast", LAZY, {
			bld: () => device.createRenderPipeline({ label: lbl(), layout: bldLayout, vertex: { module: mods.bldCast, entryPoint: "vs", buffers: SH_BLD_BUFS },
				fragment: { module: mods.bldCast, entryPoint: "fs", targets: [] }, primitive: { topology: "triangle-list" }, depthStencil: dsCast }),
			mesh: () => device.createRenderPipeline({ label: lbl(), layout: plLayout, vertex: { module: mods.meshCast, entryPoint: "vs", buffers: SH_MESH_BUFS },
				primitive: { topology: "triangle-list" }, depthStencil: dsCast }),
			meshTex: () => device.createRenderPipeline({ label: lbl(), layout: plTexLayout, vertex: { module: mods.meshTexCast, entryPoint: "vs", buffers: SH_TEX_BUFS },
				fragment: { module: mods.meshTexCast, entryPoint: "fsCast", targets: [] }, primitive: { topology: "triangle-list" }, depthStencil: dsCast }),   // 模型の MASK（#112 段 4）＝α で抜く
			terr: () => device.createRenderPipeline({ label: lbl(), layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }), vertex: { module: mods.terrCast, entryPoint: "vs", buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }] },
				primitive: { topology: "triangle-list" }, depthStencil: dsCast }),   // 地形（#112 段 2）＝頂点は group(0)（Frame・標高）だけ読む
			terrNF: () => { const m = mods.terrCastNF ??= mkMod(TERRAIN_CAST_NF_WGSL, "terrainCastNF"); return device.createRenderPipeline({ label: lbl(), layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0] }), vertex: { module: m, entryPoint: "vs", buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }] },
				fragment: { module: m, entryPoint: "fsCast", targets: [] }, primitive: { topology: "triangle-list" }, depthStencil: dsCast }); },   // 地形を画面と同じ分担で（主・近景・足元の窓を discard で分ける・2026-11-10）
		}));
	}
	let sh0mods: ShadowMods | null = null;   // 派生シェーダのモジュール（初点灯で一度だけ・消灯後も再利用）
	let castRev = 0;      // 影を落とす側の中身の版（メッシュ・標高・表示区が変わるたび+1）＝同じ窓・同じ中身なら深度パスを省く
	// 影の計器（#112 段 0）＝点けた後だけ積む。passes/skipped＝深度パスを描いた／省いた回数・last＝直近に描いた窓と落とした物・active＝このフレームに窓が立ったか
	const shStat: { passes: number; skipped: number; active: boolean; last: Bag | null; cascades?: Bag[] } = { passes: 0, skipped: 0, active: false, last: null };
	function shadowFree() { if (!sh) return; sh.tex.destroy(); sh.pBuf.destroy(); for (const l of sh.L) { l.frameB.destroy(); l.frameT.destroy(); l.frameN?.destroy(); l.frameF?.destroy(); l.batch.destroy(); } sh = null; }
	function shadowPipes(sc: number): ShadowPipes {   // 受け手の派生パイプライン（sampleCount 毎・遅延）＝本体 buildPipes と同じ頂点/深度/ブレンド
		let p = sh!.pipes.get(sc); if (p) return p;
		const ms = { count: sc }, m = sh0mods!, L = sh!.lay;
		const pipe = (mod: GPUShaderModule, bufs: GPUVertexBufferLayout[], ds: GPUDepthStencilState, lay: GPUPipelineLayout, tgt = target, cull: GPUCullMode = "none") => device.createRenderPipeline({ label: lbl(), layout: lay, vertex: { module: mod, entryPoint: "vs", buffers: bufs },
			fragment: { module: mod, entryPoint: "fs", targets: [tgt] }, primitive: { topology: "triangle-list", cullMode: cull }, depthStencil: ds, multisample: ms });
		p = pipeSet(`shadow${sc}x`, LAZY, {
			fillOff: () => pipe(m.fill, FILL_BUFS, dsOff, L.fill), fillTest: () => pipe(m.fill, FILL_BUFS, dsTest, L.fill),
			lineOff: () => pipe(m.lineX, LINE_X_BUFS, dsOff, L.fill), lineTest: () => pipe(m.lineX, LINE_X_BUFS, dsTest, L.fill),
			terrain: () => pipe(m.terr, [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }], dsTerrain, L.terr),
			bld: () => pipe(m.bld, SH_BLD_BUFS, dsWriteBld, L.bld),
			mesh: () => pipe(m.mesh, SH_MESH_BUFS, dsWriteBld, L.mesh, targetA),   // 街明かりの窓の印（α）
			meshCull: () => pipe(m.mesh, SH_MESH_BUFS, dsWriteBld, L.mesh, targetA, MESH_CULL),   // 裏面をラスタライザで捨てる版（?meshcull）
			meshTex: () => pipe(m.meshTex, SH_TEX_BUFS, dsWriteBld, L.meshTex),          // 模型・3D Tiles・I3S・押し出し（#112 段 1）
			meshTexBlend: () => pipe(m.meshTex, SH_TEX_BUFS, dsWriteBldNoZ, L.meshTex),  // その半透明（BLEND）＝同じ派生・深度書き込み無し
			globe: () => device.createRenderPipeline({ label: lbl(), layout: L.globe, vertex: { module: m.globe, entryPoint: "vs" },
				fragment: { module: m.globe, entryPoint: "fs", targets: [target] }, primitive: { topology: "triangle-list" }, depthStencil: dsOff, multisample: ms }),
		});
		sh!.pipes.set(sc, p);
		return p;
	}
	function shadowBG0(L: ShadowLayer, which: "bg0" | "bg0T" | "bg0N" | "bg0F" = "bg0"): GPUBindGroup {   // 影を落とす側の group(0)＝bg0.bld と同じ素材で Frame だけ太陽の正射影（bg0＝段の frameB・bg0T＝地形の frameT）
		const v = (elev.has && elevTexView) ? elevTexView : dummyView, fv = (far.has && farTexView) ? farTexView : dummyView, cv = cogTexView || dummyView, nv = (near.has && nearTexView) ? nearTexView : dummyView;
		const c = (L as unknown as Bag)[which + "K"] as ShBG0Key | undefined;
		if (L[which] && c && c.v === v && c.fv === fv && c.cv === cv && c.nv === nv && c.ev === envView) return L[which]!;
		(L as unknown as Bag)[which + "K"] = { v, fv, cv, nv, ev: envView };
		return (L[which] = device.createBindGroup({ layout: bgl0, entries: [
			{ binding: 0, resource: { buffer: which === "bg0T" ? L.frameT : which === "bg0N" ? L.frameN! : which === "bg0F" ? L.frameF! : L.frameB, offset: 0, size: FRAME_SLOT } },
			{ binding: 1, resource: v }, { binding: 2, resource: elevSampler }, { binding: 3, resource: fv },
			{ binding: 4, resource: cv }, { binding: 5, resource: { buffer: cogBuf } },
			{ binding: 6, resource: dummyView }, { binding: 7, resource: dummyView }, { binding: 8, resource: dummyView },
			{ binding: 9, resource: { buffer: gndPBuf } }, { binding: 10, resource: rasSampler }, { binding: 11, resource: dummyView },
			{ binding: 12, resource: nv }, { binding: 13, resource: envView }, { binding: 14, resource: envSampler },
			{ binding: 15, resource: gHArrView }, { binding: 16, resource: { buffer: gHIdxBuf } },
		] }));
	}

	// ── 解析（2026-10-24）＝日影時間と可視域を、描いている物（基図の押し出し・建物メッシュ・3D Tiles・模型・地形）から GPU で測る。WebGPU 専用（GL2 は model worker の CPU 版）。
	//   日影時間＝時刻ごとに太陽の正射影で落とす側の深度を描き（影のパス encodeShadowCasters の使い回し）、測定面（地形＋planeH）の升目を同じ窓へ投げて深さを比べ、影なら 1 足す。
	//   可視域＝真上の正射影で地表（地形＋屋根）を升目に取り、視点から縁へ光線を歩く（CPU 版と同じ式・analysis.ts）。見通し線は地表だけ取って CPU 版の断面に渡す。
	//   地形は pitch のフェード無しの全高さ・遠方の平ら化無し（eye＝窓の上・fog 遠方）＝カメラに依らない。描いていない物（読んでいない区・画面の外の tileset）は測れない＝「描いている物を測る」のが約束。
	//   資源（深度 1 層・升目・読み戻し）は呼ばれた時だけ作って返す。compute のパイプラインは初回に作って持つ（軽い）。
	const AN_N = rOpts.lowMem ? 1024 : 2048;   // 解析の深度テクスチャの一辺（4MB／16MB・解析の間だけ）
	let anBusy = false;   // 解析のパスを組んでいる間＝落とす側の timestamp を打たない
	let anPipes: { count: GPUComputePipeline; surf: GPUComputePipeline; march: GPUComputePipeline; bglA: GPUBindGroupLayout; bglM: GPUBindGroupLayout } | null = null;
	function anRes() {
		if (anPipes) return anPipes;
		const C = GPUShaderStage.COMPUTE;
		const bglA = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: C, buffer: {} }, { binding: 1, visibility: C, texture: { sampleType: "depth", viewDimension: "2d" } },
			{ binding: 2, visibility: C, buffer: { type: "read-only-storage" } }, { binding: 3, visibility: C, buffer: { type: "storage" } } ] });
		const bglM = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: C, buffer: {} }, { binding: 1, visibility: C, buffer: { type: "read-only-storage" } }, { binding: 2, visibility: C, buffer: { type: "storage" } } ] });
		const mk = (code: string, label: string, bgl: GPUBindGroupLayout) => device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }), compute: { module: mkMod(code, label), entryPoint: "main" } });
		return (anPipes = { count: mk(SUN_COUNT_WGSL, "anSunCount", bglA), surf: mk(SURFACE_WGSL, "anSurface", bglA), march: mk(MARCH_WGSL, "anMarch", bglM), bglA, bglM });
	}
	type AnLayer = ShadowLayer & { tex: GPUTexture };
	function anLayer(): AnLayer {   // 落とす側の資源（影の 1 段と同じ形＝encodeShadowCasters がそのまま描ける）
		const tex = device.createTexture({ size: [AN_N, AN_N, 1], format: "depth32float", usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
		const batch = device.createBuffer({ size: PL_BATCH_SLOT * MAX_PL_BATCH, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		return { tex, view: tex.createView({ dimension: "2d" }), frameB: device.createBuffer({ size: FRAME_SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), frameT: device.createBuffer({ size: FRAME_SLOT, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }),
			batch, batchCPU: new Float32Array(PL_BATCH_SLOT / 4 * MAX_PL_BATCH), batchBG: device.createBindGroup({ layout: bglPlBatch, entries: [{ binding: 0, resource: { buffer: batch, offset: 0, size: PL_BATCH_SLOT } }] }), bg0: null, bg0T: null };
	}
	function anFree(L: AnLayer) { L.tex.destroy(); L.frameB.destroy(); L.frameT.destroy(); L.batch.destroy(); }
	// 窓 win で落とす側を 1 回描く（1 submit＝Frame と PB の uniform を次の窓が上書きしても順序が守られる）。戻り＝落とした物の数
	function anCast(L: AnLayer, win: ShadowWindow, center: number[], terrOn: boolean): CastCount {
		const st = lastSt!, mainOrigin = scenes.main.origin || [0, 0];
		const o3 = lonlatTo3D(center[0], center[1]), eye = [o3[0] * 1.001, o3[1] * 1.001, o3[2] * 1.001];   // 窓の上 6km＝地形の遠方の平ら化（距離×fog）に掛からない
		const fake = { mvp: win.mvp, invMvp: st.invMvp, eye, rays: st.rays } as CameraState;
		device.queue.writeBuffer(L.frameB, 0, packFrame(fake, mainOrigin, 10, 10, [0, 0, 0], 1, 1));
		if (terrOn) device.queue.writeBuffer(L.frameT, 0, packFrame(fake, [center[0], center[1]], 10, 10, [0, 0, 0], 1, 1, terrain!.mesh));   // 地形の錨＝窓の中心（gl と同じく main の原点は使わない）
		L.castKey = undefined;
		const enc = device.createCommandEncoder();
		anBusy = true;
		let cnt: CastCount | null = null;
		try { cnt = encodeShadowCasters(enc, win, L, { ...lastCam!, center: [center[0], center[1]] }, null, terrOn, null); } finally { anBusy = false; }
		device.queue.submit([enc.finish()]);
		return cnt || { bldTris: 0, meshBatches: 0, meshTris: 0, terrTris: 0 };
	}
	// 解析の間だけ地形を全高さに（pitch のフェード・真俯瞰の平面を外す）＝packFrame と encodeShadowCasters が読む 3 つを差し替えて戻す（同じタスクの中＝draw は挟まらない）
	function anTerrain<T>(fn: (terrOn: boolean) => T): T {
		const sv = { e: elevScaleEff, q: qMesh, g: qG }, terrOn = !!(terrain && elev.has);
		elevScaleEff = terrOn ? elev.scale : 0; qMesh = terrOn ? terrain!.mesh : null; qG = terrOn ? terrain!.G : 0;
		try { return fn(terrOn); } finally { elevScaleEff = sv.e; qMesh = sv.q; qG = sv.g; }
	}
	function anUp(center: number[]): number[] {   // 鉛直（高度を測る軸・真上の窓の向き）＝描き手の持ち上げの向き（球＝動径・楕円体＝測地法線の β 空間像）
		const o3 = lonlatTo3D(center[0], center[1]), d = ellipsoidOn() ? ellNormal3D(center[0], center[1]) : o3, l = Math.hypot(d[0], d[1], d[2]) || 1;
		return [d[0] / l, d[1] / l, d[2] / l];
	}
	function anBuf(size: number, usage: GPUFlagsConstant, data?: ArrayBufferView | null): GPUBuffer {
		const b = device.createBuffer({ size: Math.max(16, Math.ceil(size / 16) * 16), usage });
		if (data) device.queue.writeBuffer(b, 0, data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
		return b;
	}
	async function anRead(bufs: GPUBuffer[]): Promise<ArrayBuffer[]> {   // 読み戻し（submit→別タスクで mapAsync＝WebKit の轍の予防・readback と同じ）
		const enc = device.createCommandEncoder(), st = bufs.map(b => { const s = device.createBuffer({ size: b.size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }); enc.copyBufferToBuffer(b, 0, s, 0, b.size); return s; });
		device.queue.submit([enc.finish()]);
		await new Promise(res => setTimeout(res, 0));
		await Promise.all(st.map(s => s.mapAsync(GPUMapMode.READ)));
		const out = st.map(s => s.getMappedRange().slice(0));
		for (const s of st) { s.unmap(); s.destroy(); }
		return out;
	}
	const anU = new Float32Array(24);
	function anUni(win: ShadowWindow, anchor: number[], q: number[]): Float32Array {   // compute の uniform＝(mvp, clipT＝mvp·錨（f64）, q)
		anU.set(win.mvp, 0);
		const cT = mat.transform(win.mvp, [anchor[0], anchor[1], anchor[2], 1]);
		anU[16] = cT[0]; anU[17] = cT[1]; anU[18] = cT[2]; anU[19] = cT[3];
		anU[20] = q[0]; anU[21] = q[1]; anU[22] = q[2]; anU[23] = q[3];
		return anU;
	}
	const anCenter = (bbox: readonly number[]) => [(bbox[0] + bbox[2]) / 2, (bbox[1] + bbox[3]) / 2];
	const anRange = (g: ArrayLike<number> | null, k: number) => { let a = 0, b = 0; if (g) for (let i = 0; i < g.length; i++) { const v = g[i] || 0; if (v < a) a = v; if (v > b) b = v; } return [a * k, b * k]; };
	const analysis: RendererAnalysis = {
		async sunHours({ bbox, W, H, ground, planeH, suns }) {
			if (!lastSt) throw new Error("analysis: draw first");
			if (frame) flush();
			const n = W * H, center = anCenter(bbox), anchor = lonlatTo3D(center[0], center[1]), up = anUp(center), A = anRes(), L = anLayer();
			const exag = elev.has ? (elev.exag || 1) : 1;
			const pos = anBuf(n * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, cellPositions(bbox, W, H, ground, elev.has ? elev.scale : 0, planeH, anchor));
			const cnt = anBuf(n * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST), ub = anBuf(96, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
			const bg = device.createBindGroup({ layout: A.bglA, entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: L.view }, { binding: 2, resource: { buffer: pos } }, { binding: 3, resource: { buffer: cnt } }] });
			const [g0, g1] = anRange(ground, elev.has ? exag : 0), pts = bboxPoints(bbox, g0 + planeH, g1 + planeH);
			let used = 0, tris = 0, texelM = 0;
			anTerrain(terrOn => {
				for (const sun of suns) {
					const win = shadowWindowFit(sun, pts, AN_N, SH_CAST_HMAX_M, up);
					if (!win) continue;
					const c = anCast(L, win, center, terrOn);
					tris = c.bldTris + c.meshTris + c.terrTris; texelM = win.texelM; used++;
					device.queue.writeBuffer(ub, 0, anUni(win, anchor, [shadowBias(win), n, 0, 0]));
					const enc = device.createCommandEncoder(), cp = enc.beginComputePass();
					cp.setPipeline(A.count); cp.setBindGroup(0, bg); cp.dispatchWorkgroups(Math.ceil(n / 64)); cp.end();
					device.queue.submit([enc.finish()]);
				}
			});
			const [raw] = await anRead([cnt]);
			pos.destroy(); cnt.destroy(); ub.destroy(); anFree(L);
			return { cnt: new Uint32Array(raw, 0, n), used, tris, texelM, exag };
		},
		async surface(o) { const r = await anSurf(o, null); return { S: r.S, tris: r.tris }; },
		async viewshed(o) { const r = await anSurf(o, o); return { vis: r.vis!, S: r.S, tris: r.tris }; },
	};
	// 地表（真上の窓の深度→升目の高さ）＋（march を渡せば）光線歩き。読み戻しは 1 回
	async function anSurf({ bbox, N, ground }: { bbox: readonly number[]; N: number; ground: ArrayLike<number> | null }, march: { ox: number; oy: number; rCells: number; cellX: number; cellY: number; dropK: number; eyeH: number; targetH: number } | null) {
		if (!lastSt) throw new Error("analysis: draw first");
		if (frame) flush();
		const n = N * N, center = anCenter(bbox), anchor = lonlatTo3D(center[0], center[1]), up = anUp(center), A = anRes(), L = anLayer();
		const exag = elev.has ? (elev.exag || 1) : 1;
		const pos = anBuf(n * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, cellPositions(bbox, N, N, elev.has ? ground : null, 0, 0, anchor));   // 海抜 0 の点・w＝地形の高さ（本当の m・地形が無ければ 0）
		const S = anBuf(n * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC), ub = anBuf(96, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
		const bg = device.createBindGroup({ layout: A.bglA, entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: L.view }, { binding: 2, resource: { buffer: pos } }, { binding: 3, resource: { buffer: S } }] });
		const [g0, g1] = anRange(ground, elev.has ? exag : 0);
		const win = shadowWindowFit(up, bboxPoints(bbox, Math.min(0, g0), Math.max(0, g1)), AN_N, SH_CAST_HMAX_M, up)!;   // 真上＝高度 90°
		const c = anTerrain(terrOn => anCast(L, win, center, terrOn)), tris = c.bldTris + c.meshTris + c.terrTris;
		device.queue.writeBuffer(ub, 0, anUni(win, anchor, [win.zRangeM, n, 1 / exag, 0]));
		const enc = device.createCommandEncoder(), cp = enc.beginComputePass();
		cp.setPipeline(A.surf); cp.setBindGroup(0, bg); cp.dispatchWorkgroups(Math.ceil(n / 64)); cp.end();
		let vis: GPUBuffer | null = null, um: GPUBuffer | null = null;
		if (march) {
			vis = anBuf(n * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
			um = anBuf(48, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, new Float32Array([N, march.ox, march.oy, march.rCells, march.cellX, march.cellY, march.dropK, march.eyeH, march.targetH, 0, 0, 0]));
			const bgM = device.createBindGroup({ layout: A.bglM, entries: [{ binding: 0, resource: { buffer: um } }, { binding: 1, resource: { buffer: S } }, { binding: 2, resource: { buffer: vis } }] });
			const cm = enc.beginComputePass();
			cm.setPipeline(A.march); cm.setBindGroup(0, bgM); cm.dispatchWorkgroups(Math.ceil(4 * N / 64)); cm.end();
		}
		device.queue.submit([enc.finish()]);
		const raw = await anRead(vis ? [S, vis] : [S]);
		pos.destroy(); S.destroy(); ub.destroy(); vis?.destroy(); um?.destroy(); anFree(L);
		return { S: new Float32Array(raw[0], 0, n), vis: vis ? new Uint32Array(raw[1], 0, n) : null, tris };
	}

	// ── 断面とクリッピング平面（#111 段 0〜2・2026-09-29）。set("clip",{on, vertical?, horizontal?, box?, planes?, param?, cap?, edge?}) の間だけ、ここの資源・派生シェーダ・パイプラインを作って使う。
	// 切らないフレームは従来と同じパイプライン・bind group のまま（影と同じ約束）＝消したら資源を返す（モジュールは再点灯用に保持）。
	// 切る物＝地形（近・遠）・球の床（海を含む）・基図と利用者の層の塗りと線・基図の押し出し建物・建物メッシュ・模型（3D Tiles・I3S・押し出し）。
	// 面の記述は clip.js（毎フレーム面を作り直す＝楕円体の切替にも追従・高々 6 枚）。K は原点ごと＝束縛も原点ごと（CLIP_SLOTS：main＝地形/建物/床/メッシュ/模型・base・user）。
	// 段 2：地形の蓋（面ごとの板＝地面の中だけ塗る）・建物の疑似の蓋（閉じた建物の裏面を蓋の色）・縁の帯・影と重ねる（受け手は影＋面の派生・深度パスも面で切る）
	// 段 4＝対象ごとの面：スロット＝対象（terrain＝地形・床・蓋／buildings＝基図の押し出し・建物メッシュ／models＝模型・3D Tiles・I3S・押し出し）＋塗りと線の原点（main/base/user＝vector の面）
	const CLIP_SLOTS = ["terrain", "buildings", "models", "main", "base", "user", "globe"], CLIP_SLOT_B = 1280;   // globe＝球の床（地形の面を mainOrigin の K で・2026-10-28）   // uniform のオフセット境界（ClipP＝1216B＝面 160B＋多角形 1056B・256 の倍数）
	const CS: Record<string, number> = Object.fromEntries(CLIP_SLOTS.map((k, i) => [k, i]));
	const CAP_SLOT_B = 512;   // 地形の蓋の CapP（320B）＝近窓・遠窓の 2 スロット
	let clip: ClipNorm | null = null;   // 正規化した切り方（clip.js normClip＝{ groups, style }）・null＝切らない
	let cl: ClipRes | null = null, cl0mods: ClipMods | null = null, clipFrame: GintClipInfo | null = null, clipS = SAMPLES;   // clipS＝このフレームの MSAA 段（オーバーレイの派生パイプライン）
	function clipRes(): ClipRes {
		if (cl) return cl;
		const bgl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
		const buf = device.createBuffer({ size: CLIP_SLOT_B * CLIP_SLOTS.length, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const capBuf = device.createBuffer({ size: CAP_SLOT_B * 2, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		cl0mods ??= {
			terr: mkMod(TERRAIN_CLIP_WGSL, "terrainClip"), mesh: mkMod(MESH_CLIP_WGSL, "meshClip"), meshTex: mkMod(MESH_TEX_CLIP_WGSL, "meshTexClip"),
			fill: mkMod(FILL_CLIP_WGSL, "fillClip"), line: mkMod(LINE_CLIP_WGSL, "lineClip"), lineX: mkMod(lineXWgsl(LINE_CLIP_WGSL, "LINE_CLIP_X"), "lineClip"), bld: mkMod(BUILDING_CLIP_WGSL, "buildingClip"), globe: mkMod(GLOBE_CLIP_WGSL, "globeClip"),
			cap: mkMod(CLIP_CAP_WGSL, "clipCap"),
		};
		// 模型の group(2)＝バッチごとの PB（binding 0・dynamic offset）＋面（binding 1＝main）＝group(3) はテクスチャで埋まっている（影と同じ置き方）
		const bglPlCl = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } }, { binding: 1, visibility: VF, buffer: {} }] });
		// 影と重ねる：影（uniform・深度・比較サンプラ）の後ろに面（binding 3）／模型は PB＋影＋面（binding 4）
		const bglShCl = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth", viewDimension: "2d-array" } },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "comparison" } }, { binding: 3, visibility: VF, buffer: {} }] });
		const bglPlShCl = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } }, { binding: 1, visibility: VF, buffer: {} },
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth", viewDimension: "2d-array" } }, { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "comparison" } },
			{ binding: 4, visibility: VF, buffer: {} }] });
		const bglCap = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: VF, buffer: {} }] });
		const lay = (a: GPUBindGroupLayout[]) => device.createPipelineLayout({ bindGroupLayouts: a });
		const slotRes = (i: number) => ({ buffer: buf, offset: i * CLIP_SLOT_B, size: CLIP_F32 * 4 });
		// オーバーレイ（段 3）＝原点ごとの K を dynamic offset で（MAX_OV スロット）
		const bglClDyn = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: { hasDynamicOffset: true } }] });
		const ovBuf = device.createBuffer({ size: CLIP_SLOT_B * MAX_OV, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		cl = { bgl, buf, capBuf, bglShCl, bglPlShCl, bglPlCl, slotRes, ovBuf, ovCPU: new Float32Array(CLIP_SLOT_B / 4 * MAX_OV), pipesOv: new Map(),
			ovBG: device.createBindGroup({ layout: bglClDyn, entries: [{ binding: 0, resource: { buffer: ovBuf, offset: 0, size: CLIP_F32 * 4 } }] }),
			layOv: lay([bglOvFrame, bglOvParam, bglClDyn]),
			bg: Object.fromEntries(CLIP_SLOTS.map((k, i) => [k, device.createBindGroup({ layout: bgl, entries: [{ binding: 0, resource: slotRes(i) }] })])),
			plBG: device.createBindGroup({ layout: bglPlCl, entries: [{ binding: 0, resource: { buffer: plBatchBuf, offset: 0, size: PL_BATCH_SLOT } }, { binding: 1, resource: slotRes(CS.models) }] }),
			capBG: [0, 1].map(k => device.createBindGroup({ layout: bglCap, entries: [{ binding: 0, resource: slotRes(CS.terrain) }, { binding: 1, resource: { buffer: capBuf, offset: k * CAP_SLOT_B, size: 320 } }] })),
			lay: { terr: lay([bgl0, bgl1, bglClim, bgl]), mesh: lay([bgl0, bgl1, bglPlBatch, bgl]), meshTex: lay([bgl0, bgl1, bglPlCl, bglPlTex5]),
				fill: lay([bgl0, bgl1, bgl]), bld: lay([bgl0, bgl1, bglMask, bgl]), globe: lay([bglGlobe, bgl]), cap: lay([bgl0, bglCap]) },
			laySh: { terr: lay([bgl0, bgl1, bglClim, bglShCl]), mesh: lay([bgl0, bgl1, bglPlBatch, bglShCl]), meshTex: lay([bgl0, bgl1, bglPlShCl, bglPlTex5]),
				fill: lay([bgl0, bgl1, bglShCl]), bld: lay([bgl0, bgl1, bglMask, bglShCl]), globe: lay([bglGlobe, bglShCl]) },
			layCast: { terr: lay([bgl0, bgl]), bld: lay([bgl0, bgl1, bglMask, bgl]), mesh: lay([bgl0, bgl1, bglPlBatch, bgl]), meshTex: lay([bgl0, bgl1, bglPlCl, bglPlTex5]) },
			pipes: new Map(), pipesSh: new Map(), cast: null, shx: null,
			cpu: new Float32Array(CLIP_SLOT_B / 4 * CLIP_SLOTS.length), capCPU: new Float32Array(CAP_SLOT_B / 4 * 2) };
		return cl;
	}
	function clipFree() { if (!cl) return; cl.buf.destroy(); cl.capBuf.destroy(); cl.ovBuf.destroy(); cl = null; }
	function clipOvPipes(sc: number): ClipOvPipes {   // オーバーレイの覆う（塗り・周辺マスク）と線＝切る派生（段 3）
		let p = cl!.pipesOv.get(sc); if (p) return p;
		const ms = { count: sc }, m = (cl0mods!.ov ??= mkMod(OVERLAY_CLIP_WGSL, "overlayClip"));
		const cover = (ds: GPUDepthStencilState) => device.createRenderPipeline({ label: lbl(), layout: cl!.layOv, vertex: { module: m, entryPoint: "vsCover" },
			fragment: { module: m, entryPoint: "fsCover", targets: [target] }, primitive: { topology: "triangle-list" }, depthStencil: ds, multisample: ms });
		p = pipeSet(`clipOv${sc}x`, LAZY, { ovCover: () => cover(dsOvCover), ovMaskCover: () => cover(dsOvMaskCover),
			ovLine: () => device.createRenderPipeline({ label: lbl(), layout: cl!.layOv, vertex: { module: cl0mods!.line, entryPoint: "vs", buffers: LINE_BUFS },
				fragment: { module: cl0mods!.line, entryPoint: "fs", targets: [target] }, primitive: { topology: "triangle-list" }, depthStencil: dsOff, multisample: ms }) });
		cl!.pipesOv.set(sc, p);
		return p;
	}
	// 派生パイプライン（sampleCount 毎・遅延）＝本体 buildPipes と同じ頂点・深度・ブレンド。mods＝切るだけ／影＋面・L＝その束縛
	function clipPipeSet(sc: number, m: ClipModsBase, L: ClipLayouts, name: string): ClipPipeSet {
		const ms = { count: sc };
		const pipe = (mod: GPUShaderModule, bufs: GPUVertexBufferLayout[], ds: GPUDepthStencilState, lay: GPUPipelineLayout, tgt = target, cull: GPUCullMode = "none") => device.createRenderPipeline({ label: lbl(), layout: lay, vertex: { module: mod, entryPoint: "vs", buffers: bufs },
			fragment: { module: mod, entryPoint: "fs", targets: [tgt] }, primitive: { topology: "triangle-list", cullMode: cull }, depthStencil: ds, multisample: ms });
		return pipeSet(`${name}${sc}x`, LAZY, {
			terrain: () => pipe(m.terr, [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }], dsTerrain, L.terr),
			mesh: () => pipe(m.mesh, SH_MESH_BUFS, dsWriteBld, L.mesh, targetA),   // 街明かりの窓の印（α）
			meshCull: () => pipe(m.mesh, SH_MESH_BUFS, dsWriteBld, L.mesh, targetA, MESH_CULL),   // 裏面をラスタライザで捨てる版（?meshcull）
			meshTex: () => pipe(m.meshTex, SH_TEX_BUFS, dsWriteBld, L.meshTex),
			meshTexBlend: () => pipe(m.meshTex, SH_TEX_BUFS, dsWriteBldNoZ, L.meshTex),
			fillOff: () => pipe(m.fill, FILL_BUFS, dsOff, L.fill), fillTest: () => pipe(m.fill, FILL_BUFS, dsTest, L.fill),
			lineOff: () => pipe(m.lineX, LINE_X_BUFS, dsOff, L.fill), lineTest: () => pipe(m.lineX, LINE_X_BUFS, dsTest, L.fill),
			bld: () => pipe(m.bld, SH_BLD_BUFS, dsWriteBld, L.bld),
			globe: () => device.createRenderPipeline({ label: lbl(), layout: L.globe, vertex: { module: m.globe, entryPoint: "vs" },
				fragment: { module: m.globe, entryPoint: "fs", targets: [target] }, primitive: { topology: "triangle-list" }, depthStencil: dsOff, multisample: ms }),
			cap: () => m.cap ? device.createRenderPipeline({ label: lbl(), layout: L.cap!, vertex: { module: m.cap, entryPoint: "vs" },   // 地形の蓋＝深度は画素で書く（frag_depth）
				fragment: { module: m.cap, entryPoint: "fs", targets: [target] }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: dsWrite, multisample: ms }) : null,
		});
	}
	function clipPipes(sc: number) { let p = cl!.pipes.get(sc); if (!p) { p = clipPipeSet(sc, cl0mods!, cl!.lay, "clip"); cl!.pipes.set(sc, p); } return p; }
	function clipShPipes(sc: number) {   // 影と重ねる受け手（影の束縛の後ろに面）
		let p = cl!.pipesSh.get(sc); if (p) return p;
		cl0mods!.sh ??= { terr: mkMod(TERRAIN_SH_CLIP_WGSL, "terrainShClip"), mesh: mkMod(MESH_SH_CLIP_WGSL, "meshShClip"), meshTex: mkMod(MESH_TEX_SH_CLIP_WGSL, "meshTexShClip"),
			fill: mkMod(FILL_SH_CLIP_WGSL, "fillShClip"), line: mkMod(LINE_SH_CLIP_WGSL, "lineShClip"), lineX: mkMod(lineXWgsl(LINE_SH_CLIP_WGSL, "LINE_SH_CLIP_X"), "lineShClip"), bld: mkMod(BUILDING_SH_CLIP_WGSL, "buildingShClip"), globe: mkMod(GLOBE_SH_CLIP_WGSL, "globeShClip") };
		p = clipPipeSet(sc, cl0mods!.sh, cl!.laySh, "clipSh");
		cl!.pipesSh.set(sc, p);
		return p;
	}
	function clipShBG(): ClipShX {   // 影と重ねる束縛（影の資源が作り直されたら作り直す）
		if (cl!.shx && cl!.shx.sh === sh) return cl!.shx;
		const shE: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer: sh!.pBuf } }, { binding: 1, resource: sh!.view }, { binding: 2, resource: sh!.samp }];
		cl!.shx = { sh,
			bg: Object.fromEntries(CLIP_SLOTS.map((k, i) => [k, device.createBindGroup({ layout: cl!.bglShCl, entries: [...shE, { binding: 3, resource: cl!.slotRes(i) }] })])),
			plBG: device.createBindGroup({ layout: cl!.bglPlShCl, entries: [{ binding: 0, resource: { buffer: plBatchBuf, offset: 0, size: PL_BATCH_SLOT } },
				{ binding: 1, resource: { buffer: sh!.pBuf } }, { binding: 2, resource: sh!.view }, { binding: 3, resource: sh!.samp }, { binding: 4, resource: cl!.slotRes(CS.models) }] }),
			castPlBG: sh!.L.map(l => device.createBindGroup({ layout: cl!.bglPlCl, entries: [{ binding: 0, resource: { buffer: l.batch, offset: 0, size: PL_BATCH_SLOT } }, { binding: 1, resource: cl!.slotRes(CS.models) }] })),   // 段ごと
		};
		return cl!.shx;
	}
	function clipCastPipes(): CastPipes {   // 影の深度パスを切った形で（落とす側・深度だけ）
		if (cl!.cast) return cl!.cast;
		const m = cl0mods!.cast ??= { terr: mkMod(TERRAIN_CAST_CLIP_WGSL, "terrainCastClip"), mesh: mkMod(MESH_CAST_CLIP_WGSL, "meshCastClip"),
			meshTex: mkMod(MESH_TEX_CAST_CLIP_WGSL, "meshTexCastClip"), bld: mkMod(BUILDING_CAST_CLIP_WGSL, "buildingCastClip") };
		const L = cl!.layCast, dsCast: GPUDepthStencilState = { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBiasSlopeScale: 3 };
		const pipe = (mod: GPUShaderModule, bufs: GPUVertexBufferLayout[], fs: string, lay: GPUPipelineLayout) => device.createRenderPipeline({ label: lbl(), layout: lay, vertex: { module: mod, entryPoint: "vs", buffers: bufs },
			fragment: { module: mod, entryPoint: fs, targets: [] }, primitive: { topology: "triangle-list" }, depthStencil: dsCast });
		cl!.cast = pipeSet("clipCast", LAZY, {
			terr: () => pipe(m.terr, [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }], "fsClip", L.terr),
			bld: () => pipe(m.bld, SH_BLD_BUFS, "fs", L.bld),
			mesh: () => pipe(m.mesh, SH_MESH_BUFS, "fsClip", L.mesh),
			meshTex: () => pipe(m.meshTex, SH_TEX_BUFS, "fsCast", L.meshTex),
		});
		return cl!.cast;
	}
	// 地形の蓋の CapP（面ごとの四角＝カメラの注視点を面へ下ろした点を中心に、窓の対角ほどの大きさ）。win＝その回の窓 [W,S,spanLng,spanLat]・far＝遠窓の回
	function packCap(k: number, planes: ClipPlane[], O: number[], origin: number[], win: ArrayLike<number>, center: ArrayLike<number>, far: boolean) {
		const u = cl!.capCPU, o = k * CAP_SLOT_B / 4, N = terrain!.G - 1;
		u.fill(0, o, o + 80);
		u[o] = (origin[0] - win[0]) / win[2] * N; u[o + 1] = (origin[1] - win[1]) / win[3] * N; u[o + 2] = N / win[2]; u[o + 3] = N / win[3];
		u[o + 4] = N; u[o + 5] = far ? 1 : 0;
		packCapQuads(u, o + 8, planes, O, win, center);   // 面ごとの四角＝GL2 の drawCaps と同じ詰め（drawshared.ts）
	}

	// UBO：Frame 4スロット / DrawP N_ROLESスロット / globe 専用 / mesh per-batch（dynamic offset）
	const frameBuf = device.createBuffer({ size: FRAME_SLOT * 9, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // 5スロット目=terrainFar（遠景メッシュパス）・6 スロット目=user（段 8⑤）
	const paramBuf = device.createBuffer({ size: PARAM_SLOT * N_ROLES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const globeBuf = device.createBuffer({ size: 448 + 64 + 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // rayF/rayX/rayY/eyeC（旧 mat4 の枠・#65）+land+atmo+elevBounds+whP+seaC+farBounds+farP+misc(globeAlpha)+sun+anc/anc2/eyeO+atmP（#46 段 1）+cogOff/gndOff0-3/elevOff（#65）＝368B
	const worldPalBuf = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // WorldPal（10×vec4f・globe/terrain 両パイプラインで共有＝knob 変化時のみ書込）
	let globeBG: GPUBindGroup = null!;   // rebuildBG0()（初期化の内）が作る   // rebuildGlobeBG() が生成（elev/clim テクスチャ差し替えで作り直し。明示レイアウト＝1x/4x 両セット互換）
	// 塗りの模様（S-P1-4/5）の束縛の既定＝1×1 の透明な絵（模様を使わない塗りも group(1) の binding 1/2 を満たす）・サンプラは repeat・linear（GL2 と同じ）
	const patDummy = device.createTexture({ size: [1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
	const patDummyView = patDummy.createView();
	const patSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "repeat", addressModeV: "repeat" });
	const patEntries = (view: GPUTextureView): GPUBindGroupEntry[] => [{ binding: 1, resource: view }, { binding: 2, resource: patSampler }];
	const paramBG: GPUBindGroup[] = [];   // 役割別（静的オフセット＝dynamic offset 不要）
	for (let r = 0; r < N_ROLES; r++) paramBG.push(device.createBindGroup({
		layout: bgl1, entries: [{ binding: 0, resource: { buffer: paramBuf, offset: r * PARAM_SLOT, size: DRAWP_B } }, ...patEntries(patDummyView)],
	}));
	// 層の画面効果（S-P1-1 端と継ぎ・S-P1-3 破線・S-P1-4/5 translate/ぼかし/模様・2026-10-22 WebGPU 版）＝GL2 は層ごとに uniform を打ち直す。
	// WebGPU は役割の DrawP（p0〜p2）を写した上に tr/lx/dashP/dashI0/dashI1/patP を足した 1 スロット（256B）を lxBuf に置き、同じ中身の層は同じスロットを使う
	//（鍵＝役割＋層の値。カメラ依存の値はフレーム毎に変わる＝鍵表はフレームの頭で空に）。bind group はスロット×模様の名で持ち越す。足りない時はこのフレームだけ役割の DrawP で描き次フレームで倍に
	const LX_F32 = PARAM_SLOT / 4;
	let lxBuf: GPUBuffer = device.createBuffer({ size: PARAM_SLOT * 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), lxCap = 64, lxCPU = new Float32Array(LX_F32 * 64);
	const lxKey = new Map<string, number>(); let lxN = 0, lxOver = false;
	const lxBG = new Map<string, GPUBindGroup>();
	const lxCam = { zoom: 0, bearing: 0, dpr: 1, cosLat: 1, camDist: 0 };
	let lxMz = NaN, lxWg = NaN;   // lxWg＝線幅の z 1 つあたりの倍率の log2（NaN＝その場所の z で太さを変えない）   // 今描く線の層の出し入れの minzoom（エンジンの z・PaintZoom.mz・NaN＝使わない）＝lxPz が lzF に置く
	function lxFrame(cam: CameraPose) {
		lxKey.clear(); lxN = 0;
		lxCam.zoom = cam.zoom || 0; lxCam.bearing = cam.bearing || 0; lxCam.dpr = cam.dpr || 1; lxCam.cosLat = Math.cos((cam.center?.[1] || 0) * Math.PI / 180);
		if (lxOver) {   // 前のフレームで溢れた＝倍に（bind group は作り直し）
			lxOver = false; lxBuf.destroy(); lxBG.clear(); lxCap *= 2;
			lxBuf = device.createBuffer({ size: PARAM_SLOT * lxCap, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }); lxCPU = new Float32Array(LX_F32 * lxCap);
		}
	}
	// スロットを引く（無ければ fill(o) に o＝f32 の先頭を渡して埋め・書く）。null＝溢れ。pat＝模様の名（bind group の鍵・無ければ ""）
	function lxSlot(role: number, key: string, pat: string, patView: GPUTextureView, fill: (o: number) => void): GPUBindGroup | null {
		const k = role + "|" + key;
		let slot = lxKey.get(k);
		if (slot === undefined) {
			if (lxN >= lxCap) { lxOver = true; return null; }
			slot = lxN++; lxKey.set(k, slot);
			const o = slot * LX_F32;
			lxCPU.fill(0, o, o + LX_F32);
			lxCPU.set(paramF32.subarray(role * LX_F32, role * LX_F32 + 12), o);   // 役割の p0〜p2（濃さ・接地リフト・色）をそのまま
			fill(o + 12);
			device.queue.writeBuffer(lxBuf, slot * PARAM_SLOT, lxCPU.buffer, slot * PARAM_SLOT, PARAM_SLOT);
		}
		const bk = slot + "|" + pat;
		let bg = lxBG.get(bk);
		if (!bg) { bg = device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: lxBuf, offset: slot * PARAM_SLOT, size: DRAWP_B } }, ...patEntries(patView)] }); lxBG.set(bk, bg); }
		return bg;
	}
	// translate（fx[0..1]＝CSS px・fx[2]＝anchor viewport なら方位だけ回す）→ tr＝（東 px・南 px・今の z の 1px の経度・0）。ぼかし（fx[3]・fx[4]＝px の種類）→ lx.x/.y（gl/renderer.ts setFx と同式）
	function lxFx(o: number, fx: number[] | null, blur: boolean) {
		const f = lxCPU;
		if (fx && (fx[0] || fx[1])) {
			const b = fx[2] ? lxCam.bearing : 0, c = Math.cos(b), s = Math.sin(b);
			f[o] = fx[0] * c - fx[1] * s; f[o + 1] = fx[0] * s + fx[1] * c; f[o + 2] = 360 / (256 * 2 ** lxCam.zoom); f[o + 3] = 0;
		}
		if (blur && fx) { f[o + 4] = fx[4] ? fx[3] : fx[3] * lxCam.dpr; f[o + 5] = fx[4]; }
	}
	// 鍵：fill＝fx（translate）と模様の名、line＝cj・破線の並び・fx。null＝効果が無い（役割の DrawP をそのまま＝従来の道）
	const NO_LX = !!rOpts.noLx;   // ?nolx=1＝効果を全部切る（鍵は常に null＝役割の DrawP）
	const fillLxk = (fx: number[] | null | undefined, pat: string | null | undefined): string | null => !NO_LX && ((fx && (fx[0] || fx[1])) || pat) ? `f|${fx ? fx.join(",") : ""}|${pat || ""}` : null;
	const lineLxk = (cj: number, dash: readonly number[] | null | undefined, fx: number[] | null | undefined, lt: LineTex | null | undefined): string | null =>
		!NO_LX && (cj || dash || (fx && (fx[0] || fx[1] || fx[3])) || lt) ? `l|${cj}|${dash ? dash.join(",") : ""}|${fx ? fx.join(",") : ""}|${lt ? lt.key : ""}` : null;
	// fill-pattern（S-P1-4/5）：記号帳の写し（render worker が注記層と同じ labelImage を回す）＝名前 → 画像（テクスチャは初めて描く時に作る）。
	// 模様の px＝floor(外来の z) の世界（MapLibre の tileZoom と同じ段）のメルカトルの px・位相はシーン原点で f64 に畳む（gl/renderer.ts setPat と同式）
	const pats = new Map<string, { bm: ImageBitmap; pr: number; view: GPUTextureView | null; tex: GPUTexture | null }>();
	function setPatImage(d: { name: string; bitmap: ImageBitmap | null; pixelRatio?: number } | null): void {
		if (!d?.name) return;
		const old = pats.get(d.name); if (old?.tex) old.tex.destroy();
		for (const k of [...lxBG.keys()]) if (k.endsWith("|" + d.name)) lxBG.delete(k);   // この模様を掴んでいた束縛は捨てる
		if (d.bitmap) pats.set(d.name, { bm: d.bitmap, pr: d.pixelRatio || 1, view: null, tex: null }); else pats.delete(d.name);
	}
	// 塗りの bind group。null＝模様の画像がまだ無い（描かない＝MapLibre も画像が届くまで描かない）。溢れた時は役割の DrawP（効果なし）で描く
	// 模様の画像のテクスチャ（初めて使う時に作る）。null＝画像がまだ無い・閉じた画像（差し替えの最中）＝次の labelImage を待つ
	function patOf(pat: string): NonNullable<ReturnType<typeof pats.get>> | null {
		const p = pats.get(pat); if (!p) return null;
		if (!p.view) {
			try {
				p.tex = device.createTexture({ size: [p.bm.width, p.bm.height], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
				device.queue.copyExternalImageToTexture({ source: p.bm }, { texture: p.tex }, [p.bm.width, p.bm.height]);
				p.view = p.tex.createView();
			} catch { p.tex?.destroy(); pats.delete(pat); return null; }
		}
		return p;
	}
	// ズーム連続（V-Ph3＝S-P1-2・paintzoom.ts・gl/renderer.ts setPz と同式）：地物に依らない色・線幅・ずらしは今の z で評価して頂点の値に差し替える（DrawP の pz/pzC/pzO）。
	// 層の値は z が変わった時だけ評価し直す（pzMemo）。破線の尺の線幅は floor(外来の z) の値（MapLibre の floorwidth＝dashDz の段）。
	// setPaintProperty の速い道（main の pzOver）：基図の層の添字 → 差し替えの式＝作ったタイルの pz より先に読む（作り直さずに今の値）
	const pzMemo = new WeakMap<PaintZoom, PzV>();
	let pzOver = new Map<number, PaintZoom>();
	const pzEval = (pz: PaintZoom): PzV => evalPaintZoomMemo(pzMemo, pz, lxCam.zoom, view.dashDz ?? 1);   // paintzoom.ts（gl の setPz と同じ memo）
	// 線幅の z の傾きを測る（その場所の z の線幅・2026-12-16）。memo は今の z の 1 枠だけ＝ここは控えずに評価する（層ごと 1 回・軽い）
	const pzEval1 = (pz: PaintZoom, z: number): number | null => { const v = evalPaintZoom(pz, z); return v.hw; };
	// 層の鍵に足す分（値はフレームの頭で空になる鍵表＝今の z の値で引く）・pt＝表を読む描く列（paint 表の (b) 類）
	const pzKey = (m: PzV | null, pt: number): string => (m ? `|pz${m.c ? m.c.join(",") : ""}:${m.hw ?? ""}:${m.hwF}:${m.off ?? ""}` : "") + (pt ? `|pt${pt}` : "");
	function lxPz(o: number, m: PzV | null, pt: number): void {   // DrawP の pz（+24）・pzC（+28）・pzO（+32）＝fill(o) の o は tr の先頭
		const f = lxCPU;
		if (m) {
			f[o + 24] = m.c ? 1 : 0; f[o + 25] = m.hw != null ? 1 : 0; f[o + 26] = m.hw ?? 0; f[o + 27] = m.hwF;
			if (m.c) { f[o + 28] = m.c[0]; f[o + 29] = m.c[1]; f[o + 30] = m.c[2]; f[o + 31] = m.c[3]; }
			f[o + 32] = m.off != null ? 1 : 0; f[o + 33] = m.off ?? 0;
		}
		f[o + 34] = pt; f[o + 35] = m && m.hw != null ? lxCam.camDist : 0;
		if (lxMz === lxMz) { f[o + 36] = lxMz - 1; f[o + 37] = lxMz; f[o + 38] = lxCam.zoom; f[o + 39] = lxCam.camDist; }
		if (lxWg === lxWg) { f[o + 40] = lxWg; f[o + 41] = 1; f[o + 42] = lxCam.zoom; }   // lzW（wgsl）   // lzF（wgsl）＝その場所の z で minzoom の手前 1 から薄く出す   // 線幅を奥行きで絞る基準（wgsl の pzO.w）
	}
	// noGnd＝地面アトラス（2D のラスタ重ね）を混ぜない（p0.z＝1・overFills の層）
	function lxFill(role: number, key: string, fx: number[] | null, pat: string | null, origin: ArrayLike<number>, pzv: PzV | null = null, pt = 0, noGnd = false): GPUBindGroup | null {
		let p: NonNullable<ReturnType<typeof pats.get>> | undefined;
		if (pat) { p = patOf(pat) ?? undefined; if (!p) return null; }
		const k = (pat ? `${key}|${origin[0]},${origin[1]}` : key) + (noGnd ? "|ng" : "");   // 模様の位相はシーン原点に依る
		return lxSlot(role, k, pat || "", p ? p.view! : patDummyView, o => {
			if (noGnd) lxCPU[o - 12 + 2] = 1;   // p0.z（lxSlot が役割の p0〜p2 を写した後・o は p0 から 12 語先）
			lxFx(o, fx, false); lxPz(o, pzv, pt);
			if (!p) return;
			const dz = view.dashDz ?? 1, fz = Math.floor(lxCam.zoom - dz) + dz, n = 256 * 2 ** fz, W = p.bm.width / p.pr, H = p.bm.height / p.pr;
			const X = (origin[0] + 180) / 360 * n, s = Math.sin(origin[1] * Math.PI / 180), Y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
			lxCPU[o + 7] = n / 360;   // lx.w＝patK（度 → 模様の px）
			lxCPU[o + 20] = X - W * Math.floor(X / W); lxCPU[o + 21] = Y - H * Math.floor(Y / H); lxCPU[o + 22] = 1 / W; lxCPU[o + 23] = 1 / H;   // patP
		}) ?? paramBG[role];
	}
	// 線の bind group：cj → lx.z・破線 → dashP（P・区間の数・丸い端・尺）＋dashI0/1・fx → tr と lx.x/.y。
	// 尺 K＝模様の px（MapLibre の tileZoom＝floor(外来の z) の px）÷ z24 の px（地面・メルカトル）＝gl/renderer.ts setDash と同式
	// off＝破線でずらす md の列のずらし（CSS px）→ tr.w（鍵に含める）
	// 線の色の見本（G-3＝line-gradient）：見本（RGBA8×LG_N）→ テクスチャ（鍵＝lt.key で覚える・古い順に捨てる）＝塗りの模様と同じ binding 1 に置き patP.x＝1
	const ltTexs = new Map<string, { tex: GPUTexture; view: GPUTextureView }>();
	function ltView(lt: LineTex): GPUTextureView {
		let t = ltTexs.get(lt.key);
		if (!t) {
			if (ltTexs.size >= 64) { const k0 = ltTexs.keys().next().value!; ltTexs.get(k0)!.tex.destroy(); ltTexs.delete(k0); for (const k of [...lxBG.keys()]) if (k.endsWith("|lt:" + k0)) lxBG.delete(k); }
			const w = lt.lut!.length >> 2, tex = device.createTexture({ size: [w, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
			device.queue.writeTexture({ texture: tex }, lt.lut!, { bytesPerRow: w * 4 }, [w, 1]);
			ltTexs.set(lt.key, t = { tex, view: tex.createView() });
		}
		return t.view;
	}
	// line-pattern（G-4）＝塗りの模様と同じ画像を binding 1 に・patP＝(2, 破線と同じ尺, 層の line-opacity)。null＝画像がまだ無い（描かない＝塗りの模様と同じ）
	function lxLine(role: number, key: string, cj: number, dash: DashU | null, fx: number[] | null, off = 0, lt: LineTex | null = null, pzv: PzV | null = null, pt = 0): GPUBindGroup | null {
		const g = lt?.lut ? lt : null, pp = lt?.pat ? patOf(lt.pat) : null;
		if (lt?.pat && !pp) return null;
		return lxSlot(role, off ? `${key}|${off}` : key, g ? "lt:" + g.key : pp ? lt!.pat! : "", g ? ltView(g) : pp ? pp.view! : patDummyView, o => {
			lxPz(o, pzv, pt);
			if (g) lxCPU[o + 20] = 1;   // patP.x＝line-gradient
			if (pp) { const zs = lxCam.zoom - (view.dashDz ?? 1); lxCPU[o + 20] = 2; lxCPU[o + 21] = 2 ** (lxCam.zoom - 24 - (zs - Math.floor(zs))) * lxCam.cosLat; lxCPU[o + 22] = lt!.o ?? 1; }   // patP＝line-pattern
			lxFx(o, fx, true);
			lxCPU[o + 3] = off;
			lxCPU[o + 6] = cj;
			if (dash) {
				const z = lxCam.zoom, zs = z - (view.dashDz ?? 1);
				lxCPU[o + 8] = dash.P; lxCPU[o + 9] = dash.n; lxCPU[o + 10] = dash.round; lxCPU[o + 11] = 2 ** (z - 24 - (zs - Math.floor(zs))) * lxCam.cosLat;
				lxCPU.set(dash.iv, o + 12);
			}
		}) ?? paramBG[role];
	}
	// mesh per-batch UBO（dynamic offset＝1つの bind group で全バッチを切替）
	let plCap = MAX_PL_BATCH;   // 本体の受け皿のスロット数（growPlBatch が倍々に広げる）
	let plBatchBuf = device.createBuffer({ size: PL_BATCH_SLOT * MAX_PL_BATCH, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	let plBatchBG = device.createBindGroup({ layout: bglPlBatch, entries: [{ binding: 0, resource: { buffer: plBatchBuf, offset: 0, size: PL_BATCH_SLOT } }] });   // PB＝meshOrigin+clipMesh+alpha+pbr0+emis+lp+sh[9]＝240B（#46 段 2）
	let plBatchCPU = new Float32Array(PL_BATCH_SLOT / 4 * MAX_PL_BATCH);
	const plRetired: GPUBuffer[] = [];   // 広げる前の受け皿＝そのフレームの submit の後に返す
	// 本体の可視バッチが受け皿を越えたら倍々に広げる（天井 PL_BATCH_CEIL）。PB を指す束縛（本体・影の受け手・断面・断面＋影）を作り直す。
	// 書き込み済みの CPU 側は写して続ける＝このフレームの途中から広げてよい（束縛はこの後の encode で読む）
	function growPlBatch(need: number): boolean {
		if (need <= plCap) return true;
		if (plCap >= PL_BATCH_CEIL) return false;
		let cap = plCap;
		while (cap < need && cap < PL_BATCH_CEIL) cap *= 2;
		const buf = device.createBuffer({ size: PL_BATCH_SLOT * cap, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const cpu = new Float32Array(PL_BATCH_SLOT / 4 * cap); cpu.set(plBatchCPU);
		plRetired.push(plBatchBuf); plBatchBuf = buf; plBatchCPU = cpu; plCap = cap;
		const pb = { buffer: buf, offset: 0, size: PL_BATCH_SLOT };
		plBatchBG = device.createBindGroup({ layout: bglPlBatch, entries: [{ binding: 0, resource: pb }] });
		if (sh) sh.plShBG = device.createBindGroup({ layout: sh.bglPlSh, entries: [{ binding: 0, resource: pb }, { binding: 1, resource: { buffer: sh.pBuf } }, { binding: 2, resource: sh.view }, { binding: 3, resource: sh.samp }] });
		if (cl) {
			cl.plBG = device.createBindGroup({ layout: cl.bglPlCl, entries: [{ binding: 0, resource: pb }, { binding: 1, resource: cl.slotRes(CS.models) }] });
			const x = cl.shx;
			if (x?.sh) x.plBG = device.createBindGroup({ layout: cl.bglPlShCl, entries: [{ binding: 0, resource: pb }, { binding: 1, resource: { buffer: x.sh.pBuf } }, { binding: 2, resource: x.sh.view }, { binding: 3, resource: x.sh.samp }, { binding: 4, resource: cl.slotRes(CS.models) }] });
		}
		return true;
	}
	// 画像タイル層の per-tile UBO（dynamic offset・アトラス合成 1 回あたり最大 MAX_RAS 枚＝近窓＋遠窓の合算）
	const RAS_SLOT = 256, MAX_RAS = 1200;
	const rasBuf = device.createBuffer({ size: RAS_SLOT * MAX_RAS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const rasBG = device.createBindGroup({ layout: bglRasP, entries: [{ binding: 0, resource: { buffer: rasBuf, offset: 0, size: 48 } }] });
	const rasCPU = new Float32Array(RAS_SLOT / 4 * MAX_RAS);
	// 星空劇場：Sky UBO（176B）＋星座線の色 UBO（3スロット×256B＝constel/ecliptic/celeq を静的 offset で切替）
	const skyBuf = device.createBuffer({ size: 192, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const skyCPU = new Float32Array(48);   // Sky（176B＝44f、192B確保でアラインメント余白）
	const skyBG = device.createBindGroup({ layout: bglSky, entries: [{ binding: 0, resource: { buffer: skyBuf } }] });
	const LINE_SLOT = 256, LINE_ROLE = { constel: 0, ecliptic: 1, celeq: 2 };
	const skyLineBuf = device.createBuffer({ size: LINE_SLOT * 3, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const skyLineCPU = new Float32Array(LINE_SLOT / 4 * 3);
	const skyLineBG = [0, 1, 2].map(i => device.createBindGroup({ layout: bglSkyLine, entries: [{ binding: 0, resource: { buffer: skyLineBuf, offset: i * LINE_SLOT, size: 16 } }] }));
	let skySolarPrev: boolean | null = null;   // 太陽系圏モードの前回値＝constel 色 UBO の書き直しを跨ぎの瞬間だけに
	// 星座線の色（GL renderer と同値）：星座=青 / 黄道=淡黄 / 天の赤道=淡紅。fadeSky.x（出現α）は VS で掛ける
	skyLineCPU.set([0.47, 0.63, 1.0, 0.4], LINE_ROLE.constel * (LINE_SLOT / 4));
	skyLineCPU.set([1.0, 0.8, 0.45, 0.35], LINE_ROLE.ecliptic * (LINE_SLOT / 4));
	skyLineCPU.set([1.0, 0.55, 0.5, 0.32], LINE_ROLE.celeq * (LINE_SLOT / 4));
	device.queue.writeBuffer(skyLineBuf, 0, skyLineCPU);
	let stars: StarBuf | null = null, planets: StarBuf | null = null, constel: StarBuf | null = null, ecliptic: StarBuf | null = null, celeq: StarBuf | null = null;   // { buf, count }
	function setStarBuf(cur: StarBuf | null, data: ArrayLike<number> | null | undefined, stride: number): StarBuf | null {
		if (cur) cur.buf.destroy();
		if (!data || !data.length) return null;
		const src = data instanceof Float32Array ? data : new Float32Array(data);
		const buf = device.createBuffer({ size: (src.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(buf, 0, src);
		return { buf, count: src.length / stride };
	}
	// overlay：per-scene の Frame（FRAME_SLOT）＋DrawP（PARAM_SLOT）を dynamic offset で切替。最大 MAX_OV シーン/フレーム。
	// 末尾スロット GB_SLOT は gintBld（moj筆ドレープ線・独自 origin）が間借り＝同じ dynamic frame 機構を再利用。
	// gintBld は色別バッチ最大 GB_BATCH_MAX 本（田/畑等の fid 色をドレープへ運ぶ）＝Frame は GB_SLOT を共有し
	// DrawP（色）だけ GB_SLOT+i の別スロット＝queue.writeBuffer が描画前に全着地しても互いに潰さない。
	// 末尾+1 の WD_SLOT は wdepr（海面下の陸地・?world=1）専用＝drawOverlay より前（タイル前）に別途描くため、
	// writeBuffer が pass 実行前に全着地しても drawOverlay の 0..n-1 スロットと互いに潰さない固定席。
	// 末尾+2 の LK_SLOT は lakes（NE湖・?world=1）＝wdepr 直後に描く固定席（WD_SLOT と同じ理由の独立スロット）。
	const MAX_OV = 32, GB_SLOT = MAX_OV, GB_BATCH_MAX = 8, WD_SLOT = MAX_OV + GB_BATCH_MAX, LK_SLOT = WD_SLOT + 1, OV_SLOTS = MAX_OV + GB_BATCH_MAX + 2;
	const ovFrameBuf = device.createBuffer({ size: FRAME_SLOT * OV_SLOTS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const ovParamBuf = device.createBuffer({ size: PARAM_SLOT * OV_SLOTS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const ovParamCPU = new Float32Array(PARAM_SLOT / 4 * OV_SLOTS);
	let ovFrameBG: GPUBindGroup | null = null, ovFrameBGView: GPUTextureView | null = null, ovFrameBGFarView: GPUTextureView | null = null, ovFrameBGNearView: GPUTextureView | null = null;   // drawOverlay が elevTexView/farTexView 変化時だけ作り直す（rebuildBG0 と独立）
	const ovParamBG = device.createBindGroup({ layout: bglOvParam, entries: [{ binding: 0, resource: { buffer: ovParamBuf, offset: 0, size: DRAWP_B } }, ...patEntries(patDummyView)] });   // tr/lx/dashP は 0 のまま＝丸い端・実線・ずらさない
	function ensureOvFrameBG() {
		const v = (elev.has && elevTexView) ? elevTexView : dummyView;
		const fv = (far.has && farTexView) ? farTexView : dummyView, nv = (near.has && nearTexView) ? nearTexView : dummyView;
		if (ovFrameBG && ovFrameBGView === v && ovFrameBGFarView === fv && ovFrameBGNearView === nv) return;
		ovFrameBGView = v; ovFrameBGFarView = fv; ovFrameBGNearView = nv;
		ovFrameBG = device.createBindGroup({ layout: bglOvFrame, entries: [
			{ binding: 0, resource: { buffer: ovFrameBuf, offset: 0, size: FRAME_SLOT } },
			{ binding: 1, resource: v }, { binding: 2, resource: elevSampler }, { binding: 3, resource: fv }, { binding: 12, resource: nv },
			{ binding: 15, resource: gHArrView }, { binding: 16, resource: { buffer: gHIdxBuf } }] });
	}
	// overlay スロット：{ fanBuf, fanCount, lineBufs?, lineCount, origin, fill, minZoom }
	let overlay: OverlaySlot | null = null, overlayHi: OverlaySlot | null = null, overlayHover: OverlaySlot | null = null, rail: (OverlaySlot | null)[] = [];   // overlayHover＝ホバー中の地物境界を太線で（選択マスク overlayHi とは別スロット＝両立）
	let wdepr: OverlaySlot | null = null;   // 海面下の陸地（?world=1・全球ハイプソの一部）＝湖より先に描く塗り専用スロット。whK フェード連動
	let lakes: OverlaySlot | null = null;   // 湖（NE lakes・?world=1）＝wdepr 直後・タイルより先に描く塗り専用スロット（色は worldPal.sea 平色）
	const wdParamCPU = new Float32Array(PARAM_SLOT / 4);
	const u8colOv = (col: ArrayLike<number>) => { const u = new Uint8Array(col.length); for (let i = 0; i < col.length; i++) u[i] = Math.max(0, Math.min(255, Math.round(col[i] * 255))); return u; };
	function buildOverlaySlot(s: OverlayScene | null | undefined, fill: ArrayLike<number>): OverlaySlot | null {
		if (!s || (!s.fanPos.length && !(s.lineHalf && s.lineHalf.length))) return null;
		const o: OverlaySlot = { origin: s.origin, fill, minZoom: s.minZoom || 0, fanCount: s.fanPos.length / 2, lineCount: 0, bufs: [], feats: s.feats || null };   // feats＝feature毎レンジ+外接円（wdepr の球体カリング用）
		if (s.fanPos.length) { o.fanBuf = makeBuf(s.fanPos, GPUBufferUsage.VERTEX); o.bufs.push(o.fanBuf); }
		if (s.lineHalf && s.lineHalf.length) {
			o.lineCount = s.lineHalf.length;
			o.bP1 = makeBuf(s.P1, GPUBufferUsage.VERTEX); o.bP2 = makeBuf(s.P2, GPUBufferUsage.VERTEX);
			o.bCol = makeBuf(u8colOv(s.lineCol), GPUBufferUsage.VERTEX); o.bHalf = makeBuf(s.lineHalf, GPUBufferUsage.VERTEX);
			o.bufs.push(o.bP1, o.bP2, o.bCol, o.bHalf);
			zeroOffFit(o.lineCount);   // overlay の線はずらさない＝共有の 0 列

		}
		return o;
	}
	function disposeOverlay(o: OverlaySlot | null) { if (o) for (const b of o.bufs) b.destroy(); }
	function setOverlay(s: OverlayScene | null | undefined, fill: number[] | null | undefined) { disposeOverlay(overlay); overlay = s ? buildOverlaySlot(s, fill || [0.20, 0.45, 0.85, 0.32]) : null; }
	function setOverlayHi(s: OverlayScene | null | undefined, fill: OverlayFill) {   // fill=配列は従来の面塗り／{mask,color}は周辺マスク（外側を暗く・地物は塗らない）
		disposeOverlay(overlayHi);
		if (!s) { overlayHi = null; return; }
		const hf = hiFillOf(fill);
		overlayHi = buildOverlaySlot(s, hf.color);
		if (overlayHi) overlayHi.mask = hf.mask;
	}
	function setOverlayHover(s: OverlayScene | null | undefined) { disposeOverlay(overlayHover); overlayHover = s ? buildOverlaySlot(s, [0, 0, 0, 0]) : null; }   // 塗り透明＝境界線のみ（太線はシーン側の lineWidth）
	function setRail(scenes: (OverlayScene | null)[] | null | undefined) { for (const o of rail) disposeOverlay(o); rail = (scenes || []).map(s => buildOverlaySlot(s, [0, 0, 0, 0])); }
	function setWdepr(s: OverlayScene | null | undefined) { disposeOverlay(wdepr); wdepr = s ? buildOverlaySlot(s, [0, 0, 0, 0]) : null; }   // 海面下の陸地（?world=1）＝タイル前に描く塗り専用シーン（色は cover が画素単位で計算＝fill 不使用）
	function setLakes(s: OverlayScene | null | undefined) { disposeOverlay(lakes); lakes = s ? buildOverlaySlot(s, [0, 0, 0, 0]) : null; }   // 湖（NE lakes・?world=1）＝wdepr 直後に描く塗り専用シーン（色は worldPal.sea 平色＝drawLakes が毎フレ書く）
	// wdepr の発行（draw() がタイル前・whK>0 の時だけ呼ぶ）：stencil fan（WD_SLOT の Frame/DrawP）→
	// cover＝P.wdCover（globe と同一バインド＝landK=1 強制のハイプソ本体・α=G.whP.x の whK フェード）。
	// 線は作らない前提（buildGeoJSONOverlay {lines:false}）＝塗りのみ。
	// 全球面ポリゴンの stencil 段（wdepr/lakes 共用）：slot の Frame/DrawP を書き fan を巻き数へ。
	// fill＝DrawP p1（lakes の ovCover 用の平色。wdepr は cover が画素単位で計算＝null）。
	function stencilWorldFan(pass: GPURenderPassEncoder, packF: PackFrameAt, st: CameraState, o: OverlaySlot, slot: number, fill: number[] | null): [number, number] {
		ensureOvFrameBG();
		device.queue.writeBuffer(ovFrameBuf, slot * FRAME_SLOT, packF(o.origin));
		wdParamCPU.fill(0);
		wdParamCPU[1] = OVERLAY_LIFT; wdParamCPU[2] = 1; wdParamCPU[3] = 1;   // p0.y=リフト p0.z=地平円クランプ（球体カリング＝vsStencil） p0.w=グローバルα
		if (fill) { wdParamCPU[4] = fill[0]; wdParamCPU[5] = fill[1]; wdParamCPU[6] = fill[2]; wdParamCPU[7] = fill[3]; }   // p1=塗り色
		device.queue.writeBuffer(ovParamBuf, slot * PARAM_SLOT, wdParamCPU.buffer, 0, PARAM_SLOT);
		const fOff = slot * FRAME_SLOT, pOff = slot * PARAM_SLOT;
		pass.setStencilReference(0);
		pass.setPipeline(P.ovStencil);
		pass.setBindGroup(0, ovFrameBG, [fOff]); pass.setBindGroup(1, ovParamBG, [pOff]);
		pass.setVertexBuffer(0, o.fanBuf!);
		// 球体カリング二段構え（gl/renderer.js stencilWorldFan と対）：①完全裏側 feature は CPU でレンジごと
		// 描かない（対蹠点付近は VS クランプがリング一周巻き＝全面+1化）②跨ぎは vsStencil の地平円クランプ。
		if (o.feats) worldFanRuns(o.feats, st.eye, (first, count) => pass.draw(count, 1, first));   // drawshared.ts（gl と同じ判定）
		else pass.draw(o.fanCount);
		// 球体カリングは VS の地平円クランプ（p0.z=1）が担う＝裏側は円周に縮退（巻き数0）・跨ぎは可視部のみ。
		// 旧・ref=±1 方式は跨ぎポリゴンの投影折返しが作る±1斑を殺しきれなかった（GL だけ幻影の実測 2026-09-02）。
		return [fOff, pOff];
	}
	function drawWdepr(pass: GPURenderPassEncoder, packF: PackFrameAt, st: CameraState) {
		if (!wdepr || !wdepr.fanCount || !globeBG) return;
		stencilWorldFan(pass, packF, st, wdepr, WD_SLOT, null);
		pass.setPipeline(P.wdCover);   // NOTEQUAL 0 → 塗って 0 へ後始末（dsOvCover と同じ）
		pass.setBindGroup(0, globeBG);
		pass.draw(3);
	}
	// 湖（NE lakes・?world=1）＝wdepr の兄弟：stencil 共用・cover は ovCover（DrawP p1 の平色＝worldPal.sea）。
	// 旧 world-water タイル層（Protomaps/OSM）の置き換え（2026-09-03 本人裁定「湖はNE経由＝B案」）＝
	// α=whK＝全球ハイプソと同時に現れ同時に消える（z≥6.5 は自動不可視・日本の湖は GSI 基図の領分）。
	function drawLakes(pass: GPURenderPassEncoder, packF: PackFrameAt, st: CameraState, whK: number) {
		if (!lakes || !lakes.fanCount) return;
		const s0 = worldPal().sea, rk = hpxRealK, sc = rk > 0 ? [s0[0] + (0.17 - s0[0]) * rk, s0[1] + (0.43 - s0[1]) * rk, s0[2] + (0.62 - s0[2]) * rk] : s0;   // globe u_seaC と単一の出所（テーマの worldHypso.sea が両方へ届く）。写実の色の間は写実の浅い水の色へ
		const [fOff, pOff] = stencilWorldFan(pass, packF, st, lakes, LK_SLOT, [sc[0], sc[1], sc[2], whK * (view.globeAlpha ?? 1)]);   // 湖も球体の不透明度に従う
		pass.setPipeline(P.ovCover);
		pass.setBindGroup(0, ovFrameBG, [fOff]); pass.setBindGroup(1, ovParamBG, [pOff]);
		pass.draw(3);
	}
	// gintBld（gint ユーザー層の地形沿い境界線・点）＝独自 origin・BUILDING_WGSL 24B レイアウト・line/point 描画。null=解放。
	// data＝{origin, batches:[{lines,points,color}...]}（色別バッチ＝fid色のドレープ）または旧形 {origin,lines,points,color}。
	let gintBld: GintBld | null = null;   // { origin, batches:[{ color, line?:{bPos,bSh,bAnc,count}, point?:{...} }] }
	function gbMesh(g: GbMeshSrc | null | undefined): GbMesh | null {
		if (!g || !g.pos?.length) return null;
		return { bPos: makeBuf(g.pos, GPUBufferUsage.VERTEX), bSh: makeBuf(g.shade, GPUBufferUsage.VERTEX), bAnc: makeBuf(g.anchor, GPUBufferUsage.VERTEX), count: g.pos.length / 3 };
	}
	function disposeGintBld() { if (gintBld) { for (const bt of gintBld.batches) for (const m of [bt.line, bt.point]) if (m) for (const b of [m.bPos, m.bSh, m.bAnc]) b.destroy(); gintBld = null; } }
	function setGintBld(data: GintBldData | null | undefined) {
		disposeGintBld();
		if (!data) return;
		const src = (data.batches || [data]).slice(0, GB_BATCH_MAX);
		const batches = src.map(b => ({ line: gbMesh(b.lines), point: gbMesh(b.points), color: b.color || null })).filter(b => b.line || b.point);
		if (!batches.length) return;
		gintBld = { origin: data.origin, batches };
	}
	// overlay 群を描く（基図の上・建物の下・深度off）。per-scene Frame＋DrawP を dynamic offset で切替。
	// 呼び出し側 draw() が Frame を書く（packFrame の scene origin 版）＝ここは stencil-then-cover＋線の発行だけ。
	function drawOverlay(pass: GPURenderPassEncoder, st: CameraState, packF: PackFrameAt, zoom: number) {
		const scenes: OverlaySlot[] = [];
		if (view.showRail !== false) for (const o of rail) if (o && zoom >= o.minZoom) scenes.push(o);
		if (overlay) scenes.push(overlay);
		if (overlayHi) scenes.push(overlayHi);
		if (overlayHover) scenes.push(overlayHover);   // 最後＝ホバー境界を最前面に（マスクの上）
		if (!scenes.length) return;
		ensureOvFrameBG();
		const n = Math.min(scenes.length, MAX_OV);
		// per-scene の Frame＋DrawP を一括で書く（writeBuffer は pass より先に適用）
		ovParamCPU.fill(0);
		for (let i = 0; i < n; i++) {
			const o = scenes[i];
			device.queue.writeBuffer(ovFrameBuf, i * FRAME_SLOT, packF(o.origin));   // scene origin の Frame
			const po = i * (PARAM_SLOT / 4);
			ovParamCPU[po + 1] = OVERLAY_LIFT;   // p0.y=地形からのリフト(m)＝境界線/面が地形メッシュと同一面で z-fight し明滅・消失する件の根治（小地域の町丁目境界で実証 2026-08-12）
			ovParamCPU[po + 3] = 1;   // p0.w=グローバルα（LINE FS が乗算＝境界線の可視・fill(0)のままだと全消灯）
			if (o.feats) ovParamCPU[po + 2] = 1;   // p0.z=地平円クランプ＝地球規模の地物（国＝スポットライト）だけ（gl/renderer.js と対・2026-09-23）
			ovParamCPU[po + 4] = o.fill[0]; ovParamCPU[po + 5] = o.fill[1]; ovParamCPU[po + 6] = o.fill[2]; ovParamCPU[po + 7] = o.fill[3];   // p1=塗り色
		}
		device.queue.writeBuffer(ovParamBuf, 0, ovParamCPU.buffer, 0, n * PARAM_SLOT);
		// 断面（#111 段 3）＝覆う（塗り・マスク）と線を切る派生へ。面の K はオーバーレイの原点ごと
		const OC = clipFrame ? clipOvPipes(clipS) : null;
		if (OC) {
			const sty = clip!.style;
			for (let i = 0; i < n; i++) { const o = scenes[i].origin; packClip(clipFrame!.planes, lonlatTo3D(o[0], o[1]), cl!.ovCPU.subarray(i * CLIP_SLOT_B / 4, i * CLIP_SLOT_B / 4 + CLIP_F32), sty, clipFrame!.poly); }
			device.queue.writeBuffer(cl!.ovBuf, 0, cl!.ovCPU.buffer, 0, n * CLIP_SLOT_B);
		}
		const ovClipBG = (i: number) => { if (OC) pass.setBindGroup(2, cl!.ovBG, [i * CLIP_SLOT_B]); };
		pass.setStencilReference(0);
		for (let i = 0; i < n; i++) {
			const o = scenes[i], fOff = i * FRAME_SLOT, pOff = i * PARAM_SLOT;
			if (o.fanCount) {   // 面：stencil fan → cover（stencil≠0 を塗り・0 へ戻す）／o.mask は外側(stencil==0)を暗く塗る
				pass.setPipeline(P.ovStencil);
				pass.setBindGroup(0, ovFrameBG, [fOff]); pass.setBindGroup(1, ovParamBG, [pOff]);
				pass.setVertexBuffer(0, o.fanBuf!);
				// 球体カリング二段構え（wdepr/lakes の stencilWorldFan と同型）：完全裏側の feature はレンジごと
				// 描かない＝球の向こうの国が手前へ punch しない。feats を持たない局所ポリゴンは従来どおり一括
				if (o.feats) worldFanRuns(o.feats, st.eye, (first, count) => pass.draw(count, 1, first));   // drawshared.ts（stencilWorldFan と同じ判定）
				else pass.draw(o.fanCount);
				if (o.mask) {   // 周辺マスク＝外側を暗く塗り→内側stencilを0へ後始末（gint/次スロットのため）
					pass.setPipeline(OC ? OC.ovMaskCover : P.ovMaskCover);
					pass.setBindGroup(0, ovFrameBG, [fOff]); pass.setBindGroup(1, ovParamBG, [pOff]); ovClipBG(i);
					pass.draw(3);
					pass.setPipeline(P.ovZero);
					pass.setBindGroup(0, ovFrameBG, [fOff]); pass.setBindGroup(1, ovParamBG, [pOff]);
					pass.draw(3);
				} else {
					pass.setPipeline(OC ? OC.ovCover : P.ovCover);
					pass.setBindGroup(0, ovFrameBG, [fOff]); pass.setBindGroup(1, ovParamBG, [pOff]); ovClipBG(i);
					pass.draw(3);
					if (OC) { pass.setPipeline(P.ovZero); pass.draw(3); }   // 切って捨てた画素は巻き数が残る（覆うパスが 0 へ戻せない）＝ゼロ書きで後始末
				}
			}
			if (o.lineCount) {   // 線（境界線 / N02 の鉄道線）＝LINE_WGSL 流用
				pass.setPipeline(OC ? OC.ovLine : P.ovLine);
				pass.setBindGroup(0, ovFrameBG, [fOff]); pass.setBindGroup(1, ovParamBG, [pOff]); ovClipBG(i);
				pass.setVertexBuffer(0, cornerBuf); pass.setVertexBuffer(1, o.bP1!); pass.setVertexBuffer(2, o.bP2!); pass.setVertexBuffer(3, o.bCol!); pass.setVertexBuffer(4, o.bHalf!); pass.setVertexBuffer(5, zeroOffBuf);
				drawLine(pass, o.lineCount);
			}
		}
	}
	// line-offset（#49）を持たない線の 5 番目の頂点列＝全部 0 の共有バッファ（層ごとに 0 の配列を持たない）。
	// インスタンス数ぶんの長さが要る＝線を組む時（符号化の外）に伸ばす。古い物は提出済みの仕事が終われば破棄される（WebGPU の destroy の約束）
	let zeroOffBuf: GPUBuffer | null = null, zeroOffN = 0;
	function zeroOffFit(n: number) {
		if (n <= zeroOffN) return;
		zeroOffBuf?.destroy();
		zeroOffN = Math.max(n, zeroOffN * 2, 4096);
		zeroOffBuf = device.createBuffer({ size: zeroOffN * 20, usage: GPUBufferUsage.VERTEX });   // 作りたては 0 で埋まっている
	}
	// 線の角＝index の 4 頂点（perf plan P3・既定）／旧 6 頂点（?quad4=0）。線分 1 本の VS 起動 6→4（VS は両端点の elevQ を毎回引く＝3D では重い）
	const QUAD4 = rOpts.quad4 !== false;
	const cornerSrc = QUAD4 ? CORNERS4 : CORNERS;
	const cornerBuf = device.createBuffer({ size: cornerSrc.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
	device.queue.writeBuffer(cornerBuf, 0, cornerSrc);
	const lineIdxBuf = device.createBuffer({ size: LINE_IDX.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
	device.queue.writeBuffer(lineIdxBuf, 0, LINE_IDX);
	const drawLine = (pass: GPURenderPassEncoder, count: number) => { if (QUAD4) { pass.setIndexBuffer(lineIdxBuf, "uint16"); pass.drawIndexed(6, count); } else pass.draw(6, count); };

	// 静的 view（色・見た目）と海ゲート＝gl/renderer.js と同じ意味論
	let view: RenderView = { clear: null, land: null, atmo: null, bldColor: null };
	let warnedPL = false;   // 可視バッチの上限超え（MAX_PL_BATCH）の警告は 1 回だけ
	let sky: SkyStyle | null = null;   // style の sky（B4）＝{ fog:[r,g,b], groundBlend, … }｜null。WebGPU では霧の色と濃さだけ写す（空の絵は従来どおり）
	const fogK = (): number => fogKOf(sky, view.fog === false) * (view.fogScale || 1);   // fogScale＝霧の距離の倍率（EqualTiles の地図は 1.4）   // framek.ts（gl と同式）。view.fog:false＝霧を焚かない（MapLibre の口の既定＝MapLibre は fog を持たない・2026-09-30）＝近/遠を実質無限へ（遠景の平ら化も外れる）
	// 世界パレット（view.worldHypso の参照変化でだけ再解決＋worldPalBuf へ書込）。globe/terrain/wdepr は
	// 同一バッファを読む＝wdepr⇄globe の縫い目（色の bit 一致契約）が構造的に保たれる。gl/renderer.js worldPal() と対。
	let wpalSrc: RenderView["worldHypso"] | false = false, wpal: WorldPal | null = null, seaSrc: number[] | null = null;   // 初期 false＝worldHypso が null でも初回は必ず書く
	let wpalA = 1, wpalLand: number[] | null | undefined = null;   // 段彩の濃さ（view.worldHypsoOpacity）と地色＝変わったらパレットを作り直す
	const wpalCPU = new Float32Array(40);
	const worldPal = (): WorldPal => {
		const a = view.worldHypsoOpacity ?? 1;
		if (view.worldHypso !== wpalSrc || (view.sea ?? null) !== seaSrc || a !== wpalA || view.land !== wpalLand) {
			wpalSrc = view.worldHypso; seaSrc = view.sea ?? null; wpalA = a; wpalLand = view.land; wpal = fadeWorldPal(resolveWorldPal(wpalSrc), a, view.land || [0.96, 0.96, 0.95]);
			if (seaSrc) wpal.sea = seaSrc;   // view.sea＝海（球の地）の色の上書き（MapLibre の口＝background 層の無い style は白・2026-09-30）
			[wpal.lowHumid, wpal.lowArid, wpal.midHumid, wpal.midArid, wpal.ramp1, wpal.ramp2, wpal.peak, wpal.snow, wpal.belowSea, wpal.grat]
				.forEach((c, i) => wpalCPU.set(c, i * 4));   // 各色 vec4f スロット（grat のみ w=α係数・他の w は 0 のまま）
			device.queue.writeBuffer(worldPalBuf, 0, wpalCPU);
		}
		return wpal!;
	};
	let sea: { li: number; minzoom: number; li2?: number } = { li: -1, minzoom: Infinity };
	// 重ねる絵（ラスタの over＝段彩・陰影・衛星画像）の後にもう一度描く塗りの層（style の層の添字）。2026-12-17 Kenji「core を変えるべき」：
	// 段彩は基図の面を全部描いた上に重ねる＝湖の水も湖面の標高の色に染まっていた（ビクトリア湖 1,134 m が灰色）。style の層の metadata
	// "ortho:over-raster": true で宣言した塗りだけ、重ねる絵の上に出す。道は 2 つ：地面へ焼く時（3D・アトラスとタイル単位）＝over の絵の後へ回す／
	// 画面へ直に描く時（2D）＝塗りの色に地面アトラスを混ぜない（FILL_WGSL の p0.z・lxFill の noGnd）。空＝今までどおり
	let overFills: Set<number> = new Set(), overFillsKey = "";
	// 利用者の vector の層の差し込み（#123）＝ranges [[liLo, liHi, anchor]…]：user の枠の li がその範囲の op は、基図の li が anchor 以上の項の前に描く（表に無い＝今どおり基図の上）。rev＝アトラスの鍵
	let userAnchor: { ranges: number[][]; rev: number } = { ranges: [], rev: 0 };
	// 描画ごとの差し込みの計画（GL の userAnchorPlan と同じ）：host＝差し込む基図の枠（無ければ null＝全部最後）・anchors＝境の li（昇順）・anchorOf(user の li)＝境か Infinity
	const userAnchorPlan = (host: string | null | undefined): UserAnchorPlan => planUserAnchor(userAnchor.ranges, host);
	// 層の位置に描く注記の字（テキスト GPU 化 T-P2・set("text", GpuText)）＝render worker の字の受け口が積んだ「層 → 字の範囲」を、層を描く途中で draw する口
	let textMid: Pick<GpuText, "midAnchors" | "drawMid"> | null = null;
	// 注記を層の位置に描く意味がある層の境＝基図（base／main）の塗りと線の最大の層の添字（それより前の層の注記は後ろに塗りか線がある）。シーンの版ごとに数え直す
	let splitRev = -1, splitLi = -1;
	function textSplit(): number {
		if (splitRev === sceneRev) return splitLi;
		let m = -1;
		for (const sl of ["base", "main"]) { const sc = scenes[sl]; for (const d of sc.draws) if (d.li > m) m = d.li; if (sc.md) for (const e of sc.md.layers) if (e.li > m) m = e.li; }
		splitRev = sceneRev; splitLi = m;
		return m;
	}
	let bldFill: { li: number } = { li: -1 };   // 建物フットプリント塗りの li。3D（チルト）時は伏せる＝押し出しと二重表現になるため
	let csFogD = 0;             // Cesium の霧の濃さ（view.csAtmo・毎フレーム・Frame.farP.w と Globe.farP.z）
	let fogDist = 0;            // フォグ距離の臨界減衰追従（gl/renderer.js と同じ）
	let lastCamDist = 0;        // 前のフレームの camDist（カメラが飛んだかを見る）
	let lastSt: FrameState | null = null, lastCam: CameraPose | null = null;   // 直近に描いたカメラ（解析＝analysis が使う）
	let elevScaleEff = 0;       // pitch で変調した実効スケール（真俯瞰では0＝平面）
	let exagMul = 1;            // 地形の誇張（setTerrain の exaggeration・既定 1＝実スケール）＝アトラスの scale に掛ける

	// --- 標高アトラス（r16float）＋地形メッシュ ---
	// GL 版と同じダブルバッファ：stage で舞台裏に組み、セルが揃ったら commit で一括スワップ（山影がパッと消えない）。
	const elevSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
	const dummyTex = device.createTexture({ size: [1, 1], format: "r16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
	const dummyView = dummyTex.createView();
	// 地面のタイルの高さ（1 枚＝1 層・r32float）と、出ているタイルの表（hash）＝線の頂点が地形と同じ面の高さを GPU で読む（2026-12-18 Kenji「CPU に依存しない」）
	// 標高は 16 bit の整数（タイルごとに hBase＋hStep·q・HEALPix の格子＝量子化しやすい・Kenji 2026-12-18）＝地形の頂点も線もこの束を読む
	const GH_N = 129, GH_CAP = 256, GH_TAB = 1024;
	const gHArr = device.createTexture({ size: [GH_N, GH_N, GH_CAP], format: "r16uint", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
	const gHArrView = gHArr.createView({ dimension: "2d-array" });
	const gHIdxBuf = device.createBuffer({ size: (GH_TAB * 2 + 1) * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
	const gHIdxCPU = new Uint32Array((GH_TAB * 2 + 1) * 4), gHIdxF = new Float32Array(gHIdxCPU.buffer), gHFree: number[] = []; for (let i = GH_CAP - 1; i >= 0; i--) gHFree.push(i);
	const gHRow = new Uint16Array(256 * GH_N);   // 1 層の書き込み（行の幅は 256 B の倍数へ寄せる＝129×2 → 512 B＝256 語）
	// Cesium の模型の鏡面の環境（setMeshEnvironmentMap・ImageBasedLighting.specularEnvironmentMaps）＝rgba16float の立方体図（mip＝粗さ×最大 mip）。無い間は 1×1 の dummy
	const envSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", addressModeW: "clamp-to-edge" });
	const dummyCubeView = device.createTexture({ size: [1, 1, 6], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }).createView({ dimension: "cube" });
	let envTex: GPUTexture | null = null, envView: GPUTextureView = dummyCubeView, envLod = 0;
	// 気候場テクスチャ（全球ハイプソ cross-blend・view.worldHypso.clim の URL から一度だけ取得）。
	// 未着の間はシェーダが緯度近似へフォールバック（hasClim=0）＝1-2フレームの色ズレのみ。
	// 地面の材質（setGroundMaterial・Cesium の globe.material・2026-10-28）＝ランプ n×1 の rgba8 テクスチャ（globe binding 13・terrain group(2) binding 3）と小物（terrain P.tr/lx/dashP・Globe gm/gmC/gmP）
	let groundMat: { kind: number; min: number; max: number; landOnly: number; contour: number[] | null; spacing: number; width: number; opacity: number; ramp: Uint8Array | null; rampN: number } | null = null;
	let gmView: GPUTextureView | null = null, gmTex: GPUTexture | null = null;
	function setGroundMat(m: typeof groundMat): void {
		groundMat = m && typeof m.kind === "number" ? m : null;
		if (groundMat?.ramp && groundMat.rampN > 0) {
			const old = gmTex;
			gmTex = device.createTexture({ size: [groundMat.rampN, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
			device.queue.writeTexture({ texture: gmTex }, groundMat.ramp, { bytesPerRow: groundMat.rampN * 4 }, [groundMat.rampN, 1]);
			gmView = gmTex.createView();
			if (old) retire(old);
			rebuildBG0();   // globeBG/climBG がランプを掴み直す
		}
	}
	function packGroundMat(a: Float32Array, o: number, dpr: number): void {
		const m = groundMat, c = m?.contour;
		a[o] = m ? m.kind : 0; a[o + 1] = m ? m.min : 0; a[o + 2] = m ? 1 / Math.max(1e-6, m.max - m.min) : 0; a[o + 3] = m && m.landOnly ? 1 : 0;
		a[o + 4] = c ? c[0] : 0; a[o + 5] = c ? c[1] : 0; a[o + 6] = c ? c[2] : 0; a[o + 7] = c ? c[3] : 0;
		a[o + 8] = m ? Math.max(1e-3, m.spacing) : 1; a[o + 9] = m ? m.width * dpr : 0; a[o + 10] = m ? m.opacity : 0; a[o + 11] = 0;
	}
	let climTexView: GPUTextureView | null = null, climLoading = false, climBG: GPUBindGroup = null!;   // climBG＝rebuildBG0()（初期化の内）が作る
	// EqualTiles の段彩の絵（set("hpxHypso")・2026-12-03）＝基底 12 面を 4×3 に並べた 1 枚（core の hpxhypso.ts の buildHpxHypsoAtlas）。在る間は気候場の枠（globe binding 3・terrain group(2) binding 0）に
	// この絵を張り、世界帯（z < worldHypsoZ）の球の床・地形・海面下の陸がこれを読む（WP.hpx が門＝wgsl.ts の hpxHypsoUV）。標高アトラスの到着を待たない。null＝外す（気候場の全球ハイプソへ戻る）
	let hpxHy: { tex: GPUTexture; view: GPUTextureView; size: number; sF: number; gF: number; levels: number; low: number[]; lowReal: number[] | null; realZ: [number, number] } | null = null, hpxPalKey = "";
	const hpxPalCPU = new Float32Array(8);
	let hpxRealK = 0;   // 写実の色の割合（今のコマ・writeHpxPal が決める）＝湖の色と罫線も合わせる
	function setHpxHypso(d: { width: number; height: number; size: number; gutter: number; cell: number; levels: Uint8Array[]; low?: number[]; rows?: number; lowReal?: number[]; realZoom?: [number, number] } | null): void {
		const old = hpxHy;
		hpxHy = null;
		if (d && d.levels?.length && d.width > 0 && d.height > 0 && d.width <= device.limits.maxTextureDimension2D && d.height <= device.limits.maxTextureDimension2D) {
			const tex = device.createTexture({ size: [d.width, d.height], format: "rgba8unorm", mipLevelCount: d.levels.length, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
			for (let l = 0; l < d.levels.length; l++) { const w = d.width >> l, h = d.height >> l; device.queue.writeTexture({ texture: tex, mipLevel: l }, d.levels[l].buffer as ArrayBuffer, { offset: d.levels[l].byteOffset, bytesPerRow: w * 4, rowsPerImage: h }, [w, h]); }
			hpxHy = { tex, view: tex.createView(), size: d.size, sF: d.size / d.cell, gF: d.gutter / d.cell, levels: d.levels.length, low: d.low ?? [1, 1, 1], lowReal: d.rows === 6 ? d.lowReal ?? [0.5, 0.5, 0.4] : null, realZ: d.realZoom ?? [3, 4.5] };
		}
		if (old) retire(old.tex);
		rebuildBG0();   // globeBG/climBG が絵を掴み直す（外した時は気候場へ）
		rOpts.requestDraw?.();
	}
	/** WP.hpx／hpxLow（worldPalBuf の 160 B 目から）を、変わった時だけ書く。粗さの段＝画面の 1 画素に絵の画素がいくつ入るか（視点の zoom から・縁の寝た所は見ない） */
	function writeHpxPal(cam: CameraPose): void {
		const h = hpxHy, lod = h ? hpxHypsoLod(mppxOf(cam.zoom) / (cam.dpr || 1) / BODY_A_M, h.size, h.levels) : 0;
		const rk = h?.lowReal ? hpxHypsoRealK(cam.zoom, h.realZ[0], h.realZ[1]) : 0;   // 写実の色の割合＝引くほど 1
		hpxRealK = rk;
		const key = h ? `${Math.round(lod * 64)}/${h.sF}/${h.gF}/${h.low}/${Math.round(rk * 128)}` : "";
		if (key === hpxPalKey) return;
		hpxPalKey = key;
		hpxPalCPU.fill(0);
		if (h) { const lr = h.lowReal ?? h.low; hpxPalCPU[0] = h.lowReal ? 2 : 1; hpxPalCPU[1] = lod; hpxPalCPU[2] = h.sF; hpxPalCPU[3] = h.gF; for (let i = 0; i < 3; i++) hpxPalCPU[4 + i] = h.low[i] + (lr[i] - h.low[i]) * rk; hpxPalCPU[7] = rk; }
		device.queue.writeBuffer(worldPalBuf, 160, hpxPalCPU);
	}
	function ensureClimTex(url: string | null | undefined) {
		if (climTexView || climLoading || !url || hpxHy) return;   // EqualTiles の段彩の絵が在る間は気候場を取りに行かない
		climLoading = true;
		fetch(url).then(r => r.blob()).then(b => createImageBitmap(b, { premultiplyAlpha: "none" })).then(bm => {
			const tex = device.createTexture({ size: [bm.width, bm.height], format: "rgba8unorm",
				usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
			device.queue.copyExternalImageToTexture({ source: bm }, { texture: tex }, [bm.width, bm.height]);
			climTexView = tex.createView(); bm.close();
			rebuildBG0();   // globeBG/climBG が気候テクスチャを掴み直す
			rOpts.requestDraw?.();   // 到着フレームを一枚要求（静止中でも気候色へ差し替わる）
		}).catch(e => console.warn("[hypso] climate texture load failed (continuing with latitude approximation)", e));
	}
	// ユーザ COG アトラス（rgba8unorm・gadgets/cog.js が等経緯度 RGBA を渡す）。globe binding(6-7)/terrain group(2) binding(3-4)
	const cogBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // CogP: bbox(vec4f)+p(vec4f)
	let cogTexObj: GPUTexture | null = null, cogTexView: GPUTextureView | null = null, cogHas = 0, cogGeo: number[] | null = null, cogPair = 0, cogHalf = 0, cogSplitLon: number | null = null;   // cogGeo=[west,south,spanLon,spanLat]（f64 のまま＝packFrame の前計算用）
	function setCogTex(data: CogTexData | null | undefined) {
		if (cogTexObj) { cogTexObj.destroy(); cogTexObj = null; cogTexView = null; }
		cogHas = data ? 1 : 0;
		cogGeo = data ? [data.bboxLL[0], data.bboxLL[1], data.bboxLL[2] - data.bboxLL[0], data.bboxLL[3] - data.bboxLL[1]] : null;
		if (data) {
			const { rgba, w, h, bboxLL } = data;
			cogTexObj = device.createTexture({ size: [w, h], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
			// writeTexture の bytesPerRow は 256 の倍数が必須＝端数幅はパディングして書く（アトラスは通常 1024/2048 幅で無縁）
			const row = w * 4, pad = Math.ceil(row / 256) * 256;
			let src = new Uint8Array(rgba.buffer || rgba, rgba.byteOffset || 0, rgba.byteLength ?? rgba.length);
			if (pad !== row) {
				const padded = new Uint8Array(pad * h);
				for (let j = 0; j < h; j++) padded.set(src.subarray(j * row, (j + 1) * row), j * pad);
				src = padded;
			}
			device.queue.writeTexture({ texture: cogTexObj }, src, { bytesPerRow: pad }, { width: w, height: h });
			cogTexView = cogTexObj.createView();
			cogPair = data.pair ? 1 : 0; cogHalf = 0.5 / h;
			device.queue.writeBuffer(cogBuf, 0, new Float32Array([bboxLL[0], bboxLL[1], bboxLL[2] - bboxLL[0], bboxLL[3] - bboxLL[1], 1, cogPair, cogSplitU(), cogHalf]));
		} else {
			cogPair = 0;
			device.queue.writeBuffer(cogBuf, 0, new Float32Array(8));   // has=0
		}
		rebuildBG0();   // globeBG/climBG が COG テクスチャを掴み直す
	}
	// 見比べの境（経度）→窓の u（境なし＝2＝どの u も A 側）。境だけの変更は p.z の 4 バイトを書き直す（テクスチャは触らない）
	const cogSplitU = () => cogSplitLon == null || !cogGeo ? 2 : (cogSplitLon - cogGeo[0]) / cogGeo[2];
	function setCogSplit(lon: number | null) {
		cogSplitLon = Number.isFinite(lon) ? lon : null;
		if (cogHas) device.queue.writeBuffer(cogBuf, 24, new Float32Array([cogSplitU()]));
	}
	let elevTexObj: GPUTexture | null = null, elevTexView: GPUTextureView | null = null, elev: ElevState = { bounds: [0, 0, 1, 0], scale: 0, has: 0 }, terrain: TerrainMesh | null = null, elevStage: { tex: GPUTexture; a: ElevAtlasMeta; scale: number } | null = null;
	// 遠景層（far）＝近窓の外を受け持つ粗い R10 第2アトラス（terrain.js が深ズーム×チルトで常設）
	let farTexObj: GPUTexture | null = null, farTexView: GPUTextureView | null = null, far: FarState = { bounds: [0, 0, 1, 0], has: 0, edgeFade: 0 };
	let nearTexObj: GPUTexture | null = null, nearTexView: GPUTextureView | null = null, near: FarState = { bounds: [0, 0, 1, 0], has: 0, edgeFade: 0 };   // 近景層（1 セル・順 1a）
	let fine: FarState = { bounds: [0, 0, 1, 0], has: 0, edgeFade: 0 };   // 足元層（fine・2026-10-31）＝近景テクスチャの右半分（cx=1）。束縛は近景と同じ view＝作り直し不要
	// ?mem=1 台帳のGPU固定常駐（自前確保分の概算）：標高アトラス（近/舞台裏/遠）＋地形メッシュ＋MSAAターゲット
	let memAtlas = 0, memStage = 0, memFar = 0, memMesh = 0, memMsaa = 0;
	// フレームの外で GPU へ送る回数の累計（__perf().terr.sub・2026-11-07）：Galaxy の滑走で地形ありだと 1 フレームあたり約 1.7 回の余分な Queue::Submit が
	// あった（地形なし≈1）。何が送っているかを数で分ける：地面アトラスの合成（gndBake）・そのミップ（gndMip）・標高セルの GPU 再標本化（cellGpu）・CPU 書き（cellCpu）
	const subStat = { gndBake: 0, gndMip: 0, cellGpu: 0, cellCpu: 0 };
	let bg0: Record<string, GPUBindGroup> = null!;   // group(0) の5スロット bind group（elevTex/farTex 差し替えで作り直し）
	let bg0Atl: Record<string, GPUBindGroup> = null!;   // 地面アトラス合成パス用（アトラス自身を dummy にした bg0）
	// 地面アトラスの状態（rebuildBG0 が bind group に張る＝先に宣言・TDZ 回避）：w[i]＝{ tex, view, size, levels, win:[W,S,spanLon,spanLat], bytes }
	const gnd: { split: boolean; w: (GndWin | null)[]; n: number; key: string; tiles: number; bytes: number; rasterOn: boolean; fillsIn: boolean; faces: number } = { split: false, w: [null, null, null, null], n: 0, key: "", tiles: 0, bytes: 0, rasterOn: false, fillsIn: false, faces: 0 };   // faces＝直近合成で焼いた gint 面の層数（窓の和）   // 段は細かい順（前景/近/中/遠・前景は強いチルト時のみ）
	const gndPBuf = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // GndP/GGndP：w0..w3,p
	const rasSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8, addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });   // CLAMP＝隣接タイルの滲み防止
	const rasSamplerN = device.createSampler({ magFilter: "nearest", minFilter: "nearest", mipmapFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });   // raster-resampling:"nearest"（C4）＝拡大は最近傍・縮小は最近傍の mip
	function rebuildBG0() {
		elevTexView = elevTexObj ? elevTexObj.createView() : null;   // view は1回だけ作って使い回す（gint の bind group キャッシュも view 同一性で安定）
		farTexView = farTexObj ? farTexObj.createView() : null;
		nearTexView = nearTexObj ? nearTexObj.createView() : null;
		const view = (elev.has && elevTexView) ? elevTexView : dummyView;
		const farView = (far.has && farTexView) ? farTexView : dummyView;
		const nearView = (near.has && nearTexView) ? nearTexView : dummyView;
		bg0 = {}; bg0Atl = {};
		// 地面アトラスへ塗りを焼くパス用＝同じレイアウトだがアトラス自身（binding 6-8）は dummy：描き込み先のテクスチャを同じ同期スコープで
		// 読み取り側にも張ると「writable usage と別 usage の同居」で CommandBuffer ごと無効になる（実際に踏んだ 2026-09-21）
		for (const [name, idx] of Object.entries(SLOT)) bg0Atl[name] = device.createBindGroup({
			layout: bgl0, entries: [
				{ binding: 0, resource: { buffer: frameBuf, offset: idx * FRAME_SLOT, size: FRAME_SLOT } },
				{ binding: 1, resource: view }, { binding: 2, resource: elevSampler }, { binding: 3, resource: farView },
				{ binding: 4, resource: cogTexView || dummyView }, { binding: 5, resource: { buffer: cogBuf } },
				{ binding: 6, resource: dummyView }, { binding: 7, resource: dummyView }, { binding: 8, resource: dummyView },
				{ binding: 9, resource: { buffer: gndPBuf } }, { binding: 10, resource: rasSampler }, { binding: 11, resource: dummyView },
				{ binding: 12, resource: nearView }, { binding: 13, resource: envView }, { binding: 14, resource: envSampler },
				{ binding: 15, resource: gHArrView }, { binding: 16, resource: { buffer: gHIdxBuf } },
			],
		});
		for (const [name, idx] of Object.entries(SLOT)) bg0[name] = device.createBindGroup({
			layout: bgl0, entries: [
				{ binding: 0, resource: { buffer: frameBuf, offset: idx * FRAME_SLOT, size: FRAME_SLOT } },
				{ binding: 1, resource: view },
				{ binding: 2, resource: elevSampler },
				{ binding: 3, resource: farView },
				{ binding: 4, resource: cogTexView || dummyView },   // ユーザ COG（無ければ dummy＝Cog0P.p.x=0 ガード）
				{ binding: 5, resource: { buffer: cogBuf } },
				{ binding: 6, resource: gnd.w[0] ? gnd.w[0].view : dummyView },   // 地面アトラス（無ければ dummy＝GndP.p.x=0 ガード）
				{ binding: 7, resource: gnd.w[1] ? gnd.w[1].view : dummyView },
				{ binding: 8, resource: gnd.w[2] ? gnd.w[2].view : dummyView },
				{ binding: 9, resource: { buffer: gndPBuf } },
				{ binding: 10, resource: rasSampler },
				{ binding: 11, resource: gnd.w[3] ? gnd.w[3].view : dummyView },
				{ binding: 12, resource: nearView }, { binding: 13, resource: envView }, { binding: 14, resource: envSampler },
				{ binding: 15, resource: gHArrView }, { binding: 16, resource: { buffer: gHIdxBuf } },
			],
		});
		// globe（全球ハイプソ＝標高+気候）と terrain group(2)（気候）も同じ素材に依存＝一緒に作り直す
		globeBG = device.createBindGroup({ layout: bglGlobe, entries: [
			{ binding: 0, resource: { buffer: globeBuf } },
			{ binding: 1, resource: view },
			{ binding: 2, resource: elevSampler },
			{ binding: 3, resource: hpxHy?.view || climTexView || dummyView },
			{ binding: 4, resource: { buffer: worldPalBuf } },
			{ binding: 5, resource: farView },   // far床（farViewはbg0のbinding3と同じ実体＝無ければdummy）
			{ binding: 6, resource: cogTexView || dummyView },   // ユーザ COG（無ければ dummy＝CogP.p.x=0 ガード）
			{ binding: 7, resource: { buffer: cogBuf } },
			{ binding: 8, resource: gnd.w[0] ? gnd.w[0].view : dummyView },   // 地面アトラス（球の床）
			{ binding: 9, resource: gnd.w[1] ? gnd.w[1].view : dummyView },
			{ binding: 10, resource: gnd.w[2] ? gnd.w[2].view : dummyView },
			{ binding: 11, resource: { buffer: gndPBuf } },
			{ binding: 12, resource: gnd.w[3] ? gnd.w[3].view : dummyView },
			{ binding: 13, resource: gmView || dummyView },   // 地面の材質のランプ
			{ binding: 14, resource: rasSampler },   // 床の地面アトラス（ミップ・異方性）
		] });
		climBG = device.createBindGroup({ layout: bglClim, entries: [
			{ binding: 0, resource: hpxHy?.view || climTexView || dummyView },
			{ binding: 1, resource: elevSampler },
			{ binding: 2, resource: { buffer: worldPalBuf } },
			{ binding: 3, resource: gmView || dummyView },   // 地面の材質のランプ
		] });
	}
	rebuildBG0();
	// 差し替えた標高アトラスは即 destroy しない＝次のフレームの submit を待ってから返す。開いているフレームの encoder・前フレームの gintCtx（gint の焼き・点の pick）が
	// 古い view をまだ握っていると「Destroyed texture [4096x2048 R16Float] used in a submit」になる（Mac 実測 2026-10-26：建物を隠して引いた後に出た）
	const retired: GPUTexture[] = [];
	const retire = (t: GPUTexture) => { retired.push(t); };
	const mkAtlasTex = (W: number, H: number) => device.createTexture({ size: [W, H], format: "r16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });   // 生成時ゼロ初期化＝海。RENDER_ATTACHMENT＝GPU 再標本化の的（P1 step 1）・COPY_SRC＝検定の読み戻し
	function writeCell(tex: GPUTexture, cx: number, cy: number, data: Float32Array, cellRes: number) {
		subStat.cellCpu++;
		castRev++;   // 標高が変わる＝建物の足元（リフト）が変わる＝影の深度を描き直す
		// 計器 a（perf plan §1）：f16 変換と writeTexture 発行の時間を分けて terrain.js の upload 行へ渡す（?perf=1 の時だけ）
		const perf = (self as PerfSelf).__perfElev, t0 = perf ? performance.now() : 0;
		const half = f32ToF16(data);
		const t1 = perf ? performance.now() : 0;
		device.queue.writeTexture({ texture: tex, origin: { x: cx * cellRes, y: cy * cellRes } },
			half, { bytesPerRow: cellRes * 2 }, { width: cellRes, height: cellRes });
		if (perf) (self as PerfSelf).__perfElevLast = { f16: t1 - t0, write: performance.now() - t1 };
	}
	function setTerrainExag(k: number) {
		const m = Number.isFinite(+k) && +k > 0 ? +k : 1, r = m / exagMul;
		exagMul = m;
		if (elev.has) { elev.scale *= r; elev.exag = (elev.exag || 1) * r; }
		castRev++;   // 建物の足元（リフト）が変わる＝影の深度を描き直す
	}
	function atlasMeta(a: ElevAtlasMeta, scale: number) {
		const span = a.cellSpan || 10;
		elev = { bounds: [a.originLng, a.originLat, a.cellsX * span, a.cellsY * span], scale: scale * exagMul, exag: (a.exag || 1) * exagMul, has: 1, edgeFade: a.edgeFade || 0, liftBounds: a.liftBounds || null, neg: a.negative ? 1 : 0 };
		const G = Math.min(a.gMax || 1536, Math.max(768, 768 * Math.max(a.cellsX, a.cellsY)));   // gMax＝terrain.js が lowMem で 1024 に絞る（メッシュ 75→33.5MB）
		buildTerrainMesh(a.originLng, a.originLat, a.cellsX * span, a.cellsY * span, G);
	}
	function setElevationAtlas(a: ElevAtlasMeta, scale: number) {
		if (elevTexObj) retire(elevTexObj);
		elevTexObj = mkAtlasTex(a.cellsX * a.cellRes, a.cellsY * a.cellRes);
		memAtlas = a.cellsX * a.cellRes * a.cellsY * a.cellRes * 2;   // r16float=2B/texel
		atlasMeta(a, scale);
		rebuildBG0();
	}
	function setElevationCell(cx: number, cy: number, data: Float32Array | ElevCellSrc, cellRes: number) { if (elevTexObj) putCellAny(elevTexObj, cx, cy, data, cellRes); }
	function setElevationAtlasStage(a: ElevAtlasMeta, scale: number) {
		if (elevStage) retire(elevStage.tex);
		elevStage = { tex: mkAtlasTex(a.cellsX * a.cellRes, a.cellsY * a.cellRes), a, scale };
		memStage = a.cellsX * a.cellRes * a.cellsY * a.cellRes * 2;
	}
	function setElevationCellStage(cx: number, cy: number, data: Float32Array | ElevCellSrc, cellRes: number) { if (elevStage) putCellAny(elevStage.tex, cx, cy, data, cellRes); }
	function commitElevationStage() {
		if (!elevStage) return;
		if (elevTexObj) retire(elevTexObj);
		elevTexObj = elevStage.tex;
		memAtlas = memStage; memStage = 0;
		atlasMeta(elevStage.a, elevStage.scale);
		elevStage = null;
		rebuildBG0();
	}
	// ── 遠景層（far）アトラス ──：ダブルバッファ無し（R10 は LRU ヒットが常＝terrain.js 側コメント参照）。
	// メッシュは近窓と同じ単位格子を Frame.mesh（terrainFar slot）で遠窓へ伸ばす＝専用メッシュ不要。
	function setElevationAtlasFar(a: ElevAtlasMeta) {
		const span = a.cellSpan || 10;
		if (farTexObj) retire(farTexObj);
		farTexObj = mkAtlasTex(a.cellsX * a.cellRes, a.cellsY * a.cellRes);
		memFar = a.cellsX * a.cellRes * a.cellsY * a.cellRes * 2;
		far = { bounds: [a.originLng, a.originLat, a.cellsX * span, a.cellsY * span], has: 1, edgeFade: a.edgeFade || 0 };
		rebuildBG0();
	}
	function setElevationCellFar(cx: number, cy: number, data: Float32Array | ElevCellSrc, cellRes: number) { if (farTexObj) putCellAny(farTexObj, cx, cy, data, cellRes); }
	function clearElevationFar() {   // 深ズーム離脱＝GPU メモリを返す（10-16MB）
		if (!farTexObj) return;
		retire(farTexObj); farTexObj = null;
		far = { bounds: [0, 0, 1, 0], has: 0, edgeFade: 0 }; memFar = 0;
		rebuildBG0();
	}
	// ── 近景層（near）アトラス（順 1a）──：1 セル（1024²・2MB）。terrain.ts は焼けてから「elevAtlasNear → elevCellNear」を続けて送る＝張替えの平坦は無い。
	// has はセルが書けてから 1（主パスの discard は中身がある時だけ）。メッシュは近窓と同じ単位格子を Frame.mesh（terrainNear slot）で近景窓へ縮める
	function setElevationAtlasNear(a: ElevAtlasMeta) {
		const span = a.cellSpan || 0.25;
		if (nearTexObj) retire(nearTexObj);
		nearTexObj = mkAtlasTex(2 * a.cellsX * a.cellRes, a.cellsY * a.cellRes);   // 2 セル幅：右半分＝足元層（fine）の枠（シェーダは近景の u を 0.5 倍で引く）
		near = { bounds: [a.originLng, a.originLat, a.cellsX * span, a.cellsY * span], has: 0, edgeFade: a.edgeFade || 0 };
		fine.has = 0;   // テクスチャを作り直した＝足元層のセルは消えた（terrain.ts が張り直す）
		rebuildBG0();
	}
	function setElevationCellNear(cx: number, cy: number, data: Float32Array | ElevCellSrc, cellRes: number) {
		if (!nearTexObj) return;
		putCellAny(nearTexObj, cx, cy, data, cellRes);
		if (cx === 1) fine.has = fine.bounds[3] > 0 ? 1 : 0;   // 足元層（右半分）
		else if (!near.has) { near.has = 1; rebuildBG0(); }
	}
	function clearElevationNear() {
		if (!nearTexObj) return;
		retire(nearTexObj); nearTexObj = null;
		near = { bounds: [0, 0, 1, 0], has: 0, edgeFade: 0 }; fine = { bounds: [0, 0, 1, 0], has: 0, edgeFade: 0 };
		rebuildBG0();
	}
	// 足元層（fine）の窓：elevFineOn（窓）→ elevCellNear cx=1（中身）で has=1。elevFineOff＝has=0（テクスチャはそのまま）
	function setFineOn(d: { originLng: number; originLat: number; span: number; edgeFade?: number }) { fine = { bounds: [d.originLng, d.originLat, d.span, d.span], has: 0, edgeFade: d.edgeFade || 0 }; }
	function setFineOff() { fine.has = 0; }
	// ── 標高セルの GPU 再標本化（perf plan P1 step 1・2026-09-27）──
	// terrain.js が生タイルの記述子 { tile, mode:"down" } | { tile, mode:"crop", lng0, lat0, span } | { atlas, mode:"world", cx, cy } を渡し、
	// renderer が storage buffer（LRU＝同じ親 R10 から 64 セルを切る混成窓で 1 回の上げ）から fullscreen 三角形 1 発でセル矩形へ焼く
	// ＝JS の N² ループ（再標本化＋f16 変換）が描画スレッドから消える（残る費用＝生タイルの writeBuffer＝memcpy 1 回）。
	// CPU 経路（elevation.js・worldatlas.js）と同式＝門 t-elevcell（|Δ| ≤ f16 1ulp）。逃げ道 ?cpuelev=1（rOpts.cpuElev）＝記述子を CPU で焼く。
	// 生タイルの型が想定外（Int16/Float32 以外）・全球アトラスの寸法が N を割らない時も CPU へ退避＝絵は同じ。
	const gpuResample = !rOpts.cpuElev;
	const RS_SLOT = 256, RS_RING = 64, RS_BYTES = 112;   // uniform リング（dynamic offset・1 セル 1 スロット。submit 順で古いスロットの再利用が安全）
	let rs: ResampleRes | null = null;
	const rawLRU = new Map<RawTile, RawEntry>();   // tile(object) → { buf, bg, bytes, kind }（挿入順 LRU・バイト予算）
	let rawBytes = 0;
	const RAW_BUDGET = (rOpts.lowMem ? 16 : 64) << 20;   // R01 3600² Int16＝26MB・R10 2400²＝11.5MB
	function rsInit(): ResampleRes {
		if (rs) return rs;
		const mod = mkMod(ELEV_RESAMPLE_WGSL, "elevResample");
		const bgl = device.createBindGroupLayout({ entries: [
			{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: RS_BYTES } },
			{ binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } } ] });
		const pipe = device.createRenderPipeline({ label: "elevResample", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl] }),
			vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fs", targets: [{ format: "r16float" }] }, primitive: { topology: "triangle-list" } });
		const ubuf = device.createBuffer({ size: RS_SLOT * RS_RING, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const u32 = new Uint32Array(RS_BYTES / 4);
		rs = { pipe, bgl, ubuf, u32, f32: new Float32Array(u32.buffer), slot: 0 };
		return rs;
	}
	function rawBuf(tile: RawTile): RawEntry | null {   // 生タイルの storage buffer（LRU）。kind 0＝Int16Array・1＝Float32Array。他＝null（CPU へ）
		const hit = rawLRU.get(tile);
		if (hit) { rawLRU.delete(tile); rawLRU.set(tile, hit); hit.fresh = 0; return hit; }
		const d = tile.data, kind = d instanceof Int16Array ? 0 : d instanceof Float32Array ? 1 : -1;
		if (kind < 0) return null;
		let src = d, bytes = d.byteLength;
		if (bytes & 3) { src = new Int16Array(d.length + 1); (src as Int16Array).set(d); bytes = src.byteLength; }   // 奇数個の Int16＝4B 境界へ詰め物（稀）
		const r = rsInit();
		const buf = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(buf, 0, src.buffer, src.byteOffset, bytes);
		const bg = device.createBindGroup({ layout: r.bgl, entries: [{ binding: 0, resource: { buffer: r.ubuf, offset: 0, size: RS_BYTES } }, { binding: 1, resource: { buffer: buf } }] });
		const e = { buf, bg, bytes, kind, fresh: bytes };
		rawLRU.set(tile, e); rawBytes += bytes;
		for (const [k, v] of rawLRU) { if (rawBytes <= RAW_BUDGET || k === tile) break; rawLRU.delete(k); rawBytes -= v.bytes; v.buf.destroy(); }
		return e;
	}
	const atlasViews = new WeakMap<GPUTexture, GPUTextureView>();
	const viewOf = (tex: GPUTexture) => { let v = atlasViews.get(tex); if (!v) { v = tex.createView(); atlasViews.set(tex, v); } return v; };
	function resampleCell(tex: GPUTexture, cx: number, cy: number, N: number, src: ElevCellSrc): boolean {   // 戻り＝true（GPU で焼いた）／false（CPU 経路へ）
		if (!gpuResample) return false;
		const r = rsInit(), u = r.u32, f = r.f32;
		if (!packResampleParams(u, f, src, cx, cy, N)) return false;   // 係数の詰め＝elevcell.ts（gl と同じ正本）
		subStat.cellGpu++;
		const e = rawBuf(src.tile || src.atlas!);
		if (!e) return false;
		castRev++;   // 標高が変わる＝建物の足元（リフト）が変わる＝影の深度を描き直す（writeCell と同じ）
		u[2] = e.kind;
		const slot = r.slot; r.slot = (slot + 1) % RS_RING;
		device.queue.writeBuffer(r.ubuf, slot * RS_SLOT, u.buffer, 0, RS_BYTES);
		const enc = device.createCommandEncoder();
		const pass = enc.beginRenderPass({ colorAttachments: [{ view: viewOf(tex), loadOp: "load", storeOp: "store" }] });
		pass.setViewport(cx * N, cy * N, N, N, 0, 1); pass.setScissorRect(cx * N, cy * N, N, N);
		pass.setPipeline(r.pipe); pass.setBindGroup(0, e.bg, [slot * RS_SLOT]); pass.draw(3); pass.end();
		device.queue.submit([enc.finish()]);
		if ((self as PerfSelf).__perfElev) (self as PerfSelf).__perfElevLast = { f16: 0, write: 0, gpu: 1, raw: e.fresh };   // 計器 a：GPU 経路＝f16/write なし・raw＝この呼びで上げた生タイルのバイト（LRU ヒットは 0）
		return true;
	}
	const cpuCell = cpuResampleCell;
	function putCellAny(tex: GPUTexture, cx: number, cy: number, data: Float32Array | ElevCellSrc, N: number) {   // data＝Float32Array（従来・CPU 済み）か生タイルの記述子（mode あり）
		if (data && (data as ElevCellSrc).mode) { if (!resampleCell(tex, cx, cy, N, data as ElevCellSrc)) writeCell(tex, cx, cy, cpuCell(data as ElevCellSrc, N), N); }
		else writeCell(tex, cx, cy, data as Float32Array, N);
	}
	// 検定用（t-elevcell）：アトラス（near/stage/far）のセルを Float32（南上げ・row0=南）で読み戻す
	async function readElevCell(which: string, cx: number, cy: number, N: number): Promise<Float32Array | null> {
		const tex = which === "far" ? farTexObj : which === "stage" ? (elevStage && elevStage.tex) : elevTexObj;
		if (!tex) return null;
		const bpr = Math.ceil(N * 2 / 256) * 256;
		const buf = device.createBuffer({ size: bpr * N, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		const enc = device.createCommandEncoder();
		enc.copyTextureToBuffer({ texture: tex, origin: { x: cx * N, y: cy * N } }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: N }, { width: N, height: N });
		device.queue.submit([enc.finish()]);
		await new Promise(res => setTimeout(res, 0));   // readback と同じ WebKit 轍の予防
		await buf.mapAsync(GPUMapMode.READ);
		const src = new Uint8Array(buf.getMappedRange()), out = new Float32Array(N * N);
		for (let y = 0; y < N; y++) { const row = new Uint16Array(src.buffer, src.byteOffset + y * bpr, N); for (let x = 0; x < N; x++) out[y * N + x] = f16ToF32(row[x]); }
		buf.unmap(); buf.destroy();
		return out;
	}
	// 地形メッシュ＝単位格子 [0,1]²（G だけに依存）。窓の原点/幅は uniform（u_mesh＝Frame.mesh）で渡す
	// ＝標高アトラスの窓替え（パンのたびの atlasMeta）でメッシュを作り直さない。旧実装は毎回 lon/lat を
	// 焼いた頂点配列(G=1536 で 18.9MB)＋index(56.5MB)を作って GPU へ上げ直しており、広域×高チルトの
	// パンで「1窓替えごとに 75MB の GPU バッファ再確保」＝GPUメモリが単調に膨れる主因（GL 版 295c1e5 と同処置）。
	// G が変わる時だけ作り直す＝実質「起動時に一度」。頂点は uv 不変なので mesh 更新は Float32×4 の uniform だけ。
	// 地形メッシュの生成は時間で切る（terrainMeshSliced）：G=1024 で uv＋index 33MB＝JS の 7M 回の書きと memcpy が最初の描画を 1〜2 秒止めていた
	// （タブレット 2026-11-05）。初回は粗い格子（TERR_G0）で即描き、本番の G は setTimeout の細切れ（TERR_SLICE_MS）で作って出来たら差し替える。
	// G が変わる時（窓の形）も同じ＝今の格子（単位格子＝窓へ伸ばすだけ）で描き続ける。?terrsync=1（rOpts.terrSync）＝従来の同期。差し替えの絵を頼める host（requestDraw）が無い＝描画は呼び手の都度（検定の頁・切り出し）＝同期で作る（絵が後から変わらない）
	const TERR_G0 = 256, TERR_SLICE_MS = 6;
	let meshJob: { G: number; mesh: number[]; it: ReturnType<typeof terrainMeshSliced> } | null = null;
	function buildTerrainMesh(oLng: number, oLat: number, spanLng: number, spanLat: number, G: number) {
		const mesh = [oLng, oLat, spanLng, spanLat];
		if (terrain && terrain.G === G) { terrain.mesh = mesh; meshJob = null; return; }
		if (rOpts.terrSync || !rOpts.requestDraw || G <= TERR_G0) { meshJob = null; uploadTerrainMesh(terrainGridUV(G), buildChunkIndex(G), G, mesh); return; }
		if (!terrain) uploadTerrainMesh(terrainGridUV(TERR_G0), buildChunkIndex(TERR_G0), TERR_G0, mesh);   // 先に粗い格子で描く（最初のフレーム）
		else terrain.mesh = mesh;   // 今の格子を新しい窓へ伸ばして描き続ける
		if (meshJob && meshJob.G === G) { meshJob.mesh = mesh; return; }   // 同じ G を作成中＝窓だけ更新
		const job = meshJob = { G, mesh, it: terrainMeshSliced(G) };
		const run = () => {
			if (meshJob !== job) return;   // 取り消し（別の G・dispose・同期で作った）
			if (job.it.step(TERR_SLICE_MS)) { setTimeout(run, 0); return; }
			meshJob = null;
			const r = job.it.result();
			uploadTerrainMesh(r.uv, r, G, job.mesh);
			rOpts.requestDraw?.();
		};
		setTimeout(run, 0);
	}
	function uploadTerrainMesh(uv: Float32Array, { idx, chunks }: { idx: Uint32Array; chunks: TerrainChunk[] }, G: number, mesh: number[]) {
		if (terrain) { terrain.vbo.destroy(); terrain.ibo.destroy(); terrain.coarse?.ibo.destroy(); }
		const vbo = device.createBuffer({ size: uv.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		const ibo = device.createBuffer({ size: idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(vbo, 0, uv);
		device.queue.writeBuffer(ibo, 0, idx);
		memMesh = uv.byteLength + idx.byteLength;
		// 粗い index（?terrcoarse=S）＝同じ頂点を S おきに結ぶ（三角形 1/S²）。本番の格子が出来た時だけ（粗い起動格子 TERR_G0 には要らない）。
		// G=1024・S=4 で 0.8MB＝JS 数 ms＝本番の 25MB の上げと同じ回で済ます
		let coarse: TerrainIndex | null = null;
		const S = rOpts.terrCoarse! | 0;
		if (S > 1 && G > TERR_G0) {
			const c = buildChunkIndex(G, undefined, S);
			const ibo2 = device.createBuffer({ size: c.idx.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
			device.queue.writeBuffer(ibo2, 0, c.idx);
			memMesh += c.idx.byteLength;
			coarse = { ibo: ibo2, count: c.idx.length, chunks: c.chunks };
		}
		terrain = { vbo, ibo, count: idx.length, G, mesh, chunks, coarse };
	}
	// 地形チャンクのカリング（perf plan P4 step B）：可視チャンクの区間だけ drawIndexed。?terrlod=0（rOpts.terrLod===false）＝従来の全量 1 draw
	let TERR_LOD = rOpts.terrLod !== false;   // set("terrLod", bool) で実行時切替（門 t-terrcull＝同じ絵の A/B）
	// 建物メッシュの描画の計器（?hud=1 の 30 秒ログ・__perf().meshDraw・2026-11-08）：直近フレームの束の総数／描いた／視野外／LOD で 0／伏せた区・三角形数・前パス・輪郭
	const meshStat = { of: 0, drawn: 0, cull: 0, lod0: 0, hidden: 0, tris: 0, pre: 0, sil: 0, shed: 0, fs: 0, fast: 0 };   // fast＝速い道（MESH_TEX_FAST_WGSL）で描いた模型の束の数   // fs＝このフレームは軽いピクセルシェーダ（?meshlitefs）で描いた
	const terrStat: Record<string, Required<ChunkStats>> = { near: { drawn: 0, of: 0 }, far: { drawn: 0, of: 0 }, fine: { drawn: 0, of: 0 }, foot: { drawn: 0, of: 0 } };   // fine＝近景層のパス・foot＝足元層のパス   // ?perf=1／HUD の物差し（renderworker が mem テレメトリに載せる）
	// このフレームで結ぶ index＝本番（terrain）か粗い方（terrain.coarse）。draw() の頭で選ぶ（opts.moving＝動いている間・rOpts.terrCoarseAlways＝常に）
	let terrIx: TerrainIndex = { ibo: null as unknown as GPUBuffer, count: 0, chunks: [] }, terrCoarseOn = 0;   // terrCoarseOn＝粗い方で描いた（HUD／__perf の terr.coarse）
	const pickTerrIx = (moving: boolean) => { const c = terrain?.coarse; terrCoarseOn = c && (moving || rOpts.terrCoarseAlways) ? rOpts.terrCoarse! | 0 : 0; terrIx = terrCoarseOn ? c! : terrain!; };
	const terrRuns = (mesh: ArrayLike<number>, st: CameraState, which: string): number[][] => TERR_LOD ? visibleChunkRuns(terrIx.chunks, mesh, st, elev.scale, terrStat[which]) : (terrStat[which].drawn = terrStat[which].of = terrIx.chunks.length, [[0, terrIx.count]]);

	// --- 建物メッシュ（LOD2 等）（gl/renderer.js setMeshSet/setMeshVis/meshBboxVisible の移植）---
	// meshes: key("区名#i") → { vbo(pos), nbo(normal), ibo, count, origin, bbox, ward, lodH, lodCounts, two }
	// meshMasks: 区名 → { ward, rev, tex(r8unorm 被覆マスク), bbox }（基図建物 FS が uv 参照して footprint を伏せる）
	// ward/rev＝buildMaskBG のシグネチャ（どの区のどの版か）。rev は writeTexture ごとに全体通しの連番＝作り直した区とも衝突しない
	const meshes = new Map<string, MeshBatch>();
	const classify = createClassifyGPU(device, format, DEPTH, BLEND, RZ);   // 面の貼り付け（set("classify"・"classifyStyle")）＝メッシュの後・夜面の前に main パスの中で描く
	const meshKeep2d = () => { for (const p of meshes.values()) if (p.keep2d) return true; return false; };   // 真俯瞰でも描くバッチがあるか
	const meshMasks = new Map<string, MeshMask>();
	let maskRevSeq = 0;
	const meshHidden = new Set<string>();
	const maskSampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" });
	// 模型のテクスチャ（glb 直読み）：ミップ＝GPU 生成（レベルごとに全画面三角形でブリット）・三線形＋異方性 8・repeat。無しは白 1x1（頂点色だけ）
	const texSampler = device.createSampler({ magFilter: "linear", minFilter: "linear", mipmapFilter: "linear", maxAnisotropy: 8, addressModeU: "repeat", addressModeV: "repeat" });
	let mipPipe: GPURenderPipeline | null = null, mipSampler: GPUSampler | null = null;
	let atlClear: GPURenderPipeline | null = null;
	function atlClearPipe(): GPURenderPipeline {   // 地面アトラスの矩形を透明に戻す（scissor の中だけ・混ぜない）
		if (atlClear) return atlClear;
		const mod = mkMod(`@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32((i << 1u) & 2u) * 2.0 - 1.0, f32(i & 2u) * 2.0 - 1.0, 0.0, 1.0); }
@fragment fn fs() -> @location(0) vec4f { return vec4f(0.0); }`, "atlasClear");
		return atlClear = device.createRenderPipeline({ label: "atlasClear", layout: "auto", vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }, primitive: { topology: "triangle-list" } });
	}
	function genMips(tex: GPUTexture, levels: number, into?: GPUCommandEncoder, rects: number[][] | null = null) {   // into＝呼び手のエンコーダへ足す（submit しない・地面アトラスの合成と同じ 1 回に）
		subStat.gndMip++;   // rgba8unorm・level0 書き込み済み → 1..levels-1 を順に半分へ（queue 順＝copyExternalImageToTexture の後に走る）
		if (!mipPipe) {
			const mod = device.createShaderModule({ code: `@group(0) @binding(0) var s: sampler; @group(0) @binding(1) var t: texture_2d<f32>;
struct VO { @builtin(position) p: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> VO { var o: VO; let x = f32((i << 1u) & 2u); let y = f32(i & 2u); o.uv = vec2f(x, 1.0 - y); o.p = vec4f(x * 2.0 - 1.0, y * 2.0 - 1.0, 0.0, 1.0); return o; }
@fragment fn fs(in: VO) -> @location(0) vec4f { return textureSample(t, s, in.uv); }` });
			mipPipe = device.createRenderPipeline({ label: "mip", layout: "auto", vertex: { module: mod, entryPoint: "vs" }, fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm" }] }, primitive: { topology: "triangle-list" } });
			mipSampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });
		}
		const enc = into ?? device.createCommandEncoder();
		for (let i = 1; i < levels; i++) {
			if (rects) { const n = Math.max(1, tex.width >> i); rects = rects.map(q => mipRect(q, n)); }   // 変わった矩形だけ作り直す
			const bg = device.createBindGroup({ layout: mipPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: mipSampler! }, { binding: 1, resource: tex.createView({ baseMipLevel: i - 1, mipLevelCount: 1 }) }] });
			const pass = enc.beginRenderPass({ colorAttachments: [{ view: tex.createView({ baseMipLevel: i, mipLevelCount: 1 }), loadOp: rects ? "load" : "clear", storeOp: "store" }] });
			pass.setPipeline(mipPipe); pass.setBindGroup(0, bg);
			if (rects) for (const q of rects) { pass.setScissorRect(q[0], q[1], q[2], q[3]); pass.draw(3); } else pass.draw(3);
			pass.end();
		}
		if (!into) device.queue.submit([enc.finish()]);
	}
	// 模型のテクスチャは rgba8unorm で持ち（mips の生成は今までどおり表示空間）、標本化は rgba8unorm-srgb ビュー＝FS が受けるのはリニア（#46 段 0・出口で srgbEncode）
	const SRGB_VIEW: GPUTextureViewDescriptor = { format: "rgba8unorm-srgb" };
	// 模型の既定テクスチャ（1×1）：baseColor＝白（sRGB）・MR＝白（G=粗さ 1・B=金属 1＝factor がそのまま効く・リニア）・法線＝(128,128,255)＝恒等（リニア）・AO＝白（リニア）・発光＝白（sRGB・factor がそのまま）
	const tex1 = (rgba: number[], srgb: boolean): MeshTex => { const t = device.createTexture({ size: [1, 1], format: "rgba8unorm", viewFormats: ["rgba8unorm-srgb"], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }); device.queue.writeTexture({ texture: t }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]); return { tex: t, view: t.createView(srgb ? SRGB_VIEW : undefined) }; };
	const whiteTex = tex1([255, 255, 255, 255], true), mrTex1 = tex1([255, 255, 255, 255], false), nrmTex1 = tex1([128, 128, 255, 255], false), occTex1 = tex1([255, 255, 255, 255], false), emTex1 = tex1([255, 255, 255, 255], true);
	const TEX_DEF = [whiteTex, mrTex1, nrmTex1, occTex1, emTex1];   // 並び＝bglPlTex5 の binding 1..5（tex, texMR, texN, texOcc, texEm）・sRGB は baseColor と発光だけ
	const TEX_SRGB = [true, false, false, false, true];
	function meshTexture(t: MeshTexSrc | null | undefined, srgb = true): MeshTex | null {   // ImageBitmap か {rgba,w,h} → { tex, view }（無ければ null）。glTF の uv 原点＝画像左上＝copyExternalImageToTexture と一致
		if (!t) return null;
		const w = t.bitmap ? t.bitmap.width : t.w, h = t.bitmap ? t.bitmap.height : t.h;
		const levels = 1 + Math.floor(Math.log2(Math.max(w, h)));
		const tex = device.createTexture({ size: [w, h], mipLevelCount: levels, format: "rgba8unorm", viewFormats: ["rgba8unorm-srgb"], usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
		if (t.bitmap) device.queue.copyExternalImageToTexture({ source: t.bitmap }, { texture: tex }, [w, h]);
		else device.queue.writeTexture({ texture: tex }, t.rgba, { bytesPerRow: w * 4, rowsPerImage: h }, [w, h]);
		if (levels > 1) genMips(tex, levels);
		return { tex, view: tex.createView(srgb ? SRGB_VIEW : undefined) };
	}
	function metaTexture(t: MeshTexSrc | null): MeshTex {   // property texture＝値の画像（mip 無し・リニアのまま・NEAREST で読む）
		if (!t) return mrTex1;
		const w = t.bitmap ? t.bitmap.width : t.w, h = t.bitmap ? t.bitmap.height : t.h;
		const tex = device.createTexture({ size: [w, h], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
		if (t.bitmap) device.queue.copyExternalImageToTexture({ source: t.bitmap }, { texture: tex }, [w, h]);
		else device.queue.writeTexture({ texture: tex }, t.rgba, { bytesPerRow: w * 4, rowsPerImage: h }, [w, h]);
		return { tex, view: tex.createView() };
	}
	// ── 模型の素の束の速い道（MESH_TEX_FAST_WGSL・2026-11-11）の下調べ（転送の時に 1 回・頂点色／法線を書き換えた時にやり直す）
	const srgbEnc1 = (x: number): number => x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
	function flatColOf(col: Uint8Array | null | undefined, srgb: boolean): Float32Array | null {   // 束の頂点色が 1 色ならその色（表示空間）＝FS の画素ごとの sRGB 符号化を省く。α は不透明の束では読まない
		if (!col || col.length < 4) return null;
		const r = col[0], g = col[1], b = col[2];
		for (let i = 4; i < col.length; i += 4) if (col[i] !== r || col[i + 1] !== g || col[i + 2] !== b) return null;
		return srgb ? Float32Array.of(r / 255, g / 255, b / 255) : Float32Array.of(srgbEnc1(r / 255), srgbEnc1(g / 255), srgbEnc1(b / 255));
	}
	const noRibbon = (nrm: Int8Array): boolean => { for (let i = 3; i < nrm.length; i += 4) if (nrm[i] < 0) return false; return true; };   // glTF の線のリボン（法線の 4 バイト目が負）は頂点を画面で広げる＝速い道の VS に無い
	const fastTried = new Set<string>();
	const psId = new WeakMap<object, number>(); let psN = 0;
	function fastPipeOf(PS: typeof P, key: "meshTexFast" | "meshTexFastCull" = "meshTexFast"): GPURenderPipeline | null {   // 速い道のパイプライン＝要る束が初めて出た時に裏で作る（起動の暖機に足さない）。出来るまで null＝その間は従来の meshTex で描く（絵は同じ）
		if (pipeMade(PS, key)) return PS[key];
		if (pipePending(PS, key)) return null;
		if (!psId.has(PS)) psId.set(PS, ++psN);
		const tk = `${psId.get(PS)}.${key}`;
		if (fastTried.has(tk)) return PS[key];   // Async が失敗した＝同期生成へ落ちる（pipeset の作法）
		fastTried.add(tk);
		warmPipesBg(PS, device, [key], () => rOpts.requestDraw?.());
		return pipeMade(PS, key) ? PS[key] : null;
	}
	const frontAll = (p: MeshBatch, eye: ArrayLike<number>): boolean => {   // 束の全頂点が地平線の手前（MESH_WGSL の front＝dot(dir, eye)−1 ≥ 0）か＝FS の front の discard が要らない束。bbox の中心からの角半径で保守的に
		const e2 = eye[0] * eye[0] + eye[1] * eye[1] + eye[2] * eye[2];
		if (e2 < 1) return true;   // 目が球の中＝front は常に 1
		const b = p.bbox; if (!(b[2] >= b[0] && b[3] >= b[1])) return false;
		const c = lonlatTo3D((b[0] + b[2]) / 2, (b[1] + b[3]) / 2), el = Math.sqrt(e2);
		const th = Math.acos(Math.max(-1, Math.min(1, (c[0] * eye[0] + c[1] * eye[1] + c[2] * eye[2]) / el))) + Math.hypot(b[2] - b[0], b[3] - b[1]) * (Math.PI / 360) + 0.005;   // ＋半対角（経度は縮めない＝広め）＋測地⇄β の差と丸めの余裕
		return th < Math.PI / 2 && el * Math.cos(th) > 1;
	};
	function meshTexBG(texs: (MeshTex | null)[], paint: MeshTex | null = null, drape: MeshTex | null = null): GPUBindGroup {   // 5 枚（無い所は既定）＋塗る絵（無ければ重ねる絵：同じ枠）→ group(3)
		return device.createBindGroup({ layout: bglPlTex5, entries: [{ binding: 0, resource: texSampler }, ...texs.map((t, i) => ({ binding: i + 1, resource: (t || TEX_DEF[i]).view })), { binding: PAINT_BINDING, resource: (paint || drape || mrTex1).view }] });
	}
	// ── imagery draped on meshes (set "meshDrape": Cesium3DTileset.imageryLayers) ── one picture per id over a geographic window; the batches that name it
	// (set "meshImagery") read it by their pixel's place (drapeW). The window's plane map is made here in double (drapeMap, the same as gl).
	// The picture takes the paint picture's binding (16 sampled textures per stage): a batch with a paint picture shows no drape
	const drapes = new Map<string, { t: MeshTex; map: DrapeMap }>();
	const drapeOf = (p: MeshBatch) => (p.imagery && !p.paint ? drapes.get(p.imagery) : undefined) ?? null;
	function texBGOf(p: MeshBatch): GPUBindGroup | null {   // the batch's group(3), made again when its drape picture changed
		const d = drapeOf(p)?.t ?? null;
		if (p.texs && (p.texBGDrape ?? null) !== d) { p.texBG = meshTexBG(p.texs, p.paint ?? null, d); p.texBGDrape = d; }
		return p.texBG;
	}
	// ── 地面アトラス（RTT ドレープ・2026-09-21）＝ラスタ基図 → ベクタ塗り（3D 時）→ ラスタ重ね を 3 段窓（近/中/遠）へ合成し、地形・球・塗りの
	// FS が gndMix0 で画素標本化する（gl/renderer.js と対）。合成は鍵（窓・ラスタ rev・シーン rev・ゲート）が変わった時だけ＝別エンコーダで
	// main パスより先に submit → mips。raster.js の契約：rasterTex/rasterMesh/rasterFree/setRasterDraws（rd={rev,hideFills,layers}）
	let rasterDraws: RasterDraws | null = null, memRaster = 0, sceneRev = 0;
	let rasAtlasPipe: GPURenderPipeline | null = null, atlasFillPipe: GPURenderPipeline | null = null, atlasFillPipeMD: GPURenderPipeline | null = null;   // MD＝md シーンの塗り（頂点はプール＋origins）
	let atlasFootPipe: GPURenderPipeline | null = null, atlasFootPipeMD: GPURenderPipeline | null = null;   // 間引きの足元（classic／md）
	// 地面の絵へ焼く md の塗り（3 か所）の「タイルの中の座標」の版（tilelocal.ts）＝同じシェーダに mdFillQWgsl・group(3) は paint 表＋位置の格子・頂点は fillQ
	const atlQPipes = new Map<string, GPURenderPipeline>();
	const atlQPipe = (key: string, src: string, g2: GPUBindGroupLayout): GPURenderPipeline => {
		let p = atlQPipes.get(key);
		if (!p) { const mod = mkMod(mdFillQWgsl(src, "AFOut", key), key); atlQPipes.set(key, p = device.createRenderPipeline({ label: key, layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, g2, bglPtQ] }), vertex: { module: mod, entryPoint: "vs", buffers: MD_FILLQ_BUFS },
			fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] }, primitive: { topology: "triangle-list" } })); }
		return p;
	};
	/** md の塗りの束ごとに、頂点の形（q）が変わる時だけパイプライン・group(3)・頂点バッファを替える（false を返したら描かない＝位置の格子がまだ無い） */
	const atlUse = (pass: GPURenderPassEncoder, st: { q: boolean | null }, q: boolean, plain: GPURenderPipeline, qp: () => GPURenderPipeline): boolean => {
		if (st.q === q) return true;
		if (q && !md!.ptQBG) return false;
		st.q = q;
		pass.setPipeline(q ? qp() : plain);
		pass.setBindGroup(3, q ? md!.ptQBG! : ptBG());
		pass.setVertexBuffer(0, q ? md!.fillQ.buf! : md!.fillV.buf!);
		return true;
	};
	const atlBuf = device.createBuffer({ size: RAS_SLOT * 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // AtlP：窓 4×スロット 3（base/main/user）×ゲート 2＝24 枠
	const atlBG = device.createBindGroup({ layout: bglRasP, entries: [{ binding: 0, resource: { buffer: atlBuf, offset: 0, size: 32 } }] });
	const atlCPU = new Float32Array(RAS_SLOT / 4 * 48);   // 48＝24 枠 × 2（経度 ±180° を越える窓は 1 周ずらした写しも焼く）
	function rasterTex(bitmap: ImageBitmap): RasterTexH {
		const w = bitmap.width, h = bitmap.height, levels = 1 + Math.floor(Math.log2(Math.max(w, h)));
		const tex = device.createTexture({ size: [w, h], mipLevelCount: levels, format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
		device.queue.copyExternalImageToTexture({ source: bitmap }, { texture: tex }, [w, h]);   // 行0＝北＝メッシュ v=0・premultipliedAlpha 既定 false＝合成 FS が α を掛ける
		if (levels > 1) genMips(tex, levels);
		const bytes = Math.round(w * h * 4 * 4 / 3);
		memRaster += bytes;
		const view = tex.createView();
		const h_: RasterTexH = { kind: "tex", tex, bg: device.createBindGroup({ layout: bglPlTex, entries: [{ binding: 0, resource: rasSampler }, { binding: 1, resource: view }] }), bgN: null, bytes, w, h };
		h_.bgOf = (nearest: boolean) => nearest ? (h_.bgN ||= device.createBindGroup({ layout: bglPlTex, entries: [{ binding: 0, resource: rasSamplerN }, { binding: 1, resource: view }] })) : h_.bg;   // nearest の束は要る時に 1 回
		return h_;
	}
	function rasterMesh({ pos, uv, idx }: { pos: Float32Array; uv: Float32Array; idx: Uint16Array }): RasterMeshH {
		const bPos = makeBuf(pos, GPUBufferUsage.VERTEX), bUv = makeBuf(uv, GPUBufferUsage.VERTEX), bIdx = makeBuf(idx, GPUBufferUsage.INDEX);
		const bytes = pos.byteLength + uv.byteLength + idx.byteLength;
		memRaster += bytes;
		return { kind: "mesh", bPos, bUv, bIdx, count: idx.length, bufs: [bPos, bUv, bIdx], bytes };
	}
	// 破棄は次フレームの冒頭（前フレームの submit の後）へ遅延＝記録済み・未 submit のコマンドが参照するテクスチャを destroy しない保険
	const rasFreeQ: (RasterTexH | RasterMeshH)[] = [];
	function rasterFree(h: RasterTexH | RasterMeshH | null | undefined) { if (!h) return; rasFreeQ.push(h); memRaster -= h.bytes || 0; }
	function rasterFlushFree() { for (const h of rasFreeQ) { if (h.kind === "tex") h.tex.destroy(); else for (const b of h.bufs) b.destroy(); } rasFreeQ.length = 0; }
	function setRasterDraws(rd: RasterDraws | null) { rasterDraws = rd; }
	function writeGndP() {
		const f = new Float32Array(20);
		for (let i = 0; i < 4; i++) { const a = i < gnd.n ? gnd.w[i] : null; f[i * 4] = a ? a.win[0] : 0; f[i * 4 + 1] = a ? a.win[1] : 0; f[i * 4 + 2] = a ? a.win[2] : 1; f[i * 4 + 3] = a ? a.win[3] : 1; }
		f[16] = gnd.n;
		f[17] = gnd.n && gnd.split ? splitPos * canvas.width : -1;   // 分割（Cesium の ImageryLayer.splitDirection）の画面 x（device px）｜-1＝なし＝窓は左右の半分に焼いてある
		device.queue.writeBuffer(gndPBuf, 0, f);
	}
	function gndAlloc(size: number): GndWin {
		const levels = 1 + Math.floor(Math.log2(size));
		const tex = device.createTexture({ size: [size, size], mipLevelCount: levels, format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST });
		const bytes = Math.round(size * size * 4 * 4 / 3);
		gnd.bytes += bytes;
		return { sig: "", elev: -1, tiles: 0, faces: 0, base: "", rel: [], fil: [], rects: null, tex, view: tex.createView(), view0: tex.createView({ baseMipLevel: 0, mipLevelCount: 1 }), size, levels, win: [0, 0, 1, 1], bytes };
	}
	function gndFree1(a: GndWin | null) { if (!a) return; a.tex.destroy(); gnd.bytes -= a.bytes; }
	let groundHook: GroundHook | null = null, groundSig: (() => string) | null = null, groundAny: (() => boolean) | null = null;   // gint の面を窓へ焼くフック（renderworker が bakeFaces/bakeSig を結線）：fn(cam, { enc, view, size, win, index })・sig()＝合成鍵
	function setGroundHook(fn: GroundHook | null | undefined, sig: (() => string) | null | undefined, any?: (() => boolean) | null) { groundHook = fn || null; groundSig = sig || null; groundAny = any || null; }   // any＝焼く面を持ち得るか（無ければ窓ごと・矩形だけの焼き直しができる）
	// 合成の入口（draw の Frame 書込の後・main パスより先）。fillsIn＝3D（地形あり）＝塗りはアトラス側へ（直描きは伏せる）。
	// 窓は packFrame（gnd0..2 の係数）が先に読む＝prepareGround で確定し、composeGround で描く（同じフレーム）
	function prepareGround(cam: CameraPose, fillsIn: boolean, slots: string[]): GroundJob | null {
		const rasterOn = !!(rasterDraws && rasterDraws.layers.length);
		const wantFills = fillsIn && !(rasterOn && rasterDraws!.hideFills);
		gnd.rasterOn = rasterOn; gnd.fillsIn = fillsIn;
		const hook = fillsIn && groundHook;   // gint の面（3D＝地面アトラス側）
		const reliefOn = groundRelief.length > 0 && groundShow.length > 0;   // GPU の陰影・段彩（2026-12-18）も地面アトラスへ焼く＝画像タイル層と同じく窓を作る
		if (!rasterOn && !wantFills && !hook && !reliefOn) { gndTileJob = null; gnd.split = false; if (gnd.n) { gnd.n = 0; gnd.key = ""; for (const a of gnd.w) if (a) a.sig = ""; gnd.tiles = 0; writeGndP(); } return null; }
		gnd.split = rasterOn && rasterDraws!.layers.some(l => l.split);   // 左右に分けて焼く層がある（rev の署名に split が入る＝変われば焼き直し）
		const wins = groundWindows(cam, canvas.width, canvas.height, far.has ? far.maxElev || 0 : 0);
		const seaOff = cam.zoom < sea.minzoom, baseA = view.baseAlpha ?? 1;
		// 利用者の vector の塗り（段 8⑤）＝基図の塗りの後・gint の面の前。ラスタ基図の hideFills と基図の濃さ（baseAlpha）には従わない（gl/renderer.js と同じ）
		const userIn = fillsIn && slots.indexOf("user") >= 0, baseSlots = userIn ? slots.filter(x => x !== "user") : slots;
		const foot = wantFills ? footMasks(cam) : [];
		// タイル単位の地面の色の絵（bakeGroundCols）が読む中身と鍵。窓に依らない＝窓が動いても焼き直さない。gint の面（hook）と左右の分割は窓へしか焼けない＝その間は地面アトラスから
		gndTileJob = { rasterOn, wantFills, seaOff, baseA, userIn, baseSlots, ok: !gnd.split && !hook,
			sig: `${rasterOn ? rasterDraws!.rev : -1}|${wantFills ? sceneRev + ":" + baseSlots.join("") : -1}|${seaOff}|${baseA}|${bldFill.li}|o${overFillsKey}|r${groundReliefRev}:${groundRelief.length ? gShowRev : 0}` + (userIn ? `|u${sceneRev}:${userAnchor.rev}` : "") };   // 間引きの足元（建物メッシュを間引いている間だけ）＝点く・消える・区が替わると焼き直す
		const key = windowsKey(wins) + `|r${groundReliefRev}:${groundRelief.length ? gShowRev : 0}|${rasterOn ? rasterDraws!.rev : -1}|${wantFills ? sceneRev + ":" + baseSlots.join("") : -1}|${seaOff}|${baseA}|${bldFill.li}|o${overFillsKey}|${hook ? (groundSig ? groundSig() : "") : -1}` + (userIn ? `|u${sceneRev}:${userAnchor.rev}` : "") + (foot.length ? `|f${foot.map(m => m.ward + ":" + m.rev).join(",")}` : "");   // userAnchor.rev＝差し込む位置が変わった（#123）
		const common = `|t${ptRev}|r${groundReliefRev}|${rasterOn ? rasterDraws!.rev : -1}|${wantFills ? baseSlots.join("") : -1}|${sea.li},${sea.li2}|${seaOff}|${baseA}|${bldFill.li}|o${overFillsKey}|${hook ? (groundSig ? groundSig() : "") : -1}` + (userIn ? `|u${sceneRev}:${userAnchor.rev}` : "") + (foot.length ? `|f${foot.map(m => m.ward + ":" + m.rev).join(",")}` : "");   // 窓ごとの印（下）の、どの窓にも効く分
		if (key === gnd.key) { if (gnd.split) writeGndP(); return null; }   // 分割の位置（scene.splitPosition）・画面の幅は鍵に入らない＝分割中は毎フレーム書く（80 B）
		// 動いている間の焼き直しの間引き（?gndhold=MS）：窓の鍵（zoom 1/4 段・中心の snap）が変わっても、前の焼きから MS 未満なら今のアトラスで描き続ける
		// ＝窓が少し古い（縮尺が 1/4 段ずれる）だけ＝FS は画素を含む一番細かい窓を選ぶので絵は粗くなるだけ。静定（moving=false）の品質フレームで必ず焼く
		if (GND_HOLD > 0 && movingNow && gnd.n && performance.now() - gndBakeT < GND_HOLD) { if (gnd.split) writeGndP(); return null; }
		let rebuilt = false; const bake: boolean[] = [];
		// 窓ごと（2026-12-20）：鍵が変わっても、その窓に掛かる物が前と同じなら焼かない。印を作れない時（分割・gint の面・利用者の塗り・間引きの足元・classic のシーン）は今までどおり全部
		const whole = gnd.split || userIn || foot.length > 0 || (!!hook && (groundAny ? groundAny() : true)) || baseSlots.some(sl => sceneHas(scenes[sl]) && !scenes[sl].md);
		const N = rOpts.lowMem ? 1024 : 2048, sizes = groundSizes(wins, N);   // 前景・近は N（ground.ts）
		for (let i = 0; i < wins.length; i++) {
			const bb = wins[i], size = sizes[i];
			if (!gnd.w[i] || gnd.w[i]!.size !== size) { if (gnd.w[i]) gndFree1(gnd.w[i]); gnd.w[i] = gndAlloc(size); rebuilt = true; }
			const a = gnd.w[i]!, win = [bb[0], bb[1], bb[2] - bb[0], bb[3] - bb[1]], w = gndWinSig(win, wantFills ? baseSlots : [], seaOff);
			const base = windowsKey([bb]) + common, sig = whole || !w ? "" : base + w.sig;
			const high = !!w?.gate1 && a.elev !== castRev;   // 海の代用塗りは標高で捨てる＝標高が変われば範囲が分からない
			bake[i] = !sig || sig !== a.sig || high;
			if (!bake[i]) continue;
			// 矩形だけ（2026-12-20）：窓が動かず、違いが入れ替わったタイルと塗りの範囲で言える時
			a.rects = sig && a.sig && !high && base === a.base && w!.one ? dirtyRects([...diffItems(a.rel, w!.rel, false), ...diffItems(a.fil, w!.fil, true)], win, size) : null;
			if (a.rects && !a.rects.length) bake[i] = false;   // 窓の画素に掛からない違い
			a.win = win; a.sig = sig; a.elev = castRev; a.base = sig ? base : ""; a.rel = sig ? w!.rel : []; a.fil = sig ? w!.fil : [];
		}
		if (gnd.n !== wins.length) rebuilt = true;   // 段数が変わる（前景の出入り）＝bind group の 4 段目が dummy⇄実体
		gnd.n = wins.length; gnd.key = key;
		if (rebuilt) rebuildBG0();   // アトラスの view が変わった＝bg0/globeBG を作り直す（Frame 書込より前でよい＝バッファは同じ）
		writeGndP();
		if (!bake.includes(true)) return null;
		return { wins, bake, rasterOn, wantFills, seaOff, baseA, cam, hook, userIn, baseSlots, foot };
	}
	/** 窓に掛かる陰影・段彩のタイルの集合と、基図の塗り（焼く順）の印。null＝作れない */
	function gndWinSig(win: number[], slots: string[], seaOff: boolean): { sig: string; gate1: boolean; one: boolean; rel: GndItem[]; fil: GndItem[] } | null {
		let sig = "|", gate1 = false; const rel: GndItem[] = [], fil: GndItem[] = [], shifts = lonShiftsOf(win);
		if (groundRelief.length) {   // 並びは見ない（gShowRev と同じ）
			for (const t of groundShow) if (t.relBG) { const dl = reliefDl(t, win); if (reliefHits(t, win, dl)) { const x = dl + win[2] / 2, y = t.origin[1] - win[1]; rel.push({ k: String(texIdOf(t)), b: [x + t.ext[0], y + t.ext[1], x + t.ext[2], y + t.ext[3]] }); } }
			sig += rel.map(r => +r.k).sort((a, b) => a - b).join(",");
		}
		for (const slot of slots) {
			const sc = scenes[slot]; if (!sc.md) continue;
			const f = fillSig(sc.md.layers as (MDLayer & { kind: "fill" })[], sc.origin, win, shifts, L => {   // 焼く束だけ（composeGround の drawFills と同じ判定）
				const e = L as MDLayer, fb = seaFbReal(e.li) != null;
				return e.kind !== "fill" || e.pat || (seaOff && (fb || e.li === sea.li || e.li === sea.li2)) || (bldFill.li >= 0 && e.li === bldFill.li) ? null : fb ? 1 : 0;
			}, idxUps);
			if (!f) return null;
			sig += `|${slot}${f.sig}`; gate1 ||= f.gate1; for (const it of f.items) fil.push({ k: slot + it.k, b: it.b });
		}
		return { sig, gate1, one: shifts.length === 1, rel, fil };
	}
	// 1 周に満たない窓が経度 ±180° を越える時は、塗りを 1 周ずらした写しも焼く（越えた側は塗りの座標の外＝旧は空で、傾けると陸の塗りが抜けて海の色が出た・2026-12-03 実機）
	const lonShiftsOf = (w: number[]): number[] => w[2] >= 359.6 ? [0] : w[0] < -180 ? [0, -360] : w[0] + w[2] > 180 ? [0, 360] : [0];
	let ptRev = 0;   // 塗りの表（paint 表の (b) 類）を設定で変えた印
	const idxUps = createUploadMap();   // 塗りの索引のプールへの書込（mdUpload）＝同じ置き場に別のタイルが入ったのを見分ける
	// 間引きの足元（2026-11-11・本人裁定）：動いている間に建物メッシュを間引くと（meshShed＝高さ H m 未満を描かない）、PLATEAU の区では基図の押し出しも
	// 被覆マスクで伏せてあり、3D では足形の塗り（bldFill）も伏せる＝消えた建物の跡に地面が見えた。間引いている間だけ、その区（マスクに掛かる画素）の
	// 基図の足形を建物の色で地面アトラスへ焼く＝真上〜中くらいの傾きでは低い建物の屋根と見分けがつかない。止まって間引きが戻ると焼き直しで消える（静止の絵は不変）。
	// 高い建物（間引かれずに残る）の足元も塗るが、メッシュが上に立つので見えない。WebGPU だけ（GL2 は v3 で外す）
	function footMasks(cam: CameraPose): MeshMask[] {
		if (!atlasFootMod || meshShed() <= 0 || bldFill.li < 0 || (cam.pitch || 0) < 0.02 || !meshMasks.size) return [];
		return pickMeshMasks(meshMasks, meshHidden, cam.center, MAX_MESH_MASKS);
	}
	const FOOT_SHADE = 0.96;   // 屋根の陰影（MESH の d＝dot(n,L)×0.28＋0.76・屋根はほぼ 1）より一息暗く＝地面に焼いた面が屋根より明るく浮かない
	const footBGs = new Map<string, { sig: string; bg: GPUBindGroup; buf: GPUBuffer }>();   // シーンの枠（base/main）ごと＝uv の off は枠の原点で違う
	const footCPU = new ArrayBuffer(96), footU = new Uint32Array(footCPU), footF = new Float32Array(footCPU);
	function footBG(slot: string, active: MeshMask[], origin: number[]): GPUBindGroup {
		const c = view.bldColor || [0.86, 0.86, 0.85];
		const sig = active.map(m => m.ward + ":" + m.rev).join("|") + "@" + origin[0] + "," + origin[1] + "#" + c.join(",");
		let e = footBGs.get(slot);
		if (e && e.sig === sig) return e.bg;
		if (!e) { e = { sig: "", bg: null as unknown as GPUBindGroup, buf: device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }) }; footBGs.set(slot, e); }
		footU.fill(0); footU[0] = active.length;
		for (let i = 0; i < MAX_MESH_MASKS; i++) {   // buildMaskBG と同じ (off, inv)＝uv = off + rel×inv（空きは uv 圏外）
			const bb = active[i] && active[i].bbox, sx = bb ? bb[2] - bb[0] : 1, sy = bb ? bb[3] - bb[1] : 1;
			footF[4 + i * 4] = bb ? (origin[0] - bb[0]) / sx : 2e9; footF[5 + i * 4] = bb ? (origin[1] - bb[1]) / sy : 2e9;
			footF[6 + i * 4] = bb ? 1 / sx : 0; footF[7 + i * 4] = bb ? 1 / sy : 0;
		}
		footF[20] = c[0] * FOOT_SHADE; footF[21] = c[1] * FOOT_SHADE; footF[22] = c[2] * FOOT_SHADE; footF[23] = 1;
		device.queue.writeBuffer(e.buf, 0, footCPU);
		e.sig = sig;
		e.bg = device.createBindGroup({ layout: bglAtlFoot, entries: [
			{ binding: 0, resource: { buffer: atlBuf, offset: 0, size: 32 } },
			{ binding: 1, resource: { buffer: e.buf } },
			...[0, 1, 2, 3].map(i => ({ binding: 2 + i, resource: active[i] ? active[i].view : dummyMaskView })),
			{ binding: 6, resource: maskSampler },
		] });
		return e.bg;
	}
	function composeGround(job: GroundJob | null, slots: string[]) {
		if (!job) return;
		subStat.gndBake++;
		const { wins, bake, rasterOn, wantFills, seaOff, baseA, cam, hook, userIn, baseSlots, foot } = job;
		if (!rasAtlasPipe) rasAtlasPipe = device.createRenderPipeline({ label: "rasAtlas", layout: rasAtlasLayout,
			vertex: { module: rasAtlasMod, entryPoint: "vs", buffers: RASTER_BUFS },
			fragment: { module: rasAtlasMod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] },
			primitive: { topology: "triangle-list" } });
		if (!atlasFillPipe) atlasFillPipe = device.createRenderPipeline({ label: "atlasFill", layout: atlasFillLayout,
			vertex: { module: atlasFillMod, entryPoint: "vs", buffers: FILL_BUFS },
			fragment: { module: atlasFillMod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] },
			primitive: { topology: "triangle-list" } });
		if (md && !atlasFillPipeMD) {   // md シーンの塗りを地面アトラスへ（GL の ATLAS_FILL_MD_VS と対）
			const mod = mkMod(mdFillWgsl(ATLAS_FILL_WGSL, "AFOut", "ATLAS_FILL_MD"), "atlasFillMd");
			atlasFillPipeMD = device.createRenderPipeline({ label: "atlasFillMD", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglRasP, bglPt] }), vertex: { module: mod, entryPoint: "vs", buffers: MD_FILL_BUFS },
				fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] }, primitive: { topology: "triangle-list" } });
		}
		if (foot.length && !atlasFootPipe) atlasFootPipe = device.createRenderPipeline({ label: "atlasFoot", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglAtlFoot] }),
			vertex: { module: atlasFootMod!, entryPoint: "vs", buffers: FILL_BUFS },
			fragment: { module: atlasFootMod!, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] },
			primitive: { topology: "triangle-list" } });
		if (foot.length && md && !atlasFootPipeMD) {
			const mod = mkMod(mdFillWgsl(ATLAS_FOOT_WGSL, "AFOut", "ATLAS_FOOT_MD"), "atlasFootMd");
			atlasFootPipeMD = device.createRenderPipeline({ label: "atlasFootMD", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglAtlFoot, bglPt] }), vertex: { module: mod, entryPoint: "vs", buffers: MD_FILL_BUFS },
				fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] }, primitive: { topology: "triangle-list" } });
		}
		// per-draw uniform：ラスタタイル（rasBuf）と塗り（atlBuf：窓×スロット×ゲート）を先に全部書く（writeBuffer は submit より先に着地）
		let n = 0, m = 0, relN = 0;
		const jobs: { a: GndWin; tiles: { d: RasterDraw; slot: number; order: string; nearest: boolean; split: number }[]; fills: AtlasFill[]; index: number; rel: ReturnType<typeof reliefPlan> }[] = [];
		for (let i = 0; i < wins.length; i++) {
			if (!bake[i]) continue;
			const a = gnd.w[i]!, bb = wins[i]; a.tiles = a.faces = 0;
			const tiles: { d: RasterDraw; slot: number; order: string; nearest: boolean; split: number }[] = [];
			if (rasterOn) for (const order of ["under", "over"]) for (const L of rasterDraws!.layers) {
				if (L.order !== order) continue;
				for (const d of L.draws) {
					const b = d.bounds;
					if (b[2] <= bb[0] || b[0] >= bb[2] || b[3] <= bb[1] || b[1] >= bb[3]) continue;
					if (n >= MAX_RAS) { console.warn(`[gpu] raster atlas draws exceed ${MAX_RAS} = truncated`); break; }
					const o = n * (RAS_SLOT / 4);
					rasCPU[o] = d.nw[0] - a.win[0]; rasCPU[o + 1] = d.nw[1] - a.win[1]; rasCPU[o + 2] = 1 / a.win[2]; rasCPU[o + 3] = 1 / a.win[3];
					rasCPU[o + 4] = d.uvT[0]; rasCPU[o + 5] = d.uvT[1]; rasCPU[o + 6] = d.uvT[2]; rasCPU[o + 7] = d.uvT[3];
					rasCPU[o + 8] = L.opacity * (d.a ?? 1); rasCPU[o + 9] = 0; rasCPU[o + 10] = 0; rasCPU[o + 11] = 0;   // a＝到着フェード（raster-fade-duration）
					tiles.push({ d, slot: n, order, nearest: L.resampling === "nearest", split: L.split || 0 }); n++; a.tiles++;
				}
			}
			const fills: AtlasFill[] = [];
			const lonShifts = lonShiftsOf(a.win);
			for (const lonSh of lonShifts) {
			const atOf: Record<string, number[]> = {};   // atOf[slot][gate]＝その窓の uniform の置き場（範囲で分けても同じ置き場を使う）
			const fillSlots = [...(wantFills ? baseSlots : []), ...(userIn ? ["user"] : [])];
			for (const slot of fillSlots) {
				const scene = scenes[slot]; if (!sceneHas(scene)) continue;
				const user = slot === "user";
				atOf[slot] = [];
				for (const gate of user ? [0] : [0, 1]) {   // user の li は図郭外の水域の帯に掛からない＝ゲート 0 だけ
					const o = m * (RAS_SLOT / 4);
					atlCPU[o] = scene.origin[0] + lonSh - a.win[0]; atlCPU[o + 1] = scene.origin[1] - a.win[1]; atlCPU[o + 2] = 1 / a.win[2]; atlCPU[o + 3] = 1 / a.win[3];
					atlCPU[o + 4] = gate; atlCPU[o + 5] = user ? 1 : baseA; atlCPU[o + 6] = 0; atlCPU[o + 7] = 0;
					atOf[slot][gate] = m; m++;
				}
			}
			// 焼く順（#123）：基図の最後の枠（host）のゲート 0 を差し込みの境で分け、間に利用者の塗りを焼く（直描きと同じ計画）。表が空なら今と同じ順（枠ごとにゲート 0 → 1・利用者は最後）
			const ua = userAnchorPlan(atOf.user && wantFills ? [...baseSlots].reverse().find(sl => atOf[sl]) : null);
			for (const slot of fillSlots) {
				if (!atOf[slot] || slot === "user") continue;
				if (slot !== ua.host || !ua.anchors.length) { fills.push({ slot, gate: 0, at: atOf[slot][0], user: false }, { slot, gate: 1, at: atOf[slot][1], user: false }); continue; }
				let lo = -Infinity;
				for (const an of ua.anchors) { fills.push({ slot, gate: 0, at: atOf[slot][0], user: false, lo, hi: an }, { slot: "user", gate: 0, at: atOf.user[0], user: true, pick: d => ua.anchorOf(d.li) === an }); lo = an; }
				fills.push({ slot, gate: 0, at: atOf[slot][0], user: false, lo, hi: Infinity }, { slot, gate: 1, at: atOf[slot][1], user: false });
			}
			if (atOf.user) fills.push({ slot: "user", gate: 0, at: atOf.user[0], user: true, pick: ua.host ? d => ua.anchorOf(d.li) === Infinity : null });
			}
			const rel = reliefPlan(a, relN); relN += rel.length;
			jobs.push({ a, tiles, fills, index: i, rel });
		}
		if (relN) device.queue.writeBuffer(relUBuf, 0, relUCPU.buffer, 0, relN * REL_SLOT);
		if (n) device.queue.writeBuffer(rasBuf, 0, rasCPU.buffer, 0, n * RAS_SLOT);
		if (m) device.queue.writeBuffer(atlBuf, 0, atlCPU.buffer, 0, m * RAS_SLOT);
		const enc = device.createCommandEncoder();
		for (const { a, tiles, fills, index, rel } of jobs) {
			let pass = enc.beginRenderPass({ colorAttachments: [{ view: a.view0, loadOp: a.rects ? "load" : "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] });
			// 分割（Cesium の ImageryLayer.splitDirection）＝窓を左右の半分へ 2 度焼く（gl/renderer.ts と同じ）。FS は画面の x で半分を選ぶ
			for (const rect of a.rects ?? [null]) for (const side of gnd.split ? [-1, 1] : [0]) {
				const vx = side > 0 ? a.size >> 1 : 0, vw = side ? a.size >> 1 : a.size;
				pass.setViewport(vx, 0, vw, a.size, 0, 1);
				// 矩形だけ焼く時＝矩形を透明に戻してから、掛かる物だけをいつもの順で描く（cut＝矩形の範囲・度）
				const cut = rect && [a.win[0] + rect[0] / a.size * a.win[2], a.win[1] + (1 - (rect[1] + rect[3]) / a.size) * a.win[3], rect[2] / a.size * a.win[2], rect[3] / a.size * a.win[3]];
				if (rect) { pass.setScissorRect(rect[0], rect[1], rect[2], rect[3]); pass.setPipeline(atlClearPipe()); pass.draw(3); }
				const drawTiles = (order: string) => {
					let any = false;
					for (const t of tiles) {
						if (t.order !== order || (side && t.split && t.split !== side)) continue;
						if (!any) { pass.setPipeline(rasAtlasPipe!); any = true; }
						pass.setBindGroup(0, rasBG, [t.slot * RAS_SLOT]); pass.setBindGroup(1, t.d.tex.bgOf ? t.d.tex.bgOf(t.nearest) : t.d.tex.bg);
						pass.setVertexBuffer(0, t.d.mesh.bPos); pass.setVertexBuffer(1, t.d.mesh.bUv);
						pass.setIndexBuffer(t.d.mesh.bIdx, "uint16"); pass.drawIndexed(t.d.mesh.count);
					}
				};
				// 塗りを焼く（基図の塗り＋利用者の塗り・差し込みの計画どおり）
				// ph＝0：over の絵の前（overFills の層を除く）・1：over の絵の後（overFills の層だけ・利用者の塗りは描かない）
				const skipOver = (li: number, user: boolean, ph: number): boolean => ph === 1 ? (user || !overFills.has(li)) : (!user && overFills.has(li));
				const drawFills = (ph = 0) => {
					if (!fills.length) return;
					pass.setPipeline(atlasFillPipe!);
					pass.setBindGroup(1, paramBG[ROLE.normal]);
					for (const { slot, gate, at, user, lo = -Infinity, hi = Infinity, pick = null } of fills) {
						const scene = scenes[slot];
						pass.setBindGroup(0, bg0Atl[slot]);   // アトラス自身を読まない版（同期スコープの衝突回避）
						pass.setBindGroup(2, atlBG, [at * RAS_SLOT]);
						if (scene.md) {   // md シーン＝プールのレンジ列をタイルごとに（ゲートは classic と同一）
							pass.setPipeline(atlasFillPipeMD!);
							pass.setBindGroup(3, ptBG());   // paint 表の (b) 類
							pass.setVertexBuffer(0, md!.fillV.buf!); pass.setIndexBuffer(md!.fillI.buf!, "uint32");
							const st = { q: false as boolean | null };
							for (const e of scene.md.layers) {
								if (e.kind !== "fill" || !(pick ? pick(e) : e.li >= lo && e.li < hi) || e.pat || skipOver(e.li, user, ph)) continue;   // 模様の塗り（S-P1-4/5）は 3D の地面アトラスには焼かない（ATLAS_FILL_WGSL は模様を読まない＝残る差・GL2 は焼く）
								const seaFB = seaFbReal(e.li) != null, waterC = e.li === sea.li || e.li === sea.li2;
								if ((seaFB ? 1 : 0) !== gate) continue;
								if (!user && (seaFB || waterC) && seaOff) continue;
								if (bldFill.li >= 0 && e.li === bldFill.li) continue;
								if (!atlUse(pass, st, e.q, atlasFillPipeMD!, () => atlQPipe("ATLAS_FILL_MD_Q", ATLAS_FILL_WGSL, bglRasP))) continue;
								pass.setBindGroup(1, e.pt ? ptAtlBG[e.pt - 1] : paramBG[ROLE.normal]);   // 表を読む描く列（gl の u_pt と対・アトラスはズーム連続の色を差し替えない＝GL2 と同じ）
								pass.setVertexBuffer(1, scene.md.orgBuf, e.orgOff);
								for (let j = 0; j < e.counts.length; j++) if (!cut || !e.bbs || fillHits(e.bbs, j * 4, scene.origin, cut, [0])) pass.drawIndexed(e.counts[j], 1, e.offsets![j] >> 2, 0, j);
							}
							pass.setPipeline(atlasFillPipe!);
							pass.setBindGroup(1, paramBG[ROLE.normal]);
							continue;
						}
						for (const d of scene.draws) {
							if (d.kind !== "fill" || !(pick ? pick(d) : d.li >= lo && d.li < hi) || skipOver(d.li, user, ph)) continue;   // 範囲・利用者の群（#123）・over の後へ回す層
							const seaFB = seaFbReal(d.li) != null, waterC = d.li === sea.li || d.li === sea.li2;
							if ((seaFB ? 1 : 0) !== gate) continue;   // ゲート別に 2 周（uniform は dynamic offset＝ドロー毎の書換不要）
							if (!user && (seaFB || waterC) && seaOff) continue;   // 海の点火ゲート（直描きと同じ）
							if (bldFill.li >= 0 && d.li === bldFill.li) continue;   // 3D＝フットプリント塗りは伏せる
							pass.setVertexBuffer(0, d.bPos); pass.setVertexBuffer(1, d.bCol);
							if (d.bIdx) { pass.setIndexBuffer(d.bIdx, "uint32"); pass.drawIndexed(d.count); } else pass.draw(d.count);
						}
					}
				};
				// 間引きの足元（footMasks）＝基図の塗りの後・ラスタ重ね（over）の前。足形の層（bldFill.li）だけ・ゲート 0 の置き場（窓の原点と基図の濃さ）
				const drawFoot = () => {
					if (!foot.length) return;
					const done = new Set<string>();
					for (const { slot, gate, at, user } of fills) {
						if (user || gate !== 0 || done.has(slot)) continue;
						done.add(slot);
						const scene = scenes[slot];
						pass.setBindGroup(0, bg0Atl[slot]);
						pass.setBindGroup(1, paramBG[ROLE.normal]);
						pass.setBindGroup(2, footBG(slot, foot, scene.origin || [0, 0]), [at * RAS_SLOT]);
						if (scene.md) {
							if (!atlasFootPipeMD) continue;
							pass.setPipeline(atlasFootPipeMD); pass.setBindGroup(3, ptBG());
							pass.setVertexBuffer(0, md!.fillV.buf!); pass.setIndexBuffer(md!.fillI.buf!, "uint32");
							const st = { q: false as boolean | null };
							for (const e of scene.md.layers) {
								if (e.kind !== "fill" || e.li !== bldFill.li) continue;
								if (!atlUse(pass, st, e.q, atlasFootPipeMD, () => atlQPipe("ATLAS_FOOT_MD_Q", ATLAS_FOOT_WGSL, bglAtlFoot))) continue;
								pass.setVertexBuffer(1, scene.md.orgBuf, e.orgOff);
								for (let j = 0; j < e.counts.length; j++) pass.drawIndexed(e.counts[j], 1, e.offsets![j] >> 2, 0, j);
							}
							continue;
						}
						pass.setPipeline(atlasFootPipe!);
						for (const d of scene.draws) {
							if (d.kind !== "fill" || d.li !== bldFill.li) continue;
							pass.setVertexBuffer(0, d.bPos); pass.setVertexBuffer(1, d.bCol);
							if (d.bIdx) { pass.setIndexBuffer(d.bIdx, "uint32"); pass.drawIndexed(d.count); } else pass.draw(d.count);
						}
					}
				};
				drawTiles("under");
				drawFills(0);
				drawFoot();
				drawTiles("over");
				// 陰影・段彩（地面のタイルの標高から GPU で・over の画像タイルの後・上へ重ねる塗りの前）
				if (rel.length) {
					pass.setPipeline(reliefPipe());
					let last: GroundTile | null = null;
					for (const { t, bg, slot } of rel) {
						if (cut && !reliefHits(t, cut, reliefDl(t, a.win) + a.win[2] / 2 + a.win[0] - cut[0] - cut[2] / 2)) continue;
						if (t !== last) { const g = ctlGridOf(t.cn); pass.setBindGroup(1, t.relBG!); pass.setVertexBuffer(0, g.vbo); pass.setIndexBuffer(g.ibo, "uint32"); last = t; }
						pass.setBindGroup(0, relUBG, [slot * REL_SLOT]); pass.setBindGroup(2, bg);
						pass.drawIndexed(ctlGridOf(t.cn).count);
					}
				}
				if (overFills.size) drawFills(1);   // 宣言した塗り（水など）を段彩・陰影の上へ
				if (hook && !rect) {   // gint の面（ラスタ重ね（over）の上＝直描き（地形無し）で画面に描く時と同じ重なり。旧＝over の下＝Cesium の画像が GeoJSON の塗りを覆い傾けると消えた・2026-11-09）＝pass を切り、gint が自分の pass（stencil 付き）を同じエンコーダへ足す
					pass.end();
					try { a.faces += hook(cam, { enc, view: a.view0, size: a.size, win: a.win, index, ...(side ? { vp: [vx, vw] } : {}) }) | 0; } catch (e) { console.error("[gpu] ground hook", (e as Error)?.message); }
					pass = enc.beginRenderPass({ colorAttachments: [{ view: a.view0, loadOp: "load", storeOp: "store" }] });
					pass.setViewport(vx, 0, vw, a.size, 0, 1);
				}
			}
			pass.end();
		}
		// ミップ（斜め視のちらつき防止）＝合成と同じエンコーダへ（同じ submit の中で合成の後に走る＝順は同じ）。Galaxy の滑走（2026-11-07）：焼き直し 1 回＝submit 1＋ミップ 4 で
		// 1 秒に 35〜45 回の submit＝余分な送信の正体（__perf().terr.sub）。?gndmipsep=1＝従来（別 submit）
		if (!rOpts.gndMipSep) for (const { a } of jobs) if (a.levels > 1) genMips(a.tex, a.levels, enc, a.rects);
		device.queue.submit([enc.finish()]);
		if (rOpts.gndMipSep) for (const { a } of jobs) if (a.levels > 1) genMips(a.tex, a.levels, undefined, a.rects);
		gnd.tiles = gnd.faces = 0; for (let i = 0; i < gnd.n; i++) { gnd.tiles += gnd.w[i]!.tiles; gnd.faces += gnd.w[i]!.faces; }
		gndBakeT = performance.now();
	}
	// ── 地面の色をタイルごとの絵に焼く（タイル単位の地面・2026-12-03・?groundcol=0 で切る）──
	// 地面アトラスと同じ中身（画像タイル層の under・塗り・over）を、経緯度の窓ではなく地面のタイル（EqualTiles の 1 枚）の面の座標 (x, y) へ焼く。
	// 頂点はそのまま・VS で HEALPix の面の座標へ写す（wgsl.ts の hpxTileUV）＝極の 1 点も経度 ±180° の継ぎ目も経緯度の四角を通らない。
	// 焼くのは出しているタイルだけ・1 フレームに数枚（焼いていないタイルは地面アトラスから引く）。中身の鍵（sig）が変わったタイルは近い順に焼き直す
	let gndTileJob: { rasterOn: boolean; wantFills: boolean; seaOff: boolean; baseA: number; userIn: boolean; baseSlots: string[]; ok: boolean; sig: string } | null = null;
	let rasTilePipe: GPURenderPipeline | null = null, fillTilePipe: GPURenderPipeline | null = null, fillTilePipeMD: GPURenderPipeline | null = null;
	const TILE_U = 2048;   // 1 回に焼く枚数ぶんの uniform の置き場（画像タイル・塗り）
	const tileRasBuf = device.createBuffer({ size: RAS_SLOT * TILE_U, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const tileRasBG = device.createBindGroup({ layout: bglRasP, entries: [{ binding: 0, resource: { buffer: tileRasBuf, offset: 0, size: 48 } }] });
	const tileAtlBuf = device.createBuffer({ size: RAS_SLOT * 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const tileAtlBG = device.createBindGroup({ layout: bglRasP, entries: [{ binding: 0, resource: { buffer: tileAtlBuf, offset: 0, size: 32 } }] });
	const tileRasCPU = new Float32Array(RAS_SLOT / 4 * TILE_U), tileAtlCPU = new Float32Array(RAS_SLOT / 4 * 64);
	const texIds = new WeakMap<object, number>(); let texIdN = 0;
	const texIdOf = (o: object): number => { let i = texIds.get(o); if (i == null) texIds.set(o, i = ++texIdN); return i; };
	// ── 陰影と段彩を GPU で焼く（2026-12-18 Kenji「GO」）：地面の 1 枚の標高（hf）から、画像タイル（relief の worker が CPU で描いた絵）の代わりに ──
	const bglRelU = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true } }] });
	const bglRelT = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "uint" } }, { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, texture: { sampleType: "unfilterable-float" } }, { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "uint" } }] });
	// 穴の無い地面の「祖先の格子」の代わり（1 画素・読まない）
	const relDummyA = device.createTexture({ size: [1, 1], format: "r16uint", usage: GPUTextureUsage.TEXTURE_BINDING }), relDummyAView = relDummyA.createView();
	const bglRelR = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} }] });
	const REL_SLOT = 256, REL_U = 2048, REL_RAMP = 16 + 16 * 16 + 64 * 16;
	const relUBuf = device.createBuffer({ size: REL_SLOT * REL_U, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), relUCPU = new Float32Array(REL_SLOT / 4 * REL_U);
	const relUBG = device.createBindGroup({ layout: bglRelU, entries: [{ binding: 0, resource: { buffer: relUBuf, offset: 0, size: 144 } }] });
	const relDummyRamp = device.createBuffer({ size: REL_RAMP, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const relDummyBG = device.createBindGroup({ layout: bglRelR, entries: [{ binding: 0, resource: { buffer: relDummyRamp } }] });
	let relPipe: GPURenderPipeline | null = null;
	let groundRelief: { L: GroundReliefLayer; buf: GPUBuffer | null; bg: GPUBindGroup }[] = [], groundReliefKey = "", groundReliefRev = 0, gShowRev = 0;
	/** Norder → 幅 512 の 1 枚と同じ実寸のメルカトルの z の差（hillshade.ts の HPX_Z_OFF と同じ） */
	const HPX_Z_OFF_R = Math.log2(BODY_CIRC_M / HPX_FACE_SIDE_M);
	function setGroundRelief(list: GroundReliefLayer[] | null): void {
		for (const r of groundRelief) r.buf?.destroy();
		groundRelief = (list ?? []).map(L => {
			if (L.kind !== "hypso" || !L.ramp) return { L, buf: null, bg: relDummyBG };
			const n = Math.min(64, L.ramp.elev.length), a = new Float32Array(REL_RAMP / 4);
			a[0] = n; for (let i = 0; i < n; i++) { a[4 + i] = L.ramp.elev[i]; for (let k = 0; k < 4; k++) a[4 + 64 + i * 4 + k] = L.ramp.rgba[i * 4 + k]; }
			const buf = device.createBuffer({ size: REL_RAMP, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
			device.queue.writeBuffer(buf, 0, a);
			return { L, buf, bg: device.createBindGroup({ layout: bglRelR, entries: [{ binding: 0, resource: { buffer: buf } }] }) };
		});
		const k = groundRelief.length ? JSON.stringify(list) : ""; if (k !== groundReliefKey) { groundReliefKey = k; groundReliefRev++; }
	}
	/** 窓 a へ焼く陰影・段彩の置き場を書く（タイル × 層）。戻り＝[タイル, 層の bind group, 置き場] の列 */
	/** 窓の中心から見たタイルの原点の経度の差（近い側の周へ・度） */
	const reliefDl = (t: GroundTile, w: ArrayLike<number>): number => { const d = t.origin[0] - (w[0] + w[2] / 2); return d - 360 * Math.round(d / 360); };
	/** タイルを描く場所（reliefPlan の u[28..31] と同じ置き方）が窓 w＝[西, 南, 幅, 高さ] に掛かるか。格子の点の間は一次＝外接で取りこぼさない */
	const reliefHits = (t: GroundTile, w: ArrayLike<number>, dl = reliefDl(t, w)): boolean => {
		const x = dl + w[2] / 2, y = t.origin[1] - w[1], e = 1e-5;
		return x + t.ext[2] > -e && x + t.ext[0] < w[2] + e && y + t.ext[3] > -e && y + t.ext[1] < w[3] + e;
	};
	function reliefPlan(a: GndWin, n0: number): { t: GroundTile; bg: GPUBindGroup; slot: number }[] {
		const out: { t: GroundTile; bg: GPUBindGroup; slot: number }[] = [];
		if (!groundRelief.length) return out;
		let n = n0;
		for (const t of groundShow) {
			if (!t.relBG) continue;
			const zE = t.demOrder + HPX_Z_OFF_R, ef = zE < 2 ? 0.4 : zE < 4.5 ? 0.35 : 0.3, gk = Math.pow(2, -(zE < 15 ? (zE - 15) * ef : 0));
			const dl = reliefDl(t, a.win);
			if (!reliefHits(t, a.win, dl)) continue;   // 窓に掛からないタイルは描かない（2026-12-20・旧＝どの窓にも全部＝アルプス 60° で約 100 枚ずつ）
			for (const r of groundRelief) {
				const L = r.L, sh = L.shade;
				if (!(L.opacity > 0) || (L.kind === "shade" && !sh)) continue;
				if (n >= REL_U) { console.warn(`[gpu] relief draws exceed ${REL_U} = truncated`); return out; }
				const o = n * (REL_SLOT / 4), u = relUCPU;
				u.fill(0, o, o + 36);
				u[o] = t.hfN; u[o + 1] = t.hfBase; u[o + 2] = t.hfStep; u[o + 3] = t.cn;
				u[o + 4] = t.origin[1]; u[o + 5] = gk; u[o + 6] = L.kind === "shade" ? 1 : 0; u[o + 7] = L.opacity;
				if (sh) {
					const I = sh.I, base = 1.875 - I * 1.75, maxV = 0.5 * Math.PI;
					u[o + 8] = I; u[o + 9] = Math.max(0, Math.min(1, I * 2)); u[o + 10] = Math.log(base); u[o + 11] = Math.pow(base, maxV) - 1;
					u[o + 12] = maxV; u[o + 13] = sh.az;
					for (let k = 0; k < 4; k++) { u[o + 16 + k] = sh.S[k]; u[o + 20 + k] = sh.H[k]; u[o + 24 + k] = sh.A[k]; }
				}
				u[o + 28] = dl + a.win[2] / 2; u[o + 29] = t.origin[1] - a.win[1]; u[o + 30] = 1 / a.win[2]; u[o + 31] = 1 / a.win[3];
				u[o + 32] = t.hfAN; u[o + 33] = t.hfABase; u[o + 34] = t.hfAStep;   // 穴の所＝祖先の格子（hfAN＝0＝穴なし）
				out.push({ t, bg: r.bg, slot: n }); n++;
			}
		}
		return out;
	}
	function reliefPipe(): GPURenderPipeline {
		if (!relPipe) { const mod = mkMod(RELIEF_TILE_WGSL, "reliefAtlas"); relPipe = device.createRenderPipeline({ label: "reliefAtlas", layout: device.createPipelineLayout({ bindGroupLayouts: [bglRelU, bglRelT, bglRelR] }),
			vertex: { module: mod, entryPoint: "vs", buffers: [{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
			fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] }, primitive: { topology: "triangle-list" } }); }
		return relPipe;
	}
	function bakeGroundCols(groundOn: boolean): void {
		const job = gndTileJob, on = groundOn && !!job && job.ok && rOpts.groundCol !== false;
		if (!on) {
			if (groundColOn) { for (const t of groundTiles.values()) if (t.col) { groundColFree(t); groundTileBG(t); } groundColOn = false; }
			return;
		}
		groundColOn = true;
		const todo: GroundTile[] = [];
		for (const t of groundShow) if (!t.col) todo.push(t);   // まだ焼いていない（近い順）
		for (const t of groundShow) if (t.col && t.col.sig !== job!.sig) todo.push(t);   // 中身が変わった
		if (!todo.length) return;
		const budget = rOpts.lowMem ? 2 : 4, N = rOpts.lowMem ? 256 : 512, levels = 1 + Math.floor(Math.log2(N));
		const { rasterOn, wantFills, seaOff, baseA, userIn, baseSlots, sig } = job!;
		if (!rasTilePipe) { const mod = mkMod(RASTER_TILE_WGSL, "rasterTile"); rasTilePipe = device.createRenderPipeline({ label: "rasTile", layout: rasAtlasLayout, vertex: { module: mod, entryPoint: "vs", buffers: RASTER_BUFS },
			fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] }, primitive: { topology: "triangle-list" } }); }
		if (!fillTilePipe) { const mod = mkMod(ATLAS_FILL_TILE_WGSL, "atlasFillTile"); fillTilePipe = device.createRenderPipeline({ label: "fillTile", layout: atlasFillLayout, vertex: { module: mod, entryPoint: "vs", buffers: FILL_BUFS },
			fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] }, primitive: { topology: "triangle-list" } }); }
		if (md && !fillTilePipeMD) { const mod = mkMod(mdFillWgsl(ATLAS_FILL_TILE_WGSL, "AFOut", "ATLAS_FILL_TILE_MD"), "atlasFillTileMd");
			fillTilePipeMD = device.createRenderPipeline({ label: "fillTileMD", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglRasP, bglPt] }), vertex: { module: mod, entryPoint: "vs", buffers: MD_FILL_BUFS },
				fragment: { module: mod, entryPoint: "fs", targets: [{ format: "rgba8unorm", blend: BLEND }] }, primitive: { topology: "triangle-list" } }); }
		type TileRas = { d: RasterDraw; slot: number; order: string; nearest: boolean };
		const plans: { t: GroundTile; tiles: TileRas[]; fills: { slot: string; gate: number; at: number; user: boolean }[] }[] = [];
		let nr = 0, na = 0;
		const fillSlots = [...(wantFills ? baseSlots : []), ...(userIn ? ["user"] : [])];
		for (const t of todo) {
			if (plans.length >= budget) break;
			const g = t.geo, pad = (g.bb[3] - g.bb[1]) * 0.02;
			const tiles: TileRas[] = [], seen = new Set<string>(), nr0 = nr;
			if (rasterOn) for (const order of ["under", "over"]) for (const L of rasterDraws!.layers) {
				if (L.order !== order) continue;
				for (const d of L.draws) {
					const b = d.bounds;
					if (!bbHits(g, b[0] - g.cLon, b[1], b[2] - g.cLon, b[3], pad)) continue;
					const id = texIdOf(L) + ":" + texIdOf(d.tex) + ":" + d.uvT.join(",");   // 経度 ±360° の写しは同じ絵＝1 度だけ（重ねると半透明の層が濃くなる）
					if (seen.has(id)) continue;
					seen.add(id);
					if (nr >= TILE_U) break;
					const o = nr * (RAS_SLOT / 4);
					tileRasCPU[o] = d.nw[0] - g.cLon; tileRasCPU[o + 1] = d.nw[1]; tileRasCPU[o + 2] = g.face; tileRasCPU[o + 3] = g.n;
					tileRasCPU[o + 4] = d.uvT[0]; tileRasCPU[o + 5] = d.uvT[1]; tileRasCPU[o + 6] = d.uvT[2]; tileRasCPU[o + 7] = d.uvT[3];
					tileRasCPU[o + 8] = L.opacity * (d.a ?? 1); tileRasCPU[o + 9] = g.ix; tileRasCPU[o + 10] = g.iy; tileRasCPU[o + 11] = 0;
					tiles.push({ d, slot: nr, order, nearest: L.resampling === "nearest" }); nr++;
				}
			}
			if (nr >= TILE_U || na + fillSlots.length * 2 > 64) { nr = nr0; break; }   // 置き場が足りない＝この先は次のフレーム
			const fills: { slot: string; gate: number; at: number; user: boolean }[] = [];
			for (const slot of fillSlots) {
				const scene = scenes[slot]; if (!sceneHas(scene)) continue;
				const user = slot === "user";
				for (const gate of user ? [0] : [0, 1]) {
					const o = na * (RAS_SLOT / 4);
					tileAtlCPU[o] = scene.origin[0] - g.cLon; tileAtlCPU[o + 1] = scene.origin[1]; tileAtlCPU[o + 2] = g.face; tileAtlCPU[o + 3] = g.n;
					tileAtlCPU[o + 4] = gate; tileAtlCPU[o + 5] = user ? 1 : baseA; tileAtlCPU[o + 6] = g.ix; tileAtlCPU[o + 7] = g.iy;
					fills.push({ slot, gate, at: na, user }); na++;
				}
			}
			plans.push({ t, tiles, fills });
		}
		if (!plans.length) return;
		if (nr) device.queue.writeBuffer(tileRasBuf, 0, tileRasCPU.buffer, 0, nr * RAS_SLOT);
		if (na) device.queue.writeBuffer(tileAtlBuf, 0, tileAtlCPU.buffer, 0, na * RAS_SLOT);
		const enc = device.createCommandEncoder();
		for (const { t, tiles, fills } of plans) {
			const g = t.geo;
			let fresh = false;
			if (!t.col || t.col.size !== N) {
				groundColFree(t);
				const tex = device.createTexture({ size: [N, N], mipLevelCount: levels, format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST });
				t.col = { tex, view0: tex.createView({ baseMipLevel: 0, mipLevelCount: 1 }), size: N, levels, sig: "" };
				groundColBytes += Math.round(N * N * 4 * 4 / 3); fresh = true;
			}
			const pass = enc.beginRenderPass({ colorAttachments: [{ view: t.col.view0, loadOp: "clear", clearValue: { r: 0, g: 0, b: 0, a: 0 }, storeOp: "store" }] });
			const drawTiles = (order: string): void => {
				let any = false;
				for (const r of tiles) {
					if (r.order !== order) continue;
					if (!any) { pass.setPipeline(rasTilePipe!); any = true; }
					pass.setBindGroup(0, tileRasBG, [r.slot * RAS_SLOT]); pass.setBindGroup(1, r.d.tex.bgOf ? r.d.tex.bgOf(r.nearest) : r.d.tex.bg);
					pass.setVertexBuffer(0, r.d.mesh.bPos); pass.setVertexBuffer(1, r.d.mesh.bUv);
					pass.setIndexBuffer(r.d.mesh.bIdx, "uint16"); pass.drawIndexed(r.d.mesh.count);
				}
			};
			// ph＝0：over の絵の前（overFills の層を除く）・1：over の絵の後（overFills の層だけ）＝アトラスの drawFills と同じ分け方
			const skipOverT = (li: number, user: boolean, ph: number): boolean => ph === 1 ? (user || !overFills.has(li)) : (!user && overFills.has(li));
			const drawFillsT = (ph: number): void => {
				for (const { slot, gate, at, user } of fills) {
					const scene = scenes[slot], oL = scene.origin[0] - g.cLon, oB = scene.origin[1];
					pass.setBindGroup(0, bg0Atl[slot]);
					pass.setBindGroup(2, tileAtlBG, [at * RAS_SLOT]);
					if (scene.md) {
						pass.setPipeline(fillTilePipeMD!);
						pass.setBindGroup(3, ptBG());
						pass.setVertexBuffer(0, md!.fillV.buf!); pass.setIndexBuffer(md!.fillI.buf!, "uint32");
						const st = { q: false as boolean | null };
						for (const e of scene.md.layers) {
							if (e.kind !== "fill" || e.pat || skipOverT(e.li, user, ph)) continue;
							const seaFB = seaFbReal(e.li) != null, waterC = e.li === sea.li || e.li === sea.li2;
							if ((seaFB ? 1 : 0) !== gate) continue;
							if (!user && (seaFB || waterC) && seaOff) continue;
							if (bldFill.li >= 0 && e.li === bldFill.li) continue;
							if (!atlUse(pass, st, e.q, fillTilePipeMD!, () => atlQPipe("ATLAS_FILL_TILE_MD_Q", ATLAS_FILL_TILE_WGSL, bglRasP))) continue;
							pass.setBindGroup(1, e.pt ? ptAtlBG[e.pt - 1] : paramBG[ROLE.normal]);
							pass.setVertexBuffer(1, scene.md.orgBuf, e.orgOff);
							const bb = e.bbs;
							for (let j = 0; j < e.counts.length; j++) {
								if (bb && !bbHits(g, oL + bb[j * 4], oB + bb[j * 4 + 1], oL + bb[j * 4 + 2], oB + bb[j * 4 + 3], 0.01)) continue;   // このタイルに掛からない束
								pass.drawIndexed(e.counts[j], 1, e.offsets![j] >> 2, 0, j);
							}
						}
						continue;
					}
					pass.setPipeline(fillTilePipe!);
					pass.setBindGroup(1, paramBG[ROLE.normal]);
					for (const d of scene.draws) {
						if (d.kind !== "fill" || skipOverT(d.li, user, ph)) continue;
						const seaFB = seaFbReal(d.li) != null, waterC = d.li === sea.li || d.li === sea.li2;
						if ((seaFB ? 1 : 0) !== gate) continue;
						if (!user && (seaFB || waterC) && seaOff) continue;
						if (bldFill.li >= 0 && d.li === bldFill.li) continue;
						pass.setVertexBuffer(0, d.bPos); pass.setVertexBuffer(1, d.bCol);
						if (d.bIdx) { pass.setIndexBuffer(d.bIdx, "uint32"); pass.drawIndexed(d.count); } else pass.draw(d.count);
					}
				}
			};
			drawTiles("under");
			drawFillsT(0);
			drawTiles("over");
			if (overFills.size) drawFillsT(1);   // 宣言した塗り（水など）を段彩・陰影の上へ
			pass.end();
			if (levels > 1) genMips(t.col.tex, levels, enc);
			t.col.sig = sig;
			if (fresh) groundTileBG(t);
			groundColBaked++;
		}
		device.queue.submit([enc.finish()]);
	}
	const dummyMask = device.createTexture({ size: [1, 1], format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
	const dummyMaskView = dummyMask.createView();
	// building group(2)：mask params UBO（count vec4u + 4×bbox vec4f＝80B）＋4テクスチャ＋sampler。
	// active mask 集合が変わった時だけ作り直す（毎フレーム生成を避ける）。
	const maskParamBuf = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const maskParamCPU = new ArrayBuffer(96);
	const maskParamU = new Uint32Array(maskParamCPU), maskParamF = new Float32Array(maskParamCPU);
	let maskBG: GPUBindGroup | null = null, maskSig = "";
	let maskEntries: GPUBindGroupEntry[] = [], maskBGQ: GPUBindGroup | null = null, maskQCtl: GPUBuffer | null = null;
	/** 今の覆いのマスクの束縛に位置の格子を足した版（建物の頂点がタイルの中の座標の束・buildMaskBG の後に呼ぶ）。格子がまだ無ければ null */
	function maskQ(): GPUBindGroup | null {
		const c = md?.ctl; if (!c || !c.buf || !maskEntries.length) return null;
		if (maskBGQ && maskQCtl === c.buf) return maskBGQ;
		maskQCtl = c.buf;
		return maskBGQ = device.createBindGroup({ layout: bglMaskQ, entries: [...maskEntries, { binding: 6, resource: { buffer: c.buf, offset: 0, size: Math.min(c.bytes, device.limits.maxStorageBufferBindingSize) } }] });
	}
	function buildMaskBG(active: MeshMask[], origin: number[]): GPUBindGroup {
		// 区と版（rev）の並び＋origin＝シグネチャ。区が入れ替わる（カメラ移動で近い 4 区が変わる）・テクスチャ/bbox の差し替え・
		// シーン差し替え（off の焼き直し）のどれでも作り直す（旧＝m.ward が無く件数しか見ておらず、原点が同じまま 4 区が
		// 入れ替わると古い BG が残って別の区のマスクが基図建物を伏せた・2026-09-27）
		const sig = active.map(m => m.ward + ":" + m.rev).join("|") + "@" + origin[0] + "," + origin[1];
		if (maskBG && sig === maskSig) return maskBG;   // active 集合・版・origin 不変＝作り直さない
		maskSig = sig;
		maskParamU[0] = active.length;
		for (let i = 0; i < MAX_MESH_MASKS; i++) {
			// スロットは (off, inv)＝FS の uv = off + rel×inv。off=(origin−bboxMin)/span を JS の f64 で前計算＝
			// FS は原点相対の小値だけ扱う（絶対経緯度 varying の f32 ジッタ＝深ズームの点描ゴースト根治・gl 同文）。空きは uv 圏外。
			const bb = active[i] && active[i].bbox;
			const sx = bb ? bb[2] - bb[0] : 1, sy = bb ? bb[3] - bb[1] : 1;
			maskParamF[4 + i * 4] = bb ? (origin[0] - bb[0]) / sx : 2e9;
			maskParamF[5 + i * 4] = bb ? (origin[1] - bb[1]) / sy : 2e9;
			maskParamF[6 + i * 4] = bb ? 1 / sx : 0;
			maskParamF[7 + i * 4] = bb ? 1 / sy : 0;
		}
		device.queue.writeBuffer(maskParamBuf, 0, maskParamCPU);
		maskEntries = [
			{ binding: 0, resource: { buffer: maskParamBuf } },
			{ binding: 1, resource: active[0] ? active[0].view : dummyMaskView },
			{ binding: 2, resource: active[1] ? active[1].view : dummyMaskView },
			{ binding: 3, resource: active[2] ? active[2].view : dummyMaskView },
			{ binding: 4, resource: active[3] ? active[3].view : dummyMaskView },
			{ binding: 5, resource: maskSampler },
		];
		maskBG = device.createBindGroup({ layout: bglMask, entries: maskEntries });
		maskBGQ = null;
		return maskBG;
	}
	// gintBld 用の固定「マスク無し」BG（count=0・専用 param）＝building の maskParamBuf 共有によるフレーム毎 thrashing を避ける
	const emptyMaskParamBuf = device.createBuffer({ size: 96, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });   // count=0 で初期化（createBuffer はゼロ）
	const emptyMaskBG = device.createBindGroup({ layout: bglMask, entries: [
		{ binding: 0, resource: { buffer: emptyMaskParamBuf } },
		{ binding: 1, resource: dummyMaskView }, { binding: 2, resource: dummyMaskView },
		{ binding: 3, resource: dummyMaskView }, { binding: 4, resource: dummyMaskView }, { binding: 5, resource: maskSampler },
	] });
	function freeMeshWard(ward: string) {
		castRev++;
		for (const k of [...meshUp.keys()]) if (k === ward || k.startsWith(ward + "#")) cancelMeshUp(k);   // 転送待ちも一緒に捨てる
		for (const k of [...meshes.keys()]) {
			if (k !== ward && !k.startsWith(ward + "#")) continue;
			const p = meshes.get(k)!;
			p.vbo.destroy(); p.nbo.destroy(); p.ibo.destroy(); p.uvbo?.destroy(); p.cbo?.destroy(); p.mcbo?.destroy(); p.cs?.cub.destroy(); p.uvmbo?.destroy(); for (const t of p.meta?.texs || []) if (t !== mrTex1) t.tex.destroy(); p.paint?.tex.destroy(); for (const t of p.texs || []) t?.tex.destroy();
			meshes.delete(k);
		}
		const m = meshMasks.get(ward);
		if (m) { m.tex.destroy(); meshMasks.delete(ward); }
		meshHidden.delete(ward);
		maskSig = "\0";   // active 集合が変わり得る＝次フレーム再構築を強制
	}
	// バッチの剛体変換（glTF の rigid アニメ・W4）＝PB の xf（mat3x3f＝列ごとに 16B 詰め・float 196〜）と xt（float 208〜・w＝on）。null＝恒等＋off
	function writeXf(b: Float32Array, o: number, xf: ArrayLike<number> | null | undefined) {
		if (xf) { for (let c = 0; c < 3; c++) { b[o + 196 + c * 4] = xf[c * 3]; b[o + 197 + c * 4] = xf[c * 3 + 1]; b[o + 198 + c * 4] = xf[c * 3 + 2]; } b[o + 208] = xf[9]; b[o + 209] = xf[10]; b[o + 210] = xf[11]; b[o + 211] = 1; }
		else { b[o + 196] = 1; b[o + 197] = 0; b[o + 198] = 0; b[o + 200] = 0; b[o + 201] = 1; b[o + 202] = 0; b[o + 204] = 0; b[o + 205] = 0; b[o + 206] = 1; b[o + 208] = 0; b[o + 209] = 0; b[o + 210] = 0; b[o + 211] = 0; }
	}
	// 小分け転送（2026-11-04）：PLATEAU のバッチ（数 MB〜20MB）を writeBuffer 一発で上げると、非力な端末（Mali）では
	// その 1 フレームが 300〜670ms 止まり、デモ（区が次々に入れ替わる）が毎秒カクついた。素の建物バッチ（模型でない）は
	// 器だけ先に作り、中身は meshUpPump(ms) が時間予算の分だけ 256KB ずつ上げる。全部上がった時点で通常の登録（描画・被覆マスク）をする
	//＝半分だけ上がった建物は描かない・マスクがメッシュに先行しない。解放・同キーの差し替えは転送待ちも捨てる。
	const FLAT_VEC = rOpts.flatVec === true;
	const LINE_ELEV = rOpts.lineElev! | 0, LINE_ELEV_MOVE = rOpts.lineElevMove! | 0;
	const GND_HOLD = rOpts.gndHold! > 0 ? rOpts.gndHold! : 0;   // ?gndhold=MS（prepareGround）
	let gndBakeT = -1e9;   // 最後に地面アトラスを焼いた時刻（composeGround）   // ?lineelev／?lineelevmove（F.fineP.z・packFrame）
	let movingNow = false;   // このフレームはカメラが動いている（draw(opts.moving)）＝lineElevMove の物差し   // ?flatvec=1（診断）＝fill/line/bld/user slot の elevP を 0（地形系 slot＝mesh 引数あり＝そのまま）
	const ELEV_CHEAP = rOpts.elevCheap === true, NEAR_CLIP = rOpts.nearClip! > 0 ? rOpts.nearClip! : 0, CLIP_K = rOpts.clipK! > 0 ? 2 ** Math.round(rOpts.clipK!) : 1;   // NEAR_CLIP＝F.ellP.w（?nearclip）・CLIP_K＝clip 空間の倍率（?clipk=N＝2^N・F.nearP.w＝1/K）   // F.ellP.z（packFrame）＝建物の頂点の標高を 1 標本で（wgsl.ts elev1）
	const MESH_CHUNK = rOpts.meshChunk === true, UP_PIECE = 1 << 20;   // 既定オフ（2026-11-04 実機：4ms/フレーム×低 FPS では区が何十秒も立たなかった）＝?meshchunk=1 で試す。1 片 1MB
	interface MeshUp { data: MeshSetData; nrm: Int8Array; pre: { vbo: GPUBuffer; nbo: GPUBuffer; ibo: GPUBuffer }; jobs: { buf: GPUBuffer; src: ArrayBufferView; off: number }[] }
	const meshUp = new Map<string, MeshUp>(), meshSettled: MeshSetData[] = [];   // settled＝上がり切った／捨てた荷（同一性で ack を引く＝同じキーの差し替えでも取り違えない）
	function cancelMeshUp(key: string) {
		const u = meshUp.get(key); if (!u) return;
		u.pre.vbo.destroy(); u.pre.nbo.destroy(); u.pre.ibo.destroy();
		meshUp.delete(key); meshSettled.push(u.data);
	}
	function meshUpPump(ms: number): MeshSetData[] {
		const t0 = performance.now();
		while (meshUp.size) {
			const [key, u] = meshUp.entries().next().value!;
			while (u.jobs.length) {
				const j = u.jobs[0], v = j.src, n = Math.min(UP_PIECE, v.byteLength - j.off);
				device.queue.writeBuffer(j.buf, j.off, v.buffer, v.byteOffset + j.off, n);   // pos(f32)/nrm(4B/頂点)/idx(u32)＝長さは常に 4 の倍数
				j.off += n; if (j.off >= v.byteLength) u.jobs.shift();
				if (performance.now() - t0 >= ms) break;
			}
			if (u.jobs.length) break;   // 予算切れ＝続きは次フレーム
			meshUp.delete(key);
			setMeshSet(key, u.data, u.pre);   // 全部上がった＝通常の登録（器は上げ済みを使う）
			meshSettled.push(u.data);
			if (performance.now() - t0 >= ms) break;
		}
		return meshSettled.splice(0);
	}
	function setMeshSet(key: string, data: MeshSetData | null | undefined, pre?: MeshUp["pre"]) {
		castRev++;
		if (!pre) cancelMeshUp(key);   // 同キーの転送待ち＝新しい方が勝つ
		if (!data) { freeMeshWard(key); return; }   // key=区名：全バッチ+マスク解放
		if (MESH_CHUNK && !pre && data.pos?.length && data.idx?.length && !(data.uv && data.col) && data.pos.byteLength + data.idx.byteLength > UP_PIECE) {
			const nrm = data.nrm instanceof Int8Array ? data.nrm : Int8Array.from(data.nrm || new Int8Array(data.pos.length / 3 * 4));
			const mk = (v: ArrayBufferView, usage: number) => device.createBuffer({ size: (v.byteLength + 3) & ~3, usage: usage | GPUBufferUsage.COPY_DST });
			const p = { vbo: mk(data.pos, GPUBufferUsage.VERTEX), nbo: mk(nrm, GPUBufferUsage.VERTEX), ibo: mk(data.idx, GPUBufferUsage.INDEX) };
			meshUp.set(key, { data, nrm, pre: p, jobs: [{ buf: p.vbo, src: data.pos, off: 0 }, { buf: p.nbo, src: nrm, off: 0 }, { buf: p.ibo, src: data.idx, off: 0 }] });
			return;   // 登録は meshUpPump が上げ終えた時
		}
		const old = meshes.get(key);
		if (old) { old.vbo.destroy(); old.nbo.destroy(); old.ibo.destroy(); old.uvbo?.destroy(); old.cbo?.destroy(); old.mcbo?.destroy(); old.cs?.cub.destroy(); old.uvmbo?.destroy(); for (const t of old.meta?.texs || []) if (t !== mrTex1) t.tex.destroy(); for (const t of old.texs || []) t?.tex.destroy(); meshes.delete(key); }
		if (data.pos?.length && data.idx?.length) {
			const nrm = data.nrm instanceof Int8Array ? data.nrm : Int8Array.from(data.nrm || new Int8Array(data.pos.length / 3 * 4));
			const vbo = pre ? pre.vbo : device.createBuffer({ size: (data.pos.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
			const nbo = pre ? pre.nbo : device.createBuffer({ size: (nrm.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
			const ibo = pre ? pre.ibo : device.createBuffer({ size: (data.idx.byteLength + 3) & ~3, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
			if (!pre) {
				device.queue.writeBuffer(vbo, 0, data.pos.buffer, data.pos.byteOffset, data.pos.byteLength);
				device.queue.writeBuffer(nbo, 0, nrm.buffer, nrm.byteOffset, nrm.byteLength);
				device.queue.writeBuffer(ibo, 0, data.idx.buffer, data.idx.byteOffset, data.idx.byteLength);
			}
			const textured = !!(data.uv && data.col); let uvbo: GPUBuffer | null = null, cbo: GPUBuffer | null = null, texs: (MeshTex | null)[] | null = null, texBG: GPUBindGroup | null = null;   // 模型（glb 直読み）
			if (textured) {
				uvbo = device.createBuffer({ size: (data.uv!.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
				cbo = device.createBuffer({ size: (data.col!.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
				device.queue.writeBuffer(uvbo, 0, data.uv!.buffer, data.uv!.byteOffset, data.uv!.byteLength);
				device.queue.writeBuffer(cbo, 0, data.col!.buffer, data.col!.byteOffset, data.col!.byteLength);
				texs = (["tex", "texMR", "texN", "texOcc", "texEm"] as const).map((k, i) => meshTexture(data[k], TEX_SRGB[i]));   // baseColor＋材質 4 枚（#46 段 2）
				texBG = meshTexBG(texs);
			}
			let mcbo: GPUBuffer | null = null;   // CustomShader の positionMC（＋地物番号）
			if (textured && data.mc?.length) { mcbo = device.createBuffer({ size: (data.mc.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(mcbo, 0, data.mc.buffer, data.mc.byteOffset, data.mc.byteLength); }
			let uvmbo: GPUBuffer | null = null;   // property texture の texCoord
			if (textured && data.uvm?.length) { uvmbo = device.createBuffer({ size: (data.uvm.byteLength + 3) & ~3, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(uvmbo, 0, data.uvm.buffer, data.uvm.byteOffset, data.uvm.byteLength); }
			const meta = textured && data.meta?.props && data.meta.texs?.length ? { props: data.meta.props, sig: JSON.stringify(data.meta.props), texs: data.meta.texs.map(t => metaTexture(t)) } : null;
			const pb = data.pbr || null;   // 材質の数値（metallic, roughness, normalScale, occlusion, emissive[3]）＝無ければ既定（金属 0・粗さ 1）
			// α の扱い（模型）：cut＝これ未満は discard（MASK=alphaCutoff・OPAQUE=−1＝テクスチャの α を無視・BLEND=1/255）／blend＝半透明＝奥から手前・深度書き込み無し
			const blend = textured && data.alphaMode === "BLEND", cut = !textured ? -1 : data.alphaMode === "MASK" ? (data.alphaCutoff ?? 0.5) : blend ? 1 / 255 : -1;
			meshes.set(key, { vbo, nbo, ibo, textured, blend, cut, pre: blend && !!data.preOpaque, uvbo, cbo, texs, texBG, pbr: pb, csLit: data.csLit || "pbr", wind: !!data.wind, count: data.idx.length, origin: data.origin || [0, 0, 0],
				bbox: data.bbox || [1e9, 1e9, -1e9, -1e9], ward: data.ward || String(key).split("#")[0],
				lodH: data.lodH || null, lodCounts: data.lodCounts || null, liteCounts: data.liteCounts || null, backCull: !!data.backCull && !!data.wind, wound: !!data.wound, two: data.twoSided ? 1 : 0, noCull: !!data.noCull, colSrgb: !!data.colSrgb, noLift: !!data.noLift, baked: !!data.liftBaked, drape: !!data.drape, keep2d: !!data.keep2d,
				noCast: data.castShadow === false || (!!data.keep2d && data.castShadow !== true), custom: data.custom ?? null, split: data.split ?? 0, sh: data.sh && data.sh.length >= 27 ? Float32Array.from(data.sh) : null, ol: data.outline ? Float32Array.from(data.outline) : null, noClip: !!data.noClip, imagery: data.imagery ?? null, mcJ: data.mcJ && data.mcJ.length >= 9 ? Float32Array.from(data.mcJ) : null, mcbo, cs: null, uvmbo, meta,
				plain: MESH_FAST && textured && !texs!.some(Boolean) && noRibbon(nrm), flat: MESH_FAST && textured ? flatColOf(data.col, !!data.colSrgb) : null });   // 影を落とさない（#112 段 1）＝keep2d は出元が castShadow:true と言った時だけ落とす（統計の柱は落とさない）   // noLift＝地形へ持ち上げない（平面に浮かせる）／drape＝DTM 保証域に縛らず全ズームで地形へ持ち上げる／keep2d＝真俯瞰でも描き・高さの間引きをしない（統計の押し出し・2026-09-22）
		}
		// 被覆マスク（r8unorm・NEAREST）＝届いたバッチの断片(maskCells)だけをOR合成。
		// 旧・全量スナップショット差し替えはマスクがメッシュに先行し「基図は伏せたのに建物メッシュが無い」
		// 矩形の隙間を作った（demote/cancel/復元中断で顕在化）。断片方式ならマスクはメッシュと同時にしか
		// 育たず、解放は区単位（freeMeshWard＝メッシュとマスクを同時破棄）で対称＝隙間は構造的に出ない。
		if (data.ward && (data.maskCells || data.mask) && (data.maskN! | 0) > 0 && data.maskBbox) {
			const N = data.maskN! | 0;
			let m = meshMasks.get(data.ward), fresh = false;
			if (!m || m.n !== N) {
				if (m) m.tex.destroy();
				const tex = device.createTexture({ size: [N, N], format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
				m = { ward: data.ward, rev: 0, tex, view: tex.createView(), bbox: data.maskBbox, n: N, bytes: new Uint8Array(N * N) };
				meshMasks.set(data.ward, m);
				fresh = true;
			}
			m.bbox = data.maskBbox;
			orMaskBytes(m.bytes, data.maskCells, data.mask);   // 旧 worker 互換の全量 OR も（meshcull.ts）
			// 上げるのは断片が触れた行だけ（大きな区は格子 2048²＝4MB＝バッチ毎の全量上げは重い）。新規・全量 mask は全面
			const [r0, r1] = fresh || data.mask || !data.maskCells ? [0, N - 1] : maskRows(data.maskCells, N);
			if (r1 >= r0) device.queue.writeTexture({ texture: m.tex, origin: [0, r0] }, m.bytes, { offset: r0 * N, bytesPerRow: N, rowsPerImage: r1 - r0 + 1 }, [N, r1 - r0 + 1]);
			m.rev = ++maskRevSeq;
			maskSig = "\0";   // 次フレーム再構築
		}
	}
	function setMeshVis(ward: string, on: unknown) {
		castRev++;
		if (on) meshHidden.delete(ward); else meshHidden.add(ward);
		maskSig = "\0";   // 非表示区はマスクスロットから外す＝基図建物が戻る（次フレーム再構築）
	}
	// --- シーン（classic merge）：slot → { origin, draws, bld } ---
	const scenes: Record<string, SceneSlot> = {
		base: { origin: [0, 0], draws: [], bld: null },
		main: { origin: [0, 0], draws: [], bld: null },
		user: { origin: [0, 0], draws: [], bld: null },   // 利用者の vector source の塗りと線（段 8⑤）＝空なら slots に入らない＝今までと同じ絵
	};
	let dbg: DrawDbg | null = null;   // 直近フレームの描画実績（?drawhud=1 の実機計器。draw() が毎フレーム詰め替える）
	function makeBuf(data: ArrayBufferView, usage: number): GPUBuffer {
		const b = device.createBuffer({ size: (data.byteLength + 3) & ~3, usage: usage | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(b, 0, data.buffer, data.byteOffset, data.byteLength);
		return b;
	}
	const u8col = (col: ArrayLike<number>) => col instanceof Uint8Array ? col : Uint8Array.from(col, v => Math.max(0, Math.min(255, Math.round(v * 255))));   // geojson 由来 float32 の保険
	function disposeFadePrev(slot: string) {
		const fp = scenes[slot].fadePrev;
		if (!fp) return;
		for (const d of fp.draws) for (const b of d.bufs) b.destroy();
		if (fp.bld) for (const b of fp.bld.bufs) b.destroy();
		scenes[slot].fadePrev = null;
	}
	function disposeSlot(slot: string) {
		disposeFadePrev(slot);
		for (const d of scenes[slot].draws) for (const b of d.bufs) b.destroy();
		if (scenes[slot].bld) for (const b of scenes[slot].bld.bufs) b.destroy();
		if (scenes[slot].md) scenes[slot].md!.orgBuf.destroy();   // md シーン＝origins だけが自前（プールは常駐）
		scenes[slot] = { origin: scenes[slot].origin, draws: [], bld: null };
	}

	// --- タイル GPU 常駐プール（vt perf plan §4 step A・2026-10-22）＝gl/renderer.ts の multi_draw と同じ分業 ---
	// 配置（アロケータ）の権限は scene worker。ここは mdGrow（プール成長＝GPU 内コピー）／mdUp（タイルブロックの writeBuffer）／
	// mdScene（draw list 差し替え＝origins を instance step の頂点バッファ 1 本に詰める）を言われた通り実行するだけ。
	// 発行は WEBGL_multi_draw の代わりに「タイルごとの draw(count, 1, first, firstInstance=j)」（素朴なループ・render bundle は step B）。
	// 線は頂点属性なし＝線分レコード（8×u32＝scene worker の ensureUploaded）を storage で vertex_index/6 から引く（GL の RGBA32UI テクスチャの代わり）。
	// 切る条件は renderworker 側（?nomd=1・LOW_MEM は classic のまま＝裁定）。fade は無い（タイル単位の差し替え＝粒が小さい＝裁定）
	const MD_MAX_DRAWS = 4096;   // dl 1 束の最大 draw 数（GL の u_tileOff[] と違い上限は要らないが束は細かく＝scene worker のチャンク分割）
	const sceneHas = (s: SceneSlot): boolean => s.draws.length > 0 || !!(s.md && s.md.layers.length);
	const md = rOpts.noMD ? null : {
		fillV: { buf: null, bytes: 0 } as MDPool,   // 頂点 12B: pos f32×2 + col u8×4（interleave）
		fillI: { buf: null, bytes: 0 } as MDPool,   // index u32（値はプール絶対頂点番号＝upload 時に再ベース済み）
		bldV: { buf: null, bytes: 0 } as MDPool,    // 建物頂点 24B: pos f32×3 + shade f32 + anchor f32×2
		line: { buf: null, bytes: 0 } as MDPool,    // 線分 32B＝8×u32（storage）
		lineH: { buf: null, bytes: 0 } as MDPool,   // 線分ごとの焼いた高さ 8B＝f32×2（storage・線分プールと同じ番号・0＝焼いていない＝tunnel.ts の writeTunnelHab）
		fillQ: { buf: null, bytes: 0 } as MDPool,   // タイルの中の座標の頂点 8B: u16×2 + col u8×4（tilelocal.ts）
		lineQ: { buf: null, bytes: 0 } as MDPool,   // タイルの中の座標の線分 24B＝6×u32（storage）
		lineHQ: { buf: null, bytes: 0 } as MDPool,  // lineQ の線分ごとの焼いた高さ（lineH と同じ）
		ctl: { buf: null, bytes: 0 } as MDPool,     // 位置の格子（タイルごと (K+1)² の vec2f・storage）
		bldQ: { buf: null, bytes: 0 } as MDPool,    // タイルの中の座標の建物頂点 20B（tilelocal.ts）
		lineBG: null as GPUBindGroup | null, lineOver: false, lineQBG: null as GPUBindGroup | null, ptQBG: null as GPUBindGroup | null,
	};
	let memPool = 0, mdSceneRev = 0;   // プール 4 本の確保量（?hud=1 の台帳）・dl の版（影を落とす側の鍵）
	const bglSeg = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }, { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }, { binding: 2, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }] });   // 線分プール＋paint 表＋焼いた高さ
	const bglPt = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } }] });
	const roS = (binding: number): GPUBindGroupLayoutEntry => ({ binding, visibility: GPUShaderStage.VERTEX, buffer: { type: "read-only-storage" } });
	const bglPtQ = device.createBindGroupLayout({ entries: [roS(0), roS(1)] });   // タイルの中の座標の塗り＝paint 表＋位置の格子
	const bglSegQ = device.createBindGroupLayout({ entries: [0, 1, 2, 3].map(b => ({ ...roS(b), visibility: VC })) });   // タイルの中の座標の線＝線分プール＋paint 表＋焼いた高さ＋位置の格子   // 塗りの md の派生＝group(3) に paint 表だけ
	const bglEmpty = device.createBindGroupLayout({ entries: [] });   // 線の MD 派生＝group(3) に線分プール・素の派生では group(2) が空
	const emptyBG = device.createBindGroup({ layout: bglEmpty, entries: [] });
	const MD_FILL_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }, { shaderLocation: 1, offset: 8, format: "unorm8x4" }] },   // fillV（12B interleave）
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },   // a_tile＝origins[j]（firstInstance=j）
	];
	const MD_LINE_BUFS: GPUVertexBufferLayout[] = [{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x2" }] }];
	const MD_BLD_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32" }, { shaderLocation: 2, offset: 16, format: "float32x2" }] },   // bldV（24B interleave）
		{ arrayStride: 8, stepMode: "instance", attributes: [{ shaderLocation: 3, offset: 0, format: "float32x2" }] },
	];
	const MD_FILLQ_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: "uint32" }, { shaderLocation: 1, offset: 4, format: "unorm8x4" }] },   // fillQ（8B＝タイルの中の座標 u16×2・色）
		{ arrayStride: 12, stepMode: "instance", attributes: [{ shaderLocation: 2, offset: 0, format: "float32x3" }] },   // [ox, oy, 位置の格子の番号]
	];
	const MD_LINEQ_BUFS: GPUVertexBufferLayout[] = [{ arrayStride: 12, stepMode: "instance", attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }];
	const MD_BLDQ_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 20, attributes: [{ shaderLocation: 0, offset: 0, format: "uint32" }, { shaderLocation: 1, offset: 4, format: "float32" }, { shaderLocation: 2, offset: 8, format: "float32" }, { shaderLocation: 3, offset: 12, format: "uint32" }, { shaderLocation: 4, offset: 16, format: "float32" }] },   // bldQ（20B）
		{ arrayStride: 12, stepMode: "instance", attributes: [{ shaderLocation: 5, offset: 0, format: "float32x3" }] },   // [ox, oy, 位置の格子の番号]
	];
	const MD_STRIDE: Record<string, number> = { fillV: 12, fillI: 4, bldV: 24, line: 32, lineH: 8, fillQ: 8, lineQ: 24, lineHQ: 8, ctl: TILE_CTL_BYTES, bldQ: 20 };
	const MD_USAGE: Record<string, number> = { fillV: GPUBufferUsage.VERTEX, fillI: GPUBufferUsage.INDEX, bldV: GPUBufferUsage.VERTEX, line: GPUBufferUsage.STORAGE, lineH: GPUBufferUsage.STORAGE, fillQ: GPUBufferUsage.VERTEX, lineQ: GPUBufferUsage.STORAGE, lineHQ: GPUBufferUsage.STORAGE, ctl: GPUBufferUsage.STORAGE, bldQ: GPUBufferUsage.VERTEX };
	function mdLineBG(): void {   // 線分プールの束縛（成長で作り直す）。binding 上限（既定 128MB＝4M 線分）を超える分は描けない＝警告だけ（テクスチャ退避は後段）
		const lim = device.limits.maxStorageBufferBindingSize, p = md!.line, ph = md!.lineH;
		if (!p.buf || !ph.buf) return;
		if (p.bytes > lim && !md!.lineOver) { md!.lineOver = true; console.warn(`[gpu] md line pool ${p.bytes >> 20}MB exceeds maxStorageBufferBindingSize ${lim >> 20}MB = segments beyond the limit are not drawn`); }
		md!.lineBG = device.createBindGroup({ layout: bglSeg, entries: [{ binding: 0, resource: { buffer: p.buf!, offset: 0, size: Math.min(p.bytes, lim) } }, { binding: 1, resource: { buffer: pt.buf } }, { binding: 2, resource: { buffer: ph.buf, offset: 0, size: Math.min(ph.bytes, lim) } }] });
	}
	function mdQBG(): void {   // タイルの中の座標の束縛（線分プール・高さ・位置の格子・paint 表のどれかが伸びたら作り直す）
		const lim = device.limits.maxStorageBufferBindingSize, m = md!, c = m.ctl;
		m.ptQBG = c.buf ? device.createBindGroup({ layout: bglPtQ, entries: [{ binding: 0, resource: { buffer: pt.buf } }, { binding: 1, resource: { buffer: c.buf, offset: 0, size: Math.min(c.bytes, lim) } }] }) : null;
		m.lineQBG = c.buf && m.lineQ.buf && m.lineHQ.buf ? device.createBindGroup({ layout: bglSegQ, entries: [{ binding: 0, resource: { buffer: m.lineQ.buf, offset: 0, size: Math.min(m.lineQ.bytes, lim) } }, { binding: 1, resource: { buffer: pt.buf } }, { binding: 2, resource: { buffer: m.lineHQ.buf, offset: 0, size: Math.min(m.lineHQ.bytes, lim) } }, { binding: 3, resource: { buffer: c.buf, offset: 0, size: Math.min(c.bytes, lim) } }] }) : null;
	}
	// paint 表の (b) 類（painttable-store.ts・vt perf plan §5・GL2 の RGBA32F と対）：行の値（2 語＝色・線の半幅）を storage buffer に。行は scene worker が常駐の荷（mdUp の rows）に添える＝塊より先に着く。
	// 書き換えは描く前に一度（汚れた行の範囲＝ptFlush・地面アトラスの前）。伸びた時は作り直して全部＝表を掴む束縛（塗り＝ptBG・線＝lineBG）も作り直す
	const ptStore = createPtStore(), pt = { buf: device.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }), bytes: 64, bg: null as GPUBindGroup | null };
	const ptBG = (): GPUBindGroup => pt.bg ??= device.createBindGroup({ layout: bglPt, entries: [{ binding: 0, resource: { buffer: pt.buf } }] });
	function ptFlush(): void {
		const dirty = ptStore.takeDirty(); if (!dirty) return;
		const data = ptStore.data, B = PT_ROW_F32 * 4;
		if (data.byteLength > pt.bytes) {
			pt.buf.destroy();
			pt.buf = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); pt.bytes = data.byteLength; pt.bg = null;
			device.queue.writeBuffer(pt.buf, 0, data);
			if (md && md.line.buf) mdLineBG();
			if (md) mdQBG();
			return;
		}
		device.queue.writeBuffer(pt.buf, dirty[0] * B, data.buffer, dirty[0] * B, (dirty[1] - dirty[0] + 1) * B);
	}
	// 地面アトラス（3D の塗り）の表を読む描く列の DrawP＝役割 normal の写しに pzO.z（1・2）を足した 2 スロット（アトラスの合成は層の鍵表（lxSlot）より先に走る＝専用の束縛）
	const ptAtlBuf = device.createBuffer({ size: PARAM_SLOT * 2, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
	const ptAtlBG = [1, 2].map(k => device.createBindGroup({ layout: bgl1, entries: [{ binding: 0, resource: { buffer: ptAtlBuf, offset: (k - 1) * PARAM_SLOT, size: DRAWP_B } }, ...patEntries(patDummyView)] }));
	const ptAtlCPU = new Float32Array(PARAM_SLOT / 4 * 2);
	function mdGrow(pool: string, units: number): void {   // 新バッファ確保＋GPU 内コピー（CPU の再アップロード無し）。copy と後続の up は同じ queue 順＝up が成長を追い越さない
		const p = (md as unknown as Record<string, MDPool | undefined>)[pool]; if (!p || !MD_STRIDE[pool]) return;
		const bytes = units * MD_STRIDE[pool];
		if (bytes <= p.bytes) return;
		const nb = device.createBuffer({ size: bytes, usage: MD_USAGE[pool] | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
		if (p.buf) {
			const enc = device.createCommandEncoder();
			enc.copyBufferToBuffer(p.buf, 0, nb, 0, p.bytes);
			device.queue.submit([enc.finish()]);
			p.buf.destroy();   // submit 済み＝GPU 側は完了まで生きる
		}
		memPool += bytes - p.bytes;
		p.buf = nb; p.bytes = bytes;
		if (pool === "line") mdGrow("lineH", units);   // 焼いた高さの列は線分プールと同じ本数（作りたては 0＝焼いていない）
		if (pool === "lineH") mdLineBG();
		if (pool === "lineQ") mdGrow("lineHQ", units);
		if (pool === "lineHQ" || pool === "ctl") mdQBG();
	}
	function mdUpload(u: MDUpload): void {   // タイル 1 枚分のブロック転送＝writeBuffer（queue 順）。base は要素単位
		if (u.fill && md!.fillV.buf) device.queue.writeBuffer(md!.fillV.buf, u.fill.base * 12, u.fill.buf);
		if (u.idx) idxUps.mark(u.idx.base, u.idx.arr.length);
		if (u.idx && md!.fillI.buf) device.queue.writeBuffer(md!.fillI.buf, u.idx.base * 4, u.idx.arr);
		if (u.line && md!.line.buf) device.queue.writeBuffer(md!.line.buf, u.line.base * 32, u.line.arr);
		if (u.line && !u.lineQ && md!.lineH.buf) device.queue.writeBuffer(md!.lineH.buf, u.line.base * 8, u.lineH && u.lineH.length === u.line.arr.length >> 2 ? u.lineH : new Float32Array(u.line.arr.length >> 2));   // 焼いていないタイルは 0 で埋める（前にその場所を使ったタイルの高さを残さない）
		if (u.bld && md!.bldV.buf) device.queue.writeBuffer(md!.bldV.buf, u.bld.base * 24, u.bld.arr);
		if (u.bldQ && md!.bldQ.buf) device.queue.writeBuffer(md!.bldQ.buf, u.bldQ.base * 20, u.bldQ.buf);
		if (u.treeX && md!.bldQ.buf) treeExpand(u.treeX, md!.bldQ);
		if (u.powerX && md!.bldQ.buf) powerExpand(u.powerX, md!.bldQ);
		if (u.fillQ && md!.fillQ.buf) device.queue.writeBuffer(md!.fillQ.buf, u.fillQ.base * 8, u.fillQ.buf);
		if (u.lineQ && md!.lineQ.buf) device.queue.writeBuffer(md!.lineQ.buf, u.lineQ.base * 24, u.lineQ.arr);
		if (u.lineQ && md!.lineHQ.buf) device.queue.writeBuffer(md!.lineHQ.buf, u.lineQ.base * 8, u.lineH && u.lineH.length === u.lineQ.arr.length / 3 ? u.lineH : new Float32Array(u.lineQ.arr.length / 3));
		if (u.ctl && md!.ctl.buf) device.queue.writeBuffer(md!.ctl.buf, u.ctl.base * TILE_CTL_BYTES, u.ctl.arr);
		if (u.rows) ptStore.rows(u.rows);   // paint 表の (b) 類の行（塊より先）
	}
	// 森の木（trees.ts・?trees=1 の試し）：1 本 8 B を受け取り、建物の頂点プール（bldQ）の中へ GPU で 1 回だけ三角形に開く（treeshape.ts）＝送る量は 8 B/本・毎コマは建物と同じ描き方
	let treePipe: GPUComputePipeline | null = null;
	function treeExpand(t: { base: number; w: ArrayBuffer; nCon: number; nv: number; j: number[] }, pool: MDPool): void {
		const lim = device.limits.maxStorageBufferBindingSize, end = (t.base + t.nv) * 20, ob = t.nv * 20;
		if (!t.nv || !pool.buf || end > pool.bytes || ob > lim) { if (t.nv) console.warn(`[gpu] trees not expanded: ${ob >> 20}MB`); return; }
		treePipe ??= device.createComputePipeline({ label: "treeExpand", layout: "auto", compute: { module: device.createShaderModule({ label: "treeExpand", code: treeExpandWgsl() }), entryPoint: "cs" } });
		const prm = new ArrayBuffer(48), pu = new Uint32Array(prm), pf = new Float32Array(prm);
		pu[0] = 0; pu[1] = Math.floor(t.w.byteLength / (4 * TREE_WORDS)); pu[2] = t.nCon; pu[3] = t.nv; pf.set(t.j.slice(0, 4), 4); pf[8] = t.j[4];
		const ub = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), wb = device.createBuffer({ size: Math.max(16, t.w.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(ub, 0, prm); device.queue.writeBuffer(wb, 0, t.w);
		// 開く先は使い捨ての storage（頂点プールに STORAGE を付けない＝描く時の扱いを前の版と同じにする）→ プールへ写す
		const sb = device.createBuffer({ size: ob, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
		const bg = device.createBindGroup({ layout: treePipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: { buffer: wb } }, { binding: 2, resource: { buffer: sb } }] });
		const enc = device.createCommandEncoder(), cp = enc.beginComputePass(), ng = Math.ceil(t.nv / 64);
		cp.setPipeline(treePipe); cp.setBindGroup(0, bg); cp.dispatchWorkgroups(Math.min(ng, 65535), Math.ceil(ng / 65535)); cp.end();
		enc.copyBufferToBuffer(sb, 0, pool.buf, t.base * 20, ob);
		device.queue.submit([enc.finish()]);
		ub.destroy(); wb.destroy(); sb.destroy();   // submit 済み＝GPU 側は完了まで生きる
	}
	// 鉄塔と電線（towershape.ts・2026-12-25 Kenji「GPU使うべき」）：1 基 12 B・1 径間 8 B を受け取り、木と同じく建物の頂点プールの中へ GPU で 1 回だけ広げる。型の三角形は 1 回だけ GPU に置く
	let powerPipe: GPUComputePipeline | null = null, powerTpl: GPUBuffer | null = null;
	function powerExpand(t: { base: number; w: ArrayBuffer; s: ArrayBuffer; nT: number; nv: number; j: number[] }, pool: MDPool): void {
		const lim = device.limits.maxStorageBufferBindingSize, end = (t.base + t.nv) * 20, ob = t.nv * 20;
		if (!t.nv || !pool.buf || end > pool.bytes || ob > lim) { if (t.nv) console.warn(`[gpu] power not expanded: ${ob >> 20}MB`); return; }
		powerPipe ??= device.createComputePipeline({ label: "powerExpand", layout: "auto", compute: { module: device.createShaderModule({ label: "powerExpand", code: powerExpandWgsl() }), entryPoint: "cs" } });
		if (!powerTpl) { const d = towerTplData(); powerTpl = device.createBuffer({ label: "towerTpl", size: d.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(powerTpl, 0, d); }
		const prm = new ArrayBuffer(48), pu = new Uint32Array(prm), pf = new Float32Array(prm);
		pu[0] = t.nT; pu[1] = Math.floor(t.s.byteLength / (4 * POWER_SW)); pu[2] = t.nv; pf.set(t.j.slice(0, 4), 4); pf[8] = t.j[4];
		const ub = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const wb = device.createBuffer({ size: Math.max(16, t.w.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST }), sw = device.createBuffer({ size: Math.max(16, t.s.byteLength), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(ub, 0, prm); device.queue.writeBuffer(wb, 0, t.w); if (t.s.byteLength) device.queue.writeBuffer(sw, 0, t.s);
		const sb = device.createBuffer({ size: ob, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
		const bg = device.createBindGroup({ layout: powerPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ub } }, { binding: 1, resource: { buffer: wb } }, { binding: 2, resource: { buffer: sw } }, { binding: 3, resource: { buffer: powerTpl } }, { binding: 4, resource: { buffer: sb } }] });
		const enc = device.createCommandEncoder(), cp = enc.beginComputePass(), ng = Math.ceil(t.nv / 64);
		cp.setPipeline(powerPipe); cp.setBindGroup(0, bg); cp.dispatchWorkgroups(Math.min(ng, 65535), Math.ceil(ng / 65535)); cp.end();
		enc.copyBufferToBuffer(sb, 0, pool.buf, t.base * 20, ob);
		device.queue.submit([enc.finish()]);
		ub.destroy(); wb.destroy(); sw.destroy(); sb.destroy();
	}
	function mdScene(m: MDSceneMsg): void {   // draw list 差し替え＝GPU 転送は origins（8B×draw 数）だけ。layers は li 昇順＝painter 順
		if (!scenes[m.slot]) return;
		const pT0 = (self as PerfSelf).__perfScene ? performance.now() : 0;   // 計器 b＝classic の setScene と同じ行（md では µs 級が期待）
		sceneRev++; mdSceneRev++;
		disposeSlot(m.slot);
		let n = 0;
		for (const L of m.layers) n += L.counts.length;
		if (m.bld) for (const e of m.bld) n += e.counts.length;
		let nf = 0;
		for (const L of m.layers) nf += L.origins.length;
		if (m.bld) for (const e of m.bld) nf += e.origins.length;
		const org = new Float32Array(Math.max(3, nf));   // origins の値（束ごとに 2 値/draw・タイルの中の座標の束は 3 値/draw）
		let at = 0;
		const put = (o: Float32Array): number => { const off = at * 4; org.set(o, at); at += o.length; return off; };
		const layers: MDLayer[] = m.layers.map(L => {
			const cj = L.cj || 0, dash = L.kind === "line" ? dashU(L.dash, cj) : null, fx = L.fx || null;
			return { kind: L.kind, li: L.li, q: !!L.q, counts: L.counts, offsets: L.offsets, firsts: L.firsts, orgOff: put(L.origins), org: L.q && L.kind === "line" ? L.origins : null, bbs: L.bbs || null, ...(L.pat ? { pat: L.pat } : {}), cj, dash, fx,
				lxk: L.kind === "fill" ? fillLxk(fx, L.pat) : lineLxk(cj, L.dash, fx, L.lt), pz: L.pz || null, pt: L.pt || 0, lt: L.lt || null };
		});
		const bld = m.bld ? m.bld.map(e => ({ counts: e.counts, firsts: e.firsts, orgOff: put(e.origins), q: !!e.q })) : null;
		const orgBuf = device.createBuffer({ size: org.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(orgBuf, 0, org);
		scenes[m.slot] = { origin: m.origin, draws: [], bld: null, md: { layers, bld, orgBuf } };
		if (pT0) {
			const ms = performance.now() - pT0;
			if (ms > 4) ((self as PerfSelf).__perfHitch ||= { elev: 0, scene: 0 }).scene++;
			console.log(`[scene] apply ${m.slot} ${ms.toFixed(1)}ms ${(org.byteLength / 1024) | 0}KB layers=${layers.length} md=1 draws=${n}`);
		}
	}
	// MD の派生パイプライン（素／影／面／影＋面 × sampleCount・遅延）＝本体と同じモジュール文字列に mdize を掛けて頂点レイアウトだけ替える。
	// 線は group(3) に線分プール（素の派生は group(2) が空のレイアウト）。建物は origins を属性で受ける＝bind group は本体と同じ。
	// label は本体と同じ名（fragDepthWgsl の対象判定＝building 系だけ）
	const mdPipeCache = new Map<string, MDPipes>(), mdModCache = new Map<string, GPUShaderModule>();
	const mdMod = (key: string, src: string, label: string): GPUShaderModule => { let m = mdModCache.get(key); if (!m) mdModCache.set(key, m = mkMod(src, label)); return m; };
	const lineCs = createLineCs({ device, lineSrc: rOpts.lineDbg ? lineDbgWgsl(LINE_WGSL, rOpts.lineDbg) : LINE_WGSL, mkMod, target, bgl0, bgl1, bglSegQ, depth: test => test ? dsTest : dsOff, timestamps: () => passTS("map") });   // 時刻は主パスと同じ札＝動的解像度と GPU の格付けが計算パスの分も数える
	function mdPipeSet(variant: "p" | "r" | "c" | "cr", sc: number): MDPipes {
		const key = `${variant}:${sc}`;
		let p = mdPipeCache.get(key); if (p) return p;
		const src = variant === "p" ? { fill: FILL_WGSL, line: LINE_WGSL, bld: BUILDING_WGSL, lbl: "" } : variant === "r" ? { fill: FILL_SH_WGSL, line: LINE_SH_WGSL, bld: BUILDING_SH_WGSL, lbl: "Sh" }
			: variant === "c" ? { fill: FILL_CLIP_WGSL, line: LINE_CLIP_WGSL, bld: BUILDING_CLIP_WGSL, lbl: "Clip" } : { fill: FILL_SH_CLIP_WGSL, line: LINE_SH_CLIP_WGSL, bld: BUILDING_SH_CLIP_WGSL, lbl: "ShClip" };
		const g2 = variant === "p" ? bglEmpty : variant === "r" ? sh!.bgl : variant === "c" ? cl!.bgl : cl!.bglShCl;   // その派生が group(2) に張る物
		const layFill = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, g2, bglPt] });   // 塗りの md＝group(3) に paint 表（素の派生は group(2) が空）
		const layBld = variant === "p" ? bldLayout : variant === "r" ? sh!.lay.bld : variant === "c" ? cl!.lay.bld : cl!.laySh.bld;
		const layLine = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, g2, bglSeg] });
		const mf = mdMod(`fill${src.lbl}`, mdFillWgsl(src.fill, "FillOut", `FILL_MD${src.lbl}`), `fill${src.lbl}`);
		const ml = mdMod(`line${src.lbl}`, mdLineWgsl(src.line, `LINE_MD${src.lbl}`), `line${src.lbl}`);
		const mb = mdMod(`bld${src.lbl}`, mdBldWgsl(src.bld, `BUILDING_MD${src.lbl}`), `building${src.lbl}`);
		const layFillQ = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, g2, bglPtQ] }), layLineQ = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, g2, bglSegQ] });
		const mfq = (): GPUShaderModule => mdMod(`fillQ${src.lbl}`, mdFillQWgsl(src.fill, "FillOut", `FILL_MD${src.lbl}`), `fill${src.lbl}`);
		const mbq = (): GPUShaderModule => mdMod(`bldQ${src.lbl}`, mdBldQWgsl(src.bld, `BUILDING_MD${src.lbl}`), `building${src.lbl}`);
		const layBldQ = device.createPipelineLayout({ bindGroupLayouts: variant === "p" ? [bgl0, bgl1, bglMaskQ] : [bgl0, bgl1, bglMaskQ, g2] });
		const mlq = (): GPUShaderModule => mdMod(`lineQ${src.lbl}`, mdLineQWgsl(src.line, `LINE_MD${src.lbl}`), `line${src.lbl}`);
		const ms = { count: sc };
		const pipe = (mod: GPUShaderModule, bufs: GPUVertexBufferLayout[], ds: GPUDepthStencilState, lay: GPUPipelineLayout, tgt = target) => device.createRenderPipeline({ label: lbl(), layout: lay, vertex: { module: mod, entryPoint: "vs", buffers: bufs },
			fragment: { module: mod, entryPoint: "fs", targets: [tgt] }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: ds, multisample: ms });
		p = pipeSet(`md${sc}x`, LAZY, { fillOff: () => pipe(mf, MD_FILL_BUFS, dsOff, layFill), fillTest: () => pipe(mf, MD_FILL_BUFS, dsTest, layFill), lineOff: () => pipe(ml, MD_LINE_BUFS, dsOff, layLine), lineTest: () => pipe(ml, MD_LINE_BUFS, dsTest, layLine),
			bldQ: () => pipe(mbq(), MD_BLDQ_BUFS, dsWriteBld, layBldQ), bldQPre: () => pipe(mbq(), MD_BLDQ_BUFS, dsWriteBld, layBldQ, { format, writeMask: 0 }),
			fillQOff: () => pipe(mfq(), MD_FILLQ_BUFS, dsOff, layFillQ), fillQTest: () => pipe(mfq(), MD_FILLQ_BUFS, dsTest, layFillQ), lineQOff: () => pipe(mlq(), MD_LINEQ_BUFS, dsOff, layLineQ), lineQTest: () => pipe(mlq(), MD_LINEQ_BUFS, dsTest, layLineQ), bld: () => pipe(mb, MD_BLD_BUFS, dsWriteBld, layBld), bldPre: () => pipe(mb, MD_BLD_BUFS, dsWriteBld, layBld, { format, writeMask: 0 }) });   // bldPre＝半透明の建物の奥行きだけ先に（色を書かない）
		mdPipeCache.set(key, p);
		return p;
	}
	let mdCastPipe: GPURenderPipeline | null = null, mdCastClipPipe: GPURenderPipeline | null = null;   // 影を落とす側（建物・深度だけ・#112）＝md シーンの建物も影を落とす
	function mdCast(clip: boolean): GPURenderPipeline {
		const have = clip ? mdCastClipPipe : mdCastPipe; if (have) return have;
		const mod = mkMod(mdBldWgsl(clip ? BUILDING_CAST_CLIP_WGSL : BUILDING_CAST_WGSL, clip ? "BUILDING_CAST_CLIP_MD" : "BUILDING_CAST_MD"), clip ? "buildingCastClip" : "buildingCast");
		const pipe = device.createRenderPipeline({ label: clip ? "mdCastClip" : "mdCast", layout: clip ? cl!.layCast.bld : bldLayout, vertex: { module: mod, entryPoint: "vs", buffers: MD_BLD_BUFS },
			fragment: { module: mod, entryPoint: "fs", targets: [] }, primitive: { topology: "triangle-list" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBiasSlopeScale: 3 } });
		if (clip) mdCastClipPipe = pipe; else mdCastPipe = pipe;
		return pipe;
	}
	const mdCastQPipes: (GPURenderPipeline | null)[] = [null, null];   // 同じ・建物の頂点がタイルの中の座標の束（group(2) に位置の格子）
	function mdCastQ(clip: boolean): GPURenderPipeline {
		const k = clip ? 1 : 0, have = mdCastQPipes[k]; if (have) return have;
		const mod = mkMod(mdBldQWgsl(clip ? BUILDING_CAST_CLIP_WGSL : BUILDING_CAST_WGSL, clip ? "BUILDING_CAST_CLIP_MD" : "BUILDING_CAST_MD"), clip ? "buildingCastClip" : "buildingCast");
		const lay = device.createPipelineLayout({ bindGroupLayouts: clip ? [bgl0, bgl1, bglMaskQ, cl!.bgl] : [bgl0, bgl1, bglMaskQ] });
		return mdCastQPipes[k] = device.createRenderPipeline({ label: clip ? "mdCastClipQ" : "mdCastQ", layout: lay, vertex: { module: mod, entryPoint: "vs", buffers: MD_BLDQ_BUFS },
			fragment: { module: mod, entryPoint: "fs", targets: [] }, primitive: { topology: "triangle-list" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less", depthBiasSlopeScale: 3 } });
	}
	/** md の建物の束を描く：頂点の形（q）が変わる所でパイプライン・group(2)・頂点バッファを替える（q の束は位置の格子が無ければ描かない） */
	function drawBldRuns(p: GPURenderPassEncoder, runs: MDBldRun[], pipe: GPURenderPipeline, pipeQ: () => GPURenderPipeline, mask: GPUBindGroup, orgBuf: GPUBuffer, onRun?: (c: number) => void): void {
		let cur: boolean | null = null;
		for (const e of runs) {
			if (e.q !== cur) {
				if (e.q) { const mq = maskQ(); if (!mq || !md!.bldQ.buf) continue; p.setPipeline(pipeQ()); p.setBindGroup(2, mq); p.setVertexBuffer(0, md!.bldQ.buf); }
				else { p.setPipeline(pipe); p.setBindGroup(2, mask); p.setVertexBuffer(0, md!.bldV.buf!); }
				cur = e.q;
			}
			p.setVertexBuffer(1, orgBuf, e.orgOff);
			for (let j = 0; j < e.counts.length; j++) { p.draw(e.counts[j], 1, e.firsts[j], j); onRun?.(e.counts[j]); }
		}
	}
	function setScene(s: SceneData, slot = "main") {
		if (!scenes[slot]) return;   // overlay 等の未知スロットは対象外
		const pT0 = (self as PerfSelf).__perfScene ? performance.now() : 0;   // 計器 b（?perf=1）
		sceneRev++;   // 地面アトラス（3D の塗り）の再合成の鍵
		// クロスフェード：main の同一原点差し替え（ロード流入中の典型）は旧シーンを FADE_MS だけ温存し
		// 新シーンをα昇順で重ねる＝classic merge の「ポンッ」を溶かす（モバイルのパラパラ感対策）。
		// 原点が変わる大移動は従来どおり即替え（旧シーンの Frame origin が異なり二重描画できないため）。
		// ?nofade=1＝クロスフェードを丸ごと止める切り分けノブ（WebGPU にしか無い機構＝実機で「遷移中だけ壊れる」
		// 現象の容疑者。Android 実機で基図が黒く落ちる報告 2026-08-03。旧シーンは即破棄＝Phase 6 以前の挙動）。
		let keepPrev: { draws: SceneDraw[]; bld: SceneBld | null } | null = null;
		if (!rOpts.noFade && !s.noFade && slot === "main" && scenes[slot].draws.length && scenes[slot].origin && s.origin
			&& scenes[slot].origin[0] === s.origin[0] && scenes[slot].origin[1] === s.origin[1]) {
			disposeFadePrev(slot);
			keepPrev = { draws: scenes[slot].draws, bld: scenes[slot].bld };
			scenes[slot].draws = []; scenes[slot].bld = null;   // disposeSlot に破棄させない（付け替え）
		}
		disposeSlot(slot);
		const draws: SceneDraw[] = [];
		for (let L of s.layers || []) {
			if (!L) continue;
			if (L.kind === "fill") {
				if (!L.pos.length || (NO_LX && L.pat)) continue;   // ?nolx=1＝模様の塗りは描かない（旧）
				const bPos = makeBuf(L.pos, GPUBufferUsage.VERTEX), bCol = makeBuf(u8col(L.col), GPUBufferUsage.VERTEX);
				const hasIdx = L.idx && L.idx.length;
				const bIdx = hasIdx ? makeBuf(L.idx instanceof Uint32Array ? L.idx : Uint32Array.from(L.idx), GPUBufferUsage.INDEX) : null;
				const fx = L.fx || null, pat = L.pat || null;
				draws.push({ kind: "fill", li: L.li, bufs: bIdx ? [bPos, bCol, bIdx] : [bPos, bCol], bPos, bCol, bIdx, count: hasIdx ? L.idx.length : L.pos.length / 2, fx, pat, lxk: fillLxk(fx, pat), pz: L.pz || null });
			} else {
				if (NO_LX && L.dist) L = chopDash(L, s.origin);   // ?nolx=1＝破線は CPU で刻む（旧＝作ったタイルの z の尺）
				if (!L.half.length) continue;
				const n = L.half.length, J = NO_LX ? null : L.jf || null, pad = !!J;
				// 端と継ぎ（S-P1-1）を持つ層は P1 の前・P2 の後ろに 1 線分ぶんの余白を置き、同じバッファを 1 線分（8B）ずらして前の始点 p0・次の終点 p3 としても読む（GL2 と同じ）
				const padA = (a: Float32Array, head: boolean): Float32Array => { const b = new Float32Array(a.length + 2); b.set(a, head ? 2 : 0); return b; };
				const bP1 = makeBuf(pad ? padA(L.P1, true) : L.P1, GPUBufferUsage.VERTEX), bP2 = makeBuf(pad ? padA(L.P2, false) : L.P2, GPUBufferUsage.VERTEX);
				const ch = new ArrayBuffer(n * 8), chU8 = new Uint8Array(ch), chF = new Float32Array(ch), col = u8col(L.col);   // 色（RGBA8）＋半幅（f32）の interleave
				for (let i = 0; i < n; i++) { chU8[i * 8] = col[i * 4]; chU8[i * 8 + 1] = col[i * 4 + 1]; chU8[i * 8 + 2] = col[i * 4 + 2]; chU8[i * 8 + 3] = col[i * 4 + 3]; chF[i * 2 + 1] = L.half[i]; }
				const bCH = makeBuf(chF, GPUBufferUsage.VERTEX);
				let bOff: GPUBuffer | null = null;   // line-offset か焼いた高さ（hab）を持つ層だけ（無い層は共有の 0 列）＝[off, tS, tE, hA, hB] の 20B
				const hab = L.hab && L.hab.length === n * 2 ? L.hab : null;
				if (L.off || hab) { const oh = new Float32Array(n * 5); for (let i = 0; i < n; i++) { if (L.off) { oh[i * 5] = L.off[i * 3]; oh[i * 5 + 1] = L.off[i * 3 + 1]; oh[i * 5 + 2] = L.off[i * 3 + 2]; } if (hab) { oh[i * 5 + 3] = hab[i * 2]; oh[i * 5 + 4] = hab[i * 2 + 1]; } } bOff = makeBuf(oh, GPUBufferUsage.VERTEX); }
				let bJd: GPUBuffer | null = null;   // [jf, dist]＝端と継ぎの旗（S-P1-1）・破線の始点までの距離（S-P1-3）を持つ層だけ（無い層は共有の 0 列）
				if (J || L.dist) { const jd = new Float32Array(n * 2); for (let i = 0; i < n; i++) { jd[i * 2] = J ? J[i] : 0; jd[i * 2 + 1] = L.dist ? L.dist[i] : 0; } bJd = makeBuf(jd, GPUBufferUsage.VERTEX); }
				if (!bOff || !bJd) zeroOffFit(n);
				const cj = J ? L.cj ?? 0 : 0, dash = L.dist ? dashU(L.dash, cj) : null, fx = L.fx || null;
				const bufs = [bP1, bP2, bCH]; if (bOff) bufs.push(bOff); if (bJd) bufs.push(bJd);
				draws.push({ kind: "line", li: L.li, bufs, bP1, bP2, bCH, bOff, bJd, pad, count: n, cj, dash, fx, lxk: lineLxk(cj, dash ? L.dash : undefined, fx, L.lt), lt: L.lt || null, pz: L.pz || null });
			}
		}
		let bld: SceneBld | null = null;
		if (s.buildings && s.buildings.pos.length) {
			const bPos = makeBuf(s.buildings.pos, GPUBufferUsage.VERTEX), bSh = makeBuf(s.buildings.shade, GPUBufferUsage.VERTEX), bAnc = makeBuf(bldAnchorBaked(s.buildings), GPUBufferUsage.VERTEX);   // 焼いた足元の高さ（base）が在れば基準点の列で渡す
			bld = { bufs: [bPos, bSh, bAnc], bPos, bSh, bAnc, count: s.buildings.pos.length / 3 };
		}
		scenes[slot] = { origin: s.origin, draws, bld, fadePrev: keepPrev, fadeT0: keepPrev ? performance.now() : 0 };
		if (pT0) {   // 計器 b（perf plan §1）：描画スレッドでのシーン適用＝全層の createBuffer＋writeBuffer の時間と量。4ms 超は引っ掛かりとして数える（mem テレメトリの hitch.scene）
			let bytes = 0, n = 0;
			for (const L of s.layers || []) { if (!L) continue; n++; for (const k of ["pos", "col", "idx", "P1", "P2", "half", "off"]) if ((L as unknown as Record<string, ArrayBufferView | undefined>)[k]) bytes += (L as unknown as Record<string, ArrayBufferView>)[k].byteLength; }
			if (s.buildings) bytes += s.buildings.pos.byteLength + s.buildings.shade.byteLength + s.buildings.anchor.byteLength;
			const ms = performance.now() - pT0;
			if (ms > 4) ((self as PerfSelf).__perfHitch ||= { elev: 0, scene: 0 }).scene++;
			console.log(`[scene] apply ${slot} ${ms.toFixed(1)}ms ${(bytes / 1024) | 0}KB layers=${n} fade=${keepPrev ? 1 : 0}`);
		}
	}

	// frame UBO の詰め物（wgsl.js Frame と厳密対応）。RTE 錨（clipT/originPt/trig）は CPU double で。
	const frameF32 = new Float32Array(FRAME_F32);
	let qMesh: number[] | null = null, qG = 0;   // 案A: fill/line slot へ配る近メッシュ窓と格子 G（draw が terrainActive で毎フレーム更新）
	// 全画面レイキャスト（球の床・海面下・経緯線・等高線・夜面）の視線一式（#65）を f32 配列の at から 16 要素（rayF/rayX/rayY/eyeC）に詰める。
	// 中身は camera.js sphereRayUniforms（f64・st に記憶＝フレームに一度）＝wgsl.js の RAY 節と対
	function packRays(a: Float32Array, at: number, st: CameraState) {
		const u = sphereRayUniforms(st);
		a[at] = u.F[0]; a[at + 1] = u.F[1]; a[at + 2] = u.F[2]; a[at + 3] = 0;
		a[at + 4] = u.X[0]; a[at + 5] = u.X[1]; a[at + 6] = u.X[2]; a[at + 7] = 0;
		a[at + 8] = u.Y[0]; a[at + 9] = u.Y[1]; a[at + 10] = u.Y[2]; a[at + 11] = 0;
		a[at + 12] = u.E[0]; a[at + 13] = u.E[1]; a[at + 14] = u.E[2]; a[at + 15] = u.c;
	}
	const fogColorOf = (c: number[]) => (sky ? sky.fog : c);   // style の sky の fog-color（B4）＝霧の色の最優先（基図・建物・地形の遠山ブルーも）
	// 地面の照明（setGroundLighting・Cesium の globe.enableLighting）を cg（方向・法線の取り方）・cgP（lambert の倍率・足す値・距離のフェード済みの効き・大気の夜側の明るさ）・cgC（色）に。フェードは CPU（camDist＝単位球からの高さ）
	function packGroundLight(a: Float32Array, o: number, st: CameraState) {
		const g = groundLight, dM = Math.hypot(st.eye[0], st.eye[1], st.eye[2]) * 6378137;   // Cesium の cameraDist＝地球中心からの距離
		const fk = (f: number[] | null, lo: number) => f ? Math.max(lo, Math.min(1, (dM - f[0]) / (f[1] - f[0]))) : 1;
		a[o] = g ? g.dir[0] : 0; a[o + 1] = g ? g.dir[1] : 0; a[o + 2] = g ? g.dir[2] : 1; a[o + 3] = g ? (g.normal === "up" ? 2 : 1) : 0;
		a[o + 4] = g ? g.lambert[0] : 1; a[o + 5] = g ? g.lambert[1] : 0; a[o + 6] = g ? fk(g.fade, 0) : 0; a[o + 7] = g && g.night ? fk(g.night, 0.05) : -1;
		a[o + 8] = g ? g.color[0] : 1; a[o + 9] = g ? g.color[1] : 1; a[o + 10] = g ? g.color[2] : 1; a[o + 11] = 0;
	}
	// ── タイル単位の地面（EqualTiles の標高の RTIN・2026-12-02）──：1 枚＝頂点（24 B）と index。出す集合と「アトラスの地形を下げる量」は setGroundShow。
	interface GroundTile { cn: number; hf: GPUTexture | null; hfN: number; hfBase: number; hfStep: number; hfA: GPUTexture | null; hfAN: number; hfABase: number; hfAStep: number; demOrder: number; relBG: GPUBindGroup | null; hl: number; hBase: number; hStep: number; face: number; ix: number; iy: number; order: number; nc: number; pt: GPUTexture; ptView: GPUTextureView; mesh: GroundGrid; blk: GroundBlocks; balls: Float64Array; ball: Float64Array; rects: Float64Array; /** 塊ごとの地面アトラスの窓（groundWindow の控え）と、それを選んだ時の gnd.key */ win: Uint8Array; winKey: string | null; /** 塊ごとに今使っている歩幅（GROUND_STEPS の番号） */ step: Uint8Array; skirt: boolean; hMin: number; /** 位置の格子の外接（origin からの度 [西, 南, 東, 北]）＝窓に掛かるか（reliefPlan） */ ext: number[]; skirtM: number; tex: GPUTexture; texView: GPUTextureView; bg: GPUBindGroup; origin: number[]; bytes: number; geo: GroundTileGeo; col: GroundCol | null }
	/** 塊の網（groundmesh.ts・全部のタイルで使い回す）：頂点＝(角の i, j, スカート 0/1)・ranges＝歩幅ごとと、スカートの 4 辺 */
	interface GroundGrid { vbo: GPUBuffer; ibo: GPUBuffer; count: number; ranges?: [number, number][] }
	const groundGrids = new Map<string, GroundGrid>();
	function groundGridOf(K: number): GroundGrid {
		const key = String(K); let g = groundGrids.get(key);
		if (g) return g;
		const m = groundMesh(K), vbo = device.createBuffer({ size: m.vert.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }), ibo = device.createBuffer({ size: m.tri.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(vbo, 0, m.vert.buffer); device.queue.writeBuffer(ibo, 0, m.tri.buffer);
		groundGrids.set(key, g = { vbo, ibo, count: m.tri.length, ranges: m.ranges });
		return g;
	}
	// ── 塊ごとの選び（2026-12-20）：画面に掛からない塊は描かない。掛かる塊は、粗い面と元の面の高さのずれが画面で GROUND_THIN_PX 画素に収まる一番粗い歩幅で描く
	// （三角形の大きさでは選ばない＝遠くの稜線は三角形が小さくても形が要る。ずれで選べば、稜線の動きは必ずこの画素数まで）
	const BLK = 9;   // 塊の外接球＝[高さ 0 の中心 3, 上向き 3, 真ん中の高さ m, 高さの半幅 m, 高さ 0 での半径]
	function groundBalls(p: GroundPatchData, B: GroundBlocks): Float64Array {
		const { nb, lo, hi } = B, cn = p.ctlN, o = new Float64Array(nb * nb * BLK), sk = p.skirt ? p.skirtM ?? 60 : 0;
		for (let bj = 0; bj < nb; bj++) for (let bi = 0; bi < nb; bi++) {
			const P: number[][] = [], c = [0, 0, 0], at = (bj * nb + bi) * BLK, q = bj * nb + bi;
			for (let j = Math.floor(bj * (cn - 1) / nb); j <= Math.ceil((bj + 1) * (cn - 1) / nb); j++) for (let i = Math.floor(bi * (cn - 1) / nb); i <= Math.ceil((bi + 1) * (cn - 1) / nb); i++) P.push(lonlatTo3D(p.origin[0] + p.ctl[2 * (j * cn + i)], p.origin[1] + p.ctl[2 * (j * cn + i) + 1]));
			for (const v of P) for (let k = 0; k < 3; k++) c[k] += v[k] / P.length;
			let rr = 0; for (const v of P) rr = Math.max(rr, Math.hypot(v[0] - c[0], v[1] - c[1], v[2] - c[2]));
			const l = Math.hypot(c[0], c[1], c[2]), a = p.hBase + lo[q] * p.hStep - sk, b = p.hBase + hi[q] * p.hStep;
			for (let k = 0; k < 3; k++) { o[at + k] = c[k]; o[at + 3 + k] = c[k] / l; }
			o[at + 6] = (a + b) / 2; o[at + 7] = (b - a) / 2; o[at + 8] = rr * 1.1 + 3e-7;   // 1 割＋2 m＝球面の膨らみと丸めのぶん
		}
		return o;
	}
	/** タイル全体の外接球（塊の球を全部含む）。標高の倍率 eS が変わった時だけ作り直す */
	function groundBallOf(t: GroundTile, eS: number): Float64Array {
		const o = t.ball; if (o[4] === eS) return o;
		const b = t.balls, n = b.length; o[0] = o[1] = o[2] = o[3] = 0; o[4] = eS;
		for (let a = 0; a < n; a += BLK) for (let k = 0; k < 3; k++) o[k] += (b[a + k] + b[a + 6] * eS * b[a + 3 + k]) * BLK / n;
		for (let a = 0; a < n; a += BLK) { const h = b[a + 6] * eS; o[3] = Math.max(o[3], Math.hypot(b[a] + h * b[a + 3] - o[0], b[a + 1] + h * b[a + 4] - o[1], b[a + 2] + h * b[a + 5] - o[2]) + b[a + 8] + b[a + 7] * Math.abs(eS)); }
		return o;
	}
	/** 塊の位置の外接 [西, 南, 東, 北]（タイルの原点からの度） */
	function groundRects(p: GroundPatchData, nb: number): Float64Array {
		const cn = p.ctlN, o = new Float64Array(nb * nb * 4);
		for (let bj = 0; bj < nb; bj++) for (let bi = 0; bi < nb; bi++) {
			let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
			for (let j = Math.floor(bj * (cn - 1) / nb); j <= Math.ceil((bj + 1) * (cn - 1) / nb); j++) for (let i = Math.floor(bi * (cn - 1) / nb); i <= Math.ceil((bi + 1) * (cn - 1) / nb); i++) { const x = p.ctl[2 * (j * cn + i)], y = p.ctl[2 * (j * cn + i) + 1]; a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); }
			o.set([a, b, c, d], (bj * nb + bi) * 4);
		}
		return o;
	}
	/** 塊がまるごと重み 1 で入る地面アトラスの窓（1〜4・細かい順）。縁や、より細かい窓に掛かる・1 周以上の窓・分割中は 0＝今までどおり混ぜる */
	function groundWindow(t: GroundTile, q: number): number {
		if (gnd.split) return 0;
		if (t.winKey !== gnd.key) { t.winKey = gnd.key; t.win.fill(255); }   // 窓が動いた時だけ選び直す（255＝まだ）
		const c = t.win[q]; return c !== 255 ? c : (t.win[q] = groundWindowOf(t, q));
	}
	function groundWindowOf(t: GroundTile, q: number): number {
		const b = t.rects, o = 4 * q;
		for (let k = 0; k < gnd.n; k++) {
			const [W, S, sx, sy] = gnd.w[k]!.win; if (sx >= 359) return 0;
			const x0 = (t.origin[0] + b[o] - W) / sx, x1 = (t.origin[0] + b[o + 2] - W) / sx, y0 = (t.origin[1] + b[o + 1] - S) / sy, y1 = (t.origin[1] + b[o + 3] - S) / sy;
			if (x0 >= 0.041 && x1 <= 0.959 && y0 >= 0.041 && y1 <= 0.959) return k + 1;
			const T = 360 / sx, off = (d: number): boolean => x1 + d < -0.001 || x0 + d > 1.001;   // 経度が 1 周ずれて入る分（gndFold）も見る
			if (!(y1 < -0.001 || y0 > 1.001 || off(0) && off(T) && off(-T))) return 0;
		}
		return 0;
	}
	interface GroundDraw { t: GroundTile; /** 歩幅 1・2・4 とスカート 4 辺の [インスタンスの頭, 数] */ runs: Int32Array; solid: boolean }
	let groundDraws: GroundDraw[] = [], groundInstN = 0;
	const gPl = new Float64Array(16), gLists: number[][] = Array.from({ length: GROUND_STEPS.length + 4 }, () => []);
	/** 出すタイルの塊を選び、インスタンスの表（1 行 32 B）を書く */
	function groundSelect(st: CameraState, W: number, eS: number, alpha: number, anchor: ArrayLike<number>): void {
		const m = st.mvp, eye = st.eye, below = Math.hypot(eye[0], eye[1], eye[2]), wl = Math.hypot(m[3], m[7], m[11]), fx = Math.hypot(m[0], m[4], m[8]) * W / 2;
		for (let k = 0; k < 4; k++) { const ax = k >> 1, sg = k & 1 ? -1 : 1; let l = 0; for (let c = 0; c < 4; c++) { gPl[4 * k + c] = m[4 * c + 3] + sg * m[4 * c + ax]; if (c < 3) l += gPl[4 * k + c] ** 2; } l = 1 / Math.sqrt(l); for (let c = 0; c < 4; c++) gPl[4 * k + c] *= l; }
		groundDraws.length = 0; groundInstN = 0;
		for (const t of groundShow) {
			const { nb, K, err } = t.blk, b = t.balls, step = t.step; for (const l of gLists) l.length = 0;
			const T = groundBallOf(t, eS); let need = 0, out = false;   // タイルごと先に：全部外なら塊を見ない・その面の内側に丸ごと在れば塊でその面を見ない
			for (let p = 0; p < 16; p += 4) { const d = gPl[p] * T[0] + gPl[p + 1] * T[1] + gPl[p + 2] * T[2] + gPl[p + 3]; if (d < -T[3]) { out = true; break; } if (d < T[3]) need |= 1 << (p >> 2); }
			if (out) continue;
			let solid = alpha >= 1 && csFogD === 0 && t.hMin >= 100;
			for (let q = 0; q < nb * nb; q++) {
				const a = q * BLK, h = b[a + 6] * eS, x = b[a] + h * b[a + 3], y = b[a + 1] + h * b[a + 4], z = b[a + 2] + h * b[a + 5], R = b[a + 8] + b[a + 7] * Math.abs(eS); let inn = true;
				if (need) for (let p = 0; p < 16; p += 4) if (need >> (p >> 2) & 1 && gPl[p] * x + gPl[p + 1] * y + gPl[p + 2] * z + gPl[p + 3] < -R) { inn = false; break; }
				if (!inn) continue;
				const fr = b[a] * eye[0] + b[a + 1] * eye[1] + b[a + 2] * eye[2] - 1;   // 接線の先（シェーダの front と同じ量）
				if (below >= 1 && fr + b[a + 8] * below < -0.0015) continue;
				if (below >= 1 && fr - b[a + 8] * below < -0.0015) solid = false;
				const bi = q % nb, bj = (q - bi) / nb, was = step[q];
				const w = m[3] * x + m[7] * y + m[11] * z + m[15] - R * wl; let k = 0;
				if (w > 0) {
					const ex = eye[0] - x, ey = eye[1] - y, ez = eye[2] - z, sn = (ex * b[a + 3] + ey * b[a + 4] + ez * b[a + 5]) / Math.hypot(ex, ey, ez), px = fx / w * Math.abs(eS) * t.hStep * Math.sqrt(Math.max(0.1, 1 - sn * sn));   // 高さ 1 刻みが画面で何画素か（真上からは見えない・下限 0.3 倍）
					for (let s = err.length; s > 0; s--) if (err[s - 1][q] * px <= GROUND_THIN_PX * (s > was ? 0.8 : 1)) { k = s; break; }   // 粗くする時だけ 2 割きつく＝境目で行き来しない
				}
				step[q] = k;
				gLists[k].push(q);
				if (t.skirt) { const E = GROUND_STEPS.length; if (bj === 0) gLists[E].push(q); if (bi === nb - 1) gLists[E + 1].push(q); if (bj === nb - 1) gLists[E + 2].push(q); if (bi === 0) gLists[E + 3].push(q); }
			}
			let add = 0; for (const l of gLists) add += l.length; if (!add) continue;
			if (groundInstCPU.length < (groundInstN + add) * 8) { const g = new Float32Array(Math.max(1024, (groundInstN + add) * 2) * 8); g.set(groundInstCPU); groundInstCPU = g; }
			let dl = t.origin[0] - anchor[0]; if (dl > 180) dl -= 360; else if (dl < -180) dl += 360;   // タイルの原点 − 錨（f64 で引いて f32 へ・経度は ±180 に畳む）
			const runs = new Int32Array(gLists.length * 2), dy = t.origin[1] - anchor[1];
			gLists.forEach((l, r) => { runs[2 * r] = groundInstN; runs[2 * r + 1] = l.length; for (const q of l) { const o = 8 * groundInstN++, bi = q % nb; groundInstCPU[o] = dl; groundInstCPU[o + 1] = dy; groundInstCPU[o + 2] = t.skirtM; groundInstCPU[o + 3] = t.hBase; groundInstCPU[o + 4] = t.hStep; groundInstCPU[o + 5] = t.hl; groundInstCPU[o + 6] = bi * K + (solid ? groundWindow(t, q) << 10 : 0); groundInstCPU[o + 7] = (q - bi) / nb * K; } });
			groundDraws.push({ t, runs, solid });
		}
		if (!groundInst || groundInst.size < groundInstCPU.byteLength) { groundInst?.destroy(); groundInst = device.createBuffer({ size: Math.max(32, groundInstCPU.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); }
		if (groundInstN) device.queue.writeBuffer(groundInst, 0, groundInstCPU.buffer, 0, groundInstN * 32);
	}
	/** 位置の格子（ctl）の升の網：升ごとに逆対角（(1,0)–(0,1)）で割った 2 つの三角形（hpxCtlTri と同じ割り方）。
	 *  陰影と段彩を窓へ描く時、窓の上の位置は三角形の中で一次に補われる＝割る向きが補い方と揃わないと、赤道域と極域の境（41.94°）を跨ぐ升でずれる */
	const ctlGrids = new Map<number, GroundGrid>();
	function ctlGridOf(n: number): GroundGrid {
		let g = ctlGrids.get(n); if (g) return g;
		const v = new Float32Array(n * n * 3), t = new Uint32Array((n - 1) * (n - 1) * 6);
		for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = (j * n + i) * 3; v[k] = i; v[k + 1] = j; }
		let o = 0;
		for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) { const a = j * n + i, b = a + 1, c = a + n, d = c + 1; t[o++] = a; t[o++] = b; t[o++] = c; t[o++] = d; t[o++] = c; t[o++] = b; }
		const vbo = device.createBuffer({ size: v.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }), ibo = device.createBuffer({ size: t.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
		device.queue.writeBuffer(vbo, 0, v); device.queue.writeBuffer(ibo, 0, t);
		ctlGrids.set(n, g = { vbo, ibo, count: t.length });
		return g;
	}
	/** 地面の色（タイルごとに焼いた絵）。sig＝焼いた時の中身の鍵（変われば焼き直し） */
	interface GroundCol { tex: GPUTexture; view0: GPUTextureView; size: number; levels: number; sig: string }
	const groundTiles = new Map<string, GroundTile>();
	let groundColBytes = 0, groundColBaked = 0, groundColOn = false;
	const GROUND_THIN_PX = 0.5;   // 地面の塊を粗くしてよい、画面でのずれ（画素）
	let groundFull = false;   // 出しているタイルの地面が、欲しいタイルを全部（穴なく）覆っている（hpxground が groundShow に添える）＝アトラスの地形を描かなくてよい
	const triStat = { atlas: 0, ground: 0 };   // 直近フレームの地形の三角形数（アトラス・タイルの地面）＝?perf=1 の物差し（__perf().terr.tris）
	let groundShow: GroundTile[] = [], groundUnderM = 0, groundUnder = 0, groundInst: GPUBuffer | null = null, groundInstCPU = new Float32Array(0), groundBytes = 0, groundDrawn = 0;
	function setGroundTile(d: { key: string; patch: GroundPatchData | null }) {
		const old = groundTiles.get(d.key);
		if (old) { old.pt.destroy(); old.tex.destroy(); old.hf?.destroy(); old.hfA?.destroy(); if (old.hl >= 0) gHFree.push(old.hl); groundColFree(old); groundBytes -= old.bytes; groundTiles.delete(d.key); groundShow = groundShow.filter(t => t !== old); gHIndex(); }   // 層を返したら表からも外す（次のタイルが同じ層を使う）
		const p = d.patch; if (!p || !p.hq || !p.geoN || !p.ctl) return;
		const gn = p.geoN, hl = gn <= GH_N ? gHFree.pop() ?? -1 : -1;
		if (hl < 0) { console.warn("[ground] no free height layer", d.key); return; }   // 束の層が尽きた（cacheMax を超える枚数）＝このタイルは出さない
		// 標高（16 bit）を共通の束の 1 層へ＝地形の頂点と線の両方がここから読む（2026-12-18）
		gHRow.fill(0); for (let j = 0; j < gn; j++) gHRow.set(p.hq.subarray(j * gn, (j + 1) * gn), j * 256);
		device.queue.writeTexture({ texture: gHArr, origin: { x: 0, y: 0, z: hl } }, gHRow.buffer, { offset: 0, bytesPerRow: 512, rowsPerImage: GH_N }, [GH_N, GH_N, 1]);
		// 位置の格子（rg32float・ctlN²）＝VS が角 (i, j) をこの升の中で補う（逆対角の三角形・hpxCtlTri）
		const cn = p.ctlN, rowC = Math.ceil(cn * 8 / 256) * 256;
		let cbuf: Float32Array = p.ctl; if (rowC !== cn * 8) { cbuf = new Float32Array(rowC / 4 * cn); for (let r = 0; r < cn; r++) cbuf.set(p.ctl.subarray(r * cn * 2, (r + 1) * cn * 2), r * rowC / 4); }
		const pt = device.createTexture({ size: [cn, cn], format: "rg32float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
		device.queue.writeTexture({ texture: pt }, cbuf.buffer, { offset: cbuf.byteOffset, bytesPerRow: rowC, rowsPerImage: cn }, [cn, cn]);
		// 陰影・段彩の材料（r16uint・hfN²）＝地面の色の絵を焼く時に GPU が陰影と段彩を描く（bakeGroundCols）
		// hf は外側に 1 周足した (hfN+2)²（隣のタイルの角＝縁でも中央差分の勾配・2026-12-19）。hfN＝窓の一辺の角の数（GPU の R.a.x）
		const hn = p.hf && p.hfN && p.hf.length >= (p.hfN + 2) * (p.hfN + 2) ? p.hfN : 0, hp = hn + 2;
		let hf: GPUTexture | null = null;
		if (hn) {
			const rowH = Math.ceil(hp * 2 / 256) * 256;
			let hb: Uint16Array = p.hf!; if (rowH !== hp * 2) { hb = new Uint16Array(rowH / 2 * hp); for (let r = 0; r < hp; r++) hb.set(p.hf!.subarray(r * hp, (r + 1) * hp), r * rowH / 2); }
			hf = device.createTexture({ size: [hp, hp], format: "r16uint", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
			device.queue.writeTexture({ texture: hf }, hb.buffer, { offset: hb.byteOffset, bytesPerRow: rowH, rowsPerImage: hp }, [hp, hp]);
		}
		// 穴（海など）の所の高さ＝束に在る祖先の格子（r16uint・hfAN²）。CPU で穴を埋めない（2026-12-18）
		const an = hn && p.hfA && p.hfAN && p.hfA.length >= p.hfAN * p.hfAN ? p.hfAN : 0;
		let hfA: GPUTexture | null = null;
		if (an) {
			const rowA = Math.ceil(an * 2 / 256) * 256;
			let ab: Uint16Array = p.hfA!; if (rowA !== an * 2) { ab = new Uint16Array(rowA / 2 * an); for (let r = 0; r < an; r++) ab.set(p.hfA!.subarray(r * an, (r + 1) * an), r * rowA / 2); }
			hfA = device.createTexture({ size: [an, an], format: "r16uint", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
			device.queue.writeTexture({ texture: hfA }, ab.buffer, { offset: ab.byteOffset, bytesPerRow: rowA, rowsPerImage: an }, [an, an]);
		}
		// 色と陰影の絵（無い＝平らな 1 画素＝標高 0・勾配 0）
		const tn = p.tex && p.texN && p.tex.length >= p.texN * p.texN * 4 ? p.texN : 1, tdata = tn > 1 ? p.tex! : new Uint16Array(4);
		const tex = device.createTexture({ size: [tn, tn], format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
		const rowB = Math.ceil(tn * 8 / 256) * 256;   // 行の幅は 256 の倍数へ寄せて書く（アトラスの writeCell と同じ扱い）
		let tbuf: Uint16Array = tdata; if (rowB !== tn * 8) { tbuf = new Uint16Array(rowB / 2 * tn); for (let r = 0; r < tn; r++) tbuf.set(tdata.subarray(r * tn * 4, (r + 1) * tn * 4), r * rowB / 2); }
		device.queue.writeTexture({ texture: tex }, tbuf.buffer, { offset: tbuf.byteOffset, bytesPerRow: rowB, rowsPerImage: tn }, [tn, tn]);
		const blk = groundBlocks(p.hq, gn), mesh = groundGridOf(blk.K), [ko, kn] = d.key.split("/").map(Number), cl = cellOf(ko, kn);
		const bytes = gn * gn * 2 + cn * cn * 8 + tn * tn * 8 + (hn ? hp * hp * 2 : 0) + an * an * 2; groundBytes += bytes;
		const ptView = pt.createView(), relBG = hf ? device.createBindGroup({ layout: bglRelT, entries: [{ binding: 0, resource: hf.createView() }, { binding: 1, resource: ptView }, { binding: 2, resource: hfA ? hfA.createView() : relDummyAView }] }) : null;
		const ext = [Infinity, Infinity, -Infinity, -Infinity];
		for (let k = 0; k < cn * cn; k++) { const x = p.ctl[2 * k], y = p.ctl[2 * k + 1]; if (x < ext[0]) ext[0] = x; if (y < ext[1]) ext[1] = y; if (x > ext[2]) ext[2] = x; if (y > ext[3]) ext[3] = y; }
		const t: GroundTile = { cn, ext, hf, hfN: hn, hfBase: p.hfBase ?? 0, hfStep: p.hfStep ?? 1, hfA, hfAN: an, hfABase: p.hfABase ?? 0, hfAStep: p.hfAStep ?? 1, demOrder: p.demOrder ?? ko, relBG, hl, hBase: p.hBase, hStep: p.hStep, face: cl.face, ix: cl.ix, iy: cl.iy, order: ko, nc: gn, pt, ptView, mesh, blk, balls: groundBalls(p, blk), rects: groundRects(p, blk.nb), win: new Uint8Array(blk.nb * blk.nb), winKey: null, ball: new Float64Array(5).fill(NaN), step: new Uint8Array(blk.nb * blk.nb), skirt: p.skirt, hMin: p.hBase + p.hStep * blk.lo.reduce((a, b) => Math.min(a, b)), skirtM: p.skirtM ?? 60, tex, texView: tex.createView(), bg: null as unknown as GPUBindGroup, origin: [p.origin[0], p.origin[1]], bytes, geo: groundTileGeo(ko, kn), col: null };
		groundTileBG(t);
		groundTiles.set(d.key, t);
	}
	function groundTileBG(t: GroundTile): void {
		t.bg = device.createBindGroup({ layout: bglGroundTex, entries: [{ binding: 0, resource: t.texView }, { binding: 1, resource: groundSamp }, { binding: 2, resource: t.col ? t.col.tex.createView() : groundColDummyView }, { binding: 3, resource: groundColSamp }, { binding: 4, resource: t.ptView }] });
	}
	function groundColFree(t: GroundTile): void { if (!t.col) return; t.col.tex.destroy(); groundColBytes -= Math.round(t.col.size * t.col.size * 4 * 4 / 3); t.col = null; }
	function gHIndex(): void {
		// 線が読む表（hash）：出ているタイルだけ（重ならない）。[0]＝(段の bit, 表の大きさ)。開番地・32 歩まで（シェーダの groundAt と同じ式）
		gHIdxCPU.fill(0); let bits = 0;
		for (const t of groundShow) {
			if (t.hl < 0) continue;
			const key = (t.order | (t.face << 8) | 65536) >>> 0;
			let at = ((Math.imul(t.ix, 2654435761) ^ Math.imul(t.iy, 2246822519) ^ Math.imul(key, 3266489917)) >>> 0) & (GH_TAB - 1);
			for (let k = 0; k < 32; k++, at = (at + 1) & (GH_TAB - 1)) { const o = (1 + 2 * at) * 4; if (gHIdxCPU[o] === 0) { gHIdxCPU[o] = key; gHIdxCPU[o + 1] = t.ix; gHIdxCPU[o + 2] = t.iy; gHIdxCPU[o + 3] = (t.hl | (t.nc << 16)) >>> 0; gHIdxF[o + 4] = t.hBase; gHIdxF[o + 5] = t.hStep; bits |= 1 << t.order; break; } }
		}
		gHIdxCPU[0] = bits >>> 0; gHIdxCPU[1] = GH_TAB;
		device.queue.writeBuffer(gHIdxBuf, 0, gHIdxCPU);
	}
	// gShowRev＝陰影・段彩を焼く地面のタイルの集合が変わった印（地面アトラスの鍵に入る）。並び（中心から近い順）だけが変わった時は上げない：
	// 動いている間は一覧が 10 秒に約 460 回届くが、タイルが入れ替わったのは約 170 回＝残りは並び替えだけで、そのたびにアトラスを丸ごと焼き直していた（2026-12-20・M1 アルプス 60° で 47→55 回/秒）
	let gShowSet = "";
	function setGroundShow(d: { keys: string[]; under?: number; full?: boolean } | null) {
		groundShow = d ? d.keys.map(k => groundTiles.get(k)).filter((t): t is GroundTile => !!t) : [];
		const set = groundShow.map(t => texIdOf(t)).sort((a, b) => a - b).join(",");   // 同じ番地でも作り直したタイルは別の物＝別の印
		if (set !== gShowSet) { gShowSet = set; gShowRev++; }
		groundFull = !!d?.full && !!d && groundShow.length === d.keys.length;   // 描き手に無い番地が混ざれば覆っていない
		groundUnderM = d && groundShow.length ? d.under ?? 40 : 0;
		gHIndex();
		// 出していないタイルの色の絵は捨てる（記憶を出している枚数ぶんに抑える・また出す時に焼き直す）。submit 済みの描画が使っていても destroy は完了を待つ
		const shown = new Set(groundShow);
		for (const t of groundTiles.values()) if (t.col && !shown.has(t)) { groundColFree(t); groundTileBG(t); }
	}
	let towerGrow = 0;   // 鉄塔と電線の進み 0〜1（Frame の pwr・towerMinZoom から 1 z で 0→1・前半は鉄塔・後半は電線・view.towers＝false で 0）
	let towerStand = 1;   // 鉄塔と電線の立つ度合い 0〜1（0＝真上の平面図・POWER_PLAN）
	let treeFade = 0, treeFadeT = 0;   // 木の濃さ 0〜1（Frame の camZ の枠・0＝描かない）と前のコマの時刻（ms）
	let farLowK = 0;   // 遠い平野の紙の色を目立たせない量（wgsl.ts の farLowland・フレームの頭で決める）
	function packFrame(st: CameraState, origin: ArrayLike<number>, fogNear: number, fogFar: number, fogColor: ArrayLike<number>, logCoef: number, dpr: number, mesh?: ArrayLike<number> | null, farPass?: number): Float32Array {
		const f = frameF32;
		if (CLIP_K !== 1) { for (let i = 0; i < 16; i++) f[i] = st.mvp[i] * CLIP_K; } else f.set(st.mvp, 0);   // ?clipk＝mvp・clipT を K 倍（斉次＝絵は不変・wgsl.ts wTrue）
		packRays(f, 16, st);   // 全画面レイキャストの視線一式（#65・rayF/rayX/rayY/eyeC＝旧 invMvp の枠）：等高線が読む
		const oPt = lonlatTo3D(origin[0], origin[1]);
		// タイル単位の地面を描いている間、アトラスの地形（mesh のあるスロット）は錨ごと groundUnder だけ下げる＝タイルの地面の下に潜る（まだ届かないタイルの穴だけに見える）。シェーダは変えない
		const uK = mesh && groundUnder > 0 ? 1 - groundUnder : 1;
		const cT = mat.transform(st.mvp, [oPt[0] * uK, oPt[1] * uK, oPt[2] * uK, 1]);
		f[32] = cT[0] * CLIP_K; f[33] = cT[1] * CLIP_K; f[34] = cT[2] * CLIP_K; f[35] = cT[3] * CLIP_K;
		// 楕円体＝緯度側は β（更成緯度）の三角（球＝β=φ＝従来値。glsl 側 setCommonUniforms と同判断）
		const lr = origin[0] * Math.PI / 180, br = betaOf(origin[1]) * Math.PI / 180;
		f[36] = Math.cos(lr); f[37] = Math.sin(lr); f[38] = Math.cos(br); f[39] = Math.sin(br);
		f[40] = oPt[0]; f[41] = oPt[1]; f[42] = oPt[2]; f[43] = treeFade;   // camZ の枠＝木の濃さ 0〜1（0＝描かない・1 未満は網点で抜く）
		f[44] = st.eye[0]; f[45] = st.eye[1]; f[46] = st.eye[2]; f[47] = towerGrow > 0 ? Math.round(towerGrow * 1000) + 0.999 * towerStand : 0;   // pwr＝整数部：鉄塔と電線の伸び 0〜1 の千倍（0＝描かない）・小数部：立つ度合い（0＝平面図）
		f[48] = origin[0]; f[49] = origin[1];
		f[50] = canvas.width; f[51] = canvas.height;
		f[52] = fogColor[0]; f[53] = fogColor[1]; f[54] = fogColor[2]; f[55] = farLowK;
		f[56] = fogNear; f[57] = fogFar; f[58] = logCoef; f[59] = dpr;
		f[60] = elev.bounds[0]; f[61] = elev.bounds[1]; f[62] = elev.bounds[2]; f[63] = elev.bounds[3];
		f[64] = elevScaleEff; f[65] = elev.has; f[66] = elev.edgeFade || 0; f[67] = elev.neg || 0;   // elevP.w＝負の標高をそのまま描く DEM（低地フェード無し・gl と同じ）
		// mesh（地形メッシュの窓：原点lon/lat＋幅deg）＝terrain/terrainFar slot のみ。他スロットは 0（未使用）
		f[68] = mesh ? mesh[0] : 0; f[69] = mesh ? mesh[1] : 0; f[70] = mesh ? mesh[2] : 0; f[71] = mesh ? mesh[3] : 0;
		// 遠景層（far）：bounds/has/edgeFade は全スロット共通（elev() のフォールバック参照）・farPass は terrainFar slot のみ 1
		f[72] = far.bounds[0]; f[73] = far.bounds[1]; f[74] = far.bounds[2]; f[75] = far.bounds[3];
		f[76] = far.has; f[77] = far.edgeFade || 0; f[78] = farPass || 0; f[79] = csFogD;   // farP.z＝1 遠景パス・2 近景パス   // farP.w＝Cesium の霧の濃さ（地形・模型の頂点 csFogV）
		// 楕円体 dβ 錨（原点の測地緯度 2φ/4φ 三角・CPU double）＋ゲート。球＝全0＝シェーダ補正が厳密0
		const _ell = ellipsoidOn(), _pr = origin[1] * Math.PI / 180;
		f[80] = _ell ? Math.cos(2 * _pr) : 0; f[81] = _ell ? Math.sin(2 * _pr) : 0;
		f[82] = _ell ? Math.cos(4 * _pr) : 0; f[83] = _ell ? Math.sin(4 * _pr) : 0;
		f[84] = _ell ? 1 : 0; f[85] = 0; f[86] = ELEV_CHEAP ? 1 : 0; f[87] = NEAR_CLIP;   // ellP.z＝軽い標高（建物の頂点＝1 標本・?elevcheap=1）
		// 案A: terrain系 slot（mesh 引数あり）は自前の窓＝elevQ 不使用（ellP.y=0）。fill/line 系は近窓+G を配る
		if (!mesh && qMesh) { f[68] = qMesh[0]; f[69] = qMesh[1]; f[70] = qMesh[2]; f[71] = qMesh[3]; f[85] = qG; }
		if (!mesh && FLAT_VEC) { f[64] = 0; f[65] = 0; f[85] = 0; }   // 診断 ?flatvec=1：地形以外の頂点は標高を読まない（elevP.x=0・has=0・G=0）
		// ユーザ COG uv 係数（f64 前計算＝f32 絶対経緯度ジッタ根治）：terrain系 slot（mesh 有）＝a_uv 変換・fill系＝dLL 変換
		if (cogGeo) {
			const [W, S, sLon, sLat] = cogGeo;
			if (mesh) { f[88] = (mesh[0] - W) / sLon; f[89] = (mesh[1] - S) / sLat; f[90] = mesh[2] / sLon; f[91] = mesh[3] / sLat; }
			else { f[88] = (origin[0] - W) / sLon; f[89] = (origin[1] - S) / sLat; f[90] = 1 / sLon; f[91] = 1 / sLat; }
		} else { f[88] = 0; f[89] = 0; f[90] = 0; f[91] = 0; }
		{   // 等高線の交点を原点相対で持つ錨（#65）：eyeO＝目−originPt（f64）＋β0・elevOff＝近窓の uv 係数（f64）
			const u = sphereRayUniforms(st, origin), eo = anchorUV(origin, elev.bounds);
			f[108] = u.EO![0]; f[109] = u.EO![1]; f[110] = u.EO![2]; f[111] = u.beta0!;
			f[112] = eo[0]; f[113] = eo[1]; f[114] = eo[2]; f[115] = eo[3];
		}
		f[116] = sunF[0]; f[117] = sunF[1]; f[118] = sunF[2]; f[119] = sunF[3];   // 太陽（#46 段 0）＝全スロット共通
		packGroundLight(f, 120, st);   // 地面の照明（cg/cgP/cgC）
		// 地面アトラス（近/中/遠）＝cogP と同形の係数（terrain系 slot＝a_uv 変換・fill系＝dLL 変換）
		for (let k = 0; k < 4; k++) {
			const i = 92 + k * 4, a = k < gnd.n ? gnd.w[k] : null;
			if (!a) { f[i] = 0; f[i + 1] = 0; f[i + 2] = 0; f[i + 3] = 0; continue; }
			const [W, S, sLon, sLat] = a.win;
			if (mesh) { f[i] = (mesh[0] - W) / sLon; f[i + 1] = (mesh[1] - S) / sLat; f[i + 2] = mesh[2] / sLon; f[i + 3] = mesh[3] / sLat; }
			else { f[i] = (origin[0] - W) / sLon; f[i + 1] = (origin[1] - S) / sLat; f[i + 2] = 1 / sLon; f[i + 3] = 1 / sLat; }
		}
		// 近景層（near・順 1a）：bounds/has/edgeFade は全スロット共通（elev() が参照）。近景メッシュパスは farP.z=2（terrainNear slot）
		f[132] = near.bounds[0]; f[133] = near.bounds[1]; f[134] = near.bounds[2]; f[135] = near.bounds[3];
		f[136] = near.has; f[137] = near.edgeFade || 0; f[138] = 0; f[139] = CLIP_K !== 1 ? 1 / CLIP_K : 0;   // nearP.w＝1/K（?clipk）
		// 足元層（fine・2026-10-31）：近景テクスチャの右半分。足元メッシュパスは farP.z=3（terrainFine slot）
		f[140] = fine.bounds[0]; f[141] = fine.bounds[1]; f[142] = fine.bounds[2]; f[143] = fine.bounds[3];
		f[144] = fine.has && near.has ? 1 : 0; f[145] = fine.edgeFade || 0; f[146] = movingNow && LINE_ELEV_MOVE ? LINE_ELEV_MOVE : LINE_ELEV; f[147] = 0;   // fineP.z＝線・overlay 塗りの標高の軽い版（wgsl.ts elevL）
		return f;
	}
	// DrawP N_ROLESスロットを一括で書く（256Bストライド・各48B使用）
	const paramF32 = new Float32Array(PARAM_SLOT / 4 * N_ROLES);
	function packParams({ cityLift, land, bldColor, contour, liftBounds, fadeK = 1, worldHypsoK = 0, hasClim = 0, dpr = 1 }: ParamsIn): Float32Array {   // p0.y＝線の接地リフト（塗りは 3D では地面アトラス側＝リフト/厳密深度は撤去 2026-09-21）
		const baseA = view.baseAlpha ?? 1;   // 基図の濃さ（表示パネル）＝fill/line の p0.w に一括（COG は下層にも合成済み＝紙と線だけが引く）
		const f = paramF32; f.fill(0);
		const at = (role: number, vals: number[]) => { const o = role * (PARAM_SLOT / 4); for (let i = 0; i < vals.length; i++) f[o + i] = vals[i]; };
		at(ROLE.normal, [0, -cityLift, 0, baseA]);   // p0.y 負＝線の深度だけのリフト（位置は地面＝建物の足元と揃う・vsLine 2026-11-11）
		at(ROLE.water, [0, 0, 0, baseA]);
		at(ROLE.seaFb, [1, 0, 0, baseA]);
		const hy = view.hypso, gmP = new Float32Array(12); packGroundMat(gmP, 0, dpr);
		at(ROLE.terrain, [land[0], land[1], land[2], 0,
			hy ? hy.color[0] : 0, hy ? hy.color[1] : 0, hy ? hy.color[2] : 0, hy ? (hy.amount ?? 0.5) : 0,
			hy ? 1 / (hy.max || 3000) : 0, worldHypsoK, hasClim, view.globeAlpha ?? 1,
			...gmP]);   // p2.y=全球ハイプソ出現度 p2.z=気候場到着 p2.w=球体の不透明度（gl 側 u_whK/u_hasClim/u_globeAlpha と同義）・tr/lx/dashP＝地面の材質（gm/gmC/gmP）
		const bA = Math.max(0, Math.min(1, view.bldAlpha ?? 1));
		at(ROLE.bld, [bldColor[0], bldColor[1], bldColor[2], bA]);
		at(ROLE.contour, [contour.color[0], contour.color[1], contour.color[2], contour.interval,
			contour.major, contour.alpha, 0, 0]);
		// mesh: p0=liftBounds（DTM保証域・無ければ全0＝リフト無し）, p1=bldColor
		const lb = liftBounds || [0, 0, 0, 0];
		at(ROLE.mesh, [lb[0], lb[1], lb[2], lb[3], bldColor[0], bldColor[1], bldColor[2], 0]);
		// クロスフェード中の新シーン用＝通常ロールの複製＋p0.w=α（旧シーンは通常ロールでα1のまま下に描く）
		at(ROLE.fadeNormal, [0, -cityLift, 0, fadeK * baseA]);
		at(ROLE.fadeWater, [0, 0, 0, fadeK * baseA]);
		at(ROLE.fadeSeaFb, [1, 0, 0, fadeK * baseA]);
		at(ROLE.fadeBld, [bldColor[0], bldColor[1], bldColor[2], fadeK * bA]);
		at(ROLE.user, [0, -cityLift, 0, 1]);   // 利用者の vector の層（段 8⑤）＝線の接地リフトは通常と同じ・濃さは 1
		return f;
	}

	// MSAA カラー＋深度ターゲット（canvas 寸法に追随・sampleCount 毎＝遷移時AA）。resolve 先は毎フレーム getCurrentTexture。
	// 1x（遷移フレーム／?msaa=0）はカラーを作らない＝全パスが canvas の current texture へ直描き（resolve 自体が消える）。
	// 1x/4x 両方が生きる（遷移⇄静止で行き来）＝両方保持。追加費用は 1x 深度1枚（W×H×4B）のみ。
	const tgtBySc = new Map<number, RenderTargets>();   // sampleCount → { tex, depth, view, depthView, w, h }
	function targets(W: number, H: number, sc: number): RenderTargets {
		let t = tgtBySc.get(sc);
		if (!t || t.w !== W || t.h !== H) {
			if (t) { t.tex?.destroy(); t.depth.destroy(); }
			const tex = sc > 1 ? device.createTexture({ size: [W, H], sampleCount: sc, format, usage: GPUTextureUsage.RENDER_ATTACHMENT }) : null;
			// TEXTURE_BINDING＝深度の書き出し（#47）が読む。常に付ける（費用なし）＝申し出の出入りでターゲットを作り直さない
			const depth = device.createTexture({ size: [W, H], sampleCount: sc, format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
			t = { tex, depth, view: tex ? tex.createView() : null, depthView: depth.createView(), w: W, h: H };
			tgtBySc.set(sc, t);
			memMsaa = 0;   // color(bgra8・1xは直描き=0)+depth24plus-stencil8 ≈ 各4B/sample（生存セットの合算）
			for (const [c, x] of tgtBySc) memMsaa += x.w * x.h * c * ((c > 1 ? 4 : 0) + 4);
		}
		return t;
	}

	// 影を落とす側のパス（太陽の正射影で深度だけ）：基図の押し出し建物（main シーン・被覆マスクで PLATEAU の所は伏せる）＋建物メッシュ
	//（非表示の区・noCast＝統計の柱や出元が申告しない keep2d・半透明の模型は落とさない）。窓の外のバッチは粗い距離判定で飛ばす。真俯瞰でも描く＝平面の地面に影。
	function encodeShadowCasters(enc: GPUCommandEncoder, win: ShadowWindow, L: ShadowLayer, cam: CameraPose, opts: RenderDrawOptions | null | undefined, terrOn: boolean, clipPl: Record<string, ClipPlane[]> | null, nf: { near: boolean; fine: boolean } | null = null): CastCount | null {   // 戻り＝落とした物の数（省いた＝null）・nf＝このフレームに描いた地形の近景・足元メッシュ（影の段だけ・frameN/F を書いた時）   // terrOn＝地形も落とす（#112 段 2・地形が描かれているフレームだけ＝真俯瞰は平ら）・clipPl＝断面の面（#111 段 2＝切った形で落とす・null＝切らない）
		const bld0 = !(opts && opts.skipMain) && !(opts && opts.noBld) ? scenes.main.bld : null;
		// 窓（行列）・中身の版・標高リフト・マスク・建物シーンが前回と同じ＝深度テクスチャはそのまま使える（静止中は影のコストほぼ 0）
		const key = `${win.mvp.join(",")}|${castRev}|${elevScaleEff}|${qG}|${qMesh ? qMesh.join(",") : ""}|${maskSig}|${elev.has}|${far.has}|${terrOn ? 1 : 0}|${clipPl ? JSON.stringify(clipPl) : ""}|${clipPl ? (scenes.main.origin || [0, 0]).join(",") : ""}|${mdSceneRev}|${nf && !clipPl && nf.near ? near.bounds.join(",") + (nf.fine ? "/" + fine.bounds.join(",") : "") : ""}`;   // 面が変われば描き直す（面の K は main 原点に依る）・mdSceneRev＝md シーンの建物の版
		const KC = clipPl ? clipCastPipes() : null, KX = clipPl ? clipShBG() : null;   // 切った形で落とす（#111 段 2）・clipPl＝対象ごとの面（段 4）
		if (L.castKey === key && L.castBld === bld0) { shStat.skipped++; return null; }
		L.castKey = key; L.castBld = bld0;
		const spDesc: GPURenderPassDescriptor = { colorAttachments: [], depthStencilAttachment: { view: L.view, depthLoadOp: "clear", depthClearValue: 1.0, depthStoreOp: "store" }, timestampWrites: anBusy ? undefined : passTS("shadow") };   // GPU 実時間＝tag "shadow"（#112 段 0）。解析のパスは計らない（フレームの外）
		let sp;
		try { sp = enc.beginRenderPass(spDesc); }
		catch (err) {   // timestampWrites 非対応の環境＝main パスと同じく TQ を畳んで無計測で続行
			if (!tq) throw err;
			tqOff(err);
			delete spDesc.timestampWrites;
			sp = enc.beginRenderPass(spDesc);
		}
		const cnt = { bldTris: 0, meshBatches: 0, meshTris: 0, terrTris: 0 };
		if (terrOn) {   // 地形＝影の窓に太陽方向で投げて掛かるチャンクだけ（カメラの視野では刈らない＝画面の外の山も画面の中へ落とす）。z13 の近窓 8° のうち 1〜数チャンク
			const ti = terrIx.ibo ? terrIx : terrain!;   // draw() の中＝そのフレームの選び（pickTerrIx）・解析のパス（draw の外・959 行付近）＝本番
			const runs = shadowChunkRuns(ti.chunks, terrain!.mesh, win.mvp, 1 + TERR_HMAX_M * (elev.scale || 0));
			// 近景・足元メッシュを描いたフレーム＝落とす側も画面と同じ分担（主メッシュは近景層の窓を・近景メッシュは足元層の窓を discard して、
			// その窓は細かいメッシュで落とす・2026-11-10）。旧＝主メッシュ（粗い格子）だけを落とした＝その平面が細かい地面より浮く所が地面へ影を
			// 落とした（Cesium 例 shadows の左の大きな影）。断面で切っている間（KC）は従来どおり主メッシュだけ
			const nfOn = !KC && !!nf && nf.near && !!L.frameN;
			if (runs.length) {
				sp.setPipeline(KC ? KC.terr : nfOn ? castPipes().terrNF! : castPipes().terr);
				sp.setBindGroup(0, shadowBG0(L, "bg0T"));
				if (KC) sp.setBindGroup(1, cl!.bg.terrain);
				sp.setVertexBuffer(0, terrain!.vbo);
				sp.setIndexBuffer(ti.ibo, "uint32");
				for (const [f0, n] of runs) { sp.drawIndexed(n, 1, f0); cnt.terrTris += n / 3; }
			}
			if (nfOn) {
				const rMax = 1 + TERR_HMAX_M * (elev.scale || 0);
				const layers: [ArrayLike<number>, "bg0N" | "bg0F"][] = [[near.bounds, "bg0N"]];
				if (nf!.fine && L.frameF) layers.push([fine.bounds, "bg0F"]);
				for (const [b, which] of layers) {
					const r = shadowChunkRuns(ti.chunks, b, win.mvp, rMax);
					if (!r.length) continue;
					sp.setPipeline(castPipes().terrNF!);
					sp.setBindGroup(0, shadowBG0(L, which));
					sp.setVertexBuffer(0, terrain!.vbo);
					sp.setIndexBuffer(ti.ibo, "uint32");
					for (const [f0, n] of r) { sp.drawIndexed(n, 1, f0); cnt.terrTris += n / 3; }
				}
			}
		}
		const bg0s = shadowBG0(L, "bg0");
		const bld = !(opts && opts.skipMain) && !(opts && opts.noBld) ? scenes.main.bld : null;
		if (bld) {
			const act = pickMeshMasks(meshMasks, meshHidden, cam.center, MAX_MESH_MASKS);   // main パスと同じ選抜（meshcull.ts）
			sp.setPipeline(KC ? KC.bld : castPipes().bld);
			sp.setBindGroup(0, bg0s);
			sp.setBindGroup(1, paramBG[ROLE.bld]);
			sp.setBindGroup(2, buildMaskBG(act, scenes.main.origin || [0, 0]));   // main パスと同じ鍵＝キャッシュ命中
			if (KC) sp.setBindGroup(3, cl!.bg.buildings);
			sp.setVertexBuffer(0, bld.bPos); sp.setVertexBuffer(1, bld.bSh); sp.setVertexBuffer(2, bld.bAnc);
			sp.draw(bld.count);
			cnt.bldTris = bld.count / 3;
		}
		const bldM = !(opts && opts.skipMain) && !(opts && opts.noBld) && scenes.main.md ? scenes.main.md.bld : null;   // md シーンの建物も落とす（タイルごとの draw）
		if (bldM && bldM.length) {
			const act = pickMeshMasks(meshMasks, meshHidden, cam.center, MAX_MESH_MASKS);   // main パスと同じ選抜（meshcull.ts）
			const mk = buildMaskBG(act, scenes.main.origin || [0, 0]);
			sp.setBindGroup(0, bg0s);
			sp.setBindGroup(1, paramBG[ROLE.bld]);
			if (KC) sp.setBindGroup(3, cl!.bg.buildings);
			drawBldRuns(sp, bldM, mdCast(!!KC), () => mdCastQ(!!KC), mk, scenes.main.md!.orgBuf, c => { cnt.bldTris += c / 3; });
		}
		if (meshes.size) {
			const list: { p: MeshBatch; slot: number; mask: boolean }[] = [];
			for (const p of meshes.values()) {
				if (list.length >= MAX_PL_BATCH) break;
				if (meshHidden.has(p.ward) || p.noCast || (p.blend && !p.pre)) continue;   // preOpaque＝様式が BLEND にした 3D Tiles の束も落とす（Cesium は半透明の地物も影を落とす・α 0＝隠した地物だけ抜く）
				if (!bboxInShadowWindow(win.mvp, p.bbox, SH_CAST_HMAX_M)) continue;   // 窓の矩形に太陽方向で投げて掛からない束は落とさない（#112 段 3・旧＝窓の半幅×1.5＋影の長さの円）
				const slot = list.length, o = slot * (PL_BATCH_SLOT / 4), b = L.batchCPU;
				const cM = mat.transform(win.mvp, [p.origin[0], p.origin[1], p.origin[2], 1]);
				b[o] = p.origin[0]; b[o + 1] = p.origin[1]; b[o + 2] = p.origin[2]; b[o + 3] = 0;
				b[o + 4] = cM[0] * CLIP_K; b[o + 5] = cM[1] * CLIP_K; b[o + 6] = cM[2] * CLIP_K; b[o + 7] = cM[3] * CLIP_K;   // F.mvp と同じ K 倍（?clipk）
				const mask = p.textured && (p.cut > 0 || p.pre);   // 模型の MASK（葉など）＝α で抜く落とす側（#112 段 4）
				b[o + 8] = mask ? (p.pre ? 0.5 / 255 : p.cut) : -1; b[o + 9] = 0; b[o + 10] = p.noLift || p.baked ? 1 : 0; b[o + 11] = p.drape ? 1 : 0;
				if (clipPl) { const O = lonlatTo3D(...(scenes.main.origin || [0, 0]) as [number, number]); b[o + 60] = p.origin[0] - O[0]; b[o + 61] = p.origin[1] - O[1]; b[o + 62] = p.origin[2] - O[2]; }   // clipO（#111 段 2）
				writeXf(b, o, p.xf);   // バッチの剛体変換（W4）＝影も同じ位置に落ちる
				list.push({ p, slot, mask });
			}
			if (list.length) {
				device.queue.writeBuffer(L.batch, 0, L.batchCPU.buffer, 0, list.length * PL_BATCH_SLOT);
				for (const tex of [false, true]) {   // 頂点だけ（建物・不透明の模型）→ α で抜く（MASK の模型）
					const part = list.filter(e => e.mask === tex);
					if (!part.length) continue;
					sp.setPipeline(tex ? (KC ? KC.meshTex : castPipes().meshTex) : (KC ? KC.mesh : castPipes().mesh));
					sp.setBindGroup(0, bg0s);
					sp.setBindGroup(1, paramBG[ROLE.mesh]);
					for (const { p, slot } of part) {
						if (KC && !tex) sp.setBindGroup(3, p.textured ? cl!.bg.models : cl!.bg.buildings);   // 対象ごとの面（段 4）＝模型か建物メッシュか
						sp.setBindGroup(2, KC && tex ? KX!.castPlBG[sh!.L.indexOf(L)] : L.batchBG, [slot * PL_BATCH_SLOT]);
						sp.setVertexBuffer(0, p.vbo); sp.setVertexBuffer(1, p.nbo);
						if (tex) { sp.setVertexBuffer(2, p.uvbo); sp.setVertexBuffer(3, p.cbo); sp.setBindGroup(3, texBGOf(p)); }
						sp.setIndexBuffer(p.ibo, "uint32");
						sp.drawIndexed(p.count);
						cnt.meshTris += p.count / 3;
					}
				}
				cnt.meshBatches = list.length;
			}
		}
		sp.end();
		shStat.passes++;
		if (sh && L === sh.L[0]) shStat.last = { N: SH_N, halfM: win.texelM * SH_N / 2, texelM: win.texelM, altDeg: win.alt * 180 / Math.PI, mvp: Array.from(win.mvp), ...cnt };   // 基の窓（段は shStat.cascades）
		return cnt;
	}
	// frame＝開いたコマンドエンコーダ＋描画の的（gint が自分の render pass を足す口）。flush() で resolve→submit。
	let frame: GintFrame | null = null, gctx: GintDepthCtx | null = null;
	function draw(cam: CameraPose, opts?: RenderDrawOptions | null): boolean {
		if (frame) flush();   // 保険：前フレームの flush 漏れ（例外経路）を清算してから
		const W = canvas.width, H = canvas.height;
		if (!W || !H) return false;
		// 遷移時AA：opts.aa===false（renderworker がカメラ遷移・アニメ継続中に指定）＝このフレームは 1x 直描き。
		// 既定（未指定＝snapshot/print 含む）＝SAMPLES（品質段）。パイプラインとターゲットをセットごと取替。
		const S = opts && opts.aa === false ? 1 : SAMPLES;
		P = pipesFor(S); clipS = S;
		const st = cameraState(cam, W, H) as FrameState;
		lastSt = st; lastCam = cam;   // 解析（analysis）が落とす側の Frame を組む材料
		// フォグ距離の臨界減衰追従（gl/renderer.js draw と同式・同閾値）
		// 霧を焚かない時とカメラが飛んだ時は追わずに合わせる（gl/renderer.ts と同じ・2026-10-23）
		fogDist = fogFollow(fogDist, lastCamDist, st.camDist, fogK());   // framek.ts（gl と同式・同閾値）
		csFogD = view.csAtmo && view.csAtmo.ground !== false ? csFogDensity((Math.hypot(st.eye[0], st.eye[1], st.eye[2]) - 1) * 6378137, Math.abs(Math.cos(cam.pitch || 0)), view.csAtmo.fogDensity) : 0;   // Cesium の霧の濃さ（csatmo.ts・800 km より下）
		lastCamDist = st.camDist;
		st.fogDist = fogDist;
		const fogAnimating = fogDist !== st.camDist;
		let treeFading = false;
		// 視程下限のチルト係数／真俯瞰では標高オフ・傾けるほどフェードイン（gl/renderer.js と同式）
		const pfFog = pitchFogK(cam.pitch), pf = pitchElevK(cam.pitch);
		const nearK = tiltFogNearK(cam.pitch, view.fogTilt);   // 大きく傾けた時だけ霧の近端を手前へ（基図・地形。遠端は同じ＝山は残る）
		farLowK = farLowOf(cam.pitch, view.fogTilt);
		// 木の濃さ：z18 から（Kenji 2026-12-24）・真上から（傾き 0）は出さない（Kenji 2026-12-25「チルト０では木は消して」）・view.trees＝false で出さない。
		//   出す⇔出さないは TREE_FADE_S 秒で濃さを動かす（Kenji 2026-12-25「短くていいのでフェードを」）＝動いている間は続きのコマを頼む
		{ const want = view.trees !== false && (cam.pitch || 0) >= 0.02 && (cam.zoom || 0) >= TREE_MINZ ? 1 : 0, now = performance.now(), dt = treeFadeT ? Math.min(0.1, (now - treeFadeT) / 1000) : 1;
			treeFadeT = now; treeFade = want > treeFade ? Math.min(want, treeFade + dt / TREE_FADE_S) : Math.max(want, treeFade - dt / TREE_FADE_S); treeFading = treeFade !== want; }
		// 鉄塔と電線（towershape.ts・2026-12-25 の設計）：towerMinZoom（既定 z15・EqualTiles は建物と同じ z）から 0.5 の間に背を伸ばす・真上でも出す
		towerStand = smooth01(((cam.pitch || 0) - POWER_PLAN[0]) / (POWER_PLAN[1] - POWER_PLAN[0]));
		towerGrow = view.towers === false ? 0 : Math.min(1, Math.max(0, ((cam.zoom || 0) - (view.towerMinZoom ?? TOWER_MINZ)) / 1.0));   // 0〜0.5＝鉄塔が背を伸ばす（0.5 z）・0.5〜1＝電線が現れる（次の 0.5 z・Kenji 2026-12-26「電線は16.5~17ぐらいから」）
		elevScaleEff = elev.scale * pf;
		// 透明な床・宇宙（B5＝background 層の無い MapLibre の地図）は WebGPU では白に畳む＝canvas は alphaMode:"opaque"（上の 2026-08-03 の裁定）で α を合成に使わない
		const solid = (c: number[] | null | undefined) => (c && c[3] < 1 ? [c[0] * c[3] + (1 - c[3]), c[1] * c[3] + (1 - c[3]), c[2] * c[3] + (1 - c[3]), 1] : c);
		const land = solid(view.land) || [0.96, 0.96, 0.95, 1], atmo = view.atmo || [0.45, 0.62, 0.95, 0.6];
		// 建物の影：点灯中かつ建物の見えるズーム・太陽が地平線の上の時だけ窓が立つ（null＝このフレームは影なし＝従来経路そのまま）
		const shWin = shadow.on && cam.zoom >= 13 ? shadowWindow(sunVector(shadow.time ?? clockNow(view.clock)), cam.center, shadowHalfM(cam.zoom, cam.center[1], W, H, cam.dpr || 1), SH_N) : null;
		// カスケード（2026-10-23）＝画面の 7×7 の格子を地面（海抜 0）へ戻し、目からの距離で手前の地面だけを覆う細かい窓を足す（真俯瞰は足さない）
		let shCas: ShadowCascade[] = [];
		if (shWin && SH_LAYERS > 1) {
			const ground: number[][] = [];
			for (let j = 0; j <= 6; j++) for (let i = 0; i <= 6; i++) { const ll = unproject(st, W * i / 6, H * j / 6); if (ll) ground.push(lonlatTo3D(ll[0], ll[1])); }
			shCas = shadowCascades(shWin, ground, st.eye, SH_N, SH_LAYERS - 1);
		}
		// 断面（#111）の面＝対象ごと（段 4）にこのフレームで作り直す（楕円体の切替にも追従）。どれかの対象に面があれば「切っている」
		const tp: Record<string, ClipPlane[]> | null = clip ? { terrain: clipPlanesFor(clip, "terrain"), buildings: clipPlanesFor(clip, "buildings"), models: clipPlanesFor(clip, "models"), vector: clipPlanesFor(clip, "vector") } : null;
		const tg = clip ? { terrain: clipPolygonFor(clip, "terrain"), buildings: clipPolygonFor(clip, "buildings"), models: clipPolygonFor(clip, "models"), vector: clipPolygonFor(clip, "vector") } : null;   // 多角形（P0 #4）
		const clipAny = !!tp && (tp.terrain.length + tp.buildings.length + tp.models.length + tp.vector.length > 0 || !!(tg!.terrain || tg!.buildings || tg!.models || tg!.vector));
		const flat2d = !shWin && !clipAny && (cam.pitch || 0) < 0.02 && cam.zoom >= 9 && !cogHas && !gnd.rasterOn && !(groundRelief.length && groundShow.length);   /* GPU の陰影・段彩（地面アトラスへ焼く）がある間も球の床を描く */   // 影と断面の間は球の床を描く（真俯瞰の地面も影を受ける・床の切れ目を陸の色で埋めない）   // COG/画像タイル層の搭載中は真俯瞰でも globe パスを通す（陸の下地に画像を敷く唯一の層）
		const see = !flat2d && !!view.clearAlpha && !!view.clear && view.clear[3] < 1;
		setSeeThrough(see);
		const c = flat2d ? [land[0], land[1], land[2], 1] : see ? view.clear! : (solid(view.clear) || [1, 1, 1, 1]);
		const logCoef = logCoefOf(st.camDist);   // framek.ts（gl の u_logCoef と同じ値）
		const fogFarCap = fogFarCapOf(st.fogDist, pfFog, fogK());   // fill/line/terrain 共通の終端＝線が地形に厳密追随（fog:false＝無限）
		const terrainActive = !!(terrain && elev.has && elevScaleEff > 1e-9) && !(opts && opts.noTerrain);
		movingNow = !!(opts && opts.moving);
		if (terrainActive) pickTerrIx(movingNow);   // このフレームの地形 index（本番か粗い方）＝影のパスと main パスで同じ方を結ぶ
		qMesh = terrainActive ? terrain!.mesh : null; qG = terrainActive ? terrain!.G : 0;   // 案A: fill/line slot の QELEV 配布
		const terrainDepth = terrainActive;   // 地形の深度書き＝尾根の遮蔽（gl/renderer.js と同じ全ズーム）
		// z14切替のランプ化：DSM帯⇄都市帯のリフト（川面30⇄10m・接地0⇄5m）を z13.5→14 の0.5幅で連続モーフ＝
		// keepFine保持のズームアウトで露出した「跨いだ瞬間の段差ポップ」対策。両端値は実測チューニングのまま
		//（z≥14とz≤13.5の絵は従来と完全一致）。gl/renderer.js と同式。
		const cityK = cityKOf(cam.zoom, terrainDepth);   // framek.ts（gl と同式）
		const cityLift = 5 * cityK;   // 線の接地リフト（塗りは 3D では地面アトラス側）
		const hideBldFill = bldFill.li >= 0 && (cam.pitch || 0) >= 0.02;
		const dpr = cam.dpr || 1;
		const mainOrigin = scenes.main.origin || [0, 0];
		// 地形パスの RTE の錨＝カメラの注視点（f64・毎フレーム）。旧＝main の原点＝基図のタイルが無い地図（@ortho-earth/cesium）では経度 0・緯度 0 のまま＝
		// 頂点の相対ベクトルが ~1 の大きさになり、f32 の mvp との積が深ズームで相殺を失う＝低い目で地形が目の前で何倍にも歪んだ（Cesium 例 shadows・2026-10-28）。gl/renderer.ts terrOrigin と同じ
		const terrOrigin = [cam.center[0], cam.center[1]];
		const floorOrigin = floorAnchor(scenes.main.origin, cam.center);   // 球の床の錨（camera.ts floorAnchor）＝床のレイ・窓の uv・globe スロットの断面で共通
		// 太陽（#46 段 0）：共通の時計の太陽方向（地球固定）と、シーン原点での昼の度合い（高度 −6°→+6°＝市民薄明の幅で 0→1）。
		// 影の shadow.time は影だけの時刻＝ここは時計に従う（面の照明は「その時刻の空」に合わせる・段 2）。
		// 評価点＝カメラの中心（シーンの原点は無い時に (0,0) へ落ちる＝レンダラ直叩き・世界ビュー）
		const sunAt = [cam.center[0], cam.center[1]];
		{ const sv = sunVector(clockNow(view.clock)), o3 = lonlatTo3D(sunAt[0], sunAt[1]);
			const alt = (sv[0] * o3[0] + sv[1] * o3[1] + sv[2] * o3[2]) / Math.hypot(o3[0], o3[1], o3[2]);   // sin(太陽高度)
			const t = Math.max(0, Math.min(1, (alt + 0.1045) / 0.209));   // sin(6°)=0.1045
			sunF[0] = sv[0]; sunF[1] = sv[1]; sunF[2] = sv[2]; sunF[3] = t * t * (3 - 2 * t); }
		// 空の環境光（#46 段 2）＝鍵（太陽 1e-3・原点 0.5°・ノブ）が変われば積み直す。lp.w＝固定光の重み（夜＝1−昼の度合い）
		const envKey = FX.pbr ? `${sunF[0].toFixed(3)},${sunF[1].toFixed(3)},${sunF[2].toFixed(3)}|${Math.round(sunAt[0] * 2)},${Math.round(sunAt[1] * 2)}|${view.atmScale ?? 4},${view.atmSun ?? 20},${view.pbrFill ?? 0.35}` : "";
		if (envKey && envKey !== envCache.key) { envCache.key = envKey; envCache.env = skyEnvCompute([sunF[0], sunF[1], sunF[2]], lonlatTo3D(sunAt[0], sunAt[1]), { k: view.atmScale ?? 4, sunI: view.atmSun ?? 20, fill: view.pbrFill ?? 0.35 }); }
		const env = envCache.env; env.lp[3] = 1 - sunF[3];
		rasterFlushFree();      // 前フレームは submit 済み＝退避されたタイルテクスチャをここで実際に破棄
		// 地面アトラス（RTT ドレープ）：窓と鍵を確定（packFrame が窓の係数を読む）→ Frame 書込 → 合成（別エンコーダ・main パスより先に submit）
		const slotsG = (opts && opts.skipMain) ? ["base"] : (opts && opts.skipBase) ? ["main"] : ["base", "main"];
		const userOn = scenes.user.draws.length > 0;   // 利用者の vector の層（段 8⑤）＝空なら足さない（鍵も Frame の書込も今と同じ）
		if (userOn) slotsG.push("user");
		const gndJob = prepareGround(cam, terrainActive, slotsG);
		const groundOn = terrainActive && groundShow.length > 0 && !flat2d;   // タイル単位の地面を描く
		groundUnder = groundOn ? groundUnderM * elevScaleEff : 0;   // アトラスの地形を下げる量（単位球・packFrame が mesh のあるスロットの錨に掛ける）
		// Frame 4スロット：base/main=fill/line（fogFar=cap）、terrain=遠山ブルー、bld=既定fog(2.5×/14×)
		device.queue.writeBuffer(frameBuf, SLOT.base * FRAME_SLOT, packFrame(st, scenes.base.origin || [0, 0], fogNearOf(st.fogDist, fogK()) * nearK, fogFarCap, fogColorOf(land), logCoef, dpr));
		device.queue.writeBuffer(frameBuf, SLOT.main * FRAME_SLOT, packFrame(st, mainOrigin, fogNearOf(st.fogDist, fogK()) * nearK, fogFarCap, fogColorOf(land), logCoef, dpr));
		const dc = view.distColor || [0.63, 0.72, 0.83];   // 空気遠近法＝遠くの山は青く霞む
		device.queue.writeBuffer(frameBuf, SLOT.terrain * FRAME_SLOT, packFrame(st, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, fogK()) * nearK, fogFarCap, fogColorOf(dc), logCoef, dpr, terrain ? terrain.mesh : null));
		const farActive = terrainActive && far.has && !!farTexObj;   // 遠景メッシュパス（terrain slot と同 fog・mesh=遠窓・farPass=1）
		if (farActive) device.queue.writeBuffer(frameBuf, SLOT.terrainFar * FRAME_SLOT, packFrame(st, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, fogK()) * nearK, fogFarCap, fogColorOf(dc), logCoef, dpr, far.bounds, 1));
		// 地形チャンクの可視区間（P4 step B）＝近窓・遠窓それぞれ（同じ単位格子・別の窓）。カメラの行列が同じ静止フレームでも安い（256 箱×20 点）
		const nearRuns = terrainActive ? terrRuns(terrain!.mesh, st, "near") : null;
		const farRuns = farActive ? terrRuns(far.bounds, st, "far") : null;
		if (!farActive) { terrStat.far.drawn = 0; terrStat.far.of = 0; }
		const nearActive = terrainActive && near.has && !!nearTexObj;   // 近景メッシュパス（順 1a・terrain slot と同 fog・mesh=近景窓・farPass=2）
		if (nearActive) device.queue.writeBuffer(frameBuf, SLOT.terrainNear * FRAME_SLOT, packFrame(st, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, fogK()) * nearK, fogFarCap, fogColorOf(dc), logCoef, dpr, near.bounds, 2));
		const nearRunsF = nearActive ? terrRuns(near.bounds, st, "fine") : null;
		if (!nearActive) { terrStat.fine.drawn = 0; terrStat.fine.of = 0; }
		const fineActive = nearActive && fine.has;   // 足元メッシュパス（mesh=足元層の窓・farPass=3）
		if (fineActive) device.queue.writeBuffer(frameBuf, SLOT.terrainFine * FRAME_SLOT, packFrame(st, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, fogK()) * nearK, fogFarCap, fogColorOf(dc), logCoef, dpr, fine.bounds, 3));
		const fineRuns = fineActive ? terrRuns(fine.bounds, st, "foot") : null;
		if (!fineActive) { terrStat.foot.drawn = 0; terrStat.foot.of = 0; }
		if (groundOn) {   // タイル単位の地面の Frame＝地形と同じ錨・霧。mesh 無し＝uv 係数は原点からの差の形・farP.z＝4（窓の切り分け無し）
			device.queue.writeBuffer(frameBuf, SLOT.terrainTile * FRAME_SLOT, packFrame(st, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, fogK()) * nearK, fogFarCap, fogColorOf(dc), logCoef, dpr, null, 4));
			groundSelect(st, W, elevScaleEff, view.globeAlpha ?? 1, terrOrigin);
		}
		{   // 建物の枠：建物を出す範囲の縁（view.bldFade＝[r0, r1] 度・主のシーンの原点から）＝nearP.z・fineP.w（建物の VS だけが読む・0＝切）
			const fb = packFrame(st, mainOrigin, fogNearOf(st.fogDist, fogK()), fogFarOf(st.fogDist, fogK()), fogColorOf(land), logCoef, dpr), bf = view.bldFade;
			if (bf && bf[1] > 0) { fb[138] = bf[0]; fb[147] = bf[1]; }
			fb[145] = Math.max(0, Math.min(1, view.bldEdge ?? 0));   // 建物の枠の fineP.y＝輪郭線の濃さ（建物の FS だけが読む・bldEdge）
			fb[146] = view.bldMinH === undefined ? 0 : (cam.pitch || 0) < BLD_FLAT_PITCH ? 1 : Math.max(0, view.bldMinH) / 6371000;   // 建物の枠の fineP.z＝立てる高さの下限（単位球）・真上は全部平ら（1＝6371 km）   // 真上＝平らな足形（bldHeight を渡す時だけ真上でも描く・下の bldOn）＝fineP.z＝高さの倍率（建物の VS は elevL を引かない＝線の ?lineelev の欄を借りる）
			if (view.roadMeshMinZoom !== undefined && cam.zoom < view.roadMeshMinZoom) fb[146] = -Math.max(1e-12, fb[146]);   // 負＝立体の道を描かない（高さの下限は絶対値）
			device.queue.writeBuffer(frameBuf, SLOT.bld * FRAME_SLOT, fb);
		}
		if (userOn) device.queue.writeBuffer(frameBuf, SLOT.user * FRAME_SLOT, packFrame(st, scenes.user.origin || [0, 0], fogNearOf(st.fogDist, fogK()) * nearK, fogFarCap, fogColorOf(land), logCoef, dpr));   // base/main と同じ fog
		if (shWin) {   // 影：太陽の正射影の Frame（落とす側・段ごと）と ShadowP（受け手）
			shadowRes();
			const wins: ShadowWindow[] = [shWin, ...shCas];   // 層 i の窓（層 0＝基の窓）
			for (let i = 0; i < wins.length; i++) {
				const Ls = sh!.L[i], w = wins[i];
				device.queue.writeBuffer(Ls.frameB, 0, packFrame({ mvp: w.mvp, invMvp: st.invMvp, eye: shWin.eye, rays: st.rays } as CameraState, mainOrigin, st.fogDist * 2.5, st.fogDist * 14.0, fogColorOf(land), logCoef, dpr));
				// 地形を落とす側（#112 段 2）＝terrain スロットと同じ窓・同じ距離フェード（eye はカメラ＝画面の地形と同じ形）で行列だけ太陽
				if (terrainActive) device.queue.writeBuffer(Ls.frameT, 0, packFrame({ mvp: w.mvp, invMvp: st.invMvp, eye: st.eye, rays: st.rays } as CameraState, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, 1), fogFarCap, fogColorOf(dc), logCoef, dpr, terrain!.mesh));
				// 近景・足元メッシュを落とす側（2026-11-10）＝画面の近景・足元メッシュパスと同じ窓・同じ farP.z
				if (nearActive && Ls.frameN) device.queue.writeBuffer(Ls.frameN, 0, packFrame({ mvp: w.mvp, invMvp: st.invMvp, eye: st.eye, rays: st.rays } as CameraState, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, 1), fogFarCap, fogColorOf(dc), logCoef, dpr, near.bounds, 2));
				if (fineActive && Ls.frameF) device.queue.writeBuffer(Ls.frameF, 0, packFrame({ mvp: w.mvp, invMvp: st.invMvp, eye: st.eye, rays: st.rays } as CameraState, terrOrigin, terrainFogNearOf(st.fogDist, pfFog, 1), fogFarCap, fogColorOf(dc), logCoef, dpr, fine.bounds, 3));
			}
			// 受け手の錨＝窓の中心（視点の注視点）の f32 値（旧＝main の原点 Frame.originPt＝基図のタイルが無い地図（@ortho-earth/cesium）では経度 0・緯度 0
			// のまま＝8000km 離れた錨から f32 で相対位置を取ると 1m 近くずれ、模型が 1m ずれた自分の影をまだらに被った・2026-10-27）。
			// 受け手は「Frame 原点からの相対位置 + (F.originPt − SH.anchor)」＝main の原点が近ければ両方小さく、遠くても模型・床の錨との差は窓の幅以下
			const aC = lonlatTo3D(cam.center[0], cam.center[1]), aPt = [Math.fround(aC[0]), Math.fround(aC[1]), Math.fround(aC[2])], cT = mat.transform(shWin.mvp, [aPt[0], aPt[1], aPt[2], 1]), u = sh!.cpu;
			u.fill(0);
			u.set(shWin.mvp, 0);
			u[16] = cT[0]; u[17] = cT[1]; u[18] = cT[2]; u[19] = cT[3];
			u[20] = aPt[0]; u[21] = aPt[1]; u[22] = aPt[2]; u[23] = 0;
			u[24] = shadowDarkness(shWin.alt, shadow.darkness); u[27] = SH_FADE_R0;
			// 段の表（細かい順・最後が基の窓）＝cs＝(s, ox, oy, 層)・cb＝(余白, 1texel(uv), 1texel(m), 面の傾きの上限)
			// 面の傾きの上限＝平らな屋根と地面が太陽に対して持つ傾き cot(高度)（上限 6）を 深度/uv に直した物（1 uv＝窓の幅 m・深度 1＝奥行き m）
			const order = [...shCas.map((c, k) => ({ w: c as ShadowWindow, s: c.s, ox: c.ox, oy: c.oy, layer: k + 1 })), { w: shWin, s: 1, ox: 0, oy: 0, layer: 0 }];
			order.forEach((e, k) => {
				u[28 + k * 4] = e.s; u[29 + k * 4] = e.ox; u[30 + k * 4] = e.oy; u[31 + k * 4] = e.layer;
				u[40 + k * 4] = shadowBias(e.w); u[41 + k * 4] = 1 / SH_N; u[42 + k * 4] = e.w.texelM; u[43 + k * 4] = Math.min(1 / Math.tan(shWin.alt), 6) * e.w.texelM * SH_N / shWin.zRangeM;
			});
			u[52] = order.length; u[53] = shWin.zRangeM; u[54] = SH_PEN_K; u[55] = SH_SEARCH;
			device.queue.writeBuffer(sh!.pBuf, 0, u);
			shStat.cascades = order.map(e => ({ layer: e.layer, halfM: Math.round(e.w.texelM * SH_N / 2), texelM: +e.w.texelM.toFixed(3) }));
		}
		// 断面（#111）：面は描画の原点からの相対（K を f64 で）。main＝地形（terrain/terrainFar も main と同じ原点）・建物・球の床・メッシュと模型（バッチ原点との差は PB の clipO）／
		// base・user＝そのシーンの原点（基図と利用者の層の塗りと線）
		const clipOPt = clipAny ? lonlatTo3D(mainOrigin[0], mainOrigin[1]) : null;
		clipFrame = clipAny && (tp.vector.length || tg!.vector) ? { planes: tp.vector, poly: tg!.vector, st } : null;   // 多角形（P0 #4）も gint・外部ベクタへ   // gint・外部ベクタ（#111 段 3）＝vector の面とカメラ（全画面レイ）
		if (clipOPt) {
			clipRes();
			const sty = clip!.style;
			CLIP_SLOTS.forEach((k, i) => {   // 対象のスロット＝main 原点・塗りと線のスロット＝そのシーンの原点で vector の面。蓋はその対象に面がある時だけ
				// globe＝球の床：地形と同じ面を mainOrigin の K で（床のレイ・錨は mainOrigin＝gl の clipBind(錨) と同じ分担。#730 で terrain スロットだけ注視点の錨になった）
				const kt = k === "globe" ? "terrain" : k;
				const o = k === "base" || k === "user" ? (scenes[k].origin || [0, 0]) : k === "terrain" ? terrOrigin : k === "globe" ? floorOrigin : mainOrigin, pl = tp![kt] || tp!.vector, pg = (tg as Record<string, ReturnType<typeof clipPolygonFor>>)[kt] ?? (kt in tg! ? null : tg!.vector);
				packClip(pl, lonlatTo3D(o[0], o[1]), cl!.cpu.subarray(i * CLIP_SLOT_B / 4, i * CLIP_SLOT_B / 4 + CLIP_F32), { ...sty, capOn: sty.capOn && pl.length > 0 }, pg);
			});
			device.queue.writeBuffer(cl!.buf, 0, cl!.cpu);
		}
		ptFlush();   // paint 表の (b) 類＝汚れた行を storage へ（地面アトラスと md の描く列が読む）
		composeGround(gndJob, slotsG);   // 鍵が変わった時だけ（Frame 書込の後＝塗りの焼き込みが bg0[slot] の origin を読む）
		bakeGroundCols(groundOn);   // タイル単位の地面の色の絵（足りない・古いタイルを数枚ずつ）
		// 等高線：真俯瞰でだけ茶の等高線（gl/renderer.js と同式のフェード・間隔）
		const ps = Math.max(0, Math.min(1, ((cam.pitch || 0) - 0.01) / 0.05));
		const zf = 1 - Math.max(0, Math.min(1, (cam.zoom - 17.5) / 1.5));
		const rasterBase = gnd.rasterOn && !!(rasterDraws && rasterDraws.hideFills);   // ラスタ基図の間は湖・海面下陸地・等高線も伏せる（gl/renderer.js と対）
		const cAlpha = (elev.has && !(opts && opts.noTerrain) && view.showContour === true && !rasterBase) ? (1 - ps * ps * (3 - 2 * ps)) * zf : 0;
		const iv = cam.zoom >= 15 ? 15 : cam.zoom >= 12 ? 30 : 60;
		// クロスフェード進行（main の同一原点差し替え）：期限切れは旧を破棄、進行中は fadeK(0→1) を fade ロールへ
		let fadeK = 1, fading = false;
		if (scenes.main.fadePrev) {
			const fa = performance.now() - scenes.main.fadeT0!;
			if (fa >= FADE_MS) disposeFadePrev("main");
			else { fadeK = fa / FADE_MS; fading = true; }
		}
		// 全球ハイプソの出現度（globe/terrain 共有＝ピッチで色が変わらない）。z5.7→6.5 フェードアウト
		// ＝R90 全球窓の限界に着地（gl/renderer.js と同式）。気候場テクスチャも必要時に一度だけ取得
		const whZ = view.worldHypsoZ ?? 6.5;   // 世界ハイプソの退場ズーム（gl/renderer.js と対・地域の申告が無い器は最後まで世界の色）
		const worldHypsoK = view.worldHypso && (elev.has || hpxHy) ? worldHypsoKOf(cam.zoom, whZ) : 0;   // framek.ts（gl と同式）。EqualTiles の段彩の絵は標高アトラスを待たない
		if (worldHypsoK > 0) ensureClimTex(view.worldHypso!.clim);
		worldPal(); writeHpxPal(cam);   // 世界パレット＝knob 参照変化時のみ worldPalBuf へ書込（バインドは常設）
		lxFrame(cam); lxCam.camDist = st.camDist || 0;   // 層の画面効果の uniform（S-P1）＝このフレームの鍵表を空に（役割の DrawP は下で書く＝lxSlot が写す）
		device.queue.writeBuffer(paramBuf, 0, packParams({
			dpr: cam.dpr || 1,   // 地面の材質の等高線の太さ（px）
			fadeK,
			cityLift,
			land, bldColor: view.bldColor || [0.86, 0.86, 0.85],
			contour: { color: view.contourColor || [0.42, 0.30, 0.18], interval: iv, major: iv * 5.0, alpha: cAlpha * (view.contourAlpha || 1) },
			liftBounds: elev.liftBounds,   // メッシュ接地リフトの DTM 保証域
			worldHypsoK, hasClim: climTexView ? 1 : 0,
		}));
		for (let k = 0; k < 2; k++) { const o = k * (PARAM_SLOT / 4); ptAtlCPU.set(paramF32.subarray(ROLE.normal * (PARAM_SLOT / 4), ROLE.normal * (PARAM_SLOT / 4) + 12), o); ptAtlCPU[o + 46] = k + 1; }   // 地面アトラスの表を読む列＝役割 normal＋pzO.z
		device.queue.writeBuffer(ptAtlBuf, 0, ptAtlCPU);
		if (!flat2d) {
			const g = new Float32Array(136);   // +csHsb（空の大気の HSB 2026-11-10） +ugC/ugNF（地下から見た球の裏面 2026-10-29）   // +gm/gmC/gmP（地面の材質 2026-10-28）   // +cg/cgP/cgC（地面の照明 2026-10-26）+farBounds/farP（far床＝タイラーのバグ根治 9/2）+misc（球体の不透明度 9/13）+sun/atmP（大気散乱 #46 段 1）+錨と uv 係数（#65）
			packRays(g, 0, st);   // 視線の基底（#65・旧 invMvp の枠）
			const gl4 = see && view.land ? view.land : land;   // 床の色と α：透かす地図（clearAlpha・Cesium の globe.baseColor TRANSPARENT）だけ素の land（gl と同じ＝穴は宇宙が見える）。他は白に畳んだ不透明の land（従来どおり）
			g[16] = gl4[0]; g[17] = gl4[1]; g[18] = gl4[2]; g[19] = gl4[3] ?? 1;
			g[20] = atmo[0]; g[21] = atmo[1]; g[22] = atmo[2]; g[23] = atmo[3];
			g[24] = elev.bounds[0]; g[25] = elev.bounds[1]; g[26] = elev.bounds[2]; g[27] = elev.bounds[3];   // 全球ハイプソ（R90全球窓）
			g[28] = worldHypsoK; g[29] = elev.has ? 1 : 0; g[30] = ellipsoidOn() ? 1 : 0; g[31] = climTexView ? 1 : 0;
			const sc = worldPal().sea;   // 正準パレット（worldpal.js 既定＝NE流の淡青・knobで差し替え可）
			// seaC.w の空き＝10度レチクルの出現度（fsGrat・v1 geoGraticule10 移植）：z1.7→2.2 出現・z6.0→6.5 退場×基礎α0.5
			g[32] = sc[0]; g[33] = sc[1]; g[34] = sc[2];
			g[35] = view.graticule ? graticuleKOf(cam.zoom, whZ) * (1 - hpxRealK) : 0;   // 罫線もハイプソと同じ帯で退場
			g[36] = far.bounds[0]; g[37] = far.bounds[1]; g[38] = far.bounds[2]; g[39] = far.bounds[3];   // far床（世界帯z<8=R90全球固定窓）
			g[40] = far.has; g[41] = elev.edgeFade || 0;   // farP=(hasFar, 近窓縁フェード幅deg, 0, 0)
			g[44] = view.globeAlpha ?? 1;   // misc.x＝球体の不透明度（globe/wdepr/terrain(p2.w)/湖/夜面に一括）
			const csA = view.csAtmo;   // misc.yzw＝Cesium の大気（地面の効き・点ける・空）＝gl の u_csAtm と同じ
			g[45] = csA && csA.ground !== false ? csGroundFade((1 + st.camDist) * 6378137) : 0; g[46] = csA ? 1 : 0; g[47] = csA && csA.sky !== false ? 1 : 0;
			g[42] = csFogD;   // farP.z＝Cesium の霧の濃さ（gl の u_csAtm.w と同じ）
			g[43] = view.globeDepth ? logCoef * 0.5 : 0;   // farP.w＝球の床が深度を書く（fsDepth・0.5·logCoef）
			{ const h = csA?.skyHsb; if (h) { g[124] = h[0]; g[125] = h[1]; g[126] = h[2]; } }   // csHsb＝空の大気の HSB のずらし（gl の u_csHsb）
			// 大気散乱（#46 段 1）：太陽の方向（段 0 の sunF）と点ける度合い＝fx.atmosphere × 全球ハイプソの出現度（紙のテーマ・基図の帯＝従来のリム光）。atmP＝太陽の強さ・露出
			g[48] = sunF[0]; g[49] = sunF[1]; g[50] = sunF[2]; g[51] = FX.atmosphere && view.worldHypso ? worldHypsoKOf(cam.zoom, whZ) : 0;   // ハイプソと同じ帯（標高の到着は待たない＝殻の絵は標高に依らない）
			{   // 錨（#65）：球の床・海面下の交点を原点相対 δ で持ち、uv は f64 前計算の (off, 1/span) で作る＝絶対経緯度（f32 で 1.4 m 刻み）を経ない
				// 錨＝シーン原点（mainOrigin）。断面の面は globe スロット（mainOrigin の K）を束ねる＝#730 で terrain スロットの錨が注視点になって床の切り口が
				// ずれた（t-clipgint 西側）のを #735 は床の錨を terrOrigin に変えて直したが、画像の uv の丸めが変わり t-mlcompat の陰影の輝度が 0.6 動いた（2026-10-28）
				const u = sphereRayUniforms(st, floorOrigin);
				g[52] = u.O![0]; g[53] = u.O![1]; g[54] = u.O![2]; g[55] = u.rho!;
				g[56] = u.ll![0]; g[57] = u.ll![1]; g[58] = u.beta0!; g[59] = 0;
				g[60] = u.EO![0]; g[61] = u.EO![1]; g[62] = u.EO![2]; g[63] = 0;
				g.set(anchorUV(floorOrigin, cogGeo), 68);
				for (let k = 0; k < 4; k++) g.set(anchorUV(floorOrigin, k < gnd.n ? gnd.w[k]!.win : null), 72 + k * 4);
				g.set(anchorUV(floorOrigin, elev.bounds), 88);
			}
			packGroundLight(g, 92, st);   // 地面の照明（cg/cgP/cgC）
			g[103] = view.globeBack ? 1 : 0;   // cgC.w＝球の裏面を描く（断面で切った手前の向こう・Cesium の globe.backFaceCulling=false）
			packGroundMat(g, 104, cam.dpr || 1);   // 地面の材質（gm/gmC/gmP）
			{ const ug = view.underground; g.set(ug ? [ug.color[0], ug.color[1], ug.color[2], ug.color[3], ug.nf[0] / 6378137, ug.nf[1], ug.nf[2] / 6378137, ug.nf[3]] : [0, 0, 0, -1, 0, 1, 1, 1], 116); }   // 地下から見た球の裏面（gl と同じ）
			g[64] = view.atmSun ?? 20; g[65] = view.atmExposure ?? 1; g[66] = view.atmGround ?? 0.5; g[67] = view.atmScale ?? 4;   // 太陽の強さ・露出・床の空気遠近の強さ・帯の幅 k（本人裁定 4）（診断と調律のノブ＝公開面には出さない）
			{ const c = fogColorOf(view.distColor || [0.63, 0.72, 0.83]); g.set([c[0], c[1], c[2], farLowK, terrainFogNearOf(st.fogDist, pfFog, fogK()) * nearK, fogFarCap, 0, 0], 128); }   // 遠い平野（farLow/farFog）＝地形の Frame と同じ霧
			device.queue.writeBuffer(globeBuf, 0, g);
		}
		// 星空劇場（z<5）：星/夜面共通の出現フェード（gl/renderer.js と同式）。恒星時 GMST の天球回転・太陽方位も。
		const worldFade = flat2d ? 0 : worldFadeOf(cam.zoom);   // framek.ts（gl と同式）
		const starFade = (stars || constel || planets) ? worldFade : 0;
		const showConst = view.showConst && (constel || ecliptic || celeq);
		if (worldFade > 0) {
			const now = clockNow(view.clock);   // 共通の時計（#42）
			const gmst = gmstAt(now);
			// z1 の硬クランプ（max）は天球スケールの変化が z1 で急停止＝太陽系圏の出入りで星の動きが不連続に
			// 見えた（本人指摘 2026-09-02「上手に繋げて」）→ softplus の軟クランプ＝C∞接続：z≫1 は従来の線形・
			// z≪1 は z1 相当へ漸近凍結（無限遠の星空はズームアウトで縮まない・負zの係数反転も防ぐ＝旧仕様を保存）。
			const skyK = skyKOf(cam.zoom);   // softplus の軟クランプ＝framek.ts（gl と同式）
			const [sunLng, sunLat] = sunSubpoint(now);   // 夜面の太陽直下点（ephem/sun＝solar と同じ式・均時差込み）
			const cs = Math.cos(sunLat);
			const s = skyCPU;
			s.set(st.mvp, 0); packRays(s, 16, st);   // 夜面の視線（#65・旧 invMvp の枠）
			s[32] = Math.cos(gmst); s[33] = Math.sin(gmst);
			s[34] = starFade; s[35] = skyK;
			s[36] = W; s[37] = H;
			s[40] = cs * Math.cos(sunLng); s[41] = Math.sin(sunLat); s[42] = cs * Math.sin(sunLng);
			s[43] = nightAlphaOf(cam.zoom) * worldFade * (view.globeAlpha ?? 1);   // 夜面 50%（z≤1.5 は 82%・framek.ts nightAlphaOf） × 出現フェード × 球体の不透明度
			device.queue.writeBuffer(skyBuf, 0, skyCPU);
		}

		const t = targets(W, H, S);
		const enc = device.createCommandEncoder();
		if (!frame1Scoped) { frame1Scoped = 1; device.pushErrorScope("validation"); }   // 初回フレーム全体を包む（pop は flush）
		if (tq) { tq.idx = 0; tq.spans.length = 0; }   // フレーム開始＝計測枠をリセット（draw→gint→flush で1周）
		const R = shWin ? shadowPipes(S) : null;   // 受け手の派生パイプライン（影のフレームだけ）
		const C = clipOPt ? clipPipes(S) : null;   // 断面の派生パイプライン（切っているフレームだけ・#111 段 0）
		const CR = C && R ? clipShPipes(S) : null, CX = CR ? clipShBG() : null;   // 影と重ねる（#111 段 2）＝受け手は影＋面の派生
		const PX = CR || C || R || P;   // 描く物ごとの派生の選び（影＋面 → 面 → 影 → 素）
		const grp = (k: string) => CR ? CX!.bg[k] : C ? cl!.bg[k] : R ? sh!.bg : null;   // その派生の束縛（k＝原点のスロット・影だけの時は共通）
		if (shadow.on) shStat.active = !!shWin;
		if (shWin) { const nf = { near: !!nearActive, fine: !!fineActive }; encodeShadowCasters(enc, shWin, sh!.L[0], cam, opts, terrainActive, clipOPt ? tp : null, nf); shCas.forEach((c, k) => encodeShadowCasters(enc, c, sh!.L[k + 1], cam, opts, terrainActive, clipOPt ? tp : null, nf)); }
		// 1x（遷移フレーム／?msaa=0）＝canvas の current texture へ直描き。以降の全パス（gint 含む）が同じ view に
		// load で重ね、flush() の resolve パスは丸ごと消える＝MSAA store/load/resolve がフレームから消滅する。
		const colorView = S > 1 ? t.view! : ctx!.getCurrentTexture().createView();
		const passDesc: GPURenderPassDescriptor = {
			timestampWrites: passTS("map"),
			colorAttachments: [{
				view: colorView,
				loadOp: "clear",
				clearValue: { r: c[0] * c[3], g: c[1] * c[3], b: c[2] * c[3], a: c[3] },
				storeOp: "store",   // gint パスが同じ的に重ねる＝resolve は flush() の終端パスで（GL の「地図の後に gint」と同順）
			}],
			depthStencilAttachment: {
				view: t.depthView,
				depthLoadOp: "clear", depthClearValue: Z_CLEAR, depthStoreOp: "store",   // gint の隠線（地形深度テスト）が読む
				stencilLoadOp: "clear", stencilStoreOp: "store",                      // bit7=建物マスク（bld/mesh が刻み gint パスが load で読む）
			},
		};
		let pass: GPURenderPassEncoder;
		try { pass = enc.beginRenderPass(passDesc); }
		catch (err) {   // timestampWrites 非対応の環境＝TQ を畳んで同フレームを無計測で続行（絵は止めない）
			if (!tq) throw err;
			tqOff(err);
			delete passDesc.timestampWrites;
			pass = enc.beginRenderPass(passDesc);
		}
		// 星空劇場（z<5）：globe より先に描く＝陸には上書きされ・大気ハローは星の上に薄く重なり・宇宙には星が残る
		if (starFade > 0) {
			pass.setBindGroup(0, skyBG);
			if (stars) { pass.setPipeline(P.stars); pass.setVertexBuffer(0, stars.buf); pass.draw(6, stars.count); }
			if (planets) { pass.setPipeline(P.stars); pass.setVertexBuffer(0, planets.buf); pass.draw(6, planets.count); }
			if (showConst) {   // 星座線・黄道・天の赤道（view.showConst のみ・色は per-buffer UBO）
				// view.skySolar（太陽系圏 z<1）：黄道/天の赤道は消灯・星座線は減光（gl/renderer.js と対）。
				// 色 UBO の constel α だけモード替わりで書き直す（16B・跨ぎの瞬間のみ）
				if (skySolarPrev !== !!view.skySolar) {
					skySolarPrev = !!view.skySolar;
					device.queue.writeBuffer(skyLineBuf, LINE_ROLE.constel * LINE_SLOT, new Float32Array([0.47, 0.63, 1.0, 0.4 * (skySolarPrev ? 0.55 : 1)]));
				}
				pass.setPipeline(P.starLine);
				for (const [b, role] of [[constel, LINE_ROLE.constel], [view.skySolar ? null : ecliptic, LINE_ROLE.ecliptic], [view.skySolar ? null : celeq, LINE_ROLE.celeq]] as [StarBuf | null, number][]) {
					if (!b) continue;
					pass.setBindGroup(1, skyLineBG[role]);
					pass.setVertexBuffer(0, b.buf);
					pass.draw(b.count);
				}
			}
		}
		if (!flat2d) {   // 球体本体：land基色を縁(リム)まで敷く。2D高速パス時は clear で代替＝省略
			pass.setPipeline(view.globeDepth && PX === P ? globeDepthPipe(clipS) : PX.globe);   // 深度を書く変種は素の束だけ（影・断面の間は従来）
			pass.setBindGroup(0, globeBG);
			if (grp("globe")) pass.setBindGroup(1, grp("globe"));   // 球の床＝地形の対象の面を mainOrigin の K で（globe スロット）
			pass.draw(3);
		}
		// 地形サーフェス（標高変位＋hillshade）。深度を書く＝尾根の向こうの基図・建物が隠れる
		triStat.atlas = 0; triStat.ground = 0;
		if (terrainActive) {
			// タイル単位の地面が見える所を穴なく覆っている＝標高アトラスの地形（一様に細かい格子・遠くも同じ細かさ）は描かない。
			// タイルの地面は遠いほど粗い段（selectHpxLOD）＝傾けても三角形が増えない（2026-12-09・Kenji「傾けるほど遅くなる」）。
			// 影・断面の派生（PX ≠ P）はタイルの地面の版がまだ無い＝従来どおりアトラスも描く。?groundatlas=1＝常に描く（比べる用）
			const atlasOff = groundOn && groundFull && PX === P && !rOpts.groundAtlas;
			pass.setPipeline(PX.terrain);
			pass.setBindGroup(0, bg0.terrain);
			pass.setBindGroup(1, paramBG[ROLE.terrain]);
			pass.setBindGroup(2, climBG);   // 気候場（全球ハイプソ）。未着は dummy（p2.z=0 で不使用）
			if (grp("terrain")) pass.setBindGroup(3, grp("terrain"));
			pass.setVertexBuffer(0, terrain!.vbo);
			pass.setIndexBuffer(terrIx.ibo, "uint32");   // 本番か粗い方（pickTerrIx）
			if (!atlasOff) {
			for (const [f0, n] of nearRuns!) { pass.drawIndexed(n, 1, f0); triStat.atlas += n / 3; }   // 可視チャンクの区間だけ（P4 step B）
			if (farActive) {
				// 遠景メッシュ＝同じ単位格子を遠窓へ2度目のドロー（FS が近窓の内側を discard＝二重描画なし）。
				// 近を先に描く＝遠の被り分は深度で早期棄却。頂点コストは近と同額＝チルト×深ズーム時のみ発生。
				pass.setBindGroup(0, bg0.terrainFar);
				for (const [f0, n] of farRuns!) { pass.drawIndexed(n, 1, f0); triStat.atlas += n / 3; }
			}
			if (nearActive) {   // 近景メッシュ＝同じ単位格子を近景層の窓へ縮めて 3 度目のドロー（主パスはその内側を discard 済み）
				pass.setBindGroup(0, bg0.terrainNear);
				for (const [f0, n] of nearRunsF!) { pass.drawIndexed(n, 1, f0); triStat.atlas += n / 3; }
			}
			if (fineActive) {   // 足元メッシュ＝同じ単位格子を足元層の窓へ縮めて 4 度目のドロー（近景メッシュパスはその内側を discard 済み）
				pass.setBindGroup(0, bg0.terrainFine);
				for (const [f0, n] of fineRuns!) { pass.drawIndexed(n, 1, f0); triStat.atlas += n / 3; }
			}
			}
			if (groundOn) {   // タイル単位の地面（RTIN）＝高さは頂点に焼いてある。アトラスの地形は groundUnder だけ下げてある＝この面が表に出る。影を受ける版・切り抜きの版はまだ無い（素の束で描く）
				pass.setPipeline(P.terrTile);
				pass.setBindGroup(0, bg0.terrainTile);
				pass.setBindGroup(1, paramBG[ROLE.terrain]);
				pass.setBindGroup(2, climBG);
				pass.setVertexBuffer(1, groundInst!);
				let solid = false, mesh: GroundGrid | null = null;
				for (const d of groundDraws) {
					if (d.solid !== solid) { solid = d.solid; pass.setPipeline(solid ? P.terrTileSolid : P.terrTile); }
					if (d.t.mesh !== mesh) { mesh = d.t.mesh; pass.setVertexBuffer(0, mesh.vbo); pass.setIndexBuffer(mesh.ibo, "uint32"); }
					pass.setBindGroup(3, d.t.bg);
					mesh.ranges!.forEach(([from, n], r) => { const k = d.runs[2 * r + 1]; if (k) { pass.drawIndexed(n, k, from, 0, d.runs[2 * r]); triStat.ground += n / 3 * k; } });
				}
				groundDrawn = groundShow.length;
				pass.setPipeline(PX.terrain); pass.setBindGroup(0, bg0.terrain);   // 後ろ（地形の蓋）が前提にする束へ戻す
				if (grp("terrain")) pass.setBindGroup(3, grp("terrain"));
			} else groundDrawn = 0;
			// 地形の蓋（#111 段 2）＝切った面ごとに「地面の中」だけ塗る板（近窓・遠窓の 2 回・地形と同じ分担）
			if (C && tp!.terrain.length && clip!.style.capOn) {
				const O = lonlatTo3D(terrOrigin[0], terrOrigin[1]), clipPl = tp!.terrain;   // 蓋の錨＝地形の錨（terrOrigin）
				packCap(0, clipPl, O, terrOrigin, terrain!.mesh, cam.center, false);
				if (farActive) packCap(1, clipPl, O, terrOrigin, far.bounds, cam.center, true);
				device.queue.writeBuffer(cl!.capBuf, 0, cl!.capCPU);
				pass.setPipeline(C.cap!);
				pass.setBindGroup(0, bg0.terrain); pass.setBindGroup(1, cl!.capBG[0]); pass.draw(6, clipPl.length);
				if (farActive) { pass.setBindGroup(0, bg0.terrainFar); pass.setBindGroup(1, cl!.capBG[1]); pass.draw(6, clipPl.length); }
			}
		}
		// 等高線：真俯瞰でだけ敷く（ベクタの下＝道路/区界は上に乗る）。深度無関係
		if (cAlpha > 0.003 && cam.zoom >= 9) {
			pass.setPipeline(P.contour);
			pass.setBindGroup(0, bg0.main);   // invMvp と elev だけ使う＝main スロットで足りる
			pass.setBindGroup(1, paramBG[ROLE.contour]);
			pass.draw(3);
		}
		// 海面下の陸地（?world=1・below_sea_land）＝全球ハイプソの一部として「タイル(湖)より先」に敷く。
		// 描画順が精度を代替（2026-09-01 本人指摘）：海側だけ焼きが正確（admin0海岸線でクリップ）ならよく、
		// 湖側は上に乗る湖の塗り・陸側は cover（landK=1 のハイプソ本体）が外側と同色に溶ける。gl/renderer.js と対。
		if (worldHypsoK > 0 && !rasterBase) {
			const packOv = (origin: number[]) => packFrame(st, origin, fogNearOf(st.fogDist, fogK()), fogFarOf(st.fogDist, fogK()), fogColorOf(land), logCoef, dpr);   // fog:false＝overlay も霧なし（GL は setCommonUniforms が fogK を掛ける）
			if (!((cam.zoom || 0) < (view.lakesMinZ ?? 0))) drawWdepr(pass, packOv, st);   // 海面下の陸も湖と同じく lakesMinZ より引いた所は描かない（夜の灯の上に斑が乗った・2026-12-20）
			// 湖（NE lakes）＝wdepr の上・タイルの下（海→海面下→湖→陸の順のまま供給源だけ NE へ 2026-09-03）
			if (!((cam.zoom || 0) < (view.lakesMinZ ?? 0))) drawLakes(pass, packOv, st, worldHypsoK);   // lakesMinZ より引いた所は湖を描かない（Kenji 2026-12-20）
		}
		// 基図（塗り/線）：ペインタ順。山岳ビュー＝地形深度でテストだけ（書かない）＝尾根の向こうが透けない
		// dbg＝?drawhud=1 の実機計器（描いた枚数と状態）。「背景が黒＝塗りが一枚も出ていない」時に、
		// 犯人が CPU 側（シーンが空・スロット退場）か GPU 側（描いたのに出ない）かを画面で名指しするための物差し
		// （Android 実機の反転 2026-08-03。数え上げは加算だけ＝常時オンでも実害なし）。
		dbg = { baseFill: 0, baseLine: 0, mainFill: 0, mainLine: 0, pt: 0, ptw: 0, textMid: 0, skipMain: !!(opts && opts.skipMain), skipBase: !!(opts && opts.skipBase), fadeK, terrainDepth: !!terrainDepth, zoom: +(cam.zoom || 0).toFixed(1), aa: S, get raster() { return gnd.rasterOn ? gnd.tiles : 0; }, get fillsIn() { return gnd.fillsIn; }, get gndFaces() { return gnd.fillsIn ? gnd.faces : 0; } };
		dbg.shadow = shWin ? +(shWin.alt * 180 / Math.PI).toFixed(1) : 0;   // ?drawhud=1：影の窓が立ったか（太陽高度°・0＝影なしのフレーム）
		const slots = (opts && opts.skipMain) ? ["base"] : (opts && opts.skipBase) ? ["main"] : ["base", "main"];
		if (userOn) slots.push("user");   // 利用者の vector の層（段 8⑤）＝基図の塗りと線の後
		const mainLinesOn = slots.indexOf("main") >= 0 && sceneHas(scenes.main);
		const fillPipe = terrainDepth ? PX.fillTest : PX.fillOff;   // 断面の間は断面の派生（#111 段 1〜2・影と重ねる時は影＋面）
		const linePipe = terrainDepth ? PX.lineTest : PX.lineOff;
		// 塗りの直描きを伏せる条件：3D（地形あり）＝塗りは地面アトラスへ焼いてある（RTT ドレープ）／ラスタ基図（under・hideFills）＝裁定（線と注記は残す）
		const rasterHide = gnd.fillsIn || !!(rasterDraws && rasterDraws.hideFills && gnd.rasterOn);
		// 1 項を描く（#123 で枠を差し込みの境で分けるため関数に切り出した・中身は従来のまま）。bind group は項ごとに張る＝枠をまたいで順を入れ替えられる
		const drawOne = (slot: string, d: SceneDraw, useFade: boolean) => {
			const userSlot = slot === "user";   // 基図の濃さとラスタ基図の hideFills に従わない（3D の塗りはアトラス側）
			if (d.kind === "fill") {
				if (userSlot ? gnd.fillsIn : rasterHide) return;   // ラスタ基図＝塗りを伏せる
				const seaFB = seaFbReal(d.li) != null;   // 図郭外フォールバック水域（標高ゲート付き全面WA）
				const waterC = d.li === sea.li || d.li === sea.li2;
				if ((seaFB || waterC) && cam.zoom < sea.minzoom) return;   // 海：ビュー一律ゲート（紙の海）
				if (hideBldFill && d.li === bldFill.li) return;            // 3D時＝フットプリント塗りを伏せる
				const roof = R && !C && d.li === bldFill.li;   // 影の間の真俯瞰＝建物の塗りは屋根＝影を受けない（地面の高さに描くと自分の屋根の影に沈む）
				const role = userSlot ? ROLE.user : useFade ? (seaFB ? ROLE.fadeSeaFb : waterC ? ROLE.fadeWater : ROLE.fadeNormal) : (seaFB ? ROLE.seaFb : waterC ? ROLE.water : ROLE.normal);
				const pz = pzOver.get(d.li) ?? d.pz, pm = pz ? pzEval(pz) : null;   // ズーム連続の色（V-Ph3＝S-P1-2）
				const ng = !userSlot && overFills.has(d.li);   // 段彩・陰影を混ぜない塗り（overFills）
				const bg1 = d.lxk || pm || ng ? lxFill(role, (d.lxk ?? "f") + pzKey(pm, 0), d.fx, d.pat, scenes[slot].origin, pm, 0, ng) : paramBG[role];
				if (!bg1) return;   // 模様の画像がまだ無い層＝描かない（MapLibre・GL2 と同じ）
				const fp = roof ? (terrainDepth ? P.fillTest : P.fillOff) : fillPipe; if (!fp) return;   // 進行描き（?warmpipe=3）＝コンパイル中の層は飛ばす
				pass.setPipeline(fp);   // 直描きは 2D だけ（3D の塗りは地面アトラス側）
				pass.setBindGroup(0, bg0[slot]);
				pass.setBindGroup(1, bg1);
				if (!roof && grp(slot)) pass.setBindGroup(2, grp(slot));
				pass.setVertexBuffer(0, d.bPos);
				pass.setVertexBuffer(1, d.bCol);
				if (d.bIdx) { pass.setIndexBuffer(d.bIdx, "uint32"); pass.drawIndexed(d.count); }
				else pass.draw(d.count);
				if (slot === "base") dbg!.baseFill++; else dbg!.mainFill++;
			} else {
				if (slot === "base" && mainLinesOn) return;   // 本命の線が出ている間は下地の線を伏せる
				const role = userSlot ? ROLE.user : useFade ? ROLE.fadeNormal : ROLE.normal;   // 線の接地リフト＝cityLift（fill の通常塗りと同じ）
				if (viewHidden(d.pz, cam.zoom, cam.pitch || 0)) return;   // 視点の z より細かい道＝描かない（2026-12-17）
				const pz = pzOver.get(d.li) ?? d.pz, pm = pz ? pzEval(pz) : null;   // ズーム連続の色・線幅・ずらし（V-Ph3＝S-P1-2）
				lxMz = view.lzWidth !== false ? d.pz?.mz ?? NaN : NaN;
				if (view.lzWidth !== false && pz && pm?.hw != null && pm.hw > 0 && lxCam.camDist > 0) { const h0 = pzEval1(pz, lxCam.zoom - 1); lxWg = h0 != null && h0 > 0 ? Math.max(0, Math.min(2, Math.log2(pm.hw / h0))) : NaN; }
				const bgL = d.lxk || pm ? lxLine(role, (d.lxk ?? "l") + pzKey(pm, 0) + (lxMz === lxMz ? "|mz" + lxMz : "") + (lxWg === lxWg ? "|wg" + lxWg.toFixed(3) : ""), d.cj, d.dash, d.fx, 0, d.lt, pm) : paramBG[role];
				lxMz = NaN; lxWg = NaN;
				if (!bgL) return;   // 線の模様の画像がまだ無い層＝描かない（G-4）
				if (!linePipe) return;   // 進行描き（?warmpipe=3）＝コンパイル中は飛ばす
				pass.setPipeline(linePipe);
				pass.setBindGroup(0, bg0[slot]);
				pass.setBindGroup(1, bgL);
				if (grp(slot)) pass.setBindGroup(2, grp(slot));
				pass.setVertexBuffer(0, cornerBuf);
				pass.setVertexBuffer(1, d.bP1, d.pad ? 8 : 0);
				pass.setVertexBuffer(2, d.bP2);
				pass.setVertexBuffer(3, d.bCH);
				pass.setVertexBuffer(4, d.bOff || zeroOffBuf);
				pass.setVertexBuffer(5, d.bP1);                    // p0＝1 線分前（余白が無い層は p1 と同じ＝旗 0 で読まれない）
				pass.setVertexBuffer(6, d.bP2, d.pad ? 8 : 0);     // p3＝1 線分後
				pass.setVertexBuffer(7, d.bJd || zeroOffBuf);     // [jf, dist]（0 列＝丸い端・実線）
				drawLine(pass, d.count);
				if (slot === "base") dbg!.baseLine++; else dbg!.mainLine++;
			}
		};
		// MD シーン（タイル GPU 常駐プール）の 1 束＝li ごと・タイルごとに draw(count, 1, first, firstInstance=j)。ゲートは drawOne と同一（分岐ロジックを揃える）
		const MDX = md ? mdPipeSet(CR ? "cr" : C ? "c" : R ? "r" : "p", S) : null;
		const lineHidden = (pz: PaintZoom | null): boolean => viewHidden(pz, cam.zoom, cam.pitch || 0);   // 描く側と受け皿を数える側（lineCs.begin）が同じ門を使う（下限の無い層は NaN＝隠さない）
		const drawMDLayer = (slot: string, e: MDLayer, orgBuf: GPUBuffer) => {
			if (e.kind === "fill") {
				if (rasterHide || (NO_LX && e.pat)) return;   // ラスタ基図＝塗りを伏せる・?nolx=1＝模様の塗りは描かない（旧）
				const seaFB = seaFbReal(e.li) != null, waterC = e.li === sea.li || e.li === sea.li2;
				if ((seaFB || waterC) && cam.zoom < sea.minzoom) return;   // 海：ビュー一律ゲート（紙の海）
				if (hideBldFill && e.li === bldFill.li) return;            // 3D時＝フットプリント塗りを伏せる
				const roof = R && !C && e.li === bldFill.li;   // 影の間の真俯瞰＝建物の塗りは屋根（classic と同じ＝素の派生）
				const PM = roof ? mdPipeSet("p", S) : MDX!;
				const role = seaFB ? ROLE.seaFb : waterC ? ROLE.water : ROLE.normal;
				const pz = pzOver.get(e.li) ?? e.pz, pm = pz ? pzEval(pz) : null;   // ズーム連続の色（V-Ph3＝S-P1-2）・pt＝表を読む（paint 表の (b) 類）
				const ng = slot !== "user" && overFills.has(e.li);   // 段彩・陰影を混ぜない塗り（overFills）
				const bg1 = e.lxk || pm || e.pt || ng ? lxFill(role, (e.lxk ?? "f") + pzKey(pm, e.pt), e.fx, e.pat || null, scenes[slot].origin, pm, e.pt, ng) : paramBG[role];
				if (!bg1) return;   // 模様の画像がまだ無い層＝描かない
				if (e.q && !md!.ptQBG) return;
				pass.setPipeline(e.q ? (terrainDepth ? PM.fillQTest : PM.fillQOff) : terrainDepth ? PM.fillTest : PM.fillOff);
				pass.setBindGroup(0, bg0[slot]);
				pass.setBindGroup(1, bg1);
				pass.setBindGroup(2, (roof ? null : grp(slot)) || emptyBG);   // 屋根（素の派生）は group(2) が空
				pass.setBindGroup(3, e.q ? md!.ptQBG! : ptBG());   // paint 表の (b) 類（タイルの中の座標の束は＋位置の格子）
				pass.setVertexBuffer(0, e.q ? md!.fillQ.buf! : md!.fillV.buf!); pass.setVertexBuffer(1, orgBuf, e.orgOff);
				pass.setIndexBuffer(md!.fillI.buf!, "uint32");
				const c = e.counts, o = e.offsets!;
				for (let j = 0; j < c.length; j++) pass.drawIndexed(c[j], 1, o[j] >> 2, 0, j);   // offsets＝byte（scene worker）→ firstIndex・index 値はプール絶対＝baseVertex 0
				if (slot === "base") dbg!.baseFill += c.length; else dbg!.mainFill += c.length;
				if (e.pt) dbg!.pt += c.length;   // 表を読んだ描く列（paint 表の (b) 類・t-painttable）
			} else {
				if (slot === "base" && mainLinesOn) return;   // 本命の線が出ている間は下地の線を伏せる
				if (!(e.q ? md!.lineQBG : md!.lineBG)) return;
				if (lineHidden(e.pz)) return;   // 視点の z より細かい道＝描かない（2026-12-17・上の drawOne と同じ）
				const pz = pzOver.get(e.li) ?? e.pz, pm = pz ? pzEval(pz) : null;   // ズーム連続の色・線幅・ずらし（V-Ph3＝S-P1-2）・pt＝表を読む（paint 表の (b) 類・2＝線の半幅も）
				lxMz = view.lzWidth !== false ? e.pz?.mz ?? NaN : NaN;   // その場所の z（2026-12-16・上の drawOne と同じ）
				if (view.lzWidth !== false && pz && pm?.hw != null && pm.hw > 0 && lxCam.camDist > 0) { const h0 = pzEval1(pz, lxCam.zoom - 1); lxWg = h0 != null && h0 > 0 ? Math.max(0, Math.min(2, Math.log2(pm.hw / h0))) : NaN; }
				const bgL = e.lxk || pm || e.pt ? lxLine(ROLE.normal, (e.lxk ?? "l") + pzKey(pm, e.pt) + (lxMz === lxMz ? "|mz" + lxMz : "") + (lxWg === lxWg ? "|wg" + lxWg.toFixed(3) : ""), e.cj, e.dash, e.fx, (e.dash || e.lt?.pat) && pm?.off != null ? pm.off : 0, e.lt, pm, e.pt) : paramBG[ROLE.normal];
				lxMz = NaN; lxWg = NaN;
				if (!bgL) return;   // 線の模様の画像がまだ無い層＝描かない（G-4）
				if (e.org && PX === P && lineCs.draw(pass, { counts: e.counts, firsts: e.firsts!, org: e.org }, bg0[slot], bgL, md!.lineQBG!, !!terrainDepth, S)) {   // 線分ごとに 1 回の計算（素の束だけ・影と断面の派生は下の従来の道）
					if (slot === "base") dbg!.baseLine += e.counts.length; else dbg!.mainLine += e.counts.length;
					if (e.pt) dbg!.pt += e.counts.length;
					if (e.pt === 2) dbg!.ptw += e.counts.length;
					return;
				}
				pass.setPipeline(e.q ? (terrainDepth ? MDX!.lineQTest : MDX!.lineQOff) : terrainDepth ? MDX!.lineTest : MDX!.lineOff);
				pass.setBindGroup(0, bg0[slot]);
				pass.setBindGroup(1, bgL);
				pass.setBindGroup(2, grp(slot) || emptyBG);
				pass.setBindGroup(3, e.q ? md!.lineQBG! : md!.lineBG!);
				pass.setVertexBuffer(0, orgBuf, e.orgOff);
				const c = e.counts, f = e.firsts!;
				for (let j = 0; j < c.length; j++) pass.draw(c[j], 1, f[j], j);   // firsts＝先頭頂点番号（6 頂点/線分）
				if (slot === "base") dbg!.baseLine += c.length; else dbg!.mainLine += c.length;
				if (e.pt) dbg!.pt += c.length;
				if (e.pt === 2) dbg!.ptw += c.length;   // 線の半幅も表から（段 2b）
			}
		};
		const runSlot = (slot: string, list: DrawSrc, useFade: boolean, lo: number, hi: number, pick: ((d: { li: number }) => boolean) | null = null) => {
			if (Array.isArray(list)) { for (const d of list) if (pick ? pick(d) : d.li >= lo && d.li < hi) drawOne(slot, d, useFade); return; }
			for (const e of list.layers) if (pick ? pick(e) : e.li >= lo && e.li < hi) drawMDLayer(slot, e, list.orgBuf);   // md＝フェードなし
		};
		// 差し込み（#123）：利用者の層（user の枠）のうち表に載った物は、最後に描く基図の枠（host）の最後のパス（フェード中は新しいシーン）の li ≥ anchor の項の前に描く。
		// 表に無い物・基図の枠が無い時は今どおり最後（旧シーンのパスは全部を先に敷く＝差し込んだ層の上の基図の層は旧シーンでも上）
		const ua = userAnchorPlan(userOn ? [...slots].reverse().find(sl => sl !== "user" && sceneHas(scenes[sl])) : null);
		// 層の位置に描く注記の字（テキスト GPU 化 T-P2）＝最後に描く基図の枠の最後のパスで、その注記の層 a より前の層を描いた後・後ろの層の前に（差し込み #123 と同じ割り方）
		const tAnch = textMid ? textMid.midAnchors() : [], tHost = tAnch.length ? [...slots].reverse().find(sl => sl !== "user" && sceneHas(scenes[sl])) ?? null : null;
		const tAt: MidTarget = { format, samples: S, depth: DEPTH, W, H, dpr };
		// 線の計算パスの受け皿＝このコマで描く線の数に合わせる（描かない層は drawMDLayer と同じ門で数えない）
		lineCs.begin(PX !== P ? [] : slots.filter(sl => sl !== "base" || !mainLinesOn).flatMap(sl => scenes[sl].md?.layers.filter(e => e.org && !lineHidden(e.pz)).map(e => ({ counts: e.counts, firsts: e.firsts!, org: e.org! })) ?? []));
		let uaDone = false;
		for (const slot of slots) {
			if (slot === "user") { runSlot("user", scenes.user.draws, false, -Infinity, Infinity, uaDone ? d => ua.anchorOf(d.li) === Infinity : null); continue; }
			const scene = scenes[slot];
			// フェード中の main＝旧シーン（通常ロール・α1）を先に敷き、新シーンを fade ロール（α=fadeK）で重ねる
			const passes: [DrawSrc, boolean][] = scene.md ? [[scene.md, false]] : (slot === "main" && fading)
				? [[scene.fadePrev!.draws, false], [scene.draws, true]]
				: [[scene.draws, false]];
			passes.forEach(([drawList, useFade], pi) => {
				if (Array.isArray(drawList) ? !drawList.length : !drawList.layers.length) return;
				const last = pi === passes.length - 1, uaHere = slot === ua.host && last && ua.anchors.length > 0, txHere = slot === tHost && last;
				if (!uaHere && !txHere) { runSlot(slot, drawList, useFade, -Infinity, Infinity); return; }
				const cuts = [...new Set([...(uaHere ? ua.anchors : []), ...(txHere ? tAnch : [])])].sort((x, y) => x - y);
				let lo = -Infinity;
				for (const a of cuts) {
					runSlot(slot, drawList, useFade, lo, a);
					if (uaHere && ua.anchors.includes(a)) runSlot("user", scenes.user.draws, false, 0, 0, d => ua.anchorOf(d.li) === a);   // 利用者の層（層 a の前へ差し込む）→ 層 a の注記の字
					if (txHere) dbg!.textMid += textMid!.drawMid(pass, a, a + 1, tAt);
					lo = a;
				}
				runSlot(slot, drawList, useFade, lo, Infinity);
				if (uaHere) uaDone = true;
			});
		}
		if (tAnch.length && !tHost) dbg!.textMid += textMid!.drawMid(pass, -Infinity, Infinity, tAt);   // 基図の枠が無い（読み込み前）＝最後に
		// overlay（外部ベクタ=geopbf/e-Stat/N02）：基図の上・建物の下・深度off。per-scene origin の Frame を渡す
		drawOverlay(pass, st, (origin) => packFrame(st, origin, fogNearOf(st.fogDist, fogK()), fogFarOf(st.fogDist, fogK()), fogColorOf(land), logCoef, dpr), cam.zoom || 0);
		// 10度レチクル（v1「地図の上に重ねる」と同じ最前面・ラベルの下）。出現度は globe UBO の seaC.w に書き込み済み
		if (!flat2d && view.graticule && globeBG && cam.zoom > 1.7 && cam.zoom < whZ) {   // 退場は世界ハイプソと同じ帯（出現度 seaC.w も whZ でフェード＝GL と同じ・旧 6.5 固定は地域の申告が無い器で z6.5〜8 の罫線を切っていた）
			pass.setPipeline(P.grat);
			pass.setBindGroup(0, globeBG);
			pass.draw(3);
		}
		// 建物マスクの reference＝bit7（★overlay の後＝overlay cover の not-equal 比較は ref 0 前提のまま守る）
		pass.setStencilReference(0x80);
		// 建物（3D押し出し）：深度で前後関係を解決（地形・尾根にも遮蔽される）。真俯瞰では描かない＝平面地図
		const show3d = (cam.pitch || 0) >= 0.02;
		const bldOn = show3d || view.bldMinH !== undefined;   // EqualTiles（view.bldMinH あり）は真上でも建物を平らに描く＝足形（Kenji 2026-12-05）
		// メッシュの実フットプリントが立つ区の被覆マスク（最大4・非表示区は除外）＝基図建物を伏せる
		// 可視優先の4枠選抜（2026-08-04・gl/renderer.js と同文）：旧・読み込み順slice(0,4)は全保持化でマスクが
		// 溜まると今見ている区が枠に入らず、基図建物の壁がメッシュの壁と深度戦い＝pan/zoom中の壁面の瞬き。
		const activeMasks = pickMeshMasks(meshMasks, meshHidden, cam.center, MAX_MESH_MASKS);   // meshcull.ts（gl と同じ選抜）
		const bldMaskBG = buildMaskBG(activeMasks, scenes.main.origin || [0, 0]);
		const bld = bldOn && !(opts && opts.skipMain) && !(opts && opts.noBld) ? scenes.main.bld : null;   // noBld=?nobld=1診断ノブ（二重壁の切り分け）
		const bldPrev = bldOn && !(opts && opts.skipMain) && !(opts && opts.noBld) && fading ? scenes.main.fadePrev!.bld : null;
		if (bldPrev && PX.bld) {   // （PX.bld null＝進行描きでコンパイル中＝飛ばす）フェード中＝旧建物を通常ロール（α1）で先に（新は fadeBld で重なる＝クロスフェード）
			pass.setPipeline(PX.bld);
			pass.setBindGroup(0, bg0.bld);
			pass.setBindGroup(1, paramBG[ROLE.bld]);
			pass.setBindGroup(2, bldMaskBG);
			if (grp("buildings")) pass.setBindGroup(3, grp("buildings"));
			pass.setVertexBuffer(0, bldPrev.bPos);
			pass.setVertexBuffer(1, bldPrev.bSh);
			pass.setVertexBuffer(2, bldPrev.bAnc);
			pass.draw(bldPrev.count);
		}
		const bldPreOn = (view.bldAlpha ?? 1) < 1;   // 半透明＝奥行きを先に描く（同じ頂点の計算＝同じ深度・本番は Z_LE で通る）
		if (bld && PX.bld && bldPreOn && "bldPre" in PX && PX.bldPre) {
			pass.setPipeline(PX.bldPre as GPURenderPipeline);
			pass.setBindGroup(0, bg0.bld);
			pass.setBindGroup(1, paramBG[fading ? ROLE.fadeBld : ROLE.bld]);
			pass.setBindGroup(2, bldMaskBG);
			if (grp("buildings")) pass.setBindGroup(3, grp("buildings"));
			pass.setVertexBuffer(0, bld.bPos);
			pass.setVertexBuffer(1, bld.bSh);
			pass.setVertexBuffer(2, bld.bAnc);
			pass.draw(bld.count);
		}
		if (bld && PX.bld) {   // PX.bld null＝進行描き（?warmpipe=3）でコンパイル中＝この枚は飛ばす
			pass.setPipeline(PX.bld);
			pass.setBindGroup(0, bg0.bld);
			pass.setBindGroup(1, paramBG[fading ? ROLE.fadeBld : ROLE.bld]);
			pass.setBindGroup(2, bldMaskBG);   // メッシュの区の footprint を伏せる（count=0 なら素通し）
			if (grp("buildings")) pass.setBindGroup(3, grp("buildings"));
			pass.setVertexBuffer(0, bld.bPos);
			pass.setVertexBuffer(1, bld.bSh);
			pass.setVertexBuffer(2, bld.bAnc);
			pass.draw(bld.count);
		}
		const bldMD = bldOn && !(opts && opts.skipMain) && !(opts && opts.noBld) && scenes.main.md ? scenes.main.md.bld : null;   // md シーンの建物＝プールレンジ列（タイルごとの draw）
		if (bldMD && bldMD.length && bldPreOn && MDX!.bldPre) {   // 半透明＝奥行きだけ先に
			pass.setBindGroup(0, bg0.bld);
			pass.setBindGroup(1, paramBG[ROLE.bld]);
			if (grp("buildings")) pass.setBindGroup(3, grp("buildings"));
			drawBldRuns(pass, bldMD, MDX!.bldPre, () => MDX!.bldQPre, bldMaskBG, scenes.main.md!.orgBuf);
		}
		if (bldMD && bldMD.length) {
			pass.setBindGroup(0, bg0.bld);
			pass.setBindGroup(1, paramBG[ROLE.bld]);
			if (grp("buildings")) pass.setBindGroup(3, grp("buildings"));
			drawBldRuns(pass, bldMD, MDX!.bld, () => MDX!.bldQ, bldMaskBG, scenes.main.md!.orgBuf);
		}
		// gintBld（gint ユーザー層の地形沿い境界線/点＝moj筆ドレープ）：独自 origin・深度で地形/尾根に遮蔽・マスク無し。
		// ★常時描画（show3d/skipMain ゲート無し＝GL 同等）＝真俯瞰(elevScaleEff=0)は海面の平面、チルトで地形へ立ち上がる（GL と同じモーフ）。
		if (gintBld) {
			ensureOvFrameBG();
			device.queue.writeBuffer(ovFrameBuf, GB_SLOT * FRAME_SLOT, packFrame(st, gintBld.origin, fogNearOf(st.fogDist, fogK()), fogFarOf(st.fogDist, fogK()), fogColorOf(land), logCoef, dpr));
			pass.setBindGroup(0, ovFrameBG, [GB_SLOT * FRAME_SLOT]);   // Frame＝origin 共有＝バッチ間で同一
			pass.setBindGroup(2, emptyMaskBG);   // マスク無し（count=0＝footprint 伏せ無し・固定BGで thrashing 回避）
			for (let bi = 0; bi < gintBld.batches.length; bi++) {
				const bt = gintBld.batches[bi];
				const gc = bt.color || view.bldColor || [0.86, 0.86, 0.85];
				const gpo = (GB_SLOT + bi) * (PARAM_SLOT / 4);
				ovParamCPU[gpo] = gc[0]; ovParamCPU[gpo + 1] = gc[1]; ovParamCPU[gpo + 2] = gc[2]; ovParamCPU[gpo + 3] = 1;   // p0=bldColor＋w=グローバルα（BUILDING FS が乗算）
				device.queue.writeBuffer(ovParamBuf, (GB_SLOT + bi) * PARAM_SLOT, ovParamCPU.buffer, (GB_SLOT + bi) * PARAM_SLOT, PARAM_SLOT);
				pass.setBindGroup(1, ovParamBG, [(GB_SLOT + bi) * PARAM_SLOT]);
				if (bt.line) { pass.setPipeline(P.gbLine); pass.setVertexBuffer(0, bt.line.bPos); pass.setVertexBuffer(1, bt.line.bSh); pass.setVertexBuffer(2, bt.line.bAnc); pass.draw(bt.line.count); }
				if (bt.point) { pass.setPipeline(P.gbPoint); pass.setVertexBuffer(0, bt.point.bPos); pass.setVertexBuffer(1, bt.point.bSh); pass.setVertexBuffer(2, bt.point.bAnc); pass.draw(bt.point.count); }
			}
		}
		// 建物メッシュ（LOD2 等）（任意三角形・面法線陰影）。バッチ単位フラスタムカリング＋高さLOD打ち切り。
		// per-batch uniform（meshOrigin/clipMesh/cullBack）は dynamic offset UBO で1バッチ1スロット。
		// ⚠skipMain では消さない（GL 867 と同等）：skipMain＝ズームアウト滑走中の「古いタイルシーン退場」であり、
		// 建物メッシュは別ソース＝退場対象でない。移植時にここへ !skipMain を発明していた＝滑走中に街ごと消える
		// 「シーン抜け」（gpu単独・東京駅〜丸の内で実測）の正体。基図退場中も街は立ち続けるのが GL の挙動。
		// 球体が半透明（Cesium の globe.translucency）＝地面の深度を捨ててから模型を描く＝地下の模型（坑道）が地面越しに見える（gl/renderer.ts と同じ）。
		// パスの途中で深度だけは消せない＝パスを切り直す（色・ステンシルは load）
		// Cesium の depthTestAgainstTerrain=false（既定）も同じ（gl/renderer.ts と同じ条件＝地形の深度を読む物＝後処理・AO・面の貼り付けが無いフレームだけ。オーバーレイの深度は消した後で良い）
		if (meshes.size && terrainActive && ((view.globeAlpha ?? 1) < 1 || (view.meshOverGround && !post && !ao && !classify.size))) {
			pass.end();
			pass = enc.beginRenderPass({ colorAttachments: [{ view: colorView, loadOp: "load", storeOp: "store" }],
				depthStencilAttachment: { view: t.depthView, depthLoadOp: "clear", depthClearValue: Z_CLEAR, depthStoreOp: "store", stencilLoadOp: "load", stencilStoreOp: "store" } });
			pass.setStencilReference(0x80);
		}
		if (meshes.size && (show3d || meshKeep2d())) {   // 真俯瞰でも keep2d のバッチ（統計の押し出し）は描く＝色を平面のまま見せる
			const pad = 0.5 * Math.max(st.W, st.H);   // 高層ビルの頭のはみ出し余白（半画面）
			const mppx = meshLodMppx(mppxOf(cam.zoom), cam.zoom);   // 画面1pxが何m（LOD打ち切りの物差し・framek.ts）＋ズームアウトの坂（?meshlodz）
			const cosLat = Math.cos((cam.center[1] || 0) * Math.PI / 180), foot = betaGeo(st.eye);   // foot＝目の足元（bbox 内なら無条件で可視）
			// ① CPU カリング＋LOD＝可視バッチ列を作り、per-batch uniform を一括で書く（writeBuffer は pass より先に適用）
			const draws: { p: MeshBatch; count: number; slot: number; pre?: boolean; fast?: boolean }[] = [];
			const liftGroundR = liftGroundROf(cam.centerAlt);   // 注視点の地面の高さ（持ち上げる束の間引きの第 2 候補・camera.ts liftedBboxVisible）
			meshStat.of = meshes.size; meshStat.cull = meshStat.lod0 = meshStat.hidden = meshStat.tris = meshStat.pre = 0; meshStat.shed = meshShed();
			for (const p of meshes.values()) {
				if (draws.length >= plCap && !growPlBatch(draws.length + 1)) { if (!warnedPL) { warnedPL = true; console.warn(`[gpu] mesh visible batches exceed ${PL_BATCH_CEIL} = truncated`); } break; }   // 受け皿は倍々に広げる・天井を越えた分だけ打ち切り（警告は 1 回）
				if (!show3d && !p.keep2d) continue;   // 真俯瞰＝建物 3D は描かない（keep2d だけ通す）
				if (meshHidden.has(p.ward)) { meshStat.hidden++; continue; }
				if (!liftedBboxVisible(st, movedBbox(p.bbox, p.origin, p.xf), cam.center, foot, pad, betaGeo(p.xf ? [p.origin[0] + p.xf[9], p.origin[1] + p.xf[10], p.origin[2] + p.xf[11]] : p.origin)[2], p.noLift ? 0 : liftGroundR)) { meshStat.cull++; continue; }   // 重心の高さで射影（camera.ts bboxVisible）・持ち上げる束は注視点の地面の高さでも（liftedBboxVisible・2026-10-31）
				const count = meshLodCount(p, cam.center, cosLat, mppx);   // LOD 打ち切り（建物だけ・meshcull.ts＝gl と同式）
				if (!count) { meshStat.lod0++; continue; }
				meshStat.tris += count / 3;
				const slot = draws.length, o = slot * (PL_BATCH_SLOT / 4);
				const cM = mat.transform(st.mvp, [p.origin[0], p.origin[1], p.origin[2], 1]);   // clip錨を CPU(double) で
				plBatchCPU[o] = p.origin[0]; plBatchCPU[o + 1] = p.origin[1]; plBatchCPU[o + 2] = p.origin[2]; plBatchCPU[o + 3] = p.wind && (meshLight || p.csLit === "phong") && p.csLit !== "off" ? 2 : p.two || p.noCull ? 0 : 1;   // meshOrigin.xyz + cullBack（noCull＝面の向きが揃っていない建物＝両面・間引きは残す）
				plBatchCPU[o + 4] = cM[0] * CLIP_K; plBatchCPU[o + 5] = cM[1] * CLIP_K; plBatchCPU[o + 6] = cM[2] * CLIP_K; plBatchCPU[o + 7] = cM[3] * CLIP_K;   // clipMesh（F.mvp と同じ K 倍＝?clipk）
				plBatchCPU[o + 8] = p.cut ?? -1; plBatchCPU[o + 9] = blendOf(p); plBatchCPU[o + 10] = p.noLift || p.baked ? 1 : 0; plBatchCPU[o + 11] = p.drape ? 1 : 0;   // alpha.xy（模型の派生 PB だけが読む）・.z＝noLift・.w＝drape（素も派生も読む）
				// #46 段 2：pbr0（材質の数値）・emis（発光＋fx.pbr の旗）・lp（太陽の強さ・固定光の重み）・sh[9]（空の環境光・sh[0].w＝fill）＝skyEnv はフレームで一度
				const pb = p.pbr;
				plBatchCPU[o + 12] = pb ? pb.metallic : 0; plBatchCPU[o + 13] = pb ? pb.roughness : 1; plBatchCPU[o + 14] = pb ? pb.normalScale : 1; plBatchCPU[o + 15] = pb ? pb.occlusion : 1;
				plBatchCPU[o + 16] = pb ? pb.emissive[0] : 0; plBatchCPU[o + 17] = pb ? pb.emissive[1] : 0; plBatchCPU[o + 18] = pb ? pb.emissive[2] : 0; plBatchCPU[o + 19] = FX.pbr ? 1 : 0;
				plBatchCPU.set(env.lp, o + 20);
				plBatchCPU.set(env.sh, o + 24);
				if (lights) { plBatchCPU[o + 64] = lights.n; plBatchCPU.set(lights.data, o + 68); } else plBatchCPU[o + 64] = 0;   // 局所の光源（W2）＝ln.x＋lt[32]（バッチごとに同じ物を写す）
				writeXf(plBatchCPU, o, p.xf);   // バッチの剛体変換（W4）
				if (light) { const lc = light.color || [1, 1, 1]; plBatchCPU[o + 212] = light.dir[0]; plBatchCPU[o + 213] = light.dir[1]; plBatchCPU[o + 214] = light.dir[2]; plBatchCPU[o + 215] = 1; plBatchCPU[o + 216] = lc[0]; plBatchCPU[o + 217] = lc[1]; plBatchCPU[o + 218] = lc[2]; plBatchCPU[o + 219] = light.intensity ?? 0.5; } else plBatchCPU[o + 215] = 0;   // style の light（sl0/sl1）
				if (p.flat) { plBatchCPU[o + 268] = p.flat[0]; plBatchCPU[o + 269] = p.flat[1]; plBatchCPU[o + 270] = p.flat[2]; plBatchCPU[o + 271] = 1; } else plBatchCPU[o + 271] = 0;   // fc＝束が 1 色の時の表示空間の色（速い道だけが読む）
				plBatchCPU[o + 220] = p.colSrgb ? 1 : 0;   // cs.x＝頂点色が sRGB（押し出し）
				if (meshLight) {   // Cesium の模型の照明（csL/csC/csI＝float 224〜235）・sh[9] の xyz には Cesium の係数
					plBatchCPU[o + 224] = meshLight.dir[0]; plBatchCPU[o + 225] = meshLight.dir[1]; plBatchCPU[o + 226] = meshLight.dir[2]; plBatchCPU[o + 227] = p.csLit === "off" ? 0 : p.csLit === "unlit" ? 2 : 1;   // csL.w：1＝csLit・2＝素の色（unlit）・0＝固定光（entity geometry）
					plBatchCPU[o + 228] = meshLight.color[0]; plBatchCPU[o + 229] = meshLight.color[1]; plBatchCPU[o + 230] = meshLight.color[2]; plBatchCPU[o + 231] = meshLight.invL00;
					plBatchCPU[o + 232] = meshLight.ibl[0]; plBatchCPU[o + 233] = meshLight.ibl[1]; plBatchCPU[o + 234] = envTex ? 1 : 0; plBatchCPU[o + 235] = envLod;   // csI.zw＝鏡面の環境の立方体図あり・その最大 mip
					const sh = p.sh ?? meshLight.sh;   // 模型ごとの環境（meshEnv）が勝つ
					for (let i = 0; i < 9; i++) { plBatchCPU[o + 24 + i * 4] = sh[i * 3]; plBatchCPU[o + 25 + i * 4] = sh[i * 3 + 1]; plBatchCPU[o + 26 + i * 4] = sh[i * 3 + 2]; }
				} else plBatchCPU[o + 227] = 0;
				if (p.csLit === "phong" || p.csLit === "phongc") plBatchCPU[o + 227] = p.csLit === "phongc" ? 4 : 3;   // 4＝閉じた外観の czm_phong（裏も描き、法線は反転しない＝Cesium の twoPasses）   // csL.w 3＝czm_phong（目の光・entity geometry）
				plBatchCPU[o + 244] = p.tint ? p.tint[4] : -1; if (p.tint) plBatchCPU.set(p.tint.subarray(0, 4), o + 240); plBatchCPU[o + 246] = p.paint ? p.paintB ?? 0 : -1;   // tintB.z＝塗る絵の混ぜ方（−1＝無し）   // tint/tintB＝Cesium の Model.color（−1＝無し）
				plBatchCPU[o + 247] = p.split ? Math.sign(p.split) * (1 + splitPos) : 0;   // tintB.w＝Cesium splitDirection
				plBatchCPU[o + 252] = pb?.clearcoat?.[0] ?? 0; plBatchCPU[o + 253] = pb?.clearcoat?.[1] ?? 0;   // cc.xy＝KHR_materials_clearcoat（float 252〜253）
				const ol = meshLight ? p.ol : null;   // cc.zw＝CESIUM_primitive_outline の色（z＝α・w＝rgb を 8 bit ずつ詰めた整数＝f32 で正確）
				drapeUniforms(plBatchCPU, o + 256, drapeOf(p)?.map ?? null, p.origin);   // dr0/dr1/dr2＝重ねる絵（float 256〜267）
				plBatchCPU[o + 254] = ol ? ol[3] : 0; plBatchCPU[o + 255] = ol ? Math.round(ol[0] * 255) * 65536 + Math.round(ol[1] * 255) * 256 + Math.round(ol[2] * 255) : 0;
				if (p.sil) { plBatchCPU[o + 245] = p.sil[4]; plBatchCPU.set(p.sil.subarray(0, 4), o + 248); }   // tintB.y＝輪郭線の太さ・sil＝色
				plBatchCPU[o + 236] = st.eye[0] - p.origin[0]; plBatchCPU[o + 237] = st.eye[1] - p.origin[1]; plBatchCPU[o + 238] = st.eye[2] - p.origin[2];   // eyeRel＝目 − 原点（double）＝toEye の錨（近接の裏面判定）
				plBatchCPU[o + 221] = p.textured || p.two ? 0 : cityLights; plBatchCPU[o + 222] = post?.grade ? 1 : 0;   // cs.y＝街明かりの強さ（素の建物メッシュだけ・橋梁 two は点けない）・cs.z＝窓の印を α に（夜の色 grade の間）
				if (clipOPt) { plBatchCPU[o + 60] = p.origin[0] - clipOPt[0]; plBatchCPU[o + 61] = p.origin[1] - clipOPt[1]; plBatchCPU[o + 62] = p.origin[2] - clipOPt[2]; }   // clipO＝バッチ原点 − main 原点（f64 で引く・断面の派生だけが読む）
				draws.push({ p, count, slot });
				// preOpaque＝不透明の段にも α 1 の画素だけ（深度を書く）＝同じ uniform の写しに alpha.x（捨てる閾）・alpha.y 0（不透明の出力）
				if (p.pre && p.textured && (draws.length < plCap || growPlBatch(draws.length + 1))) {
					const s2 = draws.length, o2 = s2 * (PL_BATCH_SLOT / 4);
					plBatchCPU.copyWithin(o2, o, o + PL_BATCH_SLOT / 4); plBatchCPU[o2 + 8] = PRE_OPAQUE_CUT; plBatchCPU[o2 + 9] = 0;
					draws.push({ p, count, slot: s2, pre: true }); meshStat.pre++;
				}
			}
			meshStat.drawn = draws.length - meshStat.pre;
			dbg.pl = draws.length;   // ?drawhud=1：メッシュの可視バッチ数（「建物は出ているのに紙が無い」の裏取り）
			if (draws.length) {
				device.queue.writeBuffer(plBatchBuf, 0, plBatchCPU.buffer, 0, draws.length * PL_BATCH_SLOT);
				// 描く順＝素の建物メッシュ → 模型（不透明/MASK）→ 模型（BLEND＝半透明・奥から手前＝バッチ重心とカメラの距離・深度書き込み無し）
				const ex = st.eye, d2 = (p: MeshBatch) => (p.origin[0] - ex[0]) ** 2 + (p.origin[1] - ex[1]) ** 2 + (p.origin[2] - ex[2]) ** 2;
				let csV: Float32Array | null = null;   // CustomShader の世界→目（EC）の回転＝フレームに 1 度
				if (customs.size) csFrame++;
				const meshPipe = PX.mesh;   // 影の間は派生の受け手（素の建物メッシュ＝group(3)・模型＝group(2) に PB と同居・#112 段 1）・断面の間は断面の派生（#111 段 0・group(3)）
				const TX = PX;   // 模型の受け手＝影＋面 → 面 → 影 → 素（#111 段 1〜2）
				const liteNow = meshLiteAt(mppx);   // 動いている間だけの軽量 index（meshcull.ts・render worker が shed と同時に切り替える）
				const cullPipe = MESH_CULL !== "none" ? PX.meshCull : null;   // ?meshcull＝巻き順を揃えた素の束は裏面をラスタライザで捨てる（橋梁 two・両面配信 noCull は従来の mesh）
				const litePipe = liteNow && MESH_LITE_FS > 0 && PX === P && cityLights <= 0 ? P.meshLite : null;   // ?meshlitefs（既定 1）＝間引きが点いている間は軽いピクセルシェーダ。影・断面の派生の間と、街明かり（夜の上映）が点いている間は従来＝滑走中に窓の灯りが消えない
				meshStat.fs = litePipe ? 1 : 0;
				const cullOf = (d: typeof draws[number]) => (!!cullPipe || !!litePipe) && d.p.wound && !d.p.textured && !d.p.two && !d.p.noCull;   // 巻き順を揃えた束（wound）だけ＝揃えていない束（古い焼き・ノブの食い違い）は従来の fs（2026-11-08 既定化で worker 側の既定が 0 のままだった反省）
				// 模型の素の束の速い道（MESH_TEX_FAST_WGSL）＝このフレームと束が「MESH_TEX_WGSL の余分な枝を一つも使わない」時だけ（絵は同じ・条件はシェーダの頭の注記）
				meshStat.fast = 0;
				let fastPipe: GPURenderPipeline | null = null, fastCullPipe: GPURenderPipeline | null = null;
				if (MESH_FAST && PX === P && !meshLight && !light && !(lights && lights.n > 0) && !FX.pbr && csFogD <= 0) {
					const cand = draws.filter(({ p, pre }) => !pre && p.plain && !p.blend && p.cut < 0 && (!!p.two || p.noCull) && !p.xf && !p.paint && !p.tint && !p.sil && !p.split && !p.custom && !drapeOf(p) && p.csLit !== "phong" && p.csLit !== "phongc" && frontAll(p, st.eye));
					if (cand.length && (fastPipe = fastPipeOf(P))) { for (const d of cand) d.fast = true; meshStat.fast = cand.length; }
					if (fastPipe && MESH_FAST_CULL !== "none" && cand.some(d => d.p.backCull)) fastCullPipe = fastPipeOf(P, "meshTexFastCull");
				}
				const plainDraws = draws.filter(d => !d.p.textured);
				if (MESH_SORT && plainDraws.length > 1) {   // ?meshsort=1＝手前→奥（片は束の origin を共有するので bbox の中心と目の経緯度の距離で）
					const er = Math.hypot(ex[0], ex[1], ex[2]) || 1, eLat = Math.asin(Math.max(-1, Math.min(1, ex[1] / er))) * 180 / Math.PI, eLon = Math.atan2(ex[2], ex[0]) * 180 / Math.PI, cosE = Math.cos(eLat * Math.PI / 180);
					const dE = (p: MeshBatch) => { const dx = ((p.bbox[0] + p.bbox[2]) / 2 - eLon) * cosE, dy = (p.bbox[1] + p.bbox[3]) / 2 - eLat; return dx * dx + dy * dy; };
					plainDraws.sort((x, y) => dE(x.p) - dE(y.p));
				}
				const lists: [GPURenderPipeline, typeof draws][] = [[meshPipe, plainDraws.filter(d => !cullOf(d))], [(litePipe || cullPipe)!, litePipe || cullPipe ? plainDraws.filter(cullOf) : []], [fastPipe!, fastPipe ? draws.filter(d => d.fast && !(fastCullPipe && d.p.backCull)) : []], [fastCullPipe!, fastCullPipe ? draws.filter(d => d.fast && d.p.backCull) : []], [TX.meshTex, draws.filter(d => d.p.textured && !d.fast && (d.pre || !blendOf(d.p)))], [TX.meshTexBlend, draws.filter(d => d.p.textured && !d.pre && blendOf(d.p)).sort((x, y) => d2(y.p) - d2(x.p))]].filter(l => !!l[0]) as [GPURenderPipeline, typeof draws][];   // null＝進行描き（?warmpipe=3）でコンパイル中＝その層は飛ばす
				const sils = draws.filter(d => d.p.textured && d.p.sil && !d.pre && !blendOf(d.p));   // 半透明の束は殻を出さない
				meshStat.sil = sils.length;
				if (sils.length) {   // 模型の輪郭線（Model.silhouette）＝模型より先に・深度を書かずに押し出した殻を塗る（模型が内側を塗り直す）。素の束縛（PB だけの group(2)）
					pass.setPipeline(P.meshSil); pass.setBindGroup(0, bg0.bld); pass.setBindGroup(1, paramBG[ROLE.mesh]);
					for (const { p, count, slot } of sils) {
						pass.setBindGroup(2, plBatchBG, [slot * PL_BATCH_SLOT]);
						pass.setVertexBuffer(0, p.vbo); pass.setVertexBuffer(1, p.nbo); pass.setVertexBuffer(2, p.uvbo); pass.setVertexBuffer(3, p.cbo); pass.setBindGroup(3, texBGOf(p));
						pass.setIndexBuffer(p.ibo, "uint32"); pass.drawIndexed(count);
					}
				}
				for (const [pipeline, list] of lists) {
					const tx = pipeline !== meshPipe && pipeline !== cullPipe && pipeline !== litePipe;
					if (!list.length) continue;
					pass.setPipeline(pipeline);
					pass.setBindGroup(0, bg0.bld);              // フレーム共通（mvp/eye/fog/elev）は建物と同一
					pass.setBindGroup(1, paramBG[ROLE.mesh]); // p0=liftBounds, p1=bldColor
					if (pipeline === fastPipe || pipeline === fastCullPipe) {   // 速い道＝pos・法線・頂点色だけ結ぶ（uv・テクスチャの group(3) 無し）
						for (const { p, count, slot } of list) {
							pass.setBindGroup(2, plBatchBG, [slot * PL_BATCH_SLOT]);
							pass.setVertexBuffer(0, p.vbo); pass.setVertexBuffer(1, p.nbo); pass.setVertexBuffer(2, p.cbo);
							pass.setIndexBuffer(p.ibo, "uint32"); pass.drawIndexed(count);
						}
						continue;
					}
					if (!tx && grp("buildings")) pass.setBindGroup(3, grp("buildings"));   // 素の建物メッシュ＝建物の対象（模型は group(2) に models の面）
					let cur = pipeline;
					for (const { p, count, slot } of list) {
						const cse = tx ? csOf(p) : null, csv = cse ? csVar(cse, p) : null, csp = csv ? csPipes(csv, S) : null;
						if (csp) {   // Cesium の CustomShader＝束ごとのパイプライン（影・断面の受け手は無し＝素の PB）
							const pl = pipeline === TX.meshTexBlend ? csp.bl : csp.op;
							if (cur !== pl) { pass.setPipeline(pl); cur = pl; }
							if (!csV) { const r = st.invMvp ? viewRays(st.mvp, st.invMvp) : null; csV = r ? csViewMat(r.F, r.X, r.Y) : Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1); }
							const c = csBind(p, p.custom!, cse!, csv!); csWrite(p, cse!, csV);
							if (!p.mcbo) { p.mcbo = device.createBuffer({ size: Math.max(16, p.vbo.size / 12 * 16), usage: GPUBufferUsage.VERTEX }); }   // positionMC の無い束（読み込み後に差した）＝0
							if (!p.uvmbo) { p.uvmbo = device.createBuffer({ size: Math.max(8, p.vbo.size / 12 * 8), usage: GPUBufferUsage.VERTEX }); }   // property texture の無い束＝0
							pass.setBindGroup(2, plBatchBG, [slot * PL_BATCH_SLOT]);
							pass.setVertexBuffer(0, p.vbo); pass.setVertexBuffer(1, p.nbo); pass.setVertexBuffer(2, p.uvbo); pass.setVertexBuffer(3, p.cbo); pass.setVertexBuffer(4, p.mcbo); pass.setVertexBuffer(5, p.uvmbo);
							pass.setBindGroup(3, c.bg);
							pass.setIndexBuffer(p.ibo, "uint32"); pass.drawIndexed(count);
							continue;
						}
						const nc = tx && C && p.noClip, pl = nc ? (pipeline === TX.meshTex ? (R ?? P).meshTex : (R ?? P).meshTexBlend) : pipeline;   // left out of the clip: the receiver without it
						if (!pl) continue;   // 進行描き（?warmpipe=3）＝コンパイル中
						if (cur !== pl) { pass.setPipeline(pl); cur = pl; }
						pass.setBindGroup(2, !tx ? plBatchBG : nc ? (R ? sh!.plShBG : plBatchBG) : CR ? CX!.plBG : C ? cl!.plBG : R ? sh!.plShBG : plBatchBG, [slot * PL_BATCH_SLOT]);   // dynamic offset＝このバッチの uniform（影・断面の間の模型は、その束縛と同居の group）
						pass.setVertexBuffer(0, p.vbo);
						pass.setVertexBuffer(1, p.nbo);
						if (tx) { pass.setVertexBuffer(2, p.uvbo); pass.setVertexBuffer(3, p.cbo); pass.setBindGroup(3, texBGOf(p)); }
						pass.setIndexBuffer(p.ibo, "uint32");
						if (!tx && liteNow && p.liteCounts && p.lodCounts) {   // 動いている間だけの軽量 index（?meshlitemove）＝段ごとの先頭（残す三角形）だけ描く（段 ≤ 6 回）
							const lc = p.lodCounts, lt = p.liteCounts, n = lc.length; let drawn = 0;
							for (let k = n - 1; k >= 0; k--) { const s0 = k === n - 1 ? 0 : lc[k + 1]; if (s0 >= count) break; if (lt[k] > 0) { pass.drawIndexed(lt[k], 1, s0); drawn += lt[k]; } }
							meshStat.tris -= (count - drawn) / 3;
						} else pass.drawIndexed(count);
					}
				}
			}
		}
		// 面の貼り付け（分類）＝描き終えた深度に柱を当てる（bit7＝建物・メッシュの画素を読むので建物の後・gl/renderer.ts と同じ所）
		if (classify.size) { classify.draw(pass, S, st.mvp, logCoef, st.eye, terrain && elev.has && elev.scale > 0 ? 1 - (terrainActive ? elevScaleEff / elev.scale : 0) : 0, true);   // 地面＝深度と単位球の近い方（gl/renderer.ts と同じ）   // 真俯瞰の平ら化に柱を合わせる（classify.ts flatOrigin）
			 pass.setStencilReference(0x80); }
		// 夜面（星空劇場と同じ z<4 ゲート・同じフェード）：現在時刻の太陽を平行光源に夜半球を夜紺で減光。
		// 基図の全レイヤの上に重ねる（この後の gint 海岸線パスは loadOp:load で夜面の上に描く＝GL と同順）。view.night＝false で描かない（GL と同じ）
		if (worldFade > 0 && view.night !== false) {
			pass.setPipeline(P.night);
			pass.setBindGroup(0, skyBG);
			pass.draw(3);
		}
		// 夜の色の間＝建物の画素（stencil bit7）以外の α を 1 に揃える＝窓の印だけが α<1 で残る（低地フェードの地形などが α<1 を書き、夕景で色の掛からない地面と倉庫が出た・Mac 実測 2026-10-24）
		if (post?.grade) { pass.setStencilReference(0x80); pass.setPipeline(P.alphaOne); pass.draw(3); }
		pass.end();
		// AO（#46 段 3）＝チルトした 3D の時だけ（真俯瞰は足元も谷も無い）。main の色へ乗算＝gint の線は暗くならない（この後に描く）。
		// 入口はフェード（チルト 0.02→0.10 rad で強さ 0→1）＝真俯瞰から傾けた瞬間に建物の周りの陰がポンと点かない
		const aoIn = Math.min(1, Math.max(0, ((cam.pitch || 0) - 0.02) / 0.08));
		if (FX.ao && !flat2d && aoIn > 0) {
			ao ??= createAoGPU(device, format, RZ);
			ao.encode(enc, { depthTex: t.depth, samples: S, W, H, colorView, mvp: st.mvp, invMvp: st.invMvp!, eye: st.eye, focal: st.focal, logCoef,
				strength: (view.aoStrength ?? 0.6) * aoIn * aoIn * (3 - 2 * aoIn), radiusK: view.aoRadius ?? 0.10, biasSin: view.aoBias ?? 0.15, phase: view.aoPhase ?? 0 });   // 調律ノブ（公開面には出さない）。半径＝視距離の 10%（20〜400m）・強さ 0.6（#63 本人裁定 2026-09-29＝0.5 は斑を抑える暫定で、斑は PR #61 で根治済み）・接平面の sin の下駄 0.15（地平線型・2026-09-26）。aoPhase＝模様の位相（t-ao の安定の検定）
		} else if (ao && !FX.ao) { ao.dispose(); ao = null; }   // 旗を落としたら資源を返す
		// 場面の効果（2026-11-01）＝setPostChain の contactShadow/heightFog/godRays/rain/toon の間だけ・真俯瞰では掛けない。接触影の強さだけ AO と同じ入口のフェード
		const fxNow = performance.now() / 1000, pole = lonlatTo3D(0, 90);
		// 静止の積み上げ（2026-11-01）＝歩き始めをずらす段（接触影・光芒・SSR）がある間・雨（筋が動く）でない間。同じカメラ・同じ的の絵だけを足す。
		// ACC_N 枚で止める（続きのフレームを頼まない）。止まった後に別の理由（タイルの到着など）で描き直したら 0 から積み直す
		const accOn = !flat2d && !(sceneOpt && sceneOpt.rain) && (!!(sceneOpt && (sceneOpt.contact || sceneOpt.rays)) || (!!ssrOpt && aoIn > 0));
		// set() があれば（場面が変わった）0 から。続きを頼むのは同じカメラで ACC_N×3 枚まで（毎フレーム set が来る使い方でも描き続けない）
		if (fogAnimating || fading) accSet = true;   // クロスフェード・霧の追従の間は積まない（動いている絵）
		if (accOn) { const key = `${W}x${H}x${S}|${Array.from(st.mvp, v => v.toPrecision(12)).join(",")}`; if (key !== accKey) { accKey = key; accK = 0; accBudget = ACC_N * 3; } else accK = accSet || accK >= ACC_N - 1 ? 0 : accK + 1; accBudget--; }
		else { accKey = ""; accK = 0; }
		accSet = false;
		accMore = accOn && accK < ACC_N - 1 && accBudget > 0;
		const fxFrameIn: SceneFxFrame | null = sceneOpt && !flat2d ? { depthTex: t.depth, samples: S, W, H, colorView, canvasTex: S > 1 ? null : ctx!.getCurrentTexture(), mvp: st.mvp, invMvp: st.invMvp!, eye: st.eye, logCoef,
			sun: [sunF[0], sunF[1], sunF[2]], dpr: cam.dpr || 1, pole, time: fxNow, opt: sceneOpt, fade: aoIn * aoIn * (3 - 2 * aoIn), phase: accK } : null;
		if (fxFrameIn) { sceneFx ??= createSceneFxGPU(device, format, RZ); sceneFx.pre(enc, fxFrameIn); }   // 接触影・雨の濡れ（SSR の前＝映る色も陰と濡れの付いた色）
		else if (sceneFx && !sceneOpt && !ssrOpt) { sceneFx.dispose(); sceneFx = null; }
		// SSR（画面空間の映り込み・2026-11-01）＝setPostChain の ssr の間だけ・傾けた 3D の時だけ（入口のフェードは AO と同じ）。AO の後＝陰の付いた色を映す・gint の線と注記の前
		if (ssrOpt && !flat2d && aoIn > 0) {
			ssr ??= createSsrGPU(device, format, bgl0, bgl1, RZ);
			ssr.encode(enc, { depthTex: t.depth, samples: S, W, H, colorView, canvasTex: S > 1 ? null : ctx!.getCurrentTexture(), mvp: st.mvp, invMvp: st.invMvp!, eye: st.eye, logCoef,
				bg0: bg0.main, bg1: paramBG[ROLE.contour], opt: ssrOpt, fade: aoIn * aoIn * (3 - 2 * aoIn), time: fxNow, pole, phase: accK });
		} else if (ssr && !ssrOpt) { ssr.dispose(); ssr = null; }
		if (fxFrameIn && sceneFx) sceneFx.post(enc, fxFrameIn);   // 高さ霧・雨の筋・光芒・イラスト風（映り込みの後＝霧は映り込みにも掛かる）
		if (accOn) { sceneFx ??= createSceneFxGPU(device, format, RZ); sceneFx.accumulate(enc, { samples: S, W, H, colorView, canvasTex: S > 1 ? null : ctx!.getCurrentTexture(), k: accK }); }   // 静止の積み上げ（gint の線と注記の前）
		lastStage = { depthTex: t.depth, samples: S, logCoef, dpr: cam.dpr || 1, frame: ++stageFrame, fovy: cam.fovy || 50 * Math.PI / 180 };   // 画面の段（Cesium の postProcessStages）が flush の後処理で使う尺
		lastDepth = dOut ? { tex: t.depth, samples: S, w: W, h: H, logCoef } : null;   // 深度の書き出し（#47）＝申し出中だけ・flush の後に詰める
		frame = { enc, colorView, depthView: t.depthView, w: W, h: H, samples: S };   // 1x＝colorView は canvas 直（gint も同じ的に load で重ねる）。samples＝gint がパイプラインセットを揃える（遷移時AA）
		FAR_PIVOT.on = view.gintFarPivot !== false;   // 塗り扇の遠方の要（画面カリング）の逃げ道（view.gintFarPivot=false＝?nofarpivot=1・比較用）
		// gint の深度統合コンテキスト（GL renderer の gintCtx と同意味論＝terrainDepth の間だけ非null）。
		// elevView は安定参照（rebuildBG0 で1回生成）＝gint 側の bind group キャッシュが毎フレーム破れない。
		gctx = terrainDepth ? {
			terrainDepth: true, logCoef, fogFar: fogFarCap,
			elevView: (elev.has && elevTexView) ? elevTexView : null, elevSampler,
			elevBounds: elev.bounds, elevScale: elevScaleEff, hasElev: elev.has, edgeFade: elev.edgeFade || 0,
			meshQ: qMesh, meshG: qG,   // 案A: gint も描画メッシュ面へ量子化
			noSub: view.gintSub === false,   // 地形適応細分の逃げ道（view.gintSub=false＝?nosub=1）
			subBudget: view.gintSubBudget! > 0 ? view.gintSubBudget! : 0, subMove: view.gintSubMove ?? 1,   // ?subbudget / ?submove（gint/drawdata.ts subPlan）
			subBudgetMove: view.gintSubBudgetMove! > 0 ? view.gintSubBudgetMove! : 0, moving: movingNow,   // ?subbudgetmove・レンダラの運動判定（draw(opts.moving)）を gint の細分へ
			facesInAtlas: gnd.fillsIn,       // gint の面は地面アトラス側（bakeFaces）＝画面では線・点だけ
		} : null;
		return fogAnimating || fading || treeFading || csPending > 0 || !!(sceneOpt && sceneOpt.rain && !flat2d);   // 雨＝筋と波紋が動く間は連続フレーム   // fading＝クロスフェード進行中も連続フレーム・csPending＝CustomShader のパイプラインを組み中（出来たら描き直す）
	}
	// フレーム確定：MSAA を canvas へ resolve して submit（gint パスが足された後＝地図と同フレーム同カメラの1枚）。
	// 1x（遷移フレーム／?msaa=0）は直描き済み＝resolve パス自体が不要（TQ 回収と submit だけ行う）。
	function flush() {
		if (!frame) return;
		if (frame.samples > 1) {
			const flushDesc: GPURenderPassDescriptor = {
				timestampWrites: passTS("map"),   // resolve の実費も map に計上
				colorAttachments: [{ view: frame.colorView, resolveTarget: ctx!.getCurrentTexture().createView(), loadOp: "load", storeOp: "discard" }],
			};
			let pass;
			try { pass = frame.enc.beginRenderPass(flushDesc); }
			catch (err) {
				if (!tq) throw err;
				tqOff(err);
				delete flushDesc.timestampWrites;
				pass = frame.enc.beginRenderPass(flushDesc);
			}
			pass.end();
		}
		// 後処理（PR-8）：描き終えた canvas（1x＝直描き／4x＝上の resolve 済み）を控えに写して bloom・vignette を掛けて戻す。注記・オーバーレイは別 canvas＝掛からない
		if (post) {
			try { postFx ??= createPostGPU(device, format, () => rOpts.requestDraw?.(), RZ); frame.enc = postFx.encode(frame.enc, ctx!.getCurrentTexture(), frame.w, frame.h, post, lastStage); }
			catch (e) { console.warn("[gpu] post-process failed (disabled):", (e as Error)?.message || e); post = null; postFx?.dispose(); postFx = null; }
		} else if (postFx) { postFx.dispose(); postFx = null; }
		let st = null;
		if (tq && tq.idx) {
			frame.enc.resolveQuerySet(tq.qs, 0, tq.idx, tq.resolve, 0);
			st = tq.staging.find(s => !s.busy) || null;   // 空きが無い＝そのフレームは計測を落とす（結果詰まりで本業を止めない）
			if (st) { st.busy = true; st.spans = tq.spans.slice(); st.n = tq.idx; frame.enc.copyBufferToBuffer(tq.resolve, 0, st.buf, 0, tq.idx * 8); }
		}
		device.queue.submit([...lineCs.finish(), frame.enc.finish()]);
		{ const t = performance.now(); gpuInFlight.push(t); const done = () => { const i = gpuInFlight.indexOf(t); if (i >= 0) gpuInFlight.splice(i, 1); }; device.queue.onSubmittedWorkDone().then(done, done); }
		frame = null;
		if (plRetired.length) { const r = plRetired.splice(0); device.queue.onSubmittedWorkDone().then(() => { for (const b of r) b.destroy(); }).catch(() => {}); }   // 広げる前の PB の受け皿
		if (retired.length) { const r = retired.splice(0); device.queue.onSubmittedWorkDone().then(() => { for (const t of r) t.destroy(); }).catch(() => {}); }   // 差し替えた標高アトラスはこのフレームが GPU で終わってから返す
		if (frame1Scoped === 1) { frame1Scoped = 2; device.popErrorScope().then(e => { if (e) gpuErr("初回フレーム検証", e.message); }).catch(() => {}); }
		// ⚠WebKit(Safari) の轍：submit と同一タスクで mapAsync を呼ぶと canvas present が黙って止まる
		//（例外・検証エラー・uncaptured 一切なし＝白画面。Playwright WebKit の二分探索で確定 2026-08-02：
		//  timestampWrites／resolveQuerySet／copyBufferToBuffer は全て無罪、同一タスクの mapAsync だけが毒）。
		// 別タスク（setTimeout 0）へ剥がすだけで全環境無害・TQ 全機能が生きる＝iOS Safari 白画面の根治。
		if (st) { setTimeout(() => {
			st.buf.mapAsync(GPUMapMode.READ).then(() => {
				const v = new BigUint64Array(st.buf.getMappedRange(0, st.n * 8));
				const sums: Record<string, number> = {};
				for (const sp of st.spans!) {
					const ms = Number(v[sp.i0 + 1] - v[sp.i0]) / 1e6;
					if (ms >= 0 && ms < 1e4) sums[sp.tag] = (sums[sp.tag] || 0) + ms;   // 負値/異常値は捨てる（GL の disjoint 相当）
				}
				st.buf.unmap(); st.busy = false;
				for (const tg in sums) tq!.ready.push({ tag: tg, ms: sums[tg] });
			}).catch(() => { st.busy = false; });
		}, 0); }
	}
	// シーンの深度の書き出し（#47）：depthOut(true)＝口 { begin(), end() → { bitmap()（遅延）, gpu: { device, texture }, w, h, logCoef }, abort() }／depthOut(false)＝畳む。
	// begin＝申し出の確認だけ（深度テクスチャは常に読める形）。end＝flush の後に 1 パスで詰めて ImageBitmap に。
	// ImageBitmap をオーバーレイの gl へ上げる所で GPU の完了を待つ＝1 フレーム 1 回の同期（申し出がある間だけの費用・GL2 の readPixels と同じ）
	let lastStage: StageFrameGPU | null = null, stageFrame = 0;   // 画面の段の尺（gpu/poststage.js）
	let dOut: DepthOutGPU | null = null, lastDepth: (DepthOutFrame & { logCoef: number }) | null = null, dOutFailed = false;
	let ao: AoGPU | null = null;   // AO（#46 段 3）＝fx.ao の間だけ
	let ssr: SsrGPU | null = null, ssrOpt: SsrOptions | null = null;
	let sceneFx: SceneFxGPU | null = null, sceneOpt: SceneFxOptions | null = null;
	const ACC_N = 8; let accK = 0, accKey = "", accMore = false, accSet = false, accBudget = 0, accRasterRev = -3;   // 静止の積み上げ（2026-11-01）＝枚数・今の番目・カメラと的の鍵・まだ続きを描くか   // 場面の効果（2026-11-01）＝set("sceneFx") の間だけ   // SSR（2026-11-01）＝set("ssr") の間だけ
	let groundLight: { dir: number[]; color: number[]; lambert: number[]; normal: string; fade: number[] | null; night: number[] | null } | null = null;   // 地面の照明（setGroundLighting・Cesium の globe.enableLighting）＝Frame.cg*／Globe.cg*
	// Cesium の CustomShader＝id → 登録。束は set("meshCustom", id, key) で指す（gl/renderer.ts と同じ口）
	const customs = new Map<string, CsEntryG>();
	let csFrame = 0, csPending = 0;   // czm_frameNumber・組み中のパイプラインの数
	const csOf = (p: MeshBatch): CsEntryG | null => p.textured && p.custom ? customs.get(p.custom) ?? null : null;
	const CS_BUFS: GPUVertexBufferLayout[] = [
		{ arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
		{ arrayStride: 4, attributes: [{ shaderLocation: 1, offset: 0, format: "snorm8x4" }] },
		{ arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
		{ arrayStride: 4, attributes: [{ shaderLocation: 3, offset: 0, format: "unorm8x4" }] },
		{ arrayStride: 16, attributes: [{ shaderLocation: 4, offset: 0, format: "float32x4" }] },   // a_mc＝positionMC＋地物番号
		{ arrayStride: 8, attributes: [{ shaderLocation: 5, offset: 0, format: "float32x2" }] },   // a_uvm＝property texture の texCoord
	];
	const csSamps = new Map<string, GPUSampler>();
	const csSampler = (nearest: boolean, repeat: boolean): GPUSampler => {   // TextureUniform の sampler（NEAREST／LINEAR・REPEAT／CLAMP）
		const k = `${+nearest}${+repeat}`; let x = csSamps.get(k);
		if (!x) { const fl: GPUFilterMode = nearest ? "nearest" : "linear", ad: GPUAddressMode = repeat ? "repeat" : "clamp-to-edge"; x = device.createSampler({ magFilter: fl, minFilter: fl, mipmapFilter: nearest ? "nearest" : "linear", addressModeU: ad, addressModeV: ad }); csSamps.set(k, x); }
		return x;
	};
	/** 束の property texture の形（sig）ごとの訳と束縛の形 */
	function csVar(e: CsEntryG, p: MeshBatch): CsVarG | null {
		const sig = p.meta?.sig ?? "";
		let v = e.vars.get(sig);
		if (v) return v.err ? null : v;
		v = { code: null, bgl: null, textures: [], nMeta: p.meta?.texs.length ?? 0, cuSize: 0, pipes: new Map(), err: false };
		e.vars.set(sig, v);
		try { const w = meshCustomWGSL(p.meta ? { ...e.spec, metadata: { ...e.spec.metadata, ...p.meta.props } } : e.spec); v.code = w.code; v.textures = w.textures; v.cuSize = Math.max(CS_CU_HEAD * 16 + 16, (w.cuSize + 15) & ~15); }
		catch (err) { v.err = true; console.warn("[customShader] cannot translate to WGSL = drawn without it:", (err as Error).message); return null; }
		const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, pair = (b: number): GPUBindGroupLayoutEntry[] => [{ binding: b, visibility: VF, sampler: { type: "filtering" } }, { binding: b + 1, visibility: VF, texture: { sampleType: "float" } }];
		v.bgl = device.createBindGroupLayout({ entries: [
			...[0, 1, 2, 3, 4, 5].map(b => b === 0 ? { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: "filtering" as const } } : { binding: b, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "float" as const } }),   // bglPlTex5 と同じ（模型の材質 5 枚）
			{ binding: 6, visibility: VF, buffer: { type: "uniform" as const } },   // CU
			PAINT_ENTRY,   // 塗る絵（MESH_TEX_WGSL の texP）
			...v.textures.flatMap((_, k) => pair(7 + k * 2)),   // 利用者のテクスチャ
			...Array.from({ length: v.nMeta }, (_, k) => pair(7 + v!.textures.length * 2 + k * 2)).flat(),   // property texture（csshader csWgsl と同じ並び）
		] });
		return v;
	}
	/** そのサンプル数のパイプライン（無ければ非同期で組み始めて null）。訳せない・組めない＝err＝素の模型 */
	function csPipes(v: CsVarG, sc: number): { op: GPURenderPipeline; bl: GPURenderPipeline } | null {
		if (v.err) return null;
		const got = v.pipes.get(sc);
		if (got) return got === "pending" ? null : got;
		let code = v.code!;
		if (rOpts.gndFast === false) code = gndMixSlow(code);
		if (RZ) code = rzWgsl(code, "meshTexCustom"); else if (fragDepthOn) code = fragDepthWgsl(code, "meshTex");   // 模型と同じ深度の書き方（対数深度を FS で）
		device.pushErrorScope("validation");   // 訳した WGSL の誤り＝描き手の誤りに数えない（素の模型で描く）
		const mod = device.createShaderModule({ code });
		const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bgl1, bglPlBatch, v.bgl!] });
		const mk = (ds: GPUDepthStencilState) => device.createRenderPipelineAsync({ layout, vertex: { module: mod, entryPoint: "vs", buffers: CS_BUFS }, fragment: { module: mod, entryPoint: "fs", targets: [target] }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil: ds, multisample: { count: sc } });
		v.pipes.set(sc, "pending"); csPending++;
		const pr = Promise.all([mk(dsWriteBld), mk(dsWriteBldNoZ)]);
		device.popErrorScope().then(er => { if (er) console.warn("[customShader] WGSL:", er.message.split("\n")[0]); }).catch(() => {});
		pr.then(([op, bl]) => { csPending--; v.pipes.set(sc, { op, bl }); })
			.catch(async err => { csPending--; const info = await mod.getCompilationInfo().catch(() => null); const m = info?.messages.find(x => x.type === "error"); v.err = true; console.warn("[customShader] WGSL pipeline failed = drawn without it:", m ? `${m.lineNum}:${m.linePos} ${m.message}` : (err as Error).message); });
		return null;
	}
	function csBind(p: MeshBatch, id: string, e: CsEntryG, v: CsVarG): NonNullable<MeshBatch["cs"]> {   // その束の CU と group(3)（材質 5 枚＋CU＋利用者のテクスチャ＋property texture）
		if (p.cs && p.cs.id === id && p.cs.rev === e.rev && p.cs.bgl === v.bgl && p.cs.paint === (p.paint ?? null) && p.cs.drape === (drapeOf(p)?.t ?? null)) return p.cs;
		p.cs?.cub.destroy();
		const cub = device.createBuffer({ size: v.cuSize, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
		const m0 = 7 + v.textures.length * 2, nearClamp = csSampler(true, false);
		const bg = device.createBindGroup({ layout: v.bgl!, entries: [{ binding: 0, resource: texSampler }, ...(p.texs || [null, null, null, null, null]).map((t, i) => ({ binding: i + 1, resource: (t || TEX_DEF[i]).view })),
			{ binding: 6, resource: { buffer: cub } }, { binding: PAINT_BINDING, resource: (p.paint || drapeOf(p)?.t || mrTex1).view },
			...v.textures.flatMap((n, k) => { const x = e.tex.get(n); return [{ binding: 7 + k * 2, resource: x ? x.samp : csSampler(false, true) }, { binding: 8 + k * 2, resource: (x ? x.t : mrTex1).view }]; }),
			...Array.from({ length: v.nMeta }, (_, k) => [{ binding: m0 + k * 2, resource: nearClamp }, { binding: m0 + 1 + k * 2, resource: (p.meta?.texs[k] ?? mrTex1).view }]).flat()] });
		return p.cs = { id, rev: e.rev, bgl: v.bgl!, cub, bg, cpu: new ArrayBuffer(v.cuSize), paint: p.paint ?? null, drape: drapeOf(p)?.t ?? null };
	}
	function csWrite(p: MeshBatch, e: CsEntryG, V: Float32Array): void {   // 毎フレームの CU：J・V（mat3x3f＝列 16 B）・misc（frame, 0, UNLIT, TRANSLUCENT）・利用者の値
		const c = p.cs!, f = new Float32Array(c.cpu), J = p.mcJ ?? Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
		csPackUniforms(e.spec, e.spec.values || {}, c.cpu);
		for (let k = 0; k < 3; k++) for (let r = 0; r < 3; r++) { f[k * 4 + r] = J[k * 3 + r]; f[12 + k * 4 + r] = V[k * 3 + r]; }
		f[24] = csFrame; f[25] = 0; f[26] = e.spec.lighting === "UNLIT" ? 1 : e.spec.lighting === "PBR" ? -1 : 0;   // −1＝PBR を明示（unlit の材質でも照らす） f[27] = e.spec.translucency === "TRANSLUCENT" ? 1 : 0;
		device.queue.writeBuffer(c.cub, 0, c.cpu);
	}
	function setCustomShader(id: string, spec: CsEntryG["spec"] | null): void {
		const old = customs.get(id);
		if (!spec) { if (old) { for (const x of old.tex.values()) x.t.tex.destroy(); customs.delete(id); } return; }
		const same = old && old.spec.vs === spec.vs && old.spec.fs === spec.fs && JSON.stringify(old.spec.uniforms) === JSON.stringify(spec.uniforms) && JSON.stringify(old.spec.metadata) === JSON.stringify(spec.metadata);
		if (old && same) { old.spec = spec; return; }   // 値（setUniform）・照明・半透明だけ＝組み直さない
		customs.set(id, { spec, tex: old ? old.tex : new Map(), rev: (old?.rev ?? 0) + 1, vars: new Map() });
	}
	function setCustomShaderTex(id: string, t: CsTexInG | null): void {
		const e = customs.get(id);
		if (!e || !t?.name || !t.tex) return;
		const m = meshTexture(t.tex, false); if (!m) return;
		e.tex.get(t.name)?.t.tex.destroy();
		e.tex.set(t.name, { t: m, samp: csSampler(!!t.nearest, t.repeat !== false) }); e.rev++;
	}
	const blendOf = (p: MeshBatch): number => p.blend ? 1 : p.tint && p.tint[3] < 1 ? 2 : csOf(p)?.spec.translucency === "TRANSLUCENT" ? 2 : 0;   // CustomShader の TRANSLUCENT＝半透明の束として奥から描く   // 2＝Model.color の α だけで半透明（OPAQUE の材質＝テクスチャの α は無視）
	let splitPos = 0.5;   // scene.splitPosition (set "splitPos") for the meshes with a split side
	let meshLight: { dir: number[]; color: number[]; sh: Float32Array; ibl: number[]; invL00: number } | null = null;   // Cesium の模型の照明（setMeshLighting）＝PB の csL/csC/csI と sh[9]
	let light: { dir: number[]; color?: number[] | null; intensity?: number } | null = null;    // style の light（B3）＝{ dir:[東,北,上], color:[r,g,b], intensity }｜null（従来の固定光）
	let lights: { n: number; data: Float32Array } | null = null;   // 局所の光源（第 3 波 W2）＝{ n, data: Float32Array(8×16) }｜null（light.js localLightsPayload）＝PB の ln/lt に写す
	let cityLights = 0;   // 夜の街明かりの強さ（set("cityLights")）
	let post: PostFrameOptions | null = null, postFx: PostGPU | null = null;   // 後処理（PR-8）＝set("post") の間だけ資源を持つ
	function depthOut(on: unknown): { begin(): boolean; abort(): void; end(): { bitmap: () => ImageBitmap; gpu: { device: GPUDevice; texture: GPUTexture }; w: number; h: number; logCoef: number; globe: DepthGlobe | null } | null } | null {
		if (!on || dOutFailed) { if (dOut) { dOut.dispose(); dOut = null; } lastDepth = null; return null; }
		if (!dOut) {
			try { dOut = createDepthOutGPU(device, RZ); }
			catch (e) { dOutFailed = true; console.warn("[gpu] depthOut unavailable:", (e as Error)?.message || e); return null; }
		}
		return {
			begin: () => { if (dOutFailed || !dOut) throw new Error("depthOut disabled"); return true; },   // 落ちた後の口＝投げる（renderworker が畳む）
			abort: () => {},
			end: () => {
				const d = lastDepth; lastDepth = null;
				if (!d || !dOut) return null;
				try { const r = dOut.encode(d), g = lastSt ? sphereRayUniforms(lastSt) : null; return { bitmap: r.bitmap, gpu: { device, texture: r.texture }, w: d.w, h: d.h, logCoef: d.logCoef, globe: g ? { F: g.F, X: g.X, Y: g.Y, E: g.E, c: g.c } : null }; }   // globe＝海面の球の光線（depthout.ts sceneGlobeW）   // bitmap は WebGL のオーバーレイが求めた時だけ（遅延）
				catch (e) { dOutFailed = true; console.warn("[gpu] depthOut failed (disabled):", (e as Error)?.message || e); depthOut(false); return null; }
			},
		};
	}
	// 回収済み GPU 時間の引き取り口（renderworker の tqPoll から）。未対応=null＝呼び出し側が壁時計へフォールバック
	function tqTake() {
		if (!tq) return null;
		if (!tq.ready.length) return [];
		const r = tq.ready; tq.ready = [];
		return r;
	}
	// snapshot 基図読み出し（shot/print）：flush 直後（同一タスク・present 前）に current texture を
	// copyTextureToBuffer→mapAsync で読む。GL の readPixels 相当だが top-down（flip 不要）＋Mac は BGRA＝RGBA へ swizzle。
	// 戻り＝{ base: ArrayBuffer(RGBA・行パディング除去済), w, h }。呼び出し側（renderworker）は draw→gint.draw→flush の直後に await。
	async function readback() {
		const W = canvas.width, H = canvas.height;
		if (!W || !H) return null;
		const bpr = Math.ceil(W * 4 / 256) * 256;
		const buf = device.createBuffer({ size: bpr * H, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
		const enc = device.createCommandEncoder();
		enc.copyTextureToBuffer({ texture: ctx!.getCurrentTexture() }, { buffer: buf, bytesPerRow: bpr, rowsPerImage: H }, { width: W, height: H });
		device.queue.submit([enc.finish()]);
		await new Promise(r => setTimeout(r, 0));   // WebKit 轍の予防：submit と同一タスクの mapAsync は present を止める（TQ で実証）
		await buf.mapAsync(GPUMapMode.READ);
		const src = new Uint8Array(buf.getMappedRange());
		const out = new Uint8Array(W * H * 4);
		for (let y = 0; y < H; y++) {
			const so = y * bpr, do2 = y * W * 4;
			if (isBGRA) for (let x = 0; x < W; x++) { const s = so + x * 4, d = do2 + x * 4; out[d] = src[s + 2]; out[d + 1] = src[s + 1]; out[d + 2] = src[s]; out[d + 3] = src[s + 3]; }
			else out.set(src.subarray(so, so + W * 4), do2);
		}
		buf.unmap(); buf.destroy();
		return { base: out.buffer, w: W, h: H };
	}

	// 未搭載の set は静かに握り潰す（初回だけ告知）＝app の呼び出しを壊さない。md 系＝classic merge 固定ゆえ無縁
	const IGNORE = new Set(["mdGrow", "mdUp", "mdScene"]);
	const ignored = new Set<string>();
	function set(cmd: string, data?: unknown, prop?: unknown) {
		accSet = true;   // 静止の積み上げ＝場面が変わった＝次のフレームは 0 から
		switch (cmd) {
			case "overlay":   setOverlay(data as OverlayScene | null, prop as number[] | null); break;    // prop=fillColor（任意）
			case "overlayHi": setOverlayHi(data as OverlayScene | null, prop as OverlayFill); break;
			case "overlayHover": setOverlayHover(data as OverlayScene | null); break;
			case "rail":      setRail(data as (OverlayScene | null)[] | null); break;               // data=[シーン…] 交通の常駐オーバーレイ群
			case "wdepr":     setWdepr(data as OverlayScene | null); break;             // 海面下の陸地（?world=1）＝タイル前に描く塗り専用シーン（色は cover が画素単位で計算）
			case "lakes":     setLakes(data as OverlayScene | null); break;             // 湖（NE lakes・?world=1）＝wdepr 直後に描く塗り専用シーン（色は worldPal.sea 平色）
			case "gintBld":   setGintBld(data as GintBldData | null); break;           // data={origin,lines,points,color}／null=解放
			case "view":    view = { ...view, ...(data as Partial<RenderView>) }; break;
			case "patImage": setPatImage(data as Parameters<typeof setPatImage>[0]); break;   // fill-pattern の画像（S-P1-4/5・render worker が記号帳の写しを回す）
			case "sky":     sky = data && Array.isArray((data as SkyStyle).sky) ? data as SkyStyle : null; break;   // style の sky（B4）＝WebGPU は霧の色・濃さだけ写す（空の絵は従来のリム光・#46 の散乱のまま＝簡易の空は GL2 だけ）
			case "lights":  lights = data && (data as NonNullable<typeof lights>).n > 0 && (data as NonNullable<typeof lights>).data ? data as NonNullable<typeof lights> : null; break;   // 局所の光源（W2）＝メッシュの陰影に足す
			case "groundLight": groundLight = data && Array.isArray((data as NonNullable<typeof groundLight>).dir) ? data as NonNullable<typeof groundLight> : null; break;   // 地面の照明（@ortho-earth/cesium の setGroundLighting）
			case "groundMaterial": setGroundMat(data as typeof groundMat); break;   // 地面の材質（@ortho-earth/cesium の globe.material → setGroundMaterial）
			case "meshSpecEnv": {   // Cesium の ImageBasedLighting.specularEnvironmentMaps（KTX2 の前処理済み立方体図）＝levels[mip] に 6 面（+X −X +Y −Y +Z −Z）の RGBA16F
				const e = data as { size: number; levels: Uint16Array[] } | null;
				envTex?.destroy(); envTex = null; envView = dummyCubeView; envLod = 0;
				if (e && e.size > 0 && e.levels?.length) {
					envTex = device.createTexture({ size: [e.size, e.size, 6], mipLevelCount: e.levels.length, format: "rgba16float", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
					e.levels.forEach((lv, m) => { const w = Math.max(1, e.size >> m); device.queue.writeTexture({ texture: envTex!, mipLevel: m }, lv, { bytesPerRow: w * 8, rowsPerImage: w }, [w, w, 6]); });
					envView = envTex.createView({ dimension: "cube" }); envLod = e.levels.length - 1;
				}
				rebuildBG0();   // group(0) が立方体図を掴み直す（影の bg0 は shadowBG0 が envView の替わりを見て作り直す）
				break;
			}
			case "meshLight": meshLight = data && Array.isArray((data as NonNullable<typeof meshLight>).dir) && (data as NonNullable<typeof meshLight>).sh ? data as NonNullable<typeof meshLight> : null; break;   // Cesium の模型の照明（@ortho-earth/cesium の setMeshLighting）
			case "light":   light = data && Array.isArray((data as NonNullable<typeof light>).dir) ? data as NonNullable<typeof light> : null; break;   // style の light（B3・MapLibre の setLight）＝メッシュの陰影（PB の sl0/sl1・gl は u_light*）。fx.pbr の経路は太陽＋環境光のまま（#46 段 2）
			case "sea":     sea = { ...sea, ...(data as Partial<typeof sea>) }; break;
			case "overFills": { const lis = ((data as { lis?: number[] } | null)?.lis ?? []).filter(Number.isInteger); overFills = new Set(lis); overFillsKey = lis.join(","); break; }   // 重ねる絵の後に描く塗り（上の overFills）
			case "shadow":  shadow = { ...shadow, ...(data as Partial<typeof shadow>) }; if (!shadow.on) shadowFree(); break;   // 建物の影（{on, time?, darkness?}）＝消灯で資源を返す
			case "clip":    clip = normClip(data as Parameters<typeof normClip>[0]); if (!clip) clipFree(); break;   // 断面（#111）＝群か群の配列（{vertical, horizontal, box, planes, param, targets, cap, edge}・clip.js normClip）＝消して資源を返す
			case "post":    post = (data as PostFrameOptions | null) || null; break;
			case "cityLights": cityLights = Math.max(0, Math.min(1, +(data as number) || 0)); break;   // 夜の街明かり（2026-10-24）＝素の建物メッシュの壁に窓（強さ 0..1 × 夜の度合い・MESH_WGSL cityWin）   // 後処理 bloom・vignette（PR-8）・fxaa/tonemap/lut（W1・normPost 済みの形）＝flush の終端で掛ける
			case "ssr":     ssrOpt = data ? { ...(data as SsrOptions) } : null; break;
			case "sceneFx": { const o = data as SceneFxOptions | null; sceneOpt = o && (o.contact || o.fog || o.rays || o.rain || o.toon) ? { contact: o.contact ?? null, fog: o.fog ?? null, rays: o.rays ?? null, rain: o.rain ?? null, toon: o.toon ?? null } : null; break; }   // 場面の効果（setPostChain の contactShadow/heightFog/godRays/rain/toon・正規化済み）   // SSR（setPostChain の ssr・正規化済み）＝null で外す（資源は次のフレームで返す）
			case "fx":      Object.assign(FX, data || {}); break;   // 描画の質の旗の実行時切替（#46）＝{atmosphere?, pbr?, ao?}（検定と A/B・起動時の値は rOpts.fx）
			case "text": textMid = (data as typeof textMid) || null; break;   // 注記の字の GPU（T-P2）＝null で外す
			case "bldFill": bldFill = { ...bldFill, ...(data as Partial<typeof bldFill>) }; break;
			case "userAnchor": userAnchor = { ranges: Array.isArray((data as { ranges?: number[][] } | null)?.ranges) ? (data as { ranges: number[][] }).ranges : [], rev: userAnchor.rev + 1 }; break;   // 基図の層の間への差し込み（#123）
			case "scene":   setScene(data as SceneData, prop as string | undefined); break;
			case "mdGrow":  if (md) mdGrow((data as { pool: string; units: number }).pool, (data as { pool: string; units: number }).units); break;   // multi_draw: プール成長（GPU 内コピー）
			case "mdUp":    if (md) mdUpload(data as MDUpload); break;                 // multi_draw: タイルブロック転送
			case "mdScene": if (md) mdScene(data as MDSceneMsg); break;               // multi_draw: draw list 差し替え（転送は origins だけ）
			case "hpxHypso": setHpxHypso(data as Parameters<typeof setHpxHypso>[0]); break;   // EqualTiles の段彩の絵（世界帯の球の床・null＝外す）
			case "groundTile": setGroundTile(data as Parameters<typeof setGroundTile>[0]); break;   // タイル単位の地面の 1 枚（patch＝null で捨てる）
			case "groundRelief": setGroundRelief(data as GroundReliefLayer[] | null); break;   // 地面の色の絵に GPU で焼く陰影・段彩（2026-12-18）
			case "groundShow": setGroundShow(data as Parameters<typeof setGroundShow>[0]); break;   // 出す集合（null＝やめる）
			case "elevAtlas": setElevationAtlas(data as ElevAtlasMeta, prop as number); break;
			case "elevCell": setElevationCell((prop as CellProp).cx, (prop as CellProp).cy, data as Float32Array | ElevCellSrc, (prop as CellProp).cellRes); break;
			case "elevAtlasStage": setElevationAtlasStage(data as ElevAtlasMeta, prop as number); break;
			case "elevCellStage": setElevationCellStage((prop as CellProp).cx, (prop as CellProp).cy, data as Float32Array | ElevCellSrc, (prop as CellProp).cellRes); break;
			case "elevAtlasCommit": commitElevationStage(); break;
			case "terrainExag": setTerrainExag(data as number); break;   // 地形の誇張（既定 1）＝今のアトラスにも掛け直す
			case "elevAtlasFar": setElevationAtlasFar(data as ElevAtlasMeta); break;
			case "elevCellFar": setElevationCellFar((prop as CellProp).cx, (prop as CellProp).cy, data as Float32Array | ElevCellSrc, (prop as CellProp).cellRes); break;
			case "elevFarMax": far.maxElev = +(data as number) || 0; break;   // 遠景層の最大標高（地平線窓）
			case "elevAtlasFarOff": clearElevationFar(); break;
			case "elevAtlasNear": setElevationAtlasNear(data as ElevAtlasMeta); break;   // 近景層（1 セル・順 1a）
			case "elevCellNear": setElevationCellNear((prop as CellProp).cx, (prop as CellProp).cy, data as Float32Array | ElevCellSrc, (prop as CellProp).cellRes); break;
			case "elevAtlasNearOff": clearElevationNear(); break;
			case "elevFineOn": setFineOn(data as { originLng: number; originLat: number; span: number; edgeFade?: number }); break;   // 足元層（fine）
			case "elevFineOff": setFineOff(); break;
			case "terrLod": TERR_LOD = data !== false; break;   // 地形チャンク刈りの実行時切替（P4 step B・門 t-terrcull の A/B）
			case "meshSet": setMeshSet(prop as string, data as MeshSetData | null); break;   // prop=キー(区名#i)、data={pos,nrm,idx,...}／null=区解放
			case "meshPaint": {   // 画素ごとの地物の番号から塗った絵＝{ w, h, rgba（α 0＝元の色）, blend }｜null（tiles3d の paintTexel）
				const p = meshes.get(prop as string), d = data as { w: number; h: number; rgba: Uint8Array; blend: number } | null;
				if (!p?.textured || !p.texs) break;
				p.paint?.tex.destroy(); p.paint = null;
				if (d && d.w > 0 && d.h > 0 && d.rgba?.length >= d.w * d.h * 4) {
					const tex = device.createTexture({ size: [d.w, d.h], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
					device.queue.writeTexture({ texture: tex }, d.rgba, { bytesPerRow: d.w * 4, rowsPerImage: d.h }, [d.w, d.h]);
					p.paint = { tex, view: tex.createView() }; p.paintB = d.blend;
				}
				p.texBG = meshTexBG(p.texs, p.paint, drapeOf(p)?.t ?? null); p.texBGDrape = drapeOf(p)?.t ?? null;   // 利用者のシェーダの group(3) は csBind が p.paint の替わりを見て作り直す
				break;
			}
			case "meshCol": { const p = meshes.get(prop as string); if (p?.cbo && (data as Uint8Array | null)?.length && (data as Uint8Array).byteLength <= p.cbo.size) { device.queue.writeBuffer(p.cbo, 0, (data as Uint8Array).buffer, (data as Uint8Array).byteOffset, (data as Uint8Array).byteLength); if (MESH_FAST) p.flat = (data as Uint8Array).byteLength === p.cbo.size ? flatColOf(data as Uint8Array, p.colSrgb) : null; } break; }   // 頂点色だけ書き換える（feature state の色・W7）
			case "meshPos": {   // skin の頂点の焼き直し（2026-10-28）＝pos（原点相対・Float32・3n）と法線（Int8・4n）を同じ頂点数のまま書き換える（大きさが違えば捨てる）。影の深度も描き直す
				const p = meshes.get(prop as string), d = data as { pos?: Float32Array; nrm?: Int8Array } | null;
				if (!p || (!d?.pos?.length && !d?.nrm?.length) || (d.pos?.length && ((d.pos.byteLength + 3) & ~3) !== p.vbo.size)) break;   // nrm alone: a line batch's widths (the style's lineWidth)
				if (d.pos?.length) device.queue.writeBuffer(p.vbo, 0, d.pos.buffer, d.pos.byteOffset, d.pos.byteLength);
				if (d.nrm?.length && ((d.nrm.byteLength + 3) & ~3) === p.nbo.size) { device.queue.writeBuffer(p.nbo, 0, d.nrm.buffer, d.nrm.byteOffset, d.nrm.byteLength); if (p.plain) p.plain = noRibbon(d.nrm); }
				castRev++;
				break;
			}
			case "classify": classify.set(prop as string, data as Parameters<typeof classify.set>[1]); break;   // 面の貼り付け（分類・2026-10-25）＝柱一式（null＝外す）
			case "classifyStyle": classify.style(prop as string, data as Parameters<typeof classify.style>[1]); break;
			case "meshCut": { const p = meshes.get(prop as string); if (p && p.textured && !p.blend && typeof data === "number") p.cut = data; break; }   // 不透明の束を MASK に（feature state の show:false＝α 0 の地物を抜く・読み直さない）
			case "meshSil": { const p = meshes.get(prop as string); if (p) p.sil = data && (data as ArrayLike<number>).length >= 5 && (data as ArrayLike<number>)[4] > 0 ? Float32Array.from(data as ArrayLike<number>) : null; break; }   // Cesium の Model.silhouette＝[r,g,b,a, size px]｜null
			case "meshEnv": { const p = meshes.get(prop as string); if (p) p.sh = data && (data as ArrayLike<number>).length >= 27 ? Float32Array.from(data as ArrayLike<number>) : null; break; }   // その模型の環境光（Cesium の模型ごとの DynamicEnvironmentMapManager）＝SH9（27 値）｜null
			case "meshOutline": { const p = meshes.get(prop as string); if (p) p.ol = data && (data as ArrayLike<number>).length >= 4 ? Float32Array.from(data as ArrayLike<number>) : null; break; }   // CESIUM_primitive_outline colour rgba | null (tileset.showOutline / outlineColor)
			case "customShader": setCustomShader(String(prop), data as CsEntryG["spec"] | null); break;   // Cesium の CustomShader＝{vs, fs, uniforms, values, lighting, translucency}｜null（id＝prop）
			case "customShaderTex": setCustomShaderTex(String(prop), data as CsTexInG | null); break;   // TextureUniform＝{name, tex:{bitmap}|{rgba,w,h}, nearest, repeat}
			case "meshCustom": { const p = meshes.get(prop as string); if (p) p.custom = data != null && data !== "" ? String(data) : null; break; }
			case "meshNoClip": { const p = meshes.get(prop as string); if (p) p.noClip = !!data; break; }
			case "meshImagery": { const p = meshes.get(prop as string); if (p) p.imagery = data != null && data !== "" ? String(data) : null; break; }   // the batch reads the drape picture of that id
			case "meshDrape": {   // { bitmap | rgba,w,h, west, south, east, north (deg; the picture is Web Mercator) } | null, id = prop
				const id = String(prop), d = data as DrapeIn | null, old = drapes.get(id);
				drapes.delete(id);
				if (old) queueMicrotask(() => old.t.tex.destroy());   // after this frame's bind groups let go (they are made again from drapes)
				const m = d ? drapeMap(d) : null, w = d ? (d.bitmap ? d.bitmap.width : d.w ?? 0) : 0, h = d ? (d.bitmap ? d.bitmap.height : d.h ?? 0) : 0;
				if (d && m && w > 0 && h > 0) {
					const tex = device.createTexture({ size: [w, h], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT });
					if (d.bitmap) device.queue.copyExternalImageToTexture({ source: d.bitmap }, { texture: tex }, [w, h]);
					else if (d.rgba) device.queue.writeTexture({ texture: tex }, d.rgba, { bytesPerRow: w * 4, rowsPerImage: h }, [w, h]);
					drapes.set(id, { t: { tex, view: tex.createView() }, map: m });
				}
				d?.bitmap?.close?.();
				break;
			}   // left out of set("clip") (Cesium clippingPolygons of another tileset)
			case "meshSplit": { const p = meshes.get(prop as string); if (p) p.split = typeof data === "number" ? data : 0; break; }   // Cesium splitDirection: -1 left / +1 right of splitPos / 0 both
			case "splitPos": { splitPos = typeof data === "number" ? Math.max(0, Math.min(1, data)) : 0.5; break; }   // scene.splitPosition (fraction of the width)   // 束に差し込むシェーダの id｜null
			case "meshTint": { const p = meshes.get(prop as string); if (p) p.tint = data && (data as ArrayLike<number>).length >= 5 ? Float32Array.from(data as ArrayLike<number>) : null; break; }   // Cesium の Model.color＝[r,g,b,a, blend]（blend＝0 HIGHLIGHT／1 REPLACE／間＝MIX の量）｜null
			case "meshXf": { const p = meshes.get(prop as string); if (p) { p.xf = data && (data as ArrayLike<number>).length >= 12 ? data as ArrayLike<number> : null; castRev++; } break; }   // バッチの剛体変換（W4）＝Float32Array(12)（L 9＋xt 3）｜null
			case "meshVis":  setMeshVis(prop as string, data); break;    // prop=区名、data=真偽（GPU常駐のまま表示切替）
			case "stars":       stars = setStarBuf(stars, data as ArrayLike<number> | null, 8); break;         // data=Float32Array [cel.xyz,rgba,size]×n
			case "planets":     planets = setStarBuf(planets, data as ArrayLike<number> | null, 8); break;     // 惑星（starsと同8fレイアウト・アプリが実位置更新）
			case "constellations": constel = setStarBuf(constel, data as ArrayLike<number> | null, 3); break;  // [cel.xyz]×2n（LINES端点列）表示は view.showConst
			case "ecliptic":    ecliptic = setStarBuf(ecliptic, data as ArrayLike<number> | null, 3); break;   // 黄道の大円
			case "celequator":  celeq = setStarBuf(celeq, data as ArrayLike<number> | null, 3); break;         // 天の赤道の大円
			case "cogSplit":    setCogSplit(data as number | null); break;                                // 見比べの境の経度（null＝境なし）
			case "cogTex":      setCogTex(data as CogTexData | null); break;                             // data={rgba,w,h,bboxLL}|null ユーザ COG（等経緯度整列 RGBA）
			case "pzOver":    pzOver = new Map(data as [number, PaintZoom][] | null ?? []); break;   // setPaintProperty の速い道（build.ts paintFast）＝基図の層の添字 → 差し替えの式（全部を置き換える）
			case "ptOver":    ptRev++; ptStore.setOver(data as [string, PtLayer][] | null); break;   // setPaintProperty の (b) 類（painttable.ts の paintTableFast）＝層 id → 後の式（全部を置き換える）
			case "ptFsLayers": ptRev++; ptStore.setFsLayers(data as [string, string, PtLayer][] | null); break;   // feature-state を読む基図の層（段 3）＝層 id・source-layer・式
			case "ptFs":      ptRev++; ptStore.setFs(data as [string | null, string | null, Record<string, unknown> | null][]); break;   // 基図の source の setFeatureState／removeFeatureState（段 3）
			default:
				if (IGNORE.has(cmd)) { if (!ignored.has(cmd)) { ignored.add(cmd); console.log(`[gpu] set("${cmd}") not implemented = ignored (next phase of WebGPU port)`); } }
				else console.warn("[gpu] renderer.set: unknown cmd", cmd);
		}
	}
	function dispose() {
		lineCs.dispose();
		classify.dispose();
		frame = null; gctx = null;
		shadowFree(); clipFree();
		disposeSlot("base"); disposeSlot("main"); disposeSlot("user");
		frameBuf.destroy(); paramBuf.destroy(); globeBuf.destroy(); cornerBuf.destroy();
		plBatchBuf.destroy(); maskParamBuf.destroy(); for (const e of footBGs.values()) e.buf.destroy(); footBGs.clear(); rasBuf.destroy(); atlBuf.destroy(); gndPBuf.destroy(); rasterFlushFree(); for (let i = 0; i < 4; i++) { gndFree1(gnd.w[i]); gnd.w[i] = null; } gnd.n = 0;
		skyBuf.destroy(); skyLineBuf.destroy();
		ovFrameBuf.destroy(); ovParamBuf.destroy(); emptyMaskParamBuf.destroy();
		disposeOverlay(overlay); disposeOverlay(overlayHi); disposeOverlay(overlayHover); disposeOverlay(wdepr); disposeOverlay(lakes); for (const o of rail) disposeOverlay(o); disposeGintBld();
		for (const b of [stars, planets, constel, ecliptic, celeq]) if (b) b.buf.destroy();
		for (const p of meshes.values()) { p.vbo.destroy(); p.nbo.destroy(); p.ibo.destroy(); p.uvbo?.destroy(); p.cbo?.destroy(); for (const t of p.texs || []) t?.tex.destroy(); p.paint?.tex.destroy(); }
		meshes.clear();
		for (const m of meshMasks.values()) m.tex.destroy();
		meshMasks.clear(); meshHidden.clear();
		dummyMask.destroy();
		meshJob = null;   // 裏で作っていた地形メッシュは捨てる
		if (terrain) { terrain.vbo.destroy(); terrain.ibo.destroy(); terrain.coarse?.ibo.destroy(); terrain = null; }
		if (elevTexObj) { elevTexObj.destroy(); elevTexObj = null; }
		if (farTexObj) { farTexObj.destroy(); farTexObj = null; }
		if (elevStage) { elevStage.tex.destroy(); elevStage = null; }
		for (const t of retired.splice(0)) t.destroy();
		for (const v of rawLRU.values()) v.buf.destroy(); rawLRU.clear(); rawBytes = 0;
		if (rs) { rs.ubuf.destroy(); rs = null; }
		dummyTex.destroy();
		if (dOut) { dOut.dispose(); dOut = null; }
		if (ao) { ao.dispose(); ao = null; }
		if (ssr) { ssr.dispose(); ssr = null; }
		if (sceneFx) { sceneFx.dispose(); sceneFx = null; }
		if (postFx) { postFx.dispose(); postFx = null; }
		for (const t of tgtBySc.values()) { t.tex?.destroy(); t.depth.destroy(); }
		tgtBySc.clear();
		device.destroy();
	}
	// lost：GPU デバイス喪失（WebGL の contextlost と同じ扱いで main が立て直す）
	device.popErrorScope().then(e => { if (e) gpuErr("init検証", e.message); }).catch(() => {});
	// device/format/frameInfo/flush＝gint（createGintLayerGPU）のホスト面：開いたフレームに render pass を足す口。
	// passTS("gint")＝gint が自分のパスに GPU タイマを打つ口。tqTake/hasTQ＝renderworker の計測回収。
	return { set, draw, flush, readback, dispose, groundStats: () => ({ tiles: groundTiles.size, shown: groundDrawn, bytes: groundBytes }), lazyPipes: LAZY, gintWarm: rOpts.gintWarm! > 0 ? rOpts.gintWarm! : 0, md: !!md, mdMax: md ? MD_MAX_DRAWS : 0, mdDash: !NO_LX, pt: !!md, gintCtx: () => gctx, clipInfo: () => clipFrame, backend: "webgpu", lost: device.lost, maxTex: device.limits.maxTextureDimension2D,
		gpuResample, readElevCell,   // 標高セルの GPU 再標本化（perf plan P1 step 1）：terrain.js が記述子を渡す合図／検定の読み戻し
		pipeLog,   // 作ったパイプラインの帳（label・ms・performance.now()）＝HUD の「遅いフレーム」行がどの本を頼んだ直後の詰まりかを読む（2026-11-07）
		terrStats: () => ({ ...terrStat, coarse: terrCoarseOn, sub: { ...subStat }, tris: { ...triStat } }),
		meshStats: () => ({ ...meshStat }),   // 建物メッシュの束の描画の計器（直近フレーム）   // 地形チャンクの刈り（P4 step B）：直近フレームの near/far の描いたチャンク数/総数。coarse＝粗い index で描いた（間引き幅・0＝本番）
		device, format, gpuInfo, frameInfo: () => frame, passTS, tqTake, gpuErrors,
		boot: { adapterMs: tAdapter - tBoot0, deviceMs: tDevice - tAdapter, initMs: performance.now() - tDevice },   // 起動の時間割（ms）：adapter 取得／device 取得／init（シェーダ・パイプライン・資源の生成）
		gpuInFlight: (maxAgeMs = 250) => { const now = performance.now(); while (gpuInFlight.length && now - gpuInFlight[0] >= maxAgeMs) gpuInFlight.shift(); return gpuInFlight.length; }, meshUpPump, meshUpBusy: () => meshUp.size > 0 || meshSettled.length > 0,   // settled が残る間も pump を回す＝捨てた荷の参照を握り続けない meshUpPending: (key: string) => meshUp.has(key),   // 建物の小分け転送（2026-11-04）：renderworker が毎フレーム pump し、上がり切った（か捨てた）キーの ack を返す get hasTQ() { return !!tq; },
		shadowStats: () => shadow.on ? { on: true, active: shStat.active, passes: shStat.passes, skipped: shStat.skipped, ...(shStat.last || {}), cascades: shStat.cascades || [] } : null,   // 影の計器（#112 段 0・?hud=1 のテレメトリ）＝消している間は null
		analysis,   // 日影時間・可視域の GPU 版（2026-10-24）＝描いている物から測る
		depthFormat: DEPTH, depthRZ: RZ ? RZ_NEAR : 0,   // 深度の形式と持ち方（0＝対数深度・正＝逆向きの浮動小数深度の near）＝gint・点群・three.js などホストに載る描き手が合わせる
		samples: SAMPLES,   // 品質段（静止フレームの段数）。フレーム毎の実段数は frameInfo().samples（遷移時AA＝遷移中1x）
		quad4: QUAD4,   // 線・点＝index の 4 頂点（perf plan P3）。gint（createGintLayerGPU）の既定がこれに揃う
		fx: FX,   // 描画の質の旗（#46）＝atmosphere/pbr/ao の実効値（計器・検定が読む）
		// ?mem=1 台帳のGPU固定常駐（自前確保分の概算バイト）：標高アトラス（近/舞台裏/遠）＋地形メッシュ＋MSAAターゲット
		accumulating: () => accMore,   // 静止の積み上げ（2026-11-01）＝まだ続きのフレームが要る（worker は 4x のまま次を描く・遷移扱いにしない）
		memEstimate: () => ({ atlas: memAtlas + memStage + memFar, mesh: memMesh, msaa: memMsaa, raster: memRaster + gnd.bytes, depthOut: dOut ? dOut.bytes() : 0, ao: ao ? ao.bytes() : 0, ssr: ssr ? ssr.bytes() : 0, sceneFx: sceneFx ? sceneFx.bytes() : 0, pool: memPool + lineCs.bytes() }),   // pool＝タイル GPU 常駐プール 4 本（vt perf plan §4）
		depthOut,   // シーンの深度をオーバーレイへ（#47）
		// 地面の GPU 資源をオーバーレイへ（共通化 段 3・2026-11-24）：点群などが本体の地面アトラス（ラスタ層を合成した前乗算 RGBA・細かい順の窓）と標高アトラス（r16float・m）を
		// 同じ GPUDevice のまま標本化する。窓＝[W, S, spanLon, spanLat]（度）・アトラスの v は北が 0（gndUV0 と同じ＝t.y＝1−(lat−S)/spanLat）・split＝左右に 2 枚（左半分を使う）。
		// 標高＝uv＝(経緯度 − bounds.xy) / bounds.zw（反転なし）。view はフレームをまたいで持たない（窓の作り直しで壊れる）＝毎フレーム問い、同一性で bind group を作り直す
		groundGpu: () => ({
			windows: gnd.w.slice(0, gnd.n).filter((a): a is GndWin => !!a).map(a => ({ view: a.view, win: [a.win[0], a.win[1], a.win[2], a.win[3]] as [number, number, number, number], size: a.size })),
			split: gnd.split,
			elev: elev.has && elevTexView ? { view: elevTexView, bounds: [elev.bounds[0], elev.bounds[1], elev.bounds[2], elev.bounds[3]] as [number, number, number, number] } : null,
		}),
		rasterTex: ((...a: Parameters<typeof rasterTex>) => { accSet = true; return rasterTex(...a); }) as typeof rasterTex,   // 画像タイルの到着も場面の変化（静止の積み上げを 0 から）
		rasterMesh, rasterFree, setRasterDraws: ((...a: Parameters<typeof setRasterDraws>) => { const rv = a[0] ? (a[0] as { rev?: number }).rev ?? -1 : -2; if (rv !== accRasterRev) { accRasterRev = rv; accSet = true; } return setRasterDraws(...a); }) as typeof setRasterDraws,   // 描画リストの改訂が進んだ時だけ（静止の積み上げを 0 から）
		setGroundHook,   // 画像タイル層（raster.js の renderer 契約・RTT ドレープ）・gint 面の焼き込みフック（2026-11-02 の積み上げの変更で注釈に呑まれて外れていた＝WebGPU で gint の面が地面アトラスへ焼かれなくなっていた・2026-11-04 復旧）
		textSplit,   // 層の位置に描く注記の境（T-P2）＝この層の添字より前の注記は地図のパスの中へ
		dbg: () => dbg };   // ?drawhud=1：直近フレームの描画実績（実機の画面に出す計器）
}
