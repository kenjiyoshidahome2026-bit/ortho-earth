// 外形の中の基図の建物を伏せる格子（被覆マスク）を、面から作る（map.gadget.hideBuildings・2026-12-27）。
// 模型（gadget.model の mask）は三角形が触れた格子を立てる＝1 体で 1 枠を使い、描き手の枠は 4 つしか無い。
// こちらは面の組を 1 枚の格子にまとめる＝何棟でも枠は 1 つ。純関数（GPU も DOM も読まない）。
/** 面の組：面 → 輪（1 つ目が外周・残りが穴）→ [経度, 緯度]（度） */
export type HidePolygons = readonly (readonly (readonly (readonly [number, number])[])[])[];
/** 描き手へ渡す形（meshcull.ts の orMaskBytes の約束：行 0＝南の端・列 0＝西の端） */
export interface HideMask { maskBbox: [number, number, number, number]; maskN: number; maskCells: Uint32Array }
const M = 111320, N_MIN = 64, N_MAX = 2048;

/** grow＝外形を太らせる幅（m・タイルの座標の丸めで縁に残る壁も伏せる）・cell＝格子の目の上限（m・広い範囲では N_MAX で粗くなる） */
export function hideMask(polygons: HidePolygons, { grow = 0.3, cell = 0.4 }: { grow?: number; cell?: number } = {}): HideMask | null {
	let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
	for (const p of polygons) for (const [lo, la] of p[0] ?? []) { if (lo < w) w = lo; if (lo > e) e = lo; if (la < s) s = la; if (la > n) n = la; }
	if (!(w < e) || !(s < n)) return null;
	const kx = M * Math.cos((s + n) / 2 * Math.PI / 180), pad = grow + 2 * cell;
	w -= pad / kx; e += pad / kx; s -= pad / M; n += pad / M;
	const W = (e - w) * kx, H = (n - s) * M;
	let N = N_MIN; while (N < N_MAX && Math.max(W, H) / N > cell) N *= 2;
	const dx = W / N, dy = H / N, reach = grow + Math.hypot(dx, dy) / 2, r2 = reach * reach, cells = new Set<number>();
	for (const p of polygons) {
		const rings = p.map(r => r.map(([lo, la]) => [(lo - w) * kx, (la - s) * M] as const));
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
		for (const [x, y] of rings[0] ?? []) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
		const c0 = Math.max(0, Math.floor((x0 - reach) / dx)), c1 = Math.min(N - 1, Math.floor((x1 + reach) / dx)), q0 = Math.max(0, Math.floor((y0 - reach) / dy)), q1 = Math.min(N - 1, Math.floor((y1 + reach) / dy));
		for (let q = q0; q <= q1; q++) for (let c = c0; c <= c1; c++) if (near(rings, (c + 0.5) * dx, (q + 0.5) * dy, r2)) cells.add(q * N + c);
	}
	return cells.size ? { maskBbox: [w, s, e, n], maskN: N, maskCells: Uint32Array.from(cells) } : null;
}

/** 点が面の中（偶奇）か、縁から √r2 以内か */
function near(rings: readonly (readonly (readonly [number, number])[])[], x: number, y: number, r2: number): boolean {
	let inside = false;
	for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
		const [ax, ay] = r[j], [bx, by] = r[i], ux = bx - ax, uy = by - ay, l2 = ux * ux + uy * uy;
		const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * ux + (y - ay) * uy) / l2)) : 0, px = ax + t * ux - x, py = ay + t * uy - y;
		if (px * px + py * py <= r2) return true;
		if ((ay > y) !== (by > y) && x < ax + (y - ay) / uy * ux) inside = !inside;
	}
	return inside;
}
