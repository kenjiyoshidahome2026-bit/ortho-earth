// EqualTiles（HEALPix のベクタタイル）1 枚の「取る→解く→組む」（2026-11-30）。流れ（healpix-vt-flow）の main の道と、tile worker（workers/tileworker.ts の "hpx"）が同じ関数を使う。
// kind：e＝普通のタイル（塗り・線・注記・建物）／b＝建物だけの子（取り足し）／u＝下敷き（層を絞った祖先・塗りを細分する・注記と建物は無し）
import { hpxToTileFrame } from "./tilegrid.ts";
import { buildHpxTilePayload, type TilePayload } from "./tilepayload.ts";
import { createHpxVtSource, combineHpxVtSources, HPX_PARTIAL, type HpxVtSource } from "./healpix-vt-src.ts";
import type { Style } from "./build.ts";
import type { DecodedTile } from "./tileformat.ts";

export type HpxBuildKind = "e" | "b" | "u";
/** 組み役：無いタイル（空）は null */
export type HpxTileBuilder = (order: number, npix: number, kind: HpxBuildKind, s: number, signal?: AbortSignal | null) => Promise<TilePayload | null>;
/** worker へ運ぶ設定（structured clone できる物だけ） */
export interface HpxBuildInit { style: Style; baseUrl: string; extraUrl?: string | null; li0: number; /** 下敷きごとの層の名前 */ underlays: string[][] }

export function hpxTileBuilder(source: HpxVtSource, style: Style, li0: number, underlays: readonly (readonly string[])[]): HpxTileBuilder {
	const bstyle: Style = { layers: [], schema: style.schema }, uneeds = underlays.map(l => new Set(l));
	let top: Promise<number> | null = null;
	return async (order, npix, kind, s, signal) => {
		const data = await source.tile(order, npix, signal, kind === "u" ? uneeds[s] : undefined);
		if ((data as { __empty?: true }).__empty) return null;
		const t = { order, npix }, partial = !!(data as Record<string, unknown>)[HPX_PARTIAL];
		if (kind === "u") {
			const maxOrder = await (top ??= source.index().then(i => i.maxOrder));
			// 塗りを最も細かい段のタイルの大きさまで細分する：粗いタイルの大きな三角形は弦＝球の内側に沈み（Norder 9 で 3〜6 m）、z16 から下地（海の色）に負けて陸が水色になった（本人 2026-11-30「z=18 で基底の色が水色になる」）
			const p = buildHpxTilePayload(hpxToTileFrame(data as DecodedTile), t, style, { fillCells: Math.min(32, 2 ** Math.max(0, maxOrder - order + 2)) });
			p.labels = []; p.buildings = null;
			if (li0) for (const op of p.dl.ops) op.li += li0;
			if (partial) p.partial = true;
			return p;
		}
		const p = buildHpxTilePayload(hpxToTileFrame(data as DecodedTile), t, kind === "b" ? bstyle : style);
		if (li0) { for (const op of p.dl.ops) op.li += li0; for (const L of p.labels) L.li += li0; }   // 注記の li も同じ帯へ（層の位置に描く字の判定が塗り・線の li と比べる）
		if (partial) p.partial = true;
		return p;
	};
}
/** worker の中で：設定から読み口と組み役を作る */
export function createHpxBuilder(init: HpxBuildInit): HpxTileBuilder {
	const main = createHpxVtSource({ baseUrl: init.baseUrl });
	const source = init.extraUrl ? combineHpxVtSources(main, createHpxVtSource({ baseUrl: init.extraUrl }), e => console.warn("[equalTiles] extra failed", (e as Error)?.message ?? e)) : main;
	return hpxTileBuilder(source, init.style, init.li0, init.underlays);
}
