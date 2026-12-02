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
/** Norder → 幅 512 の 1 枚が同じ実寸になるメルカトルの z（＝Norder ＋ log2(赤道の全周 ÷ 面の辺)≒ ＋2.62） */
const HPX_Z_OFF = Math.log2(40075016.686 / HPX_FACE_SIDE_M);

/** 色＝[r,g,b,a]（0..1） */
type RGBA = number[];
/** 計算に使う形（hillshadeParams の戻り） */
export interface HillshadeParams {
	exaggeration: number; direction: number; directions: number[]; altitudes: number[];
	shadow: RGBA; highlight: RGBA; shadows: RGBA[]; highlights: RGBA[]; accent: RGBA; method: string;
}
/** shadeTile の材料（h＝タイル本体・hN/hS/hE/hW＝隣・無ければ端を伸ばす） */
export interface ShadeInput { h: ArrayLike<number>; n: number; hN?: ArrayLike<number> | null; hS?: ArrayLike<number> | null; hE?: ArrayLike<number> | null; hW?: ArrayLike<number> | null; z: number; lat0: number; lat1: number; /** 勾配を外から渡す（画素ごとに 東, 北・m/m の並び）＝メルカトルでないタイル（EqualTiles の番地）の陰影。在れば h の差分・緯度の縮みは使わず、z は絵の細かさ（同じ実寸のメルカトルの z）だけに使う */ grad?: ArrayLike<number> | null; p: Partial<HillshadeParams> & Pick<HillshadeParams, "exaggeration" | "accent"> }
/** port プロバイダの切り分けの窓 */
export interface HillshadeStats { req: number; ok: number; empty: number; err: number; last: string | null; zs?: Record<number, number>; lastErr?: string; gpu: number; cpu: number }

const PI = Math.PI;
/** MapLibre の色は事前乗算（CPU の shadeTile と GPU の hillshade-gl で同じ式） */
export const pm = (c: ArrayLike<number>): number[] => [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]];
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

// 1 タイルの陰影（MapLibre の hillshade_prepare＋hillshade fragment を画素で）。h＝タイル本体・N/S/E/W＝隣（無ければ端を伸ばす）。
// n＝タイルの幅（px）・z＝タイルの z・lat0/lat1＝タイルの上端/下端の緯度（度）。戻り＝RGBA（事前乗算なし）
// 隣へはみ出す読み（無ければ端の値）。NaN（無効）は 0 と見る。shadeTile と GPU 版（hillshade-gl.ts の縁付きの高さ）が同じ読みを使う
export function heightAt({ h, n, hN, hS, hE, hW }: Pick<ShadeInput, "h" | "n" | "hN" | "hS" | "hE" | "hW">): (x: number, y: number) => number {
	return (x, y) => {
		let v;
		if (y < 0) v = hN ? hN[(n - 1) * n + Math.max(0, Math.min(n - 1, x))] : h[Math.max(0, Math.min(n - 1, x))];
		else if (y >= n) v = hS ? hS[Math.max(0, Math.min(n - 1, x))] : h[(n - 1) * n + Math.max(0, Math.min(n - 1, x))];
		else if (x < 0) v = hW ? hW[y * n + n - 1] : h[y * n];
		else if (x >= n) v = hE ? hE[y * n] : h[y * n + n - 1];
		else v = h[y * n + x];
		return v === v ? v : 0;
	};
}
export function shadeTile(inp: ShadeInput): Uint8ClampedArray<ArrayBuffer> {
	const { n, z, lat0, lat1, p } = inp;
	const out = new Uint8ClampedArray(n * n * 4);
	const at = heightAt(inp);
	// prepare：deriv＝Sobel×tileSize÷2^(exaggeration＋28.2562−z)（tileSize＝DEM の実寸 n）→ 中間画像（RGBA8）へ deriv/8＋128/255 を 0..1 に詰める＝±4 で頭打ち・1/255 刻み（MapLibre 6.11.2 のまま）
	const ef = z < 2 ? 0.4 : z < 4.5 ? 0.35 : 0.3, ex = z < 15 ? (z - 15) * ef : 0, k0 = n / Math.pow(2, ex + (28.2562 - z)), mid = 128 / 255;
	const pack = (d: number) => Math.round(Math.max(0, Math.min(1, d / 8 + mid)) * 255) / 255;   // 中間画像の 8 ビット
	// 外から渡す勾配（東・北 m/m）→ MapLibre の deriv と同じ目盛り：メルカトルの式を解くと deriv ＝ 勾配 × 2^(−ex)（2^28.2562 ＝ 8 × 赤道の全周 m）・y は南が正。±4 で頭打ちも同じ
	const grad = inp.grad || null, gk = Math.pow(2, -ex), cl4 = (d: number) => Math.max(-4, Math.min(4, d));
	const I = p.exaggeration, method = p.method || "standard";
	const shadows = (p.shadows || [p.shadow]) as RGBA[], highlights = (p.highlights || [p.highlight]) as RGBA[], azs = (p.directions || [p.direction] as number[]).map(d => d * PI / 180), alts = (p.altitudes || [45]).map(d => d * PI / 180);
	const L = Math.max(shadows.length, highlights.length, azs.length, alts.length);
	const S = shadows.map(pm), H = highlights.map(pm), A = pm(p.accent), k = Math.max(0, Math.min(1, I * 2));
	const base = 1.875 - I * 1.75, maxV = 0.5 * PI, pb = Math.pow(base, maxV) - 1;
	const aspectOf = (dx: number, dy: number) => dx !== 0 ? Math.atan2(dy, -dx) : PI / 2 * (dy > 0 ? 1 : -1);   // get_aspect
	const shadeOf = (aspect: number, az: number) => Math.abs(((((aspect + az + PI) / PI + 0.5) % 2) + 2) % 2 - 1);   // abs(mod((aspect+azimuth)/PI+0.5, 2)−1)・GLSL の mod は負でも 0..2
	const o4 = [0, 0, 0, 0];
	const add = (c: RGBA, w: number) => { o4[0] += c[0] * w; o4[1] += c[1] * w; o4[2] += c[2] * w; o4[3] += c[3] * w; };
	for (let y = 0; y < n; y++) {
		// 緯度の縮み（u_latrange＝タイルの上端と下端の緯度・行ごとに補間）
		const lat = lat0 + (lat1 - lat0) * (y + 0.5) / n, scale = Math.cos(lat * PI / 180);
		for (let x = 0; x < n; x++) {
			let dx: number, dy: number;
			if (grad) { const o = (y * n + x) * 2; dx = cl4(grad[o] * gk); dy = cl4(-grad[o + 1] * gk); }
			else {
				const a = at(x - 1, y - 1), b = at(x, y - 1), c = at(x + 1, y - 1), d = at(x - 1, y), f = at(x + 1, y), g = at(x - 1, y + 1), hh = at(x, y + 1), i = at(x + 1, y + 1);
				// fragment：deriv＝(画素−128/255)×8÷scaleFactor
				dx = (pack(((c + f + f + i) - (a + d + d + g)) * k0) - mid) * 8 / scale; dy = (pack(((g + hh + hh + i) - (a + b + b + c)) * k0) - mid) * 8 / scale;
			}
			o4[0] = o4[1] = o4[2] = o4[3] = 0;
			if (method === "standard") {
				const slope = Math.atan(0.625 * Math.hypot(dx, dy)), aspect = aspectOf(dx, dy);
				const scaled = I !== 0.5 ? ((Math.pow(base, slope) - 1) / pb) * maxV : slope;
				const accentK = (1 - Math.cos(scaled)) * k, shade = shadeOf(aspect, azs[0]), sk = Math.sin(scaled) * k;
				const sc = [0, 1, 2, 3].map(j => (S[0][j] + (H[0][j] - S[0][j]) * shade) * sk);   // mix(shadow, highlight, shade)×sin×k
				for (let j = 0; j < 4; j++) o4[j] = A[j] * accentK * (1 - sc[3]) + sc[j];   // accent×(1−shade.a)＋shade
			} else if (method === "igor") {
				dx *= I * 2; dy *= I * 2;
				const aspect = aspectOf(dx, dy), slopeS = Math.atan(Math.hypot(dx, dy)) * 2 / PI;
				const aspS = 1 - Math.abs(((((aspect + azs[0] + PI) / PI + 0.5) % 2) + 2) % 2 - 1);
				add(S[0], slopeS * aspS); add(H[0], slopeS * (1 - aspS));
			} else {   // basic・combined・multidirectional＝光の角度（高度・方位）で cos を取る
				dx *= I * 2; dy *= I * 2;
				const nrm = Math.sqrt(1 + dx * dx + dy * dy);
				if (method === "multidirectional") {
					for (let l = 0; l < L; l++) {
						const az = azs[Math.min(l, azs.length - 1)], alt = alts[Math.min(l, alts.length - 1)];
						const cosAz = -Math.cos(az), sinAz = -Math.sin(az), cosAlt = Math.cos(alt), sinAlt = Math.sin(alt);
						const sh = Math.max(0, Math.min(1, (sinAlt - (dy * cosAz * cosAlt - dx * sinAz * cosAlt)) / nrm));
						if (sh > 0.5) add(H[Math.min(l, H.length - 1)], (2 * sh - 1) / L); else add(S[Math.min(l, S.length - 1)], (1 - 2 * sh) / L);
					}
				} else {
					const az = azs[0] + PI, cosAz = Math.cos(az), sinAz = Math.sin(az), cosAlt = Math.cos(alts[0]), sinAlt = Math.sin(alts[0]);
					const cang0 = (sinAlt - (dy * cosAz * cosAlt - dx * sinAz * cosAlt)) / nrm;
					if (method === "basic") { const sh = Math.max(0, Math.min(1, cang0)); if (sh > 0.5) add(H[0], 2 * sh - 1); else add(S[0], 1 - 2 * sh); }
					else {   // combined
						const cang = Math.max(0, Math.min(PI / 2, Math.acos(Math.max(-1, Math.min(1, cang0))))), sl = Math.atan(Math.hypot(dx, dy));
						add(S[0], cang * sl * 4 / PI / PI); add(H[0], (PI / 2 - cang) * sl * 4 / PI / PI);
					}
				}
			}
			const oa = Math.max(0, Math.min(1, o4[3])), o = (y * n + x) * 4;
			if (oa > 1e-6) { out[o] = o4[0] / oa * 255; out[o + 1] = o4[1] / oa * 255; out[o + 2] = o4[2] / oa * 255; out[o + 3] = oa * 255; }   // 事前乗算を戻す
		}
	}
	return out;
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
export function createHillshadeProvider({ dem, paint = {}, fetchFn = (u, init) => fetch(u, init), name = "hillshade", attribution = null, warn = null, tiles = null, gpu = true, settleMs = 0 }: {
	dem: DemSpecInput | null | undefined; paint?: Record<string, unknown>; fetchFn?: DemFetch; name?: string; attribution?: string | null; warn?: ((msg: string) => void) | null; tiles?: DemTiles | null; gpu?: boolean;
	/** 頼みを受けてからこの ms 待ち、まだ中断されていなければ材料を取る＝寄せ引きの途中で通り過ぎるタイルの材料を取らない（EqualTiles の標高・2026-12-02） */ settleMs?: number;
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
				const g = t && hpxTileGrad(z, x, y, t.h, t.n);
				if (!t || !g) { stats.empty++; port.postMessage({ id, bitmap: null }); return; }
				stats.cpu++;
				const rgba = shadeTile({ h: t.h, n: t.n, z: z + HPX_Z_OFF + Math.log2(512 / t.n), lat0: 0, lat1: 0, grad: g, p });
				const bitmap = await createImageBitmap(new ImageData(rgba, t.n, t.n), { premultiplyAlpha: "none" });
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
