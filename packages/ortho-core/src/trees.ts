// 森の木を、データを足さずに生やす（2026-12-23・試し・Kenji「草木を少ないデータで再現する」・河津ループ橋の周り）。
// 元は基図の緑（landuse の kind＝forest・OSM の landuse=forest と natural=wood）だけ。木 1 本ずつのデータは配らない＝読み手がその場で作る。
//   ・場所：タイルの中に一辺 SPACING_M の格子を敷き、升ごとに 1 本。升の中の位置・種類・高さ・色の揺らぎは HEALPix の番地（段・番号・升）から作る乱数＝
//     同じ所にはいつも同じ木が立つ（読み直しても、隣のタイルから見ても変わらない）
//   ・形：針葉樹（6 角の円錐）と広葉樹（6 角の双角錐の樹冠）の 2 種類だけ（1 本 6〜12 三角形）。大きさと向きは 1 本ずつ変える
//   ・高さ：針葉樹 12〜24 m・広葉樹 8〜16 m（樹高のデータはまだ使わない）
// 出す物は点の層（1 本 1 点＋高さ・向き・種類・色）＝三角形は buildings.ts が建物と一緒に組む（treeMesh・足元の高さは 1 本ずつ標高から）。
// 座標は HEALPix のタイルの枠（y 上向き・hpxToTileFrame の前）。
import type { DecodedFeature, DecodedLayer, DecodedTile } from "./tileformat.ts";
import { polygons } from "./decode.ts";
import { cellOf } from "./healpix.ts";
import { HAB_BIAS } from "./scene.ts";

/** 木のメッシュの層の名前（buildings.ts が建物の層と一緒に読む） */
export const TREE_LAYER = "trees3d";
/** 木の層の地物は 1 つ：点の列（1 本 1 点・タイルの枠）と、属性 TREE_ATTRS＝1 本 6 つの数 [高さ m, 向き rad, 種類（0 針葉樹・1 広葉樹・2 広葉樹の明るい色）, 色の揺らぎ 0〜1, 横の伸び（樹冠の幅÷高さからの形の幅・1＝そのまま）, 焼いた足元（標高 m＋HAB_BIAS・0＝焼いていない）] */
export const TREE_ATTRS = "treeAttrs", TREE_STRIDE = 6;
/** 木の間隔（m・既定） */
export const SPACING_M = 11;
/** 試しの口（?treespace=・?treeelev=）：space＝間隔 m・elev＝足元の高さの引き方（0 elevQ＝建物と同じ・1 elev1＝1 標本・2 地面のタイル＝線と同じ・既定） */
export interface TreeOpts { space?: number; elev?: number; /** 森に生やさず、OSM の木の束（層 OSM_TREE_LAYER）の点だけを立てる（?trees=osm・2026-12-24 Kenji「森はやめて街路樹だけに」） */ osm?: boolean }
/** 足元の高さの既定＝地面のタイル（線と同じ面・2026-12-23 M5：elevQ は地面より低く、山の斜面の木が地面に埋もれた） */
export const TREE_ELEV_DEFAULT = 2;

// 32 bit の整数の乱数（番地 → 0〜1）
function hash(a: number, b: number, c: number, d: number): number {
	let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35) ^ Math.imul(c ^ 0x27d4eb2f, 0x165667b1) ^ Math.imul(d + 0x7f4a7c15, 0xd3a2646c);
	h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
	return (h >>> 0) / 4294967296;
}

/** 森の面（タイルの枠・y 上向き）の輪の列。src＝自分か祖先の landuse の層・d＝祖先までの段の差（0＝自分）・(sx, sy)＝祖先の中の自分の位置 */
export interface ForestSrc { layer: DecodedLayer; d: number; sx: number; sy: number }
export const FOREST_KINDS = new Set(["forest"]);

/** 面の輪をこのタイルの枠（0..E）へ（src の段の差だけ縮めて切り出す） */
function ringsOf(L: DecodedLayer, pick: (f: DecodedFeature) => boolean, d: number, sx: number, sy: number, E: number): Float64Array[][] {
	const s = 2 ** d, Es = L.extent, out: Float64Array[][] = [];
	for (const f of L.features) {
		if (f.type !== "Polygon" || !f.geom || f.geom.mesh || !pick(f)) continue;
		for (const [flat, holes] of polygons(f.geom)) {
			const nv = flat.length >> 1, cuts = [0, ...(holes ?? []), nv], poly: Float64Array[] = [];
			for (let r = 0; r + 1 < cuts.length; r++) {
				const a = cuts[r], b = cuts[r + 1], ring = new Float64Array((b - a) * 2);
				for (let i = a; i < b; i++) { ring[(i - a) * 2] = (flat[i * 2] / Es * s - sx) * E; ring[(i - a) * 2 + 1] = (flat[i * 2 + 1] / Es * s - sy) * E; }
				poly.push(ring);
			}
			out.push(poly);
		}
	}
	return out;
}
/** 面の中の升（中心で判定）に v を書く（輪どうしは偶奇・面どうしは上書き） */
function fillCells(polys: Float64Array[][], grid: Uint8Array, n: number, cell: number, v: number): void {
	const xs: number[] = [];
	for (const poly of polys) {
		let y0 = Infinity, y1 = -Infinity; for (const r of poly) for (let i = 1; i < r.length; i += 2) { if (r[i] < y0) y0 = r[i]; if (r[i] > y1) y1 = r[i]; }
		const j0 = Math.max(0, Math.floor(y0 / cell)), j1 = Math.min(n - 1, Math.floor(y1 / cell));
		for (let j = j0; j <= j1; j++) {
			const y = (j + 0.5) * cell; xs.length = 0;
			for (const r of poly) { const m = r.length >> 1; for (let i = 0, k = m - 1; i < m; k = i++) { const ya = r[k * 2 + 1], yb = r[i * 2 + 1]; if ((ya > y) !== (yb > y)) xs.push(r[k * 2] + (y - ya) / (yb - ya) * (r[i * 2] - r[k * 2])); } }
			xs.sort((a, b) => a - b);
			for (let q = 0; q + 1 < xs.length; q += 2) { const i0 = Math.max(0, Math.ceil(xs[q] / cell - 0.5)), i1 = Math.min(n - 1, Math.floor(xs[q + 1] / cell - 0.5)); for (let i = i0; i <= i1; i++) grid[j * n + i] = v; }
		}
	}
}
/** 道・川の線の半分の幅（m）：木の樹冠が掛からない幅（樹冠の半径 TREE_CLEAR_M を足して使う） */
const LINE_HALF_M: Record<string, number> = { highway: 7, major_road: 5, minor_road: 3.5, path: 1.5, rail: 3, river: 6, canal: 4, stream: 2, ditch: 1, drain: 1 };
const TREE_CLEAR_M = 3;
/** 木を立てない線と面（自分のタイルの roads・water）。座標はこのタイルの枠（y 上向き） */
export interface TreeAvoid { roads?: DecodedLayer; water?: DecodedLayer }

/** 森の面から木の層を作る。E＝出す層の extent・sideM＝タイルの一辺（m）・avoid＝道と川（その幅と樹冠の分は空ける）・水の面にも立てない */
export function plantTrees(src: ForestSrc, order: number, npix: number, E: number, sideM: number, opts: TreeOpts = {}, avoid: TreeAvoid = {}): DecodedLayer | null {
	const rings = ringsOf(src.layer, f => FOREST_KINDS.has(f.props.kind as string), src.d, src.sx, src.sy, E);
	if (!rings.length) return null;
	const n = Math.max(1, Math.round(sideM / (opts.space && opts.space > 2 ? opts.space : SPACING_M))), cell = E / n, mPer = E / sideM;   // 升の数・升の一辺（枠の単位）・1 m あたりの枠の単位
	const inside = new Uint8Array(n * n);
	fillCells(rings, inside, n, cell, 1);
	if (avoid.water) fillCells(ringsOf(avoid.water, () => true, 0, 0, 0, E), inside, n, cell, 0);   // 水の面（川・湖）
	// 道・川の線：線分を升の桶へ（幅の分だけ広げて）＝木の位置から近くの線分だけ調べる
	const segs: number[] = [], bucket = new Map<number, number[]>();
	for (const L of [avoid.roads, avoid.water]) {
		if (!L) continue;
		const k = E / L.extent;
		for (const f of L.features) {
			if (f.type !== "LineString" || !f.geom || f.props.is_tunnel) continue;
			const w = ((LINE_HALF_M[f.props.kind as string] ?? 2) + TREE_CLEAR_M) * mPer, c = f.geom.coords; let st = 0;
			for (const e of f.geom.ends) {
				for (let i = st; i + 3 < e; i += 2) {
					const ax = c[i] * k, ay = c[i + 1] * k, bx = c[i + 2] * k, by = c[i + 3] * k, id = segs.length;
					segs.push(ax, ay, bx, by, w);
					const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - w) / cell)), i1 = Math.min(n - 1, Math.floor((Math.max(ax, bx) + w) / cell));
					const j0 = Math.max(0, Math.floor((Math.min(ay, by) - w) / cell)), j1 = Math.min(n - 1, Math.floor((Math.max(ay, by) + w) / cell));
					for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) { const key = jj * n + ii; if (!inside[key]) continue; let b = bucket.get(key); if (!b) bucket.set(key, b = []); b.push(id); }
				}
				st = e;
			}
		}
	}
	const near = (key: number, x: number, y: number): boolean => {
		const b = bucket.get(key); if (!b) return false;
		for (const id of b) {
			const ax = segs[id], ay = segs[id + 1], dx = segs[id + 2] - ax, dy = segs[id + 3] - ay, w = segs[id + 4], l2 = dx * dx + dy * dy;
			const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0, ex = ax + t * dx - x, ey = ay + t * dy - y;
			if (ex * ex + ey * ey < w * w) return true;
		}
		return false;
	};
	const c = cellOf(order, npix), xy: number[] = [], at: number[] = [];
	for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
		if (!inside[j * n + i]) continue;
		const gx = c.ix * n + i, gy = c.iy * n + j, r0 = hash(c.face, gx, gy, order), r1 = hash(order, gy, gx, c.face + 17), r2 = hash(gx, order + 5, c.face, gy);
		if (r0 < 0.06) continue;   // 所々に隙間
		const conifer = r1 < 0.55, x = (i + 0.15 + 0.7 * r1) * cell, y = (j + 0.15 + 0.7 * r2) * cell;
		if (near(j * n + i, x, y)) continue;   // 道・川の上（幅＋樹冠）
		xy.push(Math.round(x), Math.round(y));
		at.push(conifer ? 12 + 12 * r2 : 8 + 8 * r0, r0 * Math.PI * 2, conifer ? 0 : r2 < 0.5 ? 1 : 2, hash(c.face + 3, gx, order, gy), 1, 0);
	}
	if (!xy.length) return null;
	return { extent: E, features: [{ type: "Point", id: undefined, props: { [TREE_ATTRS]: new Float32Array(at), treeElev: opts.elev ?? TREE_ELEV_DEFAULT }, geom: { coords: Int32Array.from(xy), ends: [] } }] };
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
	const L = plantTrees(src, order, npix, E, sideM, opts, { roads: own.roads, water: own.water });
	if (!L) return false;
	own[TREE_LAYER] = L;
	return true;
}

/** OSM の木の束の層（scripts/bake-osm-trees.mjs）：点（MultiPoint 可）・属性 kind（0 針葉樹・1 広葉樹）・h（樹高 m・0＝不明）・d（樹冠の直径 m）・ground（足元の標高 m を点の順にカンマでつないだ文字列・空＝その木は標高の束から引く） */
export const OSM_TREE_LAYER = "trees";
/** OSM の木の束の点から木の層を作る（形・高さの揺らぎは森の木と同じ型・番地の乱数）。高さが無い木は広葉樹 6〜11 m・針葉樹 8〜14 m（街路樹の目安） */
export function osmTrees(own: DecodedTile, order: number, npix: number, opts: TreeOpts = {}, sideM = 0): boolean {
	const L = own[OSM_TREE_LAYER];
	if (!L?.features.length) return false;
	const E = 4096, k = E / L.extent, c = cellOf(order, npix), xy: number[] = [], at: number[] = [];
	const off = sideM > 0 ? roadPusher([own.roads, own.water], E, E / sideM) : null;
	// 水の面（濠・池・川の面）：幹がその上に来る木は立てない（Kenji 2026-12-24「なるだけ道や水の上に生やさないで」）。2 m の升で判定
	const wn = sideM > 0 && own.water ? Math.max(1, Math.min(2048, Math.round(sideM / 2))) : 0, wet = wn ? new Uint8Array(wn * wn) : null, wc = E / Math.max(1, wn);
	if (wet) fillCells(ringsOf(own.water!, () => true, 0, 0, 0, E), wet, wn, wc, 1);   // 道に掛かる木は道の端（幅＋樹冠の半分）の外へずらす（Kenji 2026-12-24「道の上にも生えてる」）
	for (const f of L.features) {
		if (f.type !== "Point" || !f.geom) continue;
		const kind = +(f.props.kind ?? 1) === 0 ? 0 : 1, h0 = +(f.props.h ?? 0), d0 = +(f.props.d ?? 0), q = f.geom.coords, g0 = f.props.ground, gAll = typeof g0 === "number" && Number.isFinite(g0) ? g0 + HAB_BIAS : 0, gList = typeof g0 === "string" ? g0.split(",") : null;   // ground＝足元の標高 m（建物と同じ）：点の順のカンマ区切り（木ごと）か、1 つの数（地物の木すべて）   // d＝樹冠の直径 m（0＝知らない＝高さからの形のまま）
		for (let i = 0; i + 1 < q.length; i += 2) {
			let x = q[i] * k, y = q[i + 1] * k;
			const gs = gList ? gList[i >> 1] : undefined, gv = gs ? +gs : NaN, gb = gList ? (Number.isFinite(gv) ? gv + HAB_BIAS : 0) : gAll;
			const r0 = hash(c.face, c.ix * E + Math.round(x), c.iy * E + Math.round(y), order), r1 = hash(order, Math.round(y), Math.round(x), c.face + 17);
			const h = h0 > 1 && h0 < 60 ? h0 : kind === 0 ? 8 + 6 * r1 : 6 + 5 * r1;
			const r = h * (kind === 0 ? 0.2 : 0.38), w = d0 > 0.5 ? Math.min(1.95, Math.max(0.1, d0 / 2 / r)) : 1;   // 樹冠の半径＝treeshape.ts の形と同じ・w＝横の伸び（直径を知っている時）
			if (off) { const p = off(x, y, d0 > 0.5 ? 1 : r * w); if (p) { x = p[0]; y = p[1]; } else if (!(d0 > 0.5)) continue; }   // 樹冠の直径を知っている木（点群＝本物の位置）は幹だけ道の外へ・置けなくても落とさない（表参道のけやき並木が消えた）
			if (wet && wet[Math.min(wn - 1, Math.max(0, Math.floor(y / wc))) * wn + Math.min(wn - 1, Math.max(0, Math.floor(x / wc)))]) continue;
			xy.push(Math.round(x), Math.round(y));
			at.push(h, r0 * Math.PI * 2, kind === 0 ? 0 : r1 < 0.5 ? 1 : 2, hash(c.face + 3, Math.round(x), order, Math.round(y)), w, gb);
		}
	}
	if (!xy.length) return false;
	own[TREE_LAYER] = { extent: E, features: [{ type: "Point", id: undefined, props: { [TREE_ATTRS]: new Float32Array(at), treeElev: opts.elev ?? TREE_ELEV_DEFAULT }, geom: { coords: Int32Array.from(xy), ends: [] } }] };
	return true;
}
/** 道・川の線（このタイルの roads と water の線・トンネルは除く）から木を押し出す関数。(x, y, 樹冠の半径 m) → 押し出した位置（2 本の線に挟まれて置けない時は null） */
function roadPusher(layers: (DecodedLayer | undefined)[], E: number, mPer: number): ((x: number, y: number, crownM: number) => [number, number] | null) | null {
	const Ls = layers.filter((L): L is DecodedLayer => !!L?.features.length);
	if (!Ls.length) return null;
	const G = 64, cell = E / G, segs: number[] = [], bucket = new Map<number, number[]>();
	for (const L of Ls) { const k = E / L.extent;
	for (const f of L.features) {
		if (f.type !== "LineString" || !f.geom || f.props.is_tunnel) continue;
		const half = LINE_HALF_M[f.props.kind as string]; if (half == null) continue;
		const w = half * mPer, cc = f.geom.coords; let st = 0;
		for (const e of f.geom.ends) {
			for (let i = st; i + 3 < e; i += 2) {
				const ax = cc[i] * k, ay = cc[i + 1] * k, bx = cc[i + 2] * k, by = cc[i + 3] * k, id = segs.length, pad = w + 8 * mPer;
				segs.push(ax, ay, bx, by, w);
				const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - pad) / cell)), i1 = Math.min(G - 1, Math.floor((Math.max(ax, bx) + pad) / cell));
				const j0 = Math.max(0, Math.floor((Math.min(ay, by) - pad) / cell)), j1 = Math.min(G - 1, Math.floor((Math.max(ay, by) + pad) / cell));
				for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) { const key = jj * G + ii; let b = bucket.get(key); if (!b) bucket.set(key, b = []); b.push(id); }
			}
			st = e;
		}
	}
	}
	if (!segs.length) return null;
	return (x, y, crownM) => {
		const key = Math.min(G - 1, Math.max(0, Math.floor(y / cell))) * G + Math.min(G - 1, Math.max(0, Math.floor(x / cell))), b = bucket.get(key);
		if (!b) return [x, y];
		const cr = crownM * mPer;
		for (let pass = 0; pass < 3; pass++) {   // 一番深く掛かる道から順に押し出す（交差点では 2〜3 回）
			let worst = 0, px = 0, py = 0;
			for (const id of b) {
				const ax = segs[id], ay = segs[id + 1], dx = segs[id + 2] - ax, dy = segs[id + 3] - ay, w = segs[id + 4] + cr, l2 = dx * dx + dy * dy;
				const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0, ex = x - (ax + t * dx), ey = y - (ay + t * dy), d = Math.hypot(ex, ey);
				if (d >= w || w - d <= worst) continue;
				worst = w - d;
				if (d > 1e-6) { px = ex / d; py = ey / d; } else { const l = Math.sqrt(l2) || 1; px = -dy / l; py = dx / l; }   // 線の真上＝左側へ
			}
			if (worst <= 0) return [x, y];
			x += px * (worst + 0.5 * mPer); y += py * (worst + 0.5 * mPer);
		}
		return null;   // 押し出しても道に掛かる（狭い所）＝立てない
	};
}

export { TREE_SIDES, treeTris, treeShade, TREE_TPL, TREE_SH, expandTrees } from "./treeshape.ts";
