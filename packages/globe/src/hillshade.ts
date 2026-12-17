// MapLibre の hillshade 層（raster-dem から 2D の陰影）＝公式例の門 3 巡目（2026-09-27）。
// この地図の陰影は傾けた時の地形面だけ（真俯瞰は平面）＝MapLibre の hillshade（真俯瞰でも陰影の画像を重ねる）が無かった。
// 作り＝raster-dem のタイルを取って MapLibre と同じ式（hillshade_prepare＋hillshade の fragment・method "standard"）で陰影の画像タイルを作り、
// 画像タイル層の port プロバイダ（raster-src.js の契約＝info 1 通・{id,z,x,y}→{id,bitmap}）として render worker に渡す＝エンジンの描く経路は無改修。
// 端の勾配は隣のタイル（東西南北）を使う＝タイルの継ぎ目に筋が出ない（MapLibre は隣で縁を埋める）。DEM のタイルは在庫（demtiles.js）に持つ＝隣は次のタイルで使い回し、同じ source の color-relief とも共有（#114 段 3）。
// method は MapLibre 6.11.2 の 5 つ（standard・basic・combined・igor・multidirectional）を fragment のまま写す（2026-09-30・旧＝standard だけ）。
// 2026-09-30 本物の式に揃えた 4 点（公式例の門で斜面が 20〜70 階調暗かった）：勾配×DEM の実寸（旧＝512 固定）・頭打ち ±4（中間画像の 0..1＝deriv/8+0.5・旧 ±1）・standard の傾き atan(0.625·|d|)（旧 1.25）・向き atan(d.y, −d.x)（旧は 45° の線で折り返した形＝光が 315° の時だけ一致）。
import { createDemTiles } from "./demtiles.ts";
import { createShadeGL } from "./hillshade-gl.ts";   // 同じ式の GPU 版（高速化 段 2）＝作れない環境・光が多い時は shadeTile
import type { DemSpecInput } from "@ortho-earth/core";
import type { DemFetch, DemTiles } from "./demtiles.ts";
import { hpxTileGrad } from "@ortho-earth/core/raster-hpx";
import { HPX_FACE_SIDE_M } from "@ortho-earth/core/hpxhypso";
import type { ReliefBake } from "./relief-bake.ts";
/** Norder → 幅 512 の 1 枚が同じ実寸になるメルカトルの z（＝Norder ＋ log2(赤道の全周 ÷ 面の辺)≒ ＋2.62） */
const HPX_Z_OFF = Math.log2(40075016.686 / HPX_FACE_SIDE_M);
const SHADE_FIX = !(typeof location !== "undefined" && /[?&]shadefix=0/.test(location.search));
// 陰影の強さは全タイル同じ（2026-12-17 Kenji カード「段による強さの補正をやめる」）：段ごとの補正（zEq＝タイルの段）は、隣り合うタイルの段が違うと境で強さが跳ぶ
//   （束は奇数段だけ＝段 8〈段 7 の引き伸ばし〉と段 9 の境で 2^(0.3·2)＝1.52 倍・富士山の東斜面の継ぎ目）。強さの z は束の目録の最も細かい段に揃える。?shadeflat=0 で前（段ごと）
const SHADE_FLAT = !(typeof location !== "undefined" && /[?&]shadeflat=0/.test(location.search));

import { pm, heightAt, shadeTile } from "./relief-pure.ts";
import type { HillshadeParams, ShadeInput } from "./relief-pure.ts";
export { pm, heightAt, shadeTile };
export type { HillshadeParams, ShadeInput };
type RGBA = number[];
/** port プロバイダの切り分けの窓 */
export interface HillshadeStats { req: number; ok: number; empty: number; err: number; last: string | null; zs?: Record<number, number>; lastErr?: string; gpu: number; cpu: number; /** worker で作った枚数（bake） */ worker?: number }

const PI = Math.PI;
let cctx: OffscreenCanvasRenderingContext2D | null = null;
// CSS の色（名前・hsl・rgba…）→ [r,g,b,a]（0..1）。canvas に塗って読む＝ブラウザの解釈そのまま
export function cssColor(c: unknown, d: RGBA = [0, 0, 0, 1]): RGBA {
	if (Array.isArray(c) && c.length >= 3) return [c[0] / (c[0] > 1 || c[1] > 1 || c[2] > 1 ? 255 : 1), c[1] / (c[1] > 1 ? 255 : 1), c[2] / (c[2] > 1 ? 255 : 1), c[3] ?? 1];
	if (typeof c !== "string") return d;
	try {
		cctx ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true })!;
		cctx.clearRect(0, 0, 1, 1); cctx.fillStyle = "#000"; cctx.fillStyle = c; cctx.fillRect(0, 0, 1, 1);
		const p = cctx.getImageData(0, 0, 1, 1).data;
		if (p[3] === 0) return [0, 0, 0, 0];
		return [p[0] / 255, p[1] / 255, p[2] / 255, p[3] / 255];   // getImageData は事前乗算されていない値（ImageData の仕様）＝そのまま。旧＝p[3] で割っていた＝半透明の色が rgb÷α（0.5 で 2 倍）になり、Cesium の classification の木が白飛びするほど濃かった（2026-11-09）
	} catch { return d; }
}

// paint（評価済みの数と色）→ 計算に使う形。光は配列（multidirectional）＝MapLibre の getIlluminationProperties と同じく一番長い本数に揃え、足りない分は最後の値で埋める
const METHODS = ["standard", "basic", "combined", "igor", "multidirectional"];
export function hillshadeParams(paint: Record<string, unknown> = {}, evalNum: (x: unknown) => unknown = x => x): HillshadeParams {
	const isColorList = (v: unknown): v is unknown[] => Array.isArray(v) && v.length > 0 && v.every(c => typeof c === "string" && !/^[a-z-]+$/.test(c) || Array.isArray(c));   // ["#f40","#ff0"]（式 ["get",…] は数えない）
	const nums = (k: string, d: number) => { const v = paint[k]; const list = Array.isArray(v) && v.length && v.every(x => typeof x === "number") ? v : [v]; const out = list.map(x => { if (x == null) return d; const n = +(evalNum(x) as number); return Number.isFinite(n) ? n : d; }); return out.length ? out : [d]; };
	const cols = (k: string, d: RGBA) => { const v = paint[k]; return (isColorList(v) ? v : [v]).map(c => cssColor(c, d)); };
	const direction = nums("hillshade-illumination-direction", 335), altitude = nums("hillshade-illumination-altitude", 45);
	const shadow = cols("hillshade-shadow-color", [0, 0, 0, 1]), highlight = cols("hillshade-highlight-color", [1, 1, 1, 1]);
	const N = Math.max(direction.length, altitude.length, shadow.length, highlight.length), pad = <T,>(a: T[]) => a.concat(Array(N - a.length).fill(a[a.length - 1]));
	const method = METHODS.includes(paint["hillshade-method"] as string) ? paint["hillshade-method"] as string : "standard";
	return {
		exaggeration: Math.max(0, Math.min(1, nums("hillshade-exaggeration", 0.5)[0])),
		direction: pad(direction)[0], directions: pad(direction), altitudes: pad(altitude),
		shadow: pad(shadow)[0], highlight: pad(highlight)[0], shadows: pad(shadow), highlights: pad(highlight),
		accent: cssColor(paint["hillshade-accent-color"], [0, 0, 0, 1]),
		method,
	};
}


// GPU 版の器は 1 つを全ての陰影の層で使い回す（WebGL2 の文脈は数に限りがある）。作れなかったら以後は CPU
let shadeGL: ReturnType<typeof createShadeGL> | false | null = null;
// GPU 版は待たずに読む（shadeAsync＝PBO と fence）＝main を GPU の完了待ちで止めない（2026-12-02・旧＝同期の readPixels＋getError で 1 枚ごとに待った）
const shadeFast = async (inp: ShadeInput, gpu: boolean, stats: HillshadeStats): Promise<Uint8ClampedArray<ArrayBuffer>> => {
	if (gpu && shadeGL !== false) {
		shadeGL ??= createShadeGL() ?? false;
		const r = shadeGL ? await shadeGL.shadeAsync(inp) : null;
		if (r) { stats.gpu++; return r; }
	}
	stats.cpu++;
	return shadeTile(inp);
};

const tileLat = (y: number, z: number) => { const t = PI - 2 * PI * y / (1 << z); return 180 / PI * Math.atan(0.5 * (Math.exp(t) - Math.exp(-t))); };

// port プロバイダ。dem＝raster-dem の spec（tiles 済み）・paint＝評価済み・fetchFn＝取得（requester）・tiles＝共有の DEM の在庫（createDemTiles・無ければ自前）。戻り＝{ port（render worker へ transfer）, setPaint, close }
// gpu＝false で常に CPU（shadeTile）＝切り分け・検定用（既定 true＝WebGL2 があれば GPU 版・無ければ CPU）
export function createHillshadeProvider({ dem, paint = {}, fetchFn = (u, init) => fetch(u, init), name = "hillshade", attribution = null, warn = null, tiles = null, gpu = true, settleMs = 0, bake = null }: {
	dem: DemSpecInput | null | undefined; paint?: Record<string, unknown>; fetchFn?: DemFetch; name?: string; attribution?: string | null; warn?: ((msg: string) => void) | null; tiles?: DemTiles | null; gpu?: boolean;
	/** 頼みを受けてからこの ms 待ち、まだ中断されていなければ材料を取る＝寄せ引きの途中で通り過ぎるタイルの材料を取らない（EqualTiles の標高・2026-12-02） */ settleMs?: number;
	/** 絵づくりを worker へ頼む口（relief-bake.ts）。EqualTiles の番地の陰影だけが使う・無ければその場で作る */ bake?: ReliefBake | null;
}): { port: MessagePort; stats: HillshadeStats; setPaint(pt: Record<string, unknown>): void; close(): void } {
	const store = tiles ?? createDemTiles(dem, { fetchFn }), spec = store.spec, nDecl = spec.tileSize;   // 勾配は画像の実寸で取る（MapLibre は DEM の画素そのまま＝tileSize に縮めない。縮めると勾配が実寸比で増え陰影が強すぎる＝3 巡目の轍）
	// 知らない hillshade-method は standard で描く（hillshadeParams）＝黙って替えずに知らせる（旧 warn の意図・5 つ全部を描くようになって呼び口だけ残っていた）
	const checkMethod = (pt: Record<string, unknown>) => { const m = pt?.["hillshade-method"]; if (m != null && !METHODS.includes(m as string)) warn?.(`hillshade-method ${JSON.stringify(m)} is not supported; drawn as "standard"`); };
	let p = hillshadeParams(paint);
	checkMethod(paint);
	const ch = new MessageChannel(), port = ch.port1;
	const stats: HillshadeStats = { req: 0, ok: 0, empty: 0, err: 0, last: null, gpu: 0, cpu: 0 };   // 切り分けの窓（dbgHost.__hillshade）・gpu/cpu＝どちらで描いたかの枚数
	const acs = new Map<number, boolean>();
	const tile = store.tile;
	port.postMessage({ type: "info", info: { tileSize: nDecl, minZoom: spec.minzoom, maxZoom: spec.maxzoom, bbox: spec.bounds, attribution, name, ...(store.hpx ? { hpx: true } : {}) } });
	port.onmessage = async e => {
		const { id, z, x, y, abort } = (e.data || {}) as { id: number; z: number; x: number; y: number; abort?: boolean };
		if (abort) { acs.delete(id); return; }
		acs.set(id, true); stats.req++; stats.last = `${z}/${x}/${y}`; (stats.zs ??= {})[z] = (stats.zs[z] || 0) + 1;
		try {
			if (settleMs > 0) { await new Promise(r => setTimeout(r, settleMs)); if (!acs.has(id)) return; }   // 通り過ぎた（中断された）タイルの材料は取らない
			if (store.hpx) {   // EqualTiles の番地のまま（2026-12-03）：勾配はタイルの格子から東・北へ直して渡す（core の hpxTileGrad）。絵の細かさ＝同じ実寸のメルカトルの z
				const t = await tile(z, x, y);
				if (!acs.has(id)) return;
				if (!t) { stats.empty++; port.postMessage({ id, bitmap: null }); return; }
				// 陰影の強さの z（MapLibre の補正＝z が低いほど勾配を強める）は標高の実の細かさで（2026-12-16 Kenji「山の色がコロコロ変わらないように」）：
				//   束に無い段（親から引き伸ばした・標高の束は奇数段だけ）は 1 段粗い所の z で＝引き伸ばしで緩んだ斜面を強め、段が替わっても濃さが跳ねない。?shadefix=0 で前
				const ref = SHADE_FLAT && store.finestOrder ? await store.finestOrder() : null;
				if (!acs.has(id)) return;
				const zEq = (ref ?? z - (t.stored === false && SHADE_FIX ? 1 : 0)) + HPX_Z_OFF + Math.log2(512 / t.n);
				let bitmap: ImageBitmap | null | undefined;
				// 絵づくりは worker で（bake・2026-12-03）＝勾配の直し（画素ごとの三角関数）と陰の色でメインスレッドを止めない。worker が使えなければその場で作る
				if (bake) try { bitmap = await bake({ kind: "shade", z, x, y, n: t.n, zEq, p }, t.h); stats.worker = (stats.worker || 0) + 1; } catch { bitmap = undefined; }
				if (bitmap === undefined) {
					const g = hpxTileGrad(z, x, y, t.h, t.n);
					stats.cpu++;
					bitmap = g ? await createImageBitmap(new ImageData(shadeTile({ h: t.h, n: t.n, z: zEq, lat0: 0, lat1: 0, grad: g, p }), t.n, t.n), { premultiplyAlpha: "none" }) : null;
				}
				if (!acs.has(id)) { bitmap?.close?.(); return; }
				if (!bitmap) { stats.empty++; port.postMessage({ id, bitmap: null }); return; }
				stats.ok++; port.postMessage({ id, bitmap }, [bitmap]);
				return;
			}
			const [t, tN, tS, tE, tW] = await Promise.all([tile(z, x, y), tile(z, x, y - 1), tile(z, x, y + 1), tile(z, x + 1, y), tile(z, x - 1, y)]);
			if (!acs.has(id)) return;   // 中断された
			if (!t) { stats.empty++; port.postMessage({ id, bitmap: null }); return; }
			const n = t.n, nb = (q: { h: Float32Array; n: number } | null) => (q && q.n === n ? q.h : null);   // 隣は同じ実寸の物だけ（違えば端を伸ばす）
			const rgba = await shadeFast({ h: t.h, n, hN: nb(tN), hS: nb(tS), hE: nb(tE), hW: nb(tW), z, lat0: tileLat(y, z), lat1: tileLat(y + 1, z), p }, gpu, stats);
			if (!acs.has(id)) return;   // 読みを待つ間に中断された
			const bitmap = await createImageBitmap(new ImageData(rgba, n, n), { premultiplyAlpha: "none" });
			stats.ok++; port.postMessage({ id, bitmap }, [bitmap]);
		} catch (err) { stats.err++; stats.lastErr = String((err as Error)?.message || err); port.postMessage({ id, bitmap: null, error: String((err as Error)?.message || err) }); }
		finally { acs.delete(id); }
	};
	return { port: ch.port2, stats, setPaint(pt) { p = hillshadeParams(pt); checkMethod(pt); }, close() { port.close(); ch.port2.close(); } };
}
