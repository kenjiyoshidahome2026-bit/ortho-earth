// 外来の標高タイル（MapLibre の raster-dem 相当・#36・2026-09-23）＝XYZ の標高 PNG/WebP から標高を読む。
//   spec＝{ tiles:[型紙] , encoding:"terrarium"|"mapbox"|"gsi", tileSize:256, minzoom:0, maxzoom:14, bounds:[w,s,e,n]|null, dtm:false, cellZoom? }
//     encoding：terrarium＝(R×256+G+B/256)−32768／mapbox＝−10000+(R×65536+G×256+B)×0.1／gsi＝地理院 PNG 標高タイル（x＝R×65536+G×256+B・2^23＝無効・負は 2^24 を引く・×0.01m）
//     dtm：true＝裸地（DTM）の申告＝その範囲で建物を地面へ持ち上げてよい（表層 DSM なら false）
// 使い方は二つ：
//   cell(lng0, lat0, range) … 1° セル（R01）／10° セル（R10）の標高格子＝altpbf のタイルと同じ形 { data, width, height, lng, lat, range }（row0＝北・格子点）。
//                        地形のアトラスはこれを 1°あたり最大 1024 px に間引いて載せる＝見た目の細かさは約 100m 格子のまま。
//   height(lon, lat)   … 1 点の標高＝DEM の最大ズームのタイルを直に読む（建物の接地・断面図・計測・日影に効く＝「より細かい」の本体）。
// 無効値（海・範囲外・取れなかったタイル）は NaN。呼び手（terrain）は NaN の所だけ既定の標高を残す。
// worker でも main でも動く（fetch・createImageBitmap・OffscreenCanvas のみ）。
import { createQmeshSource } from "./qmesh-src.ts";   // quantized-mesh（#110）＝同じ 4 つの口のソース（type:"quantized-mesh" で振り分け）
import type { QmeshSpec, QmeshSpecInput } from "./qmesh-src.ts";
import { isQuotaPMTiles } from "./quota-host.ts";
import { createHpxDemSource } from "./elevation/hpxdem-src.ts";   // EqualTiles の標高（type:"equaltiles-dem"・面ごとの PMTiles の hpxd）＝同じ 4 つの口
import type { HpxDemSpecInput } from "./elevation/hpxdem-src.ts";

export type DemEncoding = "terrarium" | "mapbox" | "gsi" | "custom";
/** encoding custom の係数（MapLibre の raster-dem） */
export interface DemFactors { redFactor?: number; greenFactor?: number; blueFactor?: number; baseShift?: number }
/** 利用者が書く spec（raster-dem） */
export interface DemSpecInput extends DemFactors { type?: string; tiles?: string[]; url?: string; encoding?: DemEncoding | string; tileSize?: number | null; minzoom?: number; maxzoom?: number; bounds?: number[] | null; dtm?: boolean; cellZoom?: number | null; headers?: Record<string, string> | null; credentials?: RequestCredentials; [k: string]: unknown }
/** 整えた spec（normalizeDemSpec の戻り） */
export interface DemSpec { tiles: string[]; encoding: string; tileSize: number; minzoom: number; maxzoom: number; bounds: number[] | null; dtm: boolean; cellZoom: number | null; headers: Record<string, string> | null; credentials: RequestCredentials; redFactor: number; greenFactor: number; blueFactor: number; baseShift: number }
/** セルの標高格子（altpbf のタイルと同じ形＋出所と有効率） */
export interface DemCell { data: Float32Array; width: number; height: number; lng: number; lat: number; range: number; source: string; valid: number }
/** 標高ソースの 4 つの口（raster-dem と quantized-mesh で共通） */
export interface DemSource { spec: DemSpec | QmeshSpec; ready?: Promise<unknown>; /** 全球を覆う標高（EqualTiles の束で bounds 無し＝月など）＝地形は R90 の床も穴埋めもこの源だけから取り、地球の全球アトラス・地球のタイルを読まない */ global?: boolean; covers(lng0: number, lat0: number, range?: number): boolean; height(lon: number, lat: number, zHint?: number | null): Promise<number>; heightSync?(lon: number, lat: number, zHint?: number | null): number; viaLoad?: boolean; cell(lng0: number, lat0: number, range?: number, N?: number, seafloor?: boolean, live?: () => boolean): Promise<DemCell | null>; /** 手元のデータだけで同じ格子を（取りに出さない・仮の起伏・すぐ答える）。在るのは粗い起伏を先に出す源だけ（EqualTiles の coarseFirst）。null＝cell を待つ */ cellNow?(lng0: number, lat0: number, range?: number, N?: number): Promise<DemCell | null>; tileSpan?: (z: number) => number }
interface DemTile { h: Float32Array; n: number }

const lon2x = (lon: number, z: number): number => (lon + 180) / 360 * (1 << z);
const lat2y = (lat: number, z: number): number => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * (1 << z); };

// custom（MapLibre の raster-dem）＝h＝(R×redFactor＋G×greenFactor＋B×blueFactor)＋baseShift（f＝{ redFactor, greenFactor, blueFactor, baseShift }・2026-09-26）
export function decodeDEM(rgba: Uint8ClampedArray | Uint8Array, encoding: string = "terrarium", f: DemFactors | null = null): Float32Array {
	// encoding の振り分けは画素の外で 1 回（旧＝画素ごとに文字列の比較を 3 回）。式と丸めは旧と同じ＝ビット同値
	const n = rgba.length >> 2, out = new Float32Array(n);
	if (encoding === "mapbox") {
		for (let i = 0; i < n; i++) { const j = i * 4; out[i] = rgba[j + 3] === 0 ? NaN : -10000 + (rgba[j] * 65536 + rgba[j + 1] * 256 + rgba[j + 2]) * 0.1; }
	} else if (encoding === "custom") {
		const rf = f?.redFactor ?? 0, gf = f?.greenFactor ?? 0, bf = f?.blueFactor ?? 0, bs = f?.baseShift ?? 0;
		for (let i = 0; i < n; i++) { const j = i * 4; out[i] = rgba[j + 3] === 0 ? NaN : rgba[j] * rf + rgba[j + 1] * gf + rgba[j + 2] * bf + bs; }
	} else if (encoding === "gsi") {
		for (let i = 0; i < n; i++) { const j = i * 4; if (rgba[j + 3] === 0) { out[i] = NaN; continue; } const x = rgba[j] * 65536 + rgba[j + 1] * 256 + rgba[j + 2]; out[i] = x === 8388608 ? NaN : (x < 8388608 ? x : x - 16777216) * 0.01; }
	} else {
		for (let i = 0; i < n; i++) { const j = i * 4; out[i] = rgba[j + 3] === 0 ? NaN : rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] / 256 - 32768; }
	}
	return out;
}

export function normalizeDemSpec(spec: DemSpecInput | null | undefined): DemSpec {
	if (!spec?.tiles?.length && !spec?.url) throw new Error("dem: spec needs tiles (or url)");
	// TODO(ts): url だけの spec は tiles が undefined のまま通り、後の url() で落ちる（元の JS からの潜在バグ・挙動は変えない）
	// PMTiles の標高（MapLibre の pmtiles プロトコルと同じ書き方＝url:"pmtiles://…"／tiles:["pmtiles://…"]・UNMAP の GEL・2026-11-14）＝型紙ではなくアーカイブ 1 つ。z/x/y は取得の時に索引で引く
	const tiles = spec.tiles?.length ? spec.tiles : typeof spec.url === "string" && spec.url.startsWith("pmtiles://") ? [spec.url] : spec.tiles;
	return { tiles: tiles as string[], encoding: spec.encoding || "terrarium", tileSize: spec.tileSize || 256, minzoom: spec.minzoom ?? 0, maxzoom: spec.maxzoom ?? 14,
		bounds: Array.isArray(spec.bounds) && spec.bounds.length === 4 ? spec.bounds.slice() : null, dtm: !!spec.dtm, cellZoom: spec.cellZoom ?? null, headers: spec.headers || null, credentials: spec.credentials || "omit",
		redFactor: spec.redFactor ?? 1, greenFactor: spec.greenFactor ?? 1, blueFactor: spec.blueFactor ?? 1, baseShift: spec.baseShift ?? 0 };   // encoding custom の係数（MapLibre の既定 1/1/1/0）
}

/** 独自スキーム（addProtocol）の取得口＝タイルの本体（PNG などのバイト列）か画素（ImageData 形＝RGBA をそのまま・canvas を通さない）か無し（null＝そこに無い）。
 *  main では loader 関数を直に（opts.load）、worker では main が渡した MessagePort（spec.port：{ id, url } を送ると { id, data } が返る）で */
export interface DemPixels { width: number; height: number; data: Uint8ClampedArray | Uint8Array }
/** 値のままの標高（m・Float32・row0＝北・無い所は NaN）＝標高 COG（geopbf/cog の renderXYZFloat）を地形へ。encoding は通さない（2026-11-24） */
export interface DemHeights { width: number; height: number; heights: Float32Array }
export type DemLoad = (url: string) => Promise<ArrayBuffer | Blob | DemPixels | DemHeights | null>;
// 画像のバイト列 → RGBA の画素（canvas を通さない・#1209・2026-11-25）。
//   旧＝createImageBitmap → OffscreenCanvas.drawImage → getImageData だけ。単独のページでは正確でも、地図（WebGPU／WebGL2 が GPU を使っている）の中では
//   まれに画素の 1 段（terrarium の R＝256m）がずれ、実行ごとに違う点が「+256m×双線形の重み」で高く出た（canvas の経路はブラウザが GPU／色の扱いを選べる＝データ画像には保証が無い）。
//   ここは WebCodecs の ImageDecoder（色変換なし・前乗算なし・CPU の復号）で読み、VideoFrame.copyTo で RGBA を写す。無い（Safari 等）・その型を解けない・失敗は null＝呼び手が従来の canvas へ
/** 先頭のバイトから画像の型（ImageDecoder は type が要る・配信の Content-Type は当てにしない） */
export function sniffImageType(b: Uint8Array): string | null {
	if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
	if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
	if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
	if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70 && b[8] === 0x61 && b[9] === 0x76 && b[10] === 0x69) return "image/avif";   // ftypavif／ftypavis
	return null;
}
interface FrameLike { format: string | null; codedWidth: number; codedHeight: number; visibleRect?: { width: number; height: number } | null; copyTo(dst: Uint8Array, opts?: { layout?: { offset: number; stride: number }[]; format?: string }): Promise<unknown>; close(): void }
type ImageDecoderCtor = { new (init: { data: ArrayBuffer; type: string; colorSpaceConversion?: string; premultiplyAlpha?: string }): { decode(): Promise<{ image: FrameLike }>; close(): void }; isTypeSupported(type: string): Promise<boolean> };
/** VideoFrame（RGBA／RGBX／BGRA／BGRX）→ 詰めた RGBA（X は不透明 255）。それ以外の形（I420 など）は copyTo の format:"RGBA" に任せ、出来なければ null */
export async function frameToRGBA(f: FrameLike): Promise<DemPixels | null> {
	const w = f.visibleRect?.width ?? f.codedWidth, h = f.visibleRect?.height ?? f.codedHeight, out = new Uint8Array(w * h * 4), layout = [{ offset: 0, stride: w * 4 }];
	const fmt = f.format;
	if (fmt === "RGBA" || fmt === "RGBX" || fmt === "BGRA" || fmt === "BGRX") await f.copyTo(out, { layout });
	else { try { await f.copyTo(out, { layout, format: "RGBA" }); } catch { return null; } }
	if (fmt === "BGRA" || fmt === "BGRX") for (let i = 0; i < out.length; i += 4) { const t = out[i]; out[i] = out[i + 2]; out[i + 2] = t; }
	if (fmt === "RGBX" || fmt === "BGRX") for (let i = 3; i < out.length; i += 4) out[i] = 255;
	return { width: w, height: h, data: out };
}
export async function decodeImageRGBA(body: Blob | ArrayBuffer): Promise<DemPixels | null> {
	const ID = (globalThis as { ImageDecoder?: ImageDecoderCtor }).ImageDecoder;
	if (!ID) return null;
	try {
		const buf = body instanceof ArrayBuffer ? body : await body.arrayBuffer();
		const type = sniffImageType(new Uint8Array(buf, 0, Math.min(16, buf.byteLength)));
		if (!type || !(await ID.isTypeSupported(type))) return null;
		const dec = new ID({ data: buf, type, colorSpaceConversion: "none", premultiplyAlpha: "none" });
		try { const { image } = await dec.decode(); try { return await frameToRGBA(image); } finally { image.close(); } }
		finally { dec.close(); }
	} catch { return null; }
}
const portLoad = (port: MessagePort): DemLoad => {
	const wait = new Map<number, (d: ArrayBuffer | Blob | DemPixels | DemHeights | null) => void>(); let seq = 0;
	port.onmessage = (e: MessageEvent) => { const m = e.data as { id: number; data: ArrayBuffer | Blob | DemPixels | DemHeights | null }; wait.get(m.id)?.(m.data ?? null); wait.delete(m.id); };
	return url => new Promise(res => { const id = ++seq; wait.set(id, res); port.postMessage({ id, url }); });
};
export function createDemSource(spec0: DemSpecInput | QmeshSpecInput | HpxDemSpecInput, opts: { load?: DemLoad | null } = {}): DemSource {
	if (spec0?.type === "equaltiles-dem") return createHpxDemSource(spec0 as HpxDemSpecInput);   // EqualTiles の標高（2026-12-02）
	if (spec0?.type === "quantized-mesh") return createQmeshSource(spec0 as QmeshSpecInput);   // Cesium の地形（layer.json＋.terrain・#110）
	const spec = normalizeDemSpec(spec0 as DemSpecInput);
	const port = (spec0 as DemSpecInput).port as MessagePort | undefined;
	const load: DemLoad | null = opts.load ?? (port ? portLoad(port) : null);   // 独自スキーム（Cesium の互換の口の地形プロバイダ・addProtocol の raster-dem）
	const tiles = new Map<string, Promise<DemTile | null>>();   // "z/x/y" → Promise<{ h: Float32Array, n }|null>（直近 256 枚）
	const done = new Map<string, DemTile | null>();   // 届いた物（heightSync＝同期で引く・2026-11-02）
	let ctx: OffscreenCanvasRenderingContext2D | null = null;
	const url = (z: number, x: number, y: number): string => spec.tiles[(x + y) % spec.tiles.length].replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
	async function tile(z: number, x: number, y: number): Promise<DemTile | null> {
		const k = `${z}/${x}/${y}`;
		if (tiles.has(k)) { const p = tiles.get(k)!; tiles.delete(k); tiles.set(k, p); return p; }
		const p = (async (): Promise<DemTile | null> => {
			let body: Blob;
			if (load) {
				const d = await load(url(z, x, y));
				if (!d) return null;
				if ("width" in d && "heights" in d) return { h: d.heights, n: d.width };   // 値のまま（標高 COG）＝RGB の復号も canvas も通さない
				if ("width" in d && "data" in d) return { h: decodeDEM(d.data, spec.encoding, spec), n: d.width };   // 画素のまま（Cesium の互換の口の地形）＝canvas の往復なし
				body = d instanceof Blob ? d : new Blob([d]);
			}
			else if (url(z, x, y).startsWith("pmtiles://")) {   // PMTiles の標高＝Range でアーカイブの索引を引く（pmtiles-src は使う時だけ読む＝XYZ だけの起動で worker に乗せない）
				const { fetchPMTilesRaw } = await import("./pmtiles-src.ts");
				const b = await fetchPMTilesRaw(url(z, x, y), z, x, y);
				if (!b) return null;   // 索引に無い・ズーム域外＝そこに無い（XYZ の 404 と同じ）
				body = new Blob([b as Uint8Array<ArrayBuffer>]);
			}
			else {
				const r = await fetch(url(z, x, y), { credentials: spec.credentials, ...(spec.headers ? { headers: spec.headers } : {}) });
				if (!r.ok) return null;   // 404＝そこに無い（海・範囲外）
				body = await r.blob();
			}
			const px = await decodeImageRGBA(body);   // canvas を通さない（#1209）＝無ければ従来の canvas
			if (px && px.width === px.height) return { h: decodeDEM(px.data, spec.encoding, spec), n: px.width };
			const bmp = await createImageBitmap(body, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
			const n = bmp.width;
			ctx ??= new OffscreenCanvas(n, n).getContext("2d", { willReadFrequently: true });
			if (ctx!.canvas.width !== n) { ctx!.canvas.width = n; ctx!.canvas.height = n; }
			ctx!.clearRect(0, 0, n, n); ctx!.drawImage(bmp, 0, 0); bmp.close?.();
			return { h: decodeDEM(ctx!.getImageData(0, 0, n, n).data, spec.encoding, spec), n };
		})().catch(() => null);
		tiles.set(k, p); p.then(t => { if (tiles.get(k) === p) done.set(k, t); });
		if (tiles.size > 256) { const old = tiles.keys().next().value!; tiles.delete(old); done.delete(old); }
		return p;
	}
	const inBounds = (w: number, s: number, e: number, n: number): boolean => !spec.bounds || !(e < spec.bounds[0] || w > spec.bounds[2] || n < spec.bounds[1] || s > spec.bounds[3]);
	// z の点（メルカトルのタイル座標 fx,fy）をバイリニアで。get＝(x,y)→取得済みタイル（同期）
	const sampleSync = (get: (x: number, y: number) => DemTile | null | undefined, z: number, fx: number, fy: number): number => {
		const x = Math.floor(fx), y = Math.floor(fy), t = get(((x % (1 << z)) + (1 << z)) % (1 << z), y);
		if (!t) return NaN;
		const px = (fx - x) * t.n - 0.5, py = (fy - y) * t.n - 0.5;
		const x0 = Math.max(0, Math.min(t.n - 2, Math.floor(px))), y0 = Math.max(0, Math.min(t.n - 2, Math.floor(py))), ax = Math.max(0, Math.min(1, px - x0)), ay = Math.max(0, Math.min(1, py - y0));
		const H = (i: number, j: number): number => t.h[j * t.n + i];
		const a = H(x0, y0), b = H(x0 + 1, y0), c = H(x0, y0 + 1), d = H(x0 + 1, y0 + 1);
		return (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
	};
	const src: DemSource = {
		spec,
		covers: (lng0: number, lat0: number, range = 1): boolean => inBounds(lng0, lat0, lng0 + range, lat0 + range),
		// 1 点＝zHint（今の視点のタイルの z・無ければ最大ズーム）のタイルから。無い（404）なら親へ上がる＝maxzoom の申告が無い source（既定 22）で最大ズームを直に引いて 404 を積まない（2026-09-30）
		async height(lon: number, lat: number, zHint: number | null = null): Promise<number> {
			if (!inBounds(lon, lat, lon, lat)) return NaN;
			let z = Math.max(spec.minzoom, Math.min(spec.maxzoom, Number.isFinite(zHint) ? Math.floor(zHint as number) : spec.maxzoom));
			for (; z >= spec.minzoom; z--) {
				const fx = lon2x(lon, z), fy = lat2y(lat, z);
				const t = await tile(z, ((Math.floor(fx) % (1 << z)) + (1 << z)) % (1 << z), Math.floor(fy));
				if (t) return sampleSync(() => t, z, fx, fy);
				if (z === spec.minzoom) break;
			}
			return NaN;
		},
		// 1 点を同期で＝届いているタイルだけから（zHint から親へ）。無ければ NaN＝呼び手は height() を待つ。取りには出さない（読むだけ）：
		// 旧＝未要求なら取りに出していた→画素ごとの反復と毎コマの点の持ち上げから上限なしに要求が出て、覚え（256 枚）を溢れて頼み直す嵐（heatmap の例で 3 秒に 5 万回・2026-11-02）
		heightSync(lon: number, lat: number, zHint: number | null = null): number {
			if (!inBounds(lon, lat, lon, lat)) return NaN;
			const z0 = Math.max(spec.minzoom, Math.min(spec.maxzoom, Number.isFinite(zHint) ? Math.floor(zHint as number) : spec.maxzoom));
			for (let z = z0; z >= spec.minzoom; z--) {
				const fx = lon2x(lon, z), fy = lat2y(lat, z), x = ((Math.floor(fx) % (1 << z)) + (1 << z)) % (1 << z), y = Math.floor(fy), k = `${z}/${x}/${y}`;
				if (!tiles.has(k)) continue;
				if (!done.has(k)) return NaN;   // 要求済み・未着＝待つ
				const t = done.get(k); if (t) return sampleSync(() => t, z, fx, fy);
			}
			return NaN;
		},
		// セル（R01＝1°・R10＝10°）＝N×N の格子点（既定 N＝1025）。z＝セルの画素に見合う最小のズーム（R01 は cellZoom で固定可）。
		// 取りに行くのは DEM の範囲（bounds）と重なるタイルだけ＝局所の細かい DEM でも 10° セルが膨れない
		// live＝まだ要るか（窓が替わったら false）＝残りのタイルは取りに出さず null を返す
		async cell(lng0: number, lat0: number, range = 1, N = 1025, _seafloor?: boolean, live?: () => boolean): Promise<DemCell | null> {
			if (!inBounds(lng0, lat0, lng0 + range, lat0 + range)) return null;
			const want = N / range * 360 / spec.tileSize;   // 1°あたり N/range 画素
			const z = Math.max(spec.minzoom, Math.min(spec.maxzoom, range === 1 && spec.cellZoom != null ? spec.cellZoom : Math.ceil(Math.log2(want))));
			const b = spec.bounds, w = Math.max(lng0, b ? b[0] : -180), e = Math.min(lng0 + range, b ? b[2] : 180), so = Math.max(lat0, b ? b[1] : -85.05), no = Math.min(lat0 + range, b ? b[3] : 85.05);
			const x0 = Math.floor(lon2x(w, z)), x1 = Math.floor(lon2x(e - 1e-9, z)), y0 = Math.floor(lat2y(no, z)), y1 = Math.floor(lat2y(so + 1e-9, z));
			const need: [number, number][] = []; for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) need.push([x, y]);
			if (need.length > 400) return null;   // 取りすぎ（cellZoom が細かすぎる・範囲が広すぎる）＝既定の標高へ
			// 取ったタイルは矩形 [x0,x1]×[y0,y1] の添字で引く（旧＝標本ごとに "x,y" の文字列の鍵で Map＝1025² 標本で時間の半分）。範囲の外は undefined＝旧と同じ
			const W = x1 - x0 + 1, got: (DemTile | null | undefined)[] = new Array(need.length);
			// 回数に上限のある置き場の PMTiles（huggingface.co）は、ファイルの上で隣り合う順（Morton＝Hilbert と同じ四分の順）に多めに頼む＝読み口（pmtiles-src の quotaSource）が 1 本にまとめられる。
			// 行の順に 8 枚ずつだと隣り合わず、1 本に平均 1.7 枚しか入らなかった（2026-12-26・静岡の z16 で 1 画面 419 回）
			const many = !load && isQuotaPMTiles(spec.tiles[0]), order = need.map((_, k) => k);
			if (many) { const key = need.map(([x, y]) => { let m = 0; for (let b = 0, f = 1; b < 10; b++, f *= 4) m += (((x >> b) & 1) + 2 * ((y >> b) & 1)) * f; return m; }), top = need.map(([x, y]) => (y >> 10) * 2 ** 22 + (x >> 10)); order.sort((p, q) => top[p] - top[q] || key[p] - key[q]); }
			let i = 0; await Promise.all(Array.from({ length: many ? 128 : 8 }, async () => { while (i < need.length && live?.() !== false) { const k = order[i++], [x, y] = need[k]; got[k] = await tile(z, x, y); } }));
			if (live?.() === false) return null;
			const get = (x: number, y: number): DemTile | null | undefined => x >= x0 && x <= x1 && y >= y0 && y <= y1 ? got[(y - y0) * W + (x - x0)] : undefined;
			if (!got.some(Boolean)) return null;
			const data = new Float32Array(N * N);
			let valid = 0;
			for (let r = 0; r < N; r++) {
				const la = lat0 + range - r / (N - 1) * range, fy = lat2y(la, z), inLat = la >= so && la <= no;
				for (let c = 0; c < N; c++) { const lo = lng0 + c / (N - 1) * range; const v = inLat && lo >= w && lo <= e ? sampleSync(get, z, lon2x(lo, z), fy) : NaN; data[r * N + c] = v; if (v === v) valid++; }
			}
			return valid ? { data, width: N, height: N, lng: lng0, lat: lat0, range, source: "dem", valid: valid / (N * N) } : null;
		},
	};
	// 読み口（addProtocol の raster-dem・Cesium の口の地形プロバイダ）を通る DEM は viaLoad＝タイルごとに復号して遅れて届く（quantized-mesh を raster-dem として読む例で、
	// 光線の歩きが標本ごとに待って 160 点の問い合わせが 25 秒・段 1 に落ちた）。呼び手（globe の unproject）は光線を歩かず従来の不動点の反復に回る（2026-11-02）
	src.viaLoad = !!load;
	return src;
}
