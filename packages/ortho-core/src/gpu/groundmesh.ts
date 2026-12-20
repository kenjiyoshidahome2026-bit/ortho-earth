// タイルの地面の網（2026-12-20）：1 枚（S×S 升・S は 2 の冪）を 16×16 升の塊に切り、塊ごとに「何角おきに使うか」（歩幅 1・2・4）を選んで描く。
//   ・頂点は塊 1 つ分（17×17 の角）だけ＝塊の左下の角をインスタンスで渡す。全部のタイル・全部の塊で同じ網を使い回す
//   ・歩幅 1＝升の対角は i＋j が偶数なら (0,0)-(1,1)（rtinGridMesh と同じ面）
//   ・歩幅 2・4＝中を粗くした面。塊の縁だけは全部の角を通す＝隣の塊・隣のタイルの歩幅が違っても隙間が開かない（縁の升は、縁に無い角からの扇）
// 線の頂点は間引かない面（wgsl.ts の groundTri）を読む＝ずれは画面で 0.5 画素まで。検定＝tests/ground-mesh.mjs
export const GROUND_K = 16;   // 塊の一辺の升の数
export const GROUND_STEPS = [1, 2, 4];
export interface GroundMesh { /** (i, j, スカート 0/1) */ vert: Float32Array; tri: Uint32Array; /** 歩幅ごとの番号の [頭, 数]・続けてスカートの 4 辺（下・右・上・左） */ ranges: [number, number][] }

/** 歩幅 step の面の上で、塊の中の点 (x, y)（升の単位・0..K）を作る角と重み */
export function groundSurfaceAt(K: number, step: number, x: number, y: number): [number, number, number][] {
	const M = K / step, ci = Math.min(M - 1, Math.floor(x / step)), cj = Math.min(M - 1, Math.floor(y / step)), x0 = ci * step, y0 = cj * step, fx = x / step - ci, fy = y / step - cj;
	const L = ci === 0, R = ci === M - 1, D = cj === 0, U = cj === M - 1;
	if (step === 1 || !(L || R || D || U)) {
		const p00: [number, number] = [x0, y0], p10: [number, number] = [x0 + step, y0], p01: [number, number] = [x0, y0 + step], p11: [number, number] = [x0 + step, y0 + step];
		if (((ci + cj) & 1) === 0) return fx >= fy ? [[...p00, 1 - fx], [...p10, fx - fy], [...p11, fy]] : [[...p00, 1 - fy], [...p01, fy - fx], [...p11, fx]];
		return fx + fy <= 1 ? [[...p00, 1 - fx - fy], [...p10, fx], [...p01, fy]] : [[...p11, fx + fy - 1], [...p01, 1 - fx], [...p10, 1 - fy]];
	}
	const ax = L ? 1 : 0, ay = D ? 1 : 0, dx = fx - ax, dy = fy - ay, m = Math.max(Math.abs(dx), Math.abs(dy)), A: [number, number, number] = [x0 + ax * step, y0 + ay * step, 1 - m];
	if (m === 0) return [A];
	const ex = Math.abs(dx) >= Math.abs(dy), t = (ex ? ay + dy / m : ax + dx / m) * step, fine = ex ? L || R : D || U, n = fine ? step : 1, w = step / n, k = Math.min(n - 1, Math.floor(t / w)), f = t / w - k;
	const at = (s: number): [number, number] => ex ? [x0 + (1 - ax) * step, y0 + s * w] : [x0 + s * w, y0 + (1 - ay) * step];
	return [A, [...at(k), m * (1 - f)], [...at(k + 1), m * f]];
}

/** 塊 1 つの網（K＝一辺の升の数）とスカート */
export function groundMesh(K: number): GroundMesh {
	const N = K + 1, tri: number[] = [], ranges: [number, number][] = [], at = (i: number, j: number): number => j * N + i;
	for (const step of GROUND_STEPS) {
		const from = tri.length, M = step > 1 && K < 4 * step ? 0 : K / step;   // 小さい塊は歩幅 1 だけ
		for (let cj = 0; cj < M; cj++) for (let ci = 0; ci < M; ci++) {
			const x0 = ci * step, y0 = cj * step, x1 = x0 + step, y1 = y0 + step, L = ci === 0, R = ci === M - 1, D = cj === 0, U = cj === M - 1;
			if (step === 1 || !(L || R || D || U)) {
				if (((ci + cj) & 1) === 0) tri.push(at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y0), at(x1, y1), at(x0, y1));
				else tri.push(at(x0, y0), at(x1, y0), at(x0, y1), at(x1, y0), at(x1, y1), at(x0, y1));
				continue;
			}
			const a = at(L ? x1 : x0, D ? y1 : y0), ring: number[] = [];
			const side = (xa: number, ya: number, xb: number, yb: number, fine: boolean): void => { const m = fine ? step : 1; for (let k = 0; k < m; k++) ring.push(at(xa + (xb - xa) * k / m, ya + (yb - ya) * k / m)); };
			side(x0, y0, x1, y0, D); side(x1, y0, x1, y1, R); side(x1, y1, x0, y1, U); side(x0, y1, x0, y0, L);
			for (let k = 0; k < ring.length; k++) { const p = ring[k], q = ring[(k + 1) % ring.length]; if (p !== a && q !== a) tri.push(a, p, q); }
		}
		ranges.push([from, tri.length - from]);
	}
	// スカート＝タイルの縁に当たる辺だけ描く（下・右・上・左）：縁の角と、そこから垂らした角
	const vert: number[] = []; for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) vert.push(i, j, 0);
	const rim = (s: number, t: number): [number, number] => s === 0 ? [t, 0] : s === 1 ? [K, t] : s === 2 ? [K - t, K] : [0, K - t];
	for (let s = 0; s < 4; s++) {
		const base = vert.length / 3, from = tri.length;
		for (let t = 0; t <= K; t++) { const [i, j] = rim(s, t); vert.push(i, j, 1); }
		for (let t = 0; t < K; t++) { const p = at(...rim(s, t)), q = at(...rim(s, t + 1)); tri.push(q, p, base + t, q, base + t, base + t + 1); }
		ranges.push([from, tri.length - from]);
	}
	return { vert: new Float32Array(vert), tri: new Uint32Array(tri), ranges };
}

// 歩幅 2・4 で落とす角ごとの [塊の中の番号, 角 3 つの番号と重み]＝ずれの計算を表引きだけにする
const dropTab = new Map<number, { at: Uint16Array; idx: Uint16Array; w: Float32Array }[]>();
function drops(K: number): { at: Uint16Array; idx: Uint16Array; w: Float32Array }[] {
	let t = dropTab.get(K); if (t) return t;
	const N = K + 1; t = [];
	for (const step of GROUND_STEPS.slice(1)) {
		const at: number[] = [], idx: number[] = [], w: number[] = [];
		if (K >= 4 * step) for (let j = 1; j < K; j++) for (let i = 1; i < K; i++) {
			if (i % step === 0 && j % step === 0) continue;
			const s = groundSurfaceAt(K, step, i, j); at.push(j * N + i);
			for (let q = 0; q < 3; q++) { const v = s[q] ?? [0, 0, 0]; idx.push(v[1] * N + v[0]); w.push(v[2]); }
		}
		t.push({ at: new Uint16Array(at), idx: new Uint16Array(idx), w: new Float32Array(w) });
	}
	dropTab.set(K, t); return t;
}
export interface GroundBlocks { K: number; /** 一辺の塊の数 */ nb: number; /** 塊ごとの最低・最高（hq の単位）と、歩幅 2・4 の面が元の角から最もずれる量 */ lo: Float32Array; hi: Float32Array; err: Float32Array[] }
export function groundBlocks(hq: ArrayLike<number>, n: number): GroundBlocks {
	const S = n - 1, K = Math.min(GROUND_K, S), nb = S / K, N = K + 1, lo = new Float32Array(nb * nb), hi = new Float32Array(nb * nb), T = drops(K), err = T.map(() => new Float32Array(nb * nb)), h = new Float32Array(N * N);
	for (let bj = 0; bj < nb; bj++) for (let bi = 0; bi < nb; bi++) {
		const b = bj * nb + bi; let a = Infinity, z = -Infinity;
		for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const q = hq[(bj * K + j) * n + bi * K + i]; h[j * N + i] = q; if (q < a) a = q; if (q > z) z = q; }
		lo[b] = a; hi[b] = z;
		for (let s = 0; s < T.length; s++) {
			const { at, idx, w } = T[s]; let m = at.length ? 0 : Infinity;
			for (let k = 0, o = 0; k < at.length; k++, o += 3) { const d = Math.abs(h[at[k]] - h[idx[o]] * w[o] - h[idx[o + 1]] * w[o + 1] - h[idx[o + 2]] * w[o + 2]); if (d > m) m = d; }
			err[s][b] = m;
		}
	}
	return { K, nb, lo, hi, err };
}
