// EqualTiles の標高タイルを RTIN（直角二等辺三角形の二分木・MARTINI の方式）で三角形にする（2026-12-01・docs/design/healpix.md §7）。
// 本人（2026-12-01）「RTIN は採用する価値がある」＝平らな所は粗い三角形・山は細かい三角形＝頂点を減らして地形を軽く描く。焼いた物（R2）を読む側で使う。
// EqualTiles のタイル内は面ごとの正方形の (x, y)＝2^k+1 の格子にそのまま載る。
//   ① hpxCornerGrid：W×W の画素（中心の値）→ (W+1)² の角の格子。角＝周りの 4 画素の平均。タイルの縁は隣のタイルの縁の画素を渡すと
//      隣と同じ値になる（継ぎ目で高さが一致）。渡さない時は自分の画素だけで平均する。
//   ② createRtin(G)：格子の幅 G＝2^k+1 ごとの三角形の木（使い回す）。errors(h)＝各頂点を省いた時の最大の誤差（子の誤差も含む）。
//   ③ rtinMesh(rtin, err, maxError)：誤差が maxError（m）を超える所だけ分ける＝格子の上のどの点でも、メッシュの高さとの差は maxError 以内
//      （MARTINI の元の誤差は中点だけを見る見積もりで保証が無い＝ここでは三角形の中を全部見る・exact:false で元の速い方）。
//   ④ rtinSkirt：隣のタイルと分け方が違うと縁に T 字の隙間ができる＝縁の辺ごとに下へ垂らす「スカート」で塞ぐ（向きの違う面どうしの継ぎ目にも効く）。
// 依存なし＝読む側（worker）・検定（tests/healpix-rtin.mjs）が使う。

/** 縁の外側の画素（タイルの (x, y) の向き・y は下向き）。top＝y=−1 の行・bottom＝y=W の行・left＝x=−1 の列・right＝x=W の列（長さ W）・角は斜めの 1 画素 */
export interface HpxEdges {
	top?: ArrayLike<number> | null; bottom?: ArrayLike<number> | null; left?: ArrayLike<number> | null; right?: ArrayLike<number> | null;
	topLeft?: number | null; topRight?: number | null; bottomLeft?: number | null; bottomRight?: number | null;
}

/** W×W の画素（m・NaN＝無効）→ (W+1)² の角の格子（m）。無効は周りの有効な画素の平均・全部無効は fill（既定 0＝海面） */
export function hpxCornerGrid(px: ArrayLike<number>, W: number, edges: HpxEdges | null = null, fill = 0): Float32Array {
	const G = W + 1, out = new Float32Array(G * G), e = edges || {};
	const at = (x: number, y: number): number => {
		if (x >= 0 && x < W && y >= 0 && y < W) return px[y * W + x];
		if (y < 0) return x < 0 ? num(e.topLeft) : x >= W ? num(e.topRight) : e.top ? e.top[x] : NaN;
		if (y >= W) return x < 0 ? num(e.bottomLeft) : x >= W ? num(e.bottomRight) : e.bottom ? e.bottom[x] : NaN;
		return x < 0 ? (e.left ? e.left[y] : NaN) : (e.right ? e.right[y] : NaN);
	};
	// 内側の角（4 画素とも px の中）は直に読む＝足す順は縁と同じ（左上・右上・左下・右下）＝同じ値（2026-12-18・M1 の worker で 8%）
	for (let y = 1; y < W; y++) {
		const r0 = (y - 1) * W, r1 = y * W, o = y * G;
		for (let x = 1; x < W; x++) {
			const a = px[r0 + x - 1], b = px[r0 + x], c = px[r1 + x - 1], d = px[r1 + x];
			if (a === a && b === b && c === c && d === d) { out[o + x] = (((0 + a) + b) + c + d) / 4; continue; }
			let s = 0, n = 0;
			if (a === a) { s += a; n++; } if (b === b) { s += b; n++; } if (c === c) { s += c; n++; } if (d === d) { s += d; n++; }
			out[o + x] = n ? s / n : fill;
		}
	}
	// 縁の角（隣のタイルの画素を使う）
	const edge = (x: number, y: number): void => {
		let s = 0, n = 0;
		for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) { const v = at(x + dx, y + dy); if (v === v) { s += v; n++; } }
		out[y * G + x] = n ? s / n : fill;
	};
	for (let x = 0; x < G; x++) { edge(x, 0); edge(x, W); }
	for (let y = 1; y < W; y++) { edge(0, y); edge(W, y); }
	return out;
}
const num = (v: number | null | undefined): number => (v == null ? NaN : v);

export interface Rtin { G: number; coords: Uint16Array; nTri: number; nParent: number }

/** 格子の幅 G（2^k+1）の三角形の木。三角形 i の斜辺の両端 (ax,ay)-(bx,by) を coords に持つ（葉から根の順に回せば子が先） */
export function createRtin(G: number): Rtin {
	const T = G - 1;
	if (!(T >= 1 && (T & (T - 1)) === 0)) throw new Error("createRtin: grid size must be 2^k+1");
	const nTri = T * T * 2 - 2, nParent = nTri - T * T, coords = new Uint16Array(nTri * 4);
	for (let i = 0; i < nTri; i++) {
		let id = i + 2, ax = 0, ay = 0, bx = 0, by = 0, cx = 0, cy = 0;
		if (id & 1) { bx = by = cx = T; } else { ax = ay = cy = T; }
		while ((id >>= 1) > 1) {
			const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
			if (id & 1) { bx = ax; by = ay; ax = cx; ay = cy; } else { ax = bx; ay = by; bx = cx; by = cy; }
			cx = mx; cy = my;
		}
		const k = i * 4; coords[k] = ax; coords[k + 1] = ay; coords[k + 2] = bx; coords[k + 3] = by;
	}
	return { G, coords, nTri, nParent };
}

/** 各頂点の誤差（m）＝その頂点（斜辺の中点）を省いた時、斜辺を共有する 2 枚の三角形の中のずれの最大・子の誤差も含む（＝親を省けば子も省く＝割れない）。
 *  exact（既定）＝三角形の中の格子点を全部見て、3 頂点の平面とのずれの最大を取る＝格子のどの点でもメッシュとの差が maxError 以内を保証。
 *  exact:false＝MARTINI の元の速い見積もり（中点と斜辺の両端の平均の差だけ・保証はない） */
/** 大きさだけの「誤差」：三角形の斜辺の縦横の大きい方（格子の刻み）。rtinMesh(r, これ, c) は、一辺 c の正方形を対角で 2 つに割った揃った格子になる
 *  （どの標高にも依らない＝格子の大きさごとに 1 度だけ作れば、どのタイルにも使える・rtinHeightAt も同じ格子の面を返す・2026-12-18 Kenji「最初からテッセレーション」） */
export function rtinSizeErrors(r: Rtin): Float32Array {
	const { G, coords, nTri, nParent } = r, err = new Float32Array(G * G);
	for (let i = nTri - 1; i >= 0; i--) {
		const k = i * 4, ax = coords[k], ay = coords[k + 1], bx = coords[k + 2], by = coords[k + 3];
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1, cx = mx + my - ay, cy = my + ax - mx, mi = my * G + mx;
		let e = Math.max(err[mi], Math.abs(bx - ax), Math.abs(by - ay));
		if (i < nParent) e = Math.max(e, err[((ay + cy) >> 1) * G + ((ax + cx) >> 1)], err[((by + cy) >> 1) * G + ((bx + cx) >> 1)]);
		err[mi] = e;
	}
	return err;
}
/** 水平のずれ（曲がった縁の弦の食い違い）の重み。隣と段が違う縁では T 字の隙間として見える＝高さのずれより重く数える */
export const HORIZ_K = 4;
export function rtinErrors(r: Rtin, h: ArrayLike<number>, opts: { exact?: boolean; /** 格子点の水平の位置（m・接平面の東・北）。渡すと、ずれを水平も込みの 3 次元の距離で測る（曲がった縁の弦の食い違い＝隣と段が違う縁の T 字の隙間） */ x?: ArrayLike<number>; y?: ArrayLike<number> } = {}): Float32Array {
	const { G, coords, nTri, nParent } = r, err = new Float32Array(G * G), exact = opts.exact !== false, X = opts.x ?? null, Y = opts.y ?? null;
	if (h.length !== G * G) throw new Error("rtinErrors: height grid size mismatch");
	for (let i = nTri - 1; i >= 0; i--) {
		const k = i * 4, ax = coords[k], ay = coords[k + 1], bx = coords[k + 2], by = coords[k + 3];
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1, cx = mx + my - ay, cy = my + ax - mx, mi = my * G + mx;
		const ia = ay * G + ax, ib = by * G + bx;
		// 水平のずれは斜辺の中点だけで測る（滑らかな写像＝中点で足りる・格子点を全部見ると 2〜3 倍遅かった）。縁の隙間は割れ目として見えるので重く（HORIZ_K 倍）
		let hz = 0; if (X && Y) { const dx = (X[ia] + X[ib]) / 2 - X[mi], dy = (Y[ia] + Y[ib]) / 2 - Y[mi]; hz = HORIZ_K * Math.sqrt(dx * dx + dy * dy); }   // Math.hypot は遅い（52 万回で 20 ms 余り）
		let e = Math.max(err[mi], hz, exact ? triDev(h, G, ax, ay, bx, by, cx, cy) : Math.abs((h[ia] + h[ib]) / 2 - h[mi]));
		if (i < nParent) e = Math.max(e, err[((ay + cy) >> 1) * G + ((ax + cx) >> 1)], err[((by + cy) >> 1) * G + ((bx + cx) >> 1)]);
		err[mi] = e;
	}
	return err;
}
/** 三角形 abc（格子の座標）の中の格子点の、3 頂点の平面からのずれの最大（m） */
function triDev(h: ArrayLike<number>, G: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
	// 3 頂点の平面＝ha + gx·(x − ax) + gy·(y − ay)。行ごとに三角形の中の x の範囲だけを歩き、平面の値は gx を足して進める
	// （2026-12-18：前は外接の四角を全部歩いて 1 点ごとに重心座標を割り算で求めていた＝地面 1 枚の誤差表に M1 で 90〜130 ms。三角形の辺の傾きは 0・±1・縦だけ＝範囲の端は整数）
	const ha = h[ay * G + ax], ub = h[by * G + bx] - ha, uc = h[cy * G + cx] - ha;
	// いちばん小さい 2 段（三角形の 4 分の 3）は、中の格子点が辺の中点だけ＝直に比べる
	const sx = bx - ax, sy = by - ay;
	if (sx * sx + sy * sy === 4) return Math.abs(ha + ub / 2 - h[((ay + by) >> 1) * G + ((ax + bx) >> 1)]);   // 斜辺の長さ 2：中の点は斜辺の中点だけ
	if (sx * sx + sy * sy === 8) {   // 斜辺が (±2, ±2)：斜辺と 2 本の脚の中点
		const e0 = Math.abs(ha + ub / 2 - h[((ay + by) >> 1) * G + ((ax + bx) >> 1)]), e1 = Math.abs(ha + uc / 2 - h[((ay + cy) >> 1) * G + ((ax + cx) >> 1)]), e2 = Math.abs(ha + (ub + uc) / 2 - h[((by + cy) >> 1) * G + ((bx + cx) >> 1)]);
		return e0 > e1 ? (e0 > e2 ? e0 : e2) : (e1 > e2 ? e1 : e2);
	}
	const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);   // 符号付きの面積の 2 倍（直角二等辺＝0 にはならない）
	const gx = (ub * (cy - ay) - uc * (by - ay)) / d, gy = (uc * (bx - ax) - ub * (cx - ax)) / d;
	const y0 = Math.min(ay, by, cy), y1 = Math.max(ay, by, cy);
	let worst = 0;
	for (let y = y0; y <= y1; y++) {
		let xl = 65536, xr = -1, x: number;
		if (ay === by) { if (y === ay) { if (ax < bx) { xl = ax; xr = bx; } else { xl = bx; xr = ax; } } }
		else if ((y - ay) * (y - by) <= 0) { x = ax + (y - ay) * (bx - ax) / (by - ay); if (x < xl) xl = x; if (x > xr) xr = x; }
		if (by === cy) { if (y === by) { if (bx < xl) xl = bx; if (cx < xl) xl = cx; if (bx > xr) xr = bx; if (cx > xr) xr = cx; } }
		else if ((y - by) * (y - cy) <= 0) { x = bx + (y - by) * (cx - bx) / (cy - by); if (x < xl) xl = x; if (x > xr) xr = x; }
		if (cy === ay) { if (y === cy) { if (cx < xl) xl = cx; if (ax < xl) xl = ax; if (cx > xr) xr = cx; if (ax > xr) xr = ax; } }
		else if ((y - cy) * (y - ay) <= 0) { x = cx + (y - cy) * (ax - cx) / (ay - cy); if (x < xl) xl = x; if (x > xr) xr = x; }
		let p = ha + gx * (xl - ax) + gy * (y - ay);
		for (let i = y * G + xl, e = y * G + xr; i <= e; i++, p += gx) { const dv = Math.abs(p - h[i]); if (dv > worst) worst = dv; }
	}
	return worst;
}

/** 三角形にしたタイル：xy＝格子の座標（0..G−1）・tri＝頂点の番号 3 つずつ（回りの向きは全部揃っている） */
export interface RtinMesh { xy: Uint16Array; tri: Uint32Array; nVert: number; nTri: number }

/** 格子の中の窓（タイルより細かい番地＝祖先のタイルの一部を切り出す時）。x0, y0＝左上の角・size＝一辺（どれも格子の刻み・size は 2 の冪で x0, y0 は size の倍数） */
export interface RtinWindow { x0: number; y0: number; size: number }

/** 誤差が maxError（m）を超える所だけ分けたメッシュ。win を渡すと、その窓の中の三角形だけ（窓からはみ出す三角形は、収まるまで必ず分ける＝窓の縁がメッシュの縁になる）。
 *  xy は格子全体の座標のまま（窓の原点を引くのは呼び手） */
export function rtinMesh(r: Rtin, err: Float32Array, maxError: number, win: RtinWindow | null = null): RtinMesh {
	const { G } = r, T = G - 1, idx = new Uint32Array(G * G);
	const wx0 = win ? win.x0 : 0, wy0 = win ? win.y0 : 0, wx1 = win ? win.x0 + win.size : T, wy1 = win ? win.y0 + win.size : T;
	// 0＝窓の外（捨てる）・1＝窓からはみ出す（必ず分ける）・2＝窓の中
	const where = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number => {
		if (!win) return 2;
		const x0 = Math.min(ax, bx, cx), x1 = Math.max(ax, bx, cx), y0 = Math.min(ay, by, cy), y1 = Math.max(ay, by, cy);
		if (x1 <= wx0 || x0 >= wx1 || y1 <= wy0 || y0 >= wy1) return 0;
		return x0 >= wx0 && x1 <= wx1 && y0 >= wy0 && y1 <= wy1 ? 2 : 1;
	};
	let nv = 0, nt = 0;
	const count = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void => {
		const w = where(ax, ay, bx, by, cx, cy); if (!w) return;
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
		if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && (w === 1 || err[my * G + mx] > maxError)) { count(cx, cy, ax, ay, mx, my); count(bx, by, cx, cy, mx, my); return; }
		if (w === 1) return;   // 窓が格子の刻みに乗っていない（呼び手の誤り）＝はみ出す三角形は出さない
		if (!idx[ay * G + ax]) idx[ay * G + ax] = ++nv;
		if (!idx[by * G + bx]) idx[by * G + bx] = ++nv;
		if (!idx[cy * G + cx]) idx[cy * G + cx] = ++nv;
		nt++;
	};
	count(0, 0, T, T, T, 0); count(T, T, 0, 0, 0, T);
	const xy = new Uint16Array(nv * 2), tri = new Uint32Array(nt * 3);
	let t = 0;
	const emit = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void => {
		const w = where(ax, ay, bx, by, cx, cy); if (!w) return;
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
		if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && (w === 1 || err[my * G + mx] > maxError)) { emit(cx, cy, ax, ay, mx, my); emit(bx, by, cx, cy, mx, my); return; }
		if (w === 1) return;
		const a = idx[ay * G + ax] - 1, b = idx[by * G + bx] - 1, c = idx[cy * G + cx] - 1;
		xy[2 * a] = ax; xy[2 * a + 1] = ay; xy[2 * b] = bx; xy[2 * b + 1] = by; xy[2 * c] = cx; xy[2 * c + 1] = cy;
		tri[t++] = a; tri[t++] = b; tri[t++] = c;
	};
	emit(0, 0, T, T, T, 0); emit(T, T, 0, 0, 0, T);
	return { xy, tri, nVert: nv, nTri: nt };
}

/** メッシュの面の高さ（m）：格子の座標 (x, y)（0..G−1・小数可）で、rtinMesh(r, err, maxError) が張る三角形の上の高さを返す。
 *  メッシュを作らずに木を 1 本だけ下る＝建物・3D モデルを「描かれる地面」に乗せる時に使う（格子の値の補間ではなく、三角形の面そのもの）。
 *  maxSize＝窓（rtinMesh の win）の一辺：その大きさに収まるまでは必ず分ける＝窓で切り出したメッシュと同じ面 */
export function rtinHeightAt(h: ArrayLike<number>, err: ArrayLike<number>, G: number, maxError: number, x: number, y: number, maxSize = Infinity): number {
	const T = G - 1;
	x = Math.max(0, Math.min(T, x)); y = Math.max(0, Math.min(T, y));
	let ax: number, ay: number, bx: number, by: number, cx: number, cy: number;
	if (x >= y) { ax = 0; ay = 0; bx = T; by = T; cx = T; cy = 0; } else { ax = T; ay = T; bx = 0; by = 0; cx = 0; cy = T; }
	for (;;) {
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
		if (!(Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && (err[my * G + mx] > maxError || Math.max(Math.abs(ax - bx), Math.abs(ay - by), Math.abs(ax - cx), Math.abs(ay - cy)) > maxSize))) break;
		// 子＝(c, a, m) と (b, c, m)。線 c–m のどちら側か（a の側＝前者）
		const s = (mx - cx) * (y - cy) - (my - cy) * (x - cx), sa = (mx - cx) * (ay - cy) - (my - cy) * (ax - cx);
		if (s * sa >= 0) { bx = ax; by = ay; ax = cx; ay = cy; } else { ax = bx; ay = by; bx = cx; by = cy; }
		cx = mx; cy = my;
	}
	const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
	const wb = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / d, wc = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / d;
	return (1 - wb - wc) * h[ay * G + ax] + wb * h[by * G + bx] + wc * h[cy * G + cx];
}

/** スカート付きのメッシュ：縁の頂点ごとに「垂らした頂点」を足し（skirt[v]＝1）、縁の辺ごとに 2 枚の三角形で下へ壁を張る。
 *  垂らす深さは読む側が頂点の skirt を見て決める（目安＝その段の maxError の数倍）。三角形の向きは元のメッシュに揃える */
export function rtinSkirt(m: RtinMesh, G: number, win: RtinWindow | null = null): RtinMesh & { skirt: Uint8Array; nSkirtTri: number } {
	const { xy, tri, nVert, nTri } = m, X0 = win ? win.x0 : 0, Y0 = win ? win.y0 : 0, X1 = win ? win.x0 + win.size : G - 1, Y1 = win ? win.y0 + win.size : G - 1;
	// 縁の辺＝ 2 頂点とも同じ縁に乗る三角形の辺（RTIN では縁の辺は必ず 1 枚の三角形にだけ属する）
	const onEdge = (v: number): number => { const x = xy[2 * v], y = xy[2 * v + 1]; return (y === Y0 ? 1 : 0) | (y === Y1 ? 2 : 0) | (x === X0 ? 4 : 0) | (x === X1 ? 8 : 0); };
	const edges: number[] = [];
	for (let t = 0; t < nTri; t++) for (let j = 0; j < 3; j++) {
		const a = tri[t * 3 + j], b = tri[t * 3 + (j + 1) % 3];
		if (onEdge(a) & onEdge(b)) edges.push(a, b);   // 三角形の回りの向き（a→b）のまま＝壁の向きが揃う
	}
	const down = new Int32Array(nVert).fill(-1);
	let nv = nVert;
	for (const v of edges) if (down[v] < 0) down[v] = nv++;
	const xy2 = new Uint16Array(nv * 2), skirt = new Uint8Array(nv);
	xy2.set(xy);
	for (let v = 0; v < nVert; v++) if (down[v] >= 0) { const d = down[v]; xy2[2 * d] = xy[2 * v]; xy2[2 * d + 1] = xy[2 * v + 1]; skirt[d] = 1; }
	const nE = edges.length / 2, tri2 = new Uint32Array((nTri + nE * 2) * 3);
	tri2.set(tri);
	let p = nTri * 3;
	for (let i = 0; i < nE; i++) {
		const a = edges[2 * i], b = edges[2 * i + 1], a2 = down[a], b2 = down[b];
		// 上の三角形が a→b→(内側) の回り＝壁は外から見て同じ回りになるよう b→a の逆の辺に貼る
		tri2[p++] = b; tri2[p++] = a; tri2[p++] = a2;
		tri2[p++] = b; tri2[p++] = a2; tri2[p++] = b2;
	}
	return { xy: xy2, tri: tri2, nVert: nv, nTri: nTri + nE * 2, skirt, nSkirtTri: nE * 2 };
}

/** 1 枚まとめて：画素（W×W・W＝2^k）→ 角の格子 → 誤差 → メッシュ（＋スカート）。rtin は幅ごとに使い回せるよう外から渡せる */
export function hpxTileMesh(px: ArrayLike<number>, W: number, maxError: number, opts: { edges?: HpxEdges | null; rtin?: Rtin | null; skirt?: boolean; fill?: number; exact?: boolean } = {}): { h: Float32Array; mesh: RtinMesh & { skirt?: Uint8Array; nSkirtTri?: number } } {
	const h = hpxCornerGrid(px, W, opts.edges || null, opts.fill ?? 0);
	const r = opts.rtin && opts.rtin.G === W + 1 ? opts.rtin : createRtin(W + 1);
	const m = rtinMesh(r, rtinErrors(r, h, { exact: opts.exact }), maxError);
	return { h, mesh: opts.skirt === false ? m : rtinSkirt(m, W + 1) };
}

/** 揃った格子の網（n＝一辺の角の数＝2 の冪＋1）：どのタイルも同じ 1 枚（GPU が「位置と高さの絵」から頂点を読む・2026-12-18 Kenji「地形の網を CPU で作らない」）。
 *  三角形は rtinMesh(createRtin(n), rtinSizeErrors(…), 0.5)＝rtinGridHeightAt と同じ面。skirt＝縁に垂らす壁を足す（頂点の skirt＝1） */
const gridMeshes = new Map<string, RtinMesh & { skirt: Uint8Array; nSkirtTri: number }>(), gridErrs = new Map<number, { r: Rtin; err: Float32Array }>();
function gridErr(n: number): { r: Rtin; err: Float32Array } { let g = gridErrs.get(n); if (!g) { const r = createRtin(n); gridErrs.set(n, g = { r, err: rtinSizeErrors(r) }); } return g; }
export function rtinGridMesh(n: number, skirt = true): RtinMesh & { skirt: Uint8Array; nSkirtTri: number } {
	const key = `${n}/${skirt ? 1 : 0}`; let m = gridMeshes.get(key);
	if (!m) { const { r, err } = gridErr(n), m0 = rtinMesh(r, err, 0.5); m = skirt ? rtinSkirt(m0, n) : { ...m0, skirt: new Uint8Array(m0.nVert), nSkirtTri: 0 }; gridMeshes.set(key, m); }
	return m;
}
/** 揃った格子の網（rtinGridMesh）の面の高さ：hc＝n² の角の高さ・(x, y)＝角の座標（0..n−1・小数可） */
export function rtinGridHeightAt(hc: ArrayLike<number>, n: number, x: number, y: number): number { return rtinHeightAt(hc, gridErr(n).err, n, 0.5, x, y); }
