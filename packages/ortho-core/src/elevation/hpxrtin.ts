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
	for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) {
		let s = 0, n = 0;
		for (let dy = -1; dy <= 0; dy++) for (let dx = -1; dx <= 0; dx++) { const v = at(x + dx, y + dy); if (v === v) { s += v; n++; } }
		out[y * G + x] = n ? s / n : fill;
	}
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
export function rtinErrors(r: Rtin, h: ArrayLike<number>, opts: { exact?: boolean } = {}): Float32Array {
	const { G, coords, nTri, nParent } = r, err = new Float32Array(G * G), exact = opts.exact !== false;
	if (h.length !== G * G) throw new Error("rtinErrors: height grid size mismatch");
	for (let i = nTri - 1; i >= 0; i--) {
		const k = i * 4, ax = coords[k], ay = coords[k + 1], bx = coords[k + 2], by = coords[k + 3];
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1, cx = mx + my - ay, cy = my + ax - mx, mi = my * G + mx;
		let e = Math.max(err[mi], exact ? triDev(h, G, ax, ay, bx, by, cx, cy) : Math.abs((h[ay * G + ax] + h[by * G + bx]) / 2 - h[mi]));
		if (i < nParent) e = Math.max(e, err[((ay + cy) >> 1) * G + ((ax + cx) >> 1)], err[((by + cy) >> 1) * G + ((bx + cx) >> 1)]);
		err[mi] = e;
	}
	return err;
}
/** 三角形 abc（格子の座標）の中の格子点の、3 頂点の平面からのずれの最大（m） */
function triDev(h: ArrayLike<number>, G: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
	const ha = h[ay * G + ax], hb = h[by * G + bx], hc = h[cy * G + cx];
	const d = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);   // 符号付きの面積の 2 倍（直角二等辺＝0 にはならない）
	const x0 = Math.min(ax, bx, cx), x1 = Math.max(ax, bx, cx), y0 = Math.min(ay, by, cy), y1 = Math.max(ay, by, cy);
	let worst = 0;
	for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
		const wb = ((x - ax) * (cy - ay) - (cx - ax) * (y - ay)) / d, wc = ((bx - ax) * (y - ay) - (x - ax) * (by - ay)) / d, wa = 1 - wb - wc;
		if (wa < -1e-9 || wb < -1e-9 || wc < -1e-9) continue;
		const dv = Math.abs(wa * ha + wb * hb + wc * hc - h[y * G + x]);
		if (dv > worst) worst = dv;
	}
	return worst;
}

/** 三角形にしたタイル：xy＝格子の座標（0..G−1）・tri＝頂点の番号 3 つずつ（回りの向きは全部揃っている） */
export interface RtinMesh { xy: Uint16Array; tri: Uint32Array; nVert: number; nTri: number }

/** 誤差が maxError（m）を超える所だけ分けたメッシュ */
export function rtinMesh(r: Rtin, err: Float32Array, maxError: number): RtinMesh {
	const { G } = r, T = G - 1, idx = new Uint32Array(G * G);
	let nv = 0, nt = 0;
	const count = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void => {
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
		if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && err[my * G + mx] > maxError) { count(cx, cy, ax, ay, mx, my); count(bx, by, cx, cy, mx, my); return; }
		if (!idx[ay * G + ax]) idx[ay * G + ax] = ++nv;
		if (!idx[by * G + bx]) idx[by * G + bx] = ++nv;
		if (!idx[cy * G + cx]) idx[cy * G + cx] = ++nv;
		nt++;
	};
	count(0, 0, T, T, T, 0); count(T, T, 0, 0, 0, T);
	const xy = new Uint16Array(nv * 2), tri = new Uint32Array(nt * 3);
	let t = 0;
	const emit = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): void => {
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
		if (Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && err[my * G + mx] > maxError) { emit(cx, cy, ax, ay, mx, my); emit(bx, by, cx, cy, mx, my); return; }
		const a = idx[ay * G + ax] - 1, b = idx[by * G + bx] - 1, c = idx[cy * G + cx] - 1;
		xy[2 * a] = ax; xy[2 * a + 1] = ay; xy[2 * b] = bx; xy[2 * b + 1] = by; xy[2 * c] = cx; xy[2 * c + 1] = cy;
		tri[t++] = a; tri[t++] = b; tri[t++] = c;
	};
	emit(0, 0, T, T, T, 0); emit(T, T, 0, 0, 0, T);
	return { xy, tri, nVert: nv, nTri: nt };
}

/** メッシュの面の高さ（m）：格子の座標 (x, y)（0..G−1・小数可）で、rtinMesh(r, err, maxError) が張る三角形の上の高さを返す。
 *  メッシュを作らずに木を 1 本だけ下る＝建物・3D モデルを「描かれる地面」に乗せる時に使う（格子の値の補間ではなく、三角形の面そのもの） */
export function rtinHeightAt(h: ArrayLike<number>, err: ArrayLike<number>, G: number, maxError: number, x: number, y: number): number {
	const T = G - 1;
	x = Math.max(0, Math.min(T, x)); y = Math.max(0, Math.min(T, y));
	let ax: number, ay: number, bx: number, by: number, cx: number, cy: number;
	if (x >= y) { ax = 0; ay = 0; bx = T; by = T; cx = T; cy = 0; } else { ax = T; ay = T; bx = 0; by = 0; cx = 0; cy = T; }
	for (;;) {
		const mx = (ax + bx) >> 1, my = (ay + by) >> 1;
		if (!(Math.abs(ax - cx) + Math.abs(ay - cy) > 1 && err[my * G + mx] > maxError)) break;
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
export function rtinSkirt(m: RtinMesh, G: number): RtinMesh & { skirt: Uint8Array; nSkirtTri: number } {
	const T = G - 1, { xy, tri, nVert, nTri } = m;
	// 縁の辺＝ 2 頂点とも同じ縁に乗る三角形の辺（RTIN では縁の辺は必ず 1 枚の三角形にだけ属する）
	const onEdge = (v: number): number => { const x = xy[2 * v], y = xy[2 * v + 1]; return (y === 0 ? 1 : 0) | (y === T ? 2 : 0) | (x === 0 ? 4 : 0) | (x === T ? 8 : 0); };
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
