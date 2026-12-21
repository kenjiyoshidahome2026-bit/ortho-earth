// EqualTiles の標高（hpxdem.ts の読み口）を、地形の「標高ソースの 4 つの口」（dem-src.ts の DemSource＝cell・height・heightSync・covers）にする（2026-12-02）。
// spec＝{ type:"equaltiles-dem", url:"<index.json と face{f}.pmtiles の置き場>", dtm?, bounds?, maxOrder? }。createDemSource（dem-src.ts）が type で振り分ける＝
// 地形（terrain.ts・render worker）も 1 点の標高（globe の getHeight・unproject・main）も、raster-dem と同じ道でこの束を読む。描く側（アトラス・シェーダ）は無変更。
// セルは経緯度の格子点（row0＝北）＝terrain.ts の約束。段は「標本の間隔（m）を満たす、束に在る段」＝束の目録の定義から選ぶ（hpxDemOrderFor・2026-12-16）。
import { sharedHpxDem, hpxDemOrderFor, hpxDemPixelM, hpxDemMPerPxOfZoom, type HpxDem, type HpxDemIndex } from "./hpxdem.ts";
import type { DemCell, DemSource, DemSpec } from "../dem-src.ts";
import { BODY_CIRC_M, BODY_A_M } from "../ellipsoid.ts";   // 天体の大きさ（地球は今までの値・月は 1737.4 km）

export interface HpxDemSpecInput { type: "equaltiles-dem"; url: string; dtm?: boolean; bounds?: number[] | null; /** これより細かい段を使わない（確かめ用：9 にすると日本の Norder 10 を読まない） */ maxOrder?: number | null; lowMem?: boolean; /** 地形のセルに使う段を飛び飛びにする（中抜き・例 [4, 7, 10]＝要る段以下で最も細かい物へ丸める＝寄り引きで同じタイルを使い回す・2026-12-09 確かめ用） */ levels?: number[] | null; /** 地形のセルの段を何段粗くするか（確かめ用） */ coarser?: number; /** 粗い起伏を先に（2026-12-22・既定 false・月の頁だけ）：要る段の標高が揃う前に、手元の粗い段で窓を仮に埋める（cellNow） */ coarseFirst?: boolean; [k: string]: unknown }

export function createHpxDemSource(spec0: HpxDemSpecInput, opts: { dem?: HpxDem | null } = {}): DemSource {
	if (!opts.dem && !(typeof spec0.url === "string" && spec0.url)) throw new Error("dem: equaltiles-dem needs url");
	const dem = opts.dem ?? sharedHpxDem(spec0.url, { lowMem: !!spec0.lowMem });
	const cap = Number.isInteger(spec0.maxOrder) ? spec0.maxOrder as number : null;
	const bounds = Array.isArray(spec0.bounds) && spec0.bounds.length === 4 ? spec0.bounds.slice() : null;
	// DemSpec の形（terrain.ts は dtm・bounds だけを見る）。maxzoom＝束の最も細かい段の 1 画素に見合うメルカトルの z（hpxDemMPerPxOfZoom の逆）
	const spec: DemSpec = { tiles: [], encoding: "hpxd", tileSize: 512, minzoom: 0, maxzoom: 13, bounds, dtm: !!spec0.dtm, cellZoom: null, headers: null, credentials: "omit", redFactor: 1, greenFactor: 1, blueFactor: 1, baseShift: 0 };
	const inBounds = (w: number, s: number, e: number, n: number): boolean => !bounds || !(e < bounds[0] || w > bounds[2] || n < bounds[1] || s > bounds[3]);
	let IX: HpxDemIndex | null = null;
	/** 1 点の高さの段：zHint（メルカトルの z）を 1 画素の m に直し、それを満たす束に在る段（目録が届く前は最も細かい段） */
	const orderOf = (zHint: number | null | undefined): number | null => { const k = IX && Number.isFinite(zHint) ? hpxDemOrderFor(IX, hpxDemMPerPxOfZoom(zHint as number)) : null; return cap === null ? k : k === null ? cap : Math.min(cap, k); };
	const levels = Array.isArray(spec0.levels) ? spec0.levels.filter(Number.isInteger).sort((x, y) => x - y) : [], coarser = Number.isInteger(spec0.coarser) ? Math.max(0, spec0.coarser as number) : 0;
	// セルの段＝標本の間隔（度→m）を満たす、束に在る段のうち最も粗い段（2026-12-16 Kenji「決め打ちで読んでるのがいけない」）。
	// 前＝「10° は Norder 4」の決め打ちに「5° 以上は 2 倍粗く」「demcoarse で 1 段粗く」「束に無い段は親」を重ね、10° のセルが Norder 1（富士山 2,305 m）まで落ちていた。
	// coarser（?demcoarse=N）＝欲しい細かさを 2^N 倍に粗く頼む・levels（?demlv=）＝その中の段だけを使う（どちらも確かめ用の旗・既定は無し）
	const orderOfCell = (ix: HpxDemIndex, width: number, d: number): number => {
		let k = hpxDemOrderFor(ix, d * (BODY_A_M === 6378137 ? 111319.49079327357 : BODY_A_M * Math.PI / 180) * 2 ** coarser);
		if (levels.length) { const ok = levels.filter(l => l <= k && hpxDemOrderFor(ix, hpxDemPixelM(l, width)) === l); if (ok.length) k = ok[ok.length - 1]; }
		return k;
	};
	const ready = dem.index().then(i => { IX = i; spec.maxzoom = Math.log2(BODY_CIRC_M / 512 / hpxDemPixelM(Math.min(cap ?? i.maxOrder, i.maxOrder), i.width)); });
	ready.catch(() => {});
	return {
		spec, ready,
		// 全球（bounds 無し）＝地形の床（R90）も、この束のセルで埋める（地球の全球アトラスを混ぜない・月の頁で地球の起伏が透けた 2026-12-21）
		global: !bounds,
		covers: (lng0, lat0, range = 1) => inBounds(lng0, lat0, lng0 + range, lat0 + range),
		height: (lon, lat, zHint = null) => inBounds(lon, lat, lon, lat) ? dem.height(lon, lat, orderOf(zHint)).catch(() => NaN) : Promise.resolve(NaN),
		heightSync: (lon, lat, zHint = null) => inBounds(lon, lat, lon, lat) ? dem.heightSync(lon, lat, orderOf(zHint)) : NaN,
		async cell(lng0, lat0, range = 1, N = 1025): Promise<DemCell | null> {
			if (!inBounds(lng0, lat0, lng0 + range, lat0 + range)) return null;
			const d = range / (N - 1), lons = new Float64Array(N), lats = new Float64Array(N);
			for (let c = 0; c < N; c++) lons[c] = lng0 + c * d;
			for (let r = 0; r < N; r++) lats[r] = lat0 + range - r * d;   // row0＝北
			const i = await dem.index(), ix = cap === null ? i : { ...i, maxOrder: Math.min(cap, i.maxOrder) };
			const k = orderOfCell(ix, i.width, d);
			const { data } = await dem.sample(lons, lats, { order: k, sea: true });   // 負値（海底・海面下の陸）は通す＝0 へ寄せるかは terrain（seafloor／negative）が決める
			return { data, width: N, height: N, lng: lng0, lat: lat0, range, source: "dem-equaltiles", valid: 1 };
		},
		// 粗い起伏を先に（coarseFirst の時だけ在る口・2026-12-22 Kenji「画像が先に到着した場合も存在する DEM を使って凹凸を描画する」）：
		// cell と同じ格子を手元のタイルだけで（取りに出さない）。要る段が揃っている・目録がまだ・手元に何も無い＝null（cell を待つ）。terrain は控えに入れない
		...(spec0.coarseFirst === true && dem.sampleNow ? {
			async cellNow(lng0: number, lat0: number, range = 1, N = 1025): Promise<DemCell | null> {
				if (!IX || !inBounds(lng0, lat0, lng0 + range, lat0 + range)) return null;
				const d = range / (N - 1), lons = new Float64Array(N), lats = new Float64Array(N);
				for (let c = 0; c < N; c++) lons[c] = lng0 + c * d;
				for (let r = 0; r < N; r++) lats[r] = lat0 + range - r * d;
				const ix = cap === null ? IX : { ...IX, maxOrder: Math.min(cap, IX.maxOrder) };
				const got = await Promise.resolve(dem.sampleNow!(lons, lats, orderOfCell(ix, IX.width, d), true)).catch(() => null);
				return got ? { data: got.data, width: N, height: N, lng: lng0, lat: lat0, range, source: "dem-equaltiles", valid: 1 } : null;
			},
		} : {}),
	};
}
