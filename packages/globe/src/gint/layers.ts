// gint（知性の層）＝14条筆・ドロップ GIS・AI 層などの「突合できるエンティティ」を球に載せる側の main 部。
// 単一スロットのユーザー層（applyGintData／clearUserGint）・多層（addGint＝spec §4）・admin0 独立層（世界の国ポリゴン）・
// bake-ahead worker・地形ドレープ（standupGint）・fid 塗り（paint）・層をまたぐ照会（queryAll）。
// app.js の一塊（旧 1143〜1809 行）を**動作を変えずに**ここへ移した（2026-09-17・mesh/manager.js と同じ作法）。契約の整理は別コミット。
//
// 作法＝クラスも継承も作らない。app の状態は env で受ける：
//   定数・道具 … canvas, mapEl, renderer, wPost, dbgHost, WORLD_VT, LOW_MEM, noGint, ZOOM_MIN, ZOOM_MAX, cam（生成前に定義済み）
//   theme      … getter（テーマ切替で差し替わる台帳）
//   layers     … 多層の台帳 { map(=extGint), get/set active, nextId() }＝onmessage ルーティングより先に app が宣言する（遅着メッセージの TDZ 回避）
//   smallAreaHover … opts.smallAreaHover（census2020 限定の町丁目ホバー）
//   requestDraw(), onMove(), flyTo(...), loadBelowSea(), loadLakes() … 生成後に定義される関数は app 側でラップ
// 戻り値＝関数と、外（識別の ack・入力・render・overlay・公開面）が読み書きする状態のアクセサ（移設前の let を同名で覗く）。
import { css } from "@ortho-earth/core/worldstyle";   // 世界線の色＝正本（段階 3・2026-09-23）
import { WORLD_Z } from "@ortho-earth/core/worldcontent";   // 世界帯の出しズームの正本（equal と同値）
import { WORLD_PX, buildDrapedGeometry, buildFidStyle, evalExpr, shiftZoomExpr, parseRGBA } from "@ortho-earth/core";   // 静的に（2026-09-25）：core は globe.js が既に静的に読む＝動的 import しても遅延の得は無く、
// 利用者の入口が top-level await の最中に await import(core) すると、束ねた後は入口の chunk の評価待ちで互いに待ち合う（addLayer が永久に返らない）
import { compileFidStyleWGSL, dictTables, Dict, paintKeys, buildPropColumns, buildStateColumns, buildGeomColumn, encodeStateRow } from "@ortho-earth/core/fidexpr";   // fid 表を GPU で組む（geopbf 改良点 ⑦）
import { geopbf } from "geopbf";
import { zIn } from "../zoomscale.ts";
import { propLines } from "../html-safe.ts";   // tip: true の既定整形＝属性のキー・値を逃がす（tip は HTML で入る・2026-10-16）

import type { GeoPBF, UnPackGint, IdentifyAtOptions } from "geopbf";
import type { WorldStyleTheme } from "@ortho-earth/core/worldstyle";
import type { GintBakeResponse } from "@ortho-earth/core/worker-msg";
import type { GlobeInternals } from "../types/map.ts";
import type { DebugHost } from "../types/scope.ts";
import type { GintDrawStyle, GintPaint } from "../../globe.d.ts";

/** gint の積荷（unPackGint 一式・admin0 は fillOff 強制の写し＝欄の一部だけ） */
type GintPayload = Partial<UnPackGint>;
/** 地物の読み（getFeature の戻り＝ここが使う分） */
interface GintFeatureLike { properties?: Record<string, unknown> | null; geometry?: { type?: string; coordinates?: unknown } | null }
/** 層へ渡す元（GeoPBF か、admin0 のダック＝識別面だけ原本を都度引く） */
export interface GintSource {
	unPackGint?: GintPayload | null;
	length?: number;   // 地物の数（GeoPBF の length）
	getProperties(i: number): Record<string, unknown> | null;
	getFeature(i: number): GintFeatureLike | null | undefined;
	getType?(i: number): string | null | undefined;
	identifyAt?(lng: number, lat: number, options?: IdentifyAtOptions): number | null;
	geojson?: { features?: unknown[] };
}
/** fid 整列の地物（式評価の入力＝properties と幾何の型だけ） */
type FidRow = { properties: Record<string, unknown>; geometry: { type: string } | null };
/** fid 表（u32 × 4 / fid）と、診断の印 */
interface GintPaintMsg { table: Uint32Array; count: number; overlap?: boolean }
/** text-field（式・文字列・関数） */
type GintTextField = unknown[] | string | number | boolean | ((props: Record<string, unknown>) => unknown);
/** ラベル（text-field 相当）の指定 */
interface GintLabelOpt { field?: GintTextField; size?: number; color?: string; halo?: string; haloW?: number; sort?: number; minZoom?: number | null; maxZoom?: number | null; [k: string]: unknown }
/** 層の出来事（hover／mouseenter＝{fid, properties}・mouseleave＝{fid}・click＝lngLat つき・hover の外れ＝null） */
interface GintLayerEvents {
	hover: { fid: number; properties: Record<string, unknown> | null } | null;
	mouseenter: { fid: number; properties: Record<string, unknown> | null };
	mouseleave: { fid: number };
	click: { fid: number; properties: Record<string, unknown> | null; lngLat: [number, number] };
}
type GintLayerHandlers = { [K in keyof GintLayerEvents]: Array<(e: GintLayerEvents[K]) => void> };
/** 単一スロットのクリックの受け口（map.onGintClick）＝外れ（featureId＝null）でも呼ぶ・properties は当たりの時だけ */
type GintClickFn = (fid: number | null, properties: Record<string, unknown> | null | undefined, lngLat: [number, number]) => void;
/** render worker の ack（gint 多層の 1 通） */
interface GintAck { cmd?: string; seq?: number; error?: string; minZoom?: number | null; maxZoom?: number | null; table?: Uint32Array }
/** addGint の opts（公開の GintLayerOptions ＋ 中の口） */
export interface GintAddOptions {
	order?: number | null; minZoom?: number | null; maxZoom?: number | null; interactive?: boolean;
	style?: GintDrawStyle | null; label?: GintLabelOpt | null; tip?: boolean | ((props: Record<string, unknown>) => string[] | null | undefined);
	fillMaxEdges?: number; lowFill?: boolean;
	/** 旗つきの地図の目盛りの差（外側の顔が渡す） */
	_dz?: number;
	/** "ml"＝MapLibre の層（式を MapLibre の意味で評価） */
	origin?: string;
	/** 地球儀が自分で足す層（照会に出さない） */
	_internal?: boolean;
	/** 表の組み立ての差し替え（MapLibre の層） */
	buildTable?: (a: { feats: FidRow[]; zoom: number; states: Map<number, Record<string, unknown>> }) => { u32: Uint32Array; count: number };
	/** その値が変わったら settle で作り直す */
	zoomKey?: (z: number) => unknown;
}
/** 多層の 1 層の手綱（addGint の戻り＝公開の GintLayerHandle ＋ 中の口） */
export interface GintLayerH {
	readonly id: string; readonly ready: Promise<boolean>; order: number | null; _seq: number;
	labelCount?: number; _fsQ?: boolean; _exprWarned?: boolean;
	_ack(d: GintAck): void;
	_shown(z: number): boolean;
	_accept(): ((fid: number) => boolean) | null;
	_hover(d: { featureId?: number | null }): void;
	_zoomReeval(z: number): void;
	_click(d: { featureId: number; lng: number; lat: number }): void;
	on<K extends keyof GintLayerEvents>(ev: K, cb: (e: GintLayerEvents[K]) => void): GintLayerH;
	query(ll: readonly number[]): { fid: number; properties: Record<string, unknown> | null } | null;
	setPaint(paint: Record<string, unknown> | null, ...rest: unknown[]): Promise<void>;
	setFeatureState(fid: number, st: Record<string, unknown> | null | undefined): void;
	removeFeatureState(fid?: number | null): void;
	setFilter(f: unknown): Promise<void>;
	setData(pbf: GintSource, o2?: { minZoom?: number | null; maxZoom?: number | null }): Promise<boolean>;
	setOrder(n: number | null): void;
	setLabel(o: GintLabelOpt | null | undefined): Promise<number>;
	style(o: GintDrawStyle | null | undefined): void;
	setVisible(v: unknown): void;
	readonly _internal: boolean; _sendVis(): void; _gpuExpr(): boolean;
	activate(): void; remove(): void;
}
/** 単一スロットのユーザー層（applyGintData の台帳） */
export interface UserGint {
	g: GintPayload; label: string; pbf: GeoPBF; style: GintDrawStyle | null; minZoom: number; interactive: boolean; hover: boolean; drapeFill: boolean;
	tip: ((props: Record<string, unknown>) => string[] | null | undefined) | null; onReady: (() => void) | null;
	bakeMeta: { minZoom?: number };
	sent?: boolean; baking?: boolean; pendingPaint?: GintPaintMsg | null;
}
/** createGintLayers の材料（globe.js が渡す・生成後に定義される関数はラップ済み・theme／worldStyle／flying は getter） */
export interface GintLayersEnv {
	gs?: () => Record<string, unknown> | null;
	gpuExpr?: boolean;
	canvas: EventTarget; mapEl: HTMLElement | null; renderer: GlobeInternals["renderer"];
	wPost(msg: Record<string, unknown>, transfer?: Transferable[]): void;
	dbgHost: DebugHost; ASSET_BASE?: string;
	WORLD_VT: boolean; LOW_MEM: boolean; noGint: boolean; ZOOM_MIN: number; ZOOM_MAX: number; cam: { readonly zoom: number };
	worldContent?: boolean; worldLines?: boolean | string[]; coastline?: boolean; worldBandZ?: number; /** 世界の海岸線・国境（NE admin0）の上限（エンジンの z・既定 9）。外来 style の基図が出る所で退場させる（UNMAP・2026-11-16） */ admin0MaxZ?: number; /** これより引いた所（エンジンの z）では世界の海岸線・国境・河川・海洋境界線を描かない（既定 0＝いつも描く・天体として見せる頁） */ worldMinZ?: number;
	readonly theme: { coastLine: ArrayLike<number> }; readonly worldStyle: WorldStyleTheme;
	layers: { map: Map<string, GintLayerH>; active: string | null; nextId(): number };
	smallAreaHover?: boolean;
	requestDraw(): void; onMove(): void; flyTo(lon: number, lat: number, zoom: number): void; loadBelowSea(): void; loadLakes(): void;
	readonly flying: boolean;
}
/** 焼きの預かり（bakePending の値） */
interface BakeJob { key: string; raw: GintPayload; meta: Record<string, unknown>; onDone: (() => void) | null; cancelled: boolean; layer: string | null }
/** 地形沿いの線／点の束（buildDrapedGeometry の戻りの片） */
type DrapedLines = ReturnType<typeof buildDrapedGeometry>["lines"];
type EvalExprFn = typeof evalExpr;
/** GPU の走者に載る式（compileFidStyleWGSL の成功の戻り） */
type FidStyleProg = Exclude<ReturnType<typeof compileFidStyleWGSL>, { error: string }>;
/** 属性列のキャッシュ（pbf と鍵の組が同じ間は使い回す） */
interface ExprCols { pbf: GintSource; key: string; count: number; propKeys: string[]; dict: Dict; cols: ReturnType<typeof buildPropColumns>; geom: Uint32Array }
/** GPU の走者が持つ式（差し替えの小径が効く印） */
interface ExprActive { prog: FidStyleProg; stateKeys: string[]; dict: Dict; dictN: number; pbf: GintSource; count: number; paint: Record<string, unknown>; filter: unknown; zoom: number }

const D2R = Math.PI / 180;
// text-field の値（GintExpr＝文字列・数・真偽・式の配列／関数）→ ラベルの文字（null・"" は置かない）。数・真偽は文字列と同じく定数（旧＝null＝黙って出なかった）
export function gintLabelText(fld: GintTextField | undefined, pr: Record<string, unknown>, evalArr: (e: unknown[]) => unknown): unknown {
	return typeof fld === "function" ? fld(pr)
		: Array.isArray(fld) ? evalArr(fld)
		: typeof fld === "string" ? fld
		: typeof fld === "number" || typeof fld === "boolean" ? String(fld) : null;
}
// ラベルの指定があるか（旧 `!field` は 0・false も「無し」に数えた）。無し＝null/undefined/""
export const hasLabelField = (f: unknown): boolean => f != null && f !== "";

export function createGintLayers(env: GintLayersEnv) {
const { canvas, mapEl, renderer, wPost, dbgHost, WORLD_VT, LOW_MEM, noGint, ZOOM_MIN, ZOOM_MAX, cam, layers, smallAreaHover, requestDraw } = env;
const extGint = layers.map;

// --- gint（知性の層）：14条など突合可能なエンティティ。1canvas統合＝render worker の GL コンテキストに
// 同居し、地図フレーム末尾の1パスとして同フレーム同カメラで描かれる（旧・別worker+OffscreenCanvasは撤去）。
// MVT=描画／Gint=知性＝層分担は不変。main からは renderer.set("gint"/"gintStyle"/"gintVis") と
// gintMove/gintClick/gintLeave/gintDrawn メッセージで操る。識別の返信は renderWorker.onmessage（上方）。
// gint 描画スタイル（styleTable/lineWidth）。データ毎に差し替え（null=既定＝14条筆のオレンジ/シアン）。
let gintDrawOpts: GintDrawStyle | null = null;
// gint 識別の有効/無効。14条筆=true（ホバー/クリックで突合）、世界海岸線=false（装飾＝ホバー不要）。
let gintInteractive = false;
let gintHover = true;   // ホバー識別のゲート（interactive と別軸＝災害面はクリックは残しホバー処理だけ切る・本人裁定 2026-08-13）
// gint 表示状態（旧 #gint canvas の display 相当）。render() が visibleGintNow() と突き合わせ変更時だけ post。
let gintVisible = true;
// 地球儀の内部層（admin0・世界の線・worldContent＝_internal）を伏せる（検査表示 #174＝ベクタタイルだけを見せる）。層ごとの出し入れ（setVisible）とは別の軸＝戻すと各層の今の表示へ
let internalHidden = false;
// 地形沿い境界線(gintBld)が出ている層か＝視覚は draped 一本に統一し、gint層の2D視覚は平面でも出さない（識別は裏で生存）。二重線の解消。
let drapedOn = false;
// gint スタイルを render worker へ預ける（frame 末尾の gint パスが使う）。データ毎に差し替え。
const sendGintStyle = () => renderer.set("gintStyle", gintDrawOpts);
let gintHoverTip: ((rows: string[] | null) => void) | null = null;   // ホバー tip 内容 setter（init末尾で map.gadget.tip() を一度だけ搭載＝全gint層で有効）
let lastHoverXY: [number, number] | null = null;    // 直近ホバー座標（estat が町丁目ミス＝市区町村外の時に gint ホバーへフォールバックする用）
let extTipOwn = false;   // 町丁目tip表示中＝gint識別ackにtipを触らせない（gintLeaveのnull-ackで消える/古いmove-ackで上書きされるレース封じ）。census経路のみ立つ＝デモ不変
let gintClickHandler: GintClickFn | null = null;   // gintクリックの派生アプリ受け口（map.onGintClick）。未登録なら従来の console のみ
canvas.addEventListener("pointerleave", () => {
	wPost({ type: "gintLeave" });
	// smallAreaHover（census2020限定）＝町丁目ホバーの太線/名前tipも掃除（ポインタが地図外へ出た時の残留防止）。
	// デモ（フラグ無し）は従来どおり gintLeave のみ＝凍結挙動不変。
	if (smallAreaHover) { extTipOwn = false; renderer.set("overlayHover", null); gintHoverTip?.(null); requestDraw(); }
});
// 14条地図（法務省 登記所備付地図）を球へ。デコード済み pbf を受けて球へ配線する共通処理。
// 「座標値種別=図上測量」は測量手法のタグに過ぎず絶対位置の信頼性とは無相関と判明済み（系変換さえ合っていれば図上測量でも正確）
// →現状はバッジ判定に使わない。任意座標系の混入検知は変換パイプライン側（外れ値bbox比較）でやるべき課題として残す。
// bbox([lonMin,latMin,lonMax,latMax] deg)全体が画面に収まる zoom。正射の中心近傍は px ≈ scale×角(rad)。
// zの定義は camera.js の radPerDevPx＝2π/(2^z·WORLD_PX·dpr)＝256px世界 → CSS px/rad = 2^z·256/(2π)。
// v1 gint の 40.74(=256/(2π)) 規約と同目盛り（2026-07-26 の256統一でズレ解消）。
// 経度側だけ cos(lat) で実角へ。15% マージン。
// fit用bbox＝経度幅>300°は±180跨ぎ（ZCTAのアリューシャン等）とみなし、素朴min/max（全球幅＝中心0°
// ＝アフリカ沖へ飛ぶ誤り）を捨てて再計測する。v1の処方（gishub main.js）の移植＝fid別bbox中心の
// 球面平均で真の重心経度を取り、重心基準の周期正規化で幅を測り直す。フィーチャは encode 時に
// antimeridianFeature で±180分割済み＝fid別bbox自体は跨がない（半幅拡張が正しく効く根拠）。
// 返る経度は±180を超え得る＝flyTo/wrapLon が周期を受ける。fid別bbox不在（点のみ等）は素のまま。
function fitBboxOf(g: GintPayload | null | undefined): number[] | null {
	const b = g?.bbox;
	if (!b || b.length !== 4) return null;
	if (b[2] - b[0] <= 300) return b;
	let sx = 0, sy = 0, n = 0;
	const cs: number[][] = [];
	for (const m of [g.polyBboxByFid, g.lineBboxByFid]) {
		if (!m) continue;
		for (const bb of m.values()) {   // gint整数単位＝(lon+180)*1e7 / (lat+90)*1e7
			// 縫い目を跨いで切断された feature（MultiPolygon の片が両側）は fid 別 bbox 自体が経度全幅＝中心 0° に化ける
			//（geoedit で縫い目を跨ぐ円を取り込むと経度 0・z2.5 へ飛ぶ＝本人報告 2026-09-15「初期画面遷移にバグ」）。
			// 全幅級（≥180°）は「中心 180°・半幅 0」の点として重心へ寄与させる（幅は他の fid が決める）
			const wide = bb[2] - bb[0] >= 1800000000;
			const lng = wide ? 180 : (bb[0] + bb[2]) / 2e7 - 180, lat = (bb[1] + bb[3]) / 2e7 - 90;
			cs.push([lng, lat, wide ? 0 : (bb[2] - bb[0]) / 2e7, (bb[3] - bb[1]) / 2e7]);   // 中心＋半幅
			sx += Math.cos(lng * D2R); sy += Math.sin(lng * D2R);
			n++;
		}
	}
	if (!n) return b;
	const cl = Math.atan2(sy, sx) / D2R;   // 重心経度（緯度は素のmin/maxが正しいので触らない）
	let w = Infinity, e = -Infinity, s = Infinity, nn = -Infinity;
	for (const [lng, lat, hw, hh] of cs) {
		let dl = lng - cl; dl -= Math.round(dl / 360) * 360;   // 重心基準 [-180,180)
		if (dl - hw < w) w = dl - hw; if (dl + hw > e) e = dl + hw;
		if (lat - hh < s) s = lat - hh; if (lat + hh > nn) nn = lat + hh;
	}
	return [cl + w, s, cl + e, nn];
}
function fitZoomForBbox(b: readonly number[]) {
	const latC = (b[1] + b[3]) / 2;
	const thX = Math.max(1e-9, (b[2] - b[0]) * Math.cos(latC * D2R) * D2R);
	const thY = Math.max(1e-9, (b[3] - b[1]) * D2R);
	const W = mapEl?.clientWidth || innerWidth, H = mapEl?.clientHeight || innerHeight;
	const scale = 0.85 * Math.min(W / thX, H / thY);
	return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.log2(scale / (WORLD_PX / (2 * Math.PI)))));
}
function applyGintData(pbf: GeoPBF, label: string, moveCamera = true, opts: { fillMaxEdges?: number; lowFill?: boolean; style?: GintDrawStyle | null; minZoom?: number; interactive?: boolean; hover?: boolean; drapeFill?: boolean; drape?: boolean; tip?: UserGint["tip"]; onReady?: (() => void) | null } = {}) {
	if (!pbf?.unPackGint) { console.error("[gint] decode failed (%s)", label, pbf); return null; }
	// gint 単一スロットのユーザー層（14条筆/ドロップGISファイル/AI層）＝世界海岸線と相互切替。pbf 保持＝ホバーで getFeature(id).properties を引く。
	// style/minZoom は層の属性としてここに預ける（スロット再適用(applyUserSlot)がズーム跨ぎの度に走るため、外に置くと切替で剥がれる）
	// opts.fillMaxEdges＝この層だけ塗り上限を上げる（フル解像度の行政界コロプレス等・既定 2M の暴走止めを個別解除）。
	// opts.lowFill＝fillOff のままでも低ズーム帯（z<outlineZoom）の単色ベタ塗りだけ生かす（geoedit 大規模モード）。
	if (opts.fillMaxEdges != null) pbf.unPackGint.fillMaxEdges = opts.fillMaxEdges;   // 0＝塗らない（輪郭だけ）
	if (opts.lowFill) pbf.unPackGint.lowFill = true;
	// opts.onReady＝この層の焼きが表示束に着地した瞬間の通知（geoedit 大規模モードの g再送＝編集コミットが
	// 「旧座標の絵が消えた」タイミングを知るための口）。層差し替えで焼きが捨てられた時は呼ばれない＝呼び出し側がタイムアウトで保険。
	userGint = { g: pbf.unPackGint, label, pbf, style: opts.style ?? null, minZoom: opts.minZoom ?? USER_GINT_MINZ, interactive: opts.interactive !== false, hover: opts.hover !== false, drapeFill: !!opts.drapeFill, tip: opts.tip ?? null, onReady: opts.onReady ?? null,
		// bakeMeta＝焼きに運ぶ表示レンジ。minZoom 未指定＝エンジンがデータ範囲から自動導出（狭域は 13〜14 等）。指定＝自動値を上書き
		// （以前は {} 固定で opts.minZoom が焼きへ届かず、d.ts の「minZoom で下げられる」が嘘だった＝SDK ドッグフード 2026-09-10 で発覚）
		bakeMeta: opts.minZoom != null ? { minZoom: opts.minZoom } : {} };   // tip＝ホバーtipの持参整形（筆層＝町丁目tipと排他の主導権も取る・census2020限定）
	// bake-ahead：メタ/tier梯子を bake worker で焼き切ってから搭載（render worker はテクスチャ搭載のみ＝
	// ロード時の同期ベイクで地図が固まらない）。焼き上がりの onDone で sent を立てて再調停＝そこで点火。
	cancelBake("user");
	bakeUser();
	// moveCamera＝データ全体へ fit（読み込んだデータが画面の外にあっても寄る）。ドロップは呼び出し側が flyTo で寄る＝moveCamera=false。
	if (moveCamera) { const b = fitBboxOf(pbf.unPackGint); if (b) env.flyTo((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, fitZoomForBbox(b)); }   // ±180跨ぎ耐性（fitBboxOf＝v1アフリカ飛びバグの根治移植）
	gintSlot = null;           // 内容が変わった＝再適用を強制
	updateGintSlot();          // z≥USER_GINT_MINZ ならユーザー層を表示（z<USER_GINT_MINZ は世界海岸線のまま＝世界図の文脈）
	env.onMove();
	// opts.drape（筆など）＝地形沿いの境界線を自動発火（0=実標高ぴったり）。非drape層へ切替時は前の draped を消す（層と一蓮托生）。
	if (opts.drape) standupGint(DRAPE_LIFT_M, { auto: true }); else { renderer.set("gintBld", null); drapedOn = false; requestDraw(); }
	console.log(`[gint] ${label} loaded (minZoom=${opts.minZoom ?? "auto (from data extent; none for point-only data)"}${LOW_MEM ? `; low-memory device sleeps the layer below z${userGint.minZoom}` : ""})`);   // %s 書式は CDP 越しに展開されない＝テンプレ文字列で   // 旧文言「z<7 shows world coastline」は admin0 二層化前の名残＝通常機では z<7 でも描く
	return pbf;
}

// コロプレス塗り（docs/design/gint-draw-spec.md）動作確認用：現在のユーザー層(gint)へ paint/filter を適用。
// 式は main で一度だけ評価（buildFidStyle）→ fid スタイル表を worker へ＝restyle はテクスチャ更新1回。
// 例: __paint({ 'fill-color': ['interpolate', ['linear'], ['get','R2'], 0,'#ffeeee', 5000,'#990000'] })
//     __paint({ 'fill-color': ['match', ['get','市区町村名'], '青葉区', '#cc000080', '#00000010'] })
//     __paint(null)＝解除（従来の stencil 単色塗りへ）。ortho-core は動的 import＝初期バンドル不変。
// fid 整列の feature 配列（式評価の入力）。identify の tip と同じ真実源＝getProperties(fid)。
// ※ .geojson は壊れ geometry の feature をスキップして配列を「詰める」＝fid とズレる（札幌 aigid で実証）。
//    式評価に .geojson を使ってはならない。読めない props は {}＝既定値評価（§6-4）。
// 層の塗り直し（paintNow）は止まるたびに走る（ズームで出し分ける層の _zoomReeval）＝行は pbf ごとに 1 度だけ作って使い回す（cache）。
// setData は pbf を別の物へ差し替える＝鍵が変わる。公開の口（gintFidFeatures＝map.gintFeatures）は呼び手が書き換えうる＝毎回作る。
// .geojson の照合（抜けた fid の数のログ）は全地物の座標まで解読する＝pbf ごとに 1 度だけ（旧＝塗り直しのたび・M1 の実測で寄り引き 1 往復に 2.9 秒・2026-12-07）
const fidRowsCache = new WeakMap<object, FidRow[]>(), geojsonChecked = new WeakSet<object>();
const fidFeaturesOf = (pbf: GintSource | null | undefined, { cache = false }: { cache?: boolean } = {}) => {
	const n = pbf?.length ?? 0;
	if (!n) return null;
	if (cache) { const c = fidRowsCache.get(pbf!); if (c && c.length === n) return c; }
	const out = new Array<FidRow>(n);
	for (let i = 0; i < n; i++) {
		let p: Record<string, unknown> = {};
		try { p = pbf!.getProperties(i) ?? {}; } catch (e) { /* 壊れ feature＝既定値へ */ }
		let gt: string | null = null; try { gt = pbf!.getType!(i) ?? null; } catch (e) { /* 型不明 */ }
		out[i] = { properties: p, geometry: gt ? { type: gt } : null };   // type だけ（座標は積まない）＝paint の ["geometry-type"]/circle-color 選択と呼び手の型別処理用（2026-09-11）
	}
	if (!geojsonChecked.has(pbf!)) {
		geojsonChecked.add(pbf!);
		const skipped = n - (pbf!.geojson?.features?.length ?? n);
		if (skipped > 0) console.info("[paint] %d of %d fids missing from .geojson (corrected via fid-aligned read)", skipped, n);
	}
	if (cache) fidRowsCache.set(pbf!, out);
	return out;
};
const gintFidFeatures = () => fidFeaturesOf(userGint?.pbf);
// fid ズレ診断用：指定 fid だけ赤・他は薄灰でテーブル直書き（式評価を迂回＝純粋に fid 空間を見る）。
// 使い方: __paintFid(100) → 赤い筆をクリック → console の [gint] fid=… が 100 なら一致、±k ならズレ量 k。
dbgHost.__paintFid = (...fids: number[]) => {
	const feats = gintFidFeatures();
	if (!feats) { console.warn("[paintFid] user gint layer not loaded"); return; }
	const n = feats.length, u32 = new Uint32Array(n * 4);
	for (let i = 0; i < n; i++) { u32[i * 4] = 0x88888830; u32[i * 4 + 2] = (4 << 24) | (6 << 8) | 1; }   // 幅 0.5 CSS px（表の幅は CSS px）
	for (const f of fids) if (f >= 0 && f < n) u32[f * 4] = 0xcc0000cc;
	sendGintPaint({ table: u32, count: n });
	requestDraw();
	for (const f of fids) console.log("[paintFid] fid=%d props=%o", f, feats[f]?.properties);
};
// fid → properties（クリックで出た fid の中身を確認する。identify と同じ getFeature 直読み）
dbgHost.__paintProps = (fid: number) => userGint?.pbf?.getFeature(fid)?.properties;
// gint ユーザー層（moj筆/ドロップ図形）を地形に沿わせる＝各頂点が自分の標高に乗る（buildDrapedGeometry・ポリゴン/線/点）。
// liftM=null で解除。auto=読み込み時の自動発火（moj）＝静かめ。平面↔地形は elevScaleEff で連続モーフ（renderer 側・show3dゲートなし）。
const DRAPE_MAX_EDGES = 4000000;   // 地形沿い線化の辺数上限。moj一区は数十万〜百万級＝通す。全国級(admin_all)の暴走だけ止める安全弁
// リフト＝地形からわずかに浮かせる高さ(m)。0だと「頂点間の直線の辺」が「頂点間で膨らむ地形面」の下に潜り、
// チルト時に深度で地形に負けて消える（真俯瞰は地形メッシュ無効で0でも見えていた）。数mで膨らみを越えて安定。
const DRAPE_LIFT_M = 3.2;   // 実メートル。旧＝2 に建物の高さ係数 1.6 が黙って掛かり実効 3.2m だった＝係数を 1.0 にした 2026-09-27 に実効値を明示して絵を据え置き（2m へ戻すかは別途裁定）
async function standupGint(liftM: number | null = 0, { auto = false } = {}) {
	if (liftM == null) { renderer.set("gintBld", null); drapedOn = false; requestDraw(); if (!auto) console.log("[standup] cleared"); return; }
	const feats = userGint?.pbf?.geojson?.features;
	if (!feats?.length) { renderer.set("gintBld", null); drapedOn = false; requestDraw(); if (!auto) console.warn("[standup] gint user layer not loaded = load one first (drop a file or map.applyGintData)"); return; }
	let edges = 0;
	for (const f of feats) {
		const g = f?.geometry;
		if (g?.type === "Polygon") for (const r of g.coordinates) edges += r.length;
		else if (g?.type === "MultiPolygon") for (const p of g.coordinates) for (const r of p) edges += r.length;
		else if (g?.type === "LineString") edges += g.coordinates.length;
		else if (g?.type === "MultiLineString") for (const l of g.coordinates) edges += l.length;
		if (edges > DRAPE_MAX_EDGES) break;
	}
	if (edges > DRAPE_MAX_EDGES) { renderer.set("gintBld", null); drapedOn = false; requestDraw(); console.warn("[standup] ⚠ edges %d > limit %d = skipping terrain drape (huge layer). raise DRAPE_MAX_EDGES to allow", edges, DRAPE_MAX_EDGES); return; }
	const b = userGint!.pbf.unPackGint!.bbox;                       // 表示CRS(経緯度)の bbox＝RTE の origin に使う
	const origin = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
	// CRS サニティ：geojson の座標が bbox(経緯度)から大きく外れていたら局所座標系＝線だけズレる（gint表示は変換済で正しい）
	const s = ((feats as GintFeatureLike[]).find(f => f?.geometry?.coordinates)?.geometry?.coordinates as number[] | undefined)?.flat(Infinity);
	if (s && (s[0] < b[0] - 1 || s[0] > b[2] + 1 || s[1] < b[1] - 1 || s[1] > b[3] + 1))
		console.warn("[standup] ⚠ geojson coords (%o,%o) outside bbox [%o..%o] = possibly local CRS. convert CRS if lines misalign", s[0].toFixed?.(3), s[1].toFixed?.(3), b[0].toFixed?.(2), b[2].toFixed?.(2));
	// 色は fid 塗り表（paintTable）があれば線色でグループ化＝田/畑等の色分けをドレープへ運ぶ（census筆・2026-08-27）。
	// 表が無い/数が合わない/色数過多（>8＝rendererのバッチ上限）は従来どおり単色＝層の持参色（style1=線色 rgb）。
	// moj/ドロップは style 無し＝既定オレンジ（14条筆の系統色）、AI層は plan の色。
	const st = userGint?.style?.styleTable;
	const defCol = st && st.length >= 8 ? [st[4], st[5], st[6]] : [1.0, 0.55, 0.15];
	const u2rgb = (u: number) => [(u >>> 24) / 255, ((u >>> 16) & 255) / 255, ((u >>> 8) & 255) / 255];   // packRGBA＝R<<24|G<<16|B<<8|A
	let batches: { lines: DrapedLines; points: DrapedLines; color: number[] }[] | null = null;
	const tbl = gintPaintLast?.table;
	if (tbl && gintPaintLast!.count === feats.length) {
		const groups = new Map<number, typeof feats>();   // 線色u32（無ければ塗り色）→ feature配列
		for (let i = 0; i < feats.length; i++) {
			const u = (tbl[i * 4 + 1] || tbl[i * 4] || 0) >>> 0;
			let g = groups.get(u); if (!g) groups.set(u, g = []);
			g.push(feats[i]);
		}
		if (groups.size > 1 && groups.size <= 8) {
			batches = [];
			for (const [u, sub] of groups) {
				const geo = buildDrapedGeometry(sub, origin, { liftM });
				if (geo.lines || geo.points) batches.push({ lines: geo.lines, points: geo.points, color: u ? u2rgb(u) : defCol });
			}
			if (!batches.length) batches = null;
		}
	}
	if (!batches) {
		const geo = buildDrapedGeometry(feats, origin, { liftM });
		if (geo.lines || geo.points) batches = [{ lines: geo.lines, points: geo.points, color: defCol }];
	}
	const has = !!batches;
	renderer.set("gintBld", has ? { origin, batches } : null);
	drapedOn = has;   // draped が出た層＝gint層の2D視覚は消す（二重線解消・識別は裏で生存）
	requestDraw();
	const nl = (batches ?? []).reduce((a, b) => a + (b.lines ? b.lines.pos.length / 6 : 0), 0);
	const np = (batches ?? []).reduce((a, b) => a + (b.points ? b.points.pos.length / 3 : 0), 0);
	console.log("[standup] %s: features %d -> lines %d, points %d, batches %d (lift %dm)%s", auto ? "auto" : "manual", feats.length, nl, np, batches?.length ?? 0, liftM, has ? "" : " = zero generated");
}
dbgHost.__standup = (liftM = DRAPE_LIFT_M) => standupGint(liftM);   // 手動ノブ（実験）。既定=DRAPE_LIFT_M。null で解除・大きくすると浮く
// 重複可視化＝登記データの品質監査プローブ。通常塗りをせず winding 和の異常画素だけを色分け：
//   マゼンタ＝別筆同士の重なり（fid不定） / 橙＝同一筆の多重登記 / シアン＝向き矛盾の重なり（正味0）
// __paintOverlap() で点灯・__paintOverlap(false) か __paint(null) で解除。
dbgHost.__paintOverlap = (on = true) => {
	if (!on) { sendGintPaint(null); requestDraw(); return; }
	const feats = gintFidFeatures();
	if (!feats) { console.warn("[paintOverlap] user gint layer not loaded"); return; }
	const n = feats.length, u32 = new Uint32Array(n * 4);
	for (let i = 0; i < n; i++) u32[i * 4 + 2] = (4 << 24) | (6 << 8) | 1;   // 塗り透明・visible（ID経路の起動条件として表は必要）
	sendGintPaint({ table: u32, count: n, overlap: true });
	requestDraw();
	console.log("[paintOverlap] auditing %d parcels: magenta=overlap of distinct parcels / orange=duplicate registration of same parcel / cyan=winding contradiction", n);
};
// fid ズレ診断の決定版：偶数fid=赤／奇数fid=青の市松塗り（場所に依らず全面に出る＝見逃し不能）。
// どの筆でもクリック → console の [gint] fid=… の偶奇と色が一致するか：赤=偶数/青=奇数なら一致、逆なら±1ズレ。
dbgHost.__paintParity = () => {
	const n = userGint?.pbf?.length ?? 0;
	if (!n) { console.warn("[paintParity] user gint layer not loaded = load one first (drop a file or map.applyGintData)"); return; }
	const u32 = new Uint32Array(n * 4);
	for (let i = 0; i < n; i++) {
		u32[i * 4] = (i & 1) ? 0x0044cc90 : 0xcc000090;   // 奇数=青 / 偶数=赤
		u32[i * 4 + 2] = (4 << 24) | (6 << 8) | 1;
	}
	sendGintPaint({ table: u32, count: n });
	requestDraw();
	console.log("[paintParity] checkerboard applied to %d parcels (even=red/odd=blue). if no color shows, check the [gint] idFill caps console line", n);
};
// 任意の bucket GeoPBF を gint ユーザー層としてロード（例: __gload('admin_all')＝行政界コロプレスの土台。
// 全国級なので minZoom=3＝ズームアウトしても海岸線に切り替わらない）。
dbgHost.__gload = async (name: string, opts = {}) => {
	const pbf = await geopbf(name, { gint: true }).catch(e => { console.error("[gload]", e); return null; });
	if (!pbf) return null;
	return applyGintData(pbf, name, true, { minZoom: 3, ...opts });
};
// 移動中描画予算のノブ（実測用）。__budget(Infinity)=移動中も常時描画 / __budget()=既定250kへ戻す。
// ?perf=1 の [perf] 行の gpuGint ms を見ながらズーム操作で実測 → 既定値の再裁定に使う。
dbgHost.__budget = (n: number | null | undefined) => {
	gintDrawOpts = { ...(gintDrawOpts || {}), moveBudget: n ?? undefined };
	sendGintStyle(); requestDraw();
	console.log("[budget] moveBudget=%s", n ?? "default(250k)");
};
async function paintGint(paint: GintPaint | Record<string, unknown> | null | undefined, filter: unknown = null) {
	if (!paint) { sendGintPaint(null); requestDraw(); return; }
	const feats = gintFidFeatures();   // fid 整列（.geojson は詰めズレするため使わない）
	if (!feats) { console.warn("[paint] user gint layer not loaded (drop a file or map.applyGintData first)"); return; }
	const { u32, count } = buildFidStyle(paint as Record<string, unknown>, feats, { filter, zoom: cam.zoom });
	sendGintPaint({ table: u32, count });
	requestDraw();
	console.log(`[paint] applied to ${count} features`);
}
dbgHost.__paint = paintGint;
// ── gint 多層（gint draw spec §4 の顔・2026-09-09）───────────────────────────
// map.addGint(pbf, opts) ＝**追加**であって置換ではない（§10.2＝applyGintData 系の単一スロット動詞とは別系統・混ぜない）。
// 層の属性（minZoom/maxZoom/style）は層ごと（§10.3「スタック全体の設定」を作らない）。カーソルは常に1層（§4.1）＝
// 追加した層が既定でアクティブ（「今載せたデータを見たい」）・activate() で移す・remove() で残る最後の層へ落ちる。
// 両バックエンド対応（gpu/gint.js＋gl/gint/embed.js の addLayer・2026-09-09 に GL2 も整合）。
// 照会（gint draw spec §4.5・2026-09-26）：layer.query＝その層の地物（filter は効く・表示の有無は見ない）／
// queryAll・map.on('click')＝いま見えている層だけ（setVisible・ズーム域・地球儀の内部層を除く）×filter。interactive:false の層も入る（筆×警戒区域の重ね合わせ照会）。
function addGint(pbf: GintSource, opts: GintAddOptions = {}): GintLayerH | null {
	if (!pbf?.unPackGint) { console.error("[addGint] invalid source (unPackGint missing) = pass geopbf(…, {gint:true})"); return null; }
	const seq = layers.nextId(), id = "gl" + seq;
	// 手綱の目盛り（旗つきの地図＝外側の顔 mlfacade が _dz を渡す・内部の呼び手は渡さない＝0）。作る時の opts は顔が換算済み＝ここは後から来る口だけ
	const hdz = opts._dz ?? 0;
	const hOrigin = opts.origin === "ml" ? "ml" : undefined;   // MapLibre の層（globe の ML アダプタが付ける）＝式を MapLibre の意味で評価
	const zi = <T extends number | null | undefined>(z: T) => zIn(z, hdz);
	const zx = <T>(e: T) => e == null || !hdz ? e : shiftZoomExpr(e, hdz);
	const zRange = <T extends GintLabelOpt | GintDrawStyle>(o: T | null | undefined) => { if (!o || typeof o !== "object" || !hdz) return o; const r = { ...o }; if (r.minZoom != null) r.minZoom = zi(r.minZoom); if (r.maxZoom != null) r.maxZoom = zi(r.maxZoom); if (Array.isArray(r.field)) r.field = zx(r.field); return r; };
	const prevActive = layers.active;   // 足す前のカーソル＝interactive:false の層はこれを奪わない（U2・2026-09-26）
	let g = pbf.unPackGint;
	if (opts.fillMaxEdges != null) g.fillMaxEdges = opts.fillMaxEdges;   // 0＝塗らない（輪郭だけ）も通す（旧 truthy 判定は 0 を捨てていた）
	if (opts.lowFill) g.lowFill = true;
	// ack は待ち行列（初回 ready ＋ setData の再ロード完了を同じ経路で受ける）
	const ackQ: ((ok: boolean) => void)[] = [];
	const nextAck = () => new Promise<boolean>(res => ackQ.push(res));
	const ready = nextAck();
	const handlers: GintLayerHandlers = { hover: [], click: [], mouseenter: [], mouseleave: [] };   // mouseenter/leave＝MapLibre 同名の糖衣（hover の縁で発火）
	let lastHovFid: number | null = null;
	let lastPaint: Record<string, unknown> | null = null, lastFilter: unknown = null, zoomDriven = false, lastEvalZoom: number | null = null, lastZoomKey: unknown = null;
	// opts.buildTable＝表の組み立ての差し替え（MapLibre の層＝mltables の buildMLTable・台帳 R5）。paint/filter の代わりにこれで表を作る
	//（setFilter・feature-state・settle の再評価・setData の呼び直しも同じ関数＝ネイティブの buildFidStyle が上書きしない）。
	// opts.zoomKey(z)＝その値が変わったら settle で作り直す（層の zoom 域の境・["zoom"] の式＝0.25 の閾値だけに頼らない・台帳 R16）   // ③ zoom×data-driven 合成＝settle 再評価（式は snapshot 評価・§6-3 の逃げ道を自動化）
	let labelOpt: GintLabelOpt | null = opts.label ?? null;   // ② ラベル（text-field 相当）＝{ field, size?, color?, halo?, haloW?, sort?, minZoom?, maxZoom? }
	let lastTable: Uint32Array | null = null;                // 直近の fid 表（setPaint の評価結果）＝ラベルの filter 連動が visible ビット(bit0)を読む
	// ── fid 表を GPU で組む（geopbf 改良点 ⑦・2026-10-12）＝env.gpuExpr（?gintexpr=1／opts.gpuExpr）の時、式を WGSL に、属性列（鍵ごとの vec2u 列・辞書）を
	// 一度だけ組んで render worker へ送り、compute が表を組む。feature-state の差し替えは列の 1 セル書き＝CPU の全 fid 再評価が消える（本題）。
	// 載らない式（MapLibre 出自・文字列の大小比較…）・GL2・旧エンジン＝ack の error で CPU の buildFidStyle へ落ちる（見た目は同じ＝t-gintexpr が突き合わせる）
	let gpuExpr = !!env.gpuExpr && hOrigin !== "ml" && !opts.buildTable;
	let exprCols: ExprCols | null = null;                 // { pbf, key, propKeys, cols, geom, dict } 列のキャッシュ（pbf と鍵の組が同じ間は使い回す）
	let exprActive: ExprActive | null = null;               // GPU の走者が持つ式 { prog, stateKeys, dict, dictN, pbf, paint, filter }＝差し替えの小径が効く印
	let exprSeq = 0; const exprAcks = new Map<number, (d: GintAck) => void>();   // seq → resolve（gintPaintExpr／gintExprState の ack）
	const exprSend = (cmd: string, data: Record<string, unknown>) => new Promise<GintAck>(res => { const seq = ++exprSeq; exprAcks.set(seq, res); renderer.set(cmd, { ...data, seq }, undefined, id); });
	const pendingStates = new Set<number>();     // setFeatureState の束ね（microtask）＝GPU の小径で送る fid
	const fstates = new Map<number, Record<string, unknown>>();           // fid → feature-state（['feature-state', key] の実体・maplibre 同名）
	let shown = true;                    // setVisible の台帳（照会＝見えている層だけ）
	let zr: { min: number | null; max: number | null } | null = null;                       // エンジンが焼きの ack で返す実描画レンジ（データ導出×指定）。null＝未着地＝まだ描いていない
	let styleZ: GintDrawStyle | null = opts.style ?? null;     // style の minZoom/maxZoom（レンジの上書き＝エンジンの zoomInRange と同じ積）
	const internal = !!opts._internal;   // 地球儀が自分で足す層（admin0・世界の線・worldContent）＝照会に出さない（非公開の印）
	const sendVis = () => renderer.set("gintVis", shown && !(internal && internalHidden), undefined, id);   // 描く側の表示＝層の出し入れ × 内部層を伏せる旗（検査表示 #174）
	// filter（fid 表の visible ビット）の述語＝照会が隠した地物を飛ばす。表が無い（paint 未設定）＝null＝全部通す・表の外の fid も通す
	const accept = () => { const t = lastTable; if (!t) return null; return (fid: number) => { const j = fid * 4 + 2; return j >= t.length || (t[j] & 1) !== 0; }; };
	// text-field＝§6 の式全域（evalExpr）＋文字列リテラル＋関数(props→string)。式は get/match/case/concat/to-string…
	const evalText = (fld: GintTextField | undefined, pr: Record<string, unknown>, evalExpr: EvalExprFn, fid: number) =>
		gintLabelText(fld, pr, e => evalExpr(e, { zoom: cam.zoom, props: pr ?? {}, geom: "", vars: {}, gs: env.gs?.(), state: fstates.get(fid) }));   // gs＝地図の global-state（#173 段 3b）
	const anchorOf = (fid: number): number[] | null => {   // ラベル錨＝面/線は bbox 中心（gint整数→経緯度）・点は geometry 直参照
		const bb = g.polyBboxByFid?.get(fid) ?? g.lineBboxByFid?.get(fid);
		if (bb) return [(bb[0] + bb[2]) / 2e7 - 180, (bb[1] + bb[3]) / 2e7 - 90];
		try { const gm = pbf.getFeature(fid)?.geometry; if (gm?.type === "Point") return (gm.coordinates as number[]).slice(0, 2); } catch { /* 壊れfeature */ }
		return null;
	};
	const refreshLabels = async () => {
		if (!labelOpt || !hasLabelField(labelOpt.field)) { h.labelCount = 0; renderer.set("gintLabels", { list: null }, undefined, id); return 0; }
		const lb = labelOpt, n = pbf.length ?? 0, list: Record<string, unknown>[] = [];
		// 色は [r,g,b,a]（0〜1）で渡す＝描く側（labels2d）の約束。公開面は CSS の色（文字列）＝ここで一度だけ読む
		//（旧＝文字列のまま渡していた＝labels2d の css() が配列前提＝色が効かず、覚え（WeakMap）を入れてからは毎フレーム例外で描画を落としていた・2026-10-13）
		const color = lb.color ? parseRGBA(lb.color) : null, halo = lb.halo ? parseRGBA(lb.halo) : null;
		for (let i = 0; i < n; i++) {
			if (lastTable && !(lastTable[i * 4 + 2] & 1)) continue;   // filter 連動＝fid 表の visible ビット（bit0）を尊重（paint/filter 未設定＝全通し）
			let pr: Record<string, unknown> = {}; try { pr = pbf.getProperties(i) ?? {}; } catch { /* 壊れfeature */ }
			const txt = evalText(lb.field, pr, evalExpr, i);
			if (txt == null || txt === "") continue;
			const a = anchorOf(i);
			if (!a) continue;
			list.push({ anchor: a, text: String(txt), ...(lb.size ? { size: lb.size } : {}), ...(color ? { color } : {}),
				...(halo ? { halo } : {}), ...(lb.haloW != null ? { haloW: lb.haloW } : {}), ...(lb.sort != null ? { sort: lb.sort } : {}) });
		}
		renderer.set("gintLabels", { list, minZoom: lb.minZoom ?? opts.minZoom ?? null, maxZoom: lb.maxZoom ?? opts.maxZoom ?? null }, undefined, id);
		h.labelCount = list.length;   // 検定/デバッグ窓（t-gintlayers＝filter 連動・式全域の物差し）
		requestDraw();
		return list.length;
	};
	const props = (fid: number | null | undefined) => { try { return (fid != null ? pbf.getFeature(fid)?.properties : null) ?? null; } catch { return null; } };
	// tip＝層の属性（§10.3）: true＝全属性の既定整形／fn＝持参整形（props→行配列）／無指定＝出さない（on('hover') でアプリが描く）
	const tipFmt = opts.tip === true ? propLines : (typeof opts.tip === "function" ? opts.tip : null);
	const h: GintLayerH = {
		id, ready, order: opts.order ?? null, _seq: seq,
		_ack: d => { if (d.cmd === "gintPaintExpr" || d.cmd === "gintExprState") { exprAcks.get(d.seq!)?.(d); exprAcks.delete(d.seq!); return; } if (d.error) { console.warn("[addGint] %s: %s (legacy build without addLayer)", id, d.error); ackQ.shift()?.(false); } else if (d.cmd === "gint" || d.cmd === "gintBaked") { zr = { min: d.minZoom ?? null, max: d.maxZoom ?? null }; ackQ.shift()?.(true); } },   // gintAdd の ack は消費しない（ロード ack だけが待ち行列を進める）。range を持たない旧エンジン＝null＝全ズーム
		// いま見えているか（queryAll・queryRenderedFeatures の門）＝表示・内部層でない・焼き着地済み・ズーム域（エンジンの zoomInRange と同じ積）
		_shown: z => shown && !internal && zr !== null
			&& z >= Math.max(zr.min ?? 0, styleZ?.minZoom ?? 0) && z <= Math.min(zr.max ?? 22, styleZ?.maxZoom ?? 22),
		_accept: accept,
		_hover: d => {
			const f = d.featureId != null ? { fid: d.featureId, properties: props(d.featureId) } : null;
			for (const cb of handlers.hover) cb(f);
			const nf = f?.fid ?? null;   // mouseenter/leave＝当たりの縁だけ発火（MapLibre 移住者の耳に馴染む形）
			if (nf !== lastHovFid) {
				if (lastHovFid != null) for (const cb of handlers.mouseleave) cb({ fid: lastHovFid });
				if (nf != null) for (const cb of handlers.mouseenter) cb(f!);
				lastHovFid = nf;
			}
			if (tipFmt && gintHoverTip && !extTipOwn) { const lines = f?.properties ? tipFmt(f.properties) : null; gintHoverTip(lines?.length ? lines : null); }
		},
		_zoomReeval: z => {   // settle 毎に呼ばれる（③）：['zoom'] を含む paint は 0.5z 動いたら再評価（restyle は安い＝§8.1）
			if (opts.zoomKey) { if (lastPaint && opts.zoomKey(z) !== lastZoomKey) paintNow(lastPaint, lastFilter); return; }
			if (zoomDriven && lastPaint && Math.abs(z - (lastEvalZoom ?? z)) >= 0.25) paintNow(lastPaint, lastFilter);   // 0.25＝出しズームの境（z4/z5…）を跨いだら遅れずに（旧 0.5 は 4.6→5.05 のような跨ぎを取り逃がした）
		},
		_click: d => { for (const cb of handlers.click) cb({ fid: d.featureId, properties: props(d.featureId), lngLat: [d.lng, d.lat] }); },
		on: (ev, cb) => { handlers[ev]?.push(cb); return h; },
		query: ll => {   // 明示照会（§4.5＝その層の地物：filter は効く・表示/ズーム域/interactive は見ない・main 同期 JS＝エンジン往復なし）
			const a = accept();
			const fid = pbf.identifyAt?.(ll[0], ll[1], a ? { accept: a } : undefined);
			return fid == null ? null : { fid, properties: props(fid) };
		},
		// 公開の口（利用者の目盛り＝旗つきの地図では MapLibre の z）。中の呼び直し（setFilter・feature-state・settle の再評価・setData）は paintNow＝換算済みを二度換算しない
		setPaint: (paint, ...rest) => paintNow(paint && typeof paint === "object" ? Object.fromEntries(Object.entries(paint).map(([k, v]) => [k, zx(v)])) : paint, rest[0] !== undefined ? zx(rest[0]) : lastFilter),   // filter 省略（undefined）＝今の filter のまま（旧の既定引数と同じ）
		setFeatureState: (fid, st) => {   // 一時状態（hover/選択…）＝['feature-state', key] の実体（maplibre 同名・restyle は §8.1 のとおり安い）
			if (st == null) fstates.delete(fid);
			else fstates.set(fid, { ...fstates.get(fid), ...st });
			pendingStates.add(fid);
			if (!h._fsQ) { h._fsQ = true; queueMicrotask(() => { h._fsQ = false; if (lastPaint) paintNow(lastPaint, lastFilter); }); }   // 連打（hover毎）を1フレームに束ねる（GPU の走者がある層は列の該当セルだけ送る）
		},
		removeFeatureState: fid => { if (fid == null) { fstates.clear(); pendingStates.clear(); exprActive = null; } else { fstates.delete(fid); pendingStates.add(fid); } if (lastPaint) paintNow(lastPaint, lastFilter); },
		setFilter: f => {   // ③ 単独動詞（maplibre 同名）＝visibility ビットの再評価（paint 未設定は預かり＝次の setPaint で効く）
			lastFilter = zx(f) ?? null;
			if (lastPaint) return paintNow(lastPaint, lastFilter);
			console.warn("[addGint] %s: setFilter takes effect after paint is set (filter kept)", id);
			return Promise.resolve();
		},
		setData: (newPbf, o2 = {}) => {   // ④ データ差し替え（handle/イベント/paint は生存＝MapLibre の source setData 相当）
			if (!newPbf?.unPackGint) { console.error("[addGint] setData: invalid source"); return Promise.resolve(false); }
			pbf = newPbf; g = pbf.unPackGint!;
			if (opts.fillMaxEdges != null) g.fillMaxEdges = opts.fillMaxEdges;   // 0＝塗らない（輪郭だけ）も通す（旧 truthy 判定は 0 を捨てていた）
			if (opts.lowFill) g.lowFill = true;
			if (o2.minZoom !== undefined) opts.minZoom = zi(o2.minZoom);
			if (o2.maxZoom !== undefined) opts.maxZoom = zi(o2.maxZoom);
			const p = nextAck();
			cancelBake(id);
			bakeAndSend(id, g, { minZoom: opts.minZoom ?? null, maxZoom: opts.maxZoom ?? null, precision: g.precision ?? null }, null, id);
			if (lastPaint) p.then(ok2 => { if (ok2) paintNow(lastPaint, lastFilter); });
			refreshLabels();
			return p;
		},
		setOrder: n => { h.order = n; renderer.set("gintOrder", n, undefined, id); requestDraw(); },   // ④ moveLayer 相当（実行時の重ね順）
		setLabel: o => { labelOpt = zRange(o) ?? null; return refreshLabels(); },   // ② text-field の付け替え（null=消す）。await で labelCount 確定
		style: o => { const o1 = zRange(o); styleZ = o1 ?? null; renderer.set("gintStyle", o1, undefined, id); requestDraw(); },   // 描画スタイル（fillColor/lineWidth/styleTable 等＝層の drawStyle）
		setVisible: v => { shown = !!v; sendVis(); requestDraw(); },
		_internal: internal, _sendVis: () => sendVis(),
		_gpuExpr: () => !!exprActive,   // 検定用＝fid 表が GPU の走者に載っているか（⑦・t-gintexprdraw）
		activate: () => { layers.active = id; renderer.set("gintActivate", null, undefined, id); },
		remove: () => { cancelBake(id); extGint.delete(id); if (layers.active === id) layers.active = null; if (tipFmt) gintHoverTip?.(null); renderer.set("gintRemove", null, undefined, id); requestDraw(); },
	};
	// 塗りの中身（換算済みの式を受ける）。式は main で一度だけ評価→fid 表（§3 restyle 哲学＝再構築ゼロ）
	async function paintNow(paint: Record<string, unknown> | null, filter: unknown): Promise<void> {
			lastPaint = paint ?? null; lastFilter = filter ?? null;
			// フィルタ側の ["zoom"]（地物ごとの出しズーム＝NE の min_zoom 等）も同じ扱い＝旧は paint だけ見ていて、フィルタにだけズームがある層は
			// 読み込んだ瞬間のズームの判定のまま固まった（世界帯の道路/鉄道が寄っても出ない・河川の段階表示も止まる・2026-09-24）
			zoomDriven = !!paint && JSON.stringify([paint, filter]).includes('["zoom"'); lastEvalZoom = cam.zoom; lastZoomKey = opts.zoomKey?.(cam.zoom) ?? null;
			if (!paint) { lastTable = null; exprActive = null; pendingStates.clear(); renderer.set("gintPaint", null, undefined, id); if (hasLabelField(labelOpt?.field)) await refreshLabels(); requestDraw(); return; }
			const feats = fidFeaturesOf(pbf, { cache: true });
			if (!feats) { console.warn("[addGint] %s: no features for paint", id); return; }
			let done = false;
			if (gpuExpr) {   // GPU で組む（⑦）：走者が同じ式を持っていれば feature-state／zoom の差し替えだけ送る（小径）、無ければ列と式を送る。失敗＝CPU へ
				const r = await paintGPU(paint, feats);
				if (r === "ok") done = true;
				else if (r === "off") { gpuExpr = false; }   // この層では使えない（GL2／旧エンジン）＝以後は CPU
			}
			if (!done) {
				exprActive = null; pendingStates.clear();
				const { u32, count } = opts.buildTable ? opts.buildTable({ feats, zoom: cam.zoom, states: fstates }) : buildFidStyle(paint, feats, { filter: lastFilter, zoom: cam.zoom, states: fstates, origin: hOrigin });
				lastTable = u32;
				renderer.set("gintPaint", { table: u32, count }, undefined, id);
			}
			if (hasLabelField(labelOpt?.field)) await refreshLabels();   // filter/式の変化にラベルも追随（await＝setFilter/setPaint の解決時に labelCount 確定）
			requestDraw();
	}
	// GPU で fid 表を組む（⑦）。戻り値 "ok"＝表は GPU に載った（lastTable は ack の読み戻し）・"cpu"＝この式は載らない（CPU へ）・"off"＝この層の描き手に走者が無い
	async function paintGPU(paint: Record<string, unknown>, feats: NonNullable<ReturnType<typeof fidFeaturesOf>>) {
		const count = feats.length, zoom = cam.zoom;
		// 小径＝走者が同じ paint/filter/pbf を持つ：feature-state の差分と zoom だけ送る
		if (exprActive && exprActive.paint === paint && exprActive.filter === lastFilter && exprActive.pbf === pbf && exprActive.count === count) {
			const A = exprActive, rows: [number, [number, number][]][] = [];
			for (const fid of pendingStates) if (fid >= 0 && fid < count) rows.push([fid, encodeStateRow(fstates.get(fid), A.stateKeys, A.dict)]);
			pendingStates.clear();
			const grew = A.dict.size > A.dictN;
			const tabs = grew ? dictTables(A.dict) : null; if (grew) A.dictN = A.dict.size;
			const wantTable = (rows.length && A.prog.filterUsesState) || (A.prog.filterUsesZoom && zoom !== A.zoom);
			A.zoom = zoom;
			const d = await exprSend("gintExprState", { rows, zoom, table: !!wantTable, ...(tabs ? { dnum: tabs.dnum, dcol: tabs.dcol } : {}) });
			if (d.error) { console.warn("[addGint] %s: gpu expr state failed (%s) = CPU table", id, d.error); exprActive = null; return d.error === "no-gpu-expr" ? "off" : "cpu"; }
			if (d.table) lastTable = d.table;
			return "ok";
		}
		// 本径＝列（キャッシュ）と式
		const keys = paintKeys(paint, lastFilter);
		if (keys.dyn) return "cpu";
		const propKeys = [...keys.props].sort(), ckey = propKeys.join("\u0000");
		if (!exprCols || exprCols.pbf !== pbf || exprCols.key !== ckey || exprCols.count !== count) {
			const dict = new Dict();
			exprCols = { pbf, key: ckey, count, propKeys, dict, cols: buildPropColumns(feats, propKeys, dict), geom: keys.geom ? buildGeomColumn(feats, dict) : new Uint32Array(1) };
		}
		const { dict, cols, geom } = exprCols, stateKeys = [...keys.states].sort();
		const prog = compileFidStyleWGSL(paint, lastFilter, { propKeys, stateKeys, kinds: cols.kinds, dict, origin: hOrigin }) as FidStyleProg & { error?: string };
		if (prog.error) { if (!h._exprWarned) { h._exprWarned = true; console.info("[addGint] %s: expression not on GPU (%s) = CPU table", id, prog.error); } return "cpu"; }
		const states = buildStateColumns(fstates, stateKeys, count, dict);
		const { dnum, dcol } = dictTables(dict);
		pendingStates.clear();
		const d = await exprSend("gintPaintExpr", { prog: { wgsl: prog.wgsl, stateKeys }, count, props: cols.data, states, geom, dnum, dcol, zoom, table: true });
		if (d.error) { if (d.error !== "no-gpu-expr") console.warn("[addGint] %s: gpu expr failed (%s) = CPU table", id, d.error); return d.error === "no-gpu-expr" ? "off" : "cpu"; }
		if (!d.table) return "cpu";
		lastTable = d.table;
		exprActive = { prog, stateKeys, dict, dictN: dict.size, pbf, count, paint, filter: lastFilter, zoom };
		return "ok";
	}
	extGint.set(id, h);
	renderer.set("gintAdd", { order: opts.order ?? null }, undefined, id);   // order＝重ね順（小さいほど下・未指定=追加順）＝トグル順に依らない決定的 z-order
	if (internal && internalHidden) sendVis();   // 伏せている間に足された内部層（世界の線の遅延読み込み）も伏せて始める
	// bake-ahead（①）＝メタ/tier 梯子を bake worker で焼き切って gintBaked（テクスチャ搭載のみ）＝
	// render worker の同期ベイクで地図フレームを塞がない。worker 不成立/失敗は同期経路へ自動フォールバック
	//（legacyGintSend が layer と meta を運ぶ）。ready はどちらの ack でも解決。
	bakeAndSend(id, g, { minZoom: opts.minZoom ?? null, maxZoom: opts.maxZoom ?? null, precision: g.precision ?? null }, null, id);
	// 足した直後の setPaint は焼き上がり（ack）より先に render worker へ着き、層の搭載（setBaked/set）が状態を初期化して色を消す＝
	// 既定色の輪郭だけになる（census の洪水浸水・2026-10-14）。setData と同じく、焼き上がったら直近の paint を送り直す
	ready.then(ok => { if (ok && lastPaint) paintNow(lastPaint, lastFilter); });
	if (opts.style) h.style(opts.style);
	if (hasLabelField(labelOpt?.field)) refreshLabels();   // ② ラベル（text-field）＝基図注記と同じ衝突/フェード/標高投影
	layers.active = id;   // エンジンは addLayer で自動アクティブ（§4.1）＝main のゲートも同期
	// interactive:false＝カーソルを取らない＝足す前の持ち主へ戻す（旧＝既定層へ返した＝アクティブだった層のホバーが外れた・
	// 世界帯の内部層の遅延追加でも起きた＝U2・2026-09-26）。持ち主が無ければ既定層（GL も engine.activate で既定層へ）
	if (opts.interactive === false) { layers.active = prevActive; renderer.set("gintActivate", null, undefined, prevActive); }
	requestDraw();
	return h;
}
// 層をまたぐ照会（§4 queryAll）＝手前の層から（追加の逆順）。fid は層内添字＝**必ず {layer, fid} の対で返す**（§10.2）。
// いま見えている層だけ（_shown＝表示・ズーム域・内部層でない）×各層の filter（§4.5・2026-09-26。旧＝全層・filter も見ず admin0 等が混ざった＝U3/U4）。
// 追加層の後ろに既定スロットのユーザー層（layer:null＝単一スロットの橋渡し）も足す＝census 型の併用期に片方が消えない。
// 単一スロットの paint 表（paintTable／paint）の visible ビット＝既定スロットの filter（表の数が地物数と合う時だけ）
function userAccept(): ((fid: number) => boolean) | null {
	const t = gintPaintLast?.table, n = gintPaintLast?.count, pbf = userGint?.pbf;
	if (!t || !pbf || n !== pbf.length) return null;
	return (fid: number) => fid >= n! || (t[fid * 4 + 2] & 1) !== 0;
}
function queryAllGint(ll: readonly number[]) {
	const hits: { layer: GintLayerH | null; fid: number; feature: { fid: number; properties: Record<string, unknown> | null } }[] = [];
	const z = cam.zoom;
	const front = [...extGint.values()].filter(h => h._shown(z))
		.sort((a, b) => ((b.order ?? b._seq) - (a.order ?? a._seq)) || (b._seq - a._seq));   // 手前（上）の層から＝order 降順・同値は追加の逆順
	for (const h of front) {
		const f = h.query(ll);
		if (f) hits.push({ layer: h, fid: f.fid, feature: f });
	}
	const ua = userAccept();
	const ufid = userGint?.pbf?.identifyAt?.(ll[0], ll[1], ua ? { accept: ua } : undefined);
	if (ufid != null) hits.push({ layer: null, fid: ufid, feature: { fid: ufid, properties: userGint!.pbf.getFeature(ufid)?.properties ?? null } });
	return hits;
}
// 世界海岸線（Natural Earth 10m）を球へ。uploader で事前変換済みの GeoPBF を bucket 名慣習
// （GIS/pbf/ne_10m_coastline）から load＝初回も zip レンジ取得→shp デコードを払わない（gunzip 直読み→GintBUF 焼き→IDB）。
// 2回目以降は IDB 直行＝ネットワークを待たない（ETag 確認は裏で回し新版は次回反映＝激遅会場回線でも即表示）。
// bucket に無い間だけ従来の生 zip 経路（api proxy→shp デコード）へフォールバック。
// coastline は native な線＝lineStream（styleId=1＝既定 #00B4D8）。fillColor 既定透明＝縁だけ＝「線だけ」。
// maxZoom:7 で z≤7 に点火＝低ズームの世界図専用。
// VW ランクは GintBUF に焼込済＝10m を間引かず全密度で描く（弦が短く球面に吸い付く＝110m の崩壊が起きない）。
// admin0（NE admin_0_countries）＝ズームアウトで自動ロード＝__admin0() を叩かず「最初から描画」。
// ※旧名 coast＝ne_coastline（線）時代の遺物。実体は 2026-08-30 から国ポリゴン＝海岸線+国境線（共有arcの位相で
//   海岸線は境界メタに、国境は共有arcとして同居）。名前も admin0 へ改めた（本人裁定 2026-09-09）。
// 【従来経路（GL2）のみ】gint 単一スロットの調停：ユーザー層と admin0 を z=USER_GINT_MINZ で相互切替。
// スロットは単一＝同時表示不可なので「今どちらが載っているか(gintSlot)」を持ち、変更時だけ post。
// ※小域ユーザー層は checkZoomRange が bbox から minZoom を自動採用＝実表示はさらに絞られる（例:筆データ z≥10）。
// ── coast/user 二層化（2026-09-09・本人裁定「coast は紛らわしいので admin 層に」）──────────
// admin0（NE admin_0_countries＝海岸線+国境線）は**独立層**（map.addGint・order 最下・minZoom/maxZoom は
// 層の属性＝エンジンが裁く）＝単一スロットは user 専用＝スロット舞踏は消滅。両バックエンド対応
//（gl/gint 脱シングルトン済み）。従来スロット調停（?a0slot=1 配下）は 2026-09-09 に退場（git 履歴が正）。
let admin0Layer: GintLayerH | null = null;   // 独立層ハンドル
let admin0Vis = true;     // 独立層の表示台帳（変更時だけ post＝毎フレーム送らない）
const USER_GINT_MINZ = 7;
const WORLD_BAND_Z = env.worldBandZ ?? 6.5;   // 世界帯の上限＝湖・海面下の陸が見える範囲（app.js BASEMAP_MINZOOM と同値＝地域の申告が無い器は上限まで）
const ADMIN0_Z = Math.min(9, env.admin0MaxZ ?? 9);   // 外来 style＋worldBelow の器は基図の出る z まで（基図の国境・海岸線と二重に見えない・本人 2026-11-16「国境線は基図タイルが出た時点で不要」）
// 世界海岸線の表示・ロード上限＝これ未満で出す（maxZoom9 と対）
// 世界の線（河川・海洋境界線）の上限＝世界帯と海岸線の上限の低い方。地域の申告が無い器は世界帯が上限まで（20.8）伸びるが、NE 10m の線は
// 海岸線（z9）より寄って見せる精度が無い＝海岸線と一緒に退場する。旧＝世界帯のまま z12〜14 でも全球の線を描き続け、自前の DEM の地形が
// 組み上がるまで（SwiftShader で 40 秒超）画面が海の色のままだった（#670）
const WORLD_LINES_MAXZ = Math.min(WORLD_BAND_Z, ADMIN0_Z);
const WORLD_ADMIN0_MINZ = 2.5;   // world 時の coast 下限＝これ未満は線なしの純粋な地球（本人裁定 2026-09-01）
// worldContent（世界帯に Equal Earth と同じ中身・2026-09-24）＝equal と同じ出し方：海岸線・国境は全ズーム・河川/海洋境界は z1.5 から・
// 国境は起動 50m（軽い）→ 州境が出る z4 で NE 10m（州境・都市の ne-cultural と同じ線＝海岸線が二重に見えない）。LOW_MEM は従来どおり 50m
const WORLD_CONTENT = !!env.worldContent;
const WORLD_MINZ = Math.max(0, env.worldMinZ ?? 0);
const ADMIN0_MINZ_EFF = Math.max(WORLD_MINZ, WORLD_CONTENT ? 0 : WORLD_ADMIN0_MINZ), WORLD_LINES_MINZ = Math.max(WORLD_MINZ, WORLD_CONTENT ? WORLD_Z.worldLines : WORLD_ADMIN0_MINZ);
const WORLD_TIP_MAXZ = 5.5;     // 国名ホバー tip の上限＝これ以上は出さない・跨いだら消す（本人裁定 2026-09-02「z>5.5で消して」＝基図接近帯は注記の領分）
let worldTipOn = false;         // 国名 tip 表示中ラッチ＝ズームだけで跨いだ時（ホバーイベントが来ない）に消すため
let admin0Gint: GintPayload | null = null;      // 世界の国ポリゴン(admin_0_countries)の gint ペイロード（初回ロードでキャッシュ＝再取得しない）
let admin0Pbf: GeoPBF | null = null;       // 同・GeoPBF 原本（properties 参照＝国名 identify 用に生存）
let userGint: UserGint | null = null;       // ユーザー層 { g, label }（14条/ドロップ）
let gintSlot: string | null = null;       // 現在スロットの占有者 "admin0" | "user"（null=未確定＝次の update で必ず post）
let admin0Loading = false;
// 飛行中の海岸線抑制：両端が coast 表示条件外（z≥ADMIN0_Z）なら、van Wijk の弧が中間で低ズームへ潜っても
// 世界海岸線を出さない＝通過するだけの一瞬のために重い海岸線を描いて動的解像度を落とすのを防ぐ。
// より重要なのはメモリ：長距離フライトは弧が大きく潜り loadAdmin0（NE10m を fetch→GintBUF→GPU、
// しかも永久キャッシュ）を誘発する＝両端が高ズームの飛行では丸ごと払わせない。着地で解除→再評価。
let suppressAdmin0 = false;
// スロット搭載の送信済み台帳：データ本体は「スロットにつき1回」だけ worker へ送り（クローン数十MB級）、
// 以後の交替は "gintSlot" の軽量コマンド＝worker 側のベイク済み束（テクスチャ/LOD梯子/台帳）を差し替えるだけ。
// 旧・毎交替 set() は z7 跨ぎのたびフルベイク＋梯子リセット＝「LOD/カリング不在の窓」（nps_all 実測で
// 定常の42倍＝451万辺/フレーム）に落ちていた。内容差し替え時は sent を折って再送させる。

// --- gint bake worker（bake-ahead）---------------------------------------------------------
// メタ/tier梯子の全ベイクを専用 worker で焼き、完成品を transfer で render worker へ中継する。
// render worker は uploadBaked（テクスチャ搭載のみ）＝ロード時の同期ベイク（nps_all 級で数百ms、
// タブレットは秒級）が地図フレームを塞がない。ベイク中は現表示（海岸線）を描いたまま＝焼き上がりで点火。
// worker 不成立/ベイク失敗は従来の同期経路（renderer.set("gint", raw, key)）へフォールバック。
let bakeWorker: Worker | false | null = null, bakeSeq = 0;
const bakePending = new Map<number, BakeJob>();   // id → { key, raw, meta, onDone, cancelled }
const legacyGintSend = (p: BakeJob) => { renderer.set("gint", (p.layer != null || Object.keys(p.meta ?? {}).length) ? { ...p.raw, ...p.meta } : p.raw, p.key, p.layer); p.onDone?.(); };   // 層指名 or meta あり（user の minZoom）＝meta を同期経路にも運ぶ
function ensureBakeWorker(): Worker | false {
	if (bakeWorker !== null) return bakeWorker;
	try { bakeWorker = new Worker(new URL("../worker.ts", import.meta.url), { type: "module", name: "gintbake" }); }
	catch (e) { console.warn("[gint] bake worker start failed = using sync path", e); return (bakeWorker = false); }
	bakeWorker.onmessage = (e: MessageEvent<GintBakeResponse>) => {
		const d = e.data, p = bakePending.get(d.id);
		if (!p) return;
		bakePending.delete(d.id);
		if (p.cancelled) return;   // 焼いている間に層が差し替え/撤去された＝結果を捨てる
		if (d.kind === "error") { console.warn("[gint] bake failed = using sync path:", d.message); legacyGintSend(p); return; }
		if (d.kind !== "done") return;
		// 完成品をゼロコピー中継（TypedArray の underlying buffer を transfer。共有 buffer は Set で重複除去）
		const bufs = new Set<ArrayBuffer>();
		const collect = (o: object | null | undefined) => { for (const v of Object.values(o ?? {})) if (ArrayBuffer.isView(v) && v.buffer instanceof ArrayBuffer) bufs.add(v.buffer); };   // SAB の view は transfer 不可＝共有のまま
		collect(d.gint); collect(d.artifacts?.base); collect(d.artifacts?.boundary);
		if (d.artifacts?.pivot?.px) bufs.add(d.artifacts.pivot.px.buffer as ArrayBuffer);
		for (const t of d.tiers ?? []) if (t.metaU32) bufs.add(t.metaU32.buffer as ArrayBuffer);
		wPost({ type: "set", cmd: "gintBaked", prop: p.key, ...(p.layer != null ? { layer: p.layer } : {}),
			data: { gint: d.gint, artifacts: d.artifacts, tiers: d.tiers, ...p.meta } }, [...bufs]);
		p.onDone?.();
	};
	bakeWorker.onerror = (err: ErrorEvent) => {   // worker 自体が死んだ＝保留全件を同期経路で救済し、以後は使わない
		console.warn("[gint] bake worker error = sync path from now on", err?.message ?? err);
		for (const p of bakePending.values()) if (!p.cancelled) legacyGintSend(p);
		bakePending.clear();
		(bakeWorker as Worker).terminate(); bakeWorker = false;
	};
	return bakeWorker;
}
const cancelBake = (key: string) => { for (const p of bakePending.values()) if (p.key === key) p.cancelled = true; };
// raw（unPackGint 一式）を焼いて key スロットへ搭載。onDone は「render worker に届いた」後の再調停用。
// clone は bake worker への1回だけ（main の原本は identify の properties 参照用に生存）。
const GINT_TIER_MIN = +(/[?&]ginttier=(\d+)/.exec(location.search)?.[1] ?? 0);   // ?ginttier=N＝tier を焼く層の下限（0＝既定 20 万辺・ortho-core gint/tierflag.ts）
function bakeAndSend(key: string, raw: GintPayload, meta: Record<string, unknown>, onDone: (() => void) | null, layer: string | null = null) {
	const w = ensureBakeWorker();
	const p = { key, raw, meta, onDone, cancelled: false, layer };
	if (!w) return legacyGintSend(p);
	const id = ++bakeSeq;
	bakePending.set(id, p);
	w.postMessage({ id, data: {
		arcBuffer: raw.arcBuffer, arcMeta: raw.arcMeta, polyStream: raw.polyStream, lineStream: raw.lineStream,
		pointBuffer: raw.pointBuffer, point: raw.point, fillMaxEdges: raw.fillMaxEdges, lowFill: raw.lowFill }, tierMin: GINT_TIER_MIN });   // polyCompBbox は読み手が無い＝運ばない（geopbf 1.19 で遅延生成になった台帳を main で組ませない）
}
// 海岸線のベイク発火（初回ロード後と、LOW_MEM で束を破棄した後の再入の両方から）。
// ユーザー層のベイク発火（applyGintData の初回と、LOW_MEM で束を破棄した後の再入の両方から）。
// 進行フラグは userGint オブジェクト自身に持つ＝層差し替え（新オブジェクト）で自然にリセット。
function bakeUser() {
	if (!userGint || userGint.sent || userGint.baking) return;
	userGint.baking = true;
	const g = userGint.g;
	bakeAndSend("user", g, userGint.bakeMeta ?? {}, () => {
		if (userGint?.g !== g) return;   // 焼いている間に別の層へ差し替わった＝結果は捨てられている（cancelBake）
		userGint.baking = false; userGint.sent = true;
		gintSlot = null; updateGintSlot(); requestDraw();
		userGint.onReady?.();   // 焼き着地の通知（geoedit 大規模編集コミット＝隠し解除の合図）
		// 預かり paint の着色はここでやらない＝applyUserSlot（user 束が実際に活性になる瞬間）で flush。
		// ここで送ると z<USER_GINT_MINZ（ドリル飛行中の点灯等）は海岸線束が活性のまま＝paint が海岸線束へ
		// 迷子になり、z 跨ぎで user 束に載った時は無着色＝既定オレンジ（maff 筆の緑が出ない実測 2026-08-18）。
	});
}
// gint paint（fidスタイル表）の送達＝スロット事情の吸収。paint はエンジン側で「アクティブ束」に
// 着地するため、user 層のベイク完了前（海岸線表示中）に送ると海岸線束へ迷子になり、点火後も無着色に
// なる（AI層が paint をロード直後に適用するケース）。未 sent の間は預かり、bakeUser の onDone
//（gintSlot 適用後＝user がアクティブ）で着色する。null（解除）も同じ経路＝順序が保たれる。
function sendGintPaint(p: GintPaintMsg | null) {
	gintPaintLast = p;   // standupGint（地形ドレープ）が fid 色でバッチを組むための最新表（null=解除も記録）
	// 未ベイクに加え「user スロットが非活性（海岸線表示中＝z<USER_GINT_MINZ 等）」も預かる＝
	// アクティブ束が user でない間に送ると海岸線束へ着地して失われる（applyUserSlot が flush）。
	if (userGint && (!userGint.sent || gintSlot !== "user")) { userGint.pendingPaint = p; return; }
	renderer.set("gintPaint", p);
}
let gintPaintLast: GintPaintMsg | null = null;   // 最後に要求された fid→RGBA 表（層差し替えで features 数が合わなくなれば standupGint 側が無視）
// admin0 の描画スタイル（テーマ台帳 coastLine を読む＝キー名は配色データ互換で coastLine のまま）。
// moveBudget=Infinity＋outlineZoom=0＝移動中もズーム帯でも常に正表現（本人裁定 2026-09-01「リソースは余裕・
// gintの見せ場」）。既定のままだと admin0（国境込み）は①移動中の描画予算 ②outlineZoom ヒステリシスの
// 2つの柵で境界メタへ縮退し、共有arc＝国境そのものが（ドラッグ中だけ）消えて見えた。admin0 は tier 梯子が
// 効く長arc層＝移動中の実コストは軽い。
// 旧 noDepth:true（地形深度に参加しない＝常に最前面）は「チルト中は内陸の長arcが端点標高しか見ず地形に潜り、
// ドラッグで国境だけ消えた」対策の暫定だった。2026-09-21 エンジン側で根治（gint 線 VS の地形適応細分＝長辺を
// 地形メッシュ1セル刻みのサブ区間に割って面へ乗せる）＝国境も海岸線と同じく地形に沿い、尾根の向こうは隠線。
function admin0DrawStyle() {
	const t = new Float32Array(256 * 4);
	t.set(env.theme.coastLine);        // style0 = ポリゴン辺（admin0 の海岸線+国境線）
	t.set(env.theme.coastLine, 4);     // style1 = 折れ線（admin0 では未使用）
	return { styleTable: t, lineWidth: 0.75, moveBudget: Infinity, outlineZoom: 0 };
}
// admin0 独立層の生成（WebGPU 経路）。ペイロードは fillOff 強制済みの admin0Gint（国ポリゴンはアウトライン専用）
// ＝addGint へはダック（unPackGint=admin0Gint・識別面は原本 admin0Pbf）で渡す。interactive:false＝
// カーソルは触らない（国名 tip は main 同期 identify のまま）。order:-10＝常に最下（user 層や多層の下）。
// 層へ渡すダック（unPackGint＝fillOff 強制済みペイロード・識別面は原本 admin0Pbf を都度引く＝解像度の差し替えに追随）
const admin0Duck = (): GintSource => ({ unPackGint: admin0Gint, length: admin0Pbf!.length,
	getProperties: (i: number) => admin0Pbf!.getProperties(i), getFeature: (f: number) => admin0Pbf!.getFeature(f),
	identifyAt: (...a: Parameters<GeoPBF["identifyAt"]>) => admin0Pbf!.identifyAt(...a) });
function ensureAdmin0Layer() {
	if (admin0Layer || !admin0Gint || !admin0Pbf || env.coastline === false) return;   // opts.coastline＝false（MapLibre の口・公式例の門）＝世界の海岸線の層を持たない
	admin0Layer = addGint(admin0Duck(),
	{ order: -10, interactive: false, minZoom: WORLD_VT ? ADMIN0_MINZ_EFF : null, maxZoom: ADMIN0_Z, style: admin0DrawStyle(), _internal: true });   // _internal＝照会に出さない（国名は admin0Pbf を直に引く）
	admin0Vis = true;
}
function syncAdmin0Vis() {   // 飛行中抑制（suppressAdmin0）だけが層の表示を折る（ズーム域はエンジンが裁く）
	if (!admin0Layer) return;
	const v = !suppressAdmin0;
	if (v !== admin0Vis) { admin0Vis = v; admin0Layer.setVisible(v); }
}
function applyUserSlot() {
	if (!userGint) return;
	if (!userGint.sent) { bakeUser(); return; }   // 未ベイク（初回/LOW_MEM退避後）＝焼き上がりの onDone が再調停する（それまで海岸線のまま）
	renderer.set("gintSlot", "user");
	gintDrawOpts = userGint.style;           // 層の持参スタイル（AI層=styleTable、null=既定＝14条筆のオレンジ/シアン。海岸線グレーは引きずらない）
	gintInteractive = userGint.interactive;  // 筆/図形/AI層はホバー/クリックで突合
	gintHover = userGint.hover !== false;    // 災害面は hover:false＝ホバー処理オフ（クリックは interactive で生存）
	if (!gintHover) gintHoverTip?.(null);    // 前層の残り tip を消す
	if (userGint.pendingPaint !== undefined) {   // ベイク中/海岸線スロット中に預かった paint を、user 束が活性のこの瞬間に着色（迷子の根治）
		renderer.set("gintPaint", userGint.pendingPaint);
		delete userGint.pendingPaint;
	}
	sendGintStyle(); gintSlot = "user"; requestDraw();
}
// gint ユーザー層（14条筆/ドロップ）を丸ごと撤去＝clearGint(dropFile) の一本化。
// 本体・地形沿い境界線(gintBld)・識別(gintInteractive)/tip を落とし、スロットを再調停（該当ズームなら海岸線へ戻す）。
function clearUserGint() {
	userGint = null; gintSlot = null;
	cancelBake("user");                   // 焼き途中の結果は捨てる（届いても中継しない）
	renderer.set("gint", null, "user");   // user 束を GPU 資産ごと破棄（次フレームの地図再描画が残像ごと消す）
	renderer.set("gintBld", null); drapedOn = false;   // 地形沿い境界線も一蓮托生
	gintInteractive = false;
	gintHoverTip?.(null);            // ホバー tip を消す
	requestDraw();
	updateGintSlot();                // スロット空化の掃除（admin0 は独立層＝触らない）
}
// ズームでスロットの中身を選ぶ。onMove から毎回呼ばれるが post は変更時だけ＝安い。海岸線は初回のみ遅延取得。
function updateGintSlot() {
	// 海面下の陸地・湖＝見える帯（世界帯 z<6.5＝whK 連動・app の BASEMAP_MINZOOM と同値）に入った時に一度だけ取得（wdepr/lakes＝gint と独立・自己ガード）。
	// 旧＝z<9 で取得＝列島ビュー（z6.6）の起動で見えない 0.9MB を読んでいた（2026-09-22 本人裁定で見える帯へ）。飛行中は app 側が待たせる（着地で再評価）。
	if (WORLD_VT && cam.zoom < WORLD_BAND_Z) { env.loadBelowSea(); env.loadLakes(); if (!env.flying && cam.zoom < WORLD_LINES_MAXZ) loadWorldLines(); }   // 河川・海洋境界線は世界帯かつ z<WORLD_LINES_MAXZ（飛行の通過点では読まない）
	// 国名 tip はズームだけで z5.5 を跨いでも消す（ホバーイベントが来ない＝出しっぱなしになる件の根治 2026-09-02）
	if (worldTipOn && cam.zoom >= WORLD_TIP_MAXZ) { gintHoverTip?.(null); worldTipOn = false; }
	if (noGint) return;   // ?nogint=1＝admin0 ロードもスロット適用もしない（gint パスは空データ＝実質ゼロコスト）
	// admin0＝独立層（スロット外）：ロード発火・層生成・飛行抑制の同期。表示のズーム域はエンジンが裁く
	if (env.coastline === false) { /* 海岸線を持たない地図＝読まない（下の user スロットの調停は続ける） */ }
	else if (cam.zoom < ADMIN0_Z && !admin0Loading && !admin0Gint && !suppressAdmin0) loadAdmin0("50m");
	// 細密版（10m）へ上げるズーム：worldContent は州境（NE 10m・z≥4）が出る所＝海岸線が州境と同じ線になる（z<4 は 50m＝軽い・本人「z<5 は EE 同様軽く」）
	else if (!LOW_MEM && admin0Res === "50m" && !admin0Loading && !suppressAdmin0 && !env.flying && cam.zoom >= (WORLD_CONTENT ? WORLD_Z.admin1 : ADMIN0_FINE_Z) && cam.zoom < ADMIN0_Z) loadAdmin0("10m");   // 国境が大きく見える帯で細密版へ
	ensureAdmin0Layer();
	syncAdmin0Vis();
	// LOW_MEM＝user 層が非表示帯（z<minZoom）の間は束を眠らせない＝破棄（iOS jetsam 対策・旧 admin0 スロット
	// 活性時の退避の後継）。再入は applyUserSlot→bakeUser の非ブロッキング再ベイク＝焼き上がりで点火。
	if (LOW_MEM && userGint?.sent && cam.zoom < userGint.minZoom) {
		renderer.set("gint", null, "user"); userGint.sent = false;
		if (gintSlot === "user") { renderer.set("gintSlot", null); gintSlot = null; requestDraw(); }   // 台帳もエンジンと同期＝再入時に applyUserSlot が必ず発火（ここを怠ると「一度ズームアウトすると user 層が戻らない」）
	}
	// 単一スロット＝user 専用。LOW_MEM は表示帯（z≥minZoom）でだけ適用＝スリープと対（範囲外で適用すると
	// applyUserSlot→bakeUser が焼き直し、直後のスリープが落とす「焼いては捨てる」空回りになる）
	if (userGint && (!LOW_MEM || cam.zoom >= userGint.minZoom)) { if (gintSlot !== "user") applyUserSlot(); }
	else if (!userGint && gintSlot != null) { renderer.set("gintSlot", null); gintSlot = null; requestDraw(); }   // user 撤去後の掃除
}
// 世界の国ポリゴン（Natural Earth admin_0_countries）を取得しキャッシュ（表示可否は updateGintSlot が決める）。
// 旧・海岸線(ne_coastline 線)から置換（本人裁定 2026-08-30「admin0_countriesの方が国の認識ができる」）：
// 国ポリゴンの辺＝海岸線＋国境線が1データで出る（隣国の共有arcは gint 境界メタが一本化）うえ、
// 「国」という実体を gint が持つ＝国名 identify・国別 fid 彩色への口が開く（MVT=描画/Gint=知性の分担）。
// 解像度の二段（2026-09-22 本人裁定）：最初は 50m 版（列島ビューの起動＝z6.6 で外国の海岸線・国境を描くのに足りる・約 0.5MB）、
// z7〜9 の帯（国境が大きく見える）に寄った時に 10m 版（2.6MB）を読み、同じ層へ setData で差し替える（手綱・イベント・識別は生存・
// 新しい焼き上がりまで旧い線が残る＝消えない）。旧＝起動で 10m を読んでいた。LOW_MEM（モバイル）は従来どおり 50m だけ。
const ADMIN0_FINE_Z = 7;
let admin0Res: string | null = null;   // 搭載中の解像度 "50m" | "10m"
// 走っている読み込みを外から待てるようにする（旧＝読み込み中は素通りで return＝起動直後に呼ぶ口が空を掴んだ・
// world の地図ボタン 2026-09-23）。自動の梯子（updateGintSlot）は従来どおり戻りを無視して呼ぶだけ。
let admin0Job: Promise<void> | null = null;
const loadAdmin0 = (res = "50m"): Promise<void> => admin0Job || (res === admin0Res ? Promise.resolve()
	: (admin0Job = loadAdmin0Now(res).finally(() => { admin0Job = null; })));
async function loadAdmin0Now(res = "50m") {
	if (admin0Loading || res === admin0Res) return; admin0Loading = true;
	// bucket 未収録の間は zip フォールバック（S3→shpデコード）だが geopbf が URL キーで IDB キャッシュする＝初回のみ。
	const NAME = `ne_${res}_admin_0_countries`;
	console.log(`[admin0] loading Natural Earth ${res} admin_0_countries (bucket GeoPBF -> GintBUF)…`);
	let pbf = await geopbf(NAME).catch(e => { console.warn("[admin0] bucket load failed", e); return null; });
	if (!pbf?.unPackGint) {
		console.warn("[admin0] no geopbf in bucket -> falling back to raw zip (S3 -> shp decode)");
		pbf = await geopbf(`https://naturalearth.s3.amazonaws.com/${res}_cultural/${NAME}.zip`, { name: NAME }).catch(e => { console.error("[admin0] geopbf", e); return null; });
	}
	const g = pbf?.unPackGint;
	admin0Loading = false;
	if (!g) { console.error("[admin0] GintBUF decode failed", pbf); return; }
	admin0Pbf = pbf;   // 原本を identify 用に生存（国名 NAME_JA ホバー/クリック）＝層のダックはこの変数を都度引く
	admin0Res = res;
	admin0Gint = {   // maxZoom:9＝z≤9 で点火＝低ズームの世界図専用（worker が範囲外をカリング）
		arcBuffer: g.arcBuffer, arcMeta: g.arcMeta,
		polyStream: g.polyStream, lineStream: g.lineStream,
		pointBuffer: g.pointBuffer, point: g.point,
		maxZoom: ADMIN0_Z,
		fillMaxEdges: 0,   // fillOff 強制＝国ポリゴンはアウトライン専用（低ズームのベタ塗り切替に入れない。塗りはハイプソの領分）
	};
	if (admin0Layer) { admin0Layer.setData(admin0Duck()); console.log(`[admin0] upgraded to ${res}`); return; }
	// 着地＝独立層を生成（addGint が bake-ahead で焼く＝地図は止まらない）
	ensureAdmin0Layer(); syncAdmin0Vis();
	console.log(`[admin0] loaded ${res} as independent layer (z<9 = engine-gated)`);
}
dbgHost.__admin0 = (res?: string) => loadAdmin0(res);   // 手動リロード用
// ── 世界の線＝河川・海洋境界線（NE 10m）＝世界帯（z<WORLD_LINES_MAXZ）の独立層（本人 2026-09-23「河川・湖・海洋境界線はエンジンの世界層側で持つ」・湖は既に renderer の lakes スロット）──
// 出し方は equal（packages/equal/src/layers.ts の rivers/maritime）と同じ物差し：出すズーム＝NE の min_zoom（止まるたびに評価し直す）・
// 河川の太さ＝scalerank の 3 段・湖の中の中心線は描かない。bucket に無ければ NE S3 の生 zip（geopbf が shp を焼く＝初回だけ重い・IDB に残る）。
// LOW_MEM（モバイル）は読まない＝「動く・落ちない」が大前提の器に線を足さない。
let worldLinesState = 0;   // 0=未 1=読込中 2=搭載 3=見送り
const worldLineHandles: { h: GintLayerH; def: (typeof WORLD_LINES)[number] }[] = [];   // テーマ切替で塗り直す（色＝ortho-core worldstyle の正本・env.worldStyle）
const repaintWorldLines = () => { const T = env.worldStyle; for (const { h, def } of worldLineHandles) h.setPaint(def.paint(T), def.filter).catch(() => {}); };
const WORLD_LINES = [
	{ key: "rivers", name: "ne_10m_rivers_lake_centerlines", dir: "10m_physical", order: -9,
		paint: (T: WorldStyleTheme) => ({ "line-color": css(T.river), "line-width": ["step", ["to-number", ["coalesce", ["get", "scalerank"], ["get", "SCALERANK"], 8]], 0.6, 5, 0.45, 8, 0.3] }),   // CSS px（2026-09-26・旧 device px の値の半分＝同じ見た目）
		filter: ["all", ["!", ["in", "Lake Centerline", ["to-string", ["coalesce", ["get", "featurecla"], ["get", "FEATURECLA"], ""]]]],
			["<=", ["to-number", ["coalesce", ["get", "min_zoom"], ["get", "MIN_ZOOM"], 6]], ["zoom"]]] },
	{ key: "maritime", name: "ne_10m_admin_0_boundary_lines_maritime_indicator", dir: "10m_cultural", order: -9,
		paint: (T: WorldStyleTheme) => ({ "line-color": css(T.maritime), "line-width": 0.3 }),
		filter: ["<=", ["to-number", ["coalesce", ["get", "min_zoom"], ["get", "MIN_ZOOM"], 4]], ["zoom"]] },
];
async function loadWorldLines() {
	if (worldLinesState || LOW_MEM) { worldLinesState ||= 3; return; }
	worldLinesState = 1;
	// opts.worldLines＝false で読まない・["rivers"|"maritime"] でその種類だけ（自前の川を描く頁が二重に描かない・2026-10-01 /globe/physical）
	const want = env.worldLines ?? true;
	for (const def of WORLD_LINES) {
		if (want !== true && !(Array.isArray(want) && want.includes(def.key))) continue;
		let pbf = await geopbf(def.name).catch(() => null);
		if (!pbf?.unPackGint) pbf = await geopbf(`https://naturalearth.s3.amazonaws.com/${def.dir}/${def.name}.zip`, { name: def.name }).catch(e => { console.warn("[world-lines]", def.name, e); return null; });
		if (!pbf?.unPackGint) continue;
		const h = addGint(pbf, { order: def.order, interactive: false, minZoom: WORLD_LINES_MINZ, maxZoom: WORLD_LINES_MAXZ, fillMaxEdges: 0, _internal: true });
		if (!h) continue;
		h.setVisible(false);            // 絞る（min_zoom）まで出さない
		h.style({ fillColor: [0, 0, 0, 0] });
		await h.ready;
		await h.setPaint(def.paint(env.worldStyle), def.filter);
		worldLineHandles.push({ h, def });
		h.setVisible(true);
		console.log(`[world-lines] ${def.name}: ${pbf.length} features (z<${WORLD_LINES_MAXZ})`);
	}
	worldLinesState = 2;
}
dbgHost.__worldLines = () => worldLinesState;   // 検定窓
dbgHost.__a0 = () => ({ layer: !!admin0Layer, vis: admin0Vis, slot: gintSlot });   // 二層化の検定窓（slot は user 専用＝"admin0" は現れない）
dbgHost.__gintFix = "cullv2+skysolar 2026-09-02b";   // ビルド世代の目印（コンソールで __gintFix ＝ undefined なら古いコードが動いている）
// 遅延ロードの門番は updateGintSlot（z<9 で海岸線 未取得なら一度だけ取得）＝高ズーム固定の埋め込みは一生読まない
//（PLATEAUスイッチと同じ思想＝見えない機能のための通信をしない。既定の世界ビュー起動時に updateGintSlot が即発火＝体験は不変）。



return {
	// 動詞
	applyGintData, clearUserGint, addGint, queryAllGint, userAccept, standupGint, paintGint, sendGintPaint, fitZoomForBbox, gintFidFeatures, updateGintSlot,
	// 世界の国の形を用意して原本を返す（スポットライト／輪郭＝国を指す口が使う・2026-09-23）。既定＝**今載っている解像度**（無ければ 50m）＝
	// 指す口のために 10m を新たに読み込まない（旧＝既定 10m で、他国 hover のたびに 10m へ差し替わり毎フレームの gint が重くなって
	// 動的解像度が降段した・本人指摘 2026-09-23）。細密版へは updateGintSlot の梯子（z≥7）が従来どおり上げる
	ensureAdmin0: async (res: string = admin0Res || "50m") => { await loadAdmin0(res); return admin0Pbf; }, admin0DrawStyle,
	// 定数
	ADMIN0_Z, WORLD_TIP_MAXZ,
	// 状態のアクセサ（外が読む／書く。移設前の let と同じ意味）
	get interactive() { return gintInteractive; },
	get hover() { return gintHover; },
	get visible() { return gintVisible; }, set visible(v: boolean) { gintVisible = v; },
	get drapedOn() { return drapedOn; },
	get hoverTip() { return gintHoverTip; }, set hoverTip(fn: ((rows: string[] | null) => void) | null) { gintHoverTip = fn; },
	get lastHoverXY() { return lastHoverXY; }, set lastHoverXY(v: [number, number] | null) { lastHoverXY = v; },
	get extTipOwn() { return extTipOwn; }, set extTipOwn(v: boolean) { extTipOwn = v; },
	repaintWorldLines,   // テーマ切替（globe.js switchTheme）＝世界線の色を正本の新テーマで引き直す
	get clickHandler() { return gintClickHandler; }, set clickHandler(fn: GintClickFn | null) { gintClickHandler = fn; },
	get worldTipOn() { return worldTipOn; }, set worldTipOn(v: boolean) { worldTipOn = v; },
	get suppressAdmin0() { return suppressAdmin0; }, set suppressAdmin0(v: boolean) { suppressAdmin0 = v; },
	// 地球儀の内部層をまとめて伏せる／戻す（検査表示 #174）。国名 tip も伏せている間は出さない（呼び手の門が internalHidden を読む）
	get internalHidden() { return internalHidden; },
	setInternalHidden(v: boolean | null | undefined) { v = !!v; if (v === internalHidden) return; internalHidden = v; for (const h of extGint.values()) if (h._internal) h._sendVis(); requestDraw(); },
	get userGint() { return userGint; },
	get admin0Layer() { return admin0Layer; },
	get admin0Vis() { return admin0Vis; },
	get admin0Pbf() { return admin0Pbf; },
	// map.destroy の後片付け：bake worker を止め、焼いている最中の分は捨てる（2026-09-25・従来は残った）
	destroy() { for (const p of bakePending.values()) p.cancelled = true; bakePending.clear(); if (bakeWorker) bakeWorker.terminate(); bakeWorker = false; },
};
}
