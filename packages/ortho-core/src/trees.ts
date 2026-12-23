// 森の木を、データを足さずに生やす（2026-12-23・試し・Kenji「草木を少ないデータで再現する」・河津ループ橋の周り）。
// 元は基図の緑（landuse の kind＝forest・OSM の landuse=forest と natural=wood）だけ。木 1 本ずつのデータは配らない＝読み手がその場で作る。
//   ・場所：タイルの中に一辺 SPACING_M の格子を敷き、升ごとに 1 本。升の中の位置・種類・高さ・色の揺らぎは HEALPix の番地（段・番号・升）から作る乱数＝
//     同じ所にはいつも同じ木が立つ（読み直しても、隣のタイルから見ても変わらない）
//   ・形：針葉樹（6 角の円錐）と広葉樹（6 角の双角錐の樹冠）の 2 種類だけ（1 本 6〜12 三角形）。大きさと向きは 1 本ずつ変える
//   ・高さ：針葉樹 12〜24 m・広葉樹 8〜16 m（樹高のデータはまだ使わない）
// 出す物は点の層（1 本 1 点＋高さ・向き・種類・色）＝三角形は buildings.ts が建物と一緒に組む（treeMesh・足元の高さは 1 本ずつ標高から）。
// 座標は HEALPix のタイルの枠（y 上向き・hpxToTileFrame の前）。
import type { DecodedLayer, DecodedTile } from "./tileformat.ts";
import { polygons } from "./decode.ts";
import { cellOf } from "./healpix.ts";

/** 木のメッシュの層の名前（buildings.ts が建物の層と一緒に読む） */
export const TREE_LAYER = "trees3d";
/** 木の層の地物は 1 つ：点の列（1 本 1 点・タイルの枠）と、属性 TREE_ATTRS＝1 本 4 つの数 [高さ m, 向き rad, 種類（0 針葉樹・1 広葉樹・2 広葉樹の明るい色）, 色の揺らぎ 0〜1] */
export const TREE_ATTRS = "treeAttrs", TREE_STRIDE = 4;
/** 木の間隔（m・既定） */
export const SPACING_M = 11;
/** 試しの口（?treespace=・?treeelev=）：space＝間隔 m・elev＝足元の高さの引き方（0 elevQ＝建物と同じ・1 elev1＝1 標本・2 地面のタイル＝線と同じ） */
export interface TreeOpts { space?: number; elev?: number }

// 32 bit の整数の乱数（番地 → 0〜1）
function hash(a: number, b: number, c: number, d: number): number {
	let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35) ^ Math.imul(c ^ 0x27d4eb2f, 0x165667b1) ^ Math.imul(d + 0x7f4a7c15, 0xd3a2646c);
	h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
	return (h >>> 0) / 4294967296;
}

/** 森の面（タイルの枠・y 上向き）の輪の列。src＝自分か祖先の landuse の層・d＝祖先までの段の差（0＝自分）・(sx, sy)＝祖先の中の自分の位置 */
export interface ForestSrc { layer: DecodedLayer; d: number; sx: number; sy: number }
export const FOREST_KINDS = new Set(["forest"]);

/** 森の面から木の層を作る。E＝出す層の extent・sideM＝タイルの一辺（m） */
export function plantTrees(src: ForestSrc, order: number, npix: number, E: number, sideM: number, opts: TreeOpts = {}): DecodedLayer | null {
	const s = 2 ** src.d, Es = src.layer.extent;
	// 森の輪をこのタイルの枠（0..E）へ
	const rings: Float64Array[][] = [];
	for (const f of src.layer.features) {
		if (f.type !== "Polygon" || !f.geom || !FOREST_KINDS.has(f.props.kind as string)) continue;
		for (const [flat, holes] of polygons(f.geom)) {
			const nv = flat.length >> 1, cuts = [0, ...(holes ?? []), nv], poly: Float64Array[] = [];
			for (let r = 0; r + 1 < cuts.length; r++) {
				const a = cuts[r], b = cuts[r + 1], ring = new Float64Array((b - a) * 2);
				for (let i = a; i < b; i++) { ring[(i - a) * 2] = (flat[i * 2] / Es * s - src.sx) * E; ring[(i - a) * 2 + 1] = (flat[i * 2 + 1] / Es * s - src.sy) * E; }
				poly.push(ring);
			}
			rings.push(poly);
		}
	}
	if (!rings.length) return null;
	const n = Math.max(1, Math.round(sideM / (opts.space && opts.space > 2 ? opts.space : SPACING_M))), cell = E / n, mPer = E / sideM;   // 升の数・升の一辺（枠の単位）・1 m あたりの枠の単位
	const inside = new Uint8Array(n * n), xs: number[] = [];
	// 行ごとに面との交点を取り、内側の升に印（輪どうしは偶奇・面どうしは足し合わせ）
	for (const poly of rings) {
		let y0 = Infinity, y1 = -Infinity; for (const r of poly) for (let i = 1; i < r.length; i += 2) { if (r[i] < y0) y0 = r[i]; if (r[i] > y1) y1 = r[i]; }
		const j0 = Math.max(0, Math.floor(y0 / cell)), j1 = Math.min(n - 1, Math.floor(y1 / cell));
		for (let j = j0; j <= j1; j++) {
			const y = (j + 0.5) * cell; xs.length = 0;
			for (const r of poly) { const m = r.length >> 1; for (let i = 0, k = m - 1; i < m; k = i++) { const ya = r[k * 2 + 1], yb = r[i * 2 + 1]; if ((ya > y) !== (yb > y)) xs.push(r[k * 2] + (y - ya) / (yb - ya) * (r[i * 2] - r[k * 2])); } }
			xs.sort((a, b) => a - b);
			for (let q = 0; q + 1 < xs.length; q += 2) { const i0 = Math.max(0, Math.ceil(xs[q] / cell - 0.5)), i1 = Math.min(n - 1, Math.floor(xs[q + 1] / cell - 0.5)); for (let i = i0; i <= i1; i++) inside[j * n + i] = 1; }
		}
	}
	const c = cellOf(order, npix), xy: number[] = [], at: number[] = [];
	for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
		if (!inside[j * n + i]) continue;
		const gx = c.ix * n + i, gy = c.iy * n + j, r0 = hash(c.face, gx, gy, order), r1 = hash(order, gy, gx, c.face + 17), r2 = hash(gx, order + 5, c.face, gy);
		if (r0 < 0.06) continue;   // 所々に隙間
		const conifer = r1 < 0.55;
		xy.push(Math.round((i + 0.15 + 0.7 * r1) * cell), Math.round((j + 0.15 + 0.7 * r2) * cell));
		at.push(conifer ? 12 + 12 * r2 : 8 + 8 * r0, r0 * Math.PI * 2, conifer ? 0 : r2 < 0.5 ? 1 : 2, hash(c.face + 3, gx, order, gy));
	}
	if (!xy.length) return null;
	return { extent: E, features: [{ type: "Point", id: undefined, props: { [TREE_ATTRS]: new Float32Array(at), treeElev: opts.elev ?? 0 }, geom: { coords: Int32Array.from(xy), ends: [] } }] };
}

/** 1 枚（HEALPix の枠・y 上向き）に木の層を足す。own＝そのタイルの層（landuse が無ければ祖先から）。足したら true */
export async function addTrees(own: DecodedTile, order: number, npix: number, sideM: number, ancestor: (order: number, npix: number) => Promise<DecodedTile | null>, opts: TreeOpts = {}): Promise<boolean> {
	const E = 4096;
	let src: ForestSrc | null = own.landuse?.features.length ? { layer: own.landuse, d: 0, sx: 0, sy: 0 } : null;
	for (let d = 1; !src && d <= 4 && order - d >= 0; d++) {
		const t = await ancestor(order - d, Math.floor(npix / 4 ** d)).catch(() => null), L = t?.landuse;
		if (!L?.features.length) continue;
		const me = cellOf(order, npix), up = cellOf(order - d, Math.floor(npix / 4 ** d));
		src = { layer: L, d, sx: me.ix - up.ix * 2 ** d, sy: me.iy - up.iy * 2 ** d };
	}
	if (!src) return false;
	const L = plantTrees(src, order, npix, E, sideM, opts);
	if (!L) return false;
	own[TREE_LAYER] = L;
	return true;
}

/** 木の形（足元からの m・R＝1 で正規化しない実寸は高さ H から）：三角形の頂点 (x, y, z) の列。種類 0＝6 角の円錐（6 三角形・底なし）・1/2＝6 角の双角錐の樹冠（12 三角形） */
export const TREE_SIDES = 6;
export function treeTris(kind: number, H: number, rot: number, out: number[]): void {
	out.length = 0;
	const ring = (r: number, zz: number, s: number): [number, number, number] => { const a = rot + s / TREE_SIDES * Math.PI * 2; return [Math.cos(a) * r, Math.sin(a) * r, zz]; };
	if (kind < 0.5) {
		const R = H * 0.2, top: [number, number, number] = [0, 0, H];
		for (let s = 0; s < TREE_SIDES; s++) out.push(...ring(R, H * 0.1, s), ...ring(R, H * 0.1, s + 1), ...top);
		return;
	}
	const R = H * 0.38, lo: [number, number, number] = [0, 0, H * 0.2], hi: [number, number, number] = [0, 0, H];
	for (let s = 0; s < TREE_SIDES; s++) { const a = ring(R, H * 0.55, s), b = ring(R, H * 0.55, s + 1); out.push(...lo, ...b, ...a, ...a, ...b, ...hi); }
}
