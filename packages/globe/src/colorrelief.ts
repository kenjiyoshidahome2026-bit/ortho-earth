// MapLibre の color-relief 層（raster-dem を標高の段で塗る・#114・2026-09-29）。hillshade.js と同じ作り＝raster-dem のタイルを取って色の画像タイルを作り、
// 画像タイル層の port プロバイダ（raster-src.js の契約＝info 1 通・{id,z,x,y}→{id,bitmap}）として render worker に渡す＝エンジンの描く経路は無改修。
// 意味は本物（MapLibre 6.11.2 の ColorReliefStyleLayer と colorRelief のシェーダ）に合わせる：
//   ・色の段は interpolate（-hcl・-lab も）の時だけ＝段の標高（labels）で色を評価して事前乗算で持ち、段の間は線形（曲線・色空間に依らない）。
//   ・step・match・定数色は段の表が空＝透明。範囲の外は端の色。段が 1 つなら +1m に同じ色を足す。
//   ・color-relief-opacity は画像タイル層の不透明度（タイルを作り直さない）。resampling（linear/nearest）は読まない（画素ごとに色を引く）。
// 隣のタイルは要らない（勾配を取らない）＝hillshade より単純。
import { evalExpr } from "@ortho-earth/core";
import type { DemSpecInput, ExprContext } from "@ortho-earth/core";
import { createDemTiles } from "./demtiles.ts";
import type { DemFetch, DemTiles } from "./demtiles.ts";

type GlobalState = ExprContext["gs"];
/** 段の表（reliefRamp の戻り） */
export interface ReliefRamp { elev: Float64Array; rgba: Float32Array; n: number }
/** port プロバイダの切り分けの窓 */
export interface ReliefStats { req: number; ok: number; empty: number; err: number; last: string | null; stops: number; lastErr?: string }

const INTERP = new Set(["interpolate", "interpolate-hcl", "interpolate-lab"]);
const at = (h: number, gs: GlobalState): ExprContext => ({ zoom: 0, props: {}, geom: null, vars: { elevation: h }, gs, origin: "ml" });   // gs＝地図の global-state（#173 段 3b）

// 段の表：{ elev: Float64Array（昇順）, rgba: Float32Array（事前乗算 0〜1・段ごとに 4）, n }
export function reliefRamp(expr: unknown, gs?: GlobalState): ReliefRamp {
	const elev: number[] = [], rgba: number[] = [];
	if (Array.isArray(expr) && INTERP.has(expr[0])) {
		for (let i = 3; i + 1 < expr.length; i += 2) {
			const h = +expr[i], c = evalExpr<number[] | null>(["to-rgba", expr], at(h, gs));   // 段の標高で式を評価＝その段の色（MapLibre と同じ＝段の間の曲線は使わない）
			if (!Number.isFinite(h) || !Array.isArray(c)) continue;
			const a = c[3] ?? 1;
			elev.push(h); rgba.push(c[0] / 255 * a, c[1] / 255 * a, c[2] / 255 * a, a);
		}
	}
	if (!elev.length) { elev.push(0); rgba.push(0, 0, 0, 0); }   // interpolate でない＝透明
	if (elev.length < 2) { elev.push(elev[0] + 1); rgba.push(rgba[0], rgba[1], rgba[2], rgba[3]); }
	return { elev: Float64Array.from(elev), rgba: Float32Array.from(rgba), n: elev.length };
}

// 標高 h の色（事前乗算 0〜1）。範囲の外は端の色・NaN（無効）は透明
export function reliefAt(R: ReliefRamp, h: number): number[] {
	const { elev, rgba, n } = R;
	if (!(h === h)) return [0, 0, 0, 0];
	const pick = (i: number) => [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]];
	if (h <= elev[0]) return pick(0);
	if (h >= elev[n - 1]) return pick(n - 1);
	let l = 0, r = n - 1;
	while (r - l > 1) { const m = (l + r) >> 1; if (h < elev[m]) r = m; else l = m; }
	const t = (h - elev[l]) / (elev[r] - elev[l]), a = l * 4, b = r * 4;
	return [rgba[a] + (rgba[b] - rgba[a]) * t, rgba[a + 1] + (rgba[b + 1] - rgba[a + 1]) * t, rgba[a + 2] + (rgba[b + 2] - rgba[a + 2]) * t, rgba[a + 3] + (rgba[b + 3] - rgba[a + 3]) * t];
}

// 1 タイルの色（h＝標高の画素・n×n）→ RGBA（事前乗算を戻した 0〜255＝ImageData）。式は reliefAt と同じ（画素ごとに配列を作らない形・ビット同値）
export function reliefTile(h: Float32Array, n: number, R: ReliefRamp) {
	const out = new Uint8ClampedArray(n * n * 4), { elev, rgba, n: m } = R, e0 = elev[0], e1 = elev[m - 1];
	for (let i = 0; i < n * n; i++) {
		const v = h[i];
		if (!(v === v)) continue;   // NaN＝透明
		let r: number, g: number, b: number, a: number;
		if (v <= e0 || v >= e1) { const k = v <= e0 ? 0 : (m - 1) * 4; r = rgba[k]; g = rgba[k + 1]; b = rgba[k + 2]; a = rgba[k + 3]; }
		else {
			let l = 0, rr = m - 1;
			while (rr - l > 1) { const md = (l + rr) >> 1; if (v < elev[md]) rr = md; else l = md; }
			const t = (v - elev[l]) / (elev[rr] - elev[l]), p = l * 4, q = rr * 4;
			r = rgba[p] + (rgba[q] - rgba[p]) * t; g = rgba[p + 1] + (rgba[q + 1] - rgba[p + 1]) * t; b = rgba[p + 2] + (rgba[q + 2] - rgba[p + 2]) * t; a = rgba[p + 3] + (rgba[q + 3] - rgba[p + 3]) * t;
		}
		if (a > 1e-6) { const o = i * 4; out[o] = r / a * 255; out[o + 1] = g / a * 255; out[o + 2] = b / a * 255; out[o + 3] = a * 255; }
	}
	return out;
}

// port プロバイダ。dem＝raster-dem の spec（tiles 済み）・color＝color-relief-color の式・fetchFn＝取得（requester）・tiles＝共有の DEM の在庫（createDemTiles・無ければ自前）。戻り＝{ port（render worker へ transfer）, stats, close }
// 色を変える時は呼び手が作り直す（setPaintProperty → 層を載せ直す＝hillshade と同じ）
export function createColorReliefProvider({ dem, color, fetchFn = (u, init) => fetch(u, init), name = "color-relief", attribution = null, tiles = null, gs = undefined, settleMs = 0 }: {
	dem: DemSpecInput | null | undefined; color: unknown; fetchFn?: DemFetch; name?: string; attribution?: string | null; tiles?: DemTiles | null; gs?: GlobalState;
	/** 頼みを受けてからこの ms 待ち、まだ中断されていなければ材料を取る（hillshade と同じ） */ settleMs?: number;
}): { port: MessagePort; stats: ReliefStats; close(): void } {
	const store = tiles ?? createDemTiles(dem, { fetchFn }), spec = store.spec, R = reliefRamp(color, gs);
	const ch = new MessageChannel(), port = ch.port1;
	const stats: ReliefStats = { req: 0, ok: 0, empty: 0, err: 0, last: null, stops: R.n };   // 切り分けの窓（dbgHost.__colorRelief）
	const acs = new Map<number, boolean>();
	port.postMessage({ type: "info", info: { tileSize: spec.tileSize, minZoom: spec.minzoom, maxZoom: spec.maxzoom, bbox: spec.bounds, attribution, name, ...(store.hpx ? { hpx: true } : {}) } });   // hpx＝EqualTiles の番地のまま（段彩は画素ごとの色＝タイルの向きに依らない）
	port.onmessage = async e => {
		const { id, z, x, y, abort } = (e.data || {}) as { id: number; z: number; x: number; y: number; abort?: boolean };
		if (abort) { acs.delete(id); return; }
		acs.set(id, true); stats.req++; stats.last = `${z}/${x}/${y}`;
		try {
			if (settleMs > 0) { await new Promise(r => setTimeout(r, settleMs)); if (!acs.has(id)) return; }   // 通り過ぎた（中断された）タイルの材料は取らない
			const t = await store.tile(z, x, y);
			if (!acs.has(id)) return;   // 中断された
			if (!t) { stats.empty++; port.postMessage({ id, bitmap: null }); return; }
			const bitmap = await createImageBitmap(new ImageData(reliefTile(t.h, t.n, R), t.n, t.n), { premultiplyAlpha: "none" });
			stats.ok++; port.postMessage({ id, bitmap }, [bitmap]);
		} catch (err) { stats.err++; stats.lastErr = String((err as Error)?.message || err); port.postMessage({ id, bitmap: null, error: String((err as Error)?.message || err) }); }
		finally { acs.delete(id); }
	};
	return { port: ch.port2, stats, close() { port.close(); ch.port2.close(); } };
}
