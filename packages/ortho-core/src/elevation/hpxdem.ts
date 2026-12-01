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
import { cellOf, hpxParent, hpxId, hpxWrap, nestOf, lonLatToNest, lonLatToXYF } from "../healpix.ts";
import { hpxUpsampleQuadrant, decodeHpxDemDiff, hpxDemDiffDiv, hpxDemDiffWidth } from "./healpixdemdiff.ts";
import { hpxSampleAxes, hpxSamplePoint, hpxOrderFor, hpxPhi, hpxZ } from "./healpixread.ts";
import { hpxCornerGrid, createRtin, rtinErrors, rtinMesh, rtinSkirt, rtinHeightAt } from "./hpxrtin.ts";
import type { HpxEdges, Rtin, RtinMesh } from "./hpxrtin.ts";

/** 目録（index.json）のうち読む分 */
export interface HpxDemIndex { minOrder: number; maxOrder: number; width: number; attribution: string | null; made: string | null; source: string | null; fine: { minOrder: number; unit: number } | null; faces: { face: number; file: string; bytes: number }[]; bytes: number }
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
}
/** 1 枚（番地で引いた答え）：h＝W×W（m・行優先・列＝ix・行＝iy・無い画素は埋め済み）・stored＝束に在った（偽＝親の引き伸ばし）・order/npix＝頼んだ番地 */
export interface HpxDemTile { order: number; npix: number; h: Float32Array; stored: boolean; W: number }
/** RTIN のメッシュ（1 枚）：h＝(W+1)² の角の格子（m・縁は隣のタイルと同じ値）・mesh＝三角形（格子の座標）・err＝頂点ごとの誤差（rtinHeightAt がそのまま使う） */
export interface HpxDemMesh { order: number; npix: number; W: number; h: Float32Array; err: Float32Array; mesh: RtinMesh & { skirt?: Uint8Array; nSkirtTri?: number }; maxError: number }
export interface HpxDemStats { tiles: number; fetched: number; missing: number; failed: number; bytesIn: number; cacheBytes: number }
export interface HpxDem {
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
	/** 描かれる地面（RTIN の三角形の面・誤差 maxError m）の上の高さ（m）＝その点を含む、束に在る最も細かい段のタイルの面。
	 *  建物・3D モデル（PLATEAU など）を地面に乗せる時の高さ＝mesh(order, npix, maxError) の三角形とぴったり同じ値。無い＝NaN */
	surfaceHeight(lon: number, lat: number, maxError: number, maxOrder?: number | null): Promise<number>;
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
	return { minOrder: i.minOrder!, maxOrder: i.maxOrder!, width: W!, attribution: typeof i.attribution === "string" ? i.attribution : null, made: i.made ?? null, source: i.source ?? null,
		fine: i.fine && Number.isInteger(i.fine.minOrder) ? { minOrder: i.fine.minOrder!, unit: i.fine.unit ?? 1 } : null, faces: i.faces.map(f => ({ face: f.face, file: f.file, bytes: f.bytes ?? 0 })), bytes: i.bytes ?? i.faces.reduce((s, f) => s + (f.bytes ?? 0), 0) };
}
/** メルカトルの z（512 px のタイル）に見合う Norder の目安：Norder k ≒ z − 2.6（赤道・docs/design/healpix.md §1）。1 点の標高の zHint から段を決めるのに使う */
export const hpxOrderForZoom = (z: number): number => Math.max(0, Math.ceil(z - 2.6 - 1e-9));

const inflateRaw = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
/** 表示用の引き伸ばしの丸め（1/64 m）＝整数 m に丸めると、何段も引き伸ばした海や平野に 1 m の段の縞が出る。予測（復号）の方は符号化と同じ丸めのまま */
const SMOOTH_DIV = 64;

// 控えの 1 枚：raw＝復号した値（NaN＝無い画素・予測の元＝符号化と同じ物）・full＝無い画素を親で埋めた物（表示・標本化用。NaN が無ければ raw と同じ配列）
interface Entry { order: number; npix: number; stored: boolean; raw: Float32Array | null; full: Float32Array | null | undefined; parent: Entry | null; size: number }

export function createHpxDem(opts: HpxDemOptions): HpxDem {
	const { baseUrl, fetchFn = (u: string, init?: RequestInit) => fetch(u, init), lowMem = false, sliceMs = 20 } = opts;
	if (!baseUrl && !(opts.index && opts.fetchRaw)) throw new Error("hpx-dem: baseUrl (or index + fetchRaw) is required");
	const base = baseUrl ? baseUrl.replace(/\/?$/, "/") : "";
	const BUDGET = opts.cacheBytes ?? (lowMem ? 64 : 192) << 20;
	let idxP: Promise<{ index: HpxDemIndex; raw: HpxDemRawFetcher }> | null = null;
	const load = () => idxP ??= (async () => {
		if (opts.index && opts.fetchRaw) return { index: typeof opts.index === "function" ? await opts.index() : opts.index, raw: opts.fetchRaw };
		const res = await fetchFn(base + "index.json", { cache: "no-cache" });
		if (!res.ok) throw new Error(`hpx-dem index HTTP ${res.status}`);
		// 置き場の JSON は gzip で置かれる（Bucket.put）＝Content-Encoding を解いた後も中身が gzip（頭 1f 8b）で届く事がある＝自分で解く（healpix-vt-src と同じ）
		let b = new Uint8Array(await res.arrayBuffer());
		if (b[0] === 0x1f && b[1] === 0x8b) b = new Uint8Array(await new Response(new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
		const index = checkHpxDemIndex(JSON.parse(new TextDecoder().decode(b)));
		const { fetchPMTilesAt, pmtilesParallelRanges } = await import("../pmtiles-src.ts");   // 使う時だけ読む（dem-src と同じ＝XYZ だけの起動で worker に乗せない）
		// 版の印（?v=）＝Worker が Range を区間ごとにエッジへ載せる条件（焼いた時刻＋束の大きさ）
		const files = new Map(index.faces.map(f => [f.face, `pmtiles://${base}${f.file}?v=${encodeURIComponent(`${index.made ?? ""}-${f.bytes}`)}`]));
		for (const u of files.values()) pmtilesParallelRanges(u);
		const cell = { face: 0, ix: 0, iy: 0 };
		const raw: HpxDemRawFetcher = (order, npix, signal) => { const c = cellOf(order, npix, cell), u = files.get(c.face); return u ? fetchPMTilesAt(u, order, c.ix, c.iy, signal) : Promise.resolve(null); };
		return { index, raw };
	})().catch(e => { idxP = null; throw e; });

	// 控え：鍵＝UNIQ。Promise を持つ（並行の頼みは 1 回の取得）。届いた物は done にも（同期の読み）。挿入順 LRU＝当たったら末尾へ
	const pend = new Map<number, Promise<Entry | null>>(), done = new Map<number, Entry | null>();
	let cacheBytes = 0, fetched = 0, missing = 0, failed = 0, bytesIn = 0, W = 0, topOrder = 0;
	const touch = (id: number): void => { const e = done.get(id); if (e !== undefined) { done.delete(id); done.set(id, e); } };
	const evict = (keep: number): void => { for (const [k, e] of done) { if (cacheBytes <= BUDGET || k === keep) break; done.delete(k); pend.delete(k); cacheBytes -= e?.size ?? 0; } };
	const rawOf = (e: Entry): Float32Array | null => e.raw ?? (e.parent ? (e.raw = hpxUpsampleQuadrant(rawOf(e.parent), e.npix & 3, W, 1)) : null);   // 無いタイルの予測の元＝整数 m の引き伸ばし（符号化の検定と同じ）
	// 表示用：無い画素を親（埋め済み）の引き伸ばしで埋める。束に無いタイルは丸ごと親の引き伸ばし
	function fullOf(e: Entry): Float32Array | null {
		if (e.full !== undefined) return e.full;
		const raw = e.stored ? e.raw : null;
		let holes = !raw;
		if (raw) for (let i = 0; i < raw.length; i++) if (raw[i] !== raw[i]) { holes = true; break; }
		if (!holes) return e.full = raw;
		const pf = e.parent ? fullOf(e.parent) : null, up = pf ? hpxUpsampleQuadrant(pf, e.npix & 3, W, SMOOTH_DIV) : null;
		if (!raw && !up) return e.full = null;
		const out = up ?? new Float32Array(W * W);
		if (raw) for (let i = 0; i < out.length; i++) { const v = raw[i]; if (v === v) out[i] = v; else if (!up) out[i] = 0; }
		for (let i = 0; i < out.length; i++) if (out[i] !== out[i]) out[i] = 0;
		const add = out.byteLength; e.size += add; cacheBytes += done.get(hpxId(e.order, e.npix)) === e ? add : 0;
		return e.full = out;
	}
	function entry(order: number, npix: number, signal?: AbortSignal | null): Promise<Entry | null> {
		const id = hpxId(order, npix);
		const hit = pend.get(id);
		if (hit) { touch(id); return hit; }
		const p = (async (): Promise<Entry | null> => {
			const { index, raw } = await load();
			W ||= index.width; topOrder = index.maxOrder;
			if (order < index.minOrder) return null;
			const parent = order > index.minOrder ? await entry(order - 1, hpxParent(npix), signal) : null;
			if (order > index.minOrder && !parent) return null;
			// 親が束に無い（引き伸ばし）＝その下に子は無い（符号化は親を書かずに子を書かない）＝索引も引かない。段が束の範囲より細かい時も同じ
			let bytes: Uint8Array | null = null;
			if (order <= index.maxOrder && (!parent || parent.stored)) { bytes = await raw(order, npix, signal); fetched++; }
			if (!bytes) {
				missing++;
				return parent ? { order, npix, stored: false, raw: null, full: undefined, parent, size: 64 } : null;
			}
			bytesIn += bytes.length;
			const b = await inflateRaw(bytes);
			if (hpxDemDiffWidth(b) !== W) throw new Error(`hpx-dem: Norder${order}/Npix${npix} is ${hpxDemDiffWidth(b)} px wide (${W} expected)`);
			const r = decodeHpxDemDiff(b, parent ? hpxUpsampleQuadrant(rawOf(parent), npix & 3, W, hpxDemDiffDiv(b)) : null);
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
		let order = Math.max(index.minOrder, Math.min(index.maxOrder, o.order ?? hpxOrderFor(o.degPerTexel ?? 360, W, index.minOrder, index.maxOrder)));
		// その段が 1 枚も束に無い窓（日本の外の Norder 10・海の細かい段）は、在る段まで粗くする＝引き伸ばしを標本化しない。窓の 5×5 点で確かめる（無いタイルの照会は索引だけ＝中身は取らない）
		for (; order > index.minOrder; order--) {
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
	interface Ground { h: Float32Array; err: Float32Array }
	const grounds = new Map<string, Promise<Ground | null>>(), GROUNDS = lowMem ? 8 : 24;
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
			const nb = new Map<number, Float32Array | null>();
			await Promise.all([...need].map(async n => { nb.set(n, (await tile(order, n).catch(() => null))?.h ?? null); }));
			const at = (X: number, Y: number): number => { const w = where(X, Y); if (!w) return NaN; const h = w[0] === npix ? t.h : nb.get(w[0]); return h ? h[w[1]] : NaN; };
			const row = (Y: number): Float32Array => Float32Array.from({ length: W }, (_, i) => at(x0 + i, Y)), col = (X: number): Float32Array => Float32Array.from({ length: W }, (_, i) => at(X, y0 + i));
			const edges: HpxEdges = { top: row(y0 - 1), bottom: row(y0 + W), left: col(x0 - 1), right: col(x0 + W), topLeft: at(x0 - 1, y0 - 1), topRight: at(x0 + W, y0 - 1), bottomLeft: at(x0 - 1, y0 + W), bottomRight: at(x0 + W, y0 + W) };
			const h = hpxCornerGrid(t.h, W, edges, 0);
			let r = rtins.get(W + 1); if (!r) rtins.set(W + 1, r = createRtin(W + 1));
			return { h, err: rtinErrors(r, h, { exact }) };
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
	async function surfaceHeight(lon: number, lat: number, maxError: number, maxOrder: number | null = null): Promise<number> {
		const k = await finestOrder(lon, lat, maxOrder);
		if (k === null) return NaN;
		const npix = lonLatToNest(lon, lat, k), g = await ground(k, npix);
		if (!g) return NaN;
		const c = cellOf(k, npix), px = pointXY(lon, lat, W * 2 ** k);
		return rtinHeightAt(g.h, g.err, W + 1, maxError, px[0] - c.ix * W, px[1] - c.iy * W);
	}
	return {
		index: async () => (await load()).index, tile, tileSync, finestOrder, sample, height, heightSync, mercatorTile, mesh, surfaceHeight,
		stats: () => ({ tiles: done.size, fetched, missing, failed, bytesIn, cacheBytes }),
		clear() { pend.clear(); done.clear(); grounds.clear(); cacheBytes = 0; },
	};
}
// 経緯度 → 面の中の画素の座標（F＝面の一辺の画素数）
const _xyf = { face: 0, x: 0, y: 0 };
function pointXY(lon: number, lat: number, F: number): [number, number] { lonLatToXYF(lon, lat, _xyf); return [_xyf.x * F, _xyf.y * F]; }

// 同じ置き場の読み口は 1 つを分け合う（main＝1 点の標高と陰影・worker＝地形のセル。スレッドごとに 1 つ）＝同じタイルを 2 度取らない
const shared = new Map<string, HpxDem>();
export function sharedHpxDem(baseUrl: string, opts: Omit<HpxDemOptions, "baseUrl"> = {}): HpxDem {
	const k = baseUrl.replace(/\/?$/, "/");
	let d = shared.get(k);
	if (!d) shared.set(k, d = createHpxDem({ ...opts, baseUrl: k }));
	return d;
}
