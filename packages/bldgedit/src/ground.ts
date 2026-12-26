// 地面＝標高の束（EqualTiles の DEM）から引いた海抜。建物の高さは「地面の海抜＋そこからの高さ」で揃える。
//   標高の読み口は差し込む（core の hpxdem でも、ほかの物でもよい）＝ここは通信をしない
import type { EditMesh } from "./mesh.ts";
import type { TileFrame } from "./frame.ts";
import { zRange } from "./mesh.ts";

/** 東・北 m の点の地面の海抜（m）。標高が無い所は NaN */
export type GroundAt = (e: number, n: number) => number;

/** タイルの中を n×n に割った格子で標高を読み、間は直線でつなぐ。どこにも標高が無ければ null */
export async function tileGround(frame: TileFrame, height: (lon: number, lat: number) => Promise<number>, n = 128): Promise<GroundAt | null> {
	const W = n + 1, h = new Float64Array(W * W), read = async (i: number, j: number): Promise<void> => { const [e, k] = frame.toLocal(i / n, j / n), [lon, lat] = frame.toLonLat(e, k); h[j * W + i] = await height(lon, lat); };
	await read(n >> 1, n >> 1);   // 真ん中を先に読む＝要るタイルが手元に来てから残りを引く
	const all: Promise<void>[] = []; for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) all.push(read(i, j)); await Promise.all(all);
	if (!h.some(Number.isFinite)) return null;
	return (e, k) => {
		const [x, y] = frame.toTile(e, k), u = Math.min(n, Math.max(0, x * n)), v = Math.min(n, Math.max(0, y * n)), i = Math.min(n - 1, Math.floor(u)), j = Math.min(n - 1, Math.floor(v)), a = u - i, b = v - j;
		let s = 0, w = 0; for (const [p, q, t] of [[i, j, (1 - a) * (1 - b)], [i + 1, j, a * (1 - b)], [i, j + 1, (1 - a) * b], [i + 1, j + 1, a * b]]) { const z = h[q * W + p]; if (Number.isFinite(z) && t > 0) { s += z * t; w += t; } }
		return w > 0 ? s / w : NaN;
	};
}

/** 建物の足元の地面の海抜＝一番低い頂点から 0.5 m までの頂点の下で、地面が一番低い所（斜面で下側が浮かない）。標高が無ければ null */
export function groundUnder(m: EditMesh, at: GroundAt): number | null {
	const lo = zRange(m)[0]; let g = Infinity; for (let i = 0; i < m.p.length; i += 3) if (m.p[i + 2] <= lo + 0.5) { const z = at(m.p[i], m.p[i + 1]); if (z < g) g = z; }
	return Number.isFinite(g) ? g : null;
}

/** 足元（一番低い頂点）が地面に着くように、形はそのままで海抜だけを動かす。shift＝動かした高さ（m） */
export function settle(m: EditMesh, at: GroundAt): { mesh: EditMesh; shift: number } | null {
	const g = groundUnder(m, at); if (g === null) return null; const ground = Math.round((g - zRange(m)[0]) * 100) / 100;
	return { mesh: { ...m, ground }, shift: ground - m.ground };
}

/** 足元が地面から浮く時だけ、壁の下端を地面の margin m 下まで延ばす。屋根の海抜は変えない（点群の実測を保つ）。down＝延ばした長さ（m・0＝そのまま）。標高が無ければ null */
export function sinkWalls(m: EditMesh, at: GroundAt, margin = 0.5): { mesh: EditMesh; down: number } | null {
	let g = groundUnder(m, at); if (g === null) return null; const lo = zRange(m)[0], foot = m.ground + lo, low = (v: number): boolean => m.p[3 * v + 2] <= lo + 0.5;
	for (let i = 0; i < m.t.length; i++) {   // 長い壁の途中で地面がへこむ所も見る（1 m ごと）
		const a = m.t[i], b = m.t[i % 3 === 2 ? i - 2 : i + 1]; if (!low(a) || !low(b)) continue;
		const x = m.p[3 * a], y = m.p[3 * a + 1], dx = m.p[3 * b] - x, dy = m.p[3 * b + 1] - y, n = Math.ceil(Math.hypot(dx, dy)); for (let k = 1; k < n; k++) { const z = at(x + dx * k / n, y + dy * k / n); if (z < g) g = z; }
	}
	if (foot <= g) return { mesh: m, down: 0 };
	const ground = Math.floor((g - margin) * 2) / 2, p = m.p.slice(); for (let i = 2; i < p.length; i += 3) p[i] = m.p[i] <= lo + 0.5 ? 0 : m.p[i] + m.ground - ground;
	return { mesh: { p, t: m.t.slice(), ground }, down: foot - ground };
}
