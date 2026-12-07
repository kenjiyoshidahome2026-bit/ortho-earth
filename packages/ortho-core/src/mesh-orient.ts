// 三角形メッシュの巻きを外向きにそろえる（2026-12-07・Kenji「焼き直した方がいいのでは？」＝PLATEAU LOD2 は 1 棟の中で巻きが混ざっていて、
// 読む側の陰影で一部の壁だけ明暗が逆＝時たま黒い面になった）。焼く側（mesh-tiles.mjs）で 1 度だけ掛ける＝読む側は毎回揃えなくてよい。
// ・辺をちょうど 2 枚で共有する隣どうしは、その辺を逆向きにたどるのが揃った巻き＝同じ向きなら片方が裏返し（符号付きの union-find）。
//   3 枚以上で共有する辺（積み重ねた部分の境の面など）は手掛かりにしない＝隣の立体の面とつながってしまうため
// ・つながった面ごとに符号付きの体積 Σ v0·(v1×v2) を測り、正（右手系の東・北・上で外向き）にそろえる。閉じていない面（壁 1 枚など）も同じ式で決める
//   （閉じていない面の体積は原点に依る＝棟の重心を原点にした座標で渡すこと）
// ・頂点は共有の番号であること（同じ位置の頂点を 1 つにした後）。tris はその場で書き換える（裏返す三角形は 2 番目と 3 番目を入れ替える）

/** p＝頂点の (x, y, z)（東・北・上の m・右手系・棟の重心が原点）。tris＝頂点の番号（3 つずつ）。戻り＝裏返した三角形の数 */
export function orientOutward(p: ArrayLike<number>, tris: Uint32Array | Int32Array | number[]): number {
	const nv = (p.length / 3) | 0, nT = (tris.length / 3) | 0;
	if (!nT) return 0;
	const par = new Int32Array(nT), flip = new Uint8Array(nT), vol = new Float64Array(nT);
	for (let i = 0; i < nT; i++) par[i] = i;
	const find = (i: number): number => {   // 根と、根に対する裏返し（flip を根までの合成に縮める）
		let r = i, f = 0; while (par[r] !== r) { f ^= flip[r]; r = par[r]; }
		let j = i, g = f; while (par[j] !== r) { const nx = par[j], fj = flip[j]; par[j] = r; flip[j] = g; g ^= fj; j = nx; }
		return r;
	};
	// 頂点 → 三角形の表（CSR）
	const deg = new Int32Array(nv + 1), inc = new Int32Array(nT * 3);
	for (let k = 0; k < nT * 3; k++) deg[tris[k] + 1]++;
	for (let v = 0; v < nv; v++) deg[v + 1] += deg[v];
	for (let k = 0; k < nT * 3; k++) { const v = tris[k]; inc[deg[v]++] = (k / 3) | 0; }
	for (let v = nv; v > 0; v--) deg[v] = deg[v - 1]; deg[0] = 0;
	for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) {
		const u = tris[t * 3 + k], v = tris[t * 3 + (k + 1) % 3]; if (u === v) continue;
		let c = 1, o = -1, ofwd = 0;
		for (let q = deg[u], qe = deg[u + 1]; q < qe; q++) {
			const t2 = inc[q]; if (t2 === t) continue;
			const b = t2 * 3, p0 = tris[b], p1 = tris[b + 1], p2 = tris[b + 2];
			const fw = (p0 === u && p1 === v) || (p1 === u && p2 === v) || (p2 === u && p0 === v), bw = (p0 === v && p1 === u) || (p1 === v && p2 === u) || (p2 === v && p0 === u);
			if (fw || bw) { c++; o = t2; ofwd = fw ? 1 : 0; }
		}
		if (c !== 2 || o < t) continue;   // 2 枚ちょうどの辺を、番号の小さい側から 1 回だけ
		const ra = find(t), fa = flip[t], rb = find(o), fb = flip[o];
		if (ra !== rb) { par[rb] = ra; flip[rb] = fa ^ fb ^ ofwd; }   // 相手も同じ向き（ofwd）にたどる＝どちらかを裏返す
	}
	for (let t = 0; t < nT; t++) {
		const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, d = tris[t * 3 + 2] * 3, r = find(t);
		const v = p[a] * (p[b + 1] * p[d + 2] - p[b + 2] * p[d + 1]) + p[a + 1] * (p[b + 2] * p[d] - p[b] * p[d + 2]) + p[a + 2] * (p[b] * p[d + 1] - p[b + 1] * p[d]);
		vol[r] += flip[t] ? -v : v;
	}
	let n = 0;
	for (let t = 0; t < nT; t++) {
		const r = par[t];   // find 済み＝根
		if ((flip[t] ? 1 : 0) ^ (vol[r] < 0 ? 1 : 0)) { const i = t * 3, s = tris[i + 1]; tris[i + 1] = tris[i + 2]; tris[i + 2] = s; n++; }
	}
	return n;
}
