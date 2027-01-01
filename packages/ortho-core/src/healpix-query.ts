// EqualTiles（HEALPix のベクタタイル）への問い合わせ（queryRenderedFeatures の EqualTiles 版・2026-12-08）。
// 画面から地名や建物を選ぶ時に使う。query.ts（メルカトルのタイル）と同じ考え：問い合わせの時だけ、その場所の「今描いている」タイルを取り直して解読し、
// 今のスタイルで描かれている地物に当てる。違いは 3 つ。
//   ・どのタイルを引くか＝円の被覆（healpix-near.ts の hpxDiscCover）。面が違っても隣の面のタイルを拾う（面の境・極・3 面の角）
//   ・当たりは地面の上の m で測る：押した点の接平面（東・北の m）へ頂点を置いて、面は中・線と点は距離。面の座標の向きや面の違いを気にしない
//   ・建物はタイルの境で切らず、重心のあるタイルに丸ごと入っている＝隣のタイルへはみ出す分（overhangM）だけ被覆を広げる
//   ・視線（ray）を渡せば、建物は立体で当てる：見えている一番手前の棟（2026-12-28・Kenji「出るビルと出ないビルがあります」＝傾けるとビルの奥の地面を引いていた）
// 返す形は query.ts と同じ（Feature＋layer＋sourceLayer＋source＋tile）。層は上に描かれた物から・同じ層の中は近い順。同じ層・同じ id の地物は 1 つにまとめる（道がタイルで切れていても 1 回）。
import { evalExpr, truthy, originOfLayer } from "./expr.ts";
import { polygons } from "./decode.ts";
import { assumedHeight } from "./bldheight.ts";
import { cellOf, lonLatToXYF, hpxParent, hpxId, type HpxTile } from "./healpix.ts";
import { hpxDiscCover, hpxEcef, HPX_SCALE_MIN_M } from "./healpix-near.ts";
import { hpxTilePointLonLat } from "./healpixvt.ts";
import type { ExprOrigin } from "./expr.ts";
import type { GeoJSONGeometry } from "./expr-geo.ts";
import type { DecodedFeature, DecodedTile, EmptyTile, TileData } from "./tileformat.ts";
import type { Style } from "./build.ts";
import type { QueryFeature } from "./query.ts";

/** 引く口（HpxVtSource の nearest と同じ形＝最大の段より細かい所は祖先を返す） */
export interface HpxQuerySource {
	nearest(order: number, npix: number, signal?: AbortSignal | null, need?: Set<string> | null): Promise<{ order: number; npix: number; data: TileData } | null>;
}
export interface HpxQueryOptions {
	source: HpxQuerySource;
	/** 今描いているタイル（選ばれた段のまま。最大の段より細かくてよい） */
	tiles: readonly HpxTile[];
	style: Style;
	zoom: number;
	/** 押した点 [経度, 緯度] */
	ll: readonly number[];
	/** 押した点の 1 px が地面で何 m か */
	mPerPx: number;
	/** 許し（px・既定 0＝MapLibre と同じ） */
	tolPx?: number;
	/** 建物（style の層ではなく押し出しで描く束）：source-layer の名前と、返す層の id。meshLayers＝立体の層の名前（足形の層と同じ id で返す）。省けば当てない */
	buildings?: { layer: string; id?: string; meshLayers?: readonly string[]; heightKey?: string; minHeightKey?: string; defaultHeight?: number; smallArea?: number; smallHeight?: number; groundKey?: string } | null;
	/** 押した所の視線。省けば建物も真上から見た形の中かで当てる */
	ray?: HpxQueryRay | null;
	/** 建物が隣のタイルへはみ出す長さの上限（m・既定 600） */
	overhangM?: number;
	hidden?: Set<number> | null; layers?: readonly string[] | null; filter?: unknown; filterOrigin?: ExprOrigin;
	signal?: AbortSignal | null;
	/** 解読したタイルの控え（呼び手が持つ・中身は書き換えない）。鍵＝当てる source-layer の組と頼んだタイル */
	cache?: Map<string, HpxQueryTile | null> | null;
	source_?: string; gs?: Record<string, unknown> | null;
}

/** 視線＝押した点（ll）から目の方へ上る直線。d＝1 m 上がるごとの東・北の m、top＝当てる高さの上限（ll の地面からの m・目より下）。
 *  base＝建物の足元の高さ（ll の地面からの m・描いている地形の持ち上げと同じ決まり）。ground＝棟に焼いた地面の海抜（無ければ null） */
export interface HpxQueryRay { d: readonly [number, number]; top: number; base?(lon: number, lat: number, ground: number | null): number;
	/** 足元からの高さ z を、今描いている高さへ（真上・引いた画面では平ら＝bldrise.ts）。省けば本来の高さ。橋には掛けない */
	rise?(z: number): number }

const D2R = Math.PI / 180, RAY_BELOW = -3;   // 足元の標高の食い違いの分だけ、地面の下の当たりも許す（m）
interface Hit { li: number; d: number; f: QueryFeature }
/** 引いた 1 枚（order/npix＝実際に中身を出したタイル） */
export interface HpxQueryTile { order: number; npix: number; data: TileData }

export async function queryHpxTiles(o: HpxQueryOptions): Promise<QueryFeature[]> {
	const { source, tiles, style, zoom, ll, mPerPx, tolPx = 0, buildings = null, overhangM = 600, hidden = null, layers = null, filter = null, filterOrigin = "ml", signal = null, cache = null, gs = null, ray = null } = o;
	const src = o.source_ ?? "equaltiles", want = layers ? new Set(layers) : null;
	// 当てる層（上に描かれた物から）。建物は一番上
	type QL = { li: number; id: string; type: string; sl: string; L: Style["layers"][number] | null };
	const qls: QL[] = [];
	if (buildings && (!want || want.has(buildings.id ?? "buildings"))) for (const sl of [buildings.layer, ...buildings.meshLayers ?? []]) qls.push({ li: style.layers.length, id: buildings.id ?? "buildings", type: "fill-extrusion", sl, L: null });
	for (let li = style.layers.length - 1; li >= 0; li--) {
		const L = style.layers[li], sl = L["source-layer"] as string | undefined;
		if (!sl || !(L.type === "fill" || L.type === "line" || L.type === "symbol" || L.type === "circle")) continue;
		if (hidden?.has(li) || L.layout?.visibility === "none" || (want && !want.has(L.id))) continue;
		if ((L.minzoom != null && zoom < L.minzoom) || (L.maxzoom != null && zoom >= L.maxzoom)) continue;
		qls.push({ li, id: L.id, type: L.type, sl, L });
	}
	if (!qls.length || !(mPerPx > 0)) return [];
	const need = new Set(qls.map(q => q.sl));
	// 引くタイル＝円（線の太さ・記号の分の許しの上限＋建物のはみ出し）の被覆に掛かる、今描いているタイル
	const reachM = (tolPx + 48) * mPerPx + (qls.some(q => q.type === "fill" || q.type === "fill-extrusion") ? overhangM : 0);
	const cov = hpxDiscCover(ll[0], ll[1], reachM), k = cov.order, cells = new Set(cov.cells), anc = new Set<number>(), more = new Set<number>(), orders = new Set<number>();
	for (const c of cov.cells) for (let a = c, o2 = k; o2 >= 0; o2--, a = hpxParent(a)) anc.add(hpxId(o2, a));
	const xyf = lonLatToXYF(ll[0], ll[1]);
	// 視線が建物の高さの上限へ達する所まで、引くタイルを広げる（地面へ下ろした線に沿って円を並べる）
	const vray = ray && ray.top > 0 && qls.some(q => q.type === "fill-extrusion") ? ray : null;
	let xyf2 = xyf;
	if (vray) {
		const e = vray.d[0] * vray.top, n = vray.d[1] * vray.top, ky = 111320, kx = ky * Math.max(0.01, Math.cos(ll[1] * D2R)), at = (s: number): [number, number] => [((ll[0] + e * s / kx + 540) % 360) - 180, Math.max(-90, Math.min(90, ll[1] + n * s / ky))];
		const m = Math.min(64, Math.ceil(Math.hypot(e, n) / reachM)), end = at(1);
		xyf2 = lonLatToXYF(end[0], end[1]);
		for (let i = 1; i <= m; i++) { const p2 = at(i / m), c2 = hpxDiscCover(p2[0], p2[1], reachM); for (const c of c2.cells) { more.add(hpxId(c2.order, c)); for (let a = c, o2 = c2.order; o2 >= 0; o2--, a = hpxParent(a)) anc.add(hpxId(o2, a)); } orders.add(c2.order); }
	}
	const onRay = (t: HpxTile): boolean => { for (const k2 of orders) if (t.order <= k2 ? false : more.has(hpxId(k2, Math.floor(t.npix / 4 ** (t.order - k2))))) return true; return false; };
	const pick = tiles.filter(t => t.order <= k ? anc.has(hpxId(t.order, t.npix)) : cells.has(Math.floor(t.npix / 4 ** (t.order - k))) || onRay(t));
	// 押した点の接平面（東・北の単位ベクトル）
	const q = hpxEcef(ll[0], ll[1]), lam = ll[0] * D2R, phi = ll[1] * D2R;
	const E = [-Math.sin(lam), Math.cos(lam), 0], N = [-Math.sin(phi) * Math.cos(lam), -Math.sin(phi) * Math.sin(lam), Math.cos(phi)];
	const p = [0, 0, 0], g = [0, 0];
	// 引く：細かい段のタイルは最大の段の祖先へ（同じ祖先は 1 回だけ）。控えは頼んだタイルの鍵でも、実際のタイルの鍵でも引ける
	const sig = [...need].sort().join(",") + "|";
	const load = (t: HpxTile): Promise<HpxQueryTile | null> => {
		const k0 = sig + hpxId(t.order, t.npix);
		if (cache?.has(k0)) return Promise.resolve(cache.get(k0) ?? null);
		return source.nearest(t.order, t.npix, signal, need).catch(() => null).then(r => { const v = r ? { order: r.order, npix: r.npix, data: r.data } : null; if (!signal?.aborted) cache?.set(k0, v); return v; });
	};
	const got = (await Promise.all(pick.map(load))).filter((r): r is HpxQueryTile => !!r && !(r.data as EmptyTile).__empty);
	const uniq = new Map(got.map(r => [hpxId(r.order, r.npix), r]));
	const hits: Hit[] = [];
	for (const { order, npix, data } of uniq.values()) {
		const c = cellOf(order, npix), n = 2 ** order;
		for (const ql of qls) {
			const lay = (data as DecodedTile)[ql.sl]; if (!lay) continue;
			const ext = lay.extent || 4096;
			// 同じ面なら、タイルの刻みの箱で先に落とす（刻み 1 が地面で何 m かの下限から、許しを刻みへ）
			const same = c.face === xyf.face, ux = (xyf.x * n - c.ix) * ext, uy = (xyf.y * n - c.iy) * ext, uPerM = ext * n / HPX_SCALE_MIN_M;
			const solid = vray && ql.type === "fill-extrusion" ? vray : null, same2 = same && xyf2.face === xyf.face;
			const vx = (xyf2.x * n - c.ix) * ext - ux, vy = (xyf2.y * n - c.iy) * ext - uy, vv = vx * vx + vy * vy;   // 視線を地面へ下ろした線（タイルの刻み）
			for (const f of lay.features) {
				if (!f.geom) continue;
				const props = f.props || {}, L = ql.L;
				const ctx = { zoom, props, geom: f.type, vars: {}, origin: L ? originOfLayer(L) : "ml" as ExprOrigin, gs: gs ?? undefined, feat: f };
				if (L?.filter && !truthy(evalExpr(L.filter, ctx as never))) continue;
				if (filter && !truthy(evalExpr(filter, { ...ctx, origin: filterOrigin } as never))) continue;
				let tol = tolPx;
				if (ql.type === "line") { const lw = +(evalExpr(L!.paint?.["line-width"] ?? 1, ctx as never) as number) || 0, gw = +(evalExpr(L!.paint?.["line-gap-width"] ?? 0, ctx as never) as number) || 0, w = gw > 0 ? gw + 2 * lw : lw; if (w <= 0 && tolPx <= 0) continue; tol += Math.max(0, w) / 2; }
				else if (ql.type === "symbol" && f.type === "Point") tol += 8;
				else if (ql.type === "circle") { const r = +(evalExpr(L!.paint?.["circle-radius"] ?? 5, ctx as never) as number), sw = +(evalExpr(L!.paint?.["circle-stroke-width"] ?? 0, ctx as never) as number); tol += (r > 0 ? r : 0) + (sw > 0 ? sw : 0); }
				const tolM = tol * mPerPx, area = (ql.type === "fill" || ql.type === "fill-extrusion") && f.type === "Polygon";
				const cs = f.geom.coords;
				if (solid ? same2 : same) {
					let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
					for (let i = 0; i < cs.length; i += 2) { const x = cs[i], y = cs[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
					const m = tolM * uPerM + 1;
					if (solid) {   // 箱を囲む円が、視線を下ろした線から離れていれば落とす（線の曲がりの分のゆとりを足す）
						const cx = (x0 + x1) / 2 - ux, cy = (y0 + y1) / 2 - uy, s = vv ? Math.max(0, Math.min(1, (cx * vx + cy * vy) / vv)) : 0;
						if (Math.hypot(cx - s * vx, cy - s * vy) > Math.hypot(x1 - x0, y1 - y0) / 2 + m + 0.02 * Math.sqrt(vv)) continue;
					} else
					if (ux < x0 - m || ux > x1 + m || uy < y0 - m || uy > y1 + m) continue;
				}
				// 頂点を押した点の接平面の m へ
				const xs = new Float64Array(cs.length);
				for (let i = 0; i < cs.length; i += 2) {
					hpxTilePointLonLat(order, npix, cs[i], cs[i + 1], ext, g); hpxEcef(g[0], g[1], p);
					const dx = p[0] - q[0], dy = p[1] - q[1], dz = p[2] - q[2];
					xs[i] = dx * E[0] + dy * E[1] + dz * E[2]; xs[i + 1] = dx * N[0] + dy * N[1] + dz * N[2];
				}
				const mesh = f.geom.mesh;
				if (solid && (mesh || area)) {
					const B = buildings!, gv = B.groundKey ? props[B.groundKey] : undefined;
					let base = 0; if (solid.base) { hpxTilePointLonLat(order, npix, cs[0], cs[1], ext, g); base = solid.base(g[0], g[1], typeof gv === "number" && Number.isFinite(gv) ? gv : null); }
					const hk = B.heightKey ? +(props[B.heightKey] as number) : NaN, bk = B.minHeightKey ? +(props[B.minHeightKey] as number) : NaN, hM = hk > 0 ? hk : mesh ? 0 : assumedHeight(B, () => areaM(xs, f.geom!.ends));
					const rise = ql.sl === "bridges3d" ? null : solid.rise, up = (z: number): number => rise ? rise(z) : z;
					const t = mesh ? rayMesh(xs, mesh, solid.d, base, up) : rayPrism(xs, f.geom.ends, solid.d, base + (bk > 0 && bk < hM ? up(bk) : 0), base + up(hM));
					if (!(t >= RAY_BELOW && t <= solid.top)) continue;
					hits.push({ li: ql.li, d: solid.top - t, f: { type: "Feature", id: f.id, properties: mesh ? withHeight(props, mesh) : props, geometry: toGeoJSON(f, order, npix, ext), layer: { id: ql.id, type: ql.type, "source-layer": ql.sl }, sourceLayer: ql.sl, source: src, tile: `hpx/${order}/${npix}` } });
					continue;
				}
				const d = mesh ? (ql.type === "fill-extrusion" && insideTris(xs, mesh.tris) ? 0 : Infinity) : area ? (insideM(xs, f.geom.ends) ? 0 : Infinity) : ql.type === "fill" ? Infinity : distM(xs, f.geom.ends, f.type === "Point");
				if (!(d <= tolM)) continue;
				hits.push({ li: ql.li, d, f: { type: "Feature", id: f.id, properties: mesh ? withHeight(props, mesh) : props, geometry: toGeoJSON(f, order, npix, ext), layer: { id: ql.id, type: ql.type, "source-layer": ql.sl }, sourceLayer: ql.sl, source: src, tile: `hpx/${order}/${npix}` } });
			}
		}
	}
	hits.sort((a, b) => b.li - a.li || a.d - b.d);
	const out: QueryFeature[] = [], once = new Set<string>();
	for (const h of hits) { if (h.f.id != null) { const k2 = h.f.layer!.id + "|" + String(h.f.id); if (once.has(k2)) continue; once.add(k2); } out.push(h.f); }
	return out;
}

// 面の広さ（m²・穴は引く＝巻きが逆）
function areaM(c: Float64Array, ends: readonly number[]): number {
	let a = 0, s = 0;
	for (const e of ends) { for (let i = s, j = e - 2; i < e; j = i, i += 2) a += c[j] * c[i + 1] - c[i] * c[j + 1]; s = e; }
	return Math.abs(a / 2);
}
// 原点（押した点）が面の中か（偶奇則・穴つき）
function insideM(c: Float64Array, ends: readonly number[]): boolean {
	let inside = false, s = 0;
	for (const e of ends) { for (let i = s, j = e - 2; i < e; j = i, i += 2) { const yi = c[i + 1], yj = c[j + 1]; if ((yi > 0) !== (yj > 0) && 0 < (c[j] - c[i]) * (0 - yi) / (yj - yi) + c[i]) inside = !inside; } s = e; }
	return inside;
}
type Mesh = NonNullable<NonNullable<DecodedFeature["geom"]>["mesh"]>;
/** 立体の棟には高さの属性が無い＝形の一番上（足元の地面からの m）を height に入れて返す */
function withHeight(props: Record<string, unknown>, m: Mesh): Record<string, unknown> {
	if (props.height != null) return props;
	let z = -Infinity; for (let i = 0; i < m.z.length; i++) if (m.z[i] > z) z = m.z[i];
	return z > 0 ? { ...props, height: Math.round(z * m.unit * 10) / 10 } : props;
}
// 視線 (d·t, t) と三角形の当たりの一番高い t（＝目に一番近い）。高さの分だけ横へずらす（x − d·z）と視線は原点を通る鉛直線になる。当たらなければ NaN
function rayMesh(c: Float64Array, m: Mesh, d: readonly [number, number], base: number, up: (z: number) => number): number {
	const { tris } = m, z = new Float64Array(m.z.length); let best = NaN;
	for (let i = 0; i < z.length; i++) z[i] = base + up(m.z[i] * m.unit);
	for (let i = 0; i + 2 < tris.length; i += 3) {
		const a = tris[i], b = tris[i + 1], e = tris[i + 2], za = z[a], zb = z[b], ze = z[e];
		if (best >= za && best >= zb && best >= ze) continue;
		const ax = c[a * 2] - d[0] * za, ay = c[a * 2 + 1] - d[1] * za, bx = c[b * 2] - d[0] * zb, by = c[b * 2 + 1] - d[1] * zb, ex = c[e * 2] - d[0] * ze, ey = c[e * 2 + 1] - d[1] * ze;
		const w2 = ax * by - ay * bx, w0 = bx * ey - by * ex, w1 = ex * ay - ey * ax, w = w0 + w1 + w2;
		if (!w || !((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0))) continue;
		const t = (w0 * za + w1 * zb + w2 * ze) / w;
		if (!(best >= t)) best = t;
	}
	return best;
}
// 同じく、足形を z0〜z1 へ押し出した立体（屋根と壁）
function rayPrism(c: Float64Array, ends: readonly number[], d: readonly [number, number], z0: number, z1: number): number {
	const top = new Float64Array(c.length); for (let i = 0; i < c.length; i += 2) { top[i] = c[i] - d[0] * z1; top[i + 1] = c[i + 1] - d[1] * z1; }
	if (insideM(top, ends)) return z1;
	let best = NaN, s = 0;
	for (const e of ends) {
		for (let i = s, j = e - 2; i < e; j = i, i += 2) {   // a + u(b − a) = d·t
			const ax = c[j], ay = c[j + 1], bx = c[i] - ax, by = c[i + 1] - ay, det = by * d[0] - bx * d[1]; if (!det) continue;
			const t = (ax * by - ay * bx) / det, u = (ax * d[1] - ay * d[0]) / det;
			if (u >= 0 && u <= 1 && t >= z0 && t <= z1 && !(best >= t)) best = t;
		}
		s = e;
	}
	return best;
}
// 原点がメッシュ（屋根・壁の三角形）を真上から見た形の中か
function insideTris(c: Float64Array, tris: Uint32Array): boolean {
	for (let i = 0; i + 2 < tris.length; i += 3) {
		const a = tris[i] * 2, b = tris[i + 1] * 2, d = tris[i + 2] * 2;
		const s1 = c[a] * c[b + 1] - c[a + 1] * c[b], s2 = c[b] * c[d + 1] - c[b + 1] * c[d], s3 = c[d] * c[a + 1] - c[d + 1] * c[a];
		if ((s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0)) { if (s1 || s2 || s3) return true; }
	}
	return false;
}
// 原点から線（か点）までの距離（m）
function distM(c: Float64Array, ends: readonly number[], point: boolean): number {
	let best = Infinity;
	if (point) { for (let i = 0; i < c.length; i += 2) best = Math.min(best, Math.hypot(c[i], c[i + 1])); return best; }
	let s = 0;
	for (const e of ends) {
		if (e - s === 2) best = Math.min(best, Math.hypot(c[s], c[s + 1]));
		for (let i = s; i + 2 < e; i += 2) {
			const ax = c[i], ay = c[i + 1], dx = c[i + 2] - ax, dy = c[i + 3] - ay, L2 = dx * dx + dy * dy, t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
			best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
		}
		s = e;
	}
	return best;
}
function toGeoJSON(f: DecodedFeature, order: number, npix: number, ext: number): GeoJSONGeometry {
	const { coords: c, ends } = f.geom!, g = [0, 0];
	const run = (s: number, e: number): [number, number][] => { const a: [number, number][] = []; for (let i = s; i < e; i += 2) { hpxTilePointLonLat(order, npix, c[i], c[i + 1], ext, g); a.push([g[0], g[1]]); } return a; };
	const mesh = f.geom!.mesh;
	if (mesh) {   // 立体＝真上から見た形（鉛直な壁を除いた三角形の集まり）
		const tr = mesh.tris, tri: [number, number][][][] = [], P = run(0, c.length);
		for (let i = 0; i + 2 < tr.length; i += 3) { const a = tr[i] * 2, b = tr[i + 1] * 2, d = tr[i + 2] * 2; if ((c[b] - c[a]) * (c[d + 1] - c[a + 1]) !== (c[b + 1] - c[a + 1]) * (c[d] - c[a])) tri.push([[P[tr[i]], P[tr[i + 1]], P[tr[i + 2]], P[tr[i]]]]); }
		return { type: "MultiPolygon", coordinates: tri };
	}
	if (f.type === "Point") { const pts = run(0, c.length); return pts.length === 1 ? { type: "Point", coordinates: pts[0] } : { type: "MultiPoint", coordinates: pts }; }
	if (f.type === "LineString") { const ls: [number, number][][] = []; let s = 0; for (const e of ends) { ls.push(run(s, e)); s = e; } return ls.length === 1 ? { type: "LineString", coordinates: ls[0] } : { type: "MultiLineString", coordinates: ls }; }
	// 面＝外周ごとに穴を束ねる（query.ts と同じ分け方。焼いたままの向き＝MVT と同じ外周の回り）
	const polys: [number, number][][][] = [];
	let s = 0, cur: [number, number][][] | null = null;
	const outerStarts = new Set(polygons(f.geom!).map(([sub]) => sub.byteOffset / c.BYTES_PER_ELEMENT));
	for (const e of ends) { const ring = run(s, e); if (outerStarts.has(s) || !cur) { cur = [ring]; polys.push(cur); } else cur.push(ring); s = e; }
	return polys.length === 1 ? { type: "Polygon", coordinates: polys[0] } : { type: "MultiPolygon", coordinates: polys };
}
