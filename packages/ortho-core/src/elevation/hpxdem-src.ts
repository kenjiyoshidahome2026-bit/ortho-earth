// EqualTiles の標高（hpxdem.ts の読み口）を、地形の「標高ソースの 4 つの口」（dem-src.ts の DemSource＝cell・height・heightSync・covers）にする（2026-12-02）。
// spec＝{ type:"equaltiles-dem", url:"<index.json と face{f}.pmtiles の置き場>", dtm?, bounds?, maxOrder? }。createDemSource（dem-src.ts）が type で振り分ける＝
// 地形（terrain.ts・render worker）も 1 点の標高（globe の getHeight・unproject・main）も、raster-dem と同じ道でこの束を読む。描く側（アトラス・シェーダ）は無変更。
// セルは経緯度の格子点（row0＝北）＝terrain.ts の約束。段はセルの密度から選ぶ：10° のセル（1025 点）＝Norder 4・1° ＝ Norder 7・近景と足元の窓＝束の最も細かい段（9・日本は 10）。
import { sharedHpxDem, hpxOrderForZoom, type HpxDem } from "./hpxdem.ts";
import { hpxOrderFor } from "./healpixread.ts";
import type { DemCell, DemSource, DemSpec } from "../dem-src.ts";

export interface HpxDemSpecInput { type: "equaltiles-dem"; url: string; dtm?: boolean; bounds?: number[] | null; /** これより細かい段を使わない（確かめ用：9 にすると日本の Norder 10 を読まない） */ maxOrder?: number | null; lowMem?: boolean; /** 地形のセルに使う段を飛び飛びにする（中抜き・例 [4, 7, 10]＝要る段以下で最も細かい物へ丸める＝寄り引きで同じタイルを使い回す・2026-12-09 確かめ用） */ levels?: number[] | null; /** 地形のセルの段を何段粗くするか（確かめ用） */ coarser?: number; [k: string]: unknown }

export function createHpxDemSource(spec0: HpxDemSpecInput, opts: { dem?: HpxDem | null } = {}): DemSource {
	if (!opts.dem && !(typeof spec0.url === "string" && spec0.url)) throw new Error("dem: equaltiles-dem needs url");
	const dem = opts.dem ?? sharedHpxDem(spec0.url, { lowMem: !!spec0.lowMem });
	const cap = Number.isInteger(spec0.maxOrder) ? spec0.maxOrder as number : null;
	const bounds = Array.isArray(spec0.bounds) && spec0.bounds.length === 4 ? spec0.bounds.slice() : null;
	// DemSpec の形（terrain.ts は dtm・bounds だけを見る）。zoom はメルカトルの目安（Norder＋3）
	const spec: DemSpec = { tiles: [], encoding: "hpxd", tileSize: 512, minzoom: 0, maxzoom: 13, bounds, dtm: !!spec0.dtm, cellZoom: null, headers: null, credentials: "omit", redFactor: 1, greenFactor: 1, blueFactor: 1, baseShift: 0 };
	const inBounds = (w: number, s: number, e: number, n: number): boolean => !bounds || !(e < bounds[0] || w > bounds[2] || n < bounds[1] || s > bounds[3]);
	const orderOf = (zHint: number | null | undefined): number | null => { const k = Number.isFinite(zHint) ? hpxOrderForZoom(zHint as number) : null; return cap === null ? k : k === null ? cap : Math.min(cap, k); };
	const levels = Array.isArray(spec0.levels) ? spec0.levels.filter(Number.isInteger).sort((x, y) => x - y) : [], coarser = Number.isInteger(spec0.coarser) ? Math.max(0, spec0.coarser as number) : 0;
	/** セルの段：要る段から coarser 段粗く・levels があれば、それ以下で最も細かい段へ（無ければ levels の最も粗い段） */
	const cellOrder = (k: number, min: number): number => { k = Math.max(min, k - coarser); if (!levels.length) return k; let o = levels[0]; for (const l of levels) if (l <= k) o = l; return Math.max(min, o); };
	const ready = dem.index().then(i => { spec.maxzoom = Math.min(cap ?? i.maxOrder, i.maxOrder) + 3; });
	ready.catch(() => {});
	return {
		spec, ready,
		covers: (lng0, lat0, range = 1) => inBounds(lng0, lat0, lng0 + range, lat0 + range),
		height: (lon, lat, zHint = null) => inBounds(lon, lat, lon, lat) ? dem.height(lon, lat, orderOf(zHint)).catch(() => NaN) : Promise.resolve(NaN),
		heightSync: (lon, lat, zHint = null) => inBounds(lon, lat, lon, lat) ? dem.heightSync(lon, lat, orderOf(zHint)) : NaN,
		async cell(lng0, lat0, range = 1, N = 1025): Promise<DemCell | null> {
			if (!inBounds(lng0, lat0, lng0 + range, lat0 + range)) return null;
			const d = range / (N - 1), lons = new Float64Array(N), lats = new Float64Array(N);
			for (let c = 0; c < N; c++) lons[c] = lng0 + c * d;
			for (let r = 0; r < N; r++) lats[r] = lat0 + range - r * d;   // row0＝北
			const i = await dem.index(), max = Math.min(cap ?? i.maxOrder, i.maxOrder);
			// 遠くの粗いセル（5° 以上＝引いた視点）は標本の間隔の 2 倍の粗さの段で足りる（2026-12-02・実機：z6 で 10° のセルが画面の 1 画素〈約 2.4 km〉より 3 倍細かい Norder 4 を 121 枚＝15 MB 取っていた）
			const { data } = await dem.sample(lons, lats, { order: cellOrder(hpxOrderFor(range >= 5 ? d * 2 : d, i.width, i.minOrder, max), i.minOrder), sea: true });   // 負値（海底・海面下の陸）は通す＝0 へ寄せるかは terrain（seafloor／negative）が決める
			return { data, width: N, height: N, lng: lng0, lat: lat0, range, source: "dem-equaltiles", valid: 1 };
		},
	};
}
