// raster-dem のタイルの在庫（#114 段 3・2026-09-29）＝同じ source を読む hillshade と color-relief が 1 つを共有する（層ごとに取らない・HTTP キャッシュ頼みにしない）。
// tile(z,x,y) → Promise<{ h: Float32Array（標高 m・行は北から）, n }|null>。直近 cap 枚を持つ（同時に来た要求は同じ Promise を返す＝取得は 1 回）。
import { decodeDEM, fetchPMTilesRaw, normalizeDemSpec } from "@ortho-earth/core";
import type { DemSpec, DemSpecInput, HpxDem } from "@ortho-earth/core";
import { HPX_FACE_SIDE_M } from "@ortho-earth/core/hpxhypso";
import { hpxOfXYZ } from "@ortho-earth/core/raster-hpx";

/** DEM の 1 タイル（標高 m・行は北から・n×n） */
export interface DemTile { h: Float32Array; n: number; /** EqualTiles の標高：false＝束に無い段（親から引き伸ばした）＝実の細かさは 1 段粗い（陰影の強さの補正に使う・2026-12-16） */ stored?: boolean }
/** 取得の答え（fetch の Response か、独自の読み口が画像で返した物＝bitmap()・ok でない答えは中身を持たなくてよい）。blob は ok で bitmap の無い時だけ読む */
export type DemResponse = Pick<Response, "ok"> & { bitmap?: () => Promise<ImageBitmap>; blob?(): Promise<Blob> };
export type DemFetch = (url: string, init: RequestInit) => Promise<DemResponse>;
/** DEM の在庫（createDemTiles の戻り） */
export interface DemTiles { spec: DemSpec; tile(z: number, x: number, y: number): Promise<DemTile | null>; size(): number; /** EqualTiles の番地の在庫（createHpxNativeDemTiles）＝z＝Norder・x＝面×2^z＋ix・y＝iy・絵は列 ix・行 iy。spec の minzoom／maxzoom も Norder */ hpx?: boolean; /** 束の目録の最も細かい段（EqualTiles の番地の在庫だけ）＝陰影を全タイル同じ強さで焼く基準（2026-12-17） */ finestOrder?: () => Promise<number | null> }

export function createDemTiles(dem: DemSpecInput | null | undefined, { fetchFn = (u, init) => fetch(u, init), cap = 128 }: { fetchFn?: DemFetch; cap?: number } = {}): DemTiles {
	const spec = normalizeDemSpec(dem);
	const tpls = spec.tiles.map(u => u.replace(/%7B/gi, "{").replace(/%7D/gi, "}"));   // new URL(...).href で括弧が %7B に化けた型紙も読む
	const url = (z: number, x: number, y: number) => tpls[(x + y) % tpls.length].replace("{z}", z as unknown as string).replace("{x}", x as unknown as string).replace("{y}", y as unknown as string);
	const tiles = new Map<string, Promise<DemTile | null>>();
	let dctx: OffscreenCanvasRenderingContext2D | null = null;
	const tile = (z: number, x: number, y: number): Promise<DemTile | null> => {
		const m = 1 << z; x = ((x % m) + m) % m;
		if (y < 0 || y >= m) return Promise.resolve(null);
		const k = `${z}/${x}/${y}`;
		if (tiles.has(k)) { const v = tiles.get(k)!; tiles.delete(k); tiles.set(k, v); return v; }
		const pr = (async () => {
			const u = url(z, x, y);
			let bmp: ImageBitmap;
			if (u.startsWith("pmtiles://")) {   // PMTiles の標高（型紙ではなくアーカイブ 1 つ・複合も可＝地形の dem-src と同じ読み）＝z/x/y は索引で引く。無い＝null（XYZ の 404 と同じ）
				const b = await fetchPMTilesRaw(u, z, x, y);
				if (!b) return null;
				bmp = await createImageBitmap(new Blob([b as Uint8Array<ArrayBuffer>]), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
			} else {
				const r = await fetchFn(u, { credentials: spec.credentials, ...(spec.headers ? { headers: spec.headers } : {}) });
				if (!r.ok) return null;
				bmp = r.bitmap ? await r.bitmap() : await createImageBitmap(await r.blob!(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
			}   // bitmap＝独自の読み口が画像で返した物（globe の demFetch）
			const n = bmp.width;
			dctx ??= new OffscreenCanvas(n, n).getContext("2d", { willReadFrequently: true })!;
			if (dctx.canvas.width !== n) { dctx.canvas.width = n; dctx.canvas.height = n; }
			dctx.clearRect(0, 0, n, n); dctx.drawImage(bmp, 0, 0); bmp.close?.();
			return { h: decodeDEM(dctx.getImageData(0, 0, n, n).data, spec.encoding, spec), n };
		})().catch(() => null);
		tiles.set(k, pr);
		if (tiles.size > cap) tiles.delete(tiles.keys().next().value!);
		return pr;
	};
	return { spec, tile, size: () => tiles.size };
}

/** EqualTiles の標高（core の hpxdem）から、同じ在庫の形（メルカトルの z/x/y → 標高）を出す（2026-12-02）＝陰影（hillshade）と段彩（color-relief）は画像タイル層のまま読める。
 *  1 枚＝読み口がその緯度の画素の実寸に見合う Norder を選んで標本化する（高緯度ほど粗い段で足りる）。取得と復号済みタイルの控えは読み口の側（地形の 1 点の標高と分け合う） */
export function createHpxDemTiles(dem: HpxDem, spec0: DemSpecInput | null | undefined, { cap = 128 }: { cap?: number } = {}): DemTiles {
	const spec = normalizeDemSpec({ ...spec0, tiles: spec0?.tiles?.length ? spec0.tiles : ["equaltiles-dem://{z}/{x}/{y}"] });
	const tiles = new Map<string, Promise<DemTile | null>>();
	const tile = (z: number, x: number, y: number): Promise<DemTile | null> => {
		const m = 2 ** z; x = ((x % m) + m) % m;
		if (y < 0 || y >= m) return Promise.resolve(null);
		const k = `${z}/${x}/${y}`;
		if (tiles.has(k)) { const v = tiles.get(k)!; tiles.delete(k); tiles.set(k, v); return v; }
		const pr = dem.mercatorTile(z, x, y, spec.tileSize).then(t => t && { h: t.h, n: t.n }).catch(() => { if (tiles.get(k) === pr) tiles.delete(k); return null; });   // 失敗は覚えない＝次に頼まれたら取り直す
		tiles.set(k, pr);
		if (tiles.size > cap) tiles.delete(tiles.keys().next().value!);
		return pr;
	};
	return { spec, tile, size: () => tiles.size };
}

/** メルカトルの z に見合う Norder（幅 512 の 1 枚の実寸が近い段）＝z − log2(赤道の全周 ÷ 面の辺)≒ z − 2.62 */
export const hpxOrderOfZoom = (z: number): number => Math.max(0, Math.round(z - Math.log2(40075016.686 / HPX_FACE_SIDE_M)));
/** EqualTiles の標高を、EqualTiles の番地のまま出す在庫（2026-12-03）＝陰影と段彩をメルカトルへ引き直さずにタイルのまま描く（core の raster-hpx.ts の鍵）。
 *  緯度 85° の先も極まで同じ作り。spec0 の minzoom／maxzoom（メルカトルの z）は見合う Norder に直す */
export function createHpxNativeDemTiles(dem: HpxDem, spec0: DemSpecInput | null | undefined): DemTiles {
	const spec = normalizeDemSpec({ ...spec0, tiles: ["equaltiles-dem://{z}/{x}/{y}"], minzoom: hpxOrderOfZoom(spec0?.minzoom ?? 3), maxzoom: hpxOrderOfZoom(spec0?.maxzoom ?? 13) });
	const tile = async (z: number, x: number, y: number): Promise<DemTile | null> => {
		const t = hpxOfXYZ(z, x, y);
		if (!t) return null;
		const r = await dem.tile(t.order, t.npix);
		return r ? { h: r.h, n: r.W, stored: r.stored } : null;   // 控えは読み口の側（地形と分け合う）
	};
	return { spec, tile, size: () => 0, hpx: true, finestOrder: () => dem.index().then(i => i.maxOrder, () => null) };
}
