// 三角形メッシュの巻きを外向きにそろえる（2026-12-07・Kenji「焼き直した方がいいのでは？」＝PLATEAU LOD2 は 1 棟の中で巻きが混ざっていて、
// 読む側の陰影で一部の壁だけ明暗が逆＝時たま黒い面になった）。焼く側（mesh-tiles.mjs）で 1 度だけ掛ける＝読む側は毎回揃えなくてよい。
// ・辺をちょうど 2 枚で共有する隣どうしは、その辺を逆向きにたどるのが揃った巻き＝同じ向きなら片方が裏返し（符号付きの union-find）。
//   3 枚以上で共有する辺（積み重ねた部分の境の面など）は手掛かりにしない＝隣の立体の面とつながってしまうため
// ・つながった面ごとに符号付きの体積 Σ v0·(v1×v2) を測り、正（右手系の東・北・上で外向き）にそろえる。閉じていない面（壁 1 枚など）も同じ式で決める
//   （閉じていない面の体積は原点に依る＝棟の重心を原点にした座標で渡すこと）
// ・閉じていない面は、体積では間違えることがある（重心より下の屋根・本体と別になった屋根）＝真上から見える屋根と、内外の高さの違う壁の、広さの多い方でそろえる（2026-12-27・丸の内の 9 升で屋根の 1 割が裏だった）
// ・頂点は共有の番号であること（同じ位置の頂点を 1 つにした後）。tris はその場で書き換える（裏返す三角形は 2 番目と 3 番目を入れ替える）

/** p＝頂点の (x, y, z)（東・北・上の m・右手系・棟の重心が原点）。tris＝頂点の番号（3 つずつ）。戻り＝裏返した三角形の数 */
export function orientOutward(p: ArrayLike<number>, tris: Uint32Array | Int32Array | number[]): number {
	const nv = (p.length / 3) | 0, nT = (tris.length / 3) | 0;
	if (!nT) return 0;
	let open = false;   // 2 枚で共有していない辺がある＝閉じた立体だけではない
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
		if (c !== 2) open = true;
		if (c !== 2 || o < t) continue;   // 2 枚ちょうどの辺を、番号の小さい側から 1 回だけ
		const ra = find(t), fa = flip[t], rb = find(o), fb = flip[o];
		if (ra !== rb) { par[rb] = ra; flip[rb] = fa ^ fb ^ ofwd; }   // 相手も同じ向き（ofwd）にたどる＝どちらかを裏返す
	}
	for (let t = 0; t < nT; t++) {
		const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, d = tris[t * 3 + 2] * 3, r = find(t);
		const v = p[a] * (p[b + 1] * p[d + 2] - p[b + 2] * p[d + 1]) + p[a + 1] * (p[b + 2] * p[d] - p[b] * p[d + 2]) + p[a + 2] * (p[b] * p[d + 1] - p[b + 1] * p[d]);
		vol[r] += flip[t] ? -v : v;
	}
	const turn = new Uint8Array(nT); for (let r = 0; r < nT; r++) if (par[r] === r && vol[r] < 0) turn[r] = 1;   // find 済み＝par は根
	if (open) { const up = skyVotes(p, tris, par, flip); for (let r = 0; r < nT; r++) if (par[r] === r && up[r]) turn[r] = up[r] < 0 ? 1 : 0; }
	let n = 0;
	for (let t = 0; t < nT; t++) {
		if (flip[t] ^ turn[par[t]]) { const i = t * 3, s = tris[i + 1]; tris[i + 1] = tris[i + 2]; tris[i + 2] = s; n++; }
	}
	return n;
}

/** つながった面（根 par[t]）ごとの、向きの票（m²・正＝いまの巻きに flip を当てた向きが外向き）。屋根と壁の両方で決める（屋根だけで決めると、つながった壁が内を向く棟があった：2026-12-27）
 *  屋根＝真上から見える所のうち「上向き − 下向き」。建物の一番下から 1 m までは床＝数えない（屋根の無い胴の床が見えていても、壁を内向きにしない）
 *  壁＝外側の 0.8 m 先が壁より低く、内側の 0.8 m 先が壁より高ければ外向き。どちらとも言えない所は数えない */
function skyVotes(p: ArrayLike<number>, tris: ArrayLike<number>, par: Int32Array, flip: Uint8Array): Float64Array {
	const nT = par.length, out = new Float64Array(nT); let lo = Infinity, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
	for (let k = 0; k < nT * 3; k++) { const v = tris[k] * 3; x0 = Math.min(x0, p[v]); x1 = Math.max(x1, p[v]); y0 = Math.min(y0, p[v + 1]); y1 = Math.max(y1, p[v + 1]); lo = Math.min(lo, p[v + 2]); }
	const g = Math.max(0.1, Math.max(x1 - x0, y1 - y0) / 512), W = Math.floor((x1 - x0) / g) + 1, H = Math.floor((y1 - y0) / g) + 1, z = new Float64Array(W * H).fill(-Infinity), top = new Int32Array(W * H).fill(-1);
	const area = (t: number): number => { const a = tris[3 * t] * 3, b = tris[3 * t + 1] * 3, d = tris[3 * t + 2] * 3; return (p[b] - p[a]) * (p[d + 1] - p[a + 1]) - (p[b + 1] - p[a + 1]) * (p[d] - p[a]); };
	for (let t = 0; t < nT; t++) {
		const s = area(t); if (Math.abs(s) < 1e-6) continue;   // 壁
		const a = tris[3 * t] * 3, b = tris[3 * t + 1] * 3, d = tris[3 * t + 2] * 3, ax = p[a], ay = p[a + 1], bx = p[b], by = p[b + 1], dx = p[d], dy = p[d + 1];
		const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, dx) - x0) / g - 0.5)), i1 = Math.min(W - 1, Math.floor((Math.max(ax, bx, dx) - x0) / g - 0.5)), j0 = Math.max(0, Math.ceil((Math.min(ay, by, dy) - y0) / g - 0.5)), j1 = Math.min(H - 1, Math.floor((Math.max(ay, by, dy) - y0) / g - 0.5));
		for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
			const x = x0 + (i + 0.5) * g, y = y0 + (j + 0.5) * g, u = ((bx - x) * (dy - y) - (by - y) * (dx - x)) / s, v = ((dx - x) * (ay - y) - (dy - y) * (ax - x)) / s, w = 1 - u - v; if (u < 0 || v < 0 || w < 0) continue;
			const h = u * p[a + 2] + v * p[b + 2] + w * p[d + 2], k = j * W + i; if (h > z[k]) { z[k] = h; top[k] = t; }
		}
	}
	for (let k = 0; k < top.length; k++) { const t = top[k]; if (t < 0) continue; if (z[k] > lo + 1) out[par[t]] += (area(t) > 0) === !flip[t] ? g * g : -g * g; }
	const far = Math.max(0.8, 1.5 * g), at = (x: number, y: number): number => { const i = Math.floor((x - x0) / g), j = Math.floor((y - y0) / g); return i < 0 || j < 0 || i >= W || j >= H ? -Infinity : z[j * W + i]; };
	for (let t = 0; t < nT; t++) {
		const a = tris[3 * t] * 3, b = tris[3 * t + 1] * 3, d = tris[3 * t + 2] * 3, ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2];
		const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, l = Math.hypot(nx, ny), w = Math.hypot(l, ux * vy - uy * vx); if (!(l > 0.95 * w)) continue;
		const e = (flip[t] ? -far : far) / l; for (let k = 0; k < 3; k++) {   // 3 か所で見る（角ごとに寄せた点）
			const c = [a, b, d][k], x = (p[a] + p[b] + p[d] + p[c]) / 4, y = (p[a + 1] + p[b + 1] + p[d + 1] + p[c + 1]) / 4, h = (p[a + 2] + p[b + 2] + p[d + 2] + p[c + 2]) / 4 - 0.05, o = at(x + nx * e, y + ny * e) >= h, q = at(x - nx * e, y - ny * e) >= h;
			if (o !== q) out[par[t]] += (q ? w : -w) / 6;
		}
	}
	return out;
}
