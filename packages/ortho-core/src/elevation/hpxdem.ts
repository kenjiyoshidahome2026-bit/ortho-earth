// EqualTiles の標高（親との差 hpxd・面ごとの PMTiles・docs/design/healpix.md §7）の読み口（2026-12-02）。
// 本人（2026-12-02）「unmap-equaltiles の DEM を変えましょう。これが v3 の globe の基本になるといい」＝アプリの糊ではなく、番地（Norder・npix）で引く共通の部品にする。
// 置き方：<dir>/index.json { minOrder, maxOrder, width, format:"hpxd", attribution, faces:[{ face, file, bytes }] } ＋ <dir>/face{f}.pmtiles（z＝Norder・x＝ix・y＝iy・中身は deflate-raw 済みの hpxd）。
// ここが受け持つ事：
//   ① 復号：子は「復号した親の象限を 2 倍に引き伸ばした予測」との差＝親から順に解く（版 1＝整数 m・版 2＝1/div m＝日本の Norder 10 の 0.25 m）。親は控えに残る＝隣のタイルと分け合う。
//   ② 無いタイル：平らで省いたタイル・海・日本の外の Norder 10 は束に無い＝親の引き伸ばしで出す（親も無いタイルの下に子は無い＝取りに行かない）。
//      束が Norder 10 を持つかどうか（地理院の版か GEL の版か）は目録の maxOrder と索引で決まる＝読む側はどちらでも同じに動く。
//   ③ 無い画素：細かい段の海は透明（NaN）＝親（粗い段は GEBCO の海底込み）の引き伸ばしで埋める。どの祖先にも無ければ 0。
//   ④ 引き方：番地で 1 枚（tile）・経緯度の窓（window＝地形のアトラスのセル）・1 点（height／heightSync）・メルカトルの 1 枚（mercatorTile＝陰影）・RTIN のメッシュ（mesh）。
//   ⑤ 取り寄せ：1 枚＝Range 1 回。同じタイルの並行の頼みは 1 回にまとめ、復号済みをバイト予算の LRU に持つ（本番の要求数を増やさない・production-request-quota）。
// DOM に触れない＝main でも render worker でも動く。取り口（fetchRaw）は差し込める＝検定は Node で通す。
import { f32ToF16 } from "../gpu/f16.ts";
import { cellOf, hpxParent, hpxId, hpxWrap, nestOf, lonLatToNest, lonLatToXYF, xyfToLonLat, nestToLonLat, xyfToLoc, hpxLatMismatch } from "../healpix.ts";
import { hpxUpsampleQuadrant, hpxUpsampleSub, decodeHpxDemDiff, hpxDemDiffDiv, hpxDemDiffWidth, hpxDemDiffV3 } from "./healpixdemdiff.ts";
import { hpxSampleAxes, hpxSamplePoint, hpxPhi, hpxZ } from "./healpixread.ts";
import { hpxCornerGrid, createRtin, rtinErrors, rtinMesh, rtinSkirt, rtinHeightAt, rtinGridHeightAt } from "./hpxrtin.ts";
import type { HpxEdges, Rtin, RtinMesh, RtinWindow } from "./hpxrtin.ts";
import { BODY_MEAN_R_M, BODY_CIRC_M, BODY_A_M } from "../ellipsoid.ts";   // 天体の大きさ（地球は今までの値・月は 1737.4 km）

/** 目録（index.json）のうち読む分 */
export interface HpxDemIndex { /** 面を升ごとに分けた束（R2 だけ・hpx-parts.ts で確かめて使う） */ parts?: unknown; minOrder: number; maxOrder: number; /** 親との差の起点の段（これ以下の段は予測なし＝高さそのもの・見渡し用の Norder 0・1 を足した束は 2）。目録に無ければ minOrder */ rootOrder: number; width: number; attribution: string | null; made: string | null; source: string | null; fine: { minOrder: number; unit: number } | null; /** 細かい段（maxOrder）を抜いた区画＝その段の祖先 order の番号（2026-12-12 人の入らない平らな所・描き手が境をぼかす）。無い＝null */ absent: { order: number; cells: Set<number> } | null; /** 持つ段の間隔（目録の orderStep・段飛ばしの束＝2・hpxd 版 3）。minOrder から step おきの段だけが束に在り、間の段は引き伸ばしで出す */ step: number; faces: { face: number; file: string; bytes: number }[]; bytes: number }
/** 生のタイル（deflate-raw 済みの hpxd）を取る口。束に無い＝null。届かない＝reject */
export type HpxDemRawFetcher = (order: number, npix: number, signal?: AbortSignal | null) => Promise<Uint8Array | null>;
export interface HpxDemOptions {
	/** 目録と束の置き場（末尾の / は有っても無くてもよい） */
	baseUrl?: string;
	/** 検定・別の置き方用の差し込み：目録と生タイルの取り口を直に渡す（baseUrl は見ない） */
	index?: HpxDemIndex | (() => Promise<HpxDemIndex>); fetchRaw?: HpxDemRawFetcher;
	fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
	/** 復号済みタイルの控えの予算（バイト・既定 192 MB／lowMem 64 MB）。512² の 1 枚＝1 MB（無い画素を埋めた写しを持つタイルは 2 MB） */
	cacheBytes?: number; lowMem?: boolean;
	/** 窓を埋める時、続けて計算してよい時間（ms・既定 20・0＝手放さない）。超えたらスレッドを手放す */
	sliceMs?: number;
	/** 復号済みを worker の間で分け合う時の、この読み口の名前（置き場の URL・sharedHpxDem が付ける）。setHpxDemPeers で仲間が居る時だけ効く */
	shareKey?: string;
	/** 常駐の段（2026-12-21 Kenji「初段の DEM を常駐して」）：束に在るこの段以下のタイルを全部、作った時に読み、控えから追い出さない（既定 なし）。
	 *  置き場の URL の #hpxpin=N でも渡せる（hpxDemUrl＝source の resident から付ける・どのスレッドの読み口にも同じ URL で届く） */
	pinOrder?: number;
	/** 先読みの段：常駐の後、この段のタイルを全部読んでおく（追い出しは普段どおり・LRU）。仲間の worker が居れば自分の持ち場の分だけ。
	 *  控えの予算の 6 割に収まらない時は読まない（main の小さい控えで読んですぐ捨てない）。URL の #hpxwarm=N でも渡せる */
	warmOrder?: number;
}
/** 標高の置き場の URL に、常駐（resident）・先読み（prefetch）の段を付ける（#hpxpin=・#hpxwarm=）。付ける物が無ければそのまま */
export function hpxDemUrl(url: string, o: { resident?: number | null; prefetch?: number | null }): string {
	const add: string[] = [];
	if (Number.isInteger(o.resident) && o.resident! >= 0 && !/[#&]hpxpin=/.test(url)) add.push(`hpxpin=${o.resident}`);
	if (Number.isInteger(o.prefetch) && o.prefetch! >= 0 && !/[#&]hpxwarm=/.test(url)) add.push(`hpxwarm=${o.prefetch}`);
	return add.length ? url + (url.includes("#") ? "&" : "#") + add.join("&") : url;
}
const fragNum = (u: string | undefined, k: string): number | undefined => { const m = u ? new RegExp(`[#&]${k}=(\\d+)`).exec(u) : null; return m ? +m[1] : undefined; };
/** 1 枚（番地で引いた答え）：h＝W×W（m・行優先・列＝ix・行＝iy・無い画素は埋め済み）・stored＝束に在った（偽＝親の引き伸ばし）・order/npix＝頼んだ番地 */
export interface HpxDemTile { order: number; npix: number; h: Float32Array; stored: boolean; W: number }
/** RTIN のメッシュ（1 枚）：h＝(W+1)² の角の格子（m・縁は隣のタイルと同じ値）・mesh＝三角形（格子の座標）・err＝頂点ごとの誤差（rtinHeightAt がそのまま使う） */
export interface HpxDemMesh { order: number; npix: number; W: number; h: Float32Array; err: Float32Array; mesh: RtinMesh & { skirt?: Uint8Array; nSkirtTri?: number }; maxError: number }
/** 地面の 1 枚（2026-12-18 Kenji「地形の網を CPU で一切作らず、GPU が標高の絵から直に高さを読む」「HEALPix だから全て量子化しやすい」）：網は作らない。
 *  hq＝geoN² の角の標高（16 bit の整数・標高 m＝hBase＋hStep·hq）＝描く側は、どのタイルも同じ揃った格子の網（rtinGridMesh(geoN)）の頂点の高さをこれから読む。
 *  ctl＝ctlN² の面の座標の格子点の (経度の差, 緯度の差)（f32・origin から・f64 で計算）＝頂点の位置は GPU がこれを補って面の座標 (i, j) から出す（角ごとの経緯度は持たない）。
 *  tex＝角の色と陰影の絵（rgba16float の生の値：標高 m・勾配 東・北）。面の高さ（道・建物を乗せる）は surfaceHeights が同じ格子の同じ三角形から返す。
 *  origin＝タイルの中心（[経度, 緯度]・ベクタのタイルの原点と同じ）・demOrder＝使った標高の段・nTri＝格子の三角形の数（スカートを除く） */
export interface HpxGroundPatch { order: number; npix: number; demOrder: number; origin: [number, number]; hq: Uint16Array; hBase: number; hStep: number; geoN: number; ctl: Float32Array; ctlN: number; skirt: boolean; nTri: number; hMin: number; hMax: number;
	/** 陰影・段彩の材料（2026-12-18 Kenji「GO」）：標高の束の格子をそのままの細かさで（タイルの窓の (size+1)²・16 bit・hfBase＋hfStep·q）。GPU が地面の色の絵を焼く時に陰影と段彩をここから描く。
	 *  hf は外側に 1 周足した (hfN+2)²（hf の (i, j)＝窓の角 (i−1, j−1)・外の 1 周＝隣のタイルの画素で作った角＝縁でも中央差分の勾配・2026-12-19）。hfN＝窓の一辺の角の数 */
	hf: Uint16Array; hfN: number; hfBase: number; hfStep: number; maxError: number; tex: Uint16Array; texN: number;
	/** hf の穴（値 65535＝海などの無い画素）の所の高さ（2026-12-18 Kenji「その通り！」）：束に在る祖先の、この窓の格子（hfAN²・16 bit）。穴が無い＝無し。
	 *  GPU は穴の画素だけ、ここを双一次に読む（hf の格子 (i, j) ↔ 祖先の格子 (i, j)·(hfAN−1)/(hfN−1)） */
	hfA?: Uint16Array; hfAN?: number; hfABase?: number; hfAStep?: number }
/** 角の標高の量子化（16 bit）：hStep＝範囲 /65534（細かすぎる時は 1 mm）＝hBase＋hStep·q が元の値から hStep/2 以内 */
export function hpxQuantHeights(h: ArrayLike<number>, hMin: number, hMax: number): { hq: Uint16Array; hBase: number; hStep: number; holes: boolean } {
	// NaN（穴）＝65535。値は穴の有る無しによらず 0〜65534 に収める（2026-12-19）：GPU の陰影は 65535 を穴と読む＝前は穴の無いタイルの
	//   一番高い画素が 65535 になり、陰影がそこを祖先の高さ（祖先の格子が無いので 0 m）で引いて、どのタイルにも峰に暗い染みが出た（木曽・Kenji のスクショ）
	let holes = false; for (let i = 0; i < h.length; i++) if (h[i] !== h[i]) { holes = true; break; }
	const top = 65534, hStep = Math.max(1e-3, (hMax - hMin) / top), hq = new Uint16Array(h.length);
	if (!(hMin <= hMax)) { hq.fill(holes ? 65535 : 0); return { hq, hBase: 0, hStep, holes }; }
	for (let i = 0; i < h.length; i++) { const v = h[i]; hq[i] = v !== v ? 65535 : Math.max(0, Math.min(top, Math.round((v - hMin) / hStep))); }
	return { hq, hBase: hMin, hStep, holes };
}
/** 位置の格子（ctl）の升の中の補い方：升を逆対角（(1,0)–(0,1)）で 2 つの三角形に割って一次（2026-12-18）。
 *  極の面（0–3・8–11）では、赤道域と極域の境（等積緯度 asin(2/3)≒ 測地 41.94°）が面の座標の逆対角（x＋y＝1）を通り、写像の傾きがそこで折れる。
 *  境は格子点を通る逆対角の線に乗る＝三角形の辺に重なる＝折れを跨いで補わない。双一次だとこの升の中で最大 55 m（order 10）〜 220 m（order 8）ずれた（三角形なら 1 cm・11 cm）。
 *  p00＝(a, b)・p10＝(a＋1, b)・p01＝(a, b＋1)・p11＝(a＋1, b＋1)、(fx, fy)＝升の中の位置（0〜1） */
export function hpxCtlTri(p00: number, p10: number, p01: number, p11: number, fx: number, fy: number): number {
	return fx + fy <= 1 ? p00 + fx * (p10 - p00) + fy * (p01 - p00) : p11 + (1 - fx) * (p01 - p11) + (1 - fy) * (p10 - p11);
}
/** 位置の格子（ctl）の点の数の一辺＝面の座標の (S/16) 角おき＋1（S＝角の格子の一辺の升の数）。GPU は角 (i, j) を ctl の升の中で逆対角の三角形で補う（hpxCtlTri） */
export const hpxCtlN = (S: number): number => Math.min(S, 16) + 1;
export interface HpxDemStats { tiles: number; fetched: number; missing: number; failed: number; bytesIn: number; cacheBytes: number; /** 常駐に読んだ枚数・先読みした枚数（常駐・先読みを頼んだ時だけ） */ pinned?: number; warmed?: number }
export interface HpxDem {
	/** 束に在るタイルの復号した値そのもの（無い＝null）。worker の間で復号済みを貸す口（setHpxDemPeers）が使う */
	rawTile?(order: number, npix: number): Promise<Float32Array | null>;
	index(): Promise<HpxDemIndex>;
	/** 番地で 1 枚。段が範囲の外・どの祖先にも無い＝null。束に無いタイルは親の引き伸ばし（stored＝false） */
	tile(order: number, npix: number, signal?: AbortSignal | null): Promise<HpxDemTile | null>;
	/** 手元に在る物だけ（取りに出さない）。undefined＝まだ無い・null＝そこに標高は無い */
	tileSync(order: number, npix: number): HpxDemTile | null | undefined;
	/** その点を含む「束に在る最も細かい段」（maxOrder から親へ上がる）。取りに出す */
	finestOrder(lon: number, lat: number, maxOrder?: number | null): Promise<number | null>;
	/** 経緯度の窓を埋める：phi＝列の経度（度）・lat＝行の緯度（度）＝どんな格子でも。戻り＝行優先（lat の順）・order＝使った段。
	 *  order を渡さなければ degPerTexel（1 標本の幅・度）から選ぶ。その段のタイルが 1 枚も束に無ければ（日本の外の Norder 10 など）在る段まで粗くする。sea＝負値を通す（偽＝0 へ寄せる） */
	sample(lons: ArrayLike<number>, lats: ArrayLike<number>, opts?: { order?: number; degPerTexel?: number; sea?: boolean; signal?: AbortSignal | null }): Promise<{ data: Float32Array; order: number }>;
	/** 手元のタイルだけで窓を埋める（取りに出さない・2026-12-22）：order の段が窓の全部で手元に揃っていなければ、揃っている段まで粗くして埋める。
	 *  order の段が揃っている（＝sample がすぐ済む）・どの段も揃っていない・目録がまだ＝null。色が先に届いた時の仮の起伏（月の頁の coarseFirst）。
	 *  worker 越しの読み口では Promise（その worker の手元だけで答える＝通信を待たない） */
	sampleNow?(lons: ArrayLike<number>, lats: ArrayLike<number>, order: number, sea?: boolean): { data: Float32Array; order: number } | null | Promise<{ data: Float32Array; order: number } | null>;
	/** 1 点の標高（m）。maxOrder＝これより細かい段は見ない（null＝束の最も細かい段）。無い＝NaN */
	height(lon: number, lat: number, maxOrder?: number | null): Promise<number>;
	/** 1 点を手元のタイルだけから（取りに出さない）。まだ無い＝NaN */
	heightSync(lon: number, lat: number, maxOrder?: number | null): number;
	/** メルカトルの XYZ の 1 枚（n×n・row0＝北・画素中心）＝陰影（hillshade）・段彩の材料。段はその緯度の画素の実寸から選ぶ＝高緯度ほど粗い段で足りる。標高が無い＝null */
	mercatorTile(z: number, x: number, y: number, n?: number): Promise<{ h: Float32Array; n: number; order: number } | null>;
	/** RTIN のメッシュ（誤差 maxError m 以内・縁は隣のタイルの画素で合わせる・スカート付き）。無い＝null */
	mesh(order: number, npix: number, maxError: number, opts?: { skirt?: boolean; exact?: boolean }): Promise<HpxDemMesh | null>;
	/** 描かれる地面（RTIN の三角形の面・誤差 maxError m）の上の高さ（m）＝patch(order, その点の番地, maxError) の三角形とぴったり同じ値。
	 *  建物・3D モデル（PLATEAU など）を地面に乗せる時の高さ。order＝乗る地面のタイルの段（既定＝束の最も細かい段）・maxOrder＝これより細かい標高は使わない。無い＝NaN */
	surfaceHeight(lon: number, lat: number, maxError: number, opts?: { order?: number | null; maxOrder?: number | null }): Promise<number>;
	/** 番地 (order, npix) の地面の 1 枚（RTIN・スカート付き）＝ベクタのタイルと同じ番地・同じ原点。束に無い番地（束より細かい段・省かれたタイル）は、在る祖先の一部を切り出す。標高が無い＝null */
	/** 番地 (order, npix) のタイルに乗る点の束の、描かれる地面の上の高さ（m）＝そのタイルの patch の三角形と同じ値。標高の無い番地は null。
	 *  ベクタのタイルを作る時に、線の端点・建物の基準点へ高さを焼くための口（地面は 1 度だけ引く・タイルの外の点は縁へ寄せる） */
	surfaceHeights(order: number, npix: number, lons: ArrayLike<number>, lats: ArrayLike<number>, maxError: number, opts?: { maxOrder?: number | null }): Promise<Float32Array | null>;
	patch(order: number, npix: number, maxError: number, opts?: { maxOrder?: number | null; skirt?: boolean; /** 手元の標高だけで済む頼み（worker 越しの時、列を待たない・読み口そのものは見ない） */ quick?: boolean; /** 色と陰影の絵の一辺（既定 128） */ texSize?: number }): Promise<HpxGroundPatch | null>;
	stats(): HpxDemStats; clear(): void;
}

/** 目録の形を確かめる（壊れた目録・別の形式の束で黙って平らにしない） */
export function checkHpxDemIndex(j: unknown): HpxDemIndex {
	const i = j as (Partial<HpxDemIndex> & { format?: string; fine?: { minOrder?: number; unit?: number } | null }) | null;
	if (!i || !Number.isInteger(i.minOrder) || !Number.isInteger(i.maxOrder) || i.minOrder! > i.maxOrder! || !Array.isArray(i.faces)) throw new Error("hpx-dem: bad index.json");
	if (i.format !== "hpxd") throw new Error(`hpx-dem: index.json format is ${JSON.stringify(i.format)} (hpxd expected)`);
	const W = i.width;
	if (!Number.isInteger(W) || W! < 2 || (W! & (W! - 1)) !== 0) throw new Error("hpx-dem: tile width must be a power of two");
	for (const f of i.faces) if (!Number.isInteger(f?.face) || f.face < 0 || f.face > 11 || !/^[\w.-]+\.pmtiles$/.test(f.file ?? "")) throw new Error("hpx-dem: bad face entry in index.json");
	const lm = hpxLatMismatch((i as { lat?: unknown }).lat, (i as { ellipsoid?: unknown }).ellipsoid); if (lm) throw new Error("hpx-dem: " + lm);   // 緯度の版（geodetic／authalic）が違う束は読まない
	const ro = (i as { rootOrder?: unknown }).rootOrder, rootOrder = Number.isInteger(ro) ? Math.max(i.minOrder!, Math.min(i.maxOrder!, ro as number)) : i.minOrder!;
	return { ...((i as { parts?: unknown }).parts != null ? { parts: (i as { parts?: unknown }).parts } : {}), minOrder: i.minOrder!, maxOrder: i.maxOrder!, rootOrder, width: W!, attribution: typeof i.attribution === "string" ? i.attribution : null, made: i.made ?? null, source: i.source ?? null,
		fine: i.fine && Number.isInteger(i.fine.minOrder) ? { minOrder: i.fine.minOrder!, unit: i.fine.unit ?? 1 } : null, absent: (() => { const a = (i as { absent?: { order?: unknown; cells?: unknown } }).absent; return a && Number.isInteger(a.order) && Array.isArray(a.cells) ? { order: a.order as number, cells: new Set(a.cells as number[]) } : null; })(), step: Number.isInteger((i as { orderStep?: unknown }).orderStep) && (i as { orderStep: number }).orderStep >= 1 ? (i as { orderStep: number }).orderStep : 1, faces: i.faces.map(f => ({ face: f.face, file: f.file, bytes: f.bytes ?? 0 })), bytes: i.bytes ?? i.faces.reduce((s, f) => s + (f.bytes ?? 0), 0) };
}
/** @deprecated 束の定義を見ない目安（Norder k ≒ z − 2.6）。束に在る段は hpxDemOrderFor(index, hpxDemMPerPxOfZoom(z)) で選ぶ（2026-12-16・core の中ではもう使わない） */
/** 面 1 枚（全球の 1/12）と同じ面積の正方形の辺（m）＝tilegrid.ts と同じ値 */
const HPX_SIDE0_M = BODY_MEAN_R_M * Math.sqrt(Math.PI / 3);
// ── 束の定義から段を選ぶ（2026-12-16 Kenji「DEM の定義をきちっとしないまま、決め打ちで読んでるのがいけない」「奇数だ偶数だとか言ってるのがおかしい」）──
// 読む側の問いは「1 画素何 m で欲しいか」だけ。答えは目録（minOrder・maxOrder・rootOrder・orderStep・width）から出す＝段飛ばしの束でも、別の作りの束でも、読む側は変えない。
/** 段 order の 1 画素の大きさ（m・面積の等しい正方形の辺 ÷ 幅 ÷ 2^order） */
export const hpxDemPixelM = (order: number, width: number): number => HPX_SIDE0_M / (width || 512) / 2 ** order;
/** 段 order のタイルが束に在るか（目録の定義：minOrder〜rootOrder は全部・その先は rootOrder から orderStep おき・maxOrder まで） */
export function hpxDemStored(ix: Pick<HpxDemIndex, "minOrder" | "maxOrder" | "rootOrder" | "step">, order: number): boolean {
	if (order < ix.minOrder || order > ix.maxOrder) return false;
	const root = ix.rootOrder ?? ix.minOrder, step = ix.step || 1;
	return order <= root || (order - root) % step === 0;
}
/** 1 画素 mPerPx m 以下の細かさを満たす、束に在る段のうち最も粗い段。束の最も細かい段でも足りない＝最も細かい在る段 */
export function hpxDemOrderFor(ix: Pick<HpxDemIndex, "minOrder" | "maxOrder" | "rootOrder" | "step" | "width">, mPerPx: number): number {
	let best = ix.minOrder;
	for (let k = ix.minOrder; k <= ix.maxOrder; k++) { if (!hpxDemStored(ix, k)) continue; best = k; if (hpxDemPixelM(k, ix.width) <= mPerPx) return k; }
	return best;
}
/** 束に在る段のうち、order 以下（粗い側）で最も細かい段＝在る区画が抜けている時の次の候補 */
export function hpxDemStoredBelow(ix: Pick<HpxDemIndex, "minOrder" | "maxOrder" | "rootOrder" | "step">, order: number): number | null {
	for (let k = Math.min(order, ix.maxOrder); k >= ix.minOrder; k--) if (hpxDemStored(ix, k)) return k;
	return null;
}
/** メルカトルの z（512 px のタイル・赤道）の 1 画素（m）＝zHint を「何 m で欲しいか」に直す唯一の換算 */
export const hpxDemMPerPxOfZoom = (z: number): number => BODY_CIRC_M / 512 / 2 ** z;
/** タイル単位の地面の「許す誤差」（m）＝その段の 1 画素（タイルの辺 ÷ 標高の幅）の errorPx 倍・下限 minErrorM。
 *  地面（hpxground.ts）と、高さを焼く側（hpxbuild.ts）が同じ式を使う＝同じ番地なら同じ三角形の面 */
export function hpxGroundError(order: number, width: number, errorPx = 1.5, minErrorM = 1): number { return Math.max(minErrorM, HPX_SIDE0_M / 2 ** order / (width || 512) * errorPx); }
/** 三角形の誤差を測る格子＝タイルの中心の接平面の座標（m）：h＝標高 ＋ 球の丸み（接平面からの高さ R·(cos θ − 1)）・x, y＝接平面の上の水平の位置。
 *  三角形は 3 次元の平らな板（球の弦）なので、標高だけで誤差を測ると、①粗い段の大きな三角形が球より大きく沈み（Norder 4 の 1 辺で約 6 km）
 *  遠くの地面が下げたアトラスの地形の下に潜って窓の縁が線で出た ②極に接するタイルの縁（経緯度で大きく曲がる）が角を結ぶ弦になり、細かい隣の縁の頂点と
 *  水平に食い違って T 字の隙間が開いた（極で Norder 6 の縁が 8 km ずれる・傾けた南極の手前と地平線の楔・2026-12-04 実機）。
 *  頂点の高さ（描く値）は変えない＝誤差の物差しだけ。返す h, x, y を rtinErrors に渡す */
export function hpxTangentGrid(h: Float32Array, W: number, face: number, ix: number, iy: number, n: number, R = BODY_MEAN_R_M): { h: Float32Array; x: Float64Array; y: Float64Array } {
	const G = W + 1, oh = new Float32Array(h.length), ox = new Float64Array(h.length), oy = new Float64Array(h.length), q = [0, 0];
	const v = (gx: number, gy: number, o: number[]): number[] => {
		xyfToLoc(face, Math.min(1, Math.max(0, (ix + gx / W) / n)), Math.min(1, Math.max(0, (iy + gy / W) / n)), q);
		const z = q[0], r = Math.sqrt(Math.max(0, 1 - z * z)); o[0] = r * Math.cos(q[1]); o[1] = r * Math.sin(q[1]); o[2] = z; return o;
	};
	const c = v(W / 2, W / 2, [0, 0, 0]), p = [0, 0, 0];
	// 接平面の東・北（中心が極ちょうどなら東は x 軸）
	let e = [-c[1], c[0], 0]; const el = Math.hypot(e[0], e[1]); e = el > 1e-12 ? [e[0] / el, e[1] / el, 0] : [0, 1, 0];
	const nn = [c[1] * e[2] - c[2] * e[1], c[2] * e[0] - c[0] * e[2], c[0] * e[1] - c[1] * e[0]];
	for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
		v(gx, gy, p);
		const i = gy * G + gx;
		oh[i] = h[i] + R * (p[0] * c[0] + p[1] * c[1] + p[2] * c[2] - 1);
		ox[i] = R * (p[0] * e[0] + p[1] * e[1] + p[2] * e[2]); oy[i] = R * (p[0] * nn[0] + p[1] * nn[1] + p[2] * nn[2]);
	}
	return { h: oh, x: ox, y: oy };
}
export const hpxOrderForZoom = (z: number): number => Math.max(0, Math.ceil(z - 2.6 - 1e-9));

const D2R = Math.PI / 180, M_DEG = BODY_A_M === 6378137 ? 111319.49079327357 : BODY_A_M * Math.PI / 180,   // 1° の m（地球は今までの数のまま）
	wrap180 = (d: number): number => d > 180 ? d - 360 : d < -180 ? d + 360 : d;
const inflateRaw = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
/** 表示用の引き伸ばしの丸め（1/64 m）＝整数 m に丸めると、何段も引き伸ばした海や平野に 1 m の段の縞が出る。予測（復号）の方は符号化と同じ丸めのまま */
const SMOOTH_DIV = 64;

// 控えの 1 枚：raw＝復号した値（NaN＝無い画素・予測の元＝符号化と同じ物）・full＝無い画素を親で埋めた物（表示・標本化用。NaN が無ければ raw と同じ配列）
interface Entry { order: number; npix: number; stored: boolean; raw: Float32Array | null; full: Float32Array | null | undefined; parent: Entry | null; size: number; /** 持ち場の worker から借りた（自分では復号していない） */ lent?: true; /** raw に穴（NaN）がある（一度だけ調べる） */ holes?: boolean }

export function createHpxDem(opts: HpxDemOptions): HpxDem {
	const { baseUrl, fetchFn = (u: string, init?: RequestInit) => fetch(u, init), lowMem = false, sliceMs = 20 } = opts;
	if (!baseUrl && !(opts.index && opts.fetchRaw)) throw new Error("hpx-dem: baseUrl (or index + fetchRaw) is required");
	// 置き場の # に端末の切り出しの印（hpx-local.ts）があれば、面ごとに端末の物を先に読む
	const at = baseUrl ? baseUrl.indexOf("#") : -1, base = baseUrl ? (at < 0 ? baseUrl : baseUrl.slice(0, at)).replace(/\/?$/, "/") : "";
	const BUDGET = opts.cacheBytes ?? (lowMem ? 64 : 192) << 20;   // 1 つの読み口の分。読み口はスレッドごと＝ground worker を 2 本並べる時は呼び手が割る（hpxground-remote.ts・2026-12-03 M1 の実測：2 本×192 MB＋main で 500 MB 超）
	let idxP: Promise<{ index: HpxDemIndex; raw: HpxDemRawFetcher }> | null = null;
	const load = () => idxP ??= (async () => {
		if (opts.index && opts.fetchRaw) return { index: typeof opts.index === "function" ? await opts.index() : opts.index, raw: opts.fetchRaw };
		// 目録は 5 分ごとに変わる印（?t=）を付けて取る（2026-12-03・OSM の束 PR #1309 と同じ）：束を上げ直した後も、エッジ（約 1 時間）とブラウザー（max-age 4 時間）に古い目録が残る。
		//   古い目録の made／bytes で ?v= を組むと、エッジに残った古い区間と新しい束の区間が混ざり、ETag の不一致でタイルが落ちる。no-cache はエッジには効かない＝URL を変える
		const { splitHpxLocal, readHpxIndex, hpxFaceUrl } = await import("../hpx-local.ts");
		const { local } = splitHpxLocal(baseUrl!);
		// 置き場の JSON は gzip で置かれる（Bucket.put）＝Content-Encoding を解いた後も中身が gzip（頭 1f 8b）で届く事がある＝readHpxIndex が自分で解く。回線が無ければ端末の写し
		const index = checkHpxDemIndex(await readHpxIndex(base, local, fetchFn, "hpx-dem"));
		const { fetchPMTilesAt, pmtilesParallelRanges } = await import("../pmtiles-src.ts");   // 使う時だけ読む（dem-src と同じ＝XYZ だけの起動で worker に乗せない）
		// 版の印（?v=）＝Worker が Range を区間ごとにエッジへ載せる条件（焼いた時刻＋束の大きさ）
		const files = new Map<number, string>();
		for (const f of index.faces) {
			const net = `pmtiles://${base}${f.file}?v=${encodeURIComponent(`${index.made ?? ""}-${f.bytes}`)}`, u = hpxFaceUrl(net, f.face, local);
			pmtilesParallelRanges(net);
			if (u) files.set(f.face, u);
		}
		// parts（面を升ごとに分けた束・R2 だけ・2026-12-26・hpx-parts.ts）：細かい段は升のファイルから
		const { checkHpxParts, hpxFileFor } = await import("../hpx-parts.ts");
		const fileFor = hpxFileFor(checkHpxParts(index.parts, "hpx-dem"), files, (face, file, bytes) => { const net = `pmtiles://${base}${file}?v=${encodeURIComponent(`${index.made ?? ""}-${bytes}`)}`; pmtilesParallelRanges(net); return hpxFaceUrl(net, face, local); });
		const cell = { face: 0, ix: 0, iy: 0 };
		const raw: HpxDemRawFetcher = (order, npix, signal) => { const c = cellOf(order, npix, cell), u = fileFor(order, c); return u ? fetchPMTilesAt(u, order, c.ix, c.iy, signal) : Promise.resolve(null); };
		return { index, raw };
	})().catch(e => { idxP = null; throw e; });

	// 控え：鍵＝UNIQ。Promise を持つ（並行の頼みは 1 回の取得）。届いた物は done にも（同期の読み）。挿入順 LRU＝当たったら末尾へ
	const pend = new Map<number, Promise<Entry | null>>(), done = new Map<number, Entry | null>();
	let cacheBytes = 0, fetched = 0, missing = 0, failed = 0, bytesIn = 0, W = 0, topOrder = 0;
	let ABS: { order: number; cells: Set<number> } | null = null;   // 細かい段を抜いた区画（目録の absent）
	const PIN = opts.pinOrder ?? fragNum(baseUrl, "hpxpin") ?? -1, WARM = opts.warmOrder ?? fragNum(baseUrl, "hpxwarm") ?? -1;
	let pinned = 0, warmed = 0;
	const touch = (id: number): void => { const e = done.get(id); if (e !== undefined) { done.delete(id); done.set(id, e); } };
	// 追い出し（2026-12-18・M1 の引き寄せ 1 回で復号 380 回・違うタイル 270 枚＝3 割が復号し直し）：借りた物を先に出す。借りた物は持ち場に聞き直せば済む（復号は要らない）が、
	// 自分が持ち場の物を出すと、自分も仲間も次に頼んだ時にもう一度復号する。どちらも古い順
	const drop = (k: number, e: Entry | null): void => { done.delete(k); pend.delete(k); cacheBytes -= e?.size ?? 0; };
	const evict = (keep: number): void => {
		if (cacheBytes <= BUDGET) return;
		// 常駐の段（PIN 以下）は追い出さない
		for (const [k, e] of done) { if (cacheBytes <= BUDGET) return; if (k !== keep && e?.lent && e.order > PIN) drop(k, e); }
		for (const [k, e] of done) { if (cacheBytes <= BUDGET || k === keep) break; if (!e || e.order > PIN) drop(k, e); }
	};
	const rawOf = (e: Entry): Float32Array | null => e.raw ?? (e.parent ? (e.raw = hpxUpsampleQuadrant(rawOf(e.parent), e.npix & 3, W, 1)) : null);   // 無いタイルの予測の元＝整数 m の引き伸ばし（符号化の検定と同じ）
	// 細かい段の境をぼかす（2026-12-12 Kenji「データの問題ではなく、書き手の問題」）：束に在る最も細かい段のタイルで、隣（同じ面の 8 方向）が抜いた区画なら、
	// その縁から内へ半タイルかけて、親の引き伸ばし（隣と同じなめらかさ）から自分の値へ移る＝区画の境で細かさが急に切り替わって菱形に見えない。
	// 面の縁を越える隣は見ない（在るとみなす）。親（埋め済み）が無ければそのまま
	function feather(e: Entry, raw: Float32Array): Float32Array {
		const A = ABS;
		if (!A || !e.stored || e.order !== topOrder || !e.parent || A.order >= e.order) return raw;
		const sh = 2 * (e.order - A.order), n = 2 ** e.order, c = cellOf(e.order, e.npix), base = e.npix - (e.npix % 4 ** e.order);
		const dirs: [number, number][] = [];
		for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
			if (!dx && !dy) continue;
			const x = c.ix + dx, y = c.iy + dy;
			if (x < 0 || y < 0 || x >= n || y >= n) continue;
			if (A.cells.has((base + nestOf(e.order, 0, x, y)) >> sh)) dirs.push([dx, dy]);
		}
		if (!dirs.length) return raw;
		const pf = fullOf(e.parent);
		if (!pf) return raw;
		const up = hpxUpsampleQuadrant(pf, e.npix & 3, W, SMOOTH_DIV, true), D = W / 2, out = new Float32Array(W * W);
		for (let r = 0; r < W; r++) for (let q = 0; q < W; q++) {
			let w = 1;
			for (const [dx, dy] of dirs) {   // その方向の縁（角）からの距離（画素）：列＝ix・行＝iy
				const ex = dx < 0 ? q + 0.5 : dx > 0 ? W - q - 0.5 : Infinity, ey = dy < 0 ? r + 0.5 : dy > 0 ? W - r - 0.5 : Infinity;
				const d = dx && dy ? Math.max(ex, ey) : Math.min(ex, ey), t = Math.min(1, d / D);
				w = Math.min(w, t * t * (3 - 2 * t));
			}
			const i = r * W + q, v = raw[i], u = up[i];
			out[i] = v !== v ? v : u !== u ? v : u + (v - u) * w;
		}
		return out;
	}
	// 表示用：無い画素を親（埋め済み）の引き伸ばしで埋める。束に無いタイルは丸ごと親の引き伸ばし
	function fullOf(e: Entry): Float32Array | null {
		if (e.full !== undefined) return e.full;
		const raw = e.stored && e.raw ? e.raw : null;
		let holes = !raw;
		if (raw) for (let i = 0; i < raw.length; i++) if (raw[i] !== raw[i]) { holes = true; break; }
		// 束に在るタイルは、埋め済みを作った後は親が要らない（raw は自前・finestOrder は stored で止まる）＝親への参照を切る。
		// 切らないと、控えから追い出した祖先の raw／full が子に握られたまま残り、予算の勘定の外でメモリーが増え続けた（2026-12-03・M1 の実測で 1 スレッド 40〜60 MB）
		if (!holes) {
			const f = feather(e, raw!);
			if (e.stored) e.parent = null;
			if (f !== raw) { const add = f.byteLength; e.size += add; cacheBytes += done.get(hpxId(e.order, e.npix)) === e ? add : 0; }
			return e.full = f;
		}
		const pf = e.parent ? fullOf(e.parent) : null, up = pf ? hpxUpsampleQuadrant(pf, e.npix & 3, W, SMOOTH_DIV, true) : null;
		if (!raw && !up) return e.full = null;
		const out = up ?? new Float32Array(W * W);
		if (raw) for (let i = 0; i < out.length; i++) { const v = raw[i]; if (v === v) out[i] = v; else if (!up) out[i] = 0; }
		for (let i = 0; i < out.length; i++) if (out[i] !== out[i]) out[i] = 0;
		const add = out.byteLength; e.size += add; cacheBytes += done.get(hpxId(e.order, e.npix)) === e ? add : 0;
		if (e.stored && e.raw) e.parent = null;
		return e.full = out;
	}
	function entry(order: number, npix: number, signal?: AbortSignal | null): Promise<Entry | null> {
		const id = hpxId(order, npix);
		const hit = pend.get(id);
		if (hit) { touch(id); return hit; }
		const p = (async (): Promise<Entry | null> => {
			const { index, raw } = await load();
			W ||= index.width; topOrder = index.maxOrder; ABS = index.absent;
			if (order < index.minOrder) return null;
			// 持ち場が別の worker のタイルは、そこが復号した物を借りる（自分では取らない・復号しない）。借りられなければ（仲間が居ない・答えが来ない）下の自分で読む道へ
			const stepO = index.step ?? 1, rootO0 = index.rootOrder ?? index.minOrder, canOwn = order <= index.maxOrder && (order <= rootO0 || (order - rootO0) % stepO === 0);   // 束に在りうる段だけ頼む（間の段は引き伸ばし＝どの worker にも無い）
			const lent = opts.shareKey && canOwn ? await borrowHpxDem(opts.shareKey, order, npix) : undefined;
			if (lent) {
				const rootO = index.rootOrder ?? index.minOrder;
				let par: Entry | null = null;
				if (order > rootO) par = await entry(order - 1, hpxParent(npix), signal);   // 自分で復号した時と同じ親（間の段の引き伸ばし・穴埋めと縁のぼかしが使う）
				else if (order > index.minOrder) { let holes = false; for (let i = 0; !holes && i < lent.length; i++) if (lent[i] !== lent[i]) holes = true; if (holes) par = await entry(order - 1, hpxParent(npix), signal).catch(() => null); }
				return { order, npix, stored: true, raw: lent, full: undefined, parent: par, size: lent.byteLength + 64, lent: true };
			}
			// 起点（rootOrder）以下の段は予測なし＝親が要るのは、穴を埋める時と、束に無いタイルを引き伸ばす時だけ。先に自分を取り、要る時だけ親を取る
			// （2026-12-02・実機：z6 の 1 枚で見渡し用の Norder 0・1〈1 枚 350〜380 KB〉を差の親として毎回取っていた＝引く時 8 MB）
			const root = index.rootOrder ?? index.minOrder;
			if (order > index.minOrder && order <= root && order <= index.maxOrder) {
				const own = await raw(order, npix, signal); fetched++;
				if (own) {
					bytesIn += own.length;
					const b0 = await inflateRaw(own);
					if (hpxDemDiffWidth(b0) !== W) throw new Error(`hpx-dem: Norder${order}/Npix${npix} is ${hpxDemDiffWidth(b0)} px wide (${W} expected)`);
					const r0 = lendable(decodeHpxDemDiff(b0, null));
					let holes = false; for (let i = 0; !holes && i < r0.length; i++) if (r0[i] !== r0[i]) holes = true;
					const par = holes ? await entry(order - 1, hpxParent(npix), signal).catch(() => null) : null;
					return { order, npix, stored: true, raw: r0, full: undefined, parent: par, size: r0.byteLength + 64 };
				}
				missing++;
			}
			// 自分の分は親を待たずに取り始める（2026-12-03・実機：親が届いてから子を頼んでいて、起点から 1 段ごとに 1 往復＋受信＝約 0.9 秒ずつ順に待っていた）。
			// 復号は親の値が要る＝待つのは復号だけ。親が束に無ければ子も無い（符号化は親を書かずに子を書かない）＝索引に無いだけで、本体の要求は出ない
			// 段飛ばしの束（step ＞ 1）：束に在るのは minOrder から step おきの段だけ＝間の段は取りに行かず、親（引き伸ばし）で出す。予測の元＝step 段上の祖先（gp）
			const step = index.step ?? 1, inGrid = order <= root || (order - root) % step === 0;   // 段飛ばしの格子は起点（rootOrder）から数える＝起点より粗い見渡しの段（Norder 0）を足した束も読める（2026-12-11）
			const mayOwn = order <= index.maxOrder && inGrid && !(order > index.minOrder && order <= root);
			const known = order >= index.minOrder + step ? done.get(hpxId(order - step, Math.floor(npix / 4 ** step))) : undefined;   // 祖先が無いと分かっている＝子は索引も引かない
			const early = mayOwn && order > index.minOrder && (known === undefined || known?.stored) ? raw(order, npix, signal).then(b => ({ b, e: null as unknown }), (e: unknown) => ({ b: null, e: e ?? new Error("hpx-dem: fetch failed") })) : null;
			const parent = order > index.minOrder ? await entry(order - 1, hpxParent(npix), signal) : null;
			if (order > index.minOrder && !parent) return null;
			// 親が束に無い（引き伸ばし）＝その下に子は無い。段が束の範囲より細かい時も同じ
			let bytes: Uint8Array | null = null;
			let gp: Entry | null = parent; if (step > 1) while (gp && gp.order > order - step) gp = gp.parent;
			if (mayOwn && (!gp || gp.stored)) {
				if (early) { const r = await early; if (r.e) throw r.e; bytes = r.b; } else bytes = await raw(order, npix, signal);
				fetched++;
			}
			if (!bytes) {
				missing++;
				return parent ? { order, npix, stored: false, raw: null, full: undefined, parent, size: 64 } : null;
			}
			bytesIn += bytes.length;
			const b = await inflateRaw(bytes);
			if (hpxDemDiffWidth(b) !== W) throw new Error(`hpx-dem: Norder${order}/Npix${npix} is ${hpxDemDiffWidth(b)} px wide (${W} expected)`);
			// 起点（rootOrder）以下の段は予測なし＝高さそのもの（見渡し用の Norder 0・1 と起点）。親を予測に使うのは起点より細かい段だけ（2026-12-02・起点を見ずに Norder 0 から差を足して標高が 2〜3 倍になっていた）
			const v3 = hpxDemDiffV3(b), predict = parent && order > (index.rootOrder ?? index.minOrder);
			const r = lendable(decodeHpxDemDiff(b, !predict ? null : v3 ? hpxUpsampleSub(gp && gp.order === order - v3.gap ? rawOf(gp) : null, npix & (4 ** v3.gap - 1), v3.gap, W, v3.unit) : hpxUpsampleQuadrant(rawOf(parent!), npix & 3, W, hpxDemDiffDiv(b))));
			return { order, npix, stored: true, raw: r, full: undefined, parent, size: r.byteLength + 64 };
		})();
		pend.set(id, p);
		p.then(e => { if (pend.get(id) !== p) return; done.set(id, e); cacheBytes += e?.size ?? 0; evict(id); }, () => { failed++; if (pend.get(id) === p) pend.delete(id); });   // 失敗は覚えない＝次の頼みで取り直す
		return p;
	}
	// 地面の材料：束に在るタイルは埋める前の値（穴＝NaN。穴が無ければ fullOf と同じ物＝縁のぼかし込み）。束に無いタイルは今までどおり埋めた物
	const pxOf = (e: Entry): Float32Array | null => {
		if (!e.stored || !e.raw) return fullOf(e);
		if (e.holes === undefined) { const r = e.raw; let h = false; for (let i = 0; i < r.length; i++) if (r[i] !== r[i]) { h = true; break; } e.holes = h; }
		return e.holes ? e.raw : fullOf(e);
	};
	// 穴の所の高さ：束に在る祖先（埋めた物）を、このタイルの角の座標 (X, Y)（0〜W）で双一次に。祖先が無ければ 0（fullOf の埋め方と同じ）
	async function ancOf(order: number, npix: number): Promise<(X: number, Y: number) => number> {
		const { index } = await load();
		let a = order > index.minOrder ? await entry(order - 1, hpxParent(npix)).catch(() => null) : null;
		while (a && !a.stored) a = a.parent;
		const h = a ? fullOf(a) : null;
		if (!a || !h) return () => 0;
		const s = 2 ** (order - a.order), c = cellOf(order, npix), ax = (c.ix % s) * (W / s), ay = (c.iy % s) * (W / s), M = W - 1;
		return (X: number, Y: number): number => {
			const u = Math.min(M, Math.max(0, ax + X / s - 0.5)), v = Math.min(M, Math.max(0, ay + Y / s - 0.5));
			const x0 = Math.min(M - 1, Math.floor(u)), y0 = Math.min(M - 1, Math.floor(v)), fx = u - x0, fy = v - y0, r = y0 * W + x0;
			return (h[r] * (1 - fx) + h[r + 1] * fx) * (1 - fy) + (h[r + W] * (1 - fx) + h[r + W + 1] * fx) * fy;
		};
	}
	const out = (e: Entry | null): HpxDemTile | null => { if (!e) return null; const h = fullOf(e); return h ? { order: e.order, npix: e.npix, h, stored: e.stored, W } : null; };
	const tile = async (order: number, npix: number, signal?: AbortSignal | null): Promise<HpxDemTile | null> => out(await entry(order, npix, signal));
	const tileSync = (order: number, npix: number): HpxDemTile | null | undefined => { const id = hpxId(order, npix), e = done.get(id); if (e === undefined) return undefined; touch(id); return out(e); };
	// 標本化の口：手元の埋め済みの画素（無い＝null＝0）。まだ無いタイルは need に集める
	const getter = (order: number, need: Set<number> | null) => (npix: number): ArrayLike<number> | null | undefined => {
		const e = done.get(hpxId(order, npix));
		if (e === undefined) { need?.add(npix); return need ? null : undefined; }
		return e ? fullOf(e) : null;
	};
	const yieldNow = (): Promise<void> => new Promise(r => setTimeout(r, 0));
	let queue: Promise<void> = Promise.resolve();

	let ixNow: HpxDemIndex | null = null;
	function sampleNow(lons: ArrayLike<number>, lats: ArrayLike<number>, order: number, sea = false): { data: Float32Array; order: number } | null {
		if (!ixNow) { load().then(r => { ixNow = r.index; W ||= r.index.width; }, () => {}); return null; }
		W ||= ixNow.width;
		const NX = lons.length, NY = lats.length, phi = new Float64Array(NX), z = new Float64Array(NY);
		for (let i = 0; i < NX; i++) phi[i] = hpxPhi(lons[i]);
		for (let j = 0; j < NY; j++) z[j] = hpxZ(lats[j]);
		// 揃っているかは間引いた軸（点の間隔はタイルの 1/4 以下＝sample の touched と同じ）で確かめる＝重い標本化は揃った段で 1 回だけ
		const inHand = (k: number): boolean => {
			const tileDeg = 58.6 / 2 ** k, need = new Set<number>();
			const pick = (a: Float64Array, deg: ArrayLike<number>): Float64Array => { const L = a.length, n = Math.min(L, Math.max(5, Math.ceil(Math.abs(deg[L - 1] - deg[0]) / tileDeg * 4) + 1)); return Float64Array.from({ length: n }, (_, i) => a[n > 1 ? Math.round(i * (L - 1) / (n - 1)) : 0]); };
			hpxSampleAxes(getter(k, need), k, W, pick(phi, lons), pick(z, lats), sea);
			return !need.size;
		};
		const top = Math.max(ixNow.minOrder, Math.min(ixNow.maxOrder, order));
		if (inHand(top)) return null;
		// 縁の外も r 画素ぶん取ってからならし、内側だけを返す＝隣のセルと縁で同じ値（ならしの端の延ばしで、セルの境に傾きの段＝線が出ない）
		const step = NX > 1 ? Math.abs(lons[NX - 1] - lons[0]) / (NX - 1) : 0, sx = NX > 1 && lons[NX - 1] < lons[0] ? -1 : 1, sy = NY > 1 && lats[NY - 1] < lats[0] ? -1 : 1;
		// 常駐の段があればそれだけを使う：どの worker も全部持つ＝隣のセルが別の worker に答えられても同じ段＝境で高さが食い違わない（先読みの段は worker で分けて持つ）
		const kTop = PIN >= ixNow.minOrder && PIN < top ? PIN : top - 1;
		for (let k = kTop; k >= ixNow.minOrder; k--) {
			if (!inHand(k)) continue;
			// 粗い段の引き伸ばし（双線形）は傾きが粗い画素ごとに一定＝光が菱形の面に割れる。粗い 1 画素の幅の箱で 2 回ならす＝傾きが続く（仮の起伏だけ・本物は触らない）
			const r = step > 0 ? Math.min(64, Math.round(58.6 / 2 ** k / W / step / 2)) : 0, m = 2 * r;   // 2 回ならす＝縁は 2r 画素まで響く
			const EX = NX + 2 * m, EY = NY + 2 * m, ephi = new Float64Array(EX), ez = new Float64Array(EY);
			for (let i = 0; i < EX; i++) ephi[i] = hpxPhi(lons[0] + sx * (i - m) * step);
			for (let j = 0; j < EY; j++) ez[j] = hpxZ(Math.max(-90, Math.min(90, lats[0] + sy * (j - m) * step)));
			const need = new Set<number>(), ext = hpxSampleAxes(getter(k, need), k, W, ephi, ez, sea, new Float32Array(EX * EY), 0, EY);
			if (need.size) continue;   // 縁の外が手元に無い＝もう 1 段粗く
			if (r >= 1) for (let pass = 0; pass < 2; pass++) { boxBlur(ext, EX, EY, r, 1, EX); boxBlur(ext, EY, EX, r, EX, 1); }
			const data = new Float32Array(NX * NY);
			for (let j = 0; j < NY; j++) data.set(ext.subarray((j + m) * EX + m, (j + m) * EX + m + NX), j * NX);
			return { data, order: k };
		}
		return null;
	}
	async function finestOrder(lon: number, lat: number, maxOrder: number | null = null): Promise<number | null> {
		const { index } = await load();
		const k = Math.max(index.minOrder, Math.min(index.maxOrder, maxOrder ?? index.maxOrder));
		let e = await entry(k, lonLatToNest(lon, lat, k));
		while (e && !e.stored) e = e.parent;
		return e ? e.order : null;
	}
	async function sample(lons: ArrayLike<number>, lats: ArrayLike<number>, o: { order?: number; degPerTexel?: number; sea?: boolean; signal?: AbortSignal | null } = {}): Promise<{ data: Float32Array; order: number }> {
		const { index } = await load();
		W ||= index.width; ixNow ??= index;
		const NX = lons.length, NY = lats.length, phi = new Float64Array(NX), z = new Float64Array(NY);
		for (let i = 0; i < NX; i++) phi[i] = hpxPhi(lons[i]);
		for (let j = 0; j < NY; j++) z[j] = hpxZ(lats[j]);
		// 段＝頼まれた段（束に無ければ、それを満たす在る段）か、窓の 1 画素の細かさ（度→m）を満たす在る段
		let order = o.order != null ? hpxDemOrderFor(index, hpxDemPixelM(Math.max(index.minOrder, Math.min(index.maxOrder, o.order)), W)) : hpxDemOrderFor(index, (o.degPerTexel ?? 360) * M_DEG);
		// 窓が触れるタイルは、ここで全部まとめて頼む（2026-12-19）：行の束ごとに「足りない物を見つけて取る」だけだと、上から順に 1 枚ずつ往復を待つ
		//   （10° のセル 1 枚で 3〜4 往復＝往復 0.3 秒の回線で 2〜3 秒）。点の間隔はタイルの 1/4 以下・拾い漏れた物は下の標本化が取る
		const held = new Map<number, Entry | null>();
		const touched = (k: number): Set<number> => {
			const tileDeg = 58.6 / 2 ** k, ids = new Set<number>();
			const pick = (a: ArrayLike<number>, deg: ArrayLike<number>): Float64Array => { const L = a.length, n = Math.min(L, Math.max(5, Math.ceil(Math.abs(deg[L - 1] - deg[0]) / tileDeg * 4) + 1)); return Float64Array.from({ length: n }, (_, i) => a[n > 1 ? Math.round(i * (L - 1) / (n - 1)) : 0]); };
			hpxSampleAxes(npix => { ids.add(npix); return null; }, k, W, pick(phi, lons), pick(z, lats), true);
			return ids;
		};
		const fetchAll = (k: number): Promise<unknown> => Promise.all([...touched(k)].map(async n => { held.set(n, await entry(k, n, o.signal)); }));
		// その段が 1 枚も束に無い窓（日本の外の Norder 10・海の細かい段）は、在る段まで粗くする＝引き伸ばしを標本化しない。窓の 5×5 点で確かめる（無いタイルの照会は索引だけ＝中身は取らない）
		for (; order > index.minOrder; order = hpxDemStoredBelow(index, order - 1) ?? index.minOrder) {   // 窓に在るタイルが無い＝1 つ粗い「在る段」へ（間の段は見ない）
			const ids = new Set<number>();
			for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) ids.add(lonLatToNest(lons[Math.round(i * (NX - 1) / 4)], Math.max(-89.999, Math.min(89.999, lats[Math.round(j * (NY - 1) / 4)])), order));
			held.clear();
			const [es] = await Promise.all([Promise.all([...ids].map(n => entry(order, n, o.signal))), fetchAll(order)]);
			if (es.some(e => e?.stored)) break;
		}
		if (order <= index.minOrder) { held.clear(); await fetchAll(order); }
		// 標本化は 1 つずつ（並べると全部が最後に揃う＝手前のセルも遅れる）。行の束ごとに時間を見て、sliceMs を超えたらスレッドを手放す（render worker＝描画と同じスレッド）
		const data = new Float32Array(NX * NY), ROWS = 16;
		const run = async (): Promise<void> => {
			let t0 = performance.now(), budget = sliceMs;
			const need = new Set<number>(), shared = getter(order, need);
			const get = (npix: number): ArrayLike<number> | null | undefined => { const e = held.get(npix); return e !== undefined ? (e ? fullOf(e) : null) : shared(npix); };
			for (let j0 = 0; j0 < NY; j0 += ROWS) {
				const j1 = Math.min(NY, j0 + ROWS);
				for (let pass = 0; ; pass++) {
					hpxSampleAxes(get, order, W, phi, z, !!o.sea, data, j0, j1);
					if (!need.size) break;
					if (pass >= 3) throw new Error("hpx-dem: tiles did not arrive for this window");
					// 届いた物はこの窓が終わるまで手元に持つ（控えが小さいと、取った直後に LRU から落ちる）
					await Promise.all([...need].map(async n => { held.set(n, await entry(order, n, o.signal)); }));
					need.clear();
					t0 = performance.now();
				}
				// 手放して戻るまでが長い（描画が重い＝1 コマ待たされる）時は、その半分までは続けて計算する＝計算の取り分が 1/3 を切らない
				if (sliceMs > 0 && j1 < NY && performance.now() - t0 > budget) { const t1 = performance.now(); await yieldNow(); t0 = performance.now(); budget = Math.max(sliceMs, (t0 - t1) / 2); }
			}
		};
		const mine = queue.then(run, run);
		queue = mine.catch(() => {});
		await mine;
		return { data, order };
	}
	async function height(lon: number, lat: number, maxOrder: number | null = null): Promise<number> {
		const k = await finestOrder(lon, lat, maxOrder);
		if (k === null) return NaN;
		for (let pass = 0; pass < 3; pass++) {
			const need = new Set<number>(), v = hpxSamplePoint(getter(k, need), k, W, lon, lat);
			if (!need.size) return v;
			await Promise.all([...need].map(n => entry(k, n)));
		}
		return NaN;
	}
	function heightSync(lon: number, lat: number, maxOrder: number | null = null): number {
		if (!W) return NaN;
		// 手元の最も細かい「束に在る」段から。頼んだ事の無い段は飛ばして親へ・頼んだが未着＝NaN（待つ）
		for (let k = Math.min(topOrder, maxOrder ?? topOrder); k >= 0; k--) {
			const id = hpxId(k, lonLatToNest(lon, lat, k));
			if (!pend.has(id)) continue;
			const e = done.get(id);
			if (e === undefined) return NaN;
			if (!e) return NaN;
			if (!e.stored) continue;
			const v = hpxSamplePoint(getter(k, null), k, W, lon, lat);
			if (v === v) return v;
			// 縁の隣がまだ無い＝このタイルの画素だけで（最寄り）＝半画素のずれで済む
			const c = cellOf(k, e.npix), F = W * 2 ** k, h = fullOf(e)!;
			const px = pointXY(lon, lat, F), lx = Math.max(0, Math.min(W - 1, Math.floor(px[0]) - c.ix * W)), ly = Math.max(0, Math.min(W - 1, Math.floor(px[1]) - c.iy * W));
			return h[ly * W + lx];
		}
		return NaN;
	}
	async function mercatorTile(z: number, x: number, y: number, n = 256): Promise<{ h: Float32Array; n: number; order: number } | null> {
		const m = 2 ** z, lons = new Float64Array(n), lats = new Float64Array(n);
		for (let i = 0; i < n; i++) lons[i] = (x + (i + 0.5) / n) / m * 360 - 180;
		for (let j = 0; j < n; j++) { const t = Math.PI * (1 - 2 * (y + (j + 0.5) / n) / m); lats[j] = Math.atan(Math.sinh(t)) * 180 / Math.PI; }
		// 1 画素の実寸（度）＝メルカトルの画素は緯度の cos で縮む＝その分だけ粗い段で足りる（等面積タイルの得）
		const deg = 360 / (n * m) * Math.max(0.05, Math.cos(lats[n >> 1] * Math.PI / 180));
		const r = await sample(lons, lats, { degPerTexel: deg, sea: true });
		return { h: r.data, n, order: r.order };
	}
	const rtins = new Map<number, Rtin>();
	// 地面の面（1 枚）：角の格子と頂点ごとの誤差。メッシュ（mesh）と面の高さ（surfaceHeight）が同じ物を使う＝乗せる物が描く地面とずれない。作るのが重い（誤差は三角形の中を全部見る）ので控える
	// 地面の面：角の格子（h）。誤差表（err）は mesh() が頼まれた時だけ作る＝地面の 1 枚（patch）は誤差表も網も使わない（揃った格子を GPU が張る・2026-12-18）
	// h＝角の格子（W+1 角・NaN＝周りの 4 画素が全部穴）。anc＝穴の所の高さ（束に在る祖先を角の座標 X, Y〈0〜W〉で双一次）・穴が無い＝null。
	// 穴を CPU で埋めない（2026-12-18 Kenji「その通り！」）：前は穴のあるタイル（海岸＝画素の 4〜10 割が海）ごとに、束に無い段を 1 枚丸ごと 2 回引き伸ばしていた
	// ring＝角の格子の外側の 1 周（隣のタイルの画素で作った角・(W+3)² の外周）＝陰影の勾配を縁でも中央差分にする材料（2026-12-19 Kenji）。
	//   並び：上の行 (i＝−1〜W+1, j＝−1)・下の行 (j＝W+1)・左の列 (i＝−1, j＝0〜W)・右の列 (i＝W+1)。隣が無い・穴＝NaN
	interface Ground { h: Float32Array; ring: Float32Array; anc: ((X: number, Y: number) => number) | null; err: () => Float32Array }
	const grounds = new Map<string, Promise<Ground | null>>(), GROUNDS = lowMem ? 8 : 48;   // 24 → 48（2026-12-18）：地平線の入る画面は 1 画面で 20〜35 枚の地面を使う＝24 では、先読みの分に押されて今の画面の地面を作り直していた
	function ground(order: number, npix: number, exact = true): Promise<Ground | null> {
		const key = `${order}/${npix}/${exact ? 1 : 0}`, hit = grounds.get(key);
		if (hit) { grounds.delete(key); grounds.set(key, hit); return hit; }
		const p = (async (): Promise<Ground | null> => {
			const te = await entry(order, npix), th = te ? pxOf(te) : null;
			if (!th) return null;
			// 縁の外側の 1 画素＝隣のタイル（面をまたぐ時は向きが回る＝画素の番地で hpxWrap）。隣が無ければ自分の画素だけで角を作る
			const c = cellOf(order, npix), F = W * 2 ** order, pOrder = order + Math.log2(W), cell = { face: 0, ix: 0, iy: 0 };
			const whereF = (face: number, X: number, Y: number): [number, number] | null => {
				if (X < 0 || Y < 0 || X >= F || Y >= F) { const w = hpxWrap(pOrder, face, X, Y, cell); if (!w) return null; face = w.face; X = w.ix; Y = w.iy; }
				return [nestOf(order, face, Math.floor(X / W), Math.floor(Y / W)), (Y % W) * W + (X % W)];
			};
			const where = (X: number, Y: number): [number, number] | null => whereF(c.face, X, Y);
			const x0 = c.ix * W, y0 = c.iy * W, spots: [number, number][] = [];
			for (let i = -1; i <= W; i++) spots.push([x0 + i, y0 - 1], [x0 + i, y0 + W], [x0 - 1, y0 + i], [x0 + W, y0 + i]);
			const need = new Set<number>(); for (const [X, Y] of spots) { const w = where(X, Y); if (w && w[0] !== npix) need.add(w[0]); }
			// 冠の面どうしの境（北の 0〜3・南の 8〜11 が子午線で接する）は、隣の面の画素の格子がこの面の格子に対して折れている＝隣の画素で作った
			//   外の 1 周の角は「縁から 1 歩先」の所に無い。そこで中央差分を取ると位置（この面の 1 歩）と高さ（折れた先の角）が食い違い、
			//   面の境に沿って陰影の細い筋が出た（2026-12-21 月・Kenji「細線の直し」）。その角は、この面の座標を境の先へそのまま延ばした所
			//   （xyfToLonLat は面の外へも滑らかに延びる）の高さを、隣の面の画素の中心から双一次で取る＝本当に 1 歩先の高さ
			const kinked = (X: number, Y: number): boolean => {
				if ((c.face >> 2) === 1 || (X >= 0 && Y >= 0 && X < F && Y < F)) return false;
				const w = hpxWrap(pOrder, c.face, X, Y, cell); return !!w && w.face !== c.face && (w.face >> 2) === (c.face >> 2);
			};
			const kinks: { r: number; face: number; px: number; py: number }[] = [], LL = [0, 0];
			const ringAt = (r: number, i: number, j: number): void => {   // 外の 1 周の r 番目＝角 (i, j)（タイルの角の座標・0〜W の外）
				const cx = x0 + i, cy = y0 + j;
				if (cx >= 0 && cx <= F && cy >= 0 && cy <= F) return;
				if (!kinked(cx < 0 ? -1 : cx > F ? F : Math.min(cx, F - 1), cy < 0 ? -1 : cy > F ? F : Math.min(cy, F - 1))) return;
				xyfToLonLat(c.face, cx / F, cy / F, LL); const q = lonLatToXYF(LL[0], LL[1]), px = q.x * F - 0.5, py = q.y * F - 0.5;
				kinks.push({ r, face: q.face, px, py });
				for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { const w = whereF(q.face, Math.floor(px) + a, Math.floor(py) + b); if (w && w[0] !== npix) need.add(w[0]); }
			};
			for (let i = -1; i <= W + 1; i++) { ringAt(i + 1, i, -1); ringAt((W + 3) + i + 1, i, W + 1); }
			for (let j = 0; j <= W; j++) { ringAt(2 * (W + 3) + j, -1, j); ringAt(3 * (W + 3) + j, W + 1, j); }
			const nb = new Map<number, Float32Array | null>();
			await Promise.all([...need].map(async n => { const e = await entry(order, n).catch(() => null); nb.set(n, e ? pxOf(e) : null); }));
			const at = (X: number, Y: number): number => { const w = where(X, Y); if (!w) return NaN; const h = w[0] === npix ? th : nb.get(w[0]); return h ? h[w[1]] : NaN; };
			const row = (Y: number): Float32Array => Float32Array.from({ length: W }, (_, i) => at(x0 + i, Y)), col = (X: number): Float32Array => Float32Array.from({ length: W }, (_, i) => at(X, y0 + i));
			const edges: HpxEdges = { top: row(y0 - 1), bottom: row(y0 + W), left: col(x0 - 1), right: col(x0 + W), topLeft: at(x0 - 1, y0 - 1), topRight: at(x0 + W, y0 - 1), bottomLeft: at(x0 - 1, y0 + W), bottomRight: at(x0 + W, y0 + W) };
			const h = hpxCornerGrid(th, W, edges, NaN);
			// 外側の 1 周の角＝その角を囲む 4 画素（隣のタイルの 2 列目まで）の、在る物の平均（hpxCornerGrid の縁と同じ作り方）
			//   画素は 1 度ずつ引く（縁ごとに 2 列・角を 4 画素ずつ引くと同じ画素を 4 回引いた）
			const ring = new Float32Array(4 * (W + 3)), L = W + 4;
			const avg4 = (a: number, b: number, c: number, d: number): number => { let s = 0, n = 0; if (a === a) { s += a; n++; } if (b === b) { s += b; n++; } if (c === c) { s += c; n++; } if (d === d) { s += d; n++; } return n ? s / n : NaN; };
			const strip = (fix: number, horiz: boolean): Float32Array => { const o = new Float32Array(L); for (let k = 0; k < L; k++) o[k] = horiz ? at(x0 - 2 + k, y0 + fix) : at(x0 + fix, y0 - 2 + k); return o; };
			const t0 = strip(-2, true), t1 = strip(-1, true), b0 = strip(W, true), b1 = strip(W + 1, true), l0 = strip(-2, false), l1 = strip(-1, false), r0 = strip(W, false), r1 = strip(W + 1, false);
			// 角 (i, j) は画素 (i−1〜i, j−1〜j) の平均。strip の番号 k＝座標＋2
			for (let i = -1; i <= W + 1; i++) { ring[i + 1] = avg4(t0[i + 1], t0[i + 2], t1[i + 1], t1[i + 2]); ring[(W + 3) + i + 1] = avg4(b0[i + 1], b0[i + 2], b1[i + 1], b1[i + 2]); }
			for (let j = 0; j <= W; j++) { ring[2 * (W + 3) + j] = avg4(l0[j + 1], l0[j + 2], l1[j + 1], l1[j + 2]); ring[3 * (W + 3) + j] = avg4(r0[j + 1], r0[j + 2], r1[j + 1], r1[j + 2]); }
			for (const k of kinks) {   // 冠の境の先の角（上の kinked）＝延ばした所の高さ（隣の面の画素の双一次・穴が混ざれば穴＝縁から延ばす）
				const ix = Math.floor(k.px), iy = Math.floor(k.py), fx = k.px - ix, fy = k.py - iy, atF = (a: number, b: number): number => { const w = whereF(k.face, ix + a, iy + b); if (!w) return NaN; const t = w[0] === npix ? th : nb.get(w[0]); return t ? t[w[1]] : NaN; };
				ring[k.r] = (atF(0, 0) * (1 - fx) + atF(1, 0) * fx) * (1 - fy) + (atF(0, 1) * (1 - fx) + atF(1, 1) * fx) * fy;
			}
			let holes = false; for (let i = 0; i < h.length; i++) if (h[i] !== h[i]) { holes = true; break; }
			const anc = holes ? await ancOf(order, npix) : null;
			let r = rtins.get(W + 1); if (!r) rtins.set(W + 1, r = createRtin(W + 1));
			let err: Float32Array | null = null;
			// 網（mesh・試験と古い口）は穴を祖先で埋めた角で
			const filled = (): Float32Array => { if (!anc) return h; const f = Float32Array.from(h), G = W + 1; for (let i = 0; i < f.length; i++) if (f[i] !== f[i]) f[i] = anc(i % G, Math.floor(i / G)); return f; };
			return { h, ring, anc, err: () => err ??= (() => { const tg = hpxTangentGrid(filled(), W, c.face, c.ix, c.iy, 2 ** order); return rtinErrors(r!, tg.h, { exact, x: tg.x, y: tg.y }); })() };
		})();
		grounds.set(key, p);
		p.catch(() => { if (grounds.get(key) === p) grounds.delete(key); });
		for (const k of grounds.keys()) { if (grounds.size <= GROUNDS) break; grounds.delete(k); }
		return p;
	}
	async function mesh(order: number, npix: number, maxError: number, o: { skirt?: boolean; exact?: boolean } = {}): Promise<HpxDemMesh | null> {
		const g = await ground(order, npix, o.exact !== false);
		if (!g) return null;
		const err = g.err(), m = rtinMesh(rtins.get(W + 1)!, err, maxError);
		let h = g.h; if (g.anc) { h = Float32Array.from(h); const G = W + 1; for (let i = 0; i < h.length; i++) if (h[i] !== h[i]) h[i] = g.anc(i % G, Math.floor(i / G)); }
		return { order, npix, W, h, err, mesh: o.skirt === false ? m : rtinSkirt(m, W + 1), maxError };
	}
	// 番地 (order, npix) の地面が乗る「束に在るタイル」：自分か、在る所まで上がった祖先。祖先なら、その中の窓（一辺 W >> d）を切り出す
	async function groundOf(order: number, npix: number, maxOrder: number | null): Promise<{ k: number; anc: number; win: RtinWindow | null; g: Ground } | null> {
		const { index } = await load();
		W ||= index.width;
		let k = Math.max(index.minOrder, Math.min(order, index.maxOrder, maxOrder ?? index.maxOrder)), anc = Math.floor(npix / 4 ** (order - k));
		if (order < index.minOrder) return null;
		let e = await entry(k, anc);
		while (e && !e.stored && e.parent) { e = e.parent; k--; anc = hpxParent(anc); }
		if (!e) return null;
		const d = order - k;
		if (W >> d < 1) return null;   // 画素より細かい番地
		const g = await ground(k, anc);
		if (!g) return null;
		const c = cellOf(order, npix), size = W >> d;
		return { k, anc, win: d ? { x0: (c.ix % 2 ** d) * size, y0: (c.iy % 2 ** d) * size, size } : null, g };
	}
	// 地面の 1 枚の角の高さ（geoN² ＝描く側の格子の頂点と同じ値）。窓ごとに控える＝道・建物の高さ（surfaceHeights）を何度引いても作り直さない
	const GRID = 128, corners = new Map<string, { hc: Float32Array; n: number; step: number; x0: number; y0: number }>();
	function cornersOf(at: { k: number; anc: number; win: RtinWindow | null; g: Ground }): { hc: Float32Array; n: number; step: number; x0: number; y0: number } {
		const x0 = at.win ? at.win.x0 : 0, y0 = at.win ? at.win.y0 : 0, size = at.win ? at.win.size : W, key = `${at.k}/${at.anc}/${x0}/${y0}/${size}`, hit = corners.get(key);
		if (hit) { corners.delete(key); corners.set(key, hit); return hit; }
		const S = Math.min(GRID, size), n = S + 1, step = size / S, hc = new Float32Array(n * n), G = W + 1, h = at.g.h;
		for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const gx = x0 + i * step, gy = y0 + j * step, xi = Math.floor(gx), yi = Math.floor(gy), fx = gx - xi, fy = gy - yi, r = yi * G + xi;
			const v = fx || fy ? (h[r] * (1 - fx) + (fx ? h[r + 1] * fx : 0)) * (1 - fy) + (fy ? (h[r + G] * (1 - fx) + (fx ? h[r + G + 1] * fx : 0)) * fy : 0) : h[r];
			hc[j * n + i] = v === v ? v : at.g.anc ? at.g.anc(gx, gy) : 0; }   // 穴（海など）＝祖先の高さ
		const c = { hc, n, step, x0, y0 }; corners.set(key, c);
		for (const k of corners.keys()) { if (corners.size <= 96) break; corners.delete(k); }
		return c;
	}
	async function surfaceHeight(lon: number, lat: number, maxError: number, o: { order?: number | null; maxOrder?: number | null } = {}): Promise<number> {
		const { index } = await load();
		const order = o.order ?? Math.min(index.maxOrder, o.maxOrder ?? index.maxOrder);
		const at = await groundOf(order, lonLatToNest(lon, lat, order), o.maxOrder ?? null);
		if (!at) return NaN;
		const c = cellOf(at.k, at.anc), px = pointXY(lon, lat, W * 2 ** at.k);
		const cc = cornersOf(at), mx = (at.win ? at.win.size : W);
		const x = Math.min(mx, Math.max(0, px[0] - c.ix * W - cc.x0)), y = Math.min(mx, Math.max(0, px[1] - c.iy * W - cc.y0));
		void maxError; return rtinGridHeightAt(cc.hc, cc.n, x / cc.step, y / cc.step);
	}
	// 番地 (order, npix) のタイルに乗る点の束の高さ＝ベクタのタイル 1 枚の線の端点・建物の基準点を、そのタイルの地面（patch と同じ三角形）へ焼く口。
	// 地面は 1 度だけ引く。タイルの外へ少しはみ出た点（切り代）は、タイルの縁へ寄せて引く＝隣のタイルの地面と縁で同じ値。
	async function surfaceHeights(order: number, npix: number, lons: ArrayLike<number>, lats: ArrayLike<number>, maxError: number, o: { maxOrder?: number | null } = {}): Promise<Float32Array | null> {
		const at = await groundOf(order, npix, o.maxOrder ?? null);
		if (!at) return null;
		const c = cellOf(at.k, at.anc), n = Math.min(lons.length, lats.length), out = new Float32Array(n), side = W * 2 ** at.k;
		const cc = cornersOf(at); void maxError;
		const x0 = at.win ? at.win.x0 : 0, y0 = at.win ? at.win.y0 : 0, size = at.win ? at.win.size : W, max = at.win ? at.win.size : Infinity;
		for (let i = 0; i < n; i++) {
			const px = pointXY(lons[i], lats[i], side);
			const x = Math.min(x0 + size, Math.max(x0, px[0] - c.ix * W)), y = Math.min(y0 + size, Math.max(y0, px[1] - c.iy * W));
			out[i] = rtinGridHeightAt(cc.hc, cc.n, (x - x0) / cc.step, (y - y0) / cc.step);
		}
		return out;
	}
	async function patch(order: number, npix: number, maxError: number, o: { maxOrder?: number | null; skirt?: boolean; texSize?: number; quick?: boolean } = {}): Promise<HpxGroundPatch | null> {
		const at = await groundOf(order, npix, o.maxOrder ?? null);
		if (!at) return null;
		// 網も角ごとの経緯度も作らない：角の標高（16 bit）と、面の座標の粗い格子の位置（ctl・f64 で数十点）と、色と陰影の絵（tex）だけ（2026-12-18）
		// 角の数は道・建物の高さ（cornersOf）と同じ＝描く三角形と乗せる高さがぴったり合う
		const cc = cornersOf(at), N1 = cc.n, S = N1 - 1, c = cellOf(at.k, at.anc), n = 2 ** at.k, org = nestToLonLat(order, npix), ll = [0, 0];
		const C = hpxCtlN(S), CS = C - 1, ctl = new Float32Array(C * C * 2), CX = new Float64Array(C * C), CY = new Float64Array(C * C);
		for (let b = 0; b < C; b++) for (let a = 0; a < C; a++) {
			const gx = cc.x0 + (a / CS) * S * cc.step, gy = cc.y0 + (b / CS) * S * cc.step, r = b * C + a;
			xyfToLonLat(c.face, Math.min(1, Math.max(0, (c.ix + gx / W) / n)), Math.min(1, Math.max(0, (c.iy + gy / W) / n)), ll);
			CX[r] = wrap180(ll[0] - org[0]); CY[r] = ll[1] - org[1]; ctl[r * 2] = CX[r]; ctl[r * 2 + 1] = CY[r];
		}
		// 角の位置（勾配の向きだけに使う）＝ctl の升を逆対角で割った三角形の一次（GPU と同じ補い方・hpxCtlTri）
		const posAt = (i: number, j: number, out: number[]): void => {
			const u = (i / S) * CS, v = (j / S) * CS, a = Math.min(CS - 1, Math.floor(u)), b = Math.min(CS - 1, Math.floor(v)), r = b * C + a;
			out[0] = hpxCtlTri(CX[r], CX[r + 1], CX[r + C], CX[r + C + 1], u - a, v - b);
			out[1] = hpxCtlTri(CY[r], CY[r + 1], CY[r + C], CY[r + C + 1], u - a, v - b);
		};
		const tex = new Float32Array(N1 * N1 * 4); let hMin = Infinity, hMax = -Infinity;
		for (let r = 0; r < N1 * N1; r++) { const h = cc.hc[r]; tex[r * 4] = h; if (h < hMin) hMin = h; if (h > hMax) hMax = h; }
		// 勾配（東・北 m/m）：隣の角との中央差分（縁は片側）を、角 → 地面（m）の写像の逆で直す（面の格子は経緯度に対して斜め・極の面では回る）
		// 角の位置は 1 度ずつ求めて表に（前は角ごとに隣 4 つを求め直していた＝同じ値を 4 回）
		const PX = new Float64Array(N1 * N1), PY = new Float64Array(N1 * N1), T = [0, 0];
		for (let j = 0; j < N1; j++) for (let i = 0; i < N1; i++) { posAt(i, j, T); PX[j * N1 + i] = T[0]; PY[j * N1 + i] = T[1]; }
		for (let j = 0; j < N1; j++) for (let i = 0; i < N1; i++) {
			const r = j * N1 + i, i0 = i > 0 ? i - 1 : i, i1 = i < S ? i + 1 : i, j0 = j > 0 ? j - 1 : j, j1 = j < S ? j + 1 : j;
			const a = j * N1 + i0, b = j * N1 + i1, pp = j0 * N1 + i, q = j1 * N1 + i;
			const cl = Math.max(1e-6, Math.cos((org[1] + (PY[a] + PY[b]) / 2) * D2R));
			const ex = (PX[b] - PX[a]) * cl * M_DEG, nx = (PY[b] - PY[a]) * M_DEG, ey = (PX[q] - PX[pp]) * cl * M_DEG, ny = (PY[q] - PY[pp]) * M_DEG;
			const hx = tex[(j * N1 + i1) * 4] - tex[(j * N1 + i0) * 4], hy = tex[(j1 * N1 + i) * 4] - tex[(j0 * N1 + i) * 4], det = ex * ny - ey * nx;
			if (Math.abs(det) > 1e-9) { tex[r * 4 + 1] = (hx * ny - hy * nx) / det; tex[r * 4 + 2] = (hy * ex - hx * ey) / det; }
		}
		const q = hpxQuantHeights(cc.hc, hMin, hMax);
		// 陰影・段彩の材料：標高の束の格子（W+1 角）のこのタイルの窓をそのままの細かさで（角の格子は 128 升まで間引いている＝細かい陰影はこちらから）
		// 外側に 1 周足す（(FN+2)²・hf の (i, j) は窓の角 (i−1, j−1)）＝GPU が縁の角でも ±1 歩の中央差分で勾配を取る（2026-12-19 Kenji「隣のタイルの 1 列を使って」）。
		//   窓の外の 1 周は、窓がタイルの中なら同じ地面の角・タイルの縁なら隣のタイルの画素で作った角（ring）。隣が無い所（面の角など）は縁と内の 1 歩から一次に延ばす
		const fx0 = at.win ? at.win.x0 : 0, fy0 = at.win ? at.win.y0 : 0, fs = at.win ? at.win.size : W, FN = fs + 1, FP = FN + 2, G = W + 1, gh = at.g.h, rg = at.g.ring, hfF = new Float32Array(FP * FP);
		const ext = (X: number, Y: number): number => {
			if (X >= 0 && X <= W && Y >= 0 && Y <= W) return gh[Y * G + X];
			if (Y === -1) return rg[X + 1]; if (Y === W + 1) return rg[(W + 3) + X + 1];
			return X === -1 ? rg[2 * (W + 3) + Y] : rg[3 * (W + 3) + Y];
		};
		let fMin = Infinity, fMax = -Infinity;
		for (let j = 0; j < FN; j++) { const r0 = (fy0 + j) * G + fx0, o0 = (j + 1) * FP + 1; for (let i = 0; i < FN; i++) { const v = gh[r0 + i]; hfF[o0 + i] = v; if (v < fMin) fMin = v; if (v > fMax) fMax = v; } }
		const out1 = (i: number, j: number, ei: number, ej: number): void => {   // (i, j)＝外の 1 周の窓の角・(ei, ej)＝その内側の縁の角
			let v = ext(fx0 + i, fy0 + j);
			if (v !== v) { const e = ext(fx0 + ei, fy0 + ej), n = ext(fx0 + 2 * ei - i, fy0 + 2 * ej - j); v = e === e ? (n === n ? 2 * e - n : e) : NaN; }   // 縁が穴＝穴のまま（祖先）
			hfF[(j + 1) * FP + i + 1] = v; if (v < fMin) fMin = v; if (v > fMax) fMax = v;
		};
		for (let i = -1; i <= FN; i++) { const ei = Math.min(Math.max(i, 0), FN - 1); out1(i, -1, ei, 0); out1(i, FN, ei, FN - 1); }
		for (let j = 0; j < FN; j++) { out1(-1, j, 0, j); out1(FN, j, FN - 1, j); }
		const fq = hpxQuantHeights(hfF, fMin, fMax);   // 穴（NaN）は min/max に入らない（比較が偽）
		// hf の穴の所＝祖先の格子（この窓を祖先の 1 画素ほどの細かさで）。GPU が穴の画素だけ読む
		let hfA: Uint16Array | undefined, hfAN = 0, hfABase = 0, hfAStep = 1;
		if (fq.holes && at.g.anc) {
			const sA = 2 ** (at.k - Math.max(0, at.k - 2)); hfAN = Math.max(2, Math.ceil(fs / sA) + 1);
			const af = new Float32Array(hfAN * hfAN), st = fs / (hfAN - 1); let aMin = Infinity, aMax = -Infinity;
			for (let b = 0; b < hfAN; b++) for (let a = 0; a < hfAN; a++) { const v = at.g.anc(fx0 + a * st, fy0 + b * st); af[b * hfAN + a] = v; if (v < aMin) aMin = v; if (v > aMax) aMax = v; }
			const aq = hpxQuantHeights(af, aMin, aMax); hfA = aq.hq; hfABase = aq.hBase; hfAStep = aq.hStep;
		}
		return { order, npix, demOrder: at.k, origin: [org[0], org[1]], hq: q.hq, hBase: q.hBase, hStep: q.hStep, geoN: N1, ctl, ctlN: C, skirt: o.skirt !== false, nTri: 2 * S * S, hMin, hMax, maxError, tex: f32ToF16(tex), texN: N1,
			hf: fq.hq, hfN: FN, hfBase: fq.hBase, hfStep: fq.hStep, ...(hfA ? { hfA, hfAN, hfABase, hfAStep } : {}) };
	}
	// 常駐・先読み（作った時に始める・失敗しても普段の読み方に戻るだけ）。常駐の段は全部（12×4^k 枚）・先読みは常駐が揃ってから
	if (PIN >= 0 || WARM >= 0) (async () => {
		const { index } = await load();
		ixNow ??= index;
		const all = (k: number): number[] => Array.from({ length: 12 * 4 ** k }, (_, i) => i);
		for (let k = index.minOrder; k <= Math.min(PIN, index.maxOrder); k++) {
			if (!hpxDemStored(index, k)) continue;
			const got = await Promise.all(all(k).map(i => entry(k, i).catch(() => null)));
			pinned += got.filter(Boolean).length;
		}
		if (WARM < index.minOrder || WARM > index.maxOrder || WARM <= PIN || !hpxDemStored(index, WARM)) return;
		const p = peers, n = p && p.ports.length > 1 ? p.ports.length : 1;
		const mine = all(WARM).filter(i => n === 1 || hpxDemHome(WARM, i, n) === p!.me);
		if (mine.length * index.width * index.width * 4 > BUDGET * 0.6) return;   // 控えに収まらない＝読んでもすぐ追い出す
		for (let j = 0; j < mine.length; j += 8) {   // 8 枚ずつ＝見ている所の頼みを長く塞がない
			const got = await Promise.all(mine.slice(j, j + 8).map(i => entry(WARM, i).catch(() => null)));
			warmed += got.filter(Boolean).length;
		}
	})().catch(() => {});
	return {
		rawTile: async (order, npix) => { const e = await entry(order, npix); return e && e.stored ? e.raw : null; },
		index: async () => (await load()).index, tile, tileSync, finestOrder, sample, sampleNow, height, heightSync, mercatorTile, mesh, surfaceHeight, surfaceHeights, patch,
		stats: () => ({ tiles: done.size, fetched, missing, failed, bytesIn, cacheBytes, ...(PIN >= 0 || WARM >= 0 ? { pinned, warmed } : {}) }),
		clear() { pend.clear(); done.clear(); grounds.clear(); cacheBytes = 0; },
	};
}
// ── 復号済みを worker の間で分け合う（2026-12-18・東村山 z16.7・75° の実測：通しで 529 回の復号のうち違うタイルは 169 枚＝7 割がやり直し。
//    控えを無限にしても初回は 152 回／96 枚＝4 本の worker がそれぞれ親の段〔N3・N5・N7〕と隣のタイルを自分で復号していた）──
// 決まり：標高タイル 1 枚の「持ち場」は番地で決まる 1 本（hpxDemHome・共通の列の振り分けと同じ式）。復号するのは持ち場だけ。ほかの worker は持ち場に頼んで、復号した値を借りる。
// 借りる物＝復号した値そのもの（SharedArrayBuffer が使える頁では同じメモリー・使えなければ写し＝それでも 1 枚 30 ms の復号より 2 桁軽い）。
// 持ち場が答えない（止まった・15 秒）時は自分で読む＝前の動きに戻るだけ。
/** 持ち場の決め方：Norder 7 の祖先の番地（それより粗い段はその番地）を散らして worker の番号に（2026-12-11・5 だと見える範囲の標高が 1〜2 本に寄って詰まった） */
const DEM_HOME_L = 7;
export function hpxDemHome(order: number, npix: number, n: number): number {
	const a = order >= DEM_HOME_L ? Math.floor(npix / 4 ** (order - DEM_HOME_L)) : npix * 4 ** (DEM_HOME_L - order);
	// 散らし方（2026-12-18）：前の「a × 2654435761 の下位」は、粗い段（a が 256 の倍数）が全部 0 番の worker に落ちた＝上位まで混ぜる
	let h = Math.imul((a % 4294967296) ^ Math.floor(a / 4294967296), 0x9E3779B1); h ^= h >>> 16; h = Math.imul(h, 0x85EBCA6B); h ^= h >>> 13;
	return (h >>> 0) % n;
}
interface PeerWant { t: "want"; rid: number; key: string; order: number; npix: number }
interface PeerHave { t: "have"; rid: number; raw: Float32Array | null; err?: true }
let peers: { me: number; ports: (MessagePort | null)[] } | null = null, peerSeq = 0;
const peerWait = new Map<number, (raw: Float32Array | null | undefined) => void>();
/** この worker の番号（me）と、仲間の worker への口（番号順・自分の所は null）を渡す。共通の列（pipeline.ts）が worker ごとに 1 度呼ぶ */
export function setHpxDemPeers(me: number, ports: (MessagePort | null)[]): void {
	peers = { me, ports };
	for (const port of ports) if (port) port.onmessage = (e: MessageEvent<PeerWant | PeerHave>) => {
		const m = e.data;
		if (m.t === "have") { const w = peerWait.get(m.rid); if (w) { peerWait.delete(m.rid); w(m.err ? undefined : m.raw); } return; }
		const d = sharedHpxDem(m.key);
		(d.rawTile ? d.rawTile(m.order, m.npix) : Promise.reject(new Error("no rawTile"))).then(
			raw => port.postMessage({ t: "have", rid: m.rid, raw } satisfies PeerHave),
			() => port.postMessage({ t: "have", rid: m.rid, raw: null, err: true } satisfies PeerHave));
	};
}
/** 持ち場が別の worker なら、そこから借りる。Float32Array＝借りた・null＝束に無い（持ち場が確かめた）・undefined＝借りられない（自分が持ち場・仲間が居ない・答えが来ない） */
function borrowHpxDem(key: string, order: number, npix: number): Promise<Float32Array | null | undefined> {
	const p = peers;
	if (!p || p.ports.length < 2) return Promise.resolve(undefined);
	const home = hpxDemHome(order, npix, p.ports.length), port = home === p.me ? null : p.ports[home];
	if (!port) return Promise.resolve(undefined);
	return new Promise(res => {
		const rid = ++peerSeq, timer = setTimeout(() => { if (peerWait.delete(rid)) res(undefined); }, 15000);
		peerWait.set(rid, raw => { clearTimeout(timer); res(raw); });
		port.postMessage({ t: "want", rid, key, order, npix } satisfies PeerWant);
	});
}
/** 復号した値を、貸せる形に（仲間が居て SharedArrayBuffer が使える時だけ、共有のメモリーへ移す＝貸しても写しが増えない） */
function lendable(r: Float32Array): Float32Array {
	if (!peers || peers.ports.length < 2 || typeof SharedArrayBuffer === "undefined" || !(globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated) return r;
	const s = new Float32Array(new SharedArrayBuffer(r.byteLength)) as unknown as Float32Array;
	s.set(r);
	return s;
}

/** 箱でならす（端は端の値で延ばす）：n 本の線（線の頭は j*lineStride）を、線の中の歩幅 stride・長さ L で、半径 r の移動平均に置き換える */
function boxBlur(a: Float32Array, L: number, n: number, r: number, stride: number, lineStride: number): void {
	const tmp = new Float32Array(L), w = 2 * r + 1;
	for (let j = 0; j < n; j++) {
		const o = j * lineStride, at = (i: number): number => a[o + Math.min(L - 1, Math.max(0, i)) * stride];
		let sum = 0;
		for (let i = -r; i <= r; i++) sum += at(i);
		for (let i = 0; i < L; i++) { tmp[i] = sum / w; sum += at(i + r + 1) - at(i - r); }
		for (let i = 0; i < L; i++) a[o + i * stride] = tmp[i];
	}
}
// 経緯度 → 面の中の画素の座標（F＝面の一辺の画素数）
const _xyf = { face: 0, x: 0, y: 0 };
function pointXY(lon: number, lat: number, F: number): [number, number] { lonLatToXYF(lon, lat, _xyf); return [_xyf.x * F, _xyf.y * F]; }

// 同じ置き場の読み口は 1 つを分け合う（main＝1 点の標高と陰影・worker＝地形のセル。スレッドごとに 1 つ）＝同じタイルを 2 度取らない
const shared = new Map<string, HpxDem>();
let sharedFactory: ((baseUrl: string, opts: Omit<HpxDemOptions, "baseUrl">) => HpxDem | null) | null = null;
/** このスレッドの「分け合う読み口」の作り方を差し替える（null＝既定へ戻す）。描画のスレッドが、復号と標本化を別の worker に任せる窓口（hpxground-remote.ts の hpxDemOfRemote）を返す。
 *  null を返した置き場は既定（このスレッドで読む）。既に作った読み口は替わらない＝最初に使う前に呼ぶ */
export function setSharedHpxDemFactory(fn: ((baseUrl: string, opts: Omit<HpxDemOptions, "baseUrl">) => HpxDem | null) | null): void { sharedFactory = fn; }
/** このスレッドで作る「分け合う読み口」の控えの予算（バイト・null＝既定）。頁の main は 1 点の標高だけを読む（陰影の材料は ground worker）＝小さくてよい（2026-12-03） */
let sharedBudget: number | null = null;
export function setSharedHpxDemBudget(bytes: number | null): void { sharedBudget = bytes != null && bytes > 0 ? bytes : null; }
export function sharedHpxDem(baseUrl: string, opts: Omit<HpxDemOptions, "baseUrl"> = {}): HpxDem {
	const k = baseUrl.replace(/\/?$/, "/");
	let d = shared.get(k);
	if (!d) { const o = opts.cacheBytes == null && sharedBudget != null ? { ...opts, cacheBytes: sharedBudget } : opts; shared.set(k, d = sharedFactory?.(k, o) ?? createHpxDem({ ...o, baseUrl: k, shareKey: k })); }
	return d;
}
// 段飛ばしの束（minOrder 1）で Norder 0 の絵を子 4 枚の平均から組む口（引いた世界の段彩・2026-12-11）
export { hpxParentDem } from "./healpixdem.ts";
