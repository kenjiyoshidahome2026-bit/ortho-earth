// 重ねる建物の束（3 次元のメッシュ・国ごとの全国 LoD2＝オランダ 3D BAG など）が、下の束の足形を「棟ごとに」外す（2026-12-09）。
// 目録の covers（例 ["buildings"]）を持つ足しの束は、タイルごとに自分のメッシュの足元（三角形を真上から見た形）を作り、
// それより先に重なった束のその層の地物のうち、代表点が足元に入る物だけを捨てる。
// replaces（タイル単位で層ごと捨てる）と違い、国境のタイルで隣の国の建物が消えない・3D の元に無い棟（新しい家など）も残る。
// 下の束が何か（OSM・Overture・MVT・MLT）を問わない＝焼く時に下の束へ合わせる必要がない。
// drop-covered-buildings.mjs（焼く時に外す・地理院と PLATEAU）と同じ考え（代表点・格子に入れた三角形）。
import type { DecodedFeature, DecodedLayer } from "./tileformat.ts";

/** 輪の代表点：重心が中ならそれ・外（L 字など）なら横の線で輪の中を探す。r＝[x, y, x, y, …]（閉じていてもいなくてもよい） */
export function ringRepPoint(r: ArrayLike<number>, n = r.length): [number, number] {
	const k = n >> 1; if (!k) return [NaN, NaN];
	const inRing = (px: number, py: number) => { let c = false; for (let i = 0, j = k - 1; i < k; j = i++) { const ax = r[2 * i], ay = r[2 * i + 1], bx = r[2 * j], by = r[2 * j + 1]; if ((ay > py) !== (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax) c = !c; } return c; };
	let a = 0, cx = 0, cy = 0; const ox = r[0], oy = r[1];
	for (let i = 0; i < k; i++) { const j = (i + 1) % k, px = r[2 * i] - ox, py = r[2 * i + 1] - oy, qx = r[2 * j] - ox, qy = r[2 * j + 1] - oy, c = px * qy - qx * py; a += c; cx += (px + qx) * c; cy += (py + qy) * c; }
	const c: [number, number] = a ? [ox + cx / (3 * a), oy + cy / (3 * a)] : [ox, oy];
	if (inRing(c[0], c[1])) return c;
	const y = c[1], xs: number[] = [];
	for (let i = 0, j = k - 1; i < k; j = i++) { const px = r[2 * i], py = r[2 * i + 1], qx = r[2 * j], qy = r[2 * j + 1]; if ((py > y) !== (qy > y)) xs.push(px + (y - py) * (qx - px) / (qy - py)); }
	xs.sort((u, v) => u - v); let best = c, w = -1;
	for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > w) { w = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, y]; }
	return best;
}

/** 三角形の列（[ax, ay, bx, by, cx, cy, …]）→ 点がどれかの三角形に入るか（格子 n×n に入れて引く・範囲 lo〜hi の外は false） */
export function triangleHit(tris: Float64Array, lo: number, hi: number, n = 128): (x: number, y: number) => boolean {
	const cell = (hi - lo) / n, grid = new Map<number, number[]>();
	for (let t = 0; t < tris.length; t += 6) {
		const x0 = Math.min(tris[t], tris[t + 2], tris[t + 4]), x1 = Math.max(tris[t], tris[t + 2], tris[t + 4]), y0 = Math.min(tris[t + 1], tris[t + 3], tris[t + 5]), y1 = Math.max(tris[t + 1], tris[t + 3], tris[t + 5]);
		for (let gx = Math.max(0, Math.floor((x0 - lo) / cell)); gx <= Math.min(n - 1, Math.floor((x1 - lo) / cell)); gx++)
			for (let gy = Math.max(0, Math.floor((y0 - lo) / cell)); gy <= Math.min(n - 1, Math.floor((y1 - lo) / cell)); gy++) { const k = gx * n + gy; let a = grid.get(k); if (!a) grid.set(k, a = []); a.push(t); }
	}
	return (x, y) => {
		const gx = Math.floor((x - lo) / cell), gy = Math.floor((y - lo) / cell); if (gx < 0 || gy < 0 || gx >= n || gy >= n) return false;
		for (const t of grid.get(gx * n + gy) ?? []) {
			const ax = tris[t], ay = tris[t + 1], bx = tris[t + 2], by = tris[t + 3], cx = tris[t + 4], cy = tris[t + 5];
			const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by), d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy), d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
			if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
		}
		return false;
	};
}

/** 足しのタイルの層たち → メッシュの足元の引き（座標は 0〜1 のタイル内の割合）。メッシュが無ければ null */
export function meshFootprint(layers: readonly DecodedLayer[]): ((u: number, v: number) => boolean) | null {
	let n = 0; for (const L of layers) for (const f of L.features) if (f.geom?.mesh) n += f.geom.mesh.tris.length;
	if (!n) return null;
	const tris = new Float64Array(n * 2); let o = 0;
	for (const L of layers) {
		const s = 1 / L.extent;
		for (const f of L.features) { const g = f.geom; if (!g?.mesh) continue; const c = g.coords, tr = g.mesh.tris; for (let i = 0; i < tr.length; i++) { tris[o++] = c[2 * tr[i]] * s; tris[o++] = c[2 * tr[i] + 1] * s; } }
	}
	return triangleHit(tris, -0.5, 1.5, 256);   // 棟は代表点のタイルへ丸ごと＝枠の外へはみ出す（面の 1/64 までは見ない・半枚ぶんの余白）
}

/** 層の地物のうち、面（Polygon）の外周の代表点が足元に入る物を外す。戻り＝新しい層（外す物が無ければ同じ物）と外した数 */
export function dropCoveredFeatures(L: DecodedLayer, hit: (u: number, v: number) => boolean): { layer: DecodedLayer | null; dropped: number } {
	const s = 1 / L.extent; let keep: DecodedFeature[] | null = null, dropped = 0;
	for (let i = 0; i < L.features.length; i++) {
		const f = L.features[i], g = f.geom;
		let drop = false;
		if (f.type === "Polygon" && g && !g.mesh && g.ends.length) { const p = ringRepPoint(g.coords, g.ends[0]); drop = hit(p[0] * s, p[1] * s); }
		if (drop) { if (!keep) keep = L.features.slice(0, i); dropped++; }
		else if (keep) keep.push(f);
	}
	if (!keep) return { layer: L, dropped: 0 };
	return { layer: keep.length ? { ...L, features: keep } : null, dropped };
}
