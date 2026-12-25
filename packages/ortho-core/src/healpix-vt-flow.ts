// HEALPix のベクタタイルの「出し入れの流れ」（docs/design/healpix.md §6 の 4 段目の後半・2026-11-28）。
// 視点 → 選ぶ（selectHpxLOD）→ 足りない分を取る（同時の本数を絞る・要らなくなった分は止める）→ 組む（buildHpxTilePayload）→ 持つ（古い順に捨てる）→ 結合（mergeTiles）→ onScene。
// 基図の選抜・管理（tilecover.ts・tilemanager.ts）には触らない別の流れ。DOM も worker も知らない（呼び手が update を呼び、onScene を受ける）。
//   出す集合の決め方（穴も重なりも作らない）：
//     ・欲しいタイルのうち、まだ届いていない物に重なる「前に出していたタイル」は、そのまま出し続ける（親 → 子・子 → 親のどちらの切り替えでも穴を作らない）
//     ・届いた欲しいタイルは、出し続けているタイルと重ならない物だけ出す（二重に描かない）。重なる物は、相手が要らなくなった時に入れ替わる
//   重なり＝番地で見る（粗い方の番号が、細かい方の祖先）。
// 組み立て：builder を渡せば外（globe＝core の tile worker）で。渡さなければ呼んだスレッドで 1 枚ずつ。
// 注記と建物（2026-11-29・?hpxvt=only）：buildings＝true で建物も結合する・注記は onScene の 3 つ目（出しているタイルの分を並べただけ＝同じ注記は同じ物＝送り側の差分が効く）。
import type { CameraPose } from "./camera.ts";
import { hpxId, nestToLonLat, hpxSortFromCenter, type HpxTile } from "./healpix.ts";
import { selectHpxLOD, hpxTileScreenPx, selCss, type SelectHpxOptions } from "./healpix-cover.ts";
import { cameraState, unproject } from "./camera.ts";
/** 2 点（[経度, 緯度]・度）の角距離（度） */
const arcDeg = (a: ArrayLike<number>, b: ArrayLike<number>): number => { const r = Math.PI / 180, s1 = Math.sin((b[1] - a[1]) * r / 2), s2 = Math.sin((b[0] - a[0]) * r / 2); return 2 * Math.asin(Math.min(1, Math.sqrt(s1 * s1 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * s2 * s2))) / r; };
import { hpxInDeep, hpxLevelOrder, hpxLevelFloor, type HpxVtSource, type HpxVtIndex } from "./healpix-vt-src.ts";
import type { TilePayload } from "./tilepayload.ts";
import { hpxTileBuilder, type HpxBuildKind } from "./hpxbuild.ts";
import { mergeTiles, type MergedScene, type DrawOp, type BuildingsGeom } from "./scene.ts";
import { HPX_OSM_TRIAL_STYLE } from "./healpix-vt-scene.ts";
import type { Style } from "./build.ts";
import type { Label } from "./labels.ts";
export { createHpxVtSource, combineHpxVtSources, HPX_OSM_DIR } from "./healpix-vt-src.ts";
export { createHpxParquetSource, isHpxParquetUrl } from "./healpix-pq-src.ts";
export { hpxSceneBuffers, hpxOsmTrialStyle, baseWaterColor } from "./healpix-vt-scene.ts";

export interface HpxVtFlowOptions {
	source: HpxVtSource;
	style?: Style;
	/** op の li に足す値（globe の利用者の層の帯） */
	li0?: number;
	/** 出す集合が変わるたびに呼ぶ。null＝何も出さない（遠すぎる・範囲の外） */
	onScene: (scene: MergedScene | null, info: HpxVtFlowInfo, labels: Label[]) => void;
	/** 建物も結合する（既定 false＝捨てる。style.schema.buildings が無ければどのみち作られない） */
	buildings?: boolean;
	/** 建物は最も細かい段にしか焼いていない＝その 1 段粗いタイルが画面上でこの割合（tilePx 比）以上に大きく映る時は、子（最も細かい段）を建物だけのために取り足す（既定 0.65・0＝しない）。60° の z15 の東京で Norder 11 の 17 枚のうち手前寄りの 7 枚＝子 28 枚（0.5 なら 12 枚＝子 48 枚・都心の子は 1 枚数百 KB）
	 *  傾けると画面の中央〜手前が 1 段粗く選ばれ、都心の建物が菱形に抜けた（2026-11-29 本番・本人がカードで「細かい段を取り足す」） */
	bldFillRatio?: number;
	/** この zoom より引いた視点では、最も細かい段を選ばず、建物の取り足しもしない（既定＝いつでも選ぶ）。
	 *  全球の焼きは最も細かい段（Norder 12）が 1 つ粗い段と建物だけ違う（道は Norder 11 で出そろう）＝引いた視点で Norder 12 を出すのは建物のためだけ。
	 *  割る物差し（tilePx 560）だと東京で z13.4・取り足しは z12.8 から建物が立ち、1 画面に Norder 12 が数十枚（都心は 1 枚数百 KB）＝M1 で重い（本人 2026-11-30「建物が建ち始める縮尺が早すぎない？」） */
	topMinZoom?: number;
	/** 段ごとの「この zoom から選ぶ」（鍵＝Norder）。視点がそれより引いている間は、その段と、それより細かい段を選ばない。
	 *  タイルの段は画面の広さ・解像度・傾きで決まる＝「細い道は z13.5 から」のような視点の zoom の決まりは段では表せない（Norder 11 は真上で z12.9・傾けると z12 台から選ばれる。本人 2026-11-30「細かい道は Z=13.5〜14 ぐらいから」） */
	orderMinZoom?: Record<number, number>;
	/** 建物を出す範囲：注視点からの地面の距離が「画面の半分の対角（真上から見た時に隅まで届く距離）× この値」を越えるタイルは、最も細かい段を選ばず、建物の取り足しもしない（既定＝限らない）。
	 *  傾けると奥へ数 km 先まで最も細かい段（＝建物）が選ばれ、東京の 55° で建物つきのタイルが 46 枚・GPU に約 1 GB（#1262 の後の実測）。奥の建物は画面では数 px の薄い帯＝道と塗りは 1 つ粗い段で同じ絵 */
	bldRange?: number;
	/** 建物を出す範囲の下限（最も細かい段のタイルの 1 辺の何倍か・既定 0）。寄った視点（z16〜）では画面の物差しが小さく、範囲がタイル 1〜2 枚分の小さな円になった（本人 2026-12-03「倍率が大きい場合は広くしてほしい」）。
	 *  タイルの枚数で縛る＝寄っても建物つきのタイルは (2×この値+1)² 枚を越えない（z14.8 の真上で 27〜30 枚・傾けて範囲 1.0 で 14 枚） */
	bldRangeMin?: number;
	/** 下限（bldRangeMin）の頭打ち：画面の物差しの範囲のこの倍まで（既定＝頭打ちなし）。下限はタイルの枚数で決まる＝z16 と z20 で同じ半径約 3 km（M5 で 2 枚分）＝z18〜20 では画面の何倍も先まで建物を立てていた（Kenji 2026-12-05「高ズーム領域の建物表示がどうも重たい」）。
	 *  2 なら z16 は今のまま（下限が画面の範囲の 2 倍に届かない）・それより寄るほど下限が画面に合わせて縮む */
	bldRangeMinCap?: number;
	/** 道は「傾き 0 で同じ注視点・同じ z の画面に入る範囲」だけ描く（2026-12-18 Kenji「チルト０で見える道以外、道は書かない」・既定 false）。
	 *  その範囲（注視点から真上の画面の隅までの地面の距離）より遠いタイルは roads 層（source-layer "roads"）の線・塗り・注記を結合から外し、
	 *  建物の円（bldRange）の外でもあれば最も細かい段まで割らない（1 段粗い段で止める）＝奥の道を取らない・組まない・描かない */
	roadsInView?: boolean;
	/** 低い建物（高さ TALL_BUILDING_M 未満）も描く範囲＝建物の円（bldRange）のこの割合（既定 0＝道を描く範囲 roadsInView と同じ＝前の動き）。
	 *  道を描かない奥のタイルは高い建物だけにする（2026-12-18）が、その境を道の範囲と分ける（2026-12-20 Kenji「スペックの高いマシンではもう少し奥のビルの表示を増やしたい」
	 *  「道等を削っている分建物に回したい」）。縁は描き手が円で沈める（info().bldHouse）＝タイルの菱形を見せない */
	bldHouse?: number;
	/** roadsInView の範囲の倍率（既定 1.5・2026-12-18 Kenji「せめて１.５倍まで」） */
	roadsInViewScale?: number;
	/** 同時に取る本数（既定 16・globe は 32＝?hpxconc。束の Range は no-store で引く＝HTTP/2・3 の 1 接続に同時に乗る。本番の実測で 16 本は 1 本分とほぼ同じ時間） */
	concurrency?: number;
	/** 持っておく組み立て済みタイルの上限（出している分は数えずに残す） */
	cacheMax?: number;
	/** 持っておく組み立て済みタイルの上限（MB・幾何の実バイト。出している分は数えずに残す。既定 96）。
	 *  枚数だけで縛ると、都心の Norder 12（1 枚で数 MB）を 256 枚＋建物の取り足し 256 枚まで main に持ち続けた＝パンするほどメモリが膨らむ（本人 2026-11-30「メモリーの食い過ぎ」） */
	cacheMB?: number;
	/** 欲しいタイルの下にも、届く前から下敷きを敷く（既定 true） */
	floor?: boolean;
	/** 段飛ばしの束で一段粗くする閾（画面上の px・既定は束の目録の levels.farPx か 1200）。比べる時の差し替え口（?hpxfar=） */
	farPx?: number;
	/** 段飛ばしの相対の閾（selectHpxLOD の farRel・?hpxrel=） */
	farRel?: number;
	/** 段の中身の z の範囲で割る（既定＝入・?hpxcz=0 で切って farPx に戻す・2026-12-16 Kenji 承認）。zShift＝その z をずらす（正＝少し粗く・低スペック機は +0.5） */
	contentZoom?: boolean; zShift?: number;
	/** 段を選ぶ画面の上限（CSS px・長い辺・既定 2048・?hpxmax=） */
	maxScreenPx?: number;
	/** 結合の間隔（ms）。届くたびに結合し直さない */
	mergeWait?: number;
	/** この段より粗い視点（zoom − 3 の四捨五入が目録の minOrder − coarseSlack 未満）では何も出さない */
	coarseSlack?: number;
	/** selectHpxLOD へそのまま渡す（tilePx・grid・maxTiles） */
	select?: Pick<SelectHpxOptions, "tilePx" | "grid" | "maxTiles" | "stickyRatio" | "near">;
	/** 粗い段にしか無い層（全球の焼きの陸 earth＝Norder 9 まで）を、それより細かいタイルの下に敷く。
	 *  出しているタイルの段が maxOrder より細かい時、その maxOrder の祖先を取り、layers の層だけを組んで一緒に結合する（切り抜かない＝祖先 1 枚ぶん丸ごと・重なりは作らない） */
	underlay?: HpxUnderlay | HpxUnderlay[];
	/** この zoom より引いた視点では何も出さない（アプリが低倍率を別の絵＝標準の地球に任せる時） */
	minZoom?: number;
	/** 失敗の記録（既定は黙る） */
	onError?: (e: unknown, t: HpxTile) => void;
	/** 取得に失敗したタイルを取り直すまでの待ち（ms・回ごと）。使い切ったら最後の値で取り直し続ける（欲しい間だけ＝画面を外れたタイルは取り直さない）。既定 [2000, 6000, 20000, 60000] */
	retryMs?: number[];
	/** 幾何の預け先（globe＝core の scene worker）。渡すと、組んだタイルの幾何はここへ 1 回だけ渡して手元からは捨て、結合もここに頼む＝onScene の scene は常に null（注記だけ届く）。
	 *  旧＝タイルが 1 枚届くたびに、出している全タイルを main で 1 本に結合し直して描き手へ丸ごと送り直した＝傾けた東京（46 枚）で CPU を 4 倍絞ると 10 秒のうち 3.9 秒が結合・
	 *  幾何は main の持ち分＋結合の写し＋GPU の 3 重（本人 2026-11-30「panning でさえ遅い」「メモリーの食い過ぎ」） */
	sink?: HpxVtSink;
	/** タイルの「取る→解く→組む」を外（globe＝core の tile worker）に任せる。sink と組で使う：組み役が幾何を key の名で預け先に置き、ここへは原点・注記・バイト数だけ返す（空のタイルは null）。
	 *  旧＝main で 1 枚ずつ組んだ＝傾けた東京のパンで CPU を 4 倍絞ると 10 秒のうち約 3 秒が MVT の読み取りと建物の押し出し（#1262 の後の実測） */
	builder?: (job: { order: number; npix: number; kind: HpxBuildKind; s: number; key: string }, signal: AbortSignal) => Promise<{ origin: number[]; labels: Label[]; bytes: number; hasB: boolean; partial?: boolean } | null>;
}
/** 幾何の預け先。key は "0/…/0"（core の結合が z/x/y として読む＝z 0 は「覆われない」）。put の配列は渡した後は使えない（transfer） */
export interface HpxVtSink {
	put(key: string, ops: DrawOp[], buildings: BuildingsGeom | null): void;
	evict(keys: string[]): void;
	merge(order: { key: string; origin: number[]; bld?: "no" | "only"; skip?: number[]; tall?: boolean }[], origin: number[]): void;
}
/** 下敷き：layers を maxOrder の段までしか持たない（陸 earth＝9・緑 landuse＝10）。複数を並べてよい（最大 8） */
export interface HpxUnderlay { layers: string[]; maxOrder: number }
export interface HpxVtFlowInfo { shown: number; wanted: number; pending: number; orders: number[]; /** 建物を出す範囲（結合の原点から の角距離・度）。bldRange が無い・効いていない時は 0。描き手はこの円で建物を消せる（タイルの菱形の縁を隠す） */ bldRange: number; /** 低い建物も描く範囲（度・0＝限らない）。この円に掛かるタイルは建物を全部持つ＝描き手はこの円で低い建物を沈める */ bldHouse: number }
export interface HpxVtFlow {
	/** 視点が変わったら呼ぶ（間引きは呼び手） */
	/** lift＝地形のリフト球（selectHpxLOD の groundR・farR） */
	update(cam: CameraPose, W: number, H: number, lift?: { groundR?: number; farR?: number }): void;
	/** 行き先を先に読む（着いた時に控えから出す）。null で止める。flight＝飛行（flyTo・easeTo の行き先）＝飛んでいる間は
	 *  途中の視点のタイルを新しく出さない（今出ている物と行き先だけ）。引きずりの先読み（速さから予測した視点）は false */
	prefetch(cam: CameraPose | null, W?: number, H?: number, lift?: { groundR?: number; farR?: number }, flight?: boolean): void;
	stats(): HpxVtFlowInfo & { /** 計器：欲しい面積のうち基図が空いている割合 */ blank: number; /** 計器：届いたが下敷き待ちの欲しいタイル */ waitUnder: number; /** 計器：取っている下敷き */ uFetching: number; bldFill: number; cached: number; /** 持っている組み立て済みタイルの幾何（MB・下敷きと建物の取り足しも） */ cachedMB: number; fetching: number; fetched: number; aborted: number; merges: number; tiles: HpxTile[] };
	destroy(): void;
}

/** a と b が重なるか（同じか、片方がもう片方の祖先） */
export function hpxOverlap(a: HpxTile, b: HpxTile): boolean {
	const [c, f] = a.order <= b.order ? [a, b] : [b, a];
	return Math.floor(f.npix / 4 ** (f.order - c.order)) === c.npix;
}

interface Entry { t: HpxTile; p: TilePayload | null; /** 取得の失敗で空にしてある（本当に空のタイルではない）＝少し後に取り直す */ failed?: boolean; /** 建物を持つ（sink へ預けた後も分かるように） */ hasB?: boolean; /** sink へ預けた鍵 */ key?: string }   // p＝null は「空のタイル」（取りに行った結果、無かった）

export function createHpxVtFlow({ floor = true, farPx: farPxOpt, farRel = 0, contentZoom = true, zShift = 0, maxScreenPx = 2048, source, style = HPX_OSM_TRIAL_STYLE, li0 = 0, onScene, buildings = false, bldFillRatio = 0.65, topMinZoom = -Infinity, orderMinZoom, bldRange = Infinity, bldRangeMin = 0, bldRangeMinCap = Infinity, bldHouse = 0, roadsInView = false, roadsInViewScale = 1.5, underlay, minZoom = -Infinity, concurrency = 16, cacheMax = 256, cacheMB = 96, mergeWait = 120, coarseSlack = 1, select = {}, onError = () => {}, retryMs = [2000, 6000, 20000, 60000], sink, builder }: HpxVtFlowOptions): HpxVtFlow {
	let index: HpxVtIndex | null = null, faces: Set<number> | null = null, dead = false;
	let pose: { cam: CameraPose; W: number; H: number; lift?: { groundR?: number; farR?: number } } | null = null;
	let want: HpxTile[] = [], shown: HpxTile[] = [], sticky = new Set<number>(), center: [number, number] = [0, 0];
	const cache = new Map<number, Entry>();                 // hpxId → 組み立て済み（挿入順＝古い順）
	const bcache = new Map<number, Entry>();                // 建物だけの子（取り足し）＝線・塗り・注記は組まない（同じ番地でも cache とは別に持つ）
	/** 今の zoom で選んでよい最も細かい段（topMinZoom・orderMinZoom） */
	/** そのタイルの場所の最も細かい段（2026-12-05・日本だけ Norder 13）：目録の deep の範囲の中は deep.maxOrder・外は maxOrder */
	const topAt = (t: HpxTile): number => { const d = index!.deep; return d && t.order >= d.coverOrder && hpxInDeep(d, t.order, t.npix) ? d.maxOrder : index!.maxOrder; };
	const capOrder = (zoom: number, top = index!.maxOrder): number => {
		let m = zoom < topMinZoom ? Math.max(index!.minOrder, top - 1) : top;
		if (orderMinZoom) for (let o = index!.minOrder + 1; o <= m; o++) if (orderMinZoom[o] != null && zoom < orderMinZoom[o]) { m = o - 1; break; }
		return m;
	};
	// 取得の失敗は「空のタイル」と分ける：その場は失敗の印を付けて持ち（同じ視点で取り直し続けない）、retryMs の待ちの後に捨てて取り直す。
	// 2026-11-30：配信が一時止まった間に開いた頁で、失敗したタイルが静止しても穴のまま残った（読み直すまで戻らなかった）
	// 2026-12-04：取り直しを 3 回で諦めると、その後は捨てられるまで穴のままだった（失敗の回数は頁の間ずっと残る＝一度諦めたタイルは、後で同じ所へ戻っても 1 回の失敗で穴に固まった）。
	//   今は諦めない＝回ごとの待ちを使い切ったら最後の待ちで取り直し続ける（欲しい間だけ＝待ちの後に欲しくなければ捨てるだけ）。
	//   失敗したタイルは「届いた」に数えない（ready でない）＝前に出していたタイル（粗い段・細かい段）を出し続け、下敷きも敷く＝穴の代わりに前の絵と陸の色
	const failN = new Map<string, number>(), retryT = new Set<ReturnType<typeof setTimeout>>();
	const retryWait = (n: number): number => retryMs[Math.min(n, retryMs.length - 1)];
	function failedLoad(store: Map<number, Entry>, id: number, t: HpxTile, tag: string): void {
		store.set(id, { t, p: null, failed: true });
		if (!retryMs.length) return;
		const k = tag + id, n = failN.get(k) ?? 0;
		failN.set(k, n + 1);
		const tm = setTimeout(() => { retryT.delete(tm); if (dead) return; if (store.get(id)?.failed) { store.delete(id); pump(); settle(); } }, retryWait(n));
		retryT.add(tm);
	}
	// 足しの束（緑・地名）だけ読めなかったタイル：本体の層はそのまま出し続け、同じ待ちの後に取り直して差し替える（穴にしない）
	const redo = new Set<string>();
	function partialLoad(store: Map<number, Entry>, id: number, tag: string): void {
		if (!retryMs.length) return;
		const k = tag + id, n = failN.get(k) ?? 0;
		failN.set(k, n + 1);
		const tm = setTimeout(() => { retryT.delete(tm); if (dead) return; if (store.get(id)?.p) { redo.add(k); pump(); } }, retryWait(n));
		retryT.add(tm);
	}
	/** 取得の後始末：届いた（r）か、失敗した（r＝null）か */
	function landed(store: Map<number, Entry>, id: number, t: HpxTile, tag: HpxBuildKind, r: { p: TilePayload | null; hasB: boolean; key?: string; partial?: boolean } | null): void {
		if (r) { if (store.get(id)?.p) lastKey = "";   /* 差し替え＝同じ並びでも結合し直す */ stash(store, id, t, r, tag); if (r.partial) partialLoad(store, id, tag); else failN.delete(tag + id); }
		else if (store.get(id)?.p) partialLoad(store, id, tag);   // 取り直しの失敗：出している分は残す
		else failedLoad(store, id, t, tag);
	}
	let far: (t: HpxTile) => boolean = () => false;        // 建物を出す範囲（bldRange）の外か
	let rangeDeg = 0;                                       // その範囲（度・0＝限らない）
	let roadFar: (t: HpxTile) => boolean = () => false;    // 道を描かない遠さか（roadsInView）
	let tallFar: (t: HpxTile) => boolean = () => false;    // 高い建物だけにする遠さか（bldHouse・既定は roadFar と同じ）
	let houseDeg = 0;                                       // 低い建物も描く範囲（度・0＝限らない）
	// 奥（roadsInView）で外す層：道と、川の線（水の線＝source-layer water の line）。地面の塗り（陸・土地利用・水面）は残す（2026-12-18 Kenji「川はいらない。だけどグランドカバーは必要」）
	const roadLi = style.layers.flatMap((L, i) => { const sl = (L as { "source-layer"?: string })["source-layer"]; return sl === "roads" || sl === "roads2d" || (sl === "water" && L.type === "line") ? [i + li0] : []; });
	let extra: HpxTile[] = [];                              // 取り足す建物だけの子（最も細かい段）
	const inflight = new Map<number, AbortController>();
	// 飛行の行き先のタイル（2026-12-11・Cesium は飛んでいる間に行き先を読み終える）：今の欲しい分の後に、空いた枠で読んで控えに入れる。止めない・捨てない
	let ahead: HpxTile[] = [], aheadIds = new Set<number>();
	// 飛んでいる間（行き先が決まった飛行）＝途中の視点のタイルは出さない（2026-12-17・公開の頁の実測：基図の要求の 23〜26% を出した後に取り消していて、
	//   ほぼ全部が飛行の途中・中央 0.1〜0.18 秒で視野から外れた物。大きく飛ぶ停止に集中＝途中の段・通り過ぎる所）。着いた時の分は行き先の先読み（ahead）が取る
	let flying = false;
	let bshown: HpxTile[] = [];
	// 下敷き（underlay）：祖先 → 組み立て済み。普通のタイルとは中身が違う（層を絞ってある）＝別に持つ。鍵＝hpxId×8＋下敷きの番号
	const specs = underlay ? ([] as HpxUnderlay[]).concat(underlay).slice(0, 8) : [];
	const ucache = new Map<number, Entry>(), uinflight = new Map<number, AbortController>();
	interface UT { t: HpxTile; s: number }
	const uid = (u: UT): number => hpxId(u.t.order, u.t.npix) * 8 + u.s;
	const keyOf = (kind: HpxBuildKind, id: number, t: HpxTile): string => `0/${kind}${kind === "u" ? id : hpxId(t.order, t.npix)}/0`;
	const local = hpxTileBuilder(source, style, li0, specs.map(u => u.layers));
	/** 1 枚を用意する：builder があれば外で組む（幾何は key の名でもう預け先にある）・無ければここで組む */
	const load = (t: HpxTile, kind: HpxBuildKind, s: number, id: number, signal: AbortSignal): Promise<{ p: TilePayload | null; hasB: boolean; key?: string; partial?: boolean }> => {
		if (!(sink && builder)) return local(t.order, t.npix, kind, s, signal).then(p => ({ p, hasB: !!p?.buildings, partial: !!p?.partial }));
		const key = keyOf(kind, id, t);
		return builder({ order: t.order, npix: t.npix, kind, s, key }, signal).then(r => r ? { p: { origin: r.origin, dl: { ops: [] }, labels: r.labels, buildings: null, z: t.order + 3, bytes: r.bytes }, hasB: r.hasB, key, partial: !!r.partial } : { p: null, hasB: false });
	};
	/** 用意できたタイルを持つ：sink があれば幾何を預けて手元は空にする（原点・注記・バイト数は残す）。r.key＝もう預けてある */
	const stash = (store: Map<number, Entry>, id: number, t: HpxTile, r: { p: TilePayload | null; hasB: boolean; key?: string }, kind: HpxBuildKind): void => {
		const p = r.p, e: Entry = { t, p, hasB: r.hasB };
		if (r.key) e.key = r.key;
		else {
			drop(store, id);   // 同じ鍵の古い分を先に手放す（預け先は届いた順に読む）
			if (sink && p) {
				e.key = keyOf(kind, id, t);
				sink.put(e.key, p.dl.ops, kind !== "u" && buildings ? p.buildings : null);
				p.dl = { ...p.dl, ops: [] }; p.buildings = null;
			}
		}
		store.set(id, e);
	};
	const drop = (store: Map<number, Entry>, id: number): void => { const e = store.get(id); if (e?.key) sink!.evict([e.key]); store.delete(id); };
	let under: UT[] = [];
	const underMo = (sp: HpxUnderlay): number => index ? hpxLevelFloor(index.levels, index.minOrder, sp.maxOrder) : sp.maxOrder;   // 段飛ばしの束＝下敷きの段も束に在る段へ
	/** 下敷きが一度でも届いた（中身あり・失敗とも）鍵＝取り直し中の失敗で上のタイルを止め続けない */
	const uLanded = new Set<number>();
	/** t の下に敷く下敷きが全部届いたか。届く前に t を出すと、陸の色が無い所に道だけが海の色の上に出る（2026-12-13 Kenji：上海の浦東・浦西が水域に見えた） */
	const underReady = (t: HpxTile): boolean => specs.every((sp, s) => { const mo = underMo(sp); return t.order <= mo || uLanded.has(uid({ t: { order: mo, npix: Math.floor(t.npix / 4 ** (t.order - mo)) }, s })); });
	const underOf = (ts: HpxTile[]): UT[] => {
		const m = new Map<number, UT>();
		specs.forEach((sp, s) => { const mo = underMo(sp); for (const t of ts) if (t.order > mo) { const u = { t: { order: mo, npix: Math.floor(t.npix / 4 ** (t.order - mo)) }, s }; m.set(uid(u), u); } });   // 段飛ばしの束＝下敷きの段も束に在る段へ
		return [...m.values()];
	};
	let mergeT: ReturnType<typeof setTimeout> | 0 = 0, lastKey = "", fetched = 0, aborted = 0, merges = 0, hadScene = false;

	source.index().then(i => { index = i; faces = new Set(i.faces.map(f => f.face)); if (pose) update(pose.cam, pose.W, pose.H, pose.lift); }, e => onError(e, { order: -1, npix: -1 }));

	const touch = (id: number): Entry | undefined => { const e = cache.get(id); if (e) { cache.delete(id); cache.set(id, e); } return e; };
	const ready = (t: HpxTile): boolean => { const e = cache.get(hpxId(t.order, t.npix)); return !!e && !e.failed; };   // 失敗の印は届いていない（取り直し待ち）
	const failedWant = (): HpxTile[] => want.filter(t => cache.get(hpxId(t.order, t.npix))?.failed);
	/** 下敷きを敷く所＝出しているタイル＋失敗して取り直し待ちの欲しいタイル（中身の代わりに陸の色だけでも出す） */
	/** 敷く下敷き：出しているタイルの下と、欲しいタイル（まだ届いていない所も）の下。届く前の細かいタイルの所が海の色の空白でなく陸の色になる（2026-12-15 Kenji「下地をタイルの色に近く」・?hpxfloor=0 で前の動き） */
	const underCover = (): UT[] => underOf(floor ? [...shown, ...want] : [...shown, ...failedWant()]);

	/** 見える範囲のタイルを選ぶ（今の視点・飛行の行き先の両方に使う）。state は変えない */
	// 建物を出す円の半径（度）：物差し＝画面の右端の中点が落ちる地面までの距離（傾けても縮まない向き）× 対角/幅 × bldRange。
	//   下限＝最も細かい段の 1 辺 × bldRangeMin（寄った視点で広げる）・ただし画面の範囲の bldRangeMinCap 倍まで
	function bldRangeDeg(cam: CameraPose, W: number, H: number, c: [number, number], maxOrder: number): number {
		const st = cameraState(cam, W, H), e = unproject(st, W, H / 2), r0 = e ? arcDeg(c, e) : Infinity, rs = bldRange * r0 * Math.hypot(W, H) / W, rMin = bldRangeMin * 58.6 / 2 ** maxOrder;
		return Math.max(rs, Math.min(rMin, bldRangeMinCap * rs));
	}
	function choose(cam: CameraPose, W: number, H: number, lift: { groundR?: number; farR?: number }, stk: Set<number>): { want: HpxTile[]; split: Set<number>; far: (t: HpxTile) => boolean; rangeDeg: number; center: [number, number]; roadFar: (t: HpxTile) => boolean; tallFar: (t: HpxTile) => boolean; houseDeg: number } {
		let want: HpxTile[] = [], sticky = stk, far: (t: HpxTile) => boolean = () => false, rangeDeg = 0, center: [number, number], roadFar: (t: HpxTile) => boolean = () => false, tallFar: (t: HpxTile) => boolean = () => false, houseDeg = 0;
		if (!index || !faces) return { want, split: sticky, far, rangeDeg, center: [cam.center[0], cam.center[1]], roadFar, tallFar, houseDeg };
		// 最も細かい段はタイルごと（2026-12-05・日本だけ Norder 13）：目録の deep の範囲の中は deep.maxOrder・外は maxOrder
		const deep = index.deep ?? null, top0 = index.maxOrder;
		center = [cam.center[0], cam.center[1]];
		const lv = index.levels, lvTop = lv ? hpxLevelOrder(lv, index.minOrder, index.maxOrder, cam.zoom) : 0;
		// 選ぶ段の下限：minZoom（地図の出る門）の z で使う段より粗い段は選ばない（2026-12-25：基図の束に引いた地球用の N0・N2 を足した＝束の minOrder が 4→0。
		//   門より引いた所は世界帯が描くので、門の内側で「遠くは一段粗く」が N2 まで落ちない＝足す前と同じ段を選ぶ）
		const lvFloor = lv && Number.isFinite(minZoom) ? Math.max(index.minOrder, hpxLevelOrder(lv, index.minOrder, index.maxOrder, minZoom)) : index.minOrder;
		if (cam.zoom < minZoom || (lv ? lvTop < 0 : Math.round(cam.zoom - 3) < index.minOrder - coarseSlack)) want = [];   // 遠すぎる＝出さない（地球全体を最小の段で埋めに行かない）
		else if (lv) {   // 段飛ばしの束：段は z だけで決める（整数の z で切替え）・遠景は step 段粗く
			const split = new Set<number>();
			// 道を描く範囲（roadsInView）：傾き 0 の同じ視点の画面の隅が落ちる地面までの角距離。それより遠いタイルは道を外し、建物の円の外でもあれば最も細かい段まで割らない
			let capAt: ((o: number, n: number) => number) | null = null;
			if (roadsInView && (cam.pitch ?? 0) > 1e-3 && roadLi.length) {
				const st0 = cameraState({ ...cam, pitch: 0 }, W, H), q = unproject(st0, 0, 0), foot = q ? roadsInViewScale * arcDeg(center, q) : Infinity;   // その 1.5 倍まで（Kenji「せめて１.５倍まで」）
				if (foot < Infinity) {
					const gap = (o: number, n: number) => arcDeg(center, nestToLonLat(o, n) as number[]) - 41.5 / 2 ** o;   // タイルの一番近い所までの角距離（中心 − 半分の対角）
					const keep = Math.max(foot, buildings && bldRange < Infinity && cam.zoom >= topMinZoom ? bldRangeDeg(cam, W, H, center, index.maxOrder) : 0), coarse = Math.max(lvFloor, lvTop - lv.step);
					roadFar = t => gap(t.order, t.npix) > foot;
					// 低い建物を描く範囲：道の範囲と建物の円の bldHouse 倍の広い方（円は傾けても縮まない物差し）
					const bR = buildings && bldRange < Infinity && cam.zoom >= topMinZoom ? bldRangeDeg(cam, W, H, center, index.maxOrder) : 0;
					houseDeg = Math.max(foot, bldHouse * bR);
					tallFar = t => gap(t.order, t.npix) > houseDeg;
					capAt = (o, n) => o >= coarse && gap(o, n) > keep ? coarse : lvTop;
				}
			}
			want = selectHpxLOD(cam, W, H, { ...select, ...(capAt ? { maxOrderAt: capAt } : {}), minOrder: lvFloor, maxOrder: lvTop, stride: lv.step, farPx: farPxOpt ?? lv.farPx ?? 1200, farRel, contentMaxZoom: contentZoom ? (o: number) => o + lv.zoomOffset + lv.step - 1e-6 + zShift : null, maxScreenPx, zOrder: (z: number) => Math.max(lvFloor, hpxLevelOrder(lv, index!.minOrder, index!.maxOrder, z)), sticky, splitOut: split, groundR: lift.groundR ?? 1, farR: lift.farR ?? lift.groundR ?? 1 })
				.filter(t => faces!.has(Math.floor(t.npix / 4 ** t.order)));
			// 段飛ばしでは最も細かい段（建物入り）が topMinZoom より手前の z でも選ばれる（N12＝z13〜15）＝段を下げず、建物だけ描かない（2026-12-10：z14 で建物が立っていた）
			sticky = split; far = cam.zoom < topMinZoom ? () => true : () => false; rangeDeg = 0;
			// 建物を出す円（bldRange）を段飛ばしの束にも（2026-12-16 Kenji「M1 でビルの表示が遅い」）：#1441 でこの枝を足した時に円を通さず、
			//   見えている N12 全部の建物を取っていた（東京 z18・75° で 47 枚・z19・75° で 61 枚＝円の中は 11 枚・6 枚）。段は粗くしない（建物だけ外す）
			if (bldRange < Infinity && cam.zoom >= topMinZoom) {
				const range = bldRangeDeg(cam, W, H, center, index.maxOrder);
				if (range < Infinity) { rangeDeg = range; far = (t: HpxTile) => arcDeg(center, nestToLonLat(t.order, t.npix) as number[]) - 41.5 / 2 ** t.order > range; }
			}
		} else {
			const split = new Set<number>();
			want = selectHpxLOD(cam, W, H, { ...select, minOrder: index.minOrder, maxOrder: capOrder(cam.zoom, deep ? Math.max(top0, deep.maxOrder) : top0), ...(deep ? { maxOrderAt: (o: number, n: number) => o < deep.coverOrder ? capOrder(cam.zoom, Math.max(top0, deep.maxOrder)) : capOrder(cam.zoom, hpxInDeep(deep, o, n) ? deep.maxOrder : top0) } : {}), sticky, splitOut: split, groundR: lift.groundR ?? 1, farR: lift.farR ?? lift.groundR ?? 1 })
				.filter(t => faces!.has(Math.floor(t.npix / 4 ** t.order)));   // 束の無い面は取りに行かない
			sticky = split;
			far = () => false; rangeDeg = 0;
			if (bldRange < Infinity && want.some(t => t.order === topAt(t)) && index.maxOrder > index.minOrder) {
				// 物差し＝画面の右端の中点が落ちる地面までの距離（傾けても縮まない向き）× 対角/幅
				const st = cameraState(cam, W, H), e = unproject(st, W, H / 2), r0 = e ? arcDeg(center, e) : Infinity, rs = bldRange * r0 * Math.hypot(W, H) / W, rMin = bldRangeMin * 58.6 / 2 ** index.maxOrder, range = bldRangeDeg(cam, W, H, center, index.maxOrder), rangeT = Math.max(rs, rMin);
				if (range < Infinity) {
					rangeDeg = range;
					const farAt = (r: number) => (t: HpxTile) => arcDeg(center, nestToLonLat(t.order, t.npix) as number[]) - 41.5 / 2 ** t.order > r;   // タイルの中心までの角距離 − 半分の対角（1 辺 ≈ 58.6°/2^order）
					// 建物を出さない遠さ（range＝頭打ちあり）と、最も細かい段を親へ粗くする遠さ（rangeT＝頭打ちなし）を分ける（2026-12-05 Kenji「ズームで急に遠景が変わります」）：
					//   #1333 の頭打ちで z18〜20 の range が画面の 2 倍まで縮み、奥の道・地名のタイルまで 1 段粗い親へ替わった＝寄った瞬間に遠景の道が粗くなった
					far = farAt(range); const farT = farAt(rangeT);
					// 最も細かい段のうち、選ばれた兄弟が全部遠い親は、親 1 枚に置き換える（重なりは作らない＝近い子が 1 枚でもあれば子のまま）
					const near = new Set<number>();   // 鍵＝親の hpxId（段が場所で違う＝日本は 13・外は 12）
					for (const t of want) if (t.order === topAt(t) && !farT(t)) near.add(hpxId(t.order - 1, t.npix >> 2));
					const done = new Set<number>(), out: HpxTile[] = [];
					for (const t of want) {
						const pid = hpxId(t.order - 1, t.npix >> 2);
						if (t.order !== topAt(t) || near.has(pid)) { out.push(t); continue; }
						if (!done.has(pid)) { done.add(pid); out.push({ order: t.order - 1, npix: t.npix >> 2 }); }
					}
					want = out;
					const far0 = far; far = t => done.has(hpxId(t.order, t.npix)) || far0(t);   // 置き換えた親には建物を取り足さない
				}
			}
			// 取る順＝手前から：細かい段（近い所ほど細かく選ばれる）が先・同じ段は画面に大きく映る方が先。
			// 選んだ順（木を降りた順）のままだと、傾けた時に奥のタイルが先に届いて手前が最後に出た（本人 2026-11-30「遠くを先に描いているように見える」）
			// 取る順＝地図の中心に近い順（2026-12-10 Kenji「中心からだと綺麗」「上げる順番が最重要」・手前も中心の下にある＝奥は後になる）
			hpxSortFromCenter(want, center);
		}
		return { want, split: sticky, far, rangeDeg, center: center!, roadFar, tallFar, houseDeg };
	}

	function update(cam: CameraPose, W: number, H: number, lift: { groundR?: number; farR?: number } = {}): void {
		if (dead) return;
		pose = { cam, W, H, lift };
		if (!index || !faces) return;
		const c = choose(cam, W, H, lift, sticky);
		want = c.want; sticky = c.split; far = c.far; rangeDeg = c.rangeDeg; center = c.center; roadFar = c.roadFar; tallFar = c.tallFar; houseDeg = c.houseDeg;
		// 建物の取り足し：最も細かい段の 1 つ粗い段で、画面に大きく映るタイルの子
		extra = [];
		if (buildings && bldFillRatio > 0 && cam.zoom >= topMinZoom && style.schema?.buildings && want.length) {
			const st = cameraState(cam, W, H), px = (select.tilePx ?? 560) * bldFillRatio * (selCss.on ? cam.dpr || 1 : 1);
			// 段飛ばしの束：普通のタイルは建物の層を読まない（hpxbuild の eneed）＝最も細かい段の近いタイルは、同じ番地の建物だけを後から取る（基図は建物を待たない・2026-12-15）
			if (index?.levels) { for (const t of want) if (t.order === topAt(t) && !far(t)) extra.push(t); }
			else for (const t of want) { const top = topAt({ order: t.order + 1, npix: t.npix * 4 }); if (t.order === top - 1 && !far(t) && hpxTileScreenPx(st, t, W, H, select.near) >= px) for (let k = 0; k < 4; k++) { const c = { order: top, npix: t.npix * 4 + k }; if (!far(c)) extra.push(c); } }   // 親が近くても、遠い子の建物は取らない
		}
		// 要らなくなった取得は止める
		const wantIds = new Set([...want.map(t => hpxId(t.order, t.npix)), ...extra.map(t => -1 - hpxId(t.order, t.npix)), ...aheadIds]);   // 取り足しは負の鍵（同じ番地の普通の取得と別）
		for (const [id, ac] of inflight) if (!wantIds.has(id)) { ac.abort(); inflight.delete(id); aborted++; }
		under = underOf(want);
		const underIds = new Set(under.map(uid));
		for (const [id, ac] of uinflight) if (!underIds.has(id)) { ac.abort(); uinflight.delete(id); }
		pump(); settle();
	}

	function pump(): void {
		for (const u of under) {   // 下敷きを先に（枚数が少ない・陸の色が無いと道だけが海の色の上に出る）
			const id = uid(u), t = u.t;
			if ((ucache.has(id) && !redo.has("u" + id)) || uinflight.has(id)) continue;
			redo.delete("u" + id);
			const ac = new AbortController(); uinflight.set(id, ac);
			load(t, "u", u.s, id, ac.signal).then(r => {
				if (dead || ac.signal.aborted) { if (r.key) sink!.evict([r.key]); return; }
				uLanded.add(id); landed(ucache, id, t, "u", r);
			}, e => { if (!ac.signal.aborted) { onError(e, t); uLanded.add(id); landed(ucache, id, t, "u", null); } })
				.finally(() => { if (uinflight.get(id) === ac) uinflight.delete(id); if (!dead) settle(); });
		}
		for (const t of ahead) {   // 行き先を先に（2026-12-11 実測：後回しだと冷えた所で 2 秒の飛行中ずっと枠が来なかった＝途中の景色は流れて見えなくなる）
			if (inflight.size >= concurrency) break;
			const id = hpxId(t.order, t.npix);
			if (cache.has(id) || inflight.has(id)) continue;
			const ac = new AbortController(); inflight.set(id, ac);
			load(t, "e", 0, id, ac.signal).then(r => {
				if (dead || ac.signal.aborted) { if (r.key) sink!.evict([r.key]); return; }
				landed(cache, id, t, "e", r); fetched++;
			}, e => { if (!ac.signal.aborted) onError(e, t); })   // 行き先の失敗は持たない（着いてから普通に取り直す）
				.finally(() => { if (inflight.get(id) === ac) inflight.delete(id); if (!dead) { pump(); settle(); } });
		}
		if (flying) return;   // 飛行の途中の視点は出さない（今出ている物の下敷きと行き先だけ）
		const jobs = [...want.map(t => ({ t, b: false })), ...extra.map(t => ({ t, b: true }))];   // 普通の取得が先・取り足しは後
		for (const { t, b } of jobs) {
			if (inflight.size >= concurrency) break;
			const id = b ? -1 - hpxId(t.order, t.npix) : hpxId(t.order, t.npix), store = b ? bcache : cache;
			const k = (b ? "b" : "e") + id;
			if ((store.has(id) && !redo.has(k)) || inflight.has(id)) continue;
			redo.delete(k);
			const ac = new AbortController(); inflight.set(id, ac);
			load(t, b ? "b" : "e", 0, id, ac.signal).then(r => {
				if (dead || ac.signal.aborted) { if (r.key) sink!.evict([r.key]); return; }
				landed(store, id, t, b ? "b" : "e", r); fetched++;
			}, e => { if (!ac.signal.aborted) { onError(e, t); landed(store, id, t, b ? "b" : "e", null); } })   // 失敗はその場は空として持ち、少し後に取り直す（failedLoad）
				.finally(() => { if (inflight.get(id) === ac) inflight.delete(id); if (!dead) { pump(); settle(); } });
		}
	}
	/** 飛行の行き先を先に読む（null で止める）。行き先の視点で選び、控えに入れるだけ（出すのは着いてから） */
	function prefetch(cam: CameraPose | null, W = 0, H = 0, lift: { groundR?: number; farR?: number } = {}, flight = false): void {
		if (dead) return;
		const was = flying; flying = !!cam && flight;
		if (!cam || !index) { ahead = []; aheadIds = new Set(); if (was && !flying) pump(); return; }
		const wantIds = new Set(want.map(t => hpxId(t.order, t.npix)));
		ahead = choose(cam, W, H, lift, sticky).want.filter(t => !wantIds.has(hpxId(t.order, t.npix)));
		aheadIds = new Set(ahead.map(t => hpxId(t.order, t.npix)));
		pump();
	}

	const bytesOf = (store: Map<number, Entry>): number => { let b = 0; for (const e of store.values()) b += e.p?.bytes ?? 0; return b; };
	/** 持ちすぎを捨てる：古い順に、枚数（cacheMax）とバイト（mb）のどちらかを越えている間。hold（出している・取っている分）は残す */
	function trim(store: Map<number, Entry>, hold: Set<number>, mb: number): void {
		if (store.size <= hold.size) return;
		let over = bytesOf(store) - mb * 1048576;
		if (over <= 0 && store.size <= cacheMax) return;
		for (const [id, e] of store) { if (over <= 0 && store.size <= cacheMax) break; if (hold.has(id)) continue; drop(store, id); over -= e.p?.bytes ?? 0; }
	}
	/** 出す集合を決め直し、変わっていれば結合を予約する */
	function settle(): void {
		const ok = (t: HpxTile): boolean => ready(t) && underReady(t);   // 下敷きの届いていない細かいタイルは、まだ出さない
		const pending = want.filter(t => !ok(t));
		const keep = shown.filter(s => ready(s) && !want.some(w => w.order === s.order && w.npix === s.npix) && pending.some(w => hpxOverlap(s, w)));
		const next = [...want.filter(t => ok(t) && !keep.some(k => hpxOverlap(k, t))), ...keep];
		for (const t of next) touch(hpxId(t.order, t.npix));
		shown = next;
		// 持ちすぎを捨てる（出している分と取得中の欲しい分は残す）
		trim(cache, new Set([...[...shown, ...want].map(t => hpxId(t.order, t.npix)), ...aheadIds]), cacheMB * 0.6);
		// 取り足しの建物：親が出ている物だけ（親が細かい段に替わったら、その段の建物が出る）
		const shownIds = new Set(shown.map(t => hpxId(t.order, t.npix)));
		bshown = extra.filter(t => bcache.has(-1 - hpxId(t.order, t.npix)) && (shownIds.has(hpxId(t.order - 1, t.npix >> 2)) || shownIds.has(hpxId(t.order, t.npix))));   // 段飛ばしの束は同じ番地の基図が出ている物
		trim(bcache, new Set(extra.map(t => -1 - hpxId(t.order, t.npix))), cacheMB * 0.4);
		if (ucache.size > 96) { const hold = new Set([...under, ...underCover()].map(uid)); for (const id of ucache.keys()) { if (ucache.size <= 96) break; if (!hold.has(id)) { drop(ucache, id); uLanded.delete(id); } } }
		const key = shown.map(t => hpxId(t.order, t.npix)).sort((a, b) => a - b).join(",") + "|f" + shown.filter(t => t.order === topAt(t) && far(t)).map(t => t.npix).sort((a, b) => a - b).join(",") + "|b" + bshown.map(t => hpxId(t.order, t.npix)).sort((a, b) => a - b).join(",") + "|t" + [...shown, ...bshown].filter(t => tallFar(t)).map(t => hpxId(t.order, t.npix)).sort((a, b) => a - b).join(",") + "|" + underCover().map(uid).filter(id => ucache.get(id)?.p).sort((a, b) => a - b).join(",");
		if (key === lastKey) return;
		lastKey = key;
		if (!mergeT) mergeT = setTimeout(() => { mergeT = 0; if (!dead) merge(); }, mergeWait);
	}

	/** 計器：欲しいタイルのうち、出しているタイルがどれも重ならない（基図が空く）割合（画面に映る大きさの 2 乗で重み） */
	const blankFrac = (): number => {
		if (!pose) return 0;
		const st = cameraState(pose.cam, pose.W, pose.H);
		let all = 0, bl = 0;
		for (const t of want) { const px = hpxTileScreenPx(st, t, pose.W, pose.H, select.near), w = px * px; all += w; if (!shown.some(s => hpxOverlap(s, t))) bl += w; }
		return all ? +(bl / all).toFixed(3) : 0;
	};
	const info = (): HpxVtFlowInfo => ({ shown: shown.length, wanted: want.length, pending: want.filter(t => !(ready(t) && underReady(t))).length, orders: [...new Set(shown.map(t => t.order))].sort((a, b) => a - b), bldRange: rangeDeg, bldHouse: houseDeg });

	// 注記：道を描かない遠さのタイルは道の名前も出さない（roadsInView）
	// 川の線を外す奥では、川の名前（水の symbol 層）も出さない（2026-12-18 Kenji「チルトが大きい時、遠景の水路も不要です」）
	const farNameLi = new Set([...roadLi, ...style.layers.flatMap((L, i) => (L as { "source-layer"?: string })["source-layer"] === "water" && L.type === "symbol" ? [i + li0] : [])]);
	const labelsOf = (top: Entry[]) => top.flatMap(e => e.t && roadFar(e.t) ? e.p!.labels.filter(L => !farNameLi.has(L.li)) : e.p!.labels);
	function merge(): void {
		const top = shown.map(t => cache.get(hpxId(t.order, t.npix))).filter((e): e is Entry => !!e && !!e.p);
		const list = [...underCover().map(u => ucache.get(uid(u))).filter((e): e is Entry => !!e && !!e.p), ...top];   // 下敷きを先に（層の順は li が決める＝並びは念のため）
		if (!list.length) { if (hadScene) { hadScene = false; sink?.merge([], center); onScene(null, info(), []); } return; }
		// 結合の鍵は "z/x/y" で読まれる（子孫に覆われるタイルの線を伏せる判定）＝全部同じ z・別々の x にして「覆われない」にする（重なりは上で除いてある）
		const blist = bshown.map(t => bcache.get(-1 - hpxId(t.order, t.npix))).filter((e): e is Entry => !!e && !!e.p && !!e.hasB);
		const skipOf = (e: Entry) => (e.t ? { ...(roadFar(e.t) ? { skip: roadLi } : {}), ...(tallFar(e.t) ? { tall: true } : {}) } : {});   // 道を描かない遠さのタイル（roadsInView）＝道を外し、建物は高い物だけ（2026-12-18 Kenji「描くなら建物のみ」「それも高い建物のみ」）
		// 段飛ばしの束の普通のタイルが持つ立体は、線を切った道のメッシュだけ（hpxbuild の eneed）＝建物の範囲の外でも、道の線と一緒に必ず描く
		const noB = (e: Entry): boolean => !buildings || (!!e.hasB && !index?.levels && far(e.t));
		const order = [...list.map((e, i) => ({ key: `0/${i}/0`, origin: e.p!.origin, ...(!noB(e) ? {} : { bld: "no" as const }), ...skipOf(e) })), ...blist.map((e, i) => ({ key: `0/${list.length + i}/0`, origin: e.p!.origin, bld: "only" as const, ...skipOf(e) }))];
		if (sink) {   // 結合は預け先（タイルごとの幾何は渡してある＝ここは並びを伝えるだけ）
			// 範囲の外のタイルは建物を描かない（近い兄弟がいて最も細かい段のまま残ったタイル＝幾何は預けてあるが並びで外す）
			sink.merge([...list.map(e => ({ key: e.key!, origin: e.p!.origin, ...(!noB(e) ? {} : { bld: "no" as const }), ...skipOf(e) })), ...blist.map(e => ({ key: e.key!, origin: e.p!.origin, bld: "only" as const, ...skipOf(e) }))], center);
			merges++; hadScene = true;
			onScene(null, info(), labelsOf(top));
			return;
		}
		const byKey = new Map([...list, ...blist].map((e, i) => [`0/${i}/0`, e.p!]));
		const scene = mergeTiles(order, k => { const p = byKey.get(k); return p ? { ops: p.dl.ops, buildings: buildings ? p.buildings : null } : null; }, { origin: center });
		merges++; hadScene = true;
		onScene(scene, info(), labelsOf(top));
	}

	return {
		update, prefetch,
		stats: () => ({ ...info(), blank: blankFrac(), waitUnder: want.filter(t => ready(t) && !underReady(t)).length, uFetching: uinflight.size, bldFill: bshown.length, cached: cache.size, cachedMB: +((bytesOf(cache) + bytesOf(bcache) + bytesOf(ucache)) / 1048576).toFixed(3), fetching: inflight.size, fetched, aborted, merges, tiles: shown.slice() }),
		destroy() { dead = true; for (const tm of retryT) clearTimeout(tm); retryT.clear(); for (const ac of inflight.values()) ac.abort(); inflight.clear(); if (sink) { const keys = [...cache.values(), ...bcache.values(), ...ucache.values()].map(e => e.key).filter((k): k is string => !!k); if (keys.length) sink.evict(keys); } cache.clear(); bcache.clear(); for (const ac of uinflight.values()) ac.abort(); uinflight.clear(); ucache.clear(); if (mergeT) clearTimeout(mergeT); mergeT = 0; },
	};
}

