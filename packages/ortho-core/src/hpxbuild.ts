// EqualTiles（HEALPix のベクタタイル）1 枚の「取る→解く→組む」（2026-11-30）。流れ（healpix-vt-flow）の main の道と、tile worker（workers/tileworker.ts の "hpx"）が同じ関数を使う。
// kind：e＝普通のタイル（塗り・線・注記・建物）／b＝建物だけの子（取り足し）／u＝下敷き（層を絞った祖先・塗りを細分する・注記と建物は無し）
import { smoothTile } from "./hpxsmooth.ts";
import { hpxToTileFrame } from "./tilegrid.ts";
import { buildHpxTilePayload, type TilePayload } from "./tilepayload.ts";
import { createHpxVtSource, combineHpxVtSources, HPX_PARTIAL, hpxTileTime, type HpxVtSource, type HpxVtIndex } from "./healpix-vt-src.ts";
import { createHpxParquetSource, isHpxParquetUrl } from "./healpix-pq-src.ts";
import type { Style } from "./build.ts";
import { neededSourceLayers } from "./decode.ts";
import type { DecodedTile } from "./tileformat.ts";
import { HAB_BIAS } from "./scene.ts";
import { buildingsMeshLayers, tallFirst, type BuildingsSchema } from "./buildings.ts";
import { sharedHpxDem, hpxGroundError, type HpxDem } from "./elevation/hpxdem.ts";
import type { HpxGroundRequest, HpxGroundResponse } from "./hpxground-serve.ts";

export type HpxBuildKind = "e" | "b" | "u";
/** 組み役：無いタイル（空）は null */
export type HpxTileBuilder = ((order: number, npix: number, kind: HpxBuildKind, s: number, signal?: AbortSignal | null, /** 線の高さを焼かない（描かない奥・描く側は焼いていない線の標高を自分で引く） */ flat?: boolean) => Promise<TilePayload | null>) & { /** main が読んだ目録を渡す（createHpxBuilder の組み役だけ） */ seed?: (index: HpxVtIndex, which?: "extra" | number) => void };
/** worker へ運ぶ設定（structured clone できる物だけ） */
export interface HpxBuildInit { style: Style; baseUrl: string; /** 足しの束（緑と地名・建物など）。いくつでも */ extraUrl?: string | string[] | null; li0: number; /** 下敷きごとの層の名前 */ underlays: string[][]; /** 線の端点へ地面の高さを焼く（タイル単位の地面＝?ground=tiles の時だけ渡す） */ ground?: HpxBuildGround | null; /** DEM を先に（2026-12-11 Kenji）：1 枚を取る前に、そのタイルの所の標高タイル（束の最も細かい段まで）を読む＝地形と同じ worker の控えに入る */ demFirst?: { url: string; lowMem?: boolean } | null }
/** 高さを焼く元：EqualTiles の標高の置き場と、地面（hpxground.ts）と同じ誤差の決め方＝同じ番地なら同じ三角形の面になる */
export interface HpxBuildGround { url: string; errorPx?: number; minErrorM?: number; maxOrder?: number | null; lowMem?: boolean }
/** 焼く役（読み手と誤差）。試験は dem を直に渡す */
export interface HpxGroundBake { dem: HpxDem; /** 高さを引く口（無ければ dem）：標高の共通の列の持ち場の worker＝地形と同じ控えの地面（2026-12-18） */ heights?: Pick<HpxDem, "surfaceHeights" | "groundHeights">; errorPx?: number; minErrorM?: number; maxOrder?: number | null }

/** 高さを引く：仮の地面（隣の標高タイルを待たずに縁を外挿した物）から引いたら soft＝呼び手がタイルに印を付け、後で組み直す */
async function heightsOf(g: HpxGroundBake, order: number, npix: number, lons: ArrayLike<number>, lats: ArrayLike<number>, width: number): Promise<{ h: Float32Array; soft: boolean } | null> {
	const src = g.heights ?? g.dem, err = hpxGroundError(order, width, g.errorPx, g.minErrorM), o = { maxOrder: g.maxOrder ?? null };
	if (src.groundHeights) return src.groundHeights(order, npix, lons, lats, err, o);
	const h = await src.surfaceHeights(order, npix, lons, lats, err, o);
	return h ? { h, soft: false } : null;
}

/** 線の端点へ、番地 (order, npix) の地面（RTIN の面）の高さを焼く＝op.hab（m＋HAB_BIAS）。標高の無い番地・失敗は焼かない（描く側が今までどおり標高を引く） */
/** 返り値＝仮の地面から焼いた（後で焼き直す） */
export async function bakeLineHeights(p: TilePayload, order: number, npix: number, g: HpxGroundBake, tunnels?: ReadonlySet<number>): Promise<boolean> {
	const lines = p.dl.ops.filter(op => op.kind === "line" && op.half.length);
	if (!lines.length) return false;
	let n = 0; for (const op of lines) if (op.kind === "line") n += op.half.length;
	const lons = new Float64Array(n * 2), lats = new Float64Array(n * 2), ox = p.origin[0], oy = p.origin[1];
	let k = 0;
	for (const op of lines) if (op.kind === "line") for (let i = 0; i < op.half.length; i++) { lons[k] = ox + op.P1[2 * i]; lats[k++] = oy + op.P1[2 * i + 1]; lons[k] = ox + op.P2[2 * i]; lats[k++] = oy + op.P2[2 * i + 1]; }
	const width = (await g.dem.index()).width;
	const got = await heightsOf(g, order, npix, lons, lats, width);
	if (!got) return false;
	const hs = got.h;
	k = 0;
	const pre = new Map<object, Float32Array>();   // 坑口から決めた高さ（build.ts の tun・2026-12-17）は地面で上書きしない＝トンネル全体を結ぶ直線のまま
	for (const op of lines) if (op.kind === "line") {
		if (op.hab) pre.set(op, op.hab);
		const hab = new Float32Array(op.half.length * 2);
		for (let i = 0; i < hab.length; i++) { const h = hs[k++]; hab[i] = Number.isFinite(h) ? h + HAB_BIAS : 0; }
		op.hab = hab;
	}
	if (tunnels?.size) straightenTunnels(lines, tunnels, Math.cos(oy * Math.PI / 180));
	for (const [op, h0] of pre) { const h = (op as { hab: Float32Array }).hab; for (let i = 0; i < h0.length; i++) if (h0[i] > 0) h[i] = h0[i]; }
	return got.soft;
}

/** トンネルの線（tunnels＝その層の li）を地面に沿わせず、坑口と坑口の間を直線（長さに比例）で結ぶ（2026-12-12・Kenji「トンネル内は直線で描く方がリアリティがあります」）。
 *  線分の並びを、端と端がつながる鎖に戻す。鎖の端が地上の線（他の層）の点と同じ所＝坑口＝地面の高さ。タイルの縁で切れた端（坑口でない）は高さが分からない：
 *  坑口が 1 つ＝その高さで水平・坑口が無い（長いトンネルの中ほど）＝鎖の上の地面の最も低い所で水平（山の上に浮かせない）。高さは焼いた hab（地面＋HAB_BIAS）を置き換える */
export function straightenTunnels(lines: TilePayload["dl"]["ops"], tunnels: ReadonlySet<number>, cosLat = 1): void {
	const key = (x: number, y: number): string => `${Math.round(x * 1e7)},${Math.round(y * 1e7)}`;
	const surface = new Set<string>();
	for (const op of lines) if (op.kind === "line" && !tunnels.has(op.li)) for (let i = 0; i < op.half.length; i++) { surface.add(key(op.P1[2 * i], op.P1[2 * i + 1])); surface.add(key(op.P2[2 * i], op.P2[2 * i + 1])); }
	for (const op of lines) {
		if (op.kind !== "line" || !tunnels.has(op.li) || !op.hab) continue;
		const n = op.half.length, hab = op.hab;
		for (let s = 0; s < n;) {
			let e = s;   // 鎖＝s..e（次の線分の始まりが今の線分の終わりと同じ間）
			while (e + 1 < n && op.P2[2 * e] === op.P1[2 * e + 2] && op.P2[2 * e + 1] === op.P1[2 * e + 3]) e++;
			const len = new Float64Array(e - s + 2); let L = 0;
			for (let i = s; i <= e; i++) { const dx = op.P2[2 * i] - op.P1[2 * i], dy = (op.P2[2 * i + 1] - op.P1[2 * i + 1]); L += Math.hypot(dx * cosLat, dy); len[i - s + 1] = L; }
			const ha = hab[2 * s], hb = hab[2 * e + 1];
			const pa = ha > 0 && surface.has(key(op.P1[2 * s], op.P1[2 * s + 1])), pb = hb > 0 && surface.has(key(op.P2[2 * e], op.P2[2 * e + 1]));
			let lo = Infinity; for (let i = 2 * s; i <= 2 * e + 1; i++) if (hab[i] > 0 && hab[i] < lo) lo = hab[i];
			if (lo === Infinity) { s = e + 1; continue; }   // 地面を焼けなかった鎖はそのまま
			const h0 = pa ? ha : pb ? hb : lo, h1 = pb ? hb : pa ? ha : lo;
			const at = (j: number): number => L > 0 ? h0 + (h1 - h0) * (len[j] / L) : h0;
			for (let i = s; i <= e; i++) { hab[2 * i] = at(i - s); hab[2 * i + 1] = at(i - s + 1); }
			s = e + 1;
		}
	}
}

/** 建物の足元（1 棟＝1 つの基準点）へ、番地 (order, npix) の地面の高さを焼く＝buildings.base（頂点ごと・m＋HAB_BIAS）。同じ基準点が続く頂点は 1 度だけ引く */
export async function bakeBuildingHeights(p: TilePayload, order: number, npix: number, g: HpxGroundBake): Promise<boolean> {
	const b = p.buildings; if (!b || !b.shade.length) return false;
	const n = b.shade.length, a = b.anchor, ox = p.origin[0], oy = p.origin[1], run = new Uint32Array(n), lons: number[] = [], lats: number[] = [];
	for (let i = 0; i < n; i++) { if (i === 0 || a[2 * i] !== a[2 * i - 2] || a[2 * i + 1] !== a[2 * i - 1]) { lons.push(ox + a[2 * i]); lats.push(oy + a[2 * i + 1]); } run[i] = lons.length - 1; }
	const width = (await g.dem.index()).width;
	const got = await heightsOf(g, order, npix, lons, lats, width);
	if (!got) return false;
	const hs = got.h;
	const base = new Float32Array(n);
	for (let i = 0; i < n; i++) { const h = hs[run[i]]; base[i] = Number.isFinite(h) ? h + HAB_BIAS : 0; }
	b.base = base;
	return got.soft;
}

const netDec = (d: unknown): { net?: number; dec?: number; kb?: number; wire?: number; loop?: number } => { const x = d && typeof d === "object" ? hpxTileTime.get(d) : undefined; return x ? { net: x.net, dec: x.dec, kb: x.kb, wire: x.wire, loop: x.loop } : {}; };

export function hpxTileBuilder(source: HpxVtSource, style: Style, li0: number, underlays: readonly (readonly string[])[], ground: HpxGroundBake | null = null, demFirst: HpxDem | null = null, smooth = true): HpxTileBuilder {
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
	// トンネルの層（metadata の "ortho:tunnel"）＝線の高さを坑口の間の直線にする（straightenTunnels）
	const tunnelLi = new Set(style.layers.flatMap((L, i) => (L as { metadata?: Record<string, unknown> }).metadata?.["ortho:tunnel"] ? [i + li0] : []));
	const build: HpxTileBuilder = async (order, npix, kind, s, signal, flat) => {
		const demMs = await demBefore(order, npix, signal);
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
			p.t = { fetch: t1 - t0, build: performance.now() - t1, ...netDec(data), ...(demFirst ? { dem: demMs } : {}) };
			return p;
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
		const t2 = performance.now();
		// 道を描かない奥のタイル（flat・healpix-vt-flow の roadsInView）は線の高さを焼かない（2026-12-18 実測：焼くが worker の時間の 9 割・東村山 75° で 191 枚 62 秒）
		// 仮の地面（隣の標高タイルを待たずに縁を外挿）から焼いた 1 枚は partial の印＝出し続けて、待ちの後に組み直して差し替える（足しの束だけ読めなかった時と同じ道・2026-12-18）
		let soft = false;
		if (ground && kind === "e" && !flat) soft = await bakeLineHeights(p, order, npix, ground, tunnelLi).catch(e => { console.warn("[equalTiles] line height bake failed", (e as Error)?.message ?? e); return false; });   // 焼けなくても線は出す
		if (ground && p.buildings) soft = await bakeBuildingHeights(p, order, npix, ground).catch(e => { console.warn("[equalTiles] building height bake failed", (e as Error)?.message ?? e); return false; }) || soft;   // 建物だけの子（b）も
		if (soft) p.partial = true;
		p.t = { fetch: t1 - t0, build: t2 - t1, bake: performance.now() - t2, ...netDec(data), ...(demFirst ? { dem: demMs } : {}) };
		return p;
	};
	return build;
}
/** worker の中で：設定から読み口と組み役を作る */
/** 標高の共通の列へ高さだけを頼む口（port の上の小さな呼び手）。hpxground-remote は使わない＝そちらは ground worker を作る口（builtinWorkers）を引き込み、
 *  tile worker → ground worker → tile worker の worker の輪になって vite の build が通らない（2026-12-18・Cloudflare Pages で落ちた） */
function portHeights(port: MessagePort, url: string, lowMem: boolean): Pick<HpxDem, "surfaceHeights" | "groundHeights"> {
	const wait = new Map<number, { ok: (v: never) => void; ng: (e: Error) => void }>();
	let seq = 0;
	port.onmessage = (e: MessageEvent<HpxGroundResponse>) => { const r = e.data, p = wait.get(r.id); if (!p) return; wait.delete(r.id); if (r.ok) p.ok((r.value ?? null) as never); else p.ng(new Error(r.error)); };
	port.postMessage({ type: "init", url, lowMem } satisfies HpxGroundRequest);   // 列の init と同じ形＝同じ読み口（列が重ねて送らない）
	const ask = <T>(method: "surfaceHeights" | "groundHeights", order: number, npix: number, lons: ArrayLike<number>, lats: ArrayLike<number>, maxError: number, opts?: { maxOrder?: number | null }): Promise<T> => new Promise((ok, ng) => {
		const id = ++seq; wait.set(id, { ok: ok as (v: never) => void, ng });
		const lo = Float64Array.from(lons), la = Float64Array.from(lats);
		port.postMessage({ type: "call", id, method, args: [order, npix, lo, la, maxError, opts ?? {}] } satisfies HpxGroundRequest, [lo.buffer, la.buffer]);
	});
	return {
		surfaceHeights: (order, npix, lons, lats, maxError, opts) => ask("surfaceHeights", order, npix, lons, lats, maxError, opts),
		groundHeights: (order, npix, lons, lats, maxError, opts) => ask("groundHeights", order, npix, lons, lats, maxError, opts),
	};
}
export function createHpxBuilder(init: HpxBuildInit, /** 高さを頼む口（標高の共通の列・tile worker の hpxDemClient） */ demClient?: MessagePort | null): HpxTileBuilder {
	const main = createHpxVtSource({ baseUrl: init.baseUrl });
	const extras = ([] as string[]).concat(init.extraUrl ?? []).map(u => isHpxParquetUrl(u) ? createHpxParquetSource(u) : createHpxVtSource({ baseUrl: u }));   // HEALPix 順の GeoParquet も足しの束に（healpix-pq-src.ts）
	const source = extras.length ? combineHpxVtSources(main, extras, e => console.warn("[equalTiles] extra failed", (e as Error)?.message ?? e)) : main;
	const g = init.ground?.url ? { dem: sharedHpxDem(typeof location !== "undefined" ? new URL(init.ground.url, location.href).href : init.ground.url, { lowMem: !!init.ground.lowMem }), errorPx: init.ground.errorPx, minErrorM: init.ground.minErrorM, maxOrder: init.ground.maxOrder ?? null } : null;
	if (g && demClient) {   // 高さは標高の共通の列へ（持ち場の worker が地形と同じ控えの地面で答える）。読み口の名は列の init と同じ形（demFirst と同じ置き場なら同じ読み口）
		(g as HpxGroundBake).heights = portHeights(demClient, typeof location !== "undefined" ? new URL(init.ground!.url, location.href).href : init.ground!.url, !!init.ground!.lowMem);
	}
	const df = init.demFirst?.url ? sharedHpxDem(init.demFirst.url, { lowMem: !!init.demFirst.lowMem }) : null;   // 標高の頼みの口（共通の worker）と同じ読み口・同じ控え
	const b = hpxTileBuilder(source, init.style, init.li0, init.underlays, g, df);
	b.seed = (index, which) => source.seed?.(index, which);
	return b;
}
