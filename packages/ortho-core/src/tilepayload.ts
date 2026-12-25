// デコード済みタイル 1 枚 → 描画の荷（描画 op 列・図郭外の水域・ラベル・建物）。tile worker と main の既定経路（tilemanager）の共通の組み立て。
// 旧＝同じ手順（境界→drawlist→emptySea→labels→buildings→実バイト）が tileworker.js と tilemanager.js に 2 通り書かれていた。
// worker からも読む＝index.ts（pipeline＝worker 生成を含む）を引かない（tileworker のコメント参照）
import { buildTileDrawList, buildEmptySeaOps, hpxTileCtl, circleAsDots } from "./build.ts";
import { buildLabels, labelsBytes } from "./labels.ts";
import { buildBuildings } from "./buildings.ts";
import { tileBounds } from "./tile.ts";
import { opBuffers } from "./scene.ts";
import type { DrawList, Style } from "./build.ts";
import type { Label } from "./labels.ts";
import type { BuildingsGeom } from "./scene.ts";
import type { TileData } from "./tileformat.ts";
import type { TileXYZ } from "./tile.ts";
import { healpixGrid, hpxTileProj } from "./tilegrid.ts";
import type { HpxTile } from "./healpix.ts";
import { BODY_CIRC_M } from "./ellipsoid.ts";   // 天体の大きさ（地球は今までの値・月は 1737.4 km）
export { opBuffers };

/** タイル 1 枚の荷＝描画 op 列・注記・建物・実バイト */
export interface TilePayload { /** 取る・組む・焼くの時間（ms・EqualTiles の計器） */ t?: { fetch: number; build: number; bake?: number; net?: number; dec?: number; kb?: number }; origin: number[]; dl: DrawList; labels: Label[]; buildings: BuildingsGeom | null; z: number; bytes: number; /** EqualTiles：足しの束が読めず本体の層だけ＝流れが取り直す */ partial?: boolean }

/** 線の細分の長さ（m）：n>0 ならタイルの辺の 1/n と 700m の長い方・n が無ければ undefined（＝build の既定 700m） */
export function lineSubLenM(z: number, lat: number, n?: number): number | undefined {
	if (!n || !(n > 0)) return undefined;
	return Math.max(700, BODY_CIRC_M * Math.cos(lat * Math.PI / 180) / Math.pow(2, z) / n);
}

/** 組み立ての口：drape＝地形にドレープする（既定 true＝線を 700m ごとに細分）。false＝細分なし（vt perf plan §3.2・terrain の無い地図） */
/** lineSub＝線の細分をタイルの辺の 1/N より細かくしない（0＝従来どおり 700m 固定・`?linesubn=N`）。低ズームのタイルは 1 枚が数百 km＝700m 刻みは画面の 1px より細かい */
export interface PayloadOptions { drape?: boolean; bldMinZ?: number; lineSub?: number; /** 線の間引きの許容（タイル単位・0＝間引かない・`?linesimp=N`） */ fillCells?: number; lineSimp?: number }   // bldMinZ＝建物を立ち上げ始めるタイルの z（既定 14）
// layers＝decode の結果（{ __empty } を含む）・t＝{ z, x, y }。戻り＝{ origin, dl, labels, buildings, z, bytes }
export function buildTilePayload(layers: TileData, { z, x, y }: TileXYZ, style: Style, opts?: PayloadOptions): TilePayload {
	const [w, s, , n] = tileBounds(x, y, z);
	const origin = [w, n];
	const dl = buildTileDrawList({ layers, z, x, y, subLenM: opts?.drape === false ? Infinity : lineSubLenM(z, (s + n) / 2, opts?.lineSub), simpTol: opts?.lineSimp || 0 }, style, origin);
	// 図郭外（404/図郭縁の WA スライバ）＝標高ゲート付き全面水域を敷く（詳細は buildEmptySeaOps。style.emptySea 未設定なら不発）
	const seaOps = buildEmptySeaOps(layers, { z, x, y }, style, origin); if (seaOps) dl.ops.unshift(...seaOps);
	const { labels } = buildLabels({ layers, z, x, y }, style);
	const buildings = buildBuildings({ layers, z, x, y }, origin, style.schema, opts?.bldMinZ ?? 14);
	let bytes = 0; for (const b of opBuffers(dl.ops, buildings)) bytes += b.byteLength;   // geometry の実バイト（scene worker 側）＝main のメモリ予算/退避の基準
	bytes += labelsBytes(labels);   // ＋注記が main に占める量の概算（2026-10-21）＝予算は「タイル 1 枚が両側に残す量」で縛る
	return { origin, dl, labels, buildings, z, bytes };
}

/** HEALPix のタイル 1 枚の荷（docs/design/healpix.md §6）。layers＝hpxToTileFrame で MVT の枠（y 下向き）に合わせた解読済みのタイル。
 *  style は zoom＝Norder＋3（healpixGrid.styleZoom）で評価する。原点＝タイルの中心。図郭外の水域（emptySea）は敷かない（海は下地に任せる）。
 *  メルカトルの口（上の buildTilePayload）とは別の関数＝既存の経路はここを通らない */
export function buildHpxTilePayload(layers: TileData, t: HpxTile, style: Style, opts?: PayloadOptions): TilePayload {
	({ tile: { layers }, style } = circleAsDots({ layers, z: 0, x: 0, y: 0 }, style) as { tile: { layers: TileData }; style: Style });   // 円の層（鉄塔の点）＝長さ 0 の線の丸点（線と同じく地形に乗る・build.ts）
	const proj = hpxTileProj(t), origin = healpixGrid.origin(t), z = healpixGrid.styleZoom(t), n = opts?.lineSub;
	const subLenM = opts?.drape === false ? Infinity : n && n > 0 ? Math.max(700, proj.sideM / n) : undefined;   // 等積＝緯度に依らない
	const dl = buildTileDrawList({ layers, z, x: 0, y: 0, proj, subLenM, simpTol: opts?.lineSimp || 0, fillCells: opts?.fillCells || 0, local: true }, style, origin);   // 頂点はタイルの中の座標（GPU が経緯度へ・tilelocal.ts）
	const { labels } = buildLabels({ layers, z, x: 0, y: 0, proj }, style);
	const buildings = buildBuildings({ layers, z, x: 0, y: 0, proj, ctl: dl.ops.find(o => o.ctl)?.ctl ?? hpxTileCtl(proj, origin) }, origin, style.schema, opts?.bldMinZ ?? 14);   // 建物も同じ位置の格子（基図の op と共有）
	let bytes = 0; for (const b of opBuffers(dl.ops, buildings)) bytes += b.byteLength;
	bytes += labelsBytes(labels);
	return { origin, dl, labels, buildings, z, bytes };
}
