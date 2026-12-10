// EqualTiles（HEALPix のベクタタイル）1 枚の「取る→解く→組む」（2026-11-30）。流れ（healpix-vt-flow）の main の道と、tile worker（workers/tileworker.ts の "hpx"）が同じ関数を使う。
// kind：e＝普通のタイル（塗り・線・注記・建物）／b＝建物だけの子（取り足し）／u＝下敷き（層を絞った祖先・塗りを細分する・注記と建物は無し）
import { hpxToTileFrame } from "./tilegrid.ts";
import { buildHpxTilePayload, type TilePayload } from "./tilepayload.ts";
import { createHpxVtSource, combineHpxVtSources, HPX_PARTIAL, hpxTileTime, type HpxVtSource, type HpxVtIndex } from "./healpix-vt-src.ts";
import type { Style } from "./build.ts";
import type { DecodedTile } from "./tileformat.ts";
import { HAB_BIAS } from "./scene.ts";
import { buildingsMeshLayers, type BuildingsSchema } from "./buildings.ts";
import { sharedHpxDem, hpxGroundError, type HpxDem } from "./elevation/hpxdem.ts";

export type HpxBuildKind = "e" | "b" | "u";
/** 組み役：無いタイル（空）は null */
export type HpxTileBuilder = ((order: number, npix: number, kind: HpxBuildKind, s: number, signal?: AbortSignal | null) => Promise<TilePayload | null>) & { /** main が読んだ目録を渡す（createHpxBuilder の組み役だけ） */ seed?: (index: HpxVtIndex, which?: "extra" | number) => void };
/** worker へ運ぶ設定（structured clone できる物だけ） */
export interface HpxBuildInit { style: Style; baseUrl: string; /** 足しの束（緑と地名・建物など）。いくつでも */ extraUrl?: string | string[] | null; li0: number; /** 下敷きごとの層の名前 */ underlays: string[][]; /** 線の端点へ地面の高さを焼く（タイル単位の地面＝?ground=tiles の時だけ渡す） */ ground?: HpxBuildGround | null; /** DEM を先に（2026-12-11 Kenji）：1 枚を取る前に、そのタイルの所の標高タイル（束の最も細かい段まで）を読む＝地形と同じ worker の控えに入る */ demFirst?: { url: string; lowMem?: boolean } | null }
/** 高さを焼く元：EqualTiles の標高の置き場と、地面（hpxground.ts）と同じ誤差の決め方＝同じ番地なら同じ三角形の面になる */
export interface HpxBuildGround { url: string; errorPx?: number; minErrorM?: number; maxOrder?: number | null; lowMem?: boolean }
/** 焼く役（読み手と誤差）。試験は dem を直に渡す */
export interface HpxGroundBake { dem: HpxDem; errorPx?: number; minErrorM?: number; maxOrder?: number | null }

/** 線の端点へ、番地 (order, npix) の地面（RTIN の面）の高さを焼く＝op.hab（m＋HAB_BIAS）。標高の無い番地・失敗は焼かない（描く側が今までどおり標高を引く） */
export async function bakeLineHeights(p: TilePayload, order: number, npix: number, g: HpxGroundBake): Promise<void> {
	const lines = p.dl.ops.filter(op => op.kind === "line" && op.half.length);
	if (!lines.length) return;
	let n = 0; for (const op of lines) if (op.kind === "line") n += op.half.length;
	const lons = new Float64Array(n * 2), lats = new Float64Array(n * 2), ox = p.origin[0], oy = p.origin[1];
	let k = 0;
	for (const op of lines) if (op.kind === "line") for (let i = 0; i < op.half.length; i++) { lons[k] = ox + op.P1[2 * i]; lats[k++] = oy + op.P1[2 * i + 1]; lons[k] = ox + op.P2[2 * i]; lats[k++] = oy + op.P2[2 * i + 1]; }
	const width = (await g.dem.index()).width;
	const hs = await g.dem.surfaceHeights(order, npix, lons, lats, hpxGroundError(order, width, g.errorPx, g.minErrorM), { maxOrder: g.maxOrder ?? null });
	if (!hs) return;
	k = 0;
	for (const op of lines) if (op.kind === "line") {
		const hab = new Float32Array(op.half.length * 2);
		for (let i = 0; i < hab.length; i++) { const h = hs[k++]; hab[i] = Number.isFinite(h) ? h + HAB_BIAS : 0; }
		op.hab = hab;
	}
}

/** 建物の足元（1 棟＝1 つの基準点）へ、番地 (order, npix) の地面の高さを焼く＝buildings.base（頂点ごと・m＋HAB_BIAS）。同じ基準点が続く頂点は 1 度だけ引く */
export async function bakeBuildingHeights(p: TilePayload, order: number, npix: number, g: HpxGroundBake): Promise<void> {
	const b = p.buildings; if (!b || !b.shade.length) return;
	const n = b.shade.length, a = b.anchor, ox = p.origin[0], oy = p.origin[1], run = new Uint32Array(n), lons: number[] = [], lats: number[] = [];
	for (let i = 0; i < n; i++) { if (i === 0 || a[2 * i] !== a[2 * i - 2] || a[2 * i + 1] !== a[2 * i - 1]) { lons.push(ox + a[2 * i]); lats.push(oy + a[2 * i + 1]); } run[i] = lons.length - 1; }
	const width = (await g.dem.index()).width;
	const hs = await g.dem.surfaceHeights(order, npix, lons, lats, hpxGroundError(order, width, g.errorPx, g.minErrorM), { maxOrder: g.maxOrder ?? null });
	if (!hs) return;
	const base = new Float32Array(n);
	for (let i = 0; i < n; i++) { const h = hs[run[i]]; base[i] = Number.isFinite(h) ? h + HAB_BIAS : 0; }
	b.base = base;
}

const netDec = (d: unknown): { net?: number; dec?: number; kb?: number } => { const x = d && typeof d === "object" ? hpxTileTime.get(d) : undefined; return x ? { net: x.net, dec: x.dec, kb: x.kb } : {}; };

export function hpxTileBuilder(source: HpxVtSource, style: Style, li0: number, underlays: readonly (readonly string[])[], ground: HpxGroundBake | null = null, demFirst: HpxDem | null = null): HpxTileBuilder {
	let demTop: Promise<number> | null = null;
	// そのタイルの所の標高タイル（タイルの段と束の最も細かい段の小さい方の祖先）を先に読む。読めなくてもタイルは出す
	const demBefore = async (order: number, npix: number, signal?: AbortSignal | null): Promise<number> => {
		if (!demFirst) return 0;
		const t0 = performance.now();
		try {
			const top = await (demTop ??= demFirst.index().then(i => i.maxOrder, e => { demTop = null; throw e; }));
			const k = Math.min(order, top);
			await demFirst.tile(k, Math.floor(npix / 4 ** (order - k)), signal);
		} catch { /* 標高が無い・失敗＝待たずに進む */ }
		return performance.now() - t0;
	};
	const bstyle: Style = { layers: [], schema: style.schema }, uneeds = underlays.map(l => new Set(l));
	// 建物だけの取り足し（kind "b"）は建物の層だけ解読する（2026-12-02・本人「建物を減らすのは最後の手段・別の高速化を」＝道・水・注記の層を解いて捨てていた）
	const bs = style.schema?.buildings as BuildingsSchema | undefined, bl = bs?.layer, bneed = bl ? new Set([bl, ...buildingsMeshLayers(bs!)]) : undefined;   // 足形の層とメッシュの層（PLATEAU・2026-12-06）
	let top: Promise<number> | null = null;
	const build: HpxTileBuilder = async (order, npix, kind, s, signal) => {
		const demMs = await demBefore(order, npix, signal);
		if (signal?.aborted) throw new Error("aborted");
		const t0 = performance.now();
		const data = await source.tile(order, npix, signal, kind === "u" ? uneeds[s] : kind === "b" ? bneed : undefined);
		const t1 = performance.now();
		if ((data as { __empty?: true }).__empty) return null;
		const t = { order, npix }, partial = !!(data as Record<string, unknown>)[HPX_PARTIAL];
		if (kind === "u") {
			const maxOrder = await (top ??= source.index().then(i => i.maxOrder));
			// 塗りを最も細かい段のタイルの大きさまで細分する：粗いタイルの大きな三角形は弦＝球の内側に沈み（Norder 9 で 3〜6 m）、z16 から下地（海の色）に負けて陸が水色になった（本人 2026-11-30「z=18 で基底の色が水色になる」）
			const p = buildHpxTilePayload(hpxToTileFrame(data as DecodedTile), t, style, { fillCells: Math.min(32, 2 ** Math.max(0, maxOrder - order + 2)) });
			p.labels = []; p.buildings = null;
			if (li0) for (const op of p.dl.ops) op.li += li0;
			if (partial) p.partial = true;
			p.t = { fetch: t1 - t0, build: performance.now() - t1, ...netDec(data), ...(demFirst ? { dem: demMs } : {}) };
			return p;
		}
		const p = buildHpxTilePayload(hpxToTileFrame(data as DecodedTile), t, kind === "b" ? bstyle : style);
		if (li0) { for (const op of p.dl.ops) op.li += li0; for (const L of p.labels) L.li += li0; }   // 注記の li も同じ帯へ（層の位置に描く字の判定が塗り・線の li と比べる）
		if (partial) p.partial = true;
		const t2 = performance.now();
		if (ground && kind === "e") await bakeLineHeights(p, order, npix, ground).catch(e => console.warn("[equalTiles] line height bake failed", (e as Error)?.message ?? e));   // 焼けなくても線は出す
		if (ground && p.buildings) await bakeBuildingHeights(p, order, npix, ground).catch(e => console.warn("[equalTiles] building height bake failed", (e as Error)?.message ?? e));   // 建物だけの子（b）も
		p.t = { fetch: t1 - t0, build: t2 - t1, bake: performance.now() - t2, ...netDec(data), ...(demFirst ? { dem: demMs } : {}) };
		return p;
	};
	return build;
}
/** worker の中で：設定から読み口と組み役を作る */
export function createHpxBuilder(init: HpxBuildInit): HpxTileBuilder {
	const main = createHpxVtSource({ baseUrl: init.baseUrl });
	const extras = ([] as string[]).concat(init.extraUrl ?? []).map(u => createHpxVtSource({ baseUrl: u }));
	const source = extras.length ? combineHpxVtSources(main, extras, e => console.warn("[equalTiles] extra failed", (e as Error)?.message ?? e)) : main;
	const g = init.ground?.url ? { dem: sharedHpxDem(typeof location !== "undefined" ? new URL(init.ground.url, location.href).href : init.ground.url, { lowMem: !!init.ground.lowMem }), errorPx: init.ground.errorPx, minErrorM: init.ground.minErrorM, maxOrder: init.ground.maxOrder ?? null } : null;
	const df = init.demFirst?.url ? sharedHpxDem(init.demFirst.url, { lowMem: !!init.demFirst.lowMem }) : null;   // 標高の頼みの口（共通の worker）と同じ読み口・同じ控え
	const b = hpxTileBuilder(source, init.style, init.li0, init.underlays, g, df);
	b.seed = (index, which) => source.seed?.(index, which);
	return b;
}
