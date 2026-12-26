// render worker：WebGL2 の地図 と Canvas2D のラベルを OffscreenCanvas で回す。
// worker-driven：自前 rAF で「最新の cam から mvp 生成 → 地図→ラベルを同じ frame で描画」。
// main は cam を投げるだけ（往復待ちを排し、溜まった draw は最新一枚に畳む＝低レイテンシ）。
// 描画フレームは軽い処理のみ（mvp生成+draw）。重い生成は main/他worker が停止後に行い set で渡す。
// バックエンド（WebGL2 / WebGPU）は init で選んだ片方だけを dynamic import する（ortho-core/gl・ortho-core/gpu）。
// index.js（createRenderer 等を静的に束ねる）を経由すると GL2 のレンダラが常に同梱されるので、ここは subpath だけを使う
// （WebGPU 機で GL2 の約 106 KB を読まない＝起動ロードの計量 2026-09-14）。
import { createLabelLayer } from "@ortho-earth/core/labels";
import { setPowerPreference, powerPreference, type GpuPowerPreference } from "@ortho-earth/core/gpupower";
import { installDrawStat, drawStatLine } from "./drawstat.ts";
import { tierFlag, gintDbg, gintLod, gintCull } from "@ortho-earth/core/ginttier-flag";   // ?ginttier=N＝tier を焼く層の下限（bake worker を通らない同期の焼き・途中再開もこの語を読む）
import { rangeCacheFlag } from "@ortho-earth/core/rangecache-flag";   // PMTiles の端末キャッシュの入切（標高・画像タイルの PMTiles はこの worker で読む）
import { setMeshShed, setMeshLite } from "@ortho-earth/core/meshcull";   // 動的な間引き（?meshshed=1）＝動的解像度の次の段（両 renderer が同じ module を読む）
import { createGpuTextSink, createGpuText } from "@ortho-earth/core/textgpu";   // 注記の字（線に沿う・点）を WebGPU で（テキスト GPU 化 T-P1・T-P2・既定＝?text=2d でない時に据える）
import { createGlyphStore, SDF_VER, type GlyphStore } from "@ortho-earth/core/glyphstore";
import { warmFonts } from "./fontwarm.ts";   // ?fontwarm=2＝render worker で書体を温める   // 焼いた字の保存（IndexedDB GIS/glyph・?glyphdb=1）
import { Cache } from "native-bucket";
import { createLabelReceiver } from "@ortho-earth/core/labelsync";   // main からの注記は差分（持っている物は番号だけ・2026-10-03）
import { createTerrain } from "@ortho-earth/core/terrain";
import { selCss, tiltLod } from "@ortho-earth/core/healpix-cover";
import { createHpxGround, type HpxGround } from "@ortho-earth/core/hpxground";   // タイル単位の地面（EqualTiles の標高の RTIN・WebGPU・?ground=tiles）
import { sharedHpxDem, setSharedHpxDemFactory, hpxParentDem } from "@ortho-earth/core/hpxdem";
import { buildHpxHypsoAtlas, type HpxHypsoOptions } from "@ortho-earth/core/hpxhypso";   // 引いた世界の基底＝EqualTiles の標高の段彩の絵（基底 12 面・WebGPU）
import { remoteHpxGroundDem, hpxDemOfRemote, spawnHpxGroundWorker, serveHpxGroundPort, hpxGroundPortLike, type HpxGroundRemote, type HpxGroundWorkerLike } from "@ortho-earth/core/hpxground-remote";   // 地面を作る仕事を別の worker へ（描画のスレッドは GPU に上げるだけ）
import { setWorkerFactory as setCoreWorkerFactory } from "@ortho-earth/core/elevation";
// terrain の標高ローダ（core の elevation）は render worker の中で worker を立てる（入れ子）＝口の状態はスレッドごと＝ここでも入口を渡す。
// 同じ入口（worker.js）＝vite は自己参照を self.location.href に畳む。入れ子 worker が無い環境では Worker が投げ→ローダがその場実行へ退避
setCoreWorkerFactory(role => new Worker(new URL("./worker.ts", import.meta.url), /* @vite-ignore */ { type: "module", name: role }));
import { createRaster } from "@ortho-earth/core/raster";   // 画像タイル層（メルカトル XYZ ラスタ＝v1 base.js の後継・2026-09-21）＝terrain と同じく worker 常駐・renderer の口で GPU 資産
import { setEllipsoid, ellipsoidOn, cameraState, project, projectCss, projectClip, worldRadiusM, lonlatTo3D, ellNormal3D, geodeticOf } from "@ortho-earth/core/camera";
import { normClip, clipPlanesFor, clipDistanceM, clipPackOrigin } from "@ortho-earth/core/clip";   // 断面（#111 段 3）＝注記と同一フレームのオーバーレイも切った側を出さない
import { DEPTH_GLSL, makeDepthApi } from "@ortho-earth/core/depthout";   // シーンの深度をオーバーレイへ（#47）
import { makeCustomArgs, GLOBE_MAX_Z } from "./gadgets/customgl-args.ts";   // MapLibre の custom 層の args＝host.customArgs で gadgets/customgl-draw.ts（組み込みのオーバーレイ）へ渡す（2026-10-16）
import { clockNow } from "@ortho-earth/ephem/clock";   // 共通の時計（#42）＝main が状態の変わり目にだけ送る基準 {sim,wall,rate} から毎フレームの時刻
import { shieldFor } from "./shields.ts";
import { sunDirAt, paintSunShadow, paintViewshed, D2R, R_EARTH, K_REFR } from "./sunshadow-core.ts";   // 日影時間・可視域の GPU 版（2026-10-24）＝太陽の向きと色付けは CPU 版と同じ純関数   // 地図記号＝日本の語彙。この静的importがある限り renderworker は app の合成点

import type { CameraPose, CameraState } from "@ortho-earth/core/camera";
import type { RendererAnalysis } from "@ortho-earth/core/gpu";
import type { ClipPlane } from "@ortho-earth/core/clip";
import type { DepthFrame } from "@ortho-earth/core/depthout";
import type { ClockAnchor } from "@ortho-earth/ephem/clock";
import { clockMoves } from "./clockmoves.ts";   // 時計の基準の送り直しが「動き」か（等速の送り直しで 1x に落とさない）
import type { Label2D, LabelImageInput, LabelLayer, SkyLabels, SkyMoon, UserLabel } from "@ortho-earth/core/labels";
import type { GpuTextSink } from "@ortho-earth/core/textgpu";
import type { Terrain, TerrainOptions, TerrainRenderer } from "@ortho-earth/core/terrain";
import type { Raster, RasterRenderer } from "@ortho-earth/core/raster";
import type { ScenePortMessage, MergedScene } from "@ortho-earth/core/worker-msg";
import type { OverlayHost, OverlayApi, LastOverlayFrame, OverlayModule, GroundGpu } from "./types/overlay.ts";   // 同一フレームのオーバーレイの契約
import { ELL_AXIS_RATIO } from "@ortho-earth/core/ellipsoid";   // 地図の楕円体の b/a（既定 WGS84・GRS80 も選べる）

// 起動の時間割（?hud=1 の boot 行・[boot] timeline）：印は epoch ms（performance.timeOrigin + now）＝main が自分の起点へ直す。
// workerStart＝この worker の起点（new Worker の頃）・script＝この脚本の評価（＝worker.js と renderworker の取得・解析・評価が済んだ）。
const bootEp = () => performance.timeOrigin + performance.now();
const bootMarks: Record<string, number> = { workerStart: performance.timeOrigin, script: bootEp() };
const bootDur: Record<string, number> = {};
/** 標高（sampleElev の 3 つ目の cam は読まれない＝従来の呼び方のまま通す） */
type RwTerrain = Omit<Terrain, "sampleElev"> & { sampleElev(lon: number, lat: number, cam?: CameraPose): number };
/** シーンの深度の書き出し口（renderer.depthOut(true) の戻り） */
interface DepthOutH { begin(): boolean; end(o: { depth: boolean }): DepthFrame | null; abort(): void }
/** バックエンドの描き手（ortho-core/gl・gpu の Renderer＝欄は index の unknown）のうち、ここが読む口 */
interface RenderBackend extends TerrainRenderer, RasterRenderer {
	set(cmd: string, data?: unknown, prop?: unknown): void;
	/** true＝フォグ追従が収束中 */
	draw(cam: CameraPose, opts?: unknown): boolean;
	dispose?(): void; flush?(): void;
	md?: boolean; mdMax?: number; mdDash?: boolean; pt?: boolean; maxTex?: number; hasTQ?: boolean; gpuInfo?: string;
	tqTake?(): { tag: string; ms: number }[] | null;
	/** 建物の小分け転送（WebGPU・2026-11-04）：時間予算 ms だけ上げ、上がり切った（か捨てた）キーを返す */
	meshUpPump?(ms: number): unknown[]; meshUpBusy?(): boolean; meshUpPending?(key: string): boolean;
	depthOut?(on: boolean): DepthOutH | null;
	gintCtx(): unknown;
	readback?(): Promise<{ base: ArrayBuffer; w: number; h: number } | null>;
	setGroundHook?(bake: (cam: CameraPose, t: unknown) => number, sig: () => string, any?: () => boolean): void;
	lost?: Promise<{ message?: string; reason?: string } | null | undefined>;
	dbg?(): unknown; memEstimate?(): unknown; terrStats?(): unknown; meshStats?(): unknown; shadowStats?(): unknown; accumulating?(): boolean; pipeLog?(): ReadonlyArray<{ label: string; ms: number; at: number }>;
	/** 日影時間・可視域の GPU 版（WebGPU だけ・2026-10-24） */
	analysis?: RendererAnalysis;
	/** 層の位置に描く注記の境（T-P2・WebGPU）＝この層の添字より前の注記は地図のパスの中 */
	textSplit?(): number;
}
/** WebGPU の描き手（検証スコープ・診断の口つき） */
interface RenderBackendGPU extends RenderBackend {
	gpuInfo: string;
	device: { pushErrorScope(filter: string): void; popErrorScope(): Promise<{ message: string } | null> };
	gpuErrors: string[];
	/** 起動の時間割（ms）：adapter／device の取得・init（パイプライン等の生成） */
	boot?: { adapterMs: number; deviceMs: number; initMs: number };
	groundGpu?(): GroundGpu;
}
/** gint.stats() の計器 */
interface GintStats { drawn: number; fbo: number; pickMs: number; rank: number; tierW: number; edges: number; tiers: number; tiersDone: boolean; total: number; runs?: number; chunks?: number; subs?: number; kept?: number; vb?: number[] | null }
/** gint の層の口（既定層と addLayer の層に共通＝set の cmd が層を指名して呼ぶ） */
interface GintLayerOps {
	set(data: unknown, prop?: unknown): void; setSlot(slot: unknown): void; setBaked(data: unknown, prop?: unknown): void;
	range?(): { minZoom?: number | null; maxZoom?: number | null };
	style(o: unknown): void; paint(t: unknown): void;
	paintExpr?(d: unknown): unknown; exprState?(d: unknown): unknown;
	setVisible(v: unknown): void; activate?(): void; setOrder?(n: unknown): void;
}
/** addLayer の層（共通の口＋外す） */
type GintLayerEngine = GintLayerOps & { remove(): void; stats?(): { edges: number; total: number; tierW: number; tiers: number; subs?: number; rank?: number; kept?: number } };
/** gint の描き手（ortho-core の createGintLayer／createGintLayerGPU の戻り＝既定層） */
interface GintEngine extends GintLayerOps {
	draw(cam: CameraPose, ctx: unknown, repeat?: boolean): void;
	stats(): GintStats;
	addLayer?(o: { id: string; order: number | null }): GintLayerEngine;
	drawn(): void; move(m: unknown): void; leave(): void; click(): void; dispose(): void;
	bakeFaces?(cam: CameraPose, t: unknown): number; bakeSig?(): string; bakeAny?(): boolean;
}
/** 1 枚のオーバーレイ（kind／ctx＝モジュールが取った文脈） */
interface OverlayRec { canvas: OffscreenCanvas; mod: OverlayModule | null; queue: unknown[]; depth: boolean; kind?: string; ctx?: OffscreenRenderingContext }
/** pick の答えの 1 件（モジュールが返した物に name を足す） */
type OverlayHit = { distance?: number; [k: string]: unknown };
/** draw の opts（main が描くたびに送る）・overlayAdd の opts */
type RwOpts = { depth?: boolean; noTerrain?: boolean; terrainGate?: boolean; skipMain?: boolean; hideLabels?: boolean; [k: string]: unknown };
/** main → render worker の 1 通（type ごとに使う欄だけ・set の data は cmd ごとに形が違う＝使う所で読む） */
interface RwMsg {
	type: string; cmd?: string; data?: unknown; prop?: string; layer?: string | null; name?: string; id?: number;
	ctrlPort?: MessagePort; scenePort?: MessagePort; ell?: boolean; canvas?: OffscreenCanvas; labelCanvas?: OffscreenCanvas; labelGpuCanvas?: OffscreenCanvas; elevBase?: number; lineFlatPx?: [number, number] | null;
	perf?: boolean; resFix?: number; glyphMs?: number; glyphDb?: boolean; fontWarm?: number; stay?: boolean; lowMem?: boolean; demConc?: number; rangeCache?: boolean; gintTier?: number; drawStat?: boolean; gintBack?: boolean; gintDbg?: string; lineDbg?: string; gintLodMove?: number; meshChunk?: boolean; meshLod?: number; meshLodZ?: number; meshLodZ0?: number; meshRange?: number; meshShed?: number; meshShedMax?: number; meshShedMs?: number; meshCull?: number; meshSort?: number; resMin?: number; moveRes?: number; meshLiteMove?: number; meshLiteFs?: number; meshFast?: boolean; meshFastCull?: number; depthRZ?: boolean; elevCheap?: boolean; bakeLift?: boolean; nearClip?: number; clipK?: number; clipKGl?: number; mem?: boolean; noBld?: boolean; drawHud?: boolean; gpu?: boolean; power?: GpuPowerPreference;
	gpuOnly?: boolean;   // opts.webgpuOnly＝初期化に失敗しても WebGL2 で描かない
	gpuKnown?: boolean;   // この端末は以前 WebGPU で描けた（main の oj.gpuOk）＝adapter 取得を粘る
	noTQ?: boolean; noFade?: boolean; noLx?: boolean; noPt?: boolean; msaa1?: boolean; msaa4?: boolean; fx?: unknown; noFragDepth?: boolean; gndFast?: boolean; quad4?: boolean; cpuElev?: boolean; gpuLog?: boolean; gintBoth?: boolean; terrLod?: boolean; terrSync?: boolean; shedFoot?: boolean;
	noGint?: boolean; noGintSB?: boolean; noMultiDraw?: boolean; terrainExag?: number; earthM?: number; apiUrl?: string; noMixed?: boolean; noFarTerr?: boolean; hpxTerr?: number; hpxFloor?: boolean; /** 引いた世界の基底を EqualTiles の標高の段彩の絵にする（globe の opts.equalTiles.hypso） */ hpxHypso?: (Pick<HpxHypsoOptions, "ramp" | "land" | "sea" | "seaRamp" | "opacity" | "shade"> & { url: string; /** 写実の色の絵も作る＝引いた地球は写実の色・zoom[0]〜zoom[1] で地図の色へ。clim＝気候場の絵の URL */ real?: { clim?: string | null; shade?: number; zoom?: [number, number] } | null }) | null; groundTiles?: boolean; /** タイル単位の地面の色をタイルごとの絵に焼く（?groundcol=0＝地面アトラスから） */ groundCol?: boolean; /** ?groundatlas=1＝タイルの地面が覆っていてもアトラスの地形を描く（比べる用） */ groundAtlas?: boolean; groundErr?: number; groundWorkers?: number; demWorker?: boolean; /** 標高の頼みを基図の tile worker で（共通の worker・2026-12-10）：groundPorts の口と混み具合 */ ports?: MessagePort[]; n?: number; /** タイル単位の地面を出す下限の zoom（既定 6.5＝それより引くと基底 12 面の段彩の絵）。groundBack＝1 段引いた視点の物を先に作る（?groundback=0 で止める） */ groundMinZ?: number; groundBack?: boolean; noNearTerr?: boolean; r01Zoom?: number; gmax?: number;
	dem?: TerrainOptions["dem"]; dtm?: TerrainOptions["dtm"]; noTerr?: boolean; terrLazy?: boolean;
	meshDrain?: number;   // ?meshdrain=MS＝建物メッシュの小片を 1 フレームに時間予算 MS ms ぶん（＋フレームの合間も timer で）当てる。0＝従来の 1 フレーム 1 個
	warmPar?: number;   // ?warmpar=N＝warmpipe=3 で同時にコンパイルする本数（0＝全部一度に・既定 0・renderer.ts）
	gintWarm?: number;   // ?gintwarm=MS＝gint の線パイプライン 3 本を起動 MS 後に先行コンパイル（gint.ts・0＝しない）
	gndHold?: number;   // ?gndhold=MS＝動いている間は地面アトラスの焼き直しを MS 以上空ける（renderer.ts prepareGround）
	gndMipSep?: boolean;   // ?gndmipsep=1＝地面アトラスのミップ生成を合成と別の submit に（従来）
	lineElev?: number;   // ?lineelev=N＝線・overlay 塗りの頂点が引く標高の軽い版（0 従来／1 格子量子化 4 標本／2 1 標本・renderer.ts）
	lineElevMove?: number;   // ?lineelevmove=N＝同じ値を動いている間だけ
	flatVec?: boolean;   // ?flatvec=1（診断）＝地形以外の頂点が読む標高を平らに（renderer.ts packFrame）
	selCss?: boolean;   // ?selcss=0 で切る（globe.ts）
	tiltLod?: typeof tiltLod;   // 中ズームの傾きの緩和（globe.ts の ?tilt）
	terrCoarse?: number;   // ?terrcoarse=S＝動いている間は地形メッシュを S 頂点おきの粗い index で描く（0＝しない・renderer.ts）
	terrCoarseAlways?: boolean;   // ?terrcoarsealways=1＝粗い index を常に（A/B）
	warmPipes?: number;   // ?warmpipe=1/2/3＝lazy の束の最初のフレームの 10 本を起動時に先に作る（1＝同期・2＝Async 並列で待つ・3＝進行描き：地球と地形だけ待ち残りは待たず・既定・renderer.ts）
	lazyPipes?: boolean;   // ?lazypipe=1／0＝WebGPU のパイプラインを初回使用時に作る（既定 ON・renderer.ts）
	family?: string; source?: string | BufferSource; descriptors?: FontFaceDescriptors;
	url?: string; builtin?: string; opts?: RwOpts | null; x?: number; y?: number; r?: number; names?: string[]; seq?: number;
	port?: MessagePort; width?: number; height?: number; on?: boolean; bbox?: number[]; N?: number; cam?: CameraPose | null;
	/** 解析（anaSun/anaVis/anaSurf） */
	W?: number; H?: number; planeH?: number; suns?: Array<{ alt: number; az: number }>; step?: number; mode?: "instant" | "duration"; probe?: number[][] | null;
	observer?: number[]; eyeH?: number; targetH?: number; radius?: number;
}
/** set の data（cmd ごと） */
type UserLabelsMsg = { list?: UserLabel[] | null; minZoom?: number | null; maxZoom?: number | null } | null;
type LabelImageMsg = (LabelImageInput & { name: string }) | null;
type RasterAddMsg = { spec: Parameters<Raster["add"]>[1]; opts?: Parameters<Raster["add"]>[2] };
/** multi_draw 系（scene worker の直結ポート・FIFO） */
type MdMsg = Extract<ScenePortMessage, { type: "up" | "grow" | "dl" }>;
/** 基図の場面（slot ごとに最新だけ・noFade＝動いている間の差し替え） */
type SceneRec = MergedScene & { noFade?: boolean };
/** 建物メッシュの列（plateau worker の直結ポート・set の meshSet/meshVis/meshXf/meshCol） */
type MeshItem = { name?: string; port?: MessagePort; vis?: boolean; xf?: unknown; tint?: unknown; env?: unknown; ol?: unknown; noClip?: unknown; imagery?: unknown; paint?: unknown; sil?: unknown; custom?: unknown; split?: unknown; cut?: unknown; col?: unknown; posData?: unknown; meshData?: { pos?: ArrayBufferView; nrm?: ArrayBufferView; idx?: ArrayBufferView } | null };
/** worker の self に置く計器の窓 */
interface RwSelf { __gintStats?: () => GintStats | null; __perfElev?: boolean; __perfScene?: boolean; __perfHitch?: Record<string, number> }
/** 非標準の JS ヒープ計器（Chromium） */
type PerfMem = { memory?: { usedJSHeapSize: number } };

let renderer: RenderBackend | null = null, labelLayer: LabelLayer | null = null, canvas: OffscreenCanvas | null = null, labelCanvas: OffscreenCanvas | null = null;
// 注記の字（既定・?text=2d で Canvas2D・T-P1・T-P2）＝注記の字（線に沿う・点）は注記の canvas の上に重ねた webgpu の canvas へ。WebGPU で起動できた時だけ GPU を据える（GL2 は全部 Canvas2D のまま）
let labelGpuCanvas: OffscreenCanvas | null = null, textSink: GpuTextSink | null = null, textInPass = false;
let glyphStore: GlyphStore | null = null;   // ?glyphdb=1＝焼いた字を IndexedDB に保存して次の起動は焼かない（版＝SDF の定数 + UA）   // textInPass＝注記を地図より先に描き、層の位置の字を地図のパスへ渡す（T-P2）
// 同一フレームのオーバーレイ（#13・2026-09-20）：main の map.overlay(url) が渡す自前 OffscreenCanvas を、地球・注記と同じ rAF で描く。
// モジュール（依存ゼロ・URL で import()）の契約＝{ init(canvas, opts), message(data), frame(cam, camState, size) → true=続きが要る, destroy() }。
// ready 前に届いた message は queue に貯めて init 後に順に渡す。name → { canvas, mod, queue }
// init(canvas, opts, host)：host＝{ requestDraw()（画像到着などで次フレームを頼む）, post(data)（main の handle.onmessage へ） }。
// frame(cam, s, size, api)：api＝{ project(lon,lat)→[x,y,f], projectH(lon,lat,hM), dpr, W, H（CSS px）}＝main の makeProjector/makeProjectorH と同じ
//   規約（地形リフト＝pitch フェード×標高×elevBase・座標は CSS px・f<0＝裏側）。標高は worker の terrain から同期で引ける（main は非同期メモだった）
//   api.time＝共通の時計のその時刻（ms・UTC エポック・#42）＝衛星などはこれで位置を出す（Date.now() を直に読まない）。api.clock＝基準 {sim,wall,rate}（rate＝実 1ms あたりのシミュレート ms・0＝停止）
//   api.depth（#47）＝シーンの深度（地形・ビル・メッシュ）。申し出たオーバーレイがある時だけ本体が作る（opts.depth:true か init の戻り値 { depth:true }）。
//   { w, h, logCoef, backend, glsl, texture(gl), bind(gl, prog, unit?, eps?) }｜null（申し出前・LOW_MEM・作れない環境）。
//   api.clipH(lon,lat,hM)＝projectH と同じ点の clip 座標 [x,y,z,w]（s.mvp・地形リフト込み）＝CPU で置く点（ピン等）の w を得る口
//   api.elevM(lon,lat)＝生の標高（m）・api.liftScale＝1m あたりの持ち上げ（pitch フェード込み）・api.terrainOn＝GPU 側で頂点を自分で持ち上げるオーバーレイ用（列チャンク層・#90）
//   GLSL（host.depthGLSL＝api.depth.glsl＝@ortho-earth/core/depthout の DEPTH_GLSL）を FS に貼り、sceneOcclusion(gl_FragCoord.xy/描画面, gl_Position.w) で比べる。
//   海面の球は深度を書かない＝地平線の向こうは従来どおり解析で隠す（f<0）。
const overlays = new Map<string, OverlayRec>();
let terrCoarse = 0;                         // ?terrcoarse=S（init.terrCoarse）＝動いている間の地形メッシュの間引き（0＝しない）。draw の opts.moving を立てる物差し
let depthOk = true;                         // LOW_MEM（init.lowMem）・作れなかった環境＝false＝深度を作らない（従来の挙動）
let dOutH: DepthOutH | null = null, depthSeq = 0;
let postOn = false;   // 後処理（PR-8）が点いている＝GL2 は深度と同じ FBO（depthOut）を開いて end で合成する（WebGPU は renderer の flush が掛ける）   // 本体の深度の書き出し口（renderer.depthOut・非 null＝書き出し中）と、フレームの通し番号（オーバーレイ側のテクスチャの上げ直し判定）
// 書き出しが begin/end で落ちた＝以後このセッションでは作らない（毎フレーム落ちて地図ごと止まる形を断つ）。GL2 の読み替えは abort で素へ戻す
function depthOff(e: unknown) {
	console.warn("[render] depthOut failed (overlay depth off):", (e as Error)?.message || e);
	try { dOutH?.abort(); renderer?.depthOut?.(false); } catch { /* 畳む途中の失敗は無害 */ }
	dOutH = null; depthOk = false;
}
const overlayWantsDepth = () => { for (const o of overlays.values()) if (o.mod && o.depth) return true; return false; };
let globeBackW = false;   // 球の裏面を描く（view.globeBack）＝画像タイルの選抜も裏半球へ
let clockA: ClockAnchor | null = null, clockSet: ClockAnchor | null = null;   // 共通の時計の基準（#42）。null＝実時刻。renderer の view.clock（夜の側・星）と overlay の api.time の出所。clockSet＝renderer へ渡し済みの基準（起動前に届いても描画の直前に渡る）
let elevBase = 0, elevEarthM = 0;
let bakeLift = false;   // ?bakelift=1＝建物メッシュの接地リフトを転送時に頂点へ焼く（bakeMeshLift）
const hBase = () => elevEarthM > 0 ? 1 / elevEarthM : elevBase;   // 地面からの高さ（hM）は誇張しない＝実スケール（地面の持ち上げだけが elevBase＝誇張つき）   // TERR_EXAG / EARTH_M（init で）・地球半径 m（誇張の差し替え＝"terrainExag" で elevBase を引き直す）
// 組み込みのオーバーレイ＝このバンドルの一部として import（依存を持ってよい・vite が chunk にする）。URL 方式（依存ゼロ・?url）と並ぶもう一つの口。
// anno＝@スタイル再生（正典 geopbf/edit/draw を import する＝依存ゼロでは書けない）。
const BUILTIN_OVERLAYS = { anno: () => import("./gadgets/anno-draw.ts"), imagequad: () => import("./gadgets/imagequad-draw.ts"), czml: () => import("./gadgets/czml-draw.ts"), three: () => import("./gadgets/three-draw.ts").then(m => m.create()),
	// 旧＝URL で読ませたオーバーレイ（vite の ?url は変換せずに置く＝型を剥いだ .js を src に併置していた）を、この worker の遅延チャンクとして読む（2026-10-17）。
	// モジュールの中身は create() の閉包＝呼ぶたびに別の実体（旧＝URL に ?ov= を足して overlay ごとに別のモジュール実体にしていたのと同じ分け方）
	heatmap: () => import("./heatmap-gl.ts").then(m => m.create()), pattern: () => import("./pattern-2d.ts").then(m => m.create()), symbols: () => import("./symbols-2d.ts").then(m => m.create()),
	columnar: () => (backendName === "webgpu" ? import("./columnar/draw-gpu.ts") : import("./columnar/draw-gl.ts")).then(m => m.create()),   // 本体が WebGPU（V3）＝WebGPU の描き手（本体の device を共有・2026-12-17）
	"columnar-gl": () => import("./columnar/draw-gl.ts").then(m => m.create()),
	solarbodies: () => import("./sky/solar-bodies-gpu.ts").then(m => m.create()),   // 太陽系圏（z<1）の天体の 3D の球（WebGPU・2026-12-21）   // いつも WebGL2 の描き手（見比べ・?columnargl=1）
	arcs: () => import("./gadgets/arcs-gl.ts").then(m => m.create()), copc: () => import("./gadgets/copc-draw.ts").then(m => m.create()), customgl: () => import("./gadgets/customgl-draw.ts").then(m => m.create()),
	points: () => import("./gadgets/points-gl.ts").then(m => m.create()), sprites: () => import("./gadgets/sprites-gl.ts").then(m => m.create()), screengrid: () => import("./gadgets/screengrid-gl.ts").then(m => m.create()), trips: () => import("./gadgets/trips-gl.ts").then(m => m.create()) };   // three＝three.js を worker 内で（深度で隠れる・RTE・PR-3・2026-10-11）   // czml＝時刻付きの位置（CZML・GPX）を共通の時計で（#113 段 3）   // imagequad＝四隅の画像を「覆う」描き方（2026-09-21）
function overlayAdd(m: RwMsg) {
	const o: OverlayRec = { canvas: m.canvas!, mod: null, queue: [], depth: !!m.opts?.depth };
	overlays.set(m.name!, o);
	// モジュールが取った文脈を覚える（撮影＝readOverlays が読む・後から getContext で探ると、まだ文脈の無い canvas に 2d を作って横取りしてしまう）
	{ const gc = o.canvas.getContext.bind(o.canvas) as (type: string, attrs?: unknown) => OffscreenRenderingContext | null; (o.canvas as { getContext: typeof gc }).getContext = (type: string, attrs?: unknown) => { const c = gc(type, attrs); if (c) { o.kind = type; o.ctx = c; } return c; }; }
	if (baseW && (o.canvas.width !== baseW || o.canvas.height !== baseH)) { o.canvas.width = baseW; o.canvas.height = baseH; }
	const stage = (st: string, extra?: Record<string, unknown>) => postMessage({ type: "overlayStage", name: m.name, stage: st, ...extra });   // 沈黙故障の可視化（main の __overlay に残る）
	const host: OverlayHost = { requestDraw: () => { dirty = true; armRaf(); }, post: data => postMessage({ type: "overlayEvent", name: m.name, data }), depthGLSL: DEPTH_GLSL,
		customArgs: (cam, w, h, projection) => makeCustomArgs(cam, w, h, { earthM: worldRadiusM(), globe: cam.zoom < GLOBE_MAX_Z && projection === "globe" }),
		stage: (st, extra) => { if (overlays.get(m.name!) === o) stage(st, extra); },
		wantDepth: on => { if (o.depth !== !!on) { o.depth = !!on; dirty = true; armRaf(); } },   // 深度を要る間だけ（czml＝高さのある線か尾がある時）
		groundGpu: () => backendName === "webgpu" ? (renderer as RenderBackendGPU | null)?.groundGpu?.() ?? null : null,   // 地面アトラス・標高アトラス（共通化 段 3）＝点群が同じ GPU のまま地面の色・標高を引く
		gpuDevice: () => backendName === "webgpu" ? ((renderer as RenderBackendGPU | null)?.device as unknown as GPUDevice | undefined) ?? null : null };   // 本体の GPUDevice（WebGPU の時）＝共有して描くオーバーレイ（three の WebGPURenderer）が深度をコピーなしで読む   // モジュールが非同期の準備を済ませた段（three の "setup"・失敗の "failed"）を名乗る
	stage("importing", { url: m.url || `builtin:${m.builtin}` });
	// URL のモジュールは overlay ごとに別のインスタンスで import する（同じ URL は module map で 1 つ＝points-gl を 2 層同時に使うと gl・layers が混ざった・PR-6 2026-10-12）。問いの ov= は静的配信では無視される
	// blob:／data: は問いを足すと引けなくなる（blob の実体は URL の丸ごと一致・data は本文に混ざる）＝断片（#ov=）で分ける。断片は取得では落ち、module map の鍵には残る
	const instUrl = (u: string) => { try { const x = new URL(u); if (x.protocol === "blob:" || x.protocol === "data:") x.hash = "ov=" + encodeURIComponent(m.name!); else x.searchParams.set("ov", m.name!); return x.href; } catch { return u + (u.includes("?") ? "&" : "?") + "ov=" + encodeURIComponent(m.name!); } };
	// builtin は表にある名前だけ（Object.hasOwn＝"constructor" 等の継承した名前で別の物を呼ばない・CodeQL js/unvalidated-dynamic-method-call）
	const builtinLoad = (name: unknown): Promise<OverlayModule> => typeof name === "string" && Object.hasOwn(BUILTIN_OVERLAYS, name) ? (BUILTIN_OVERLAYS as Record<string, () => Promise<unknown>>)[name]() as Promise<OverlayModule> : Promise.reject(new Error(`unknown builtin overlay "${name}"`));
	(m.builtin ? builtinLoad(m.builtin) : import(/* @vite-ignore */ instUrl(m.url!))).then((mod: OverlayModule) => {
		if (overlays.get(m.name!) !== o) return;   // 待っている間に外された（同じ名前で足し直された物は別＝has では見分けられない）
		stage("imported");
		const ret = mod.init(o.canvas, m.opts || {}, host);
		if (ret && typeof ret === "object" && (ret as { depth?: unknown }).depth) o.depth = true;   // init の戻り値で深度を申し出る（#47）
		o.mod = mod;
		for (const d of o.queue) mod.message(d);
		o.queue = [];
		stage("ready", { queued: o.queue.length });
		dirty = true; armRaf();
	}).catch((err: Error) => { console.error("[render] overlay", m.name, "failed to load", m.url, err?.message || err); stage("failed", { error: String(err?.message || err) }); postMessage({ type: "drawErr", msg: `overlay ${m.name}: ${err?.message || err}` }); });
}
let lastOv: LastOverlayFrame | null = null;   // 最後に描いたフレームの { cam, s, size, api }（統一 picking＝overlayPick が同じ cam で当てる・PR-1）
function overlayFrame(camNow: CameraPose, depthFrame?: DepthFrame | null) {
	if (!overlays.size) return false;
	let more = false, s: CameraState | null = null, api: OverlayApi | null = null;
	const depth = depthFrame ? makeDepthApi(depthFrame, ++depthSeq) : null;
	for (const [name, o] of overlays) {
		if (!o.mod) continue;
		try {
			if (!s) {
				const W = o.canvas.width, H = o.canvas.height, dpr = camNow.dpr || 1;
				s = cameraState(camNow, W, H);   // 注記と同じ＝素の cam・フル解像度（動的解像度の縮小は掛けない）
				// 地形リフト＝main の dispRadius と同式（pitch 0.06→0.20 でフェードイン・標高×elevBase）。標高は terrain から同期
				const pt = Math.max(0, Math.min(1, ((camNow.pitch || 0) - 0.06) / 0.14)), pf = pt * pt * (3 - 2 * pt);
				const lift = pf > 0 && terrain ? (lon: number, lat: number) => (terrain!.sampleElev(lon, lat, camNow) || 0) * pf * elevBase : () => 0;
				const pr = (lon: number, lat: number, hM?: number) => {
					const lz = lift(lon, lat), r = projectCss(project(s!, lon, lat, 1 + lz + (hM || 0) * hBase()), dpr);
					if (ovPl && clipDistanceM(ovPl, lon, lat, lz / (elevBase || 1) + (hM || 0)) < 0) r[2] = -1;   // 断面で切られた側＝見えない（front<0・#111 段 3・面はそのオーバーレイの対象）
					return r;   // 写らない点（カメラ後方）は同次座標も運ぶ＝anno の塗りが近平面で切る（左上への楔・2026-10-24）
				};
				const clipH = (lon: number, lat: number, hM?: number) => projectClip(s!, lon, lat, 1 + lift(lon, lat) + (hM || 0) * hBase());   // projectH と同じ点の clip 座標（w＝深度の比較に・#47）
				// elevM(lon,lat)＝生の標高（m・地形から同期）・liftScale＝1m あたりの持ち上げ（pitch のフェード込み＝lift と同式）・terrainOn＝地形あり。列チャンク層のドレープ（#90 段 5）が頂点ごとに引く
				api = { project: (lon: number, lat: number) => pr(lon, lat, 0), projectH: pr, clipH, dpr, W: W / dpr, H: H / dpr, time: clockNow(clockA), clock: clockA, depth,
					elevM: terrain ? (lon: number, lat: number) => terrain!.sampleElev(lon, lat, camNow) || 0 : () => 0, liftScale: pf * elevBase, terrainOn: !!terrain,
					rAx: ellipsoidOn() ? ELL_AXIS_RATIO : 1, clip: null };   // 断面（#111 段 3）＝自前で描くオーバーレイ向け（面・点の距離 m・負＝切られる）   // 楕円体表示の b/a（#43）＝自前で位置を組むオーバーレイは tanβ＝rAx·tanφ の β 単位球に置く（camState.mvp が S を畳む）。球＝1
			}
			// 断面（#111 段 4）＝そのオーバーレイの対象の面：記号（symbols）と集約（cluster）＝注記＝labels・それ以外（heatmap・模様・anno・地震…）＝vector
			ovPl = /^(symbols|cluster)/.test(name) ? clipPlL : clipPlW;
			api!.clip = ovPl ? { planes: ovPl, distM: (lon: number, lat: number, hM = 0) => clipDistanceM(ovPl!, lon, lat, hM), pack: (origin: ArrayLike<number>) => clipPackOrigin(ovPl!, origin) } : null;   // pack(origin)＝自前の GPU シェーダ向けの uniform（WGSL の ClipP 先頭 112B＝pl[6]＋p・K はその原点）
			api!.groundClip = clipPlT ? { distM: (lon: number, lat: number, hM = 0) => clipDistanceM(clipPlT!, lon, lat, hM) } : null;
			if (o.mod.frame(camNow, s!, { w: o.canvas.width, h: o.canvas.height }, api!)) more = true;
		} catch (e) { console.error("[render] overlay", name, "frame failed", (e as Error)?.message); }
	}
	if (s) lastOv = { cam: camNow, s, size: { w: baseW || api!.W * api!.dpr, h: baseH || api!.H * api!.dpr }, api: { ...api!, clip: null, depth: null } };
	return more;
}
// 統一 picking（deck.gl 差分 PR-1・2026-10-11）：main の map.pickOverlays(x, y) → names の順（手前から）に各モジュールの pick(x, y, r, ctx) を問う。
// x, y, r は CSS px で来る＝device px に直す。答え＝[{ name, id, distance（CSS px）, lngLat, properties, … }]（モジュールが返した物に name を足す）。pick の無いモジュールは飛ばす
// pick は Promise を返してもよい（WebGPU の描き手＝番号の読み戻しは mapAsync・splat 2026-10-18）＝全部そろってから答える（順は names のまま・main は 3 秒で諦める）
function overlayPick(m: RwMsg) {
	type Res = OverlayHit | OverlayHit[] | null | undefined;
	const parts: Promise<OverlayHit[]>[] = [];
	if (lastOv) {
		const dpr = lastOv.cam?.dpr || 1, r = (m.r ?? 6) * dpr;
		for (const name of m.names || [...overlays.keys()].reverse()) {
			const o = overlays.get(name);
			if (!o?.mod?.pick) continue;
			const fail = (e: unknown): OverlayHit[] => { console.error("[render] overlay", name, "pick failed", (e as Error)?.message); return []; };
			const list = (res: Res): OverlayHit[] => (res == null ? [] : Array.isArray(res) ? res : [res]).filter(Boolean).map(h => ({ ...h, name, distance: (h.distance ?? 0) / dpr }));
			try { parts.push(Promise.resolve(o.mod.pick(m.x! * dpr, m.y! * dpr, r, lastOv) as Res | Promise<Res>).then(list, fail)); }
			catch (e) { parts.push(Promise.resolve(fail(e))); }
		}
	}
	Promise.all(parts).then(all => postMessage({ type: "overlayPickResult", seq: m.seq, hits: all.flat() }));
}
let cam: CameraPose | null = null, opts: RwOpts | null | undefined = null, dirty = false;   // 最新の描画状態。dirty の時だけ rAF で描く。
let frameEvents = false;   // 描いたフレームごとに { type:"frame", cam } を main へ（custom 層の同期・要求された時だけ）
let glRef: WebGL2RenderingContext | null = null, sentFrame1 = false, sentCtxLost = false, sentDrawErr = false;   // 起動ウォッチドッグ(frame1)・コンテキストロスト・draw例外の一次診断（main へ各1回だけ通知）
let gint: GintEngine | null = null;   // gint（知性の層＝海岸線/14条筆/AI層）＝同一GLコンテキストの1パス（1canvas統合。旧・別worker+従属駆動）
const gintLs = new Map<string | null | undefined, GintLayerEngine>();   // 追加層のレジストリ（layer id → addLayer ハンドル）。既定層＝gint（facade）
const gTgt = (m: RwMsg) => m.layer != null ? gintLs.get(m.layer) : gint;   // gint 系 cmd の層解決（未知 id＝undefined＝黙って無視）
(self as RwSelf).__gintStats = () => gint?.stats?.() ?? null;
// 層ごとの線の実測（HUD の mem・?bench の表）＝「層:描いた辺/全辺 kN tN rN」（k＝今の LOD 重みで残る辺の数＝層の全域・t＝使った束の下限重み・-1＝全辺・-2＝境界・r＝今の LOD 重み）。描いていない層は出さない
const gintLayerLine = (): string => [[null, gint] as const, ...gintLs].map(([id, h]) => { const s = h?.stats?.(); return s && s.edges > 0 ? `${id ?? "main"}:${s.edges}/${s.total}${s.kept! >= 0 ? ` k${s.kept}` : ""} t${s.tierW} r${Math.round(s.rank ?? -1)}${s.tiers ? ` n${s.tiers}` : ""}${s.subs ? ` s${s.subs}` : ""}` : ""; }).filter(Boolean).join(", ");   // 計器の覗き穴（CDP から worker に attach して評価＝tier/rank/edges の実測）
let clipPlT: ClipPlane[] | null = null;   // 断面の面（地面＝terrain）：地球の陰で隠す時、その陰の所の地面が切られていれば隠さない（Cesium の cartographicLimitRectangle の奥の線）
let clipPlW: ClipPlane[] | null = null, clipPlL: ClipPlane[] | null = null, ovPl: ClipPlane[] | null = null;   // 断面の面（#111）＝vector（同一フレームのオーバーレイ）・labels（注記と記号・集約のオーバーレイ）・ovPl＝今呼んでいるオーバーレイの面（レンダラは自前で持つ）
let terrain: RwTerrain | null = null, pendingLabels: Label2D[] | null = null;
// 標高の升目（可視域・見通し線・日影時間）＝範囲の R01 セルを先に読み（外来 DEM の上書き込み）、画素の中心で標本化。row0＝北・本当の m（誇張なし）
async function elevGridOf(bbox: number[], W: number, H: number): Promise<Float32Array<ArrayBuffer>> {
	const [w, s, e, n] = bbox, out = new Float32Array(W * H);
	if (terrain) { const cs = []; for (let y = Math.floor(s); y <= Math.floor(n); y++) for (let x = Math.floor(w); x <= Math.floor(e); x++) cs.push(terrain.prefetch(x, y, 1).catch(() => null)); await Promise.all(cs); }
	for (let r = 0; r < H; r++) { const lat = n - (r + 0.5) / H * (n - s); for (let c = 0; c < W; c++) out[r * W + c] = terrain ? terrain.sampleElev(w + (c + 0.5) / W * (e - w), lat) : 0; }
	return out;
}   // pendingLabels: cam 未着で標高付与を保留した最新ラベル集合
let raster: Raster | null = null;   // 画像タイル層（ortho-core/raster）：選抜・取得・在庫・描画リストを worker 内で完結（main は add/remove/set の指示だけ）
// ?perf=1（init.perf）＝2秒毎にフレーム内訳を console へ：map/gint の CPU 発行時間・フレームEMA・JSヒープ・解像度段。
let perfOn = false, pfN = 0, pfMap = 0, pfGint = 0, pfLast = 0;
// 注記の計器（テキスト GPU 化 T-P0）＝labels2d の draw 全体の ms（EMA）・直近の衝突判定の ms・描いた注記と字の数。?perf=1 の [perf] 行の lab=…・mem テレメトリの lab（t-perfbench が読む）
let labEma = 0, labCollide = 0, labN = 0, labGlyphs = 0;
// 注記の内訳（?hud=1 の記録の labx・2026-12-05）：HUD を送るまでの窓で足す＝衝突判定（回数・計・最大）・描く列・線の組み・受け口の end・フレーム数
const labWin = { f: 0, colN: 0, col: 0, colMax: 0, loop: 0, line: 0, end: 0, cands: 0, seen: -1 };
let stayProbe = 0;   // stay診断：frame1 後に present 前テクスチャを1回読み戻し＝rendering/present の切り分け
// ⚠iOS WebKit の疑い（2026-08-02）：WebGPU を構成した OffscreenCanvas の worker では rAF が一度も発火しない
// （WebGL2 なら発火＝日常動作。probe は初回描画が同期だったため見逃した）。rAF を一元武装（rafArmed）し、
// ポンプ（33ms 間隔）が「最後の frame 実行から 100ms 以上」を検知したら手動で frame() を回す＝自己修復。
// 健全環境は rAF が 16ms で回る＝ポンプは常に不発（無害）。frameTicks は stay 診断 HUD 用の実行回数。
let rafArmed = false, lastFrameRun = 0, frameTicks = 0, pumpTicks = 0;
let drawMsgN = 0;   // stay診断：main からの draw 受信回数（cam/dirty の給餌が届いているか）
let pongD = 0, pongC = 0, loopN = 0;   // stay診断：main→worker 直結/ポートの生死＋worker内ループバック（message イベント配給の飢餓判定）
let sceneMsgN = 0, relayRecvN = 0, pongB = 0;   // iOS診断：scenePort到着数・relay最終着数・BroadcastChannel生死
function armRaf() {
	if (rafArmed) return;
	rafArmed = true;
	requestAnimationFrame(() => { rafArmed = false; frame(); });
}
// 起こす口（描くものが届いた時だけ rAF を張る）。旧＝frame() 末尾で cam があれば無条件に張り直し＝静止中も毎 vsync 空回り
//（上限なし計測では毎秒~1万回＝Viz に溢れて頁の rAF が 55Hz に絞られた・2026-10-19 ベンチ実測）。dirty を立てる経路は
// 受信の口（dispatch・scenePort・mesh port）と requestDraw が kick() で起こす。取りこぼしても下の 33ms ポンプが 100ms で拾う＝凍らない
const kick = () => { if (cam) armRaf(); };
const IDLE_GRACE_MS = 1000;   // 最後に描いてからこの間は rAF を張り続ける（寝るのは本当に静かになってから）
let settleTimer = 0;   // 静止の品質フレーム（4x）・解像度の静止復帰を RES_SETTLE_MS 後に一度だけ起こす（空回りで待たない）
function armSettle() {
	if (settleTimer || !(resIdx > 0 || (aaDyn && lastAA === 1))) return;
	settleTimer = setTimeout(() => { settleTimer = 0; kick(); }, Math.max(0, lastDrewT + RES_SETTLE_MS + 1 - performance.now())) as unknown as number;
}
setInterval(() => {
	if (renderer && performance.now() - lastFrameRun > 100) { pumpTicks++; frame(); }
}, 33);
// ?hud=1（init.mem・旧mem=1）＝状態盤テレメトリを main へ~2Hzで送る（terrain LRU＋JSヒープ＋GPU固定＋描画実測）。main が plateau/tiles と合算して HUD 表示。
let drawX = 1;   // ?bench の負荷倍率（set cmd "drawX"）：1＝通常。N＝本番の 1 回の前に同じ絵を N−1 回余分に描いて submit する
let gpuMemLast = 0, gpuMemSent = 0;
let memOn = false, memWant = false, memLast = 0, hudFrames = 0, hudTotal = 0, hudGpuName = "";   // hudTotal＝起動からの実描画枚数（?bench の物差し＝2 点の差÷時間）
// ?hud=1 の CPU 内訳（2026-11-03・Android タブレットで 1 フレーム 100ms 超・解像度を下げても不変＝GPU でなく CPU）。
// 描いたフレームごとに worker の JS 時間を部位別に測り EMA で HUD へ＝実機の画面だけで「何に食われているか」が分かる計器
const cpuEma = { up: 0, terr: 0, map: 0, gint: 0, lab: 0, ov: 0, total: 0 };
const cpuAcc = { up: 0, terr: 0, map: 0, gint: 0, lab: 0, ov: 0 };
let cpuMax = 0;
// ?hud=1 の「遅いフレーム」の帳（2026-11-07 Galaxy：frame1 の後に 4〜5 s 止まる＝lab の中か GPU 待ちか、どのパイプラインを頼んだ直後か、を USB 無しで読む）：
//   slowFrames＝worker の 1 フレームが 300 ms を超えた最初の 12 枚（絶対時刻・部位別 ms・そのフレームで作ったパイプライン）／pipesLate＝frame1 の後に作ったパイプライン（label・ms・絶対時刻）
const SLOW_FRAME_MS = 300, SLOW_FRAMES_MAX = 12, PIPES_LATE_MAX = 40;
const slowFrames: Array<{ at: number; ms: number; up: number; terr: number; map: number; gint: number; lab: number; ov: number; pipes: string[] }> = [];
const pipesLate: Array<{ label: string; ms: number; at: number }> = [];
let pipeSeen = 0, framesDrawn = 0;   // 窓（HUD 送信間隔）内の最長フレーム（worker CPU）
const cpuNow = () => (memOn ? performance.now() : 0);   // hudFrames＝FPS用の窓内実描画枚数・hudGpuName＝GPU名（backend確定時に一度採取）
// ?nobld=1（init.noBld）＝基図建物の3D押し出しだけを伏せる診断ノブ：壁面ちらつきが「基図×PLATEAUの二重壁」か
// 「PLATEAU内部/地形」かを一発で二分する（消えれば前者＝マスクの穴を追う・残れば後者）。
let noBld = false;
let drawHudOn = false, drawHudLast = 0;   // ?drawhud=1＝描画実績HUD（実機で「背景が黒」の犯人を CPU/GPU に二分する計器）
// GPU 実時間（EXT_disjoint_timer_query_webgl2）：CPU発行が0.1msでも ema が33ms＝「GPUが重い」のか
// 「rAF/合成のカデンス」なのかを切り分ける本丸。map/gint を兄弟スパンで計測（TIME_ELAPSED は入れ子不可）。
let tqExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
const tqPending: { q: WebGLQuery; tag: string }[] = [], tqSum: Record<string, number> = {}, tqN: Record<string, number> = {};
function tqSpan(tag: string, fn: () => void) {
	if (!tqExt || tqPending.length > 60) { fn(); return; }   // 結果詰まり時は計測を落とす（本業を止めない）
	const q = glRef!.createQuery();
	glRef!.beginQuery(tqExt.TIME_ELAPSED_EXT, q);
	fn();
	glRef!.endQuery(tqExt.TIME_ELAPSED_EXT);
	tqPending.push({ q, tag });
}
function tqPoll() {
	// WebGPU 経路：renderer 内蔵の timestamp-query（pass単位・非同期回収）を同じ給餌口へ流す。
	// GL の tqExt と排他（バックエンドはどちらか一方）＝以降の EMA/格付け/perf 行が両バックエンド共通で回る。
	if (renderer && renderer.tqTake) {
		const r = renderer.tqTake();
		if (r) for (const e of r) tqFeed(e.tag, e.ms);
	}
	while (tqPending.length) {
		const { q, tag } = tqPending[0];
		if (!glRef!.getQueryParameter(q, glRef!.QUERY_RESULT_AVAILABLE)) break;
		const ns = glRef!.getQueryParameter(q, glRef!.QUERY_RESULT);
		glRef!.deleteQuery(q);
		tqPending.shift();
		if (!glRef!.getParameter(tqExt!.GPU_DISJOINT_EXT)) tqFeed(tag, ns / 1e6);
	}
}
// GPU 実測1本ぶんの給餌（両バックエンド共通の合流点：GL=tqPoll のクエリ回収／WebGPU=renderer.tqTake）。
function tqFeed(tag: string, ms: number) {
	tqSum[tag] = (tqSum[tag] || 0) + ms; tqN[tag] = (tqN[tag] || 0) + 1;
			// GPU格付け（スピードビニング）：物差しは純GPU時間＝ディスプレイ非依存（壁時計dtはvsync量子化＝
			// 30Hzモニタでは常に33ms＝速いGPUでも永遠に「遅い」判定。動的解像度も同じ壁時計で30Hz環境では
			// 移動中必ず縮むため resIdx をゲートに使うと恒久falseになる＝両方実測で確認。この計器だけが本丸）。
			// 解像度段で正規化（ms/res²＝フル解像度換算。頂点負荷はピクセルに比例しない＝過大見積り側＝昇格が保守的）。
			// フル換算<17ms を60サンプル維持＝fast＝main が静止時の手前詳細化(IDLE_TILE_PX)を許可。>24ms＝即降格
			//（詳細化は真っ先に切る贅沢品）。17〜24msの中間帯は現状維持（ヒステリシス＝境目マシンの点滅防止）。
			// M1+dpr2級は重いビューで自然に落選、軽いビューでは昇格＝機種名簿でなくビュー込みの実力で決まる。切替時だけ通知。
			// 動的解像度用（現解像度の実コスト・map/gint別に追う）。非対称ゲイン＝重くなる方向は即応
			//（軽ビュー→重ビューのズームで降段が遅れてガクつかない）、軽くなる方向はゆっくり（単発の谷で暴れない）。
	if (resProbe && drawnN >= resProbe.from) { if (tag === "map") { resProbe.mapS += ms; resProbe.mapN++; } else if (tag === "gint") { resProbe.gintS += ms; resProbe.gintN++; } }   // 降段の後の画の素の GPU 時間（効き目の確かめ）
	if (tag === "gint") {
		gintEmaRaw = gintEmaRaw ? gintEmaRaw + (ms - gintEmaRaw) * (ms > gintEmaRaw ? 0.3 : 0.1) : ms;
	}
	if (tag === "shadow") shadowEmaRaw = shadowEmaRaw ? shadowEmaRaw + (ms - shadowEmaRaw) * (ms > shadowEmaRaw ? 0.3 : 0.1) : ms;
	if (tag === "map") {
		const s = RES_STEPS[resIdx], msFull = ms / (s * s);
		gpuEmaRaw = gpuEmaRaw ? gpuEmaRaw + (ms - gpuEmaRaw) * (ms > gpuEmaRaw ? 0.3 : 0.1) : ms;
		gpuEma = gpuEma ? gpuEma + (msFull - gpuEma) * 0.1 : msFull;
		if (gpuEma < 17) {
			if (++gpuFastStreak >= 60 && !gpuFast) { gpuFast = true; self.postMessage({ type: "gpuTier", fast: true }); console.log(`[render] GPU tier fast (map-normalized ${gpuEma.toFixed(1)}ms) = idle near-detail allowed`); }
		} else {
			gpuFastStreak = 0;
			if (gpuFast && gpuEma > 24) { gpuFast = false; self.postMessage({ type: "gpuTier", fast: false }); console.log(`[render] GPU tier slow (map-normalized ${gpuEma.toFixed(1)}ms) = near-detail off`); }
		}
	}
}

// WebGL2 バックエンドの起動：renderer＋gint＋timer query＋標高(terrain)。レンダラ本体は ortho-core/gl を dynamic import
// （WebGPU 経路と同じ形＝init は非同期・その間のメッセージは initQueue へ待避）。
// GL 初期化失敗（WebGL2不可・GPUブロックリスト等）は黙って死なず main へ通知＝案内を出させる。
async function bootWebGL(m: RwMsg) {
	let createRenderer, createGintLayer;
	bootStage = "awaiting gl import";
	try { ({ createRenderer, createGintLayer } = await import("@ortho-earth/core/gl")); bootMarks.import = bootEp(); }
	catch (err) { postMessage({ type: "glfail", error: "gl backend import failed: " + String(err && (err as Error).message || err) }); return; }
	try { renderer = createRenderer(canvas!, { powerPreference: powerPreference(), clipK: m.clipKGl, noMD: !!m.noMultiDraw, msaa1: !!m.msaa1, lowMem: !!m.lowMem, meshLod: m.meshLod, meshLodZ: m.meshLodZ, meshLodZ0: m.meshLodZ0, meshRange: m.meshRange, quad4: m.quad4 !== false, terrLod: m.terrLod !== false, terrSync: !!m.terrSync, requestDraw: () => { dirty = true; armRaf(); } }) as unknown as RenderBackend; }   // lowMem＝地面アトラスの寸法（1024²／2048²）・quad4＝線の 4 頂点（perf plan P3・?quad4=0 で旧）
	catch (err) { postMessage({ type: "glfail", error: String(err && (err as Error).message || err) }); return; }
	bootMarks.renderer = bootEp();
	console.log(`[render] multi_draw ${renderer.md ? "enabled (tiles GPU-resident)" : "absent (CPU merge fallback)"}`);
	glRef = canvas!.getContext("webgl2");                 // 同一コンテキストが返る＝isContextLost() の監視用
	// 喪失を即座に知る（2026-11-18）：フレームの末尾の isContextLost() だけだと、rAF が止まった・描画が例外で抜けた時に気づけない（メモリ不足の機の「黙って止まる」）
	(canvas as unknown as EventTarget).addEventListener?.("webglcontextlost", () => { if (!sentCtxLost) { sentCtxLost = true; console.warn("[render] webglcontextlost"); postMessage({ type: "contextlost", why: "webglcontextlost" }); } });
	// gint（知性の層）＝renderer と同一コンテキストに同居。描画は frame() が renderer.draw の直後に
	// 同じ glCam で1パス＝地図と同フレーム同カメラ（別canvas時代の「1フレーム級遅れて泳ぐ」の根治）。
	gint = createGintLayer(glRef!, { requestDraw: () => { dirty = true; kick(); }, quad4: m.quad4 !== false }) as GintEngine;
	// timer query は perf HUD 専用から常時初期化へ＝GPU格付け（スピードビニング）の物差しに使う。
	// 非対応環境（Safari等）は null＝格付けが立たない＝手前詳細化オフの安全側。
	tqExt = glRef!.getExtension("EXT_disjoint_timer_query_webgl2");
	const dbg = glRef!.getExtension("WEBGL_DEBUG_RENDERER_INFO") || glRef!.getExtension("WEBGL_debug_renderer_info");
	hudGpuName = String(glRef!.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : glRef!.RENDERER) || "");   // ?hud=1 状態盤に出すGPU名（perfログとも共有・落ちの端末特定に使う）
	if (perfOn) console.log(`[perf] backend=webgl2 gpu="${hudGpuName}" timerQuery=${!!tqExt}`);
}
// 標高アトラスの部品（init の材料と DEM から）。起動時か、terrain:false の地図に初めて DEM が来た時（terrLazyInit）に作る
let terrLazyInit: RwMsg | null = null, demRemoteN = 0;
// タイル単位の地面（2026-12-02・docs/design/healpix.md §8）：標高の源が EqualTiles（type equaltiles-dem）で WebGPU の時だけ。地形（標高アトラス）と同じ読み口（sharedHpxDem）を使う＝同じタイルを 2 度取らない。
// 高さを頂点に焼いた RTIN を、ベクタのタイルと同じ番地で描く。既定（2026-12-17・旧＝確かめ用の旗 ?ground=tiles）
// 共通の worker（2026-12-10/11・Kenji「DEM も共通の worker で」「本来のプール」）：頁の main が共通の列への口（1 本）と worker の本数を "groundPorts" で渡す。
// 届いていれば標高の窓口は別の ground worker を作らず、この口へ頼む（1 組だけ＝最初の窓口が使う。2 つ目からは今までどおり ground worker）
let poolPorts: { ports: MessagePort[]; n: number } | null = null, poolN = 0;
function groundSpawner(n: number): { spawn: (i: number) => HpxGroundWorkerLike | null; workers: number } {
	const pp = poolPorts;
	if (!pp || !pp.ports.length) return { spawn: () => spawnHpxGroundWorker(), workers: n };
	poolPorts = null; poolN = pp.n;
	return { spawn: i => i === 0 ? hpxGroundPortLike(pp.ports[0]) : null, workers: 1 };   // 1 本の口＝main の共通の列（何本の worker で作るかは main が決める）
}
let ground: HpxGround | null = null, groundRemote: HpxGroundRemote | null = null, groundWant = false, groundUrl = "", groundLowMem = false, groundErr = 0, groundWorkers = 2, groundLanes = 0, groundMinZ = 6.5, groundBack = true;
function syncGround(dem: unknown) {
	const d = dem as { type?: string; url?: string; maxOrder?: number; coarseFirst?: boolean; resident?: number } | null | undefined;
	const url = groundWant && backendName === "webgpu" && renderer && d?.type === "equaltiles-dem" && typeof d.url === "string" ? d.url : "";
	if (url === groundUrl) return;
	ground?.clear(); ground = null; groundRemote?.dispose(); groundRemote = null; groundUrl = url;
	// 作る仕事は別の worker（既定 2 本・低メモリは 1 本・?groundworker=0 で描画のスレッドへ戻す）。worker を作れない環境は描画のスレッドで作る
	// 標高アトラスの読み口が既に worker の窓口（demRemoteOn）なら、同じ worker・同じ控えを使う＝同じ標高タイルを 2 度復号しない
	const sharedRemote = url ? (sharedHpxDem(url, { lowMem: groundLowMem }) as { remote?: HpxGroundRemote }).remote ?? null : null;
	if (url && groundWorkers > 0 && !sharedRemote) { const g = groundSpawner(groundWorkers); groundRemote = remoteHpxGroundDem(g.spawn, new URL(url, self.location.href).href, { lowMem: groundLowMem, workers: g.workers }); }
	const gr = sharedRemote ?? groundRemote; groundLanes = poolN || (gr?.workers ?? 0);   // 共通の列の時は worker の本数（同時に頼む数の目安）
	// coarseFirst（月の頁）＝欲しいタイルの本物が出来るまで、常駐の段の標高だけで作った仮の地面を出す（陰影も地面の 1 枚から＝太陽光 OFF でも平らにならない・2026-12-22 Kenji）
	const coarseOrder = d?.coarseFirst === true && Number.isInteger(d.resident) ? d.resident! : null;
	if (url) ground = createHpxGround({ coarseOrder, dem: gr ?? sharedHpxDem(url, { lowMem: groundLowMem }), ...(gr ? { concurrency: groundLanes * 2 } : {}), minZoom: groundMinZ, prefetchParents: groundBack, prefetchWaitMs: 400, renderer: renderer!, requestDraw: () => { dirty = true; kick(); reElevLabelsSoon(); }, ...(groundErr > 0 ? { errorPx: groundErr } : {}), maxOrder: Number.isInteger(d!.maxOrder) ? d!.maxOrder : null, onError: e => console.warn("[ground] patch failed", (e as Error)?.message ?? e) });
	dirty = true;
}
// 注記の標高の付け直し：注記は届いた時に 1 度だけ標高を引く（applyLabels・vtLabels）＝地形のセルが後から届くと、標高 0／粗い段のまま置かれて道の名が道から外れた
// （2026-12-02・実機の確かめで露見：線の高さを焼くとタイルが少し遅れて届き、その時だけ注記の位置が正しかった）。地形が動いた少し後に、まとめて引き直す
let labelElevT: ReturnType<typeof setTimeout> | null = null;
function reElevLabelsSoon() {
	if (labelElevT !== null) return;
	labelElevT = setTimeout(() => { labelElevT = null; if (!(cam && terrain && labelLayer)) return; let ch = false;   // 変わった時だけ描き直す（変わらないのに描くと、描画 → 地形の描き直しの頼み → 付け直し…と回り続ける）
		labelLayer.setElev(L => { const h = elevAt(L.anchor[0], L.anchor[1], cam!); if (Math.abs(h - (L.elev || 0)) > 0.5) ch = true; return h; });
		if (ch) { dirty = true; kick(); } }, 500);
}
// 引いた世界（世界帯）の基底＝EqualTiles の標高（HEALPix）の段彩の絵（2026-12-03・docs/design/healpix.md §9）。
// 基底の 12 面（Norder 0 のタイル 12 枚）を地形と同じ読み口（sharedHpxDem＝同じ worker・同じ控え）で取り、段の色の絵にして描き手へ 1 度渡す（set("hpxHypso")）。
// 届くまでは海の色だけ（気候場の全球ハイプソを一瞬も出さない）。束に Norder 0 が無い・取れない＝外して今までの全球ハイプソへ戻す
// 出来上がった絵（地図の色の段）を頁へ渡す口（"hpxHypsoGet"）＝Equal Earth が同じ絵を基図に使う（Kenji 2026-12-04「EE の基図を 3D の z>2 の絵と合わせて」）。
// undefined＝まだ作っている（答えを待たせる）・null＝無い（束に Norder 0 が無い・WebGPU でない・取れない）
type HpxHypsoPic = { width: number; height: number; size: number; gutter: number; cell: number; levels: Uint8Array[] };
let hpxHypsoPic: HpxHypsoPic | null | undefined = null;   // 地図の色の段だけの控え（4×3・粗い写しつき・約 18 MB）
const hpxHypsoAsk: number[] = [];
/** 地図の色の段だけ（写実の段つき＝4×6 の絵は上半分）を写して返す */
function hpxHypsoMapColours(a: ReturnType<typeof buildHpxHypsoAtlas>): HpxHypsoPic {
	const half = a.rows === 6;
	return { width: a.width, height: half ? a.height / 2 : a.height, size: a.size, gutter: a.gutter, cell: a.cell, levels: a.levels.map(l => half ? l.slice(0, l.length / 2) : l.slice()) };
}
function answerHpxHypso(id: number): void {
	const a = hpxHypsoPic, data = a ? { ...a, levels: a.levels.map(l => l.slice()) } : null;   // 写しを渡す（控えは次に開く時のために残す）
	postMessage({ type: "hpxHypso", id, data }, data ? data.levels.map(l => l.buffer) : []);
}
// 最初に地球を出す時、陸の色（基底 12 面の段彩）が届くまで地球を描かない（2026-12-12・Kenji「一番最初に地球を出すときに、下地なしは出したくないので、最低限は先読みしておきましょう」）。
// 開いた直後の 0.5〜1 秒、海だけの灰色の玉が出ていた。待つのは最初の 1 回だけ・最長 HYPSO_HOLD_MS（取れなくても出す）
const HYPSO_HOLD_MS = 4000;
let hypsoHoldUntil = 0;
function startHpxHypso(o: NonNullable<RwMsg["hpxHypso"]>, lowMem: boolean) {
	const r = renderer!, opt: HpxHypsoOptions = { ramp: o.ramp, land: o.land, sea: o.sea, seaRamp: o.seaRamp, opacity: o.opacity, shade: o.shade };
	hpxHypsoPic = undefined;
	if (!bootMarks.draw0) hypsoHoldUntil = performance.now() + HYPSO_HOLD_MS;   // まだ 1 度も描いていない時だけ待つ
	const give = (a: ReturnType<typeof buildHpxHypsoAtlas> | null, final = true) => {
		if (renderer !== r) return;
		if (final) hypsoHoldUntil = 0; r.set("hpxHypso", a && o.real?.zoom ? { ...a, realZoom: o.real.zoom } : a); dirty = true; kick();
		if (final) { hpxHypsoPic = a ? hpxHypsoMapColours(a) : null; for (const id of hpxHypsoAsk.splice(0)) answerHpxHypso(id); }
	};
	// 写実の色の材料＝気候場の絵（乾燥度・極地）。取れなければ緯度からの近似で作る
	const clim = o.real?.clim ? fetch(o.real.clim).then(r => r.ok ? r.blob() : Promise.reject(new Error(`HTTP ${r.status}`))).then(b => createImageBitmap(b)).then(bm => {
		const cv = new OffscreenCanvas(bm.width, bm.height), cx = cv.getContext("2d", { willReadFrequently: true })!;
		cx.drawImage(bm, 0, 0); bm.close();
		return { data: cx.getImageData(0, 0, cv.width, cv.height).data, width: cv.width, height: cv.height };
	}).catch(e => { console.warn("[hpxHypso] climate field not loaded — real colours use the latitude approximation", (e as Error)?.message ?? e); return null; }) : Promise.resolve(null);
	give(buildHpxHypsoAtlas([], 2, { ...opt, gutter: 2 }), false);
	const dem = sharedHpxDem(o.url, { lowMem });
	let tries = 0;
	const load = async () => {
		const ix = await dem.index();
		if (ix.minOrder > 1) { console.warn(`[hpxHypso] the elevation bundle has no Norder 0 or 1 tiles (minOrder ${ix.minOrder}) — using the standard world hypso`); give(null); return; }
		// 段飛ばしの束（minOrder 1）は Norder 0 を持たない＝Norder 1 の子 4 枚の平均で組む（2026-12-11・試し焼きの z6 で海底の起伏が消えていた）
		const tiles = ix.minOrder === 0 ? await Promise.all(Array.from({ length: 12 }, (_, f) => dem.tile(0, f)))
			: await Promise.all(Array.from({ length: 12 }, async (_, f) => { const ch = await Promise.all([0, 1, 2, 3].map(i => dem.tile(1, f * 4 + i))), W1 = ch.find(c => c)?.W; const h = W1 ? hpxParentDem(ch.map(c => c && c.W === W1 ? c.h : null), W1) : null; return h ? { h, W: W1! } : null; }));
		const W = tiles.find(t => t)?.W;
		if (!W) throw new Error("no Norder 0 tile");
		give(buildHpxHypsoAtlas(tiles.map(t => t && t.W === W ? t.h : null), W, o.real ? { ...opt, real: { clim: await clim, shade: o.real.shade } } : opt));
		console.log(`[hpxHypso] world base = EqualTiles hypso (Norder 0 · ${tiles.filter(t => t).length}/12 faces · ${W}px${o.real ? " · real colours" : ""})`);
	};
	const run = (): void => { load().catch(e => { if (++tries <= 3) setTimeout(run, 2000 * tries); else { console.warn("[hpxHypso] failed — using the standard world hypso", (e as Error)?.message ?? e); give(null); } }); };
	run();
}
const makeTerrain = (m: RwMsg, dem: TerrainOptions["dem"] | undefined): RwTerrain => createTerrain({
	renderer: renderer!, requestDraw: () => { dirty = true; kick(); reElevLabelsSoon(); },
	exag: m.terrainExag!, earthM: m.earthM!, apiUrl: m.apiUrl, lowMem: !!m.lowMem, noMixed: !!m.noMixed, noFar: !!m.noFarTerr, hpx: m.hpxTerr === 2 ? 2 : !!m.hpxTerr, hpxFloor: !!m.hpxFloor, noNear: !!m.noNearTerr, r01Zoom: m.r01Zoom! > 0 ? m.r01Zoom : undefined,
	gMax: m.gmax || null,   // 計器 c（perf plan §1）＝?gmax=N＝地形メッシュ格子の天井（P4 の上限見積り）
	dem: dem || null,   // 外来の標高タイル（raster-dem・#36）＝R01 のセルを上書き（main の map.setTerrain・?dem=）
	dtm: m.dtm || null,   // 裸地標高(DTM)の申告＝main が packages/jp/src/dtm.ts から渡す（接地リフトと失効判定の根拠）
	groundTiles: zoom => !!ground && zoom >= groundMinZ,   // 地面をタイルごとに描いている間、アトラスは粗い段だけ（近景は地面のタイルが担う）
	onPending: (count, range, stat) => postMessage({ type: "elevPending", count, range, stat }),   // stat＝ローダ状態の自己申告（沈黙死の可視化）
});
// 頁の main の EqualTiles の標高の口（陰影・段彩の材料＝mercatorTile）を、地形と同じ ground worker の同じ控えへつなぐ（2026-12-02・実機：main の標高の時間のほぼ全部が陰影の材料作り＝開く時 6.6 秒・動かす間 3.6 秒〈CPU 4 倍絞り〉）。
// 読み口が worker の窓口でない（?groundworker=0 ／ worker を作れない）時は、このスレッドで答える＝main では読まない
let hpxPortsReady = false; const hpxPortQ: RwMsg[] = [];
function attachHpxPort(m: RwMsg) {
	const port = m.port as MessagePort;
	const d = sharedHpxDem(m.url as string, { lowMem: !!m.lowMem }) as { remote?: HpxGroundRemote };
	if (d.remote) d.remote.attach(port); else serveHpxGroundPort(port);
}
// バックエンド確定後の共通仕上げ：標高(terrain)＋scene worker 直結ポート＋能力表明＋描画ループ開始。
function finishInit(m: RwMsg) {
	// 標高アトラス：fetch(altpbf自前worker)・視野→セル範囲計算・ダウンサンプルまで全部ここで完結させ、
	// main には触れさせない（postMessage/main側CPUを丸ごと排除）。DOM(読込インジケータ)だけ main へ通知。
	// terrain モジュールは renderer.set 契約のみ＝バックエンド非依存（webgpu Phase 2 で elev* を実装済み）。
	// ?noterr=1 ＝標高を丸ごと停止する A/B 計測ノブ（terrain=null＝以後の全参照が null ガードで平面へ）。
	// opts.terrain:false（terrLazy・公式例の門 段 2）＝ここでは作らず、main の setTerrain の DEM が来た時に作る（MapLibre と同じ「setTerrain まで平ら」）
	groundWant = !!m.groundTiles && !m.noTerr; groundLowMem = !!m.lowMem; groundErr = Number(m.groundErr) || 0; groundMinZ = Number.isFinite(m.groundMinZ) && m.groundMinZ! >= 0 ? m.groundMinZ! : 6.5; groundBack = m.groundBack !== false; groundWorkers = m.groundWorkers === 0 ? 0 : m.groundWorkers! > 0 ? Math.min(4, m.groundWorkers!) : m.lowMem ? 1 : 2;
	// EqualTiles の標高の復号と標本化（標高アトラスのセル・1 点の標高）を別の worker へ（2026-12-02・実機：寄せた直後に描画のスレッドの 600〜990 ms を占め、490〜590 ms のコマを作っていた）。
	// このスレッドの「分け合う読み口」を worker の窓口に替える＝地形（terrain.ts → hpxdem-src.ts）も地面も同じ worker の同じ控えを使う。?demworker=0＝今までどおりこのスレッドで読む（?groundworker=0 も同じ）
	if (groundWorkers > 0 && m.demWorker !== false) setSharedHpxDemFactory((url, o) => {
		const g = groundSpawner(groundWorkers), r = remoteHpxGroundDem(g.spawn, new URL(url, self.location.href).href, { lowMem: !!o.lowMem, workers: g.workers });
		if (r) demRemoteN = r.workers;
		return r ? hpxDemOfRemote(r) : null;   // worker を作れない＝このスレッドで読む
	});
	hpxPortsReady = true; for (const q of hpxPortQ.splice(0)) attachHpxPort(q);
	if (!m.noTerr) terrain = makeTerrain(m, m.dem);
	else if (m.terrLazy) terrLazyInit = m;
	syncGround(m.dem);
	if (m.hpxHypso && backendName === "webgpu" && renderer) startHpxHypso(m.hpxHypso, !!m.lowMem);   // 引いた世界の基底＝EqualTiles の段彩の絵（WebGPU のみ）
	// 全球の床（WORLD_ATLAS＝焼き済み 1 本 3.25MB・初回のみ＝以後IDB常備）を起動の山が過ぎた頃に先読み＝
	// 低ズームの地球ぐるぐるで陰影が最初から途切れない（z1-4を塗る前提の仕込み）。
	// アトラスが無い時の退避（R90 8枚・55MB）は terrain 側＝低メモリ端末はそこで見送る（デモ序盤の裏でデコードの山を作らない）。
	if (terrain) setTimeout(() => terrain!.prefetchWorld(), 6000);
	// 画像タイル層＝renderer の契約（rasterTex/rasterMesh/setRasterDraws）だけで動く＝バックエンド非依存。main へは rasterInfo/rasterError/rasterPending（未着）を通知
	raster = createRaster({ renderer: renderer!, requestDraw: () => { dirty = true; armRaf(); }, lowMem: !!m.lowMem, post: msg => postMessage(msg), hpxConc: m.demConc ?? null });
	// gint の面（3D）＝地面アトラスへ焼く（RTT ドレープ統合・2026-09-21）。gint は後から差し替わり得る（context lost）＝変数を都度読む
	if (renderer!.setGroundHook) renderer!.setGroundHook((cam, t) => gint?.bakeFaces ? gint.bakeFaces(cam, t) : 0, () => gint?.bakeSig ? gint.bakeSig() : "", () => !!gint && (gint.bakeAny ? gint.bakeAny() : true));   // 戻り値＝焼いた層数（drawhud gndFaces）
	if (renderer!.lost) renderer!.lost.then(info => {   // WebGPU の device lost＝WebGL の contextlost と同じ扱いで main が立て直す
		if (info?.reason === "destroyed") return;   // 自分で畳んだ（dispose）＝喪失ではない
		if (!sentCtxLost) { sentCtxLost = true; console.warn("[render] GPU device lost:", info && info.message); postMessage({ type: "contextlost", why: String(info && info.message || "device lost").slice(0, 300) }); }
	});
	if (m.scenePort) {
		m.scenePort.onmessage = (ev: MessageEvent<ScenePortMessage>) => {                  // scene worker から直結：main を経由しない geometry
			sceneMsgN++;
			if (!bootMarks.firstScene) { bootMarks.firstScene = bootEp(); if (sentFrame1) postMessage({ type: "bootMark", k: "firstScene", t: bootMarks.firstScene }); }   // 最初の geometry が届いた（タイルの取得・解読を含む）＝frame1 より後なら単独で main へ
			const d = ev.data;
			if (d.type === "relayCtl") { relayRecvN++; dispatch({ data: d.msg as RwMsg }); return; }   // iOS轍の中継路＝制御を同じディスパッチャへ（initQueue順序保証も共通）
			// multi_draw 系（grow/up/dl）は FIFO＝dl（draw list）が up（タイルブロック転送）を追い越すと
			// 未転送レンジを描いてゴミが出る。fallback の scene は従来どおり slot 毎に最新だけ。
			if (d.type === "up" || d.type === "grow" || d.type === "dl") {
				mdInbox.push(d);
				// 同じ slot の未適用 fallback scene は dl より古い（同一ポートの FIFO）＝捨てる。scene worker は mode（下）が
				// 届くまで fallback の scene を送る＝起動直後は scene→dl の順に来得る。両方が同じフレームに溜まると
				// drainUploads が dl（新）→ scene（旧）の順に当てて古い scene が勝ち、dl の ack（dlApplied）で main は
				// 「載った」と信じたまま＝静止中は永久に欠けた基図（2026-09-25・T3。worker が詰まると出る＝SwiftShader の
				// snapshot readPixels で 3/4 再現・実機でも起動直後の長いフレームで起こり得る）
				if (d.type === "dl") sceneInbox.delete(d.slot);
			}
			else sceneInbox.set(d.slot, d.scene);        // 貯めるだけ＝適用は drainUploads（1件/フレーム・slotごと最新だけ＝ズーム中の中間版は上げずに捨てる）
			dirty = true; kick();
		};
		// renderer の能力表明＝scene worker のモードを確定させる（multi_draw か CPU merge フォールバックか）
		ptActive = !!renderer!.pt && !m.noPt;
		m.scenePort.postMessage({ type: "mode", md: renderer!.md, maxDraws: renderer!.mdMax, mdDash: !!renderer!.mdDash, bldBase: backendName === "webgpu", pt: ptActive, perf: perfOn });   // perf＝計器 b（scene worker の merge 行）・pt＝paint 表の (b) 類（?pt=0＝焼いた色）
	}
	armRaf();                                            // worker 自前の描画ループ開始（rAF一元武装＋飢餓ポンプ併走）
}

let initQueue: RwMsg[] | null = null;   // WebGPU 非同期init中に届いたメッセージの待避列（backend確定後に元の順で再投入＝取りこぼさない）
let bootStage = "pre-boot";   // iOS診断：initチェーンの里程標（どこで止まったかを beat で可視化）
let backendName = "webgl2";
let ptActive = false;   // 描き手が paint 表の (b) 類を読む（GL2 の md・?pt=0 でない）＝frame1 で main へ（setPaintProperty の地物を読む値の速い道）
// ⚠iOS WebKit の轍（2026-08-02 実機確定）：module worker でグローバル onmessage を「読む」と関数が返らず、
// onmessage({data}) の手動呼び出しが TypeError で silently 死ぬ（イベント経由の配達は正常・macOS は getter 正常）。
// ＝自前の関数参照 dispatch を正とし、全ての合成配達（relay/BC/ctrlPort/再投入）は dispatch を呼ぶ。
const dispatch = (e: { data: RwMsg }) => {
	const m = e.data;
	if (m.type === "groundPorts") { poolPorts = { ports: m.ports ?? [], n: Number(m.n) || 4 }; return; }   // 共通の worker への口＝init の待避列に入れない（finishInit が標高の窓口を作る前に要る）
	if (initQueue && m.type !== "init") { initQueue.push(m); return; }
	switch (m.type) {
		case "init":
			bootMarks.init = bootEp();
			if (m.ctrlPort) m.ctrlPort.onmessage = ev => dispatch(ev);   // iOS轍：直結postMessageはinit以降消える＝制御は全部このポート経由（同じディスパッチャ＝initQueue順序保証も共通）
			terrCoarse = m.terrCoarse || 0;
			selCss.on = !!m.selCss;
			if (m.tiltLod) Object.assign(tiltLod, m.tiltLod);
			rangeCacheFlag.on = m.rangeCache !== false;   // ?tilecache=0
			if (m.gintTier! > 0) tierFlag.minEdges = m.gintTier!;   // ?ginttier=N
			if (m.drawStat) installDrawStat(); gintCull.back = m.gintBack !== false; gintDbg.noLines = m.gintDbg === "nolines"; gintDbg.noDepth = m.gintDbg === "nodepth"; gintDbg.noFrag = m.gintDbg === "nofrag"; gintDbg.flatFs = m.gintDbg === "flatfs"; gintLod.moveBias = m.gintLodMove! > 0 ? Math.min(20, m.gintLodMove!) : 0;   // ?gintdbg=（診断）
			setPowerPreference(m.power);   // GPU の選び方（既定 high-performance）＝この worker で作る WebGPU／WebGL も main と同じ希望で
			if (m.ell) setEllipsoid(true);   // 楕円体（?ell=1）＝renderer/terrain 生成より前に（camera.js のモジュール状態＝この worker 文脈でも main と同値に）
			canvas = m.canvas!;                                   // GL/GPU 用 OffscreenCanvas
			labelCanvas = m.labelCanvas!;                         // ラベル用 OffscreenCanvas（2D）＝バックエンド非依存
			labelGpuCanvas = m.labelGpuCanvas ?? null;
			labelLayer = createLabelLayer(labelCanvas, { shieldFor, elevBase: m.elevBase, ...(m.lineFlatPx !== undefined ? { lineFlatPx: m.lineFlatPx } : {}), ...(labelGpuCanvas ? { sinkWrap: b => (textSink = createGpuTextSink(b)) } : {}) });   // lineFlatPx＝潰れた道の名を消す高さ（?flat=・無指定＝注記層の既定）
			labelLayer!.setClock(clockA);   // 時計の基準が注記層より先に届いていた時
			textSink?.setGlyphBudget(m.glyphMs || 0);
			if (m.fontWarm === 2) { bootDur.fontWarmMs = warmFonts(); bootMarks.fontwarm = bootEp(); }
			// fontWarm=1（既定）：注記は main の温めが済む合図（fontsReady）まで描かない＝最初の絵が OS の書体の読み込み（冷えた Android で数秒）を待たない。
			// 合図が来ない事故（worker を作れない等）は 15 秒で解除＝注記が永久に出ないことはない
			if (m.fontWarm === 1) { labelsWait = true; setTimeout(() => { if (labelsWait) { console.warn("[render] fontsReady did not arrive in 15 s = drawing labels anyway"); openLabels(); } }, 15000); }   // ?fontwarm=2＝この worker で先に書体を温める（冷えた端末の最初の字焼きの数秒を frame1 の前へ・ms は boot 行へ）
			if (m.glyphDb && labelGpuCanvas) glyphStore = createGlyphStore(() => Cache("GIS/glyph"), `${SDF_VER}|${navigator.userAgent}`);   // 読み込みは裏で＝来るまでに頼まれた字は従来どおり焼く   // ?glyphms=N＝字を焼く予算（ms/フレーム）＝起動の注記 1 フレーム 1.4 秒（タブレット）を数フレームに分ける計器（0＝従来）
			elevBase = m.elevBase || 0; elevEarthM = m.earthM || 0;   // オーバーレイの地形リフト・3D ピンの高さ（上の overlayFrame）
			perfOn = !!m.perf;
			shedOn = !!m.meshShed;
			liteMove = m.meshLiteMove! > 0;
			if (m.meshShedMax! > 0) { let bi = 1; SHED_STEPS.forEach((v, i) => { if (i && Math.abs(v - m.meshShedMax!) < Math.abs(SHED_STEPS[bi] - m.meshShedMax!)) bi = i; }); shedMax = bi; }   // ?meshshedmax=12＝12 m の段で止める
			if (m.meshShedMs! > 0) SHED_MS = m.meshShedMs!;
			if (m.resMin! > 0 && m.resMin! < RES_STEPS[RES_STEPS.length - 1]) RES_STEPS.push(m.resMin!);   // ?resmin=0.4＝動的解像度の梯子に床の段を足す（塗りが床の端末の切り分け・2026-11-08 Mali-G615：メッシュの 40 ms は画素の塗り）
			if (m.moveRes! > 0 && m.moveRes! < 1) {   // ?moveres=0.75＝カメラが動いている間は最初からこの段（静止 RES_SETTLE_MS で 1 に戻る＝従来の復帰）
				let i = RES_STEPS.findIndex(v => v <= m.moveRes!); if (i < 0) i = RES_STEPS.length;
				if (RES_STEPS[i] !== m.moveRes) RES_STEPS.splice(i, 0, m.moveRes!);
				moveResIdx = i;
			}
			if (typeof m.resFix === "number" && m.resFix > 0) {   // ?res=0.7 等＝動的解像度をその段に固定（実機で「解像度を下げれば滑らかか」を切り分ける計器）
				const want = Math.max(0.25, Math.min(1, m.resFix));
				if (!RES_STEPS.some(v => Math.abs(v - want) < 0.01)) RES_STEPS.push(want);   // 梯子に無い値（?res=0.4）は段として足す＝旧＝一番近い段へ丸めて 0.7 になり、?bench の「resolution 0.4」が既定と同じ絵を測っていた（2026-11-16）
				let bi = 0; RES_STEPS.forEach((v, i) => { if (Math.abs(v - want) < Math.abs(RES_STEPS[bi] - want)) bi = i; });
				resIdx = bi; resFixed = true; scheduleRes();
			}
			stayProbe = m.stay ? 1 : 0;
			bakeLift = !!m.bakeLift;
			depthOk = !m.lowMem;   // LOW_MEM＝深度を作らない（#47・Air3 jetsam の型＝FBO/ImageBitmap の上乗せを持ち込まない）
			if (m.stay) {
				setInterval(() => postMessage({ type: "beat", n: frameTicks, pump: pumpTicks, dirty, hasCam: !!cam, hasRenderer: !!renderer, drawMsgN, sentFrame1, pongD, pongC, loopN, sceneMsgN, relayRecvN, pongB, bootStage, iqLen: initQueue ? initQueue.length : -1 }), 1000);
				setTimeout(() => { if (initQueue) { console.error("[render] initQueue stuck for 15s = force-releasing (diagnostic)"); const q = initQueue; initQueue = null; bootStage += "→force-released(" + q.length + ")"; for (const qm of q) dispatch({ data: qm }); } }, 15000);
				const lc = new MessageChannel();   // worker内ループバック＝message イベント配給そのものの生死
				lc.port1.onmessage = () => { loopN++; };
				setInterval(() => { lc.port2.postMessage(1); postMessage({ type: "pingReq" }); }, 500);
			}
			memWant = !!m.mem; memOn = true;   // 最初のフレームまでは常に計る（部位別の時間が boot の行に載る）＝frame1 の後に memWant へ戻す
			noBld = !!m.noBld;
			drawHudOn = !!m.drawHud;
			(self as RwSelf).__perfElev = perfOn;   // renderer の標高パイプライン計器（[elev] 行）を点灯
			(self as RwSelf).__perfScene = perfOn;   // 計器 b（perf plan §1）＝renderer.setScene の [scene] apply 行
			(self as RwSelf).__perfHitch = { elev: 0, scene: 0 };   // 引っ掛かり（4ms 超）の累計＝mem テレメトリで main へ（perf 旗の有無に依らず器は置く）
			// バックエンドの起動は両経路とも非同期（選んだ片方だけを dynamic import）＝その間のメッセージは initQueue へ
			// 待避し順序ごと再投入。WebGPU（?gpu=1）は adapter/device 取得も非同期・失敗（非対応・adapter無し）は WebGL2 へ
			// フォールバック。WebGL2 は ortho-core/gl の import のみが非同期（従来は同期起動だった・2026-09-14）。
			MESH_DRAIN_MS = m.meshDrain! > 0 ? m.meshDrain! : 0;   // ?meshdrain=MS（建物メッシュの小片の消化予算）
			initQueue = []; bootStage = "awaiting import";
			(m.gpu ? import("@ortho-earth/core/gpu")
					.then(({ createRendererGPU, createGintLayerGPU }) => (bootMarks.import = bootEp(), createRendererGPU(canvas!, { powerPreference: powerPreference(), adapterTries: m.gpuKnown || m.gpuOnly ? 6 : 2, noMD: !!m.noMultiDraw, noTQ: !!m.noTQ, noFade: !!m.noFade, noLx: !!m.noLx, msaa1: !!m.msaa1, lowMem: !!m.lowMem, meshChunk: m.meshChunk, meshLod: m.meshLod, meshLodZ: m.meshLodZ, meshLodZ0: m.meshLodZ0, meshRange: m.meshRange, meshCull: m.meshCull || 0, meshSort: !!m.meshSort, meshLiteFs: m.meshLiteFs || 0, meshFast: m.meshFast !== false, meshFastCull: m.meshFastCull ?? 1, elevCheap: !!m.elevCheap, lineDbg: m.lineDbg, nearClip: m.nearClip! > 0 && m.elevBase ? m.nearClip! * m.elevBase : 0, clipK: m.clipK, fx: m.fx || null, fragDepth: !m.noFragDepth, depthRZ: m.depthRZ !== false, gndFast: m.gndFast !== false, quad4: m.quad4 !== false, cpuElev: !!m.cpuElev, gpuLog: !!m.gpuLog, terrLod: m.terrLod !== false, shedFoot: m.shedFoot !== false, terrSync: !!m.terrSync, lazyPipes: !!m.lazyPipes, warmPipes: m.warmPipes || 0, warmPar: m.warmPar, gintWarm: m.gintWarm || 0, terrCoarse: m.terrCoarse || 0, terrCoarseAlways: !!m.terrCoarseAlways, flatVec: !!m.flatVec, lineElev: m.lineElev || 0, lineElevMove: m.lineElevMove || 0, gndHold: m.gndHold || 0, gndMipSep: !!m.gndMipSep, groundCol: m.groundCol !== false, groundAtlas: !!m.groundAtlas, onDeviceError: (kind: string, msg: string) => { if (kind === "oom") postMessage({ type: "gpuOom", msg: msg.slice(0, 300) }); }, requestDraw: () => { dirty = true; armRaf(); } }) as unknown as Promise<RenderBackendGPU>).then(r => {
						renderer = r; backendName = "webgpu"; bootStage = "renderer ready"; bootMarks.renderer = bootEp(); if (r.boot) Object.assign(bootDur, r.boot); hudGpuName = String(r.gpuInfo || "");   // ?hud=1 状態盤のGPU名
						aaDyn = !m.msaa1 && !m.msaa4;   // 遷移時AA（?msaa=0＝常時1x／?msaa=1＝常時4x のときは固定＝無効）
						// iOS Safari 診断：gint のパイプライン生成も検証スコープで包み、frame1 後にまとめて main へ転写
						r.device.pushErrorScope("validation");
						setTimeout(() => {
							r.device.popErrorScope().then(e => { if (e) { r.gpuErrors.push("gint init validation: " + e.message); console.error("[gpu] gint init validation:", e.message); } }).catch(() => {});
							setTimeout(() => { if (r.gpuErrors.length) postMessage({ type: "drawErr", msg: "GPU diagnostics " + r.gpuErrors.length + " issue(s): " + r.gpuErrors.slice(0, 4).join(" | "), stack: r.gpuErrors.join("\n").slice(0, 800) }); }, 2500);
						}, 400);
						// gint（知性の層）＝renderer の frame（開いたエンコーダ）へ自分の render pass を足す＝1canvas統合の WebGPU 形。
						if (textSink && labelGpuCanvas) try { const gt = createGpuText(r.device as unknown as GPUDevice, labelGpuCanvas, undefined, glyphStore); textSink.attach(gt); r.set("text", gt); textInPass = !!r.textSplit; console.log("[render] text=gpu (label glyphs on WebGPU" + (textInPass ? ", in the map pass at style layer positions)" : ")")); } catch (e) { console.warn("[render] text=gpu init failed = Canvas2D:", (e as Error)?.message || e); }   // 層の位置（T-P2）＝後ろに塗りか線がある層の注記の字は地図のパスの中
						if (!m.noGint) gint = createGintLayerGPU(r as unknown as Parameters<typeof createGintLayerGPU>[0], { requestDraw: () => { dirty = true; kick(); }, noSB: !!m.noGintSB, texToo: !!m.gintBoth, quad4: m.quad4 !== false }) as unknown as GintEngine;   // ?nogint=1＝gint 層別切り（iOS診断）・?gintsb=0＝storage buffer 経路切り
						bootStage = "gint ready";
						console.log("[render] backend=webgpu (Phase 6: full main draw stack = basemap/elevation/terrain/depth/buildings/contours/gint/PLATEAU/stars/overlay/idfill/gintBld; only md family missing)");
						// A/B 計測：?perf=1 で GPU 識別を1行（WebGL 経路の debug_renderer_info と対）。WebGPU は timestamp-query 未配線＝ema は壁時計で比較
						if (perfOn) console.log(`[perf] backend=webgpu gpu="${r.gpuInfo}" timerQuery=${!!r.hasTQ}${r.hasTQ ? " (timestamp-query = measured gpuMap/gpuGint, GPU tiering on)" : " (unsupported = ema wall-clock fallback)"}`);
					}))
					.catch(err => {
						const why = String(err && ((err as Error).message || err));
						if (m.gpuOnly) { console.error("[render] WebGPU init failed (webgpuOnly):", why); postMessage({ type: "glfail", gpu: true, error: why.slice(0, 300) }); return; }
						console.warn("[render] WebGPU init failed → WebGL2 fallback:", why);
						postMessage({ type: "gpuFallback", why: "init: " + why.slice(0, 300) });   // main へ＝画面のチップ・/check/ の「最後の WebGL2 落ち」に理由を出す（旧は worker のコンソールにだけ＝気づけない）
						return bootWebGL(m);
					})
				: bootWebGL(m))
					.then(() => {
						bootStage = "pre-finishInit";
						if (renderer) finishInit(m);
						else { snapDead = true; snapFlush(); }   // 起動失敗（glfail）＝預かった撮影へ null で返す
						bootStage = "finishInit done";
						const q = initQueue; initQueue = null;
						if (q) for (const qm of q) dispatch({ data: qm });   // 待避分を順序どおり再投入
						bootStage = "queue released(" + (q ? q.length : 0) + ")";
					});
			break;
		case "fontsReady": openLabels(); break;   // main の書体の温めが済んだ（fontwarm.ts）＝注記を描き始める
		case "fontFace":   // Web フォント（main の map.addFontFace）＝この worker の canvas（注記・記号・集約）で使えるようにする。self.fonts が無い環境（古い WebKit）は黙って既定の束
			(async () => { try { if (typeof FontFace !== "function" || !self.fonts) return; const ff = new FontFace(m.family!, m.source!, m.descriptors || {}); await ff.load(); self.fonts.add(ff); glyphStore?.excludeFamily(m.family!); labelLayer?.clearFontCache?.(); dirty = true; armRaf(); } catch (err) { console.warn("[render] fontFace", m.family, (err as Error)?.message || err); } })();
			break;
		case "overlayAdd": overlayAdd(m); break;                 // 同一フレームのオーバーレイ（上の overlays）
		case "overlayMsg": { const o = overlays.get(m.name!); if (o) { if (o.mod) o.mod.message(m.data); else o.queue.push(m.data); noteTime(); dirty = true; armRaf(); } break; }   // 毎フレームの状態（地震の再生等）＝時計で動く描き直し（#125）
		case "overlayPick": overlayPick(m); break;               // 統一 picking（PR-1）＝最後に描いたフレームの cam で当てる
		case "overlayRemove": { const o = overlays.get(m.name!); if (o) { overlays.delete(m.name!); try { o.mod?.destroy(); } catch {} dirty = true; armRaf(); } break; }
		case "hpxDemPort": if (hpxPortsReady) attachHpxPort(m); else hpxPortQ.push(m); break;   // 頁の main の陰影の材料の口＝ground worker へつなぐ（finishInit で読み口の作り方が決まるまで待つ）
		case "meshPort":                                      // plateau worker → ここ のメッシュ直結パイプ（workerプール1本につき1ポート）
			m.port!.onmessage = (ev: MessageEvent<MeshItem>) => { if (ev.data.meshData) { meshRx.n++; if (!meshRx.firstRecv) meshRx.firstRecv = absNow(); if (meshRx.emptyT) { const g = performance.now() - meshRx.emptyT; if (g < 3000) meshRx.starveMs += g; meshRx.emptyT = 0; } } meshInbox.push({ ...ev.data, port: m.port }); dirty = true; kick(); meshDrainArm(); };   // 受信は貯めるだけ＝GPU転送は frame() が1件/フレームで平準化（下の drainUploads）。port＝消化ack（クレジット）の返送先
			break;
		case "resize": {                                         // 両キャンバスを同じ寸法に（main は transfer 後触れない）
			// 端末上限クランプ＝縦長ウィンドウ×高dpr（ブラウザ拡大率・特殊ディスプレイ）でスワップチェイン/
			// 画面サイズ従属テクスチャが上限超えで即死しない柵（実測 2026-09-02: h=9677→2^25 の過渡値）。
			// 超過時は device px を切り詰め＝CSS側で引き伸ばされ僅かにボケるだけ（落ちるより百倍まし）。
			const mt = renderer?.maxTex || 8192;
			if (m.width! > mt || m.height! > mt) console.warn(`[render] resize ${m.width}x${m.height} exceeds device max ${mt} = clamped`);
			baseW = Math.min(m.width!, mt); baseH = Math.min(m.height!, mt);
			scheduleRes();                                       // 適用は次の描画フレーム先頭（リサイズ＝バッファクリアを描画と同一タスクに束ねる＝白フラッシュを見せない）
			break;
		}
		case "set":
			// gint 系＝m.layer で層を指名（gint draw spec §4 の多層プロトコル・2026-09-09）。layer 無し＝既定層（従来と同形）。
			// 追加層は両バックエンド対応（gpu/gint.js＋gl/gint/embed.js・2026-09-09 整合）。addLayer 不在の旧構成だけ ack にエラー。
			if (m.cmd === "gintAdd") { const okA = !!gint?.addLayer; if (okA) gintLs.set(m.layer, gint!.addLayer!({ id: m.layer!, order: (m.data as { order?: number | null } | null)?.order ?? null })); postMessage({ action: "gintAck", cmd: "gintAdd", layer: m.layer, error: okA ? null : "no-multilayer" }); }
			else if (m.cmd === "gintRemove") { const h = gintLs.get(m.layer); if (h) { h.remove(); gintLs.delete(m.layer); } labelLayer?.setUserLabels(m.layer!, null); }
			else if (m.cmd === "gintActivate") { (m.layer != null ? gintLs.get(m.layer) : gint)?.activate?.(); }
			else if (m.cmd === "gintOrder") { gTgt(m)?.setOrder?.(m.data); }   // 実行時の重ね順変更（moveLayer 相当）
			else if (m.cmd === "gintLabels") { labelLayer?.setUserLabels(m.layer ?? "u0", (m.data as UserLabelsMsg)?.list ?? null, (m.data as UserLabelsMsg) ?? {}); }   // 層のラベル集合（text-field）＝基図注記と同じ衝突/フェードへ相乗り
			else if (m.cmd === "gint") { const g = gTgt(m); if (g) { g.set(m.data, m.prop); if (m.layer != null) postMessage({ action: "gintAck", cmd: "gint", layer: m.layer, error: null, ...g.range?.() }); } }   // 知性の層のペイロード差し替え（prop=スロットキー "coast"/"user"、null=そのスロットを空化）。層指名はロード完了 ack（bakeBase 同期ゆえこの時点で搭載済み）
			else if (m.cmd === "gintSlot") { gTgt(m)?.setSlot(m.data); }   // スロット交替（ベイク済み束の差し替えのみ＝z7跨ぎをゼロコスト化。null=何も載せない）
			else if (m.cmd === "gintBaked") { const g = gTgt(m); if (g) { g.setBaked(m.data, m.prop); if (m.layer != null) { g.setSlot(m.prop ?? "user"); postMessage({ action: "gintAck", cmd: "gintBaked", layer: m.layer, error: null, ...g.range?.() }); } } }   // bake worker 完成品の搭載（CPU ベイク無し＝テクスチャのみ）。既定層＝表示は変えない（gintSlot は main の調停）／層指名＝スロット舞踏が無い＝焼き着地で点火＋搭載 ack（main の ready）
			else if (m.cmd === "gintStyle") { gTgt(m)?.style(m.data); }    // 描画スタイル（styleTable/lineWidth 等）
			else if (m.cmd === "gintPaint") { gTgt(m)?.paint(m.data); }    // fidスタイル表（コロプレス。main が buildFidStyle 評価済み・null=解除）
			else if (m.cmd === "gintPaintExpr" || m.cmd === "gintExprState") {   // fid 表を GPU で組む（geopbf 改良点 ⑦）＝WebGPU の層だけ。GL2／旧エンジン＝error で ack（main は CPU の表へ落ちる）
				const g = gTgt(m), fn = m.cmd === "gintPaintExpr" ? g?.paintExpr : g?.exprState, seq = (m.data as { seq?: number | null } | null)?.seq ?? null;
				const ack = (table: Uint32Array | null, error: string | null) => postMessage({ action: "gintAck", cmd: m.cmd, layer: m.layer, seq, error, table }, table ? [table.buffer] : []);
				if (!fn) ack(null, "no-gpu-expr");
				else { let r; try { r = fn.call(g, m.data); } catch (e) { ack(null, String((e as Error)?.message || e)); r = undefined; }
					if (r === null) ack(null, "no-expr-job"); else if (r) Promise.resolve(r as Uint32Array | null | undefined).then(t => { ack(t ?? null, null); dirty = true; kick(); }, (e: Error) => ack(null, String(e?.message || e))); }
			}
			else if (m.cmd === "gintVis") { gTgt(m)?.setVisible(m.data); if (m.layer != null) labelLayer?.setUserVisible(m.layer, !!m.data); } // 表示切替（層指名＝ラベルも連動）
			else if (m.cmd === "vtLabelOrder") labelLayer?.setUserOrder(m.data as string[] | null);   // 利用者の注記の組の順（vector の描く層と geojson の層を MapLibre の層の順で比べる・T-P3）
			else if (m.cmd === "vtLabels") { const list = (m.data as UserLabelsMsg)?.list ?? null; if (list) for (const L of list) L.elev = terrain && cam ? elevAt(L.anchor[0], L.anchor[1], cam) : 0; labelLayer?.setUserLabels(m.layer!, list, (m.data as UserLabelsMsg) ?? {}); }   // vector source の注記（段 8⑤）＝基図の注記と同じく標高を付けて同じ衝突へ（gintLabels は触らない）
			else if (m.cmd === "labels") { const r = labelReceiver(m.data as Parameters<typeof labelReceiver>[0]); pendingLabels = r.list; if (r.missing) postMessage({ type: "labelsResync" }); applyLabels(); }   // ラベル集合の更新（差分→集合。持たない番号＝main に全部送り直してもらう）（標高は cam が揃ってから付与）
			else if (m.cmd === "labelImage") { renderer?.set("patImage", m.data); if ((m.data as LabelImageMsg)?.bitmap) labelLayer?.setImage((m.data as LabelImageMsg)!.name, m.data as LabelImageInput); else labelLayer?.removeImage((m.data as LabelImageMsg)?.name as string); }   // 記号帳の写し（addImage / sprite）＝基図と vector の symbol 層の icon-image（段 3）。bitmap null＝外す
			else if (m.cmd === "skyLabels") { if (labelLayer) labelLayer.setSky(m.data as SkyLabels | null); }   // 星空劇場の注記（星座名・メシエ）＝ラベルcanvasへ
			else if (m.cmd === "skyMoon") { if (labelLayer) labelLayer.setMoon(m.data as SkyMoon | null); }    // 月の満ち欠け円盤＝ラベルcanvasへ（常設）
			else if (m.cmd === "meshSet") meshInbox.push({ meshData: m.data as MeshItem["meshData"], name: m.prop });   // 解放(null)も同じ列へ＝キュー内の未転送バッチを追い越さない（先に解放が効くと後から亡霊バッチが立つ）
			else if (m.cmd === "meshVis") meshInbox.push({ vis: !!m.data, name: m.prop });      // 表示切替も同じ列＝未転送バッチ/解放との順序を保つ（適用は軽い＝フレーム予算を消費しない）
			else if (m.cmd === "meshXf") meshInbox.push({ xf: m.data, name: m.prop });      // 剛体変換（W4）も同じ列＝バッチの到着前に届いた変換が捨てられない（雲の風・2026-10-12）
			else if (m.cmd === "meshCol") meshInbox.push({ col: m.data, name: m.prop });
			else if (m.cmd === "meshTint") meshInbox.push({ tint: m.data, name: m.prop });
			else if (m.cmd === "meshEnv") meshInbox.push({ env: m.data, name: m.prop });
			else if (m.cmd === "meshNoClip") meshInbox.push({ noClip: m.data, name: m.prop });
			else if (m.cmd === "meshImagery") meshInbox.push({ imagery: m.data, name: m.prop });   // the drape picture a batch reads: same queue (after the batch arrives)
			else if (m.cmd === "meshOutline") meshInbox.push({ ol: m.data, name: m.prop });   // CESIUM_primitive_outline colour: same queue (after the batch arrives)   // 模型ごとの環境光（SH9）も同じ列
			else if (m.cmd === "meshPaint") meshInbox.push({ paint: m.data, name: m.prop });   // 画素ごとの地物の番号から塗った絵（photogrammetry の分類）も同じ列＝バッチの到着の後に効く
			else if (m.cmd === "meshSil") meshInbox.push({ sil: m.data, name: m.prop });
			else if (m.cmd === "meshSplit") meshInbox.push({ split: m.data, name: m.prop });   // Cesium splitDirection: same queue (after the batch arrives)
			else if (m.cmd === "meshCustom") meshInbox.push({ custom: m.data, name: m.prop });   // 利用者のシェーダの名も同じ列＝バッチの到着の後に効く   // 模型の輪郭線も同じ列
			else if (m.cmd === "meshCut") meshInbox.push({ cut: m.data, name: m.prop });   // 束の α の切り（MASK）も同じ列   // Cesium の Model.color も同じ列＝バッチの到着の後に効く
			else if (m.cmd === "meshPos") meshInbox.push({ posData: m.data, name: m.prop });   // skin の頂点の焼き直し（2026-10-28）も同じ列      // 頂点色の書き換え（W7）も同じ列＝バッチの到着より先に効いて捨てられない
			else if (m.cmd === "drawX") { drawX = Math.max(1, Math.min(64, Number(m.data) | 0 || 1)); dirty = true; }   // ?bench＝1 コマに同じ絵を drawX 回描く（負荷を倍にして画面更新の刻みより細かく測る）
			else if (m.cmd === "labTilt") { { const d = m.data as { deg: [number, number]; zoom: [number, number] | null } | null; labelLayer?.setTiltFade(d?.deg ?? null, d?.zoom ?? null); } dirty = true; }   // 深いチルトで注記を消す（map.setLabelTiltFade）
			else if (m.cmd === "noBld") { noBld = !!m.data; dirty = true; }   // 基図の建物の押し出しを伏せる（層 "building-extrusion" の出し入れ＝?nobld=1 の旗を実行時に・2026-09-27）
			else if (m.cmd === "rasterAdd") { raster?.add(m.prop!, (m.data as RasterAddMsg).spec, (m.data as RasterAddMsg).opts).catch(() => {}); }   // 画像タイル層の追加（spec＝url/pmtiles/port・失敗は rasterError で main へ）
			else if (m.cmd === "rasterRemove") { raster?.remove(m.prop!); }
			else if (m.cmd === "rasterSet") { raster?.set(m.prop!, m.data as Parameters<Raster["set"]>[1]); }   // opacity/visible/order/hideFills/minZoom/maxZoom/resampling/fadeDuration（C4）
			else if (m.cmd === "scene") {                                        // mainからのシーンクリア（退場の layers:[]）も同じ受け口＝キュー内の古いシーンに追い越されない
				// 滞留中の同slotの draw list（multi_draw）はこのクリアより古い＝パージ。残すと転送渋滞の1フレーム後に
				// 古いシーンが復活する（遅れて届く dl は ack 側の再クリア（onMerged の z<4 分岐）が面倒を見る）。
				for (let i = mdInbox.length - 1; i >= 0; i--) if (mdInbox[i].type === "dl" && (mdInbox[i] as { slot?: string }).slot === m.prop) mdInbox.splice(i, 1);
				sceneInbox.set(m.prop!, m.data as SceneRec | null);
			}
			else if (m.cmd === "dem") {   // 外来の標高タイルの生き替え（#36）。terrain:false の地図は初めての DEM で地形を作る（外す時は作った地形の DEM を外す＝既定の標高に戻る・台帳 §4）
				if (!terrain && terrLazyInit && m.data) { terrain = makeTerrain(terrLazyInit, m.data as TerrainOptions["dem"]); terrLazyInit = null; dirty = true; armRaf(); }
				else terrain?.setDem((m.data || null) as Parameters<Terrain["setDem"]>[0]);
				syncGround(m.data);
				lastEnsure = null; dirty = true; armRaf();   // 窓を作り直す（世代が進んだ）：ensureIfMoved はカメラが動いた時だけ ensure を呼ぶ＝静止したまま setTerrain(null)／差し替えをすると、新しい世代の窓が二度と作られず古い DEM の山が残った（t-qmesh renderedSea・2026-11-05）
				if (cam) labelLayer?.setElev(L => terrain ? elevAt(L.anchor[0], L.anchor[1], cam!) : 0);   // 先に届いていた注記（基図・vector）へ標高を付け直す＝注記が地形より先に来ると標高 0 のまま置かれ、傾けた絵で位置がずれる（段 3 で sprite の読み込みが setTerrain を遅らせて露見・2026-09-28）
			}
			else if (m.cmd === "terrainExag") {   // 地形の誇張（setTerrain の exaggeration・既定 1）＝地形・持ち上げ・注記・オーバーレイを同じ倍率に
				const k = Number.isFinite(+(m.data as number)) && +(m.data as number) > 0 ? +(m.data as number) : 1;
				if (elevEarthM > 0) elevBase = k / elevEarthM;
				labelLayer?.setElevBase(elevBase); renderer?.set("terrainExag", k); dirty = true; armRaf();
			}
			else if (m.cmd === "frameEvents") { frameEvents = !!m.data; }   // main の custom 層（別 canvas）を worker の描いた cam で描く＝同じ絵の時刻に揃える（2026-09-30）
			else if (m.cmd === "clock") { const prev = clockA; clockA = m.data as ClockAnchor | null; labelLayer?.setClock?.(clockA); if (clockMoves(prev, clockA)) noteTime(); dirty = true; armRaf(); }   // 共通の時計の基準（#42）＝状態の変わり目だけ届く（再生中は毎フレーム＝#125）
			else if (m.cmd === "shadow") { noteTime(); renderer?.set(m.cmd, m.data, m.prop); }   // 影の時刻の送り（#112）＝時計で動く描き直し（#125）
			else if (m.cmd === "post") { postOn = !!m.data; renderer?.set(m.cmd, m.data, m.prop); }   // 後処理 bloom・vignette（PR-8）＝GL2 は下の dWant が FBO を開く
			else if (m.cmd === "view" && m.data && ("clock" in (m.data as object) || "time" in (m.data as object))) { noteTime(); renderer?.set(m.cmd, m.data, m.prop); }
			else if (m.cmd === "clip") {   // 断面（#111）＝レンダラへ＋注記（labels の面）と同一フレームのオーバーレイ（vector の面）。面は worker の楕円体の状態で作る
				const n = normClip(m.data as Parameters<typeof normClip>[0]), pl = (t: string) => { const a = clipPlanesFor(n, t); return a.length ? a : null; };
				clipPlW = pl("vector"); clipPlL = pl("labels"); clipPlT = pl("terrain"); labelLayer?.setClip(clipPlL); renderer?.set("clip", m.data);
			}   // 断面（#111）＝レンダラへ＋注記と同一フレームのオーバーレイ（面は worker の楕円体の状態で作る）
			else if (renderer) {
				if (m.cmd === "view" && m.data && typeof m.data === "object" && "globeBack" in (m.data as object)) { globeBackW = !!(m.data as { globeBack?: boolean }).globeBack; }   // 球の裏面＝画像タイルも裏半球を選ぶ（raster.update backFaces）
				renderer.set(m.cmd!, m.data, m.prop);              // view/overlay/elev…
			}
			dirty = true;                                        // 内容が変わった→描き直す
			break;
		case "pinRes":   // 録画（scene エディタ）＝動的解像度の固定/解除（on中は降段しない・即 res=1 へ）
			if (resFixed) break;   // ?res= の固定が優先
			resPinned = !!m.on;
			if (resPinned && resIdx !== 0) { resIdx = 0; scheduleRes(); }
			break;
		case "pongD": pongD++; break;   // stay診断：main→worker 直結チャネルの配達実証
		case "pongC": pongC++; break;   // stay診断：main→worker ctrlPort の配達実証
		case "terrStats": postMessage({ type: "terrStats", data: ground ? { ...(terrain?.debug?.() as object ?? {}), ground: { ...ground.stats(), workers: groundLanes, demWorkers: demRemoteN }, groundGpu: (renderer as { groundStats?(): unknown } | null)?.groundStats?.() ?? null } : terrain ? { ...(terrain.debug?.() as object ?? {}), demWorkers: demRemoteN } : null }); break;   // __terr()＝標高アトラス内部状態の遠隔診断（dev実地用）
		case "hpxHypsoGet": if (hpxHypsoPic === undefined) hpxHypsoAsk.push(m.id!); else answerHpxHypso(m.id!); break;   // EqualTiles の段彩の絵（地図の色）＝Equal Earth の基図
		case "rasterStats": postMessage({ type: "rasterStats", id: m.id, data: raster?.stats() ?? null }); break;
		case "labelsPlaced": postMessage({ type: "labelsPlaced", id: m.id, data: { labels: labelLayer?.placed?.() ?? [], symbols: [...overlays.values()].flatMap(o => o.mod?.placed?.() ?? []), debug: labelLayer?.placedDebug?.() ?? null } }); break;   // 置いたラベル/記号（labels2d＋placed() を持つ重ね描き＝symbols）＝公式例の門 段 0・debugGlobals の __placed   // 置いたラベル/記号（公式例の門 段 0＝文字を測る・debugGlobals の __placed）
		case "elevGrid": (async () => {   // 標高の升目（可視域・見通し線＝#44）。範囲の R01 セルを先に読み（外来 DEM の上書き込み）、画素の中心で標本化。row0＝北
			const out = await elevGridOf(m.bbox!, m.N!, m.N!);
			postMessage({ type: "elevGrid", id: m.id, data: out }, [out.buffer]);
		})(); break;   // 画像タイル層の在庫/描画枚数（検定・診断）
		case "anaSun": case "anaVis": case "anaSurf": (async () => {   // 日影時間・可視域・地表の GPU 版（2026-10-24）＝描いている物から測る。答えは CPU 版（model worker）と同じ形
			try {
				const an = renderer?.analysis; if (!an) throw new Error("analysis needs WebGPU");
				const bbox = m.bbox!, [w, s, e, n] = bbox;
				if (m.type === "anaSun") {
					const W = m.W!, H = m.H!, ground = await elevGridOf(bbox, W, H), center = [(w + e) / 2, (s + n) / 2];
					const o3 = lonlatTo3D(center[0], center[1]), d = ellipsoidOn() ? ellNormal3D(center[0], center[1]) : o3, l = Math.hypot(d[0], d[1], d[2]) || 1, up = [d[0] / l, d[1] / l, d[2] / l];
					const r = await an.sunHours({ bbox, W, H, ground, planeH: m.planeH ?? 4, suns: (m.suns || []).map(x => sunDirAt(up, x.alt, x.az)) });
					const step = m.step ?? 0.5, mode = m.mode ?? "duration", { rgba, maxH } = paintSunShadow(r.cnt, W, H, step, mode);
					const probes = (m.probe || []).map(([lo, la]) => { const x = Math.floor((lo - w) / (e - w) * W), y = Math.floor((n - la) / (n - s) * H); const v = x >= 0 && y >= 0 && x < W && y < H ? r.cnt[y * W + x] : 0; return mode === "instant" ? (v ? 1 : 0) : +(v * step).toFixed(2); });
					postMessage({ type: "anaDone", id: m.id, data: { rgba, w: W, h: H, bbox, probes, stats: { triangles: r.tris, steps: r.used, maxHours: +maxH.toFixed(2), texelM: +r.texelM.toFixed(2) } } }, [rgba.buffer]);
				} else {
					const N = m.N!, ground = await elevGridOf(bbox, N, N);
					const lat0 = (s + n) / 2 * D2R, kx = Math.cos(lat0) * R_EARTH, spanX = (e - w) * D2R * kx, spanY = (n - s) * D2R * R_EARTH, cellX = spanX / N, cellY = spanY / N, cell = (cellX + cellY) / 2;
					if (m.type === "anaSurf") {
						const r = await an.surface({ bbox, N, ground });
						postMessage({ type: "anaDone", id: m.id, data: { S: r.S, tris: r.tris, cell } }, [r.S.buffer]);   // 地表＝本当の m（誇張なし）＝CPU 版の断面に渡す
						return;
					}
					const [olo, ola] = m.observer!, ox = (olo - w) / (e - w) * N, oy = (n - ola) / (n - s) * N, radius = m.radius ?? 1000, rCells = radius / cell;
					const r = await an.viewshed({ bbox, N, ground, ox, oy, rCells, cellX, cellY, dropK: (1 - K_REFR) / (2 * R_EARTH), eyeH: m.eyeH ?? 1.6, targetH: m.targetH ?? 0 });
					const oi = Math.min(N - 1, Math.max(0, oy | 0)) * N + Math.min(N - 1, Math.max(0, ox | 0));
					r.vis[oi] = 1;
					const { rgba, inR, seen } = paintViewshed(r.vis, N, ox, oy, rCells);
					const probes = (m.probe || []).map(([lo, la]) => { const x = (lo - w) / (e - w) * N | 0, y = (n - la) / (n - s) * N | 0; return x >= 0 && y >= 0 && x < N && y < N ? r.vis[y * N + x] : 0; });
					postMessage({ type: "anaDone", id: m.id, data: { rgba, w: N, h: N, bbox, probes, stats: { cells: inR, visibleRatio: inR ? +(seen / inR).toFixed(3) : 0, triangles: r.tris, eyeZ: +(r.S[oi] + (m.eyeH ?? 1.6)).toFixed(1), cell: +cell.toFixed(2) } } }, [rgba.buffer]);
				}
			} catch (err) { postMessage({ type: "anaDone", id: m.id, error: (err as Error)?.message || String(err) }); }
		})(); break;
		case "draw":                                             // main からは cam を記録するだけ（実描画は rAF）
			drawMsgN++;
			// 遷移時AA：カメラ値が実際に変わった時だけ「動いた」と記録（タイル到着等の dirty は静止扱い＝4x のまま）。
			// 初回 cam（prev 無し）は静止扱い＝初期表示は最初から品質段で描く。
			if (cam && m.cam && (cam.center[0] !== m.cam.center[0] || cam.center[1] !== m.cam.center[1]
				|| cam.zoom !== m.cam.zoom || (cam.pitch || 0) !== (m.cam.pitch || 0) || (cam.bearing || 0) !== (m.cam.bearing || 0) || (cam.roll || 0) !== (m.cam.roll || 0) || cam.fovy !== m.cam.fovy)) lastCamMoveT = performance.now();
			if (moveResIdx && resIdx < moveResIdx && !resPinned && !resFixed && performance.now() - lastCamMoveT < 50) { resIdx = moveResIdx; pendingUp = false; scheduleRes(); }   // ?moveres：動き出した瞬間に下げる
			cam = m.cam as CameraPose | null; opts = m.opts; dirty = true;
			if (pendingLabels) applyLabels();                    // cam が届いた時点で保留中のラベルへ標高を付与
			break;
		case "snapshot": snapshot(m.id!); break;   // shot（画面保存）：今のカメラで1枚描いて ImageBitmap で返す
		// gint の識別・settle（旧 gint worker のメッセージ面を移設。identify/click の返信は
		// gint 側が postMessage({action:...}) で直接 main へ＝app は renderWorker.onmessage で受ける）
		case "gintDrawn": if (gint) gint.drawn(); break;    // 地図静止＝picking buffer 構築（hover 識別の有効化）
		case "gintMove":  if (gint) gint.move(m);  break;   // ホバー（x/y=CSS px）
		case "gintLeave": if (gint) gint.leave();  break;
		case "gintClick": if (gint) gint.click();  break;
		case "destroy":
			for (const o of overlays.values()) { try { o.mod?.destroy(); } catch {} }
			overlays.clear();
			if (gint) { gint.dispose(); gint = null; gintLs.clear(); }
			if (raster) { raster.destroy(); raster = null; }
			if (renderer && renderer.dispose) renderer.dispose();
			renderer = null;
			snapDead = true; snapFlush();   // 預かった撮影へ null で返す（以後の依頼も即 null）
			dOutH = null;   // 深度の書き出し口は renderer.dispose が畳んだ
			break;
	}
	if (dirty) kick();   // 受信で描くものが増えた（cam・set・meshSet…）＝次の rAF を張る
};
self.onmessage = dispatch;   // 実イベントも同じディスパッチャ（グローバル getter は信用しない＝iOS轍）
self.addEventListener("error", (e: ErrorEvent) => { try { postMessage({ type: "drawErr", msg: "worker error: " + (e.message || e), stack: String(e.filename || "") + ":" + (e.lineno || 0) }); } catch {} });   // 見えない例外の可視化（iOS診断で手動dispatchの silent throw を見逃した反省）
self.addEventListener("unhandledrejection", e => { try { postMessage({ type: "drawErr", msg: "worker rejection: " + (e.reason && (e.reason as Error).message || e.reason) }); } catch {} });

// 注記を描く（地図と同じ cam＝完全同期）。skipMain（ズームアウトで古い詳細シーンを退場）中は文字も一緒に退場＝clear() でフェード状態ごと流す（新しい段の merge で戻る時はフェードインから＝可逆な退場）。
// 層の位置（T-P2）：真俯瞰（傾き 0.02 未満）の間だけ、基図の最後の塗り・線より前の層の注記の字を地図のパスの中へ。傾けた絵は今までどおり全部最前面（建物の陰の道の名を隠さない・2026-10-13 裁定）
let labelsWait = false;   // 書体の温め待ち（init fontWarm=1 → fontsReady で解除）
function openLabels(): void {
	if (!labelsWait) return;
	labelsWait = false; bootMarks.fontsReady = bootEp();
	if (sentFrame1) postMessage({ type: "bootMark", k: "fontsReady", t: bootMarks.fontsReady });   // frame1 より後に来た＝boot 行へ遅れて載せる
	dirty = true; armRaf();   // 注記を乗せた絵を描く
}
function drawLabels(): boolean {
	if (!labelLayer || !cam) return false;
	if (labelsWait) return false;   // 書体が開くまで注記は描かない（canvas は空のまま）
	if (textSink) { const sp = textInPass && (cam.pitch || 0) < 0.02 ? renderer?.textSplit?.() ?? -1 : -1; textSink.mid = sp >= 0 ? (li => li < sp) : null; }
	if (opts?.hideLabels) { labelLayer.clear(); return false; }   // 動いている間は注記を描かない（?lblmove=0）＝止まった次のフレームで置き直す
	const animating = opts?.skipMain ? (labelLayer.clear(), false) : labelLayer.draw(cam);
	if (!opts?.skipMain) { const ls = labelLayer.stats(); labEma = labEma ? labEma * 0.9 + ls.drawMs * 0.1 : ls.drawMs; labCollide = ls.collideMs; labN = ls.labels; labGlyphs = ls.glyphs;
		const lw = labWin; lw.f++; lw.loop += ls.loopMs; lw.line += ls.lineMs; lw.end += ls.endMs; lw.cands = ls.cands;
		if (ls.collides !== lw.seen) { if (lw.seen >= 0) { lw.colN++; lw.col += ls.collideMs; lw.colMax = Math.max(lw.colMax, ls.collideMs); } lw.seen = ls.collides; } }
	return animating;
}
// shot 用：WebGL は preserveDrawingBuffer 無し＝別タスクでは読めない。同一タスクで「描画直後に createImageBitmap」
// （呼び出し時点のバッファを捕獲）。基図(GL)とラベル(2D)の両キャンバスを返し、合成は main が担う。
function readLabels() {   // ラベル(2D)＝getImageDataで上下正のまま（両バックエンド共通）
	if (!labelCanvas) return { labels: null, lw: 0, lh: 0 };
	const lw = labelCanvas.width, lh = labelCanvas.height;
	return { labels: new Uint8Array(labelCanvas.getContext("2d")!.getImageData(0, 0, lw, lh).data.buffer), lw, lh };
}
// 撮影の注記（WebGPU）＝GPU の線に沿う字も Canvas2D へ描いて注記の 1 枚で読む（GPU の字は別の canvas）。読んだら GPU の字へ戻して描き直す
function labelsForShot() {
	if (!labelLayer || !cam) return readLabels();
	if (!textSink) { labelLayer.draw(cam); return readLabels(); }
	textSink.canvasOnly = true;
	try { labelLayer.draw(cam); return readLabels(); }
	finally { textSink.canvasOnly = false; labelLayer.draw(cam); }
}
// 同一フレームのオーバーレイも撮る（shot/print/サムネが画面と一致）：モジュール契約（init/message/frame/destroy）は無傷のまま、
// worker が各 canvas を読む。GL 系（webgl2）は preserveDrawingBuffer 無し＝直前の overlayFrame と同一タスクで readPixels
//（createImageBitmap/transferToImageBitmap は headless GL で詰まる＝基図と同じ手）。premultipliedAlpha の画素は ImageData
//（非乗算）へ戻す。2D は getImageData。重ね順（注記の上下・DOM 順）と表示/非表示は main が知っている＝名前付きで返して main が並べる。
// 文脈はモジュールが取った物（overlayAdd が覚えた o.kind／o.ctx）を読むだけ＝まだ取っていない canvas と WebGPU の canvas は撮らない
function readOverlays() {
	const out: { name: string; buf: ArrayBuffer; w: number; h: number; flip: boolean }[] = [], transfer: ArrayBuffer[] = [];
	for (const [name, o] of overlays) {
		if (!o.mod || !o.canvas.width || !o.canvas.height) continue;
		try {
			const w = o.canvas.width, h = o.canvas.height;
			if (o.kind === "2d") {
				const px = new Uint8Array((o.ctx as OffscreenCanvasRenderingContext2D).getImageData(0, 0, w, h).data.buffer);
				out.push({ name, buf: px.buffer, w, h, flip: false }); transfer.push(px.buffer);
			} else if (o.kind === "webgl2" || o.kind === "webgl") {
				const gl = o.ctx as WebGL2RenderingContext;
				if (gl.isContextLost()) continue;
				const px = new Uint8Array(w * h * 4);
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
				if (gl.getContextAttributes()?.premultipliedAlpha !== false) {
					for (let i = 0; i < px.length; i += 4) { const a = px[i + 3]; if (a && a < 255) { const k = 255 / a; px[i] = Math.min(255, px[i] * k); px[i + 1] = Math.min(255, px[i + 1] * k); px[i + 2] = Math.min(255, px[i + 2] * k); } }
				}
				out.push({ name, buf: px.buffer, w, h, flip: true }); transfer.push(px.buffer);
			}
		} catch (e) { console.error("[render] overlay", name, "snapshot failed", (e as Error)?.message); }
	}
	return { overlays: out, transfer };
}
// 撮影用に今の cam で描き直し→同一タスクで読む（GL の描画バッファは次タスクで消える）。
// ⚠シーンの深度（#47）は渡さない＝深度で隠すオーバーレイは隠れないまま写る。画面にもその絵が残るので、深度を使う物がある時は必ず次フレームで描き直す
function snapOverlays() {
	if (!overlays.size) return { overlays: [], transfer: [] };
	if (overlayFrame(cam!) || overlayWantsDepth()) { dirty = true; armRaf(); }
	return readOverlays();
}
// 撮影の依頼には必ず返事する（main の requestSnapshot を宙吊りにしない）。renderer と cam が揃い最初の実描画（frame1）が
// 済むまでは snapWait に預け、frame() の末尾でまとめて撮る（旧＝await createGlobe 直後の撮影は、WebGPU では最初の draw＝cam が
// まだ届いておらず黙って捨てられ promise が永久に残った・GL2 は cam 無しのまま空の canvas を読んでいた）。撮れない時（例外・
// destroy・起動失敗・SNAP_WAIT_MS 待っても初描画が来ない）は base:null で返す＝呼び出し側（shot・検定）は render.base 欠けを扱う。
const SNAP_WAIT_MS = 15000;
let snapWait: number[] = [], snapDead = false;   // snapDead＝もう描けない（起動失敗・destroy）＝待たせず即 null
const snapNull = (id: number) => postMessage({ type: "snapshot", id, base: null, w: 0, h: 0, labels: null, lw: 0, lh: 0, flip: false });
function snapFlush() {   // 預かり分を撮る（frame1 の後）／描けないと分かった時は null で返す
	const q = snapWait; snapWait = [];
	for (const id of q) (snapDead ? snapNull : snapshot)(id);
}
function snapshot(id: number) {
	if (snapDead) { snapNull(id); return; }
	if (!renderer || !cam || !sentFrame1) {
		snapWait.push(id);
		setTimeout(() => { const i = snapWait.indexOf(id); if (i >= 0) { snapWait.splice(i, 1); console.warn("[render] snapshot: no first frame in time = empty reply"); snapNull(id); } }, SNAP_WAIT_MS);
		if (cam) armRaf();
		return;
	}
	if (!glRef && renderer.readback) { snapshotGPU(id); return; }   // WebGPU＝非同期 readback 経路
	try {
		if (resPending) applyRes();   // 予約中のリサイズを先に＝撮影サイズと canvas を一致させる（frame() と同じ掟）
		const s = RES_STEPS[resIdx];
		const glCam = s === 1 ? cam : { ...cam, dpr: (cam.dpr || 1) * s };
		let sBegun = false;   // 後処理（PR-8）や深度の FBO が開いている地図＝撮影も同じ経路（begin〜end）で描く＝画面と同じ絵（bloom・vignette 込み）
		if (dOutH) { try { sBegun = dOutH.begin(); } catch (e) { depthOff(e); } }
		try {
			renderer.draw(glCam, noBld ? { ...opts, noBld: 1 } : opts);   // 基図の建物を伏せている時（層 building-extrusion）は撮影でも伏せる＝画面と同じ絵
			if (gint) gint.draw(glCam, renderer.gintCtx());   // 知性の層も同じ1枚に載せる＝旧・別撮り合成（wantGint）は不要
		} finally { if (sBegun) { try { dOutH!.end({ depth: false }); } catch (e) { depthOff(e); } } }
		labelLayer && labelLayer.draw(cam);
		// readPixels＝GLキャンバスを確実に読む唯一の手（createImageBitmap/transferToImageBitmap は headless GL で詰まる）。
		// 生画面は消さない（読むだけ）＝復元不要。GL は上下反転で返るので flip:true で main が戻す。
		const gl = glRef!, w = canvas!.width, h = canvas!.height;
		const base = new Uint8Array(w * h * 4);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, base);
		const { labels, lw, lh } = readLabels();
		const ov = snapOverlays();
		const transfer: ArrayBuffer[] = [base.buffer, ...ov.transfer]; if (labels) transfer.push(labels.buffer);
		postMessage({ type: "snapshot", id, base: base.buffer, w, h, labels: labels ? labels.buffer : null, lw, lh, flip: true, overlays: ov.overlays }, transfer);
	} catch (e) { console.error("[render] snapshot exception", (e as Error)?.message, (e as Error)?.stack); snapNull(id); }
}
// WebGPU snapshot：draw→gint→flush→readback（copyTextureToBuffer+mapAsync）＝top-down（flip:false）。RGBA へ swizzle 済み。
async function snapshotGPU(id: number) {   // 呼び手（snapshot）が renderer/cam/frame1 を確かめ済み
	try {
		if (resPending) applyRes();
		const s = RES_STEPS[resIdx];
		const glCam = s === 1 ? cam! : { ...cam!, dpr: (cam!.dpr || 1) * s };
		renderer!.draw(glCam, noBld ? { ...opts, noBld: 1 } : opts);   // 画面と同じ（building-extrusion を伏せている時）
		if (gint) gint.draw(glCam, renderer!.gintCtx());
		renderer!.flush!();
		const { labels, lw, lh } = labelsForShot();   // await の前に読む（待つ間に次のフレームが注記を描き直す）
		const ov = snapOverlays();   // await の前＝GL オーバーレイの描画バッファが生きているタスク内で読む
		const rb = await renderer!.readback!();   // { base:ArrayBuffer(RGBA), w, h }
		const transfer: ArrayBuffer[] = [...ov.transfer]; if (rb?.base) transfer.push(rb.base); if (labels) transfer.push(labels.buffer);
		postMessage({ type: "snapshot", id, base: rb?.base ?? null, w: rb?.w ?? 0, h: rb?.h ?? 0, labels: labels ? labels.buffer : null, lw, lh, flip: false, overlays: ov.overlays }, transfer);
	} catch (e) { console.error("[render] snapshotGPU exception", (e as Error)?.message, (e as Error)?.stack); snapNull(id); }
}

// ラベルに標高を付与（傾き時に地物と一致）。main.js が持っていた terrain.sampleElev(...) 呼び出しをそのままこちらへ移設。
const labelReceiver = createLabelReceiver<Label2D>();
function applyLabels() {
	if (!labelLayer || !cam) return;
	const list = pendingLabels!; pendingLabels = null;
	for (const L of list) L.elev = terrain ? elevAt(L.anchor[0], L.anchor[1], cam) : 0;   // terrain 無し（?noterr=1／webgpu 初期フェーズ）は平面
	labelLayer.setLabels(list);
}

// --- 動的解像度（タブレット対策）：連続描画中のフレーム間隔を EMA で監視し、間に合わない端末では
// GL キャンバスの実解像度を段階的に下げる（1→0.85→0.7）。ラベルは別キャンバス＝文字は常にくっきり。
// 形を先に削る（2026-11-11・本人裁定「0.55 は結構汚く見える」）：解像度は 0.85 まで。それより下（0.7）は、動いている間の建物の間引き（SHED_STEPS）を
// 使い切った後の最後の手段。解像度を下げても GPU 時間が見込み（画素数に比例＝×s²）の 4 割も減らなければ「この端末・この絵では解像度が効かない」と見て
// 一段戻し、静止まで解像度は下げない（頂点・描画量が床の場面＝2026-11-08 Mali-G615 の滑走の実測で、効かない縮小だけが残らないように）
// renderer は毎フレーム canvas.width を読む＝サイズ変更だけで全系（viewport/mvp/terrain）が追随する。
// 復帰は「軽い状態が続いたら一段上げて様子見」のプローブ式。失敗（また重くなる）したら待ち時間を倍にする
// ＝重い端末で上げ下げが振動しない。60Hz でも 120Hz でも閾値が成立する（重い=24ms超、軽い=17.5ms未満）。
let baseW = 0, baseH = 0, resIdx = 0;
let moveResIdx = 0;   // ?moveres＝動いている間の解像度の段（0＝しない）
let resFixed = false;   // ?res=＝URL で段を固定（計測・切り分け用）
let resPinned = false;   // 録画中（scene エディタ）＝動的解像度を res=1 に固定（映像に縮み絵を混ぜない・"pinRes" メッセージ）
let gpuFast = false, gpuFastStreak = 0, gpuEma = 0;   // GPU格付け（tqPollの純GPU時間・res²正規化）＝静止時の手前詳細化の可否をmainへ通知
let gpuEmaRaw = 0, gintEmaRaw = 0;   // 現解像度での素のGPU時間EMA（map/gint別）＝動的解像度の物差しは合計
let shadowEmaRaw = 0;   // 影の深度パス（#112 段 0）の GPU 時間 EMA＝描いたパスだけで更新（省いたフレームは積まない）。計器だけ＝動的解像度の物差しには入れない
// （正規化しない＝「今の絵の実コスト」。gint を足すのが肝＝球ビューのデモ飛行は gint海岸線 ≫ map で、
//   map単独だと総GPUが予算超過でも降段せず「スムーズな動きがなくなった」＝実機フルスクリーンで顕在化）
const RES_STEPS = [1, 0.85, 0.7];   // 旧＝0.55 まで（?resmin=0.55 で旧の梯子）
// 動的な間引き（?meshshed=1・2026-11-08）＝動いている間に busyMs > SHED_MS（40 ms）の時、解像度の梯子と並行して PLATEAU 建物を
// 「高さ SHED_STEPS[i] m 未満は描かない」と段階的に強める（LOD_H の段 6/12/24 m・高い建物から残る）。復帰は解像度と同じ時計（静止 RES_SETTLE_MS で一気に 0・軽い連続描画で一段ずつ）。
// 塗りの量でなく頂点・描画量が床の端末（Mali-G615：PLATEAU 3 区 257 MB で 1 フレーム 86〜105 ms・解像度を落としても不変）向け。
// 速い端末では 40 ms に届かない＝決して発動しない（MacBook 実測 8〜14 ms・511 万三角形 46 fps）。既定オン・全機種（本人裁定 2026-11-08：タブレット実測で動いている区間のコマ数 +28%・
// 12 m 止めは差なし・止まると全部戻る）＝?meshshed=0 で切る・?meshshedmax=12（段の上限 m）・?meshshedms=N
// 寄っている時（0.5 m/px より細かい＝z18 以上）は core が m の段を画面上の px（12/24/48 px）へ縮め、軽量 index も使わない（meshcull.ts MOVE_REF_MPPX・2026-11-11 /nl z20 で家が消えた）
const SHED_STEPS = [0, 6, 12, 24];
let shedOn = false, shedIdx = 0, shedMax = SHED_STEPS.length - 1, shedHoldUntil = 0;
let SHED_MS = 40;
let liteMove = false;   // ?meshlitemove=A＝間引きが点いている間だけ軽量 index で描く（mesh worker が並べ替えた束・meshcull.ts setMeshLite）   // この busyMs（ms）を超えたら一段（?meshshedms=N）。解像度の 24 ms より高く＝解像度で間に合う端末では間引かない
let emaMs = 0, lastFrameT = 0, prevDrew = false, resHoldUntil = 0, upStreak = 0, upDelay = 300;   // resHoldは時間制＝重いフレームでは「30枚」が数秒に化けて降段が間に合わない（ズームでガクつく）
let uploadSkip = 0, pendingUp = false;   // uploadSkip＝PLATEAU転送直後の計測除外（転送スパイクで誤降格しない）。pendingUp＝解像度復帰の予約（適用は静止フレーム）
// 静止復帰：重いエピソード（デモ飛行など）は busyMs が終始高く upStreak を稼げない＝pendingUp が立たないまま静止に入り 0.55 に張り付く
// （静止中は計測フレームが無く登れない）。そこで「描画が RES_SETTLE_MS 続けて止まった」＝フル解像度で描いてもタダ同然、を検出したら
// 予約の有無に関わらず段階を踏まず一気に res=1 へ戻す。少し余裕（500ms）を持たせて誤検出を避ける。
const RES_SETTLE_MS = 500;
let lastDrewT = 0;
// 解像度の効き目の確かめ（上の注）：降段の直前の busyMs と画素数の比 k を覚え、降段の後に描いた新しい画の GPU 実測（tqFeed が積む）と比べる
const RES_PROBE_FRAMES = 4, RES_PROBE_MIN = 4, RES_PROBE_MS = 1500, RES_PROBE_GAIN = 0.4;
let resProbe: { before: number; k: number; from: number; at: number; mapS: number; mapN: number; gintS: number; gintN: number; frames: number } | null = null;
let resNoHelp = false;   // 解像度が効かなかった＝静止まで解像度は下げない（間引きは解像度の物差し 24 ms で進む）
let drawnN = 0;          // 計測した描画の通し番号（効き目の確かめで「降段の後の画」を見分ける）
// 読込の束ね（2026-10-19・PLATEAU ベンチ実測）：初回表示の約 6 秒、カメラは 2 姿勢しか取らないのに地図全体を 300〜470 回描いていた
//（タイル 1 枚の転送・表示切替・main の描き直し依頼のたびに 1 枚）。読込の最中（転送が LOAD_BURST_MS 以内にあった）で、
// カメラが動いておらず、時計で動く物も自前の継続（フェード等）も無い間は、描き直しを LOAD_BATCH_MS に 1 回へまとめる。
// 転送そのものは毎ティック進む（drainUploads）＝溜まった到着を次の 1 枚で一度に見せる。動かした瞬間・読込が止んだ後は従来どおり即描く
const LOAD_BATCH_MS = 200, LOAD_BURST_MS = 400;
let lastLoadT = 0;   // 最後に転送（シーン・multi_draw・メッシュ・表示切替）を当てた時刻
const hiddenWards = new Set<string>();   // renderer の meshHidden の写し（meshVis／解放で保つ）＝伏せた区への転送は描き直しの理由にしない
function holdForBatch(now: number) {
	return sentFrame1 && !animCont && !resPending && !snapWait.length
		&& now - lastLoadT < LOAD_BURST_MS && now - lastDrewT < LOAD_BATCH_MS
		&& lastCamMoveT <= lastDrewT && now - lastTimeT > RES_SETTLE_MS;
}
// 遷移時AA（WebGPU・2026-08-19）：MSAA テクスチャの store/load/resolve 帯域が遷移フレーム最大の固定費
//（?perf=1 実測＝msaa が最も効き、msaa=0 なら動的解像度も落ちない）。カメラ遷移・アニメ継続中は 1x 直描き
//（renderer.draw の opts.aa=false）、静止が RES_SETTLE_MS 続いたら 4x 品質フレームを1枚描く（静止時詳細化・
// 解像度の静止復帰と同じ思想＝同じ時計）。動きの最中のエッジは見えない＝1x で busyMs が下がり解像度も保たれる。
// GL2 は antialias が context 生成時固定＝対象外。?msaa=0＝常時1x／?msaa=1＝常時4x固定（旧挙動・A/B用）。
let aaDyn = false;     // webgpu かつ固定ノブ（?msaa=0/?msaa=1）無し＝遷移時AA有効
let lastCamMoveT = 0;  // カメラが実際に動いた最終時刻（draw メッセージで cam 値が変わった時だけ更新）
let animCont = false;  // 直前フレームがフェード/フォグ等の自前継続（dirty 自炊・オーバーレイの続き・時計の早送り）＝遷移扱い
// 時計で動く描き直し（#125・2026-09-29）＝main から毎フレーム届く「時刻」の合図（影の時刻の送り＝set shadow・時計の基準＝set clock・view の clock・
// オーバーレイへの毎フレームの状態＝overlayMsg）の最終時刻。RES_SETTLE_MS 以内に届いていれば「動いている」＝1x（カメラ移動と同じ）。
// タイル到着等の set（scene/gint…）は従来どおり静止扱い＝4x のまま（動きでない）。止まれば下の !drew 節が 4x の品質フレームを 1 枚描く
let lastTimeT = 0;
const noteTime = () => { lastTimeT = performance.now(); };
let lastAA = 0;        // 直近フレームの段数（1/4）＝静止時の品質フレーム発火判定

// 重い GPU 転送の平準化（1フレーム1件）：同一フレームに bufferData が束で乗るとフレームが飛ぶ。
// ・シーン（swapBase/swapScene のマージ結果＝丸ごと差し替え）は slot ごとに「最新だけ」保持＝
//   ズーム中に連続で届く粗い下地の中間版は上げずに捨てる（転送の仕事そのものが減る）。
// ・PLATEAU バッチ（typed array 10〜20MB）は FIFO＝解放(null)の追い越し禁止（先に解放が効くと
//   後から亡霊バッチが立つ）。解放は deleteBuffer だけで軽い＝同フレームで続けて消化。
const sceneInbox = new Map<string, SceneRec | null>(), meshInbox: MeshItem[] = [], mdInbox: MdMsg[] = [];
// multi_draw 系の消化：FIFO 厳守（dl が up を追い越さない）・重い転送(up)だけバイト予算で平準化。
// grow は GPU 内コピー、dl は参照リスト差し替え＝どちらもタダ同然なので同フレームで続けて消化する。
const MD_BYTES_PER_FRAME = 3 << 20;
const upBytes = (d: Extract<MdMsg, { type: "up" }>) => (d.fill ? d.fill.buf.byteLength : 0) + (d.idx ? d.idx.arr.byteLength : 0) + (d.line ? d.line.arr.byteLength : 0) + (d.bld ? d.bld.arr.byteLength : 0);
function drainMD() {
	let budget = MD_BYTES_PER_FRAME, spent = false;
	while (mdInbox.length) {
		const d = mdInbox[0];
		if (d.type === "up") {
			const b = upBytes(d);
			if (spent && b > budget) break;   // 予算切れ＝続きは次フレーム（先頭の1件は予算超でも必ず通す＝詰まり防止）
			budget -= b; spent = true;
		}
		mdInbox.shift();
		try {
			renderer!.set(d.type === "up" ? "mdUp" : d.type === "grow" ? "mdGrow" : "mdScene", d);
			// dl の適用＝この瞬間から画面に載る＝ここで初めて main に ack（sig確定）。scene worker の送信時 ack だと
			// アップロード渋滞の数フレーム分「ackされたのにまだ旧シーン」の窓ができ、退場機構が先走って古い線が混ざる。
			if (d.type === "dl" && d.sig) postMessage({ type: "dlApplied", slot: d.slot, sig: d.sig });
		} catch (err) { console.error("[render] md apply failed:", err && ((err as Error).message || err)); }   // 黙らせない＝ackも返さない（mainがタイムアウト再要求）
		dirty = true;
	}
	if (spent) uploadSkip = 2;   // 転送の山は「次フレームのdt」に出る＝動的解像度のEMA計測から除外
}
function drainUploads() {
	const n0 = mdInbox.length + sceneInbox.size + meshInbox.length;
	drainUploads0();
	if (mdInbox.length + sceneInbox.size + meshInbox.length !== n0) lastLoadT = performance.now();   // 何か当てた＝読込の最中
}
function drainUploads0() {
	if (!renderer) return;
	pumpMeshUp();   // 建物の小分け転送（WebGPU・LOW_MEM 既定）＝毎フレーム数 ms ずつ
	if (mdInbox.length) drainMD();
	if (sceneInbox.size) {   // シーン優先＝基図の見た目への効きが大きい（PLATEAUは1フレーム待つだけ）
		const [slot, scene] = sceneInbox.entries().next().value!;
		sceneInbox.delete(slot);
		if (scene && performance.now() - lastCamMoveT < RES_SETTLE_MS) scene.noFade = true;   // 動いている間の差し替えはクロスフェードしない（ズーム中は 60ms 刻みで場面が替わる＝旧場面を半透明で重ねると大きな塗りがちらつく・2026-09-30 本人）
		try { renderer.set("scene", scene, slot); }
		catch (err) { console.error("[render] scene apply failed:", err && ((err as Error).message || err)); }   // 適用失敗も黙らせない（次の merge で回復）
		dirty = true; uploadSkip = 2;
		return;
	}
	drainMesh(MESH_DRAIN_MS);
}
// 建物メッシュの受け口の消化：budget＝0 なら荷（meshData）1 個で打ち切り（従来）。budget>0 なら時間予算の間 続けて当てる（2026-11-06 Galaxy：
// LOW_MEM の msplit=100 で 1 区 138 MB が 134 個の小片になり、1 フレーム 1 個 × 4〜6 fps ＝ 10 秒・送る側は credit 待ち 8.7 s。小片は 1 個 1 MB 級＝1 フレームに何個でも上がる）
let MESH_DRAIN_MS = 0, meshDrainT: ReturnType<typeof setTimeout> | null = null;
function meshDrainTick() { meshDrainT = null; if (!renderer) return; drainMesh(MESH_DRAIN_MS, true); if (dirty) kick(); }
function meshDrainArm() { if (MESH_DRAIN_MS > 0 && !meshDrainT && !renderer?.meshUpBusy?.() && meshInbox.some(i => i.meshData)) meshDrainT = setTimeout(meshDrainTick, 0); }   // 小分け転送（?meshchunk）が上がり切るまでは張らない（空回り防止）＝pumpMeshUp の完了が張り直す   // フレームの合間（GPU 待ちで worker が空いている時間）にも消化する＝低 fps でもフレーム数に縛られない
function drainMesh(budget: number, timer = false) {
	if (!renderer) return;
	const t0 = performance.now(); let did = 0;
	while (meshInbox.length) {
		const item = meshInbox.shift()!;
		if ("vis" in item) {   // 表示切替＝フラグだけ＝同フレームで続けて消化
			renderer.set("meshVis", item.vis, item.name);
			const w = String(item.name);
			if (item.vis ? hiddenWards.delete(w) : !hiddenWards.has(w) && !!hiddenWards.add(w)) dirty = true;   // 変わった時だけ描き直す（伏せ済みを伏せる・出ている物を出す＝絵は同じ）
			continue;
		}
		if ("xf" in item) { renderer.set("meshXf", item.xf, item.name); dirty = true; continue; }   // 変換＝フラグだけ＝同フレームで続けて消化
		if ("cut" in item) { renderer.set("meshCut", item.cut, item.name); dirty = true; continue; }
		if ("sil" in item) { renderer.set("meshSil", item.sil, item.name); dirty = true; continue; }
		if ("custom" in item) { renderer.set("meshCustom", item.custom, item.name); dirty = true; continue; }
		if ("split" in item) { renderer.set("meshSplit", item.split, item.name); dirty = true; continue; }
		if ("env" in item) { renderer.set("meshEnv", item.env, item.name); dirty = true; continue; }
		if ("noClip" in item) { renderer.set("meshNoClip", item.noClip, item.name); dirty = true; continue; }
		if ("imagery" in item) { renderer.set("meshImagery", item.imagery, item.name); dirty = true; continue; }
		if ("ol" in item) { renderer.set("meshOutline", item.ol, item.name); dirty = true; continue; }
		if ("paint" in item) { renderer.set("meshPaint", item.paint, item.name); dirty = true; continue; }
		if ("tint" in item) { renderer.set("meshTint", item.tint, item.name); dirty = true; continue; }
		if ("col" in item) { renderer.set("meshCol", item.col, item.name); dirty = true; continue; }
		if ("posData" in item) { renderer.set("meshPos", item.posData, item.name); dirty = true; continue; }
		const { meshData, name } = item;
		if (meshData && renderer.meshUpBusy?.()) { meshInbox.unshift(item); break; }   // 前のバッチがまだ小分けで上がっている＝次は待たせる（FIFO・持ち過ぎない）
		const ward = String((meshData as { ward?: string } | null | undefined)?.ward || String(name).split("#")[0]);   // renderer と同じ区の決め方（data.ward か名前の # の前）
		const unseen = !!meshData && hiddenWards.has(ward);   // 伏せた区への転送＝画面は変わらない（tiles3d は伏せてから上げる）＝描き直さない
		if (!meshData) hiddenWards.delete(String(name));   // 解放＝renderer も伏せ印を消す
		if (bakeLift && meshData) bakeMeshLift(meshData);
		let deferred = false;
		if (meshData) { meshRx.applied++; did++; if (!meshRx.firstApply) meshRx.firstApply = absNow(); meshRx.applyBytes += (meshData.pos?.byteLength || 0) + (meshData.nrm?.byteLength || 0) + (meshData.idx?.byteLength || 0); }
		const ta = performance.now();
		try { renderer.set("meshSet", meshData, name); }
		finally {
			if (meshData) { const dt = performance.now() - ta; meshRx.applyMs += dt; if (dt > 100) meshRx.applySlow++; if (dt > meshRx.applyMax) { meshRx.applyMax = dt; meshRx.applyMaxAt = absNow() - dt; meshRx.applyMaxKey = String(name); meshRx.applyMaxBytes = (meshData.pos?.byteLength || 0) + (meshData.nrm?.byteLength || 0) + (meshData.idx?.byteLength || 0); } }
			// 小分け転送（WebGPU）：まだ上がっていない＝中身の ArrayBuffer を返せない＝ack は上がり切った時（pumpMeshUp）
			if (item.port && meshData && renderer.meshUpPending?.(String(name))) { meshAcks.set(meshData, item); deferred = true; }
			else if (item.port) ackMesh(item);
		}
		if (!deferred && !unseen) dirty = true;
		if (meshData) { uploadSkip = 2; if (!budget || performance.now() - t0 >= budget) break; }   // 重い転送は1件で打ち切り（budget=0）／予算の間は続ける。転送の山は「次フレームのdt」に出る＝EMA計測を2フレーム除外
	}
	if (did) { if (timer) meshRx.inTimer++; else meshRx.inFrame++; }
	if (meshRx.n && !meshRx.emptyT && !meshInbox.some(i => i.meshData)) meshRx.emptyT = performance.now();   // 受け口が空＝次の片が届くまでは送り手（credit の往復・読み・分割）待ち
	meshDrainArm();
}
// 接地リフトの焼き込み（?bakelift=1・2026-11-04 実機 Mali：建物の頂点ごとの標高参照（elev/elevQ・elev1 でも 1 標本）が VS の床だった）：
// 頂点シェーダが毎フレーム引いていた「足元の地面の高さ × 誇張 × 測地法線」を転送時に 1 回だけ CPU で足し、バッチに liftBaked を立てる
// ＝renderer は noLift と同じく VS の標高参照を飛ばす（PB.alpha.z）。対象は建物メッシュ（lodCounts を持つ PLATEAU・押し出し）だけ＝模型・drape・keep2d・平面統計は従来通り。
// 代償（LOW_MEM 向きの割り切り）：焼いた後の誇張の変更・pitch による地形フェード（真俯瞰で平面）には追従しない＝焼いた時の DEM と誇張で固定。
// 地面は terrain.elevSampler（主アトラスと同じ R01 を CPU で双一次）＝GPU の elev1 と同じ面。DTM 保証域（liftBounds）の外は GPU と同じく持ち上げない（縁 0.05° の smoothstep も同式）。
interface BakeMesh { pos?: ArrayBufferView; origin?: number[]; lodCounts?: ArrayLike<number> | null; noLift?: boolean; drape?: boolean; keep2d?: boolean; liftBaked?: boolean }   // meshData のうち焼きが読む欄（renderer の MeshSetData と同名）
function bakeMeshLift(dd: NonNullable<MeshItem["meshData"]>): void {
	const d = dd as BakeMesh, pos = d.pos, org = d.origin;
	if (!terrain || !(pos instanceof Float32Array) || !org || !d.lodCounts || d.noLift || d.drape || d.keep2d || d.liftBaked) return;
	const lb = terrain.liftBounds();
	d.liftBaked = true;   // 保証域が無い＝GPU も h=0＝焼く物が無い（旗だけ立てて VS の標本を飛ばす）
	if (!lb || elevBase <= 0) return;
	const t0 = performance.now();
	const [ox, oy, oz] = org, n = pos.length / 3 | 0, ell = ellipsoidOn(), R2D = 180 / Math.PI, D2R = Math.PI / 180;
	// 先頭の頂点のセルでサンプラを束ねる（バッチ＝1 区の 1 片＝同じ 1° セルに収まるのが普通・外れた点は中で sampleElev へ）
	const d0 = Math.hypot(ox + pos[0], oy + pos[1], oz + pos[2]) || 1;
	const sample = terrain.elevSampler(Math.atan2(oz + pos[2], ox + pos[0]) * R2D, geodeticOf(Math.asin(Math.max(-1, Math.min(1, (oy + pos[1]) / d0))) * R2D));
	const smooth = (x: number): number => { const t = Math.max(0, Math.min(1, x / 0.05)); return t * t * (3 - 2 * t); };
	for (let i = 0; i < n; i++) {
		const j = i * 3, x = ox + pos[j], y = oy + pos[j + 1], z = oz + pos[j + 2], len = Math.hypot(x, y, z) || 1;
		const lat = geodeticOf(Math.asin(Math.max(-1, Math.min(1, y / len))) * R2D), lon = Math.atan2(z, x) * R2D;
		const k = smooth(Math.min(lon - lb[0], lb[0] + lb[2] - lon)) * smooth(Math.min(lat - lb[1], lb[1] + lb[3] - lat));
		if (k <= 0) continue;
		const h = sample(lon, lat) * elevBase * k;   // 単位球の長さ（m × 誇張/半径）＝VS の hE × F.elevP.x と同じ
		if (h === 0) continue;
		if (ell) { const p = lat * D2R, l = lon * D2R, cp = Math.cos(p); pos[j] += h * cp * Math.cos(l); pos[j + 1] += h * Math.sin(p) / ELL_AXIS_RATIO; pos[j + 2] += h * cp * Math.sin(l); }   // 測地法線の β像（camera.ts ellNormal3D と同式）
		else { pos[j] += h * x / len; pos[j + 1] += h * y / len; pos[j + 2] += h * z / len; }   // 球＝動径
	}
	cpuAcc.up += performance.now() - t0;   // HUD の wcpu(up) に載せる＝転送の山と同じ列
}
// 消化ack＝クレジット返却（例外でも返す＝送出が止まらない）＋器の返却：GPU登録（bufferData/writeBuffer）は
// この時点で同期コピー済み＝pos/nrm/idx の ArrayBuffer を transfer で返し、plateau worker が次の復元で再利用
//（使い捨て根絶＝復元churnのヒープ高水位対策）。共有バッファ等で transfer 不可なら ack だけ（従来動作）。
const meshAcks = new Map<unknown, MeshItem>();   // 小分け転送中の荷 → その ack（荷の同一性で引く）
// 建物メッシュの受け口の計器（?hud=1・HUD の mesh timeline）：受けた荷・GPU へ当てた荷・ack した荷の数と最初/最後の時刻（絶対時刻＝main が navigation 起点へ直す）・pump に使った ms
const meshRx = { n: 0, firstRecv: 0, applied: 0, firstApply: 0, acked: 0, lastAck: 0, pumpMs: 0, applyMs: 0, applyMax: 0, applyMaxAt: 0, applyMaxKey: "", applyMaxBytes: 0, applySlow: 0, applyBytes: 0, inFrame: 0, inTimer: 0, starveMs: 0, emptyT: 0 };   // applyMaxAt/Key/Bytes＝最長の set() がいつ・どの片・何 byte か（絶対時刻＝HUD で navigation 起点へ）・applySlow＝100 ms 超の回数（2026-11-07 実機：1 片だけ 3.6 s）   // applyMs＝renderer.set(meshSet) の中（writeBuffer＝GPU 側の詰まりはここに出る）・inFrame/inTimer＝片を当てた回（フレームの中／合間）・starveMs＝受け口が空で送り手を待った時間
const absNow = () => performance.timeOrigin + performance.now();
function ackMesh(item: MeshItem) {
	meshRx.acked++; meshRx.lastAck = absNow();
	const meshData = item.meshData;
	const rec = meshData ? [...new Set([meshData.pos?.buffer, meshData.nrm?.buffer, meshData.idx?.buffer].filter(b => b && b.byteLength))] as ArrayBuffer[] : [];
	try { item.port!.postMessage({ drained: 1, recycle: rec }, rec); }
	catch { item.port!.postMessage({ drained: 1 }); }
}
// 小分け転送の給餌：毎フレーム時間予算だけ上げる（4ms）。上がり切った区＝描画に載る＝描き直し・ack
// 給餌はフレームの中（4ms）だけでなく、フレームの合間にも timer で続ける（6ms 刻み）＝FPS が低い端末でもフレーム数に縛られずに上がる
//（旧＝フレームの中だけ・4ms×8fps＝毎秒 32ms しか送れず区が何十秒も立たなかった・2026-11-04 実機）。GPU 待ちで worker が空いている時間を使う
let meshUpTimer: ReturnType<typeof setTimeout> | null = null;
function meshUpTick() { meshUpTimer = null; pumpMeshUp(6); }
function pumpMeshUp(ms = 4) {
	if (!renderer?.meshUpPump || !renderer.meshUpBusy?.() && !meshAcks.size) return;
	const tp = performance.now(); const done = renderer.meshUpPump(ms); meshRx.pumpMs += performance.now() - tp;
	for (const d of done) {
		const it = meshAcks.get(d);
		if (it) { meshAcks.delete(d); ackMesh(it); }
		dirty = true;
	}
	if (done.length || renderer.meshUpBusy?.()) { uploadSkip = 2; lastLoadT = performance.now(); }
	if (done.length) { kick(); meshDrainArm(); }   // 立った区を描く（timer から来た時も次の rAF を張る）・待たせていた小片の消化を再開
	if (renderer.meshUpBusy?.() && !meshUpTimer) meshUpTimer = setTimeout(meshUpTick, 0);
}
// キャンバスのリサイズは即適用しない：canvas.width/height 代入はバッファを透明にクリアし、その状態が
// rAF タスク末尾で compositor へ commit されると「地図だけ白抜け→次フレームで描き直し」の1フレーム点滅になる
// （ラベルは別キャンバス＝文字だけ残るので「ベクタータイルの白抜け」に見える）。Mac は res=1 張り付きで
// 無症状、Windows は ANGLE/D3D が遅く動的解像度の段切替が実際に起きる＝切替のたびに点滅が見えていた。
// scheduleRes＝予約だけ立て、適用(applyRes)は frame() の描画直前＝リサイズと全描画が同一タスク＝
// commit される絵は常に完成品。クリア済みバッファは構造的に画面へ出ない（ウィンドウリサイズも同経路）。
let resPending = false;
function scheduleRes() { resPending = true; dirty = true; }
function applyRes() {
	resPending = false;
	if (!canvas || !baseW) return;
	const s = RES_STEPS[resIdx], w = Math.round(baseW * s), h = Math.round(baseH * s);
	if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; dirty = true; }
	if (labelCanvas && (labelCanvas.width !== baseW || labelCanvas.height !== baseH)) { labelCanvas.width = baseW; labelCanvas.height = baseH; }
	if (labelGpuCanvas && (labelGpuCanvas.width !== baseW || labelGpuCanvas.height !== baseH)) { labelGpuCanvas.width = baseW; labelGpuCanvas.height = baseH; }   // 線の字の webgpu canvas も注記と同じフル解像度   // ラベル(文字)は常にフル解像度
	for (const o of overlays.values()) if (o.canvas.width !== baseW || o.canvas.height !== baseH) { o.canvas.width = baseW; o.canvas.height = baseH; }   // オーバーレイも注記と同じフル解像度
}
function tuneRes(drew: boolean) {
	const now = performance.now(), dt = now - lastFrameT;
	lastFrameT = now;
	const skip = uploadSkip > 0 && (uploadSkip--, true);   // PLATEAU転送フレームのdt＝転送コミコミ＝描画の実力でない
	const measured = drew && prevDrew && !skip && dt < 200;   // 連続描画フレームだけ計測（アイドル明け・タブ切替の外れ値は捨てる）
	prevDrew = drew;
	if (!measured) return;
	emaMs = emaMs ? emaMs + (dt - emaMs) * 0.1 : dt;
	drawnN++;
	const gpuMs = (tqExt || (renderer && renderer.hasTQ)) ? gpuEmaRaw + gintEmaRaw : emaMs;   // GPU実測が有る方（GL=tqExt／WebGPU=timestamp-query）を物差しに（下の注）
	const busyMs = emaMs > 50 ? Math.max(gpuMs, emaMs) : gpuMs;
	// 動的な間引き（?meshshed=1）＝解像度の梯子とは独立の時計：動いている間に busyMs > SHED_MS（既定 40 ms＝25 fps 未満）なら即一段
	// （保持 250 ms）。解像度の床を待つと最初の 5 秒（1→0.85→0.7→0.55）が素通り＝実測で効かなかった（2026-11-08 Mali-G615：
	// 発動 5.6 秒・最重の 0〜5 秒は無間引き）。重い 1 フレーム目から 2〜3 フレームで入る。録画中（resPinned）は間引かない
	// 解像度を一段（0.85）下げた後・解像度が効かないと分かった後は、間引きも解像度と同じ 24 ms で進める＝0.7 より先に形を削る
	const moving = now - lastCamMoveT < RES_SETTLE_MS;
	const shedThr = resIdx >= 1 || resNoHelp ? Math.min(SHED_MS, 24) : SHED_MS;
	if (shedOn && !resPinned && now >= shedHoldUntil && busyMs > shedThr && shedIdx < shedMax && moving) {
		pendingUp = false; shedIdx++; setMeshShed(SHED_STEPS[shedIdx]); if (liteMove) setMeshLite(true); shedHoldUntil = now + 250; upStreak = 0;
		console.log(`[render] mesh shed ↓ ≥${SHED_STEPS[shedIdx]} m (busy ${busyMs.toFixed(0)} ms)`);
	}
	if (resProbe && checkResProbe(now)) return;
	if (now < resHoldUntil) return;
	// 物差し：timer query があれば素のGPU時間の合計（map+gint）＝壁時計dtはvsync量子化で、30Hzモニタ
	//（実機のデュアル外部ディスプレイで実測）では常に33ms＝速いGPUでも移動中必ず0.55まで縮む恒常誤判定だった。
	// 解像度を下げて効くのはGPUバウンドの時だけ＝GPU実測が本来の物差し（CPU/カデンス起因のdtで絵を粗くしない）。
	// gint を足すのが肝：球ビュー（デモ飛行）は gint海岸線 ≫ map＝map単独では総GPU予算超過を見逃す。
	// 非対応環境（Safari等）は従来の壁時計へフォールバック＝挙動不変。閾値は従来のまま（24/17.5）。
	// ただし壁時計が 50ms 超（＝30Hz のvsync量子 33ms でも説明できない遅さ）なら壁時計も採る：タイル型GPU（Mali 等）は
	// timestamp-query がタイル処理を取りこぼして過小に出る＝実機 Mali-G615 で 1 フレーム ~120ms でも ×1.0 に張り付いた（2026-11-03）。
	const shapesLeft = shedOn && !resPinned && shedIdx < shedMax && moving;   // まだ削れる形がある（動いている間の建物の間引き）＝0.85 より下へは行かない
	if (!resPinned && !resFixed && !resNoHelp && busyMs > 24 && resIdx < RES_STEPS.length - 1 && !(resIdx >= 1 && shapesLeft)) {
		pendingUp = false;   // また重くなった＝予約中の復帰は取り消し
		const sOld = RES_STEPS[resIdx];
		resIdx++; scheduleRes(); resHoldUntil = now + 350; upStreak = 0; upDelay = Math.min(upDelay * 2, 4800); emaMs = 0;
		// EMAはゼロから再学習させず fill-bound 予測（×(sNew/sOld)²）で継承＝まだ重ければ350ms後に即もう一段
		//（ゼロ化だと再学習+ホールドで降段カスケードが数秒かかり、フル解像度のまま重ビューへ突っ込んだズームがガクつく）。
		const k = (RES_STEPS[resIdx] * RES_STEPS[resIdx]) / (sOld * sOld);
		resProbe = { before: busyMs, k, from: drawnN + RES_PROBE_FRAMES, at: now, mapS: 0, mapN: 0, gintS: 0, gintN: 0, frames: 0 };   // 見込み（×k）が本当に出るかを降段の後の画で確かめる
		gpuEmaRaw *= k; gintEmaRaw *= k;
		console.log(`[render] dynamic res ↓ ×${RES_STEPS[resIdx]}`);
	} else if (!resFixed && (resIdx > 0 || shedIdx > 0) && !(moveResIdx && moving && shedIdx === 0 && resIdx <= moveResIdx) && busyMs > 0 && busyMs < 17.5 && ++upStreak >= upDelay) {   // ?moveres：動いている間はその段より上げない
		pendingUp = true; upStreak = 0; emaMs = 0; gpuEmaRaw = 0; gintEmaRaw = 0;   // 即switchせず予約＝適用は静止フレーム（パン/ズーム中に切替の1重フレームを見せない）
	}
}

// 解像度の効き目の確かめ（RES_STEPS の上の注）。true＝一段戻した（この計測は終わり）
function checkResProbe(now: number): boolean {
	const p = resProbe!;
	if (resPinned || resFixed || now - p.at > RES_PROBE_MS) { resProbe = null; return false; }   // 測れないまま時間切れ（止まった等）＝確かめない
	if (drawnN < p.from) return false;
	p.frames++;
	const hasTQ = !!(tqExt || (renderer && renderer.hasTQ));
	if (hasTQ ? p.mapN < RES_PROBE_MIN : p.frames < RES_PROBE_MIN + 2) return false;
	let fresh = hasTQ ? p.mapS / p.mapN + (p.gintN ? p.gintS / p.gintN : 0) : emaMs;
	if (hasTQ && emaMs > 50) fresh = Math.max(fresh, emaMs);   // busyMs と同じ物差し（タイル型 GPU は timestamp が過小）
	resProbe = null;
	const gain = 1 - fresh / p.before, want = 1 - p.k;
	if (gain >= want * RES_PROBE_GAIN || resIdx === 0) return false;
	resIdx--; scheduleRes(); resNoHelp = true; resHoldUntil = now + 350; emaMs = 0; gpuEmaRaw = 0; gintEmaRaw = 0;
	console.log(`[render] dynamic res ↑ ×${RES_STEPS[resIdx]} (no help: ${p.before.toFixed(0)}→${fresh.toFixed(0)} ms, want −${(want * 100).toFixed(0)}%) = shapes first until rest`);
	return true;
}

// terrain.ensure は視野→セル範囲計算（cameraState＋108回unproject）を伴う＝毎フレームは無駄。
// アトラス構成が変わり得るだけのカメラ移動（視野幅の~10%・ズーム0.05・チルト/方位~1°）があった時だけ呼ぶ。
let lastEnsureT = 0;   // when the last ensure was tried (the throttle while the camera keeps moving)
let lastEnsure: { lon: number; lat: number; zoom: number; pitch: number; bearing: number; w: number; h: number } | null = null;
// c＝dpr補正済みカメラ（動的解像度中は dpr×resScale）。素の cam を渡すと縮小 canvas と食い違い、
// camDist が×s に潰れた（＝ズームインした）仮想視点で標高窓の票を取ってしまう→実視野の遠景が窓の外＝
// 標高ゼロの帯＋窓の縁の壁（スリット）になる（実測: res×0.55 で実視野の3.4%が窓外。res復帰で直る＝
// 「リロードすると綺麗」の正体）。draw と同じ glCam を受け取り、描画と窓計算の視野を常に一致させる。
// 地形リフト球の半径（overlayFrame の lift と同式）：チルト×高標高地で「手前くさび欠け」を作らない選抜のため
// 注記・持ち上げの高さ：描いている地面のタイルから（無い所だけアトラス）＝地形と同じ面（2026-12-19・アトラスは地面のある所では粗い段だけ）
function elevAt(lon: number, lat: number, c: CameraPose): number { return ground?.heightAt(lon, lat) ?? (terrain ? terrain.sampleElev(lon, lat, c) : 0); }
function groundRNow(c: CameraPose) {
	const pt = Math.max(0, Math.min(1, ((c.pitch || 0) - 0.06) / 0.14)), pf = pt * pt * (3 - 2 * pt);
	if (!(pf > 0) || !terrain) return 1;
	const h = elevAt(c.center[0], c.center[1], c) || 0;
	return 1 + Math.max(0, h) * pf * elevBase;
}
// 遠景のリフト球＝遠景層（far）の最大標高：持ち上がった遠景は海面球の地平線より先まで映る＝その先のタイルも画像の選抜に入れる（旧＝中心の標高だけ＝地平線の手前に下地色の帯・2026-10-27）
// タイル単位の地面（EqualTiles）を出している時は、出しているタイルの最大の高さも入れる：その時は遠景層を読まない（farMaxElev＝0）＝球が海面と注視点の高さだけになり、
// 注視点より高い手前の山（草津 z13.55・75°・画面の下端）のタイルが「画面の外」として選ばれず、最後のタイルのスカートが壁に見えた（2026-12-19 Kenji のスクショ・縦長でも横長でも）
let groundTopSent = 0;
function farRNow(c: CameraPose) {
	const pt = Math.max(0, Math.min(1, ((c.pitch || 0) - 0.06) / 0.14)), pf = pt * pt * (3 - 2 * pt);
	if (!(pf > 0)) return 1;
	const h = Math.max(terrain?.farMaxElev ? terrain.farMaxElev() : 0, ground ? ground.maxElev() : 0);
	return h > 0 ? 1 + h * pf * elevBase : 1;
}
function ensureIfMoved(c: CameraPose) {
	const tol = 72 / Math.pow(2, c.zoom);   // 視野スパンの~10%相当(deg)（256px世界のz）
	if (lastEnsure &&
		Math.abs(c.center[0] - lastEnsure.lon) < tol && Math.abs(c.center[1] - lastEnsure.lat) < tol &&
		Math.abs(c.zoom - lastEnsure.zoom) < 0.05 &&
		Math.abs((c.pitch || 0) - lastEnsure.pitch) < 0.02 && Math.abs((c.bearing || 0) - lastEnsure.bearing) < 0.02 &&
		canvas!.width === lastEnsure.w && canvas!.height === lastEnsure.h) return;
	lastEnsure = { lon: c.center[0], lat: c.center[1], zoom: c.zoom, pitch: c.pitch || 0, bearing: c.bearing || 0, w: canvas!.width, h: canvas!.height };
	// false＝標高ローダ未準備（起動直後）。記憶を消して次フレームで再試行——ここで記憶したままだと
	// 「リロード直後にカメラを動かすまで地形が平ら」になる（チルト復元起動で顕在化した）。
	if (terrain!.ensure(c, { w: canvas!.width, h: canvas!.height }) === false) lastEnsure = null;
}

// worker 自前の rAF ループ。dirty かつ cam があれば、最新 cam で mvp 生成→地図→ラベルを同フレームで描く。
// try/catch：draw中の例外が末尾の requestAnimationFrame に到達しないとループが永久死＝最後のフレームで凍結する。
// 失敗フレームは落として次フレームへ（エラーはconsoleに出す＝原因調査可能なまま画は生き続ける）。
// 前のコマの GPU の仕事が終わるまで次のコマを積まない（2026-12-09・WebGPU だけ・WebGL は gpuInFlight が無い＝従来どおり）。
// 積み過ぎると GPU の列が詰まり、ときどき 50 ms を超えるコマになった（東京 75° の 3 往復で、タイル選びの使い回しで CPU が空いた時 0.5→2.5〜3 秒）。
// 終わりの知らせが 250 ms 来ない分は数えない（端末の取りこぼしで止まらない）。
// 2 枚まで（2026-12-09 同日）：1 枚だけだと終わりの知らせが次の vsync に間に合わず、地図を描き直す回数が落ちた（上の「1,168→1,500」は rAF の拍子を数えた誤り）。
// 実際に描き直した回数／秒（M1・1600×900・dpr 2・新しい基図を読みながら 30 秒）：東京パン 制限なし 21〜27／1 枚 17／2 枚 24、大阪で寄る 47〜48／31〜33／45。
// 提出→完了の遅れ（入力から画面まで）：東京 制限なし 140〜170 ms／1 枚 36／2 枚 64
const FIF = 2;
function frame() {
	if (hypsoHoldUntil && performance.now() < hypsoHoldUntil) { setTimeout(kick, 30); return; }   // 陸の色を待つ（最初の 1 回だけ）
	hypsoHoldUntil = 0;
	lastFrameRun = performance.now(); frameTicks++;
	cpuAcc.up = cpuAcc.terr = cpuAcc.map = cpuAcc.gint = cpuAcc.lab = cpuAcc.ov = 0;
	let drew = false, depthBmp: ImageBitmap | null = null;   // depthBmp＝WebGPU の深度の ImageBitmap（#47）＝このフレームの終わりに必ず返す（WebGL のオーバーレイが求めた時だけ作られる）
	try {
		{ const c0 = cpuNow(); drainUploads(); if (memOn) cpuAcc.up = performance.now() - c0; }   // 重いGPU転送（シーン/PLATEAU）の平準化＝1件/フレーム。dirty を立てる＝同フレームの下の描画で反映
		if (dirty && renderer && cam && !holdForBatch(lastFrameRun) && !(FIF > 0 && ((renderer as unknown as { gpuInFlight?: () => number }).gpuInFlight?.() ?? 0) >= FIF)) {   // 読込の最中の止まった画面は束ねる（上の holdForBatch）＝dirty は立ったまま次のティックへ
			if (resPending) applyRes();   // 予約されたリサイズ＝描画の直前に適用（クリア→同一タスクで全描画＝白フレームをcommitさせない）
			dirty = false; drew = true;
			if (!bootMarks.draw0) bootMarks.draw0 = bootEp();   // 最初の描画の始まり（frame1 との差＝最初のフレームの長さ）
			if (clockSet !== clockA) { renderer.set("view", { clock: clockA }); clockSet = clockA; }
			// 動的解像度中は GL 側の dpr に resScale を掛ける＝線の太さ(SDF capsule)が CSS 上で不変。
			// ラベルは自前 canvas（フル解像度）＋自前 cameraState なので素の cam のまま＝幾何は両者で一致する。
			const s = RES_STEPS[resIdx];
			const glCam = s === 1 ? cam : { ...cam, dpr: (cam.dpr || 1) * s };
			// ズーム中(zoom非stable)は標高アトラスを再構築しない＝cellRes連続変化による陰影チラつきを防ぐ（main が opts.terrainGate で通知）。
			// noTerrain＝全球ビュー(z<4)では地形そのものが不要。ensure には draw と同じ glCam＝縮小 canvas と整合する視野を渡す。
			// a camera that never rests (one that follows a moving model every frame: Cesium's trackedEntity) would never build the atlas: while
			// moving, build it once at the start and then at most once a second while the zoom holds (a zoom still waits for the rest: its
			// cell size changes continuously), and still only when the view moved past ensureIfMoved's tolerance
			const terrC0 = cpuNow();   // 地形の窓（標高アトラス）＋画像タイルの選抜＝HUD の terrain
			if (terrain && !opts?.noTerrain && (opts?.terrainGate !== false || !lastEnsure || (lastFrameRun - lastEnsureT > 1000 && Math.abs(glCam.zoom - lastEnsure.zoom) < 0.12))) { lastEnsureT = lastFrameRun; ensureIfMoved(glCam); }
			// 真上（傾き 0.06 rad 以下）も地面のタイルは作る（2026-12-18）：地形は描かない（標高の倍率 0）が、陰影・段彩を GPU がタイルの標高から焼く材料になる
			//   （旧＝作らなかった＝真上の陰影・段彩は relief の worker〈CPU〉が 512 画素の絵を描いていた）。全球ビュー（noTerrain）だけは作らない
			if (ground) { if (opts?.noTerrain) ground.update({ ...glCam, zoom: 0 }, canvas!.width, canvas!.height);
				 else ground.update(glCam, canvas!.width, canvas!.height, { groundR: groundRNow(glCam), farR: farRNow(glCam) });
				// 出している地面の最大の高さ（50 m に切り上げ・変わった時だけ）を main へ＝基図のタイル選びの遠景のリフト球（farR）にも使う（2026-12-19 草津の手前の山で道が途切れた）
				const gt = Math.ceil(ground.maxElev() / 50) * 50; if (gt !== groundTopSent) { groundTopSent = gt; postMessage({ type: "groundTop", m: gt }); } }   // タイル単位の地面＝視点から選んで足りない分を作る（全球ビューでは出さない）
			// 画像タイル層：カメラ不変・在庫不変なら選抜は走らない（raster.js が camKey で判定）。groundR＝地形リフト球（塗りの選抜と同じ流儀）
			if (raster) raster.update(glCam, canvas!.width, canvas!.height, { groundR: groundRNow(glCam), farR: farRNow(glCam), backFaces: globeBackW, moving: opts?.terrainGate === false || lastFrameRun - lastCamMoveT < RES_SETTLE_MS });   // moving＝入力中/飛行中/静定前＝取得の並列を絞る（着地で戻す）
			if (memOn) cpuAcc.terr = performance.now() - terrC0;
			let fogAnim = false;
			const pfT0 = perfOn ? performance.now() : 0;
			tqPoll();   // 溜まった GPU タイマ結果を回収（数フレーム遅れで確定）。perf HUD専用→常時＝GPU格付けの給餌
			// 遷移時AA：カメラ移動から RES_SETTLE_MS 以内・またはアニメ自前継続中＝1x 直描き。resPinned（録画）＝
			// 常時4x（映像に段数切替の瞬きを混ぜない）。aaOn の品質フレームは連続描画でない＝tuneRes の計測対象外。
			const aaOn = !aaDyn || resPinned || (!animCont && lastFrameRun - lastCamMoveT > RES_SETTLE_MS && lastFrameRun - lastTimeT > RES_SETTLE_MS);   // 時計で動く間も 1x（#125）
			let dOpts: RwOpts | null | undefined = noBld ? { ...opts, noBld: 1 } : opts;
			if (aaDyn && !aaOn) dOpts = { ...dOpts, aa: false };
			dOpts = { ...dOpts, moving: opts?.terrainGate === false || lastFrameRun - lastCamMoveT < RES_SETTLE_MS };   // 動いている間（raster.update の moving と同じ物差し）＝地形メッシュを粗い index で（?terrcoarse）・線の標高を軽く（?lineelevmove）
			// シーンの深度の書き出し（#47）：申し出たオーバーレイがある間だけ。GL2＝begin〜end の間は本体を FBO へ描く／WebGPU＝end が 1 パス足す
			const ovDepth = overlayWantsDepth();
			const dWant = depthOk && !!renderer.depthOut && (ovDepth || (postOn && !!glRef));   // 後処理（PR-8）は GL2 だけ FBO を要る（WebGPU は flush で掛ける）
			if (dWant !== !!dOutH) {
				try { dOutH = renderer.depthOut!(dWant); if (dWant && !dOutH) depthOff("unavailable"); }   // null＝この環境では作れない＝以後申し出ても作らない
				catch (e) { depthOff(e); }
			}
			let dBegun = false;
			for (let k = 1; k < drawX; k++) { renderer!.draw(glCam, dOpts); if (gint) gint.draw(glCam, renderer!.gintCtx(), true); renderer!.flush?.(); }   // ?bench の負荷倍率＝余分の絵（同じカメラ・同じ絵＝最後の 1 回が画面に残る）
			if (dOutH) { try { dBegun = dOutH.begin(); } catch (e) { depthOff(e); } }
			// 注記（T-P2）＝層の位置に描く字がある時は地図より先に描く（地図のパスがその字を層の間で draw する）・無ければ今までどおり地図の後
			let animating: boolean | null = null;
			if (textInPass) { const c0 = cpuNow(); animating = drawLabels(); if (memOn) cpuAcc.lab += performance.now() - c0; }
			{ const c0 = cpuNow(); tqSpan("map", () => { fogAnim = renderer!.draw(glCam, dOpts); }); if (memOn) cpuAcc.map = performance.now() - c0; }   // cameraState=mvp生成 + GL描画（軽い）。true=フォグ追従が収束中
			const pfT1 = perfOn ? performance.now() : 0;
			{ const c0 = cpuNow(); tqSpan("gint", () => { if (gint) gint.draw(glCam, renderer!.gintCtx()); }); if (memOn) cpuAcc.gint = performance.now() - c0; }   // 知性の層＝同フレーム同カメラで1パス（泳ぎ根治）。山岳ビューは地形深度に参加（隠線＝淡破線）
			renderer.flush?.();   // webgpu＝gint パスまで積んだフレームを resolve→submit（WebGL は undefined＝無縁）
			let depthFrame: DepthFrame | null = null;   // GL2＝FBO を閉じて画面へ写す・深度を詰めて読む／WebGPU＝submit 後に 1 パス
			if (dBegun) { try { depthFrame = dOutH!.end({ depth: ovDepth }); if (depthFrame && !depthFrame.pixels && !depthFrame.bitmap) depthFrame = null; const bm = depthFrame?.bitmap; if (typeof bm === "function") depthFrame!.bitmap = () => depthBmp ??= bm(); else depthBmp = bm || null; } catch (e) { depthOff(e); } }   // 後処理だけ＝深度は詰めない（pixels null）
			if (perfOn) {
				const pfT2 = performance.now();
				pfN++; pfMap += pfT1 - pfT0; pfGint += pfT2 - pfT1;
				if (pfT2 - pfLast > 2000 && pfN > 0) {
					const glErr = glRef ? glRef.getError() : -1;   // 0以外＝どこかの draw が GL エラーを出している（perf 時のみ照会＝パイプライン停止を常用経路に持ち込まない）
					const gm = tqN.map ? (tqSum.map / tqN.map).toFixed(2) : "-";     // GPU 実時間（timer query・数フレーム遅れの平均）
					const gg = tqN.gint ? (tqSum.gint / tqN.gint).toFixed(2) : "-";
					const gs: GintStats = gint ? gint.stats() : { drawn: 0, fbo: 0, pickMs: 0, rank: -1, tierW: -1, edges: 0, tiers: 0, tiersDone: false, total: 0 };
					// backend＋ema（壁時計＝両BE比較可）を先頭へ＝?perf=1 の A/B はこの ema を並べる。gpuMap/gpuGint は WebGL のみ（timer query）
					console.log(`[perf] backend=${backendName} ema=${emaMs.toFixed(1)}ms f=${pfN} map=${(pfMap / pfN).toFixed(2)}ms gint=${(pfGint / pfN).toFixed(2)}ms gpuMap=${gm}ms gpuGint=${gg}ms${renderer?.shadowStats?.() ? ` gpuShadow=${shadowEmaRaw.toFixed(2)}ms` : ""} res=${RES_STEPS[resIdx]} aa=${aaDyn ? lastAA : "-"} lab=${labEma.toFixed(2)}ms(collide ${labCollide.toFixed(1)}) labels=${labN} glyphs=${labGlyphs} err=${glErr} drawn=${gs.drawn} fbo=${gs.fbo} pick=${gs.pickMs.toFixed(0)}ms rank=${gs.rank} tierW=${gs.tierW} edges=${gs.edges}/${gs.total} tiers=${gs.tiers}${gs.tiersDone ? "✓" : "…"} runs=${gs.runs}/${gs.chunks} vb=${gs.vb ? gs.vb.join(",") : "null"}`);
					pfLast = pfT2; pfN = 0; pfMap = 0; pfGint = 0;
					tqSum.map = tqSum.gint = tqN.map = tqN.gint = 0;
				}
			}
			if (!textInPass) { const c0 = cpuNow(); animating = drawLabels(); if (memOn) cpuAcc.lab += performance.now() - c0; }   // 注記（層の位置に描かない時）＝地図の後
			{ const mi = labelLayer?.takeMissing?.(); if (mi) postMessage({ type: "labelImageMissing", names: mi }); }   // 記号帳に無い名前＝main が styleimagemissing を鳴らす（1 回だけ）
			const ovC0 = cpuNow();
			const ovMore = overlayFrame(cam, depthFrame);
			if (memOn) cpuAcc.ov = performance.now() - ovC0;            // 同一フレームのオーバーレイ（地震等）＝注記の後・同じ cam（#13）・シーンの深度（#47）
			const clockSpin = clockA && clockA.rate !== 0 && clockA.rate !== 1 && cam.zoom < 5;   // 時計の早送り/巻き戻し中は夜の側と星が動き続ける（z<5＝星空劇場が見える間だけ）
			const accMore = !!renderer.accumulating?.();   // 静止の積み上げ（WebGPU・2026-11-01）＝続きを描くが遷移扱いにしない（4x の品質フレームのまま積む）
			if (animating || fogAnim || ovMore || clockSpin || accMore) dirty = true;        // フェード/フォグ追従の継続は自前で次フレーム（main関与なし）
			animCont = !!(animating || fogAnim || ovMore || clockSpin);   // 遷移時AA：自前継続の連続フレーム（フェード・フォグ・オーバーレイの続き＝衛星・時計の早送り）も遷移扱い（1x・#125）
			lastAA = aaOn ? 4 : 1;                                   // 静止時の品質フレーム発火判定（下の !drew 節）
			if (!sentFrame1) { sentFrame1 = true; postMessage({ type: "frame1", backend: backendName, pt: ptActive, boot: { marks: { ...bootMarks, frame1: bootEp() }, dur: bootDur, cpu1: { ...cpuAcc, total: performance.now() - lastFrameRun, ...(textSink ? (b => ({ glyphs: b.baked, glyphFirst: b.firstMs, glyphBake: b.bakeMs }))(textSink.bakeStats()) : {}) } } }); memOn = memWant; }
			if (frameEvents) postMessage({ type: "frame", cam: { center: cam.center, zoom: cam.zoom, pitch: cam.pitch, bearing: cam.bearing, fovy: cam.fovy, dpr: cam.dpr, centerAlt: cam.centerAlt }, t: performance.now() });   // この絵の cam＝main の custom 層はこれで描く（main の最新 cam で描くと地図と注記より先行してカクつく）   // 初描画成功＝main の起動ウォッチドッグを解除（backend はスモークテスト用）
			if (stayProbe === 1 && renderer.readback) {   // flush 直後の同一タスク＝present 前のテクスチャを読む（snapshot と同じ掟）
				stayProbe = 2;
				renderer.readback().then(r => {
					if (!r) return postMessage({ type: "gpuPix", nz: -1, total: 0 });
					const px = new Uint8Array(r.base); let nz = 0;
					for (let i = 0; i < px.length; i += 4) if (px[i] | px[i + 1] | px[i + 2] | px[i + 3]) nz++;
					postMessage({ type: "gpuPix", nz, total: px.length / 4 });
				}).catch((e: Error) => postMessage({ type: "gpuPix", nz: -2, total: 0, err: String(e && e.message) }));
			}
			// ?hud=1 の状態盤テレメトリは dirty ブロックの外（frame 末尾）へ移設＝静止中も送る（FPS が実測で 0 に落ちる／メモリは動き続ける）。
			// ?drawhud=1：直近フレームの描画実績を ~3Hz で main へ（実機の画面に出す計器）。
			// 「背景が黒」の時に塗りの枚数がゼロなら CPU/状態側、枚数が出ているのに黒なら GPU 側＝二分の起点。
			if (drawHudOn && performance.now() - drawHudLast > 350) {
				drawHudLast = performance.now();
				postMessage({ type: "drawhud", d: renderer?.dbg?.() || null, backend: backendName });
			}
		}
		if (glRef && !sentCtxLost && glRef.isContextLost()) { sentCtxLost = true; postMessage({ type: "contextlost" }); }   // GPU喪失＝mainが立て直す
	} catch (e) {
		dOutH?.abort();   // 深度の書き出し中（GL2 の FBO 読み替え）に落ちた＝画面の束縛を素へ戻す
		console.error("[render] frame exception (frame dropped, continuing)", (e as Error)?.message, (e as Error)?.stack);
		// 初回だけ main へ通報＝モバイル等で worker コンソールが見づらい環境の一次診断（window.__drawErr に残る）。
		// 毎フレーム失敗系（例：バックエンド固有の非対応）は frame1 が来ない＝この通報が唯一の手掛かりになる。
		if (!sentDrawErr) { sentDrawErr = true; postMessage({ type: "drawErr", msg: String((e as Error)?.message || e), stack: String((e as Error)?.stack || "").slice(0, 400) }); }
	} finally { depthBmp?.close(); }   // WebGPU の深度の ImageBitmap＝全オーバーレイが上げ終えた（途中で落ちても）＝返す
	if (snapWait.length && sentFrame1 && renderer && cam) snapFlush();   // 起動直後に預かった撮影＝最初の実描画の後に撮る
	tuneRes(drew);
	const nowT = performance.now();
	if (memOn && drew) {
		const tot = nowT - lastFrameRun;
		cpuMax = Math.max(cpuMax, tot);
		framesDrawn++;
		const plog = renderer?.pipeLog?.(); const made = plog ? plog.slice(pipeSeen) : []; if (plog) pipeSeen = plog.length;   // このフレームで頼んだパイプライン
		const toAbs = performance.timeOrigin;
		if (framesDrawn > 1) for (const e of made) if (pipesLate.length < PIPES_LATE_MAX) pipesLate.push({ label: e.label, ms: e.ms, at: toAbs + e.at });
		if (tot > SLOW_FRAME_MS && slowFrames.length < SLOW_FRAMES_MAX) slowFrames.push({ at: toAbs + lastFrameRun, ms: tot, ...cpuAcc, pipes: made.map(e => e.label) });
		const k = cpuEma.total ? 0.15 : 1;
		cpuEma.total += (tot - cpuEma.total) * k;
		for (const key of ["up", "terr", "map", "gint", "lab", "ov"] as const) cpuEma[key] += (cpuAcc[key] - cpuEma[key]) * k;
	}
	if (drew) { lastDrewT = nowT; hudFrames++; hudTotal++; (self as { __lastDraw?: number }).__lastDraw = performance.timeOrigin + nowT; (self as { __draws?: number }).__draws = hudTotal; }   // __lastDraw＝最後に実際に描いた時刻（物差し：止まってから描画が落ち着くまで）   // hudFrames＝?hud=1 の FPS 用（この窓で実際に描いた枚数）
	if (!drew && (resNoHelp || resProbe) && nowT - lastDrewT > RES_SETTLE_MS) { resNoHelp = false; resProbe = null; }   // 止まった＝次の動きでまた解像度の効き目を確かめる
	if (!drew && (resIdx > 0 || shedIdx > 0) && nowT - lastDrewT > RES_SETTLE_MS && (!resFixed || shedIdx > 0)) {
		// 静止が RES_SETTLE_MS 続いた＝止まれば画面が鮮明に戻る。段階を踏まず一気に res=1（静止フレームは全解像度でも軽い）。間引きも同時に全部戻す
		pendingUp = false; if (!resFixed) resIdx = 0; scheduleRes(); resHoldUntil = nowT + 700;
		if (shedIdx > 0) { shedIdx = 0; setMeshShed(0); setMeshLite(false); console.log(`[render] mesh shed ↑ all (idle restore)`); }
		if (!resFixed) console.log(`[render] dynamic res ↑ ×1 (idle restore)`);
	} else if (!resFixed && !drew && pendingUp) {   // 軽い連続描画で予約された段階復帰（従来路）。切替の1重フレームが操作中に見えない
		pendingUp = false;
		// 下ろした順の逆：0.85 より下の解像度（最後の手段）→ 間引き → 0.85 の順に戻す（2026-11-11・解像度の粗さの方が目に付く）
		if (resIdx > 1 || (resIdx > 0 && shedIdx === 0)) {
			resIdx--; scheduleRes(); resHoldUntil = nowT + 700;
			console.log(`[render] dynamic res ↑ ×${RES_STEPS[resIdx]} (applied at idle)`);
		} else if (shedIdx > 0) {
			shedIdx--; setMeshShed(SHED_STEPS[shedIdx]); if (shedIdx === 0) setMeshLite(false); dirty = true; resHoldUntil = nowT + 700;
			console.log(`[render] mesh shed ↑ ≥${SHED_STEPS[shedIdx]} m (applied at idle)`);
		}
	}
	// 遷移時AA：静止が RES_SETTLE_MS 続き画面が 1x のまま＝4x 品質フレームを1枚（解像度の静止復帰と同じ時計。
	// 上の静止復帰 res ブロックが dirty を立てた時も次フレームは cam 不動＝aaOn＝同じ1枚で 4x になる）。
	if (!drew && aaDyn && lastAA === 1 && nowT - lastDrewT > RES_SETTLE_MS) dirty = true;
	// ?hud=1（旧mem=1）：状態盤テレメトリを~2Hzで main へ。dirty 外＝静止中も送る。terrain LRU＋JSヒープ＋GPU固定＋
	// 描画実測（fps＝窓内の実描画枚数／frameMs＝emaMs／res＝動的解像度）＋backend/GPU名。plateau/tiles/navigator は main 側が合算。
	// GPU メモリの共有の台帳（main の gadgets/membudget.ts）へ、地図の固定分（標高・地面アトラス・MSAA・タイルのプール・影・画像層）を知らせる。2 s ごと・8 MB 以上変わった時だけ
	if (renderer && nowT - gpuMemLast > 2000) {
		gpuMemLast = nowT;
		const e = renderer.memEstimate?.() as Record<string, number> | undefined;
		let b = raster?.bytes?.() || 0; if (e) for (const k in e) if (typeof e[k] === "number") b += e[k];
		if (Math.abs(b - gpuMemSent) > 8 << 20) { gpuMemSent = b; postMessage({ type: "gpuMem", bytes: b }); }
	}
	if (memOn && renderer && nowT - memLast > 500) {
		const fps = nowT > memLast ? Math.round(hudFrames * 1000 / (nowT - memLast)) : 0;
		const drawL = hudFrames > 0 ? drawStatLine(hudFrames * drawX) : undefined;   // ?drawstat=1＝1 回の描画あたりの描画命令（描かなかった窓は前の値を残す）
		hudFrames = 0; memLast = nowT;
		postMessage({ type: "mem", terrain: terrain?.bytes?.() || 0, heap: (performance as PerfMem).memory?.usedJSHeapSize || 0, gpu: renderer?.memEstimate?.() || null, raster: raster?.bytes?.() || 0,
			fps, frames: hudTotal, at: nowT, frameMs: emaMs, res: RES_STEPS[resIdx], shed: SHED_STEPS[shedIdx], lite: liteMove && shedIdx > 0, backend: backendName, gpuName: hudGpuName,
			gpuMap: gpuEmaRaw, gpuGint: gintEmaRaw, gintL: gintLayerLine(), ...(drawL ? { drawL } : {}), aa: lastAA, hitch: (self as RwSelf).__perfHitch || null, terr: renderer?.terrStats ? renderer.terrStats() : null, meshDraw: renderer?.meshStats ? renderer.meshStats() : null,
			gpuShadow: shadowEmaRaw, shadow: renderer?.shadowStats ? renderer.shadowStats() : null, lab: { ms: labEma, collideMs: labCollide, labels: labN, glyphs: labGlyphs, win: { f: labWin.f, colN: labWin.colN, col: labWin.col, colMax: labWin.colMax, loop: labWin.loop, line: labWin.line, end: labWin.end, cands: labWin.cands }, ...(textSink ? textSink.bakeStats() : {}) }, cpu: { ...cpuEma, max: cpuMax }, meshRx: { ...meshRx, inbox: meshInbox.length }, slow: slowFrames, pipes: pipesLate });
		cpuMax = 0; labWin.f = labWin.colN = labWin.col = labWin.colMax = labWin.loop = labWin.line = labWin.end = 0;   // 影の深度パス（#112 段 0）＝GPU 時間 EMA と窓・落とした物・描いた/省いた回数（消している間は null）   // perf plan Phase 0：GPU 実時間の EMA（現解像度）・直近の AA 段・引っ掛かり累計・地形チャンクの刈り（P4）＝ベンチ台（t-perfbench）が読む
	}
	// 描くもの（dirty・未消化の転送・予約）がある時だけ次の rAF を張る。無ければ寝る＝受信の kick() か静止タイマ（armSettle）か
	// ポンプ（33ms 毎に 100ms 無音を検知＝iOS の rAF 不発の救済）が起こす。cam未着の間は rAF を寝かせる（dirtyはcam不在だと消費されず立ちっぱなし＝条件に使えない）。ポンプ10Hzが駆動し、message配給の窓を開ける（iOS飢餓仮説の治癒）
	// 束ねで待っている間も dirty は立ったまま＝次の rAF を張る（読込の最中だけの短い窓）。タイマで寝て待つ版は
	// 層の切替直後の撮影（t-koppenfill）で古い絵を返す回があった＝確実な rAF の側に倒す（2026-10-19）
	// 描いた後 IDLE_GRACE_MS は従来どおり毎フレーム起きる（直後に続く仕事＝層の切替・知性の層の収束などの間合いを変えない）。それを過ぎて
	// 何も無ければ寝る＝止まった地図は毎 vsync 起きない（受信の kick・静止タイマ・ポンプが起こす）
	if (dirty || resPending || pendingUp || mdInbox.length || sceneInbox.size || meshInbox.length || meshAcks.size || renderer?.meshUpBusy?.() || snapWait.length || nowT - lastDrewT < IDLE_GRACE_MS) kick();
	else armSettle();
}
