// @ortho-earth/core: 球面ベクタタイル描画エンジン（MVT を正射の球面に直描き・WebGPU/GL2）。地域を知らない硬い層（LAYERS.md）。
// 地球儀のホストは @ortho-earth/globe、日本の地図は @ortho-earth/japan（SDK）がこれを包む。v1 の ortho-map とは無関係。
// TS 化 段 3（batch G2）：根の口そのもの（旧 types/index.d.ts を畳んだ）。段 4 で renderer（gl/**・gpu/**）と 2D 注記（labels2d）も .ts になった。
export { evalExpr, truthy, originOfLayer, pickImage, IMG_ALT, KNOWN_OPS, unknownOps, setGlobalState, getGlobalState, usesGlobalState, exprDeps, exprKind } from "./expr.ts";
export type { Expression, ExprContext, FormatSection, ExprKind, ExprDeps } from "./expr.ts";
export { packMLLayers, buildMLTable, zoomSensitivity, ML_ID_KEY, ML_IX_KEY, ML_CZ0_KEY, ML_CZ1_KEY, ML_CEZ_KEY } from "./mltables.ts";   // MapLibre 形の fill/line/circle → gint の表（互換の段 4）
export { parseRGBA, isColor } from "./color.ts";
export type { RGBA } from "./color.ts";
export { fetchMVT, decodeTile, loadTileFormat, registerTileFormat } from "./decode.ts";   // タイル形式の登録簿（MVT 既定・MLT は @ortho-earth/tile-formats・#88）
export type { TileFormat, DecodedTile, DecodedLayer } from "./tileformat.ts";
export { queryTiles, sourceFeatures } from "./query.ts";   // 描画結果への問い合わせ（queryRenderedFeatures 相当＝描いているタイルを取り直して今のスタイルで当てる）
export type { QueryFeature, QueryOptions, SourceFeaturesOptions } from "./query.ts";
export { lonLatToTile, tileLocalToLonLat, tileBounds } from "./tile.ts";
export type { TileXYZ } from "./tile.ts";
export { buildTileDrawList, paintFast } from "./build.ts";
export { layerPaintZoom } from "./paintzoom.ts";   // ズーム連続と setPaintProperty の速い道（main の api/style.ts）
export type { PaintZoom } from "./paintzoom.ts";
export { layerPaintTable, paintTableFast } from "./painttable.ts";   // paint 表の (b) 類＝setPaintProperty の地物を読む値（main の api/style.ts）
export type { PtLayer } from "./painttable.ts";
export { setPowerPreference, powerPreference, glAttrs } from "./gpupower.ts";   // GPU の選び方（既定 high-performance・2026-11-03）
export type { GpuPowerPreference } from "./gpupower.ts";
export { createRenderer } from "./gl/renderer.ts";
export type { Renderer } from "./gl/renderer.ts";
export { createGintLayer } from "./gl/gint/embed.ts";
export { buildFidStyle } from "./gint/style.ts";
export { buildLabels } from "./labels.ts";
export { parseFontStack, fontCss } from "./fontstack.ts";   // text-font → CSS の書体（段 2）
export { LABEL_FONT_STACK } from "./labels2d.ts";   // 注記の既定の書体の束（起動の温めと揃える・2026-11-06）
export type { FontStack } from "./fontstack.ts";
export { buildGeoJSONOverlay, pointInFeature } from "./geojson.ts";
export { buildBuildings, buildDrapedGeometry } from "./buildings.ts";
export { downsampleFlipped } from "./elevation.ts";
export type { ElevGrid, ElevTileGrid } from "./elevation.ts";
export { createLabelLayer } from "./labels2d.ts";
export type { LabelLayer } from "./labels2d.ts";
export * from "./camera.ts";   // カメラは全部（@ortho-earth/core/camera と同じ口＝projectClip・viewRays・sphereRayUniforms・anchorUV・ellAxisRatio も根から読める・2.0）
export { createFlight, shortBearingOf, easePlan, mlFlyPlan, ML_EASING, bezierEasing } from "./flight.ts";
export type { FlightController, CreateFlightOptions, MLFlyOptions } from "./flight.ts";
export { createInput, isTypingTarget, INERTIA, INERTIA_WINDOW_MS, HANDLER_NAMES, bezierEase, inertiaOf, inertiaOf2, snapZoom, tiltDragRates } from "./input.ts";
export type { HandlerName, InertiaOptions, InputOptions, InputController, TiltDrag } from "./input.ts";
export { parseViewHash, buildViewHash, wrapLon } from "./viewurl.ts";
export { selectLOD } from "./tilecover.ts";
export type { SelectLODOptions } from "./tilecover.ts";
export { mlTileZoomOf, mlCalculateTileZoom, ML_FOV_DEG } from "./mlcover.ts";   // MapLibre のタイルの z の選び方（目盛り mercator／maplibre）
export { createPipeline } from "./pipeline.ts";
export type { Pipeline, PipelineOptions } from "./pipeline.ts";
export { setWorkerFactory } from "./workerFactory.ts";   // worker の入口を差し替える（役割 "ortho:scene" / "ortho:tile" / "ortho:height"・createPipeline の workerFactory でも可・2026-09-22）
export type { WorkerRole, WorkerFactory } from "./workerFactory.ts";
export { createTerrain } from "./terrain.ts";
export type { Terrain, TerrainOptions } from "./terrain.ts";
export { drawnHeight, BLD_FLAT_PITCH } from "./bldrise.ts";
export { geodesicDistance, geodesicArea, primeVerticalRadius, meridionalRadius, AUTHALIC_R, WGS84 } from "./geodesic.ts";
export { ELLIPSOID, ELLIPSOIDS, ELL_AXIS_RATIO, ellipsoidName, parseEllipsoidName, type Ellipsoid, type EllipsoidName } from "./ellipsoid.ts";   // 地図の楕円体（既定 WGS84・GRS80 も選べる・2026-12-20）
export { WORLD_PAL_DEFAULT } from "./worldpal.ts";
export { pmtilesInfo, isRasterTileType, fetchPMTilesRaw, opfsPMTilesUrl, compositePMTilesUrl, compositeMembers, finalMember } from "./pmtiles-src.ts";   // isRasterTileType＝?pm= のアーカイブがラスタ（png/jpeg/webp/avif）か＝画像タイル層へ回す判定   // PMTiles アーカイブの自己申告（bbox/ズーム域/層名）＝範囲制御の正本。消費者が bbox を手で持たないための口
export type { PMTilesInfo } from "./pmtiles-src.ts";
export { importPMTiles, listPMTiles, removePMTiles, readPMTilesHeader, safePMTilesName, storageInfo, requestPersist } from "./opfs-store.ts";   // 端末の OPFS に置く PMTiles の出し入れ（UNMAP オフライン版 M2）
export type { StoredPMTiles, PMTilesHeaderInfo } from "./opfs-store.ts";
export { openExtractSource, planExtract, writeExtract, trimPlan, maxZoomWithin, idRanges, worldRanges, splitZ8Rect, z8Around, z8OfBbox, z8Bbox, z8Count } from "./pmtiles-extract.ts";   // 大きな PMTiles から z8 矩形を Range で切り出す（UNMAP オフライン版 M3）
export type { ExtractPlan, ExtractSource, ExtractSink, Z8Rect, PMEntry, PMHeader } from "./pmtiles-extract.ts";
export { createRaster } from "./raster.ts";   // 画像タイル層（メルカトル XYZ ラスタ・render worker 常駐）
export type { Raster, RasterOptions } from "./raster.ts";
export { createRasterSource, expandTemplate, normalizeSpec, wmsTemplate, wmtsFromCapabilities } from "./raster-src.ts";   // z/x/y→ImageBitmap のプロバイダ契約（xyz/pmtiles/port）
export type { RasterSpec, RasterSource } from "./raster-src.ts";
export { splitMapLibreStyle, loadMapLibreStyle, resolveVectorSource, tileUrlOf, convertLayer, convertFilter, convertValue, isExpressionFilter, shiftLayerZoom, shiftZoomExpr, normalizeMLLayer, layerDzOf, rescaleZoomExpr, rescaleZoomNum, DZ_KEY, mlUnknownOps, validateMLStyle } from "./mlstyle.ts";   // 外来の MapLibre style.json を基図 style へ（#33）
export type { MLLayer, StyleIssue } from "./mlstyle.ts";
export { createDemSource, decodeDEM, normalizeDemSpec } from "./dem-src.ts";   // 外来の標高タイル（raster-dem・#36）
export type { DemEncoding, DemHeights, DemLoad, DemPixels, DemSpec, DemSpecInput, DemSource } from "./dem-src.ts";
export { createHpxDem, sharedHpxDem, setSharedHpxDemBudget, hpxDemUrl, checkHpxDemIndex, hpxOrderForZoom, hpxDemOrderFor, hpxDemStored, hpxDemStoredBelow, hpxDemPixelM, hpxDemMPerPxOfZoom } from "./elevation/hpxdem.ts";   // EqualTiles の標高（hpxd・面ごとの PMTiles）の読み口＝番地・窓・1 点・メルカトルの 1 枚・RTIN
export type { HpxDem, HpxDemIndex, HpxDemMesh, HpxGroundPatch, HpxDemOptions, HpxDemRawFetcher, HpxDemStats, HpxDemTile } from "./elevation/hpxdem.ts";
export { createHpxDemSource } from "./elevation/hpxdem-src.ts";
export { createHpxGround } from "./hpxground.ts";   // タイル単位の地面（RTIN）の出し入れ＝WebGPU の描き手へ
export type { HpxGround, HpxGroundOptions, HpxGroundStats } from "./hpxground.ts";
export { rtinHeightAt } from "./elevation/hpxrtin.ts";   // RTIN の面の高さ（描かれる地面に物を乗せる）
export type { RtinMesh, RtinWindow } from "./elevation/hpxrtin.ts";
export type { HpxDemSpecInput } from "./elevation/hpxdem-src.ts";
export { loadGeoid, geoidHeight } from "./geoid.ts";   // ジオイド高（EGM96 30 分・楕円体高 → 標高）
