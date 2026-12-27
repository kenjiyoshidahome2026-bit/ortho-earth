// 地面＝標高の束（EqualTiles の DEM）から引いた海抜。建物の高さは「地面の海抜＋そこからの高さ」で揃える。
//   標高の読み口は差し込む（core の hpxdem でも、ほかの物でもよい）＝ここは通信をしない
import type { EditMesh } from "./mesh.ts";
import type { TileFrame } from "./frame.ts";
import { zRange } from "./mesh.ts";

/** 東・北 m の点の地面の海抜（m）。標高が無い所は NaN */
export type GroundAt = (e: number, n: number) => number;

/** タイルの中を n×n に割った格子で標高を読み、間は直線でつなぐ。pad＝升の外側も読む目の数（縁をまたぐ棟のため。その先は縁の値）。どこにも標高が無ければ null */
export async function tileGround(frame: TileFrame, height: (lon: number, lat: number) => Promise<number>, n = 128, pad = 0): Promise<GroundAt | null> {
	const W = n + 1 + 2 * pad, h = new Float64Array(W * W), read = async (i: number, j: number): Promise<void> => { const [e, k] = frame.toLocal((i - pad) / n, (j - pad) / n), [lon, lat] = frame.toLonLat(e, k); h[j * W + i] = await height(lon, lat); };
	await read(W >> 1, W >> 1);   // 真ん中を先に読む＝要るタイルが手元に来てから残りを引く
	const all: Promise<void>[] = []; for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) all.push(read(i, j)); await Promise.all(all);
	if (!h.some(Number.isFinite)) return null;
	return (e, k) => {
		const [x, y] = frame.toTile(e, k), u = Math.min(W - 1, Math.max(0, x * n + pad)), v = Math.min(W - 1, Math.max(0, y * n + pad)), i = Math.min(W - 2, Math.floor(u)), j = Math.min(W - 2, Math.floor(v)), a = u - i, b = v - j;
		let s = 0, w = 0; for (const [p, q, t] of [[i, j, (1 - a) * (1 - b)], [i + 1, j, a * (1 - b)], [i, j + 1, (1 - a) * b], [i + 1, j + 1, a * b]]) { const z = h[q * W + p]; if (Number.isFinite(z) && t > 0) { s += z * t; w += t; } }
		return w > 0 ? s / w : NaN;
	};
}

/** 建物の足元の地面の海抜＝一番低い頂点から 0.5 m までの頂点と、その間の壁の下（1 m ごと）で、地面が一番低い所（斜面やへこみで浮かない）。標高が無ければ null */
export function groundUnder(m: EditMesh, at: GroundAt): number | null {
	const { p, t } = m, lo = zRange(m)[0], low = (v: number): boolean => p[3 * v + 2] <= lo + 0.5; let g = Infinity; const see = (x: number, y: number): void => { const z = at(x, y); if (z < g) g = z; };
	for (let v = 0; v < p.length / 3; v++) if (low(v)) see(p[3 * v], p[3 * v + 1]);
	for (let i = 0; i < t.length; i++) {
		const a = t[i], b = t[i % 3 === 2 ? i - 2 : i + 1]; if (!low(a) || !low(b)) continue;
		const x = p[3 * a], y = p[3 * a + 1], dx = p[3 * b] - x, dy = p[3 * b + 1] - y, n = Math.ceil(Math.hypot(dx, dy)); for (let k = 1; k < n; k++) see(x + dx * k / n, y + dy * k / n);
	}
	return Number.isFinite(g) ? g : null;
}

/** 足元（一番低い頂点）が地面に着くように、形はそのままで海抜だけを動かす。shift＝動かした高さ（m） */
export function settle(m: EditMesh, at: GroundAt): { mesh: EditMesh; shift: number } | null {
	const g = groundUnder(m, at); if (g === null) return null; const ground = Math.round((g - zRange(m)[0]) * 100) / 100;
	return { mesh: { ...m, ground }, shift: ground - m.ground };
}

/** 点群（stride 個ずつの並び・頭の 3 つが東・北・標高）を地面に合わせる高さの差（m）＝25 m の升ごとの一番低い点と地面の差の、真ん中の値。比べられる升が 8 つ未満なら 0 */
export function cloudShift(a: ArrayLike<number>, stride: number, at: GroundAt): number {
	const low = new Map<string, number>(); for (let i = 0; i < a.length; i += stride) { const k = `${Math.floor(a[i] / 25)},${Math.floor(a[i + 1] / 25)}`, j = low.get(k); if (j === undefined || a[i + 2] < a[j + 2]) low.set(k, i); }
	const d: number[] = []; for (const i of low.values()) { const g = at(a[i], a[i + 1]); if (Number.isFinite(g)) d.push(g - a[i + 2]); }
	return d.length < 8 ? 0 : Math.round(d.sort((p, q) => p - q)[d.length >> 1] * 100) / 100;
}
