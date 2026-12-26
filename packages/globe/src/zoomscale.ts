// zoom の目盛り（2026-09-26・MapLibre 互換の計画＝maplibre-compat.md）。
// このエンジンの z は 256px 世界（ortho-core camera.js の WORLD_PX）＝MapLibre の z より 1 大きい（同じ縮尺で z が 1 段深い）。
// 起動時の旗 createGlobe({ zoomScale: "maplibre" }) を立てた地図は、公開面の「数」の zoom を MapLibre の z で受け渡しする
// （入力 +1・出力 −1）。文字列（URL hash・view 文字列）と台本の族はエンジン z のまま。旗が無ければ何も換算しない。
//
// ★このファイルは換算の唯一の正典。換算する所（起動オプション・外側の顔 mlfacade.js・ML 形の層と source の dz）は
//   必ずここの表と関数を使う。表に無い公開メンバーは検定（tests/zoomscale.mjs・t-mlcompat の実行時キー）で落ちる＝
//   新しいメソッドを足したら、ここで分類してから（zoom を運ばないなら "none"）。
//
// 分類：
//   "none"   zoom の数を運ばない
//   "in"     zoom の数を受け取る（旗なら +dz して素へ）
//   "out"    zoom の数を返す（旗なら −dz して利用者へ）
//   "io"     両方
//   "layer"  MapLibre 形の層・source を受け渡す（dz は層と source に登録＝normalizeMLLayer）
//   "event"  イベントの口（e.zoom を運ぶ物がある）
//   "gadget" / "raster" 下の表で個別に分類
//   "engine" zoom の数を運ぶがエンジン z のまま（文書に明記する例外）

export const ML_DZ: number = 1;   // エンジン z − MapLibre z
// "mercator"（公式例の門 §8・2026-09-27）＝MapLibre のメルカトルの縮尺に合わせる目盛り＝ML_DZ＋log2(sec φ0)（φ0＝起動の視点の中心緯度・地図ごとに固定）。
// この地図は「同じ z＝同じ倍率（256px 世界）」、MapLibre は同じ z でも緯度で縮尺が変わる（sec φ）＝ワシントン 38.9° で 0.36 段・北緯 47° で 0.55 段。
// 数の zoom は全部この dz で往復＝style の式（線幅・出しズーム）は MapLibre の z のまま評価され、カメラだけ緯度の分だけ寄る＝「同じ MapLibre のコードで同じ絵」。
// 端＝φ0 で固定＝そこから南北に離れるほど MapLibre との差が戻る（MapLibre は中心の移動に連れて縮尺が変わる＝こちらは変えない）。source の tile z は換算しない
/** 目盛りの名前（createGlobe の zoomScale） */
export type ZoomScale = "ortho" | "maplibre" | "mercator";
export const ZOOM_SCALES: string[] = ["ortho", "maplibre", "mercator"];
export const mercatorDz = (lat: number | null | undefined): number => ML_DZ + Math.log2(1 / Math.max(0.05, Math.cos((lat || 0) * Math.PI / 180)));
// 旗つきの地図（外側の顔）から素の map へ戻る鍵。部品（geoedit・common/gintView・Marker の登録簿）は入口で `map[RAW] ?? map`＝エンジンの z で読む。
// Symbol.for＝別の包み（npm の geoedit 等）からも import なしで同じ鍵が引ける
export const RAW = Symbol.for("ortho-earth.map.raw");
// 数の換算（null・undefined は素通し＝「無指定」の意味を保つ）。dz＝公開の口の目盛り（旗なし 0・maplibre 1）
export const zIn = <Z extends number | null | undefined>(z: Z, dz?: number | null): Z => z == null || !dz ? z : (z + dz) as Z;    // 公開の口 → エンジン
export const zOut = <Z extends number | null | undefined>(z: Z, dz?: number | null): Z => z == null || !dz ? z : (z - dz) as Z;   // エンジン → 公開の口

// 地図（createGlobe が返す物）の公開メンバー。実行時の Object.getOwnPropertyNames(map) と globe.d.ts の GlobeMap の両方が
// ここに載っていること（t-mlcompat と tests/zoomscale.mjs が検札する）。
/** 公開メンバーの分類（上の表の説明） */
export type ZoomClass = "none" | "in" | "out" | "io" | "layer" | "event" | "gadget" | "raster" | "engine";
/** ガジェットの分類＝"none"｜"layer"｜"engine"｜{ opts: zoom を運ぶ opts のキー, arg?: 第何引数か } */
export type GadgetZoomClass = "none" | "layer" | "engine" | { opts: string[]; arg?: number };
export const MAP_MEMBERS: Record<string, ZoomClass> = {
	// カメラ
	flyTo: "in", jumpTo: "in", easeTo: "in", setZoom: "in", getZoom: "out",
	fitBounds: "in", cameraForBounds: "io", fitZoomForBbox: "out",
	setMinZoom: "in", getMinZoom: "out", setMaxZoom: "in", getMaxZoom: "out", setZoomMin: "in", zoomMin: "out",
	view: "out",   // view.zoom だけ換算（view.hash は文字列＝エンジン z のまま・pitch/bearing はラジアンのまま）
	getCenter: "none", setCenter: "none", getPitch: "none", setPitch: "none", getBearing: "none", setBearing: "none",
	getBounds: "none", setMaxBounds: "none", getMaxBounds: "none", setPadding: "none", getPadding: "none",
	isMoving: "none", stop: "none", maxPitch: "none", setMaxPitch: "none", getMaxPitch: "none", ellipsoidOn: "none",
	getRoll: "none", setRoll: "none", getVerticalFieldOfView: "none", setVerticalFieldOfView: "none",   // A1（2026-10-12）＝角度・度。zoom は運ばない
	setHandler: "none", handlerOn: "none", setZoomSnap: "none", getZoomSnap: "none",
	setNow: "none", restoreNow: "none", getNow: "none", setReduceMotion: "none", getReduceMotion: "none", setMeshVisible: "none", prefetchBuildings: "none", getMeshVisible: "none", setBaseLayers: "none", getBaseLayers: "none",   // C10（2026-10-12）＝動きの時計と動きを減らす旗   // A2（2026-10-12）＝handler の旗・zoomSnap は目盛りの刻み（zoom の数ではない）
	fitScreenCoordinates: "in", setCenterClampedToGround: "none", getCenterClampedToGround: "none", setCenterElevation: "none", setCenterHold: "none", getCenterHold: "none", getCenterElevation: "none", getCameraTargetElevation: "none",   // A3（2026-10-12）
	setConstrain: "engine",
	lookAt: "in", follow: "in", setCamera: "in", getCamera: "none", isFollowing: "none",
	setLight: "none", getLight: "none", setSky: "none", getSky: "none", setAtmosphere: "none", getAtmosphere: "none", setMeshLighting: "none", setMeshEnvironmentMap: "none", getMeshLighting: "none", setGroundLighting: "none", getGroundLighting: "none", setGroundMaterial: "none", getGroundMaterial: "none", setClearColor: "none", setGlobeOpacity: "none", setSplitPosition: "none", setUnderground: "none", setMeshOverGround: "none", setGlobeDepth: "none", setGlobeBackFaces: "none", setMeshImagery: "none", setCustomShader: "none", setCustomShaderTexture: "none",
	// B6（2026-10-12）＝MapLibre の小口。coveringTiles の minzoom/maxzoom と答えの z は MapLibre の z（mlcover の規則）＝換算しない。setCameraUpdate は setConstrain と同じ engine（fn が受け取る zoom はエンジンの z）
	getSprite: "none", addSprite: "none", removeSprite: "none", setSprite: "none", getImage: "none", getGlyphs: "none", setGlyphs: "none", getStyleUrl: "none", getFontFaces: "none", setFontFaces: "none",
	refreshTiles: "none", coveringTiles: "none", setSourceTileLodParams: "none", setCameraUpdate: "engine", setMinPitch: "none", getMinPitch: "none", setPixelRatio: "none", getPixelRatio: "none", setRepaint: "none", getRepaint: "none", setDebug: "none", getDebug: "none",   // B3・B4（2026-10-12）   // A4（2026-10-12）＝options.zoom を換算（distance は m のまま）・getCamera は zoom を返さない   // A3＝fn が受け取る zoom はエンジンの z（文書に明記・MapLibre の口 setTransformConstrain が dz を往復させる）
	cam: "engine",   // 内部の生の状態（書き換え可能な物）＝換算しない
	// イベント
	on: "event", off: "event", once: "event",
	// MapLibre 形の層と source
	addSource: "layer", getSource: "layer", removeSource: "none", isSourceLoaded: "none", areTilesLoaded: "none",
	addLayer: "layer", getLayer: "layer", getLayers: "layer", removeLayer: "none", moveLayer: "none",
	setPaintProperty: "layer", getPaintProperty: "layer", setLayoutProperty: "layer", getLayoutProperty: "layer",
	setFilter: "layer", getFilter: "layer", setLayerZoomRange: "layer",
	setFeatureState: "none", removeFeatureState: "none", getFeatureState: "none", getStyle: "layer", setStyle: "layer",
	queryRenderedFeatures: "io",   // filter の ["zoom"]（入）・集約の expansionZoom（出）
	querySourceFeatures: "none",
	setCustomLayerHost: "none", getCustomLayerCanvas: "none",   // MapLibre の custom 層（customgl.js）＝onAdd/render に渡す map と main の WebGL2 canvas   // source の地物（集約の丸・geojson の全部）。filter の ["zoom"] は queryRenderedFeatures の filter と同じく中で公開の目盛りから換算（顔は触らない）
	addImage: "none", updateImage: "none", removeImage: "none", hasImage: "none", listImages: "none", loadSprite: "none",
	addFontFace: "none",   // Web フォントを差す（段 2）
	setGlobalStateProperty: "none", getGlobalState: "none",   // global-state（記号の残件③）
	setTerrain: "none", getTerrain: "none", setTerrainExaggeration: "none", getTerrainExaggeration: "none", queryTerrainElevation: "none",   // raster-dem の minzoom/maxzoom は source の tile z＝MapLibre と同義
	setTransformRequest: "none", addProtocol: "none", removeProtocol: "none", fetchResource: "none", clearFeatureServiceCache: "none", addPointCloud: "none", readPointCloud: "none", removePointCloud: "none",   // clearFeatureServiceCache＝フィーチャーサービスの控えの掃除（#176）
	Marker: "none", Popup: "none",
	// gint（ネイティブ）
	addGint: "in", applyGintData: "in", paint: "in", paintTable: "none", queryAll: "none", clearUserGint: "none",
	addColumnar: "none",   // 列チャンク層（#90）＝paint の ["zoom"] と LOD の段はエンジン z（旗つきの地図で MapLibre の z に換算するのは今後の宿題＝d.ts に明記）
	userPbf: "none", gintFeatures: "none", onGintClick: "none", standupGint: "none",
	// 画像タイル・ガジェット
	raster: "raster", gadget: "gadget",
	// 3D・解析
	add3DTiles: "none", addI3S: "none", getHeight: "none", sunShadow: "none", setShadows: "none", prefetchTerrain: "none", getBasemapTiles: "none", setClipping: "none", getClipping: "none",
	viewshed: "none", lineOfSight: "none", clearViewshed: "none",
	// 投影・フレーム・描画
	project: "none", unproject: "none", projectLL: "none", unprojectXY: "none", unprojectXYAsync: "none", makeProjector: "none", makeProjectorH: "none",
	onFrame: "none", requestDraw: "none", setWorldLang: "none", requestSnapshot: "none", hpxHypsoPicture: "none", setOpacity: "none", setEditClick: "none", setTrees: "none", trees: "none", pinRes: "none",
	overlay: "engine",   // worker の overlay 契約の cam はエンジン z
	// deck.gl 差分（PR-1〜8・2026-10-11〜12）：overlay の統一 picking・H3・three.js・addData・セル／等高線／画面格子／集約・custom 層の口・後処理。座標は lon/lat・画素＝z の換算なし
	pickOverlays: "none", addThree: "none", addH3: "none", addData: "none", addCells: "none", addContour: "none", addScreenGrid: "none", addAggregate: "none", getCustomLayerHandle: "none",
	setPostProcess: "none", getPostProcess: "none", setGrade: "none", getGrade: "none", setCityLights: "none", getCityLights: "none",
	// plugin 契約・registry・capabilities（拡張点の整備・第 2 波 PR-F0・2026-10-12）＝zoom を運ばない（plugin の install は素の map を受ける＝地域パックと同じ）
	use: "none", unuse: "none", plugins: "none", registry: "none", supports: "none", capabilities: "none",
	setLights: "none", getLights: "none",   // 光源の口（F1）＝位置は lon/lat/alt・zoom を運ばない
	getSunPosition: "none", getMoonPosition: "none", setSun: "none", getSun: "none", setClouds: "none", getClouds: "none",   // 太陽・月・雲の口（F2）＝度と m
	setPostChain: "none", getPostChain: "none",   // 後処理の鎖（F3）
	setRenderFx: "none",
	setLabelTiltFade: "none",   // 深いチルトで注記を消す（度）   // 描画側の fx（AO など・Cesium facade の postProcessStages・2026-10-28）
	sampleTerrain: "none", sampleHeight: "none", raycast: "none", addClassification: "none", loadCZML: "none", walk: "none",   // 地形の一括標本・一人称歩行の口（F6）＝lon/lat と m
	// 台本の族（台本の書式＝hash 文字列に属する）
	playScenes: "engine", stopScenes: "none", sceneTimeline: "engine", prepareScenes: "engine",
	// その他
	renderer: "none", mapEl: "none", destroy: "none", clock: "none", backend: "none", lang: "none", t: "none",
	// 地域パックが install で足すキーはここに載せない（globe は地域を知らない＝その地域パックの検定が自分の分を持つ）
};

// map.gadget の各ガジェット。全ガジェット共通の表示帯 opts.zoom:[a,b] は旗なら両端 +dz（外側の顔の gadget 代理が一括で）。
// ここは「それ以外に zoom を運ぶか」＝"none"｜"layer"（MapLibre 形の層 object＝中で PUBLIC_DZ が換算）｜
// { opts: [zoom を運ぶ opts のキー], arg?: その opts が第何引数か（既定 0）}。"view[2]"＝配列 view の 3 番目（[lon, lat, z]）。
export const GADGET_MEMBERS: Record<string, GadgetZoomClass> = {
	heatmap: "layer", cluster: "layer", symbols: "layer", extrude: "layer",
	zoom: { opts: ["zoomMin", "zoomMax"] }, home: { opts: ["view[2]"] },
	spotlight: { opts: ["maxZoom"], arg: 1 }, globe: { opts: ["maxZoom"] }, viewshed: { opts: ["minZoom"] }, sunshadow: { opts: ["minZoom"] },
	demo: "engine",   // 台本の族（zoomMin は hash の z と比べる）
	offline: "none",  // zmaxDefault はタイルの z
	search: "none", compass: "none", full: "none", shot: "none", measure: "none", profile: "none", contextmenu: "none",
	legend: "none", palette: "none", hint: "none", qr: "none", print: "none", cpos: "none", mesh: "none",
	dropFile: "none", model: "none", tip: "none", pop: "none", clock: "none", tiles3d: "none", inspect: "none",   // inspect＝検査表示（#174）
	lang: "none",   // UI 言語の切替（オプトイン・#219 デモ品質の段）＝zoom を運ばない
	// 2.0.0 で d.ts（Gadgets）にも宣言したガジェット（それまでは実行時にだけ在った＝TS 化 段 2・2026-10-15）。中でエンジン z を使う物（equal・anno・cog・stac・geoedit）は
	// 素の map（func.apply(map)）で動く＝利用者の opts に zoom が無い限り換算は要らない。hud（?hud=）は条件つきで登録される（d.ts では省略可能）
	equal: "none", equalHere: "none", equalStart: "none", solar: "none", explain: "none", close: "none", anno: "none", hideBuildings: "none",
	cog: "none", stac: "none", raster: "none", outline: "none", geoedit: "none", edit: "none", hud: "none",
};

// map.raster（spec の minZoom/maxZoom は source の tile z＝換算しない・opts の minZoom/maxZoom は表示窓＝換算する）
export const RASTER_MEMBERS: Record<string, ZoomClass> = {
	add: "in", set: "in", list: "out", info: "none", remove: "none", onChange: "none", select: "none", toggle: "none",
	catalog: "none", stats: "none", selected: "none",   // 地域パックのカタログ（minZoom/maxZoom は tile z）・統計・選択中
};

// addGint の手綱（手綱は包まない＝作る時に dz を受け取り中で換算する）。先頭が "_" のキーは内部＝検札の対象外。
export const HANDLE_MEMBERS: Record<string, ZoomClass> = {
	id: "none", ready: "none", order: "none", on: "none", query: "none",
	setPaint: "in", setFilter: "in", setData: "in", setLabel: "in", style: "in",
	setFeatureState: "none", removeFeatureState: "none", setOrder: "none", setVisible: "none", activate: "none", remove: "none",
};

// 起動オプションの換算（createGlobe の最初に 1 回＝以後 opts を読む所・地域パックへ渡る hostEnv.opts は全部エンジンの z）。view は文字列＝換算しない
export function bootOptsIn<O extends { zoomMax?: number | null } | null | undefined>(opts: O, dz?: number | null): O {
	if (!dz || opts?.zoomMax == null) return opts;
	return { ...opts, zoomMax: zIn(opts.zoomMax, dz) } as O;
}

// 旗を読む（未知の値は投げる＝打ち間違いを黙って既定へ落とさない）
export function zoomScaleOf(opts: { zoomScale?: string | null } | null | undefined): ZoomScale {
	const s = opts?.zoomScale ?? "ortho";
	if (!ZOOM_SCALES.includes(s)) throw new Error(`zoomScale: "${s}" is not one of ${ZOOM_SCALES.join(" | ")}`);
	return s as ZoomScale;
}
