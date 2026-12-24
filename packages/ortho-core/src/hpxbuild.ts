// EqualTiles（HEALPix のベクタタイル）1 枚の「取る→解く→組む」（2026-11-30）。流れ（healpix-vt-flow）の main の道と、tile worker（workers/tileworker.ts の "hpx"）が同じ関数を使う。
// kind：e＝普通のタイル（塗り・線・注記・建物）／b＝建物だけの子（取り足し）／u＝下敷き（層を絞った祖先・塗りを細分する・注記と建物は無し）
import { smoothTile } from "./hpxsmooth.ts";
import { hpxToTileFrame, hpxTileProj } from "./tilegrid.ts";
import { buildHpxTilePayload, type TilePayload } from "./tilepayload.ts";
import { createHpxVtSource, combineHpxVtSources, HPX_PARTIAL, hpxTileTime, type HpxVtSource, type HpxVtIndex } from "./healpix-vt-src.ts";
import { createHpxParquetSource, isHpxParquetUrl } from "./healpix-pq-src.ts";
import type { Style } from "./build.ts";
import { neededSourceLayers } from "./decode.ts";
import type { DecodedTile } from "./tileformat.ts";
import { buildingsMeshLayers, tallFirst, type BuildingsSchema } from "./buildings.ts";
import { addTrees, osmTrees, type TreeOpts } from "./trees.ts";

export type HpxBuildKind = "e" | "b" | "u";
/** 組み役：無いタイル（空）は null */
export type HpxTileBuilder = ((order: number, npix: number, kind: HpxBuildKind, s: number, signal?: AbortSignal | null) => Promise<TilePayload | null>) & { /** main が読んだ目録を渡す（createHpxBuilder の組み役だけ） */ seed?: (index: HpxVtIndex, which?: "extra" | number) => void };
/** worker へ運ぶ設定（structured clone できる物だけ） */
export interface HpxBuildInit { style: Style; baseUrl: string; /** 足しの束（緑と地名・建物など）。いくつでも */ extraUrl?: string | string[] | null; li0: number; /** 下敷きごとの層の名前 */ underlays: string[][]; /** DEM を先に（2026-12-11 Kenji）：1 枚を取る前に、そのタイルの所の標高タイル（束の最も細かい段まで）を読む＝地形と同じ worker の控えに入る */ demFirst?: { url: string; lowMem?: boolean } | null;
	/** 森に木を生やす（?trees=1・試し・2026-12-23・trees.ts）：最も細かい段の普通のタイルだけ */ trees?: boolean | TreeOpts | null }
const netDec = (d: unknown): { net?: number; dec?: number; kb?: number; wire?: number; loop?: number } => { const x = d && typeof d === "object" ? hpxTileTime.get(d) : undefined; return x ? { net: x.net, dec: x.dec, kb: x.kb, wire: x.wire, loop: x.loop } : {}; };

export function hpxTileBuilder(source: HpxVtSource, style: Style, li0: number, underlays: readonly (readonly string[])[], smooth = true, trees: TreeOpts | null = null): HpxTileBuilder {
	const bstyle: Style = { layers: [], schema: style.schema }, uneeds = underlays.map(l => new Set(l));
	// 建物だけの取り足し（kind "b"）は建物の層だけ解読する（2026-12-02・本人「建物を減らすのは最後の手段・別の高速化を」＝道・水・注記の層を解いて捨てていた）
	const bs = style.schema?.buildings as BuildingsSchema | undefined, bl = bs?.layer, bneed = bl ? new Set([bl, ...buildingsMeshLayers(bs!)]) : undefined;   // 足形の層とメッシュの層（PLATEAU・2026-12-06）
	let top: Promise<number> | null = null;
	// 段飛ばしの束（目録に levels）＝普通のタイル（kind "e"）は建物の層を読まない（2026-12-15・Kenji「全く無駄」）：建物の束は基図と同じ Norder 12 にあり、
	//   z13〜15 でも 1 枚 0.5〜1 MB の建物を取って基図がその到着を待った（東京 z15 の 1 か所で 32 MB・描かないのに）。建物は流れ（healpix-vt-flow）が
	//   buildings の zoom 以上でだけ、同じ番地の建物だけの取り足し（kind "b"）として後から取る。読む層＝全ての束の層と style の層から建物の層を除く
	let eneedP: Promise<Set<string> | undefined> | null = null;
	const eneed = (): Promise<Set<string> | undefined> => eneedP ??= (async () => {
		if (!bneed || !source.layerNames || !(await source.index()).levels) return undefined;
		const ls = await source.layerNames();
		if (!ls) return undefined;
		const s = new Set([...ls, ...neededSourceLayers(style)].filter(l => !bneed.has(l)));
		return s.size ? s : undefined;
	})().catch(() => { eneedP = null; return undefined; });
	const build: HpxTileBuilder = async (order, npix, kind, s, signal) => {
		if (signal?.aborted) throw new Error("aborted");
		const t0 = performance.now();
		const data = await source.tile(order, npix, signal, kind === "u" ? uneeds[s] : kind === "b" ? bneed : await eneed());
		const t1 = performance.now();
		if ((data as { __empty?: true }).__empty) return null;
		const t = { order, npix }, partial = !!(data as Record<string, unknown>)[HPX_PARTIAL];
		if (kind === "u") {
			const maxOrder = await (top ??= source.index().then(i => i.maxOrder));
			// 塗りを最も細かい段のタイルの 1/8 の大きさまで細分する（2026-12-12：1/4・上限 32 では z20 で弦の沈み〔N8 の下敷きで数 cm〕が海の色に負けて地面が青みがかった・Kenji の z20 の要望）：粗いタイルの大きな三角形は弦＝球の内側に沈み（Norder 9 で 3〜6 m）、z16 から下地（海の色）に負けて陸が水色になった（本人 2026-11-30「z=18 で基底の色が水色になる」）
			const p = buildHpxTilePayload(hpxToTileFrame(data as DecodedTile), t, style, { fillCells: Math.min(128, 2 ** Math.max(0, maxOrder - order + 3)) });
			p.labels = []; p.buildings = null;
			if (li0) for (const op of p.dl.ops) op.li += li0;
			if (partial) p.partial = true;
			p.t = { fetch: t1 - t0, build: performance.now() - t1, ...netDec(data) };
			return p;
		}
		// 森の木（?trees=1・trees.ts）：最も細かい段の普通のタイルに、緑の面（自分か祖先の landuse）から木のメッシュの層を足す（枠を写す前＝y 上向き）
		let tms = 0;
		if (trees && kind === "e" && order === await (top ??= source.index().then(i => i.maxOrder))) {
			const t2 = performance.now();
			if (typeof trees === "object" && trees.osm) osmTrees(data as DecodedTile, order, npix, trees, hpxTileProj(t).sideM);   // OSM の木の束の点だけ（森には生やさない）
			else await addTrees(data as DecodedTile, order, npix, hpxTileProj(t).sideM, async (o, n) => { const d = await source.tile(o, n, signal, new Set(["landuse"])); return (d as { __empty?: true }).__empty ? null : d as DecodedTile; }, trees);
			tms = performance.now() - t2;
		}
		const frame = hpxToTileFrame(data as DecodedTile);
		// 最も細かい段（z15〜z20 で引き伸ばす）だけ、道・水のカーブの角を丸める（hpxsmooth.ts・?smooth=0 で切る側の頁は smooth:false）
		if (kind === "e" && smooth && order === await (top ??= source.index().then(i => i.maxOrder))) smoothTile(frame);
		// 塗りの細分（2026-12-12 Kenji のスクショ・瑪多の南）：粗い段のタイル（N4＝辺 400 km）の塗りは細分しない＝縁が弦のまま 3 km 沈み、隣の N6 の塗りとの間に
		// 隙間（下の色が透ける線）と、のっぺりした菱形が出た（段飛ばしの束＝N5 が無く、少し遠い所が N4 で描かれる）。マス目を N9（約 12 km・沈み 3 m）までにする
		const p = buildHpxTilePayload(frame, t, kind === "b" ? bstyle : style, kind === "b" ? undefined : { fillCells: 2 ** Math.max(0, 9 - order) });
		if (li0) { for (const op of p.dl.ops) op.li += li0; for (const L of p.labels) L.li += li0; }   // 注記の li も同じ帯へ（層の位置に描く字の判定が塗り・線の li と比べる）
		if (partial) p.partial = true;
		if (p.buildings) p.buildings = tallFirst(p.buildings);   // 高い建物を先に（奥のタイルは先頭の tallN 頂点だけ描く・2026-12-18 Kenji「それも高い建物のみ」）
		// 線の高さは GPU が地面のタイルから読む・トンネルは束に焼いた坑口の高さ（tunnel.ts）＝組み立ては標高を待たない（2026-12-19）
		// 建物の足元は束に焼いた地面（groundKey・2026-12-17 の DEM で焼き直し済み・全棟）をそのまま使う＝読み手で DEM から引き直さない（Kenji 12-12・12-18）
		p.t = { fetch: t1 - t0, build: performance.now() - t1, ...netDec(data) };
		if (tms) (p.t as { trees?: number }).trees = tms;
		return p;
	};
	return build;
}
/** worker の中で：設定から読み口と組み役を作る */
export function createHpxBuilder(init: HpxBuildInit): HpxTileBuilder {
	const main = createHpxVtSource({ baseUrl: init.baseUrl });
	const extras = ([] as string[]).concat(init.extraUrl ?? []).map(u => isHpxParquetUrl(u) ? createHpxParquetSource(u) : createHpxVtSource({ baseUrl: u }));   // HEALPix 順の GeoParquet も足しの束に（healpix-pq-src.ts）
	const source = extras.length ? combineHpxVtSources(main, extras, e => console.warn("[equalTiles] extra failed", (e as Error)?.message ?? e)) : main;
	const b = hpxTileBuilder(source, init.style, init.li0, init.underlays, true, init.trees ? (init.trees === true ? {} : init.trees) : null);
	b.seed = (index, which) => source.seed?.(index, which);
	return b;
}
