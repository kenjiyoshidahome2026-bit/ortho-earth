// 建物のメッシュを、形を 1 つも変えずに小さくする（2026-12-27 Kenji「形を変えずにサイズをさらに縮小できるか」「重複するデータがないように」）。書式（mlt-mesh）はそのまま＝読む側は変わらない。
//   1. 重なりを無くす：同じ位置の頂点・つぶれた三角形・同じ三角形・使われない頂点・まったく同じ棟
//   2. 三角形を帯のように続く順に並べる（stripOrder）。添字を差で書く（encodeMltMeshLayer の deltaIndex）と組にして効く＝東京の 319 升で 308 → 214 MB
// 試して採らなかった物：同じ平面をまとめて割り直す・棟を近い順や似た順に並べる＝ほとんど効かない／余分な頂点を丸める前に外す＝2% だけで、面が最大 2 mm 動く
import type { MltMesh } from "./mlt-mesh.ts";

export interface TidyStats { sameVerts: number; flatTris: number; sameTris: number; sameMeshes: number }

/** 1 棟の重なりを無くす。残る三角形が無ければ null */
export function weldTile(m: MltMesh, st: TidyStats): MltMesh | null {
	const key = new Map<string, number>(), keep: number[] = [], seen = new Set<string>(), t: number[] = [];
	const id = Array.from(m.z, (z, i) => { const k = `${m.xy[2 * i]},${m.xy[2 * i + 1]},${z}`, j = key.get(k); if (j !== undefined) { st.sameVerts++; return j; } key.set(k, i); return i; });
	for (let i = 0; i < m.tris.length; i += 3) {
		const a = id[m.tris[i]], b = id[m.tris[i + 1]], c = id[m.tris[i + 2]];
		const ux = m.xy[2 * b] - m.xy[2 * a], uy = m.xy[2 * b + 1] - m.xy[2 * a + 1], uz = m.z[b] - m.z[a], vx = m.xy[2 * c] - m.xy[2 * a], vy = m.xy[2 * c + 1] - m.xy[2 * a + 1], vz = m.z[c] - m.z[a];
		if (uy * vz === uz * vy && uz * vx === ux * vz && ux * vy === uy * vx) { st.flatTris++; continue; }   // 点か 1 本の線につぶれている
		const k = a < b && a < c ? `${a},${b},${c}` : b < c ? `${b},${c},${a}` : `${c},${a},${b}`; if (seen.has(k)) { st.sameTris++; continue; } seen.add(k); t.push(a, b, c);
	}
	if (!t.length) return null;
	const no = new Map<number, number>(); for (const v of t) if (!no.has(v)) { no.set(v, keep.length); keep.push(v); }
	return { xy: Int32Array.from(keep.flatMap(v => [m.xy[2 * v], m.xy[2 * v + 1]])), z: Int32Array.from(keep, v => m.z[v]), tris: Uint32Array.from(t, v => no.get(v)!) };
}

/** 三角形を帯のように隣どうし続く順に並べ、頂点を初めて使う順に番号を振り直す。三角形・頂点・巻きは変えない＝変わるのは順番と、3 頂点の回し始めだけ */
export function stripOrder(m: MltMesh): MltMesh {
	const t = m.tris, V = m.z.length, T = t.length / 3, edges = new Map<number, number[]>();
	const key = (a: number, b: number): number => a < b ? a * V + b : b * V + a, at = (i: number, k: number): number => t[3 * i + k % 3];
	for (let i = 0; i < T; i++) for (let k = 0; k < 3; k++) { const e = key(at(i, k), at(i, k + 1)), l = edges.get(e); if (l) l.push(i); else edges.set(e, [i]); }
	const used = new Uint8Array(T), no = new Int32Array(V).fill(-1), order: number[] = [], out: number[] = [], stack: number[] = [];
	/** まだ置いていない隣の数 */
	const free = (i: number): number => { let d = 0; for (let k = 0; k < 3; k++) for (const j of edges.get(key(at(i, k), at(i, k + 1)))!) if (j !== i && !used[j]) d++; return d; };
	let left = T, cur = 0;
	const put = (i: number, r: number): void => { used[i] = 1; left--; stack.push(i); for (let k = 0; k < 3; k++) { const v = at(i, r + k); if (no[v] < 0) { no[v] = order.length; order.push(v); } out.push(v); } };
	while (left) {
		// 帯の始まり：最近置いた三角形の隣で、残りの隣が一番少ない物。無ければ、先頭から 64 枚のうち同じ基準で
		let s = -1;
		while (stack.length && s < 0) {
			const i = stack[stack.length - 1]; let best = Infinity;
			for (let k = 0; k < 3; k++) for (const j of edges.get(key(at(i, k), at(i, k + 1)))!) if (!used[j]) { const d = free(j); if (d < best) { best = d; s = j; } }
			if (s < 0) stack.pop();
		}
		if (s < 0) { while (used[cur]) cur++; for (let j = cur, n = 0, best = Infinity; j < T && n < 64; j++) if (!used[j]) { n++; const d = free(j); if (d < best) { best = d; s = j; if (!d) break; } } }
		// 回し始め：番号の飛びが一番小さい向き。3 頂点とも新しい時は、続きのある辺が最後に来る向き
		let r = 0, bestJump = Infinity; const last = out.length ? no[out[out.length - 1]] : 0;
		for (let q = 0; q < 3; q++) {
			let jump = 0, prev = last, next = order.length;
			for (let k = 0; k < 3; k++) { const x = no[at(s, q + k)], y = x < 0 ? next++ : x; jump += Math.min(9, Math.abs(y - prev - 1)); prev = y; }
			if (jump < bestJump) { bestJump = jump; r = q; }
		}
		if ([0, 1, 2].every(k => no[at(s, k)] < 0)) for (let q = 0; q < 3; q++) if (edges.get(key(at(s, q + 1), at(s, q + 2)))!.some(j => !used[j] && j !== s)) { r = q; break; }
		put(s, r);
		// 帯を伸ばす：直前の三角形 (a, b, c) の辺 a–c → b–c → a–b の順に隣を探し、残りの 1 頂点が最後に来る向きで置く
		for (;;) {
			const n = out.length, a = out[n - 3], b = out[n - 2], c = out[n - 1]; let got = -1, turn = 0;
			for (const [p, q] of [[a, c], [b, c], [a, b]]) { got = edges.get(key(p, q))?.find(j => !used[j]) ?? -1; if (got >= 0) { turn = ([0, 1, 2].findIndex(k => at(got, k) !== p && at(got, k) !== q) + 1) % 3; break; } }
			if (got < 0) break; put(got, turn);
		}
	}
	for (let v = 0; v < V; v++) if (no[v] < 0) { no[v] = order.length; order.push(v); }   // 使わない頂点
	return { xy: Int32Array.from(order.flatMap(v => [m.xy[2 * v], m.xy[2 * v + 1]])), z: Int32Array.from(order, v => m.z[v]), tris: Uint32Array.from(out, v => no[v]) };
}

/** 層 1 つ分。棟の順は変えない。位置も形も ground もまったく同じ棟は、先の 1 つだけ残す（from＝残した棟の元の番号） */
export function tidyMeshes(ms: readonly MltMesh[], ground: ArrayLike<number>): { meshes: MltMesh[]; ground: number[]; from: number[]; stats: TidyStats } {
	const stats: TidyStats = { sameVerts: 0, flatTris: 0, sameTris: 0, sameMeshes: 0 }, seen = new Set<string>(), meshes: MltMesh[] = [], from: number[] = [];
	ms.forEach((q, i) => {
		const w = weldTile(q, stats) ?? q, k = `${ground[i]}|${w.xy.join()}|${w.z.join()}|${w.tris.join()}`;   // 全部つぶれた棟も数を変えないよう元のまま残す
		if (seen.has(k)) { stats.sameMeshes++; return; } seen.add(k); meshes.push(stripOrder(w)); from.push(i);
	});
	return { meshes, ground: from.map(i => ground[i]), from, stats };
}
