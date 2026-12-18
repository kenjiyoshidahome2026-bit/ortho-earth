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
import { hpxCornerGrid, createRtin, rtinErrors, rtinMesh, rtinSkirt, rtinHeightAt } from "./hpxrtin.ts";
import type { HpxEdges, Rtin, RtinMesh, RtinWindow } from "./hpxrtin.ts";

/** 目録（index.json）のうち読む分 */
export interface HpxDemIndex { minOrder: number; maxOrder: number; /** 親との差の起点の段（これ以下の段は予測なし＝高さそのもの・見渡し用の Norder 0・1 を足した束は 2）。目録に無ければ minOrder */ rootOrder: number; width: number; attribution: string | null; made: string | null; source: string | null; fine: { minOrder: number; unit: number } | null; /** 細かい段（maxOrder）を抜いた区画＝その段の祖先 order の番号（2026-12-12 人の入らない平らな所・描き手が境をぼかす）。無い＝null */ absent: { order: number; cells: Set<number> } | null; /** 持つ段の間隔（目録の orderStep・段飛ばしの束＝2・hpxd 版 3）。minOrder から step おきの段だけが束に在り、間の段は引き伸ばしで出す */ step: number; faces: { face: number; file: string; bytes: number }[]; bytes: number }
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
}
/** 1 枚（番地で引いた答え）：h＝W×W（m・行優先・列＝ix・行＝iy・無い画素は埋め済み）・stored＝束に在った（偽＝親の引き伸ばし）・order/npix＝頼んだ番地 */
export interface HpxDemTile { order: number; npix: number; h: Float32Array; stored: boolean; W: number }
/** RTIN のメッシュ（1 枚）：h＝(W+1)² の角の格子（m・縁は隣のタイルと同じ値）・mesh＝三角形（格子の座標）・err＝頂点ごとの誤差（rtinHeightAt がそのまま使う） */
export interface HpxDemMesh { order: number; npix: number; W: number; h: Float32Array; err: Float32Array; mesh: RtinMesh & { skirt?: Uint8Array; nSkirtTri?: number }; maxError: number }
/** 地面の 1 枚：origin＝タイルの中心（[経度, 緯度]・ベクタのタイルの原点と同じ）・pos＝頂点ごとの (経度の差, 緯度の差, 標高 m)・grad＝頂点ごとの勾配（東, 北・m/m＝陰影用）・
 *  skirt＝垂らす頂点の印・idx＝三角形（前の nTri 枚が地面・後ろの nSkirtTri 枚がスカート）・demOrder＝使った標高の段 */
export interface HpxGroundPatch { order: number; npix: number; demOrder: number; origin: [number, number]; pos: Float32Array; grad: Float32Array; /** 頂点の、色と陰影の絵（tex）の上の位置（0〜1） */ uv: Float32Array; skirt: Uint8Array; idx: Uint32Array; nTri: number; nSkirtTri: number; hMin: number; hMax: number; maxError: number; /** 色と陰影の絵：texN² の角・rgba16float の生の値（標高 m・勾配 東・北・0） */ tex: Uint16Array; texN: number; /** 仮の地面（隣のタイルを待たずに縁を外挿）から作った＝groundFirm を待って作り直す */ soft?: boolean }
export interface HpxDemStats { tiles: number; fetched: number; missing: number; failed: number; bytesIn: number; cacheBytes: number }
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
	/** surfaceHeights と同じ高さ＋仮の地面（隣のタイルを待たずに縁を外挿した物）から引いたか。soft の時は groundFirm を待って引き直す */
	groundHeights?(order: number, npix: number, lons: ArrayLike<number>, lats: ArrayLike<number>, maxError: number, opts?: { maxOrder?: number | null }): Promise<{ h: Float32Array; soft: boolean } | null>;
	/** 番地の地面が本当の地面（隣が着いて作り直した物）になったら終わる */
	groundFirm?(order: number, npix: number, maxOrder?: number | null): Promise<void>;
	patch(order: number, npix: number, maxError: number, opts?: { maxOrder?: number | null; skirt?: boolean; /** 色と陰影の絵の一辺（既定 128） */ texSize?: number }): Promise<HpxGroundPatch | null>;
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
	const lm = hpxLatMismatch((i as { lat?: unknown }).lat); if (lm) throw new Error("hpx-dem: " + lm);   // 緯度の版（geodetic／authalic）が違う束は読まない
	const ro = (i as { rootOrder?: unknown }).rootOrder, rootOrder = Number.isInteger(ro) ? Math.max(i.minOrder!, Math.min(i.maxOrder!, ro as number)) : i.minOrder!;
	return { minOrder: i.minOrder!, maxOrder: i.maxOrder!, rootOrder, width: W!, attribution: typeof i.attribution === "string" ? i.attribution : null, made: i.made ?? null, source: i.source ?? null,
		fine: i.fine && Number.isInteger(i.fine.minOrder) ? { minOrder: i.fine.minOrder!, unit: i.fine.unit ?? 1 } : null, absent: (() => { const a = (i as { absent?: { order?: unknown; cells?: unknown } }).absent; return a && Number.isInteger(a.order) && Array.isArray(a.cells) ? { order: a.order as number, cells: new Set(a.cells as number[]) } : null; })(), step: Number.isInteger((i as { orderStep?: unknown }).orderStep) && (i as { orderStep: number }).orderStep >= 1 ? (i as { orderStep: number }).orderStep : 1, faces: i.faces.map(f => ({ face: f.face, file: f.file, bytes: f.bytes ?? 0 })), bytes: i.bytes ?? i.faces.reduce((s, f) => s + (f.bytes ?? 0), 0) };
}
/** @deprecated 束の定義を見ない目安（Norder k ≒ z − 2.6）。束に在る段は hpxDemOrderFor(index, hpxDemMPerPxOfZoom(z)) で選ぶ（2026-12-16・core の中ではもう使わない） */
/** 面 1 枚（全球の 1/12）と同じ面積の正方形の辺（m）＝tilegrid.ts と同じ値 */
const HPX_SIDE0_M = 6371008.8 * Math.sqrt(Math.PI / 3);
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
export const hpxDemMPerPxOfZoom = (z: number): number => 40075016.686 / 512 / 2 ** z;
/** タイル単位の地面の「許す誤差」（m）＝その段の 1 画素（タイルの辺 ÷ 標高の幅）の errorPx 倍・下限 minErrorM。
 *  地面（hpxground.ts）と、高さを焼く側（hpxbuild.ts）が同じ式を使う＝同じ番地なら同じ三角形の面 */
export function hpxGroundError(order: number, width: number, errorPx = 1.5, minErrorM = 1): number { return Math.max(minErrorM, HPX_SIDE0_M / 2 ** order / (width || 512) * errorPx); }
/** 三角形の誤差を測る格子＝タイルの中心の接平面の座標（m）：h＝標高 ＋ 球の丸み（接平面からの高さ R·(cos θ − 1)）・x, y＝接平面の上の水平の位置。
 *  三角形は 3 次元の平らな板（球の弦）なので、標高だけで誤差を測ると、①粗い段の大きな三角形が球より大きく沈み（Norder 4 の 1 辺で約 6 km）
 *  遠くの地面が下げたアトラスの地形の下に潜って窓の縁が線で出た ②極に接するタイルの縁（経緯度で大きく曲がる）が角を結ぶ弦になり、細かい隣の縁の頂点と
 *  水平に食い違って T 字の隙間が開いた（極で Norder 6 の縁が 8 km ずれる・傾けた南極の手前と地平線の楔・2026-12-04 実機）。
 *  頂点の高さ（描く値）は変えない＝誤差の物差しだけ。返す h, x, y を rtinErrors に渡す */
export function hpxTangentGrid(h: Float32Array, W: number, face: number, ix: number, iy: number, n: number, R = 6371008.8): { h: Float32Array; x: Float64Array; y: Float64Array } {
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

const D2R = Math.PI / 180, M_DEG = 111319.49079327357, wrap180 = (d: number): number => d > 180 ? d - 360 : d < -180 ? d + 360 : d;
const inflateRaw = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
/** 表示用の引き伸ばしの丸め（1/64 m）＝整数 m に丸めると、何段も引き伸ばした海や平野に 1 m の段の縞が出る。予測（復号）の方は符号化と同じ丸めのまま */
const SMOOTH_DIV = 64;

// 控えの 1 枚：raw＝復号した値（NaN＝無い画素・予測の元＝符号化と同じ物）・full＝無い画素を親で埋めた物（表示・標本化用。NaN が無ければ raw と同じ配列）
interface Entry { order: number; npix: number; stored: boolean; raw: Float32Array | null; full: Float32Array | null | undefined; parent: Entry | null; size: number }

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
		const cell = { face: 0, ix: 0, iy: 0 };
		const raw: HpxDemRawFetcher = (order, npix, signal) => { const c = cellOf(order, npix, cell), u = files.get(c.face); return u ? fetchPMTilesAt(u, order, c.ix, c.iy, signal) : Promise.resolve(null); };
		return { index, raw };
	})().catch(e => { idxP = null; throw e; });

	// 控え：鍵＝UNIQ。Promise を持つ（並行の頼みは 1 回の取得）。届いた物は done にも（同期の読み）。挿入順 LRU＝当たったら末尾へ
	const pend = new Map<number, Promise<Entry | null>>(), done = new Map<number, Entry | null>();
	let cacheBytes = 0, fetched = 0, missing = 0, failed = 0, bytesIn = 0, W = 0, topOrder = 0;
	let ABS: { order: number; cells: Set<number> } | null = null;   // 細かい段を抜いた区画（目録の absent）
	const touch = (id: number): void => { const e = done.get(id); if (e !== undefined) { done.delete(id); done.set(id, e); } };
	const evict = (keep: number): void => { for (const [k, e] of done) { if (cacheBytes <= BUDGET || k === keep) break; done.delete(k); pend.delete(k); cacheBytes -= e?.size ?? 0; } };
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
				return { order, npix, stored: true, raw: lent, full: undefined, parent: par, size: lent.byteLength + 64 };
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

	async function finestOrder(lon: number, lat: number, maxOrder: number | null = null): Promise<number | null> {
		const { index } = await load();
		const k = Math.max(index.minOrder, Math.min(index.maxOrder, maxOrder ?? index.maxOrder));
		let e = await entry(k, lonLatToNest(lon, lat, k));
		while (e && !e.stored) e = e.parent;
		return e ? e.order : null;
	}
	async function sample(lons: ArrayLike<number>, lats: ArrayLike<number>, o: { order?: number; degPerTexel?: number; sea?: boolean; signal?: AbortSignal | null } = {}): Promise<{ data: Float32Array; order: number }> {
		const { index } = await load();
		W ||= index.width;
		const NX = lons.length, NY = lats.length, phi = new Float64Array(NX), z = new Float64Array(NY);
		for (let i = 0; i < NX; i++) phi[i] = hpxPhi(lons[i]);
		for (let j = 0; j < NY; j++) z[j] = hpxZ(lats[j]);
		// 段＝頼まれた段（束に無ければ、それを満たす在る段）か、窓の 1 画素の細かさ（度→m）を満たす在る段
		let order = o.order != null ? hpxDemOrderFor(index, hpxDemPixelM(Math.max(index.minOrder, Math.min(index.maxOrder, o.order)), W)) : hpxDemOrderFor(index, (o.degPerTexel ?? 360) * M_DEG);
		// その段が 1 枚も束に無い窓（日本の外の Norder 10・海の細かい段）は、在る段まで粗くする＝引き伸ばしを標本化しない。窓の 5×5 点で確かめる（無いタイルの照会は索引だけ＝中身は取らない）
		for (; order > index.minOrder; order = hpxDemStoredBelow(index, order - 1) ?? index.minOrder) {   // 窓に在るタイルが無い＝1 つ粗い「在る段」へ（間の段は見ない）
			const ids = new Set<number>();
			for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) ids.add(lonLatToNest(lons[Math.round(i * (NX - 1) / 4)], Math.max(-89.999, Math.min(89.999, lats[Math.round(j * (NY - 1) / 4)])), order));
			const es = await Promise.all([...ids].map(n => entry(order, n, o.signal)));
			if (es.some(e => e?.stored)) break;
		}
		// 標本化は 1 つずつ（並べると全部が最後に揃う＝手前のセルも遅れる）。行の束ごとに時間を見て、sliceMs を超えたらスレッドを手放す（render worker＝描画と同じスレッド）
		const data = new Float32Array(NX * NY), ROWS = 16;
		const run = async (): Promise<void> => {
			let t0 = performance.now(), budget = sliceMs;
			const held = new Map<number, Entry | null>(), need = new Set<number>(), shared = getter(order, need);
			const get = (npix: number): ArrayLike<number> | null | undefined => { const e = held.get(npix); return e !== undefined ? (e ? fullOf(e) : null) : shared(npix); };
			for (let j0 = 0; j0 < NY; j0 += ROWS) {
				const j1 = Math.min(NY, j0 + ROWS);
				for (let pass = 0; ; pass++) {
					hpxSampleAxes(get, order, W, phi, z, !!o.sea, data, j0, j1);
					if (!need.size) break;
					// 要るタイルは回るたびに見つかる（1 枚が届くと、その縁の先の隣が要ると分かる）＝窓が触るタイルは限りがあるので、回数は余裕を持って止める。
					//   3 回では、控えが空の時に 3 回目でまだ 2 枚見つかる窓があった（2026-12-18・アルプス z11.5：地面が隣を待たなくなり、隣が先に控えへ入らなくなって表に出た）
					if (pass >= 8) throw new Error("hpx-dem: tiles did not arrive for this window");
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
	// soft＝隣のタイルがまだ無く、縁の外側の 1 画素を自分の画素から外挿して作った仮の地面。firm＝隣が着いて作り直した本当の地面（着いたら控えも差し替わる）。
	// 2026-12-18：引く（ズームアウト）と粗い段の地面が次々に要る＝1 枚ごとに隣の 8 枚の取得と復号を待っていた（M1 の実測：中央 0.35〜0.74 秒・遅い 1 割は 1.2〜1.8 秒）。
	// 隣が要るのは縁の 1 画素だけ＝内側は仮も本当も同じ値。Kenji「隣が来るまでは外挿で計算し、着いてから差し替える」
	interface Ground { h: Float32Array; err: Float32Array; soft?: boolean; firm?: Promise<Ground | null> }
	const grounds = new Map<string, Promise<Ground | null>>(), GROUNDS = lowMem ? 8 : 48;   // 24 → 48（2026-12-18）：地平線の入る画面は 1 画面で 20〜35 枚の地面を使う＝24 では、先読みの分に押されて今の画面の地面を作り直していた
	function ground(order: number, npix: number, exact = true): Promise<Ground | null> {
		const key = `${order}/${npix}/${exact ? 1 : 0}`, hit = grounds.get(key);
		if (hit) { grounds.delete(key); grounds.set(key, hit); return hit; }
		const p = (async (): Promise<Ground | null> => {
			const t = await tile(order, npix);
			if (!t) return null;
			// 縁の外側の 1 画素＝隣のタイル（面をまたぐ時は向きが回る＝画素の番地で hpxWrap）。隣が無ければ自分の画素だけで角を作る
			const c = cellOf(order, npix), F = W * 2 ** order, pOrder = order + Math.log2(W), cell = { face: 0, ix: 0, iy: 0 };
			const where = (X: number, Y: number): [number, number] | null => {
				let face = c.face;
				if (X < 0 || Y < 0 || X >= F || Y >= F) { const w = hpxWrap(pOrder, face, X, Y, cell); if (!w) return null; face = w.face; X = w.ix; Y = w.iy; }
				return [nestOf(order, face, Math.floor(X / W), Math.floor(Y / W)), (Y % W) * W + (X % W)];
			};
			const x0 = c.ix * W, y0 = c.iy * W, spots: [number, number][] = [];
			for (let i = -1; i <= W; i++) spots.push([x0 + i, y0 - 1], [x0 + i, y0 + W], [x0 - 1, y0 + i], [x0 + W, y0 + i]);
			const need = new Set<number>(); for (const [X, Y] of spots) { const w = where(X, Y); if (w && w[0] !== npix) need.add(w[0]); }
			let r = rtins.get(W + 1); if (!r) rtins.set(W + 1, r = createRtin(W + 1));
			const rt = r;
			const make = (nb: Map<number, Float32Array | null> | null): Ground => {
				// nb＝隣のタイルの画素（無い隣は自分の画素だけで角を作る）。null＝隣を待たない仮の地面：縁の外側は自分の 2 画素から直線で外挿
				const own = (X: number, Y: number): number => t.h[(Y - y0) * W + (X - x0)];
				const ext = (X: number, Y: number): number => {
					const cx = Math.min(x0 + W - 1, Math.max(x0, X)), cy = Math.min(y0 + W - 1, Math.max(y0, Y));   // 縁の画素
					const ix = cx + (X < x0 ? 1 : X >= x0 + W ? -1 : 0), iy = cy + (Y < y0 ? 1 : Y >= y0 + W ? -1 : 0);   // その 1 つ内側
					const a = own(cx, cy), b = own(ix, iy);
					return a === a ? (b === b ? 2 * a - b : a) : NaN;
				};
				const at = nb ? (X: number, Y: number): number => { const w = where(X, Y); if (!w) return NaN; const h = w[0] === npix ? t.h : nb.get(w[0]); return h ? h[w[1]] : NaN; }
					: (X: number, Y: number): number => where(X, Y) ? ext(X, Y) : NaN;
				const row = (Y: number): Float32Array => Float32Array.from({ length: W }, (_, i) => at(x0 + i, Y)), col = (X: number): Float32Array => Float32Array.from({ length: W }, (_, i) => at(X, y0 + i));
				const edges: HpxEdges = { top: row(y0 - 1), bottom: row(y0 + W), left: col(x0 - 1), right: col(x0 + W), topLeft: at(x0 - 1, y0 - 1), topRight: at(x0 + W, y0 - 1), bottomLeft: at(x0 - 1, y0 + W), bottomRight: at(x0 + W, y0 + W) };
				const h = hpxCornerGrid(t.h, W, edges, 0);
				const tg = hpxTangentGrid(h, W, c.face, c.ix, c.iy, 2 ** order);
				return { h, err: rtinErrors(rt, tg.h, { exact, x: tg.x, y: tg.y }) };
			};
			// 隣がもう手元に在る（復号済み）＝待たずに本当の地面
			const have = new Map<number, Float32Array | null>(); let all = true;
			for (const n of need) { const e = tileSync(order, n); if (e === undefined) { all = false; break; } have.set(n, e ? e.h : null); }
			if (all) return make(have);
			const firm = (async (): Promise<Ground | null> => {
				const nb = new Map<number, Float32Array | null>();
				await Promise.all([...need].map(async n => { nb.set(n, (await tile(order, n).catch(() => null))?.h ?? null); }));
				const g = make(nb);
				if (grounds.has(key)) grounds.set(key, Promise.resolve(g));   // 控えを本当の地面に差し替える（押し出された後なら入れない）
				return g;
			})();
			firm.catch(() => {});
			return { ...make(null), soft: true, firm };
		})();
		grounds.set(key, p);
		p.catch(() => { if (grounds.get(key) === p) grounds.delete(key); });
		for (const k of grounds.keys()) { if (grounds.size <= GROUNDS) break; grounds.delete(k); }
		return p;
	}
	async function mesh(order: number, npix: number, maxError: number, o: { skirt?: boolean; exact?: boolean } = {}): Promise<HpxDemMesh | null> {
		const g = await ground(order, npix, o.exact !== false);
		if (!g) return null;
		const m = rtinMesh(rtins.get(W + 1)!, g.err, maxError);
		return { order, npix, W, h: g.h, err: g.err, mesh: o.skirt === false ? m : rtinSkirt(m, W + 1), maxError };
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
	async function surfaceHeight(lon: number, lat: number, maxError: number, o: { order?: number | null; maxOrder?: number | null } = {}): Promise<number> {
		const { index } = await load();
		const order = o.order ?? Math.min(index.maxOrder, o.maxOrder ?? index.maxOrder);
		const at = await groundOf(order, lonLatToNest(lon, lat, order), o.maxOrder ?? null);
		if (!at) return NaN;
		const c = cellOf(at.k, at.anc), px = pointXY(lon, lat, W * 2 ** at.k);
		return rtinHeightAt(at.g.h, at.g.err, W + 1, maxError, px[0] - c.ix * W, px[1] - c.iy * W, at.win ? at.win.size : Infinity);
	}
	// 番地 (order, npix) のタイルに乗る点の束の高さ＝ベクタのタイル 1 枚の線の端点・建物の基準点を、そのタイルの地面（patch と同じ三角形）へ焼く口。
	// 地面は 1 度だけ引く。タイルの外へ少しはみ出た点（切り代）は、タイルの縁へ寄せて引く＝隣のタイルの地面と縁で同じ値。
	async function surfaceHeights(order: number, npix: number, lons: ArrayLike<number>, lats: ArrayLike<number>, maxError: number, o: { maxOrder?: number | null } = {}): Promise<Float32Array | null> {
		return (await groundHeights(order, npix, lons, lats, maxError, o))?.h ?? null;
	}
	// 番地 (order, npix) の地面が本当の地面（隣が着いた後）になったら終わる。もう本当の地面なら、すぐ
	async function groundFirm(order: number, npix: number, maxOrder: number | null = null): Promise<void> {
		const at = await groundOf(order, npix, maxOrder);
		if (at?.g.soft) await at.g.firm;
	}
	// surfaceHeights と同じ高さに、仮の地面から引いたか（soft）を付けて返す＝呼び手は groundFirm を待って引き直す
	async function groundHeights(order: number, npix: number, lons: ArrayLike<number>, lats: ArrayLike<number>, maxError: number, o: { maxOrder?: number | null } = {}): Promise<{ h: Float32Array; soft: boolean } | null> {
		const at = await groundOf(order, npix, o.maxOrder ?? null);
		if (!at) return null;
		const c = cellOf(at.k, at.anc), n = Math.min(lons.length, lats.length), out = new Float32Array(n), side = W * 2 ** at.k;
		const x0 = at.win ? at.win.x0 : 0, y0 = at.win ? at.win.y0 : 0, size = at.win ? at.win.size : W, max = at.win ? at.win.size : Infinity;
		for (let i = 0; i < n; i++) {
			const px = pointXY(lons[i], lats[i], side);
			const x = Math.min(x0 + size, Math.max(x0, px[0] - c.ix * W)), y = Math.min(y0 + size, Math.max(y0, px[1] - c.iy * W));
			out[i] = rtinHeightAt(at.g.h, at.g.err, W + 1, maxError, x, y, max);
		}
		return { h: out, soft: !!at.g.soft };
	}
	async function patch(order: number, npix: number, maxError: number, o: { maxOrder?: number | null; skirt?: boolean; texSize?: number } = {}): Promise<HpxGroundPatch | null> {
		const at = await groundOf(order, npix, o.maxOrder ?? null);
		if (!at) return null;
		const G = W + 1, { g, win } = at, m0 = rtinMesh(rtins.get(G)!, g.err, maxError, win), m = o.skirt === false ? { ...m0, skirt: new Uint8Array(m0.nVert), nSkirtTri: 0 } : rtinSkirt(m0, G, win);
		const c = cellOf(at.k, at.anc), n = 2 ** at.k, org = nestToLonLat(order, npix), ll = [0, 0], q = [0, 0], gr = [0, 0];
		const x0 = win ? win.x0 : 0, y0 = win ? win.y0 : 0, size = win ? win.size : W;
		const pos = new Float32Array(m.nVert * 3), grad = new Float32Array(m.nVert * 2), uv = new Float32Array(m.nVert * 2);
		const at2 = (gx: number, gy: number, out: number[]): void => { xyfToLonLat(c.face, Math.min(1, Math.max(0, (c.ix + gx / W) / n)), Math.min(1, Math.max(0, (c.iy + gy / W) / n)), out); };
		// 角の格子の高さ（端数の位置は双一次）
		const hAt = (x: number, y: number): number => {
			x = Math.min(W, Math.max(0, x)); y = Math.min(W, Math.max(0, y));
			const xi = Math.min(W - 1, Math.floor(x)), yi = Math.min(W - 1, Math.floor(y)), fx = x - xi, fy = y - yi, r = yi * G + xi;
			return (g.h[r] * (1 - fx) + g.h[r + 1] * fx) * (1 - fy) + (g.h[r + G] * (1 - fx) + g.h[r + G + 1] * fx) * fy;
		};
		// 勾配（東・北 m/m）：格子の中央差分（歩幅 st 画素）を、格子 → 地面（m）の写像の逆で直す（面の格子は経緯度に対して斜め・極の面では回る）。ll＝その点の経緯度（at2 済み）
		const gradAt = (gx: number, gy: number, st: number, out: number[]): void => {
			const xa = Math.max(0, gx - st), xb = Math.min(W, gx + st), ya = Math.max(0, gy - st), yb = Math.min(W, gy + st), cl = Math.max(1e-6, Math.cos(ll[1] * D2R));
			at2(xa, gy, q); const ex0 = wrap180(q[0] - ll[0]) * cl, ny0 = q[1] - ll[1];
			at2(xb, gy, q); const ex = (wrap180(q[0] - ll[0]) * cl - ex0) * M_DEG, nx = (q[1] - ll[1] - ny0) * M_DEG;
			at2(gx, ya, q); const ey0 = wrap180(q[0] - ll[0]) * cl, ny1 = q[1] - ll[1];
			at2(gx, yb, q); const ey = (wrap180(q[0] - ll[0]) * cl - ey0) * M_DEG, ny = (q[1] - ll[1] - ny1) * M_DEG;
			const hx = hAt(xb, gy) - hAt(xa, gy), hy = hAt(gx, yb) - hAt(gx, ya), det = ex * ny - ey * nx;
			if (Math.abs(det) > 1e-9) { out[0] = (hx * ny - hy * nx) / det; out[1] = (hy * ex - hx * ey) / det; } else { out[0] = 0; out[1] = 0; }
		};
		let hMin = Infinity, hMax = -Infinity;
		for (let v = 0; v < m.nVert; v++) {
			const gx = m.xy[2 * v], gy = m.xy[2 * v + 1], h = g.h[gy * G + gx];
			at2(gx, gy, ll);
			pos[3 * v] = wrap180(ll[0] - org[0]); pos[3 * v + 1] = ll[1] - org[1]; pos[3 * v + 2] = h;
			uv[2 * v] = (gx - x0) / size; uv[2 * v + 1] = (gy - y0) / size;
			if (h < hMin) hMin = h; if (h > hMax) hMax = h;
			gradAt(gx, gy, 1, gr); grad[2 * v] = gr[0]; grad[2 * v + 1] = gr[1];
		}
		// 色と陰影の絵（rgba16float・(S+1)² の角）：r＝標高 m・g, b＝勾配（東・北）。三角形が粗い引いた視点でも、海岸と陰影は画素ごとにこの絵から引く（描く側の地面の FS）
		// 角ごとの経緯度と高さを 1 度だけ求め、勾配は隣の角との中央差分（縁は片側）＝経緯度の計算は角の数だけ
		const S = Math.max(1, Math.min(o.texSize ?? 128, size)), N1 = S + 1, step = size / S, tex = new Float32Array(N1 * N1 * 4), LX = new Float64Array(N1 * N1), LY = new Float64Array(N1 * N1);
		for (let j = 0; j < N1; j++) for (let i = 0; i < N1; i++) { const gx = x0 + i * step, gy = y0 + j * step, r = j * N1 + i; at2(gx, gy, ll); LX[r] = ll[0]; LY[r] = ll[1]; tex[r * 4] = hAt(gx, gy); }
		for (let j = 0; j < N1; j++) for (let i = 0; i < N1; i++) {
			const r = j * N1 + i, ia = r - (i > 0 ? 1 : 0), ib = r + (i < S ? 1 : 0), ja = r - (j > 0 ? N1 : 0), jb = r + (j < S ? N1 : 0), cl = Math.max(1e-6, Math.cos(LY[r] * D2R));
			const ex = wrap180(LX[ib] - LX[ia]) * cl * M_DEG, nx = (LY[ib] - LY[ia]) * M_DEG, ey = wrap180(LX[jb] - LX[ja]) * cl * M_DEG, ny = (LY[jb] - LY[ja]) * M_DEG;
			const hx = tex[ib * 4] - tex[ia * 4], hy = tex[jb * 4] - tex[ja * 4], det = ex * ny - ey * nx;
			if (Math.abs(det) > 1e-9) { tex[r * 4 + 1] = (hx * ny - hy * nx) / det; tex[r * 4 + 2] = (hy * ex - hx * ey) / det; }
		}
		// 極の頂点（極の隅のタイルだけ）：極は 1 点でも、経緯度の平面では線＝頂点の経度が 1 つだと、極に触れる三角形の中で経度（＝地面の絵の上の位置）が正しく補間されない
		// （実機：極点の真上に三角形 1 枚ぶんの丸いにじみ）。極に触れる三角形ごとに極の頂点を写し、経度を残りの頂点の平均にする（raster-hpx.ts の極の扇と同じ考え）
		let P = pos, GR = grad, UV = uv, SK = m.skirt, TRI = m.tri;
		{
			const isPole = (v: number): boolean => Math.abs(org[1] + pos[3 * v + 1]) > 90 - 1e-7, add: number[] = [];
			let tri: typeof m.tri | null = null;
			for (let t = 0; t < m.nTri; t++) for (let k = 0; k < 3; k++) {
				const v = m.tri[3 * t + k];
				if (!isPole(v)) continue;
				const a = m.tri[3 * t + (k + 1) % 3], b = m.tri[3 * t + (k + 2) % 3], pa = isPole(a), pb = isPole(b);
				if (pa && pb) continue;
				tri ??= m.tri.slice() as typeof m.tri;
				tri[3 * t + k] = m.nVert + add.length / 2;
				add.push(v, pa ? pos[3 * b] : pb ? pos[3 * a] : (pos[3 * a] + pos[3 * b]) / 2);
			}
			if (tri) {
				const nV = m.nVert + add.length / 2;
				P = new Float32Array(nV * 3); P.set(pos); GR = new Float32Array(nV * 2); GR.set(grad); UV = new Float32Array(nV * 2); UV.set(uv); SK = new Uint8Array(nV); SK.set(m.skirt); TRI = tri;
				for (let i = 0; i < add.length; i += 2) {
					const v = add[i], w = m.nVert + i / 2;
					P[3 * w] = add[i + 1]; P[3 * w + 1] = pos[3 * v + 1]; P[3 * w + 2] = pos[3 * v + 2];
					GR[2 * w] = grad[2 * v]; GR[2 * w + 1] = grad[2 * v + 1]; UV[2 * w] = uv[2 * v]; UV[2 * w + 1] = uv[2 * v + 1]; SK[w] = m.skirt[v];
				}
			}
		}
		return { order, npix, demOrder: at.k, origin: [org[0], org[1]], pos: P, grad: GR, uv: UV, skirt: SK, idx: TRI, nTri: m.nTri - m.nSkirtTri, nSkirtTri: m.nSkirtTri, hMin, hMax, maxError, tex: f32ToF16(tex), texN: N1, ...(g.soft ? { soft: true } : {}) };
	}
	return {
		rawTile: async (order, npix) => { const e = await entry(order, npix); return e && e.stored ? e.raw : null; },
		index: async () => (await load()).index, tile, tileSync, finestOrder, sample, height, heightSync, mercatorTile, mesh, surfaceHeight, surfaceHeights, groundHeights, groundFirm, patch,
		stats: () => ({ tiles: done.size, fetched, missing, failed, bytesIn, cacheBytes }),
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
