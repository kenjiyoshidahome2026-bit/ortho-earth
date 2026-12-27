// 建物のメッシュを、形を 1 つも変えずに小さくする（2026-12-27 Kenji「形を変えずにサイズをさらに縮小できるか」「重複するデータがないように」）。書式（mlt-mesh）はそのまま＝読む側は変わらない。
//   1. 重なりを無くす：同じ位置の頂点・つぶれた三角形・同じ三角形・使われない頂点
//   2. 同じ平面の三角形を 1 つの面に合わせ、まっすぐな辺の途中の頂点を外して割り直す。平面・直線は整数の格子で厳密に見る＝ずれは 0（近いだけの面は合わせない）
//   3. 並べ替え：頂点は縦の柱ごと（下・上・下・上…）に足形をひと回り、三角形は決まった順、棟は近い順＝隣との差が小さく、似た形の棟は同じ並びになって gzip がよく効く
import earcut from "earcut";
import type { MltMesh } from "./mlt-mesh.ts";

export interface TidyStats { verts: [number, number]; tris: [number, number]; sameTris: number; sameMeshes: number; mergedFaces: number; keptFaces: number }
export const tidyStats = (): TidyStats => ({ verts: [0, 0], tris: [0, 0], sameTris: 0, sameMeshes: 0, mergedFaces: 0, keptFaces: 0 });
type V3 = [number, number, number];

/** 頂点と三角形の重なりを無くす。残る物が無ければ null */
function weld(m: MltMesh, st: TidyStats): { p: V3[]; t: number[] } | null {
	const key = new Map<string, number>(), p: V3[] = [], t: number[] = [], seen = new Set<string>();
	const id = Array.from(m.z, (z, i) => { const k = `${m.xy[2 * i]},${m.xy[2 * i + 1]},${z}`; let j = key.get(k); if (j === undefined) { key.set(k, j = p.length); p.push([m.xy[2 * i], m.xy[2 * i + 1], z]); } return j; });
	for (let i = 0; i < m.tris.length; i += 3) {
		const a = id[m.tris[i]], b = id[m.tris[i + 1]], c = id[m.tris[i + 2]]; if (a === b || b === c || c === a) continue;
		const n = normal(p[a], p[b], p[c]); if (!n[0] && !n[1] && !n[2]) continue;   // 1 本の線につぶれた三角形
		const k = a < b && a < c ? `${a},${b},${c}` : b < c ? `${b},${c},${a}` : `${c},${a},${b}`; if (seen.has(k)) { st.sameTris++; continue; } seen.add(k); t.push(a, b, c);
	}
	return t.length ? { p, t } : null;
}
const normal = (a: V3, b: V3, c: V3): V3 => { const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]; return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; };
/** b が a と c を結ぶ線分の途中にちょうど載るか */
const ahead = (a: V3, b: V3, c: V3): boolean => (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) + (b[2] - a[2]) * (c[2] - b[2]) > 0;
const between = (a: V3, b: V3, c: V3): boolean => { const n = normal(a, b, c); return !n[0] && !n[1] && !n[2] && ahead(a, b, c); };

/** 点 q から線 a–c までの距離 */
const off = (a: V3, q: V3, c: V3): number => { const n = normal(a, q, c); return Math.hypot(...n) / (Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]) || 1); };
/** eps＝平面・直線から離れてよい距離（格子の値の単位）。0＝厳密。0 より大きい時は、面の全部の頂点と、外した頂点の全部を、できた平面・辺との距離で確かめる。
 *  同じ平面でつながった三角形を面にまとめ、割り直す。値が 2^53 を超える大きさ（1 棟が 60 km）は来ない前提で、倍精度のまま厳密 */
function mergeFlat(p: V3[], t: number[], st: TidyStats, eps = 0): { t: number[]; recut: (no: Map<number, number>) => number[] } {
	const T = t.length / 3, edge = new Map<number, number[]>(), P = p.length, N = Array.from({ length: T }, (_, i) => normal(p[t[3 * i]], p[t[3 * i + 1]], p[t[3 * i + 2]]));
	for (let i = 0; i < t.length; i++) { const k = t[i] * P + t[i % 3 === 2 ? i - 2 : i + 1], l = edge.get(k); if (l) l.push((i / 3) | 0); else edge.set(k, [(i / 3) | 0]); }
	const up = Array.from({ length: T }, (_, i) => i), root = (i: number): number => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
	for (const [k, l] of edge) {   // 辺を 2 枚だけで、逆向きに分け合う隣どうし
		const a = Math.floor(k / P), b = k % P, r = edge.get(b * P + a); if (a > b || l.length !== 1 || r?.length !== 1) continue;
		const i = l[0], j = r[0], n = N[i], q = N[j], c = t.slice(3 * j, 3 * j + 3).find(v => v !== a && v !== b)!, d = p[c], o = p[a];
		if (Math.abs(n[0] * (d[0] - o[0]) + n[1] * (d[1] - o[1]) + n[2] * (d[2] - o[2])) <= eps * Math.hypot(...n) && n[0] * q[0] + n[1] * q[1] + n[2] * q[2] > 0) up[root(i)] = root(j);
	}
	const faces = new Map<number, number[]>(); for (let i = 0; i < T; i++) { const r = root(i), l = faces.get(r); if (l) l.push(i); else faces.set(r, [i]); }
	interface Face { tris: number[]; loops: number[][] | null; n: V3 }
	const list: Face[] = [...faces.values()].map(tris => {
		const n = N[tris.reduce((a, b) => Math.hypot(...N[b]) > Math.hypot(...N[a]) ? b : a)]; if (tris.length < 2) return { tris, loops: null, n };
		if (eps) { const l = Math.hypot(...n), o = p[t[3 * tris[0]]]; if (tris.some(i => [0, 1, 2].some(k => { const q = p[t[3 * i + k]]; return Math.abs(n[0] * (q[0] - o[0]) + n[1] * (q[1] - o[1]) + n[2] * (q[2] - o[2])) > 2 * eps * l; }))) return { tris, loops: null, n }; }
		const own = new Set<number>(); for (const i of tris) for (let k = 0; k < 3; k++) own.add(t[3 * i + k] * P + t[3 * i + (k + 1) % 3]);
		const next = new Map<number, number>(); for (const k of own) { const a = Math.floor(k / P), b = k % P; if (own.has(b * P + a)) continue; if (next.has(a)) return { tris, loops: null, n }; next.set(a, b); }   // 1 点で触れる輪は触らない
		const loops: number[][] = []; while (next.size) { const s = next.keys().next().value!, l: number[] = []; for (let v = s; next.has(v);) { l.push(v); const w = next.get(v)!; next.delete(v); v = w; } loops.push(l); }
		return { tris, loops, n };
	});
	const need = new Uint8Array(P), mark = (f: Face): void => {
		if (!f.loops) { for (const i of f.tris) for (let k = 0; k < 3; k++) need[t[3 * i + k]] = 1; return; }
		for (const l of f.loops) l.forEach((v, i) => { const a = p[l[(i + l.length - 1) % l.length]], c = p[l[(i + 1) % l.length]]; if (eps ? !(off(a, p[v], c) <= eps && ahead(a, p[v], c)) : !between(a, p[v], c)) need[v] = 1; });
	};
	list.forEach(mark);
	const straight = (): void => {   // 少しずつ曲がる列（円柱の壁など）を 1 本の辺につぶさない：外す頂点が辺から離れていれば、一番離れた頂点を残す
		for (let again = eps > 0; again;) { again = false; for (const f of list) for (const l of f.loops ?? []) {
			const k = l.map((v, i) => need[v] ? i : -1).filter(i => i >= 0); if (k.length < 2) { if (k.length < l.length) { for (const v of l) if (!need[v]) { need[v] = 1; again = true; } } continue; }
			k.forEach((a, i) => { const b = k[(i + 1) % k.length], n = (b - a + l.length) % l.length; let far = eps, at = -1; for (let j = 1; j < n; j++) { const v = l[(a + j) % l.length], d = off(p[l[a]], p[v], p[l[b]]); if (d > far) { far = d; at = v; } } if (at >= 0) { need[at] = 1; again = true; } });
		} }
	};
	straight();
	const cut = (f: Face, no?: Map<number, number>): number[] | null => {
		const a = f.n.map(Math.abs), ax = a[2] >= a[0] && a[2] >= a[1] ? 2 : a[0] >= a[1] ? 0 : 1, u = (ax + 1) % 3, v = (ax + 2) % 3, s = Math.sign(f.n[ax]);   // 広く見える向きへ写す
		const loops = f.loops!.map(l => { const q = l.filter(i => need[i]); if (!no) return q; let k = 0; q.forEach((x, i) => { if (no.get(x)! < no.get(q[k])!) k = i; }); return [...q.slice(k), ...q.slice(0, k)]; }); if (loops.some(l => l.length < 3)) return null;
		const area = (l: number[]): number => { let r = 0; for (let i = 0; i < l.length; i++) { const q = p[l[i]], w = p[l[(i + 1) % l.length]]; r += q[u] * w[v] - w[u] * q[v]; } return r * s; };
		const outer = loops.filter(l => area(l) > 0), holes = loops.filter(l => area(l) < 0); if (outer.length !== 1 || outer.length + holes.length !== loops.length) return null;
		if (!holes.length) {   // 凸な面は、番号の一番小さい角からの扇＝同じ形の面はいつも同じ割り方
			const l = outer[0], fan: number[] = []; if (l.every((x, i) => normal(p[l[(i + l.length - 1) % l.length]], p[x], p[l[(i + 1) % l.length]])[ax] * s > 0)) { for (let i = 1; i + 1 < l.length; i++) fan.push(l[0], l[i], l[i + 1]); return fan; }
		}
		const ids = [...outer, ...holes].flat(), at: number[] = []; let c = 0; for (const l of [...outer, ...holes]) { if (c) at.push(c); c += l.length; }
		const [ox, oy] = [p[ids[0]][u], p[ids[0]][v]], got = earcut(ids.flatMap(i => [p[i][u] - ox, p[i][v] - oy]), at.length ? at : undefined, 2), out: number[] = []; let sum = 0;
		for (let i = 0; i < got.length; i += 3) { let [x, y, z] = [ids[got[i]], ids[got[i + 1]], ids[got[i + 2]]]; let w = normal(p[x], p[y], p[z])[ax] * s; if (!w) return null; if (w < 0) { [y, z] = [z, y]; w = -w; } sum += w; out.push(x, y, z); }
		const want = loops.reduce((r, l) => r + area(l), 0); return Math.abs(sum - want) <= (eps ? 1e-6 * want : 0) ? out : null;   // 広さがちょうど同じでなければ、元の割り方のまま
	};
	let done: (number[] | null)[] = [];
	for (let again = true; again;) {   // 割り直せない面が残す頂点は、隣の面も使う＝すき間を作らない
		again = false; done = list.map(f => f.loops ? cut(f) : null);
		list.forEach((f, i) => { if (f.loops && !done[i]) { f.loops = null; mark(f); again = true; } }); if (again) straight();
	}
	list.forEach((f, i) => { if (done[i]) st.mergedFaces++; else if (f.tris.length > 1) st.keptFaces++; });
	const all = (now: (f: Face, i: number) => number[] | null): number[] => list.flatMap((f, i) => now(f, i) ?? f.tris.flatMap(k => t.slice(3 * k, 3 * k + 3)));
	return { t: all((_, i) => done[i]), recut: no => all((f, i) => done[i] && (cut(f, no) ?? done[i])) };
}

/** 使う頂点を、縦の柱ごとに足形をひと回りする順に並べ、三角形も決まった順にする */
function order(p: V3[], t: number[], recut?: (no: Map<number, number>) => number[]): MltMesh {
	const col = new Map<string, number[]>(), of = new Map<number, string>(), near = new Map<string, Map<string, number>>();
	for (const v of new Set(t)) { const k = `${p[v][0]},${p[v][1]}`, l = col.get(k); of.set(v, k); if (l) l.push(v); else col.set(k, [v]); } for (const l of col.values()) l.sort((a, b) => p[a][2] - p[b][2]);
	const low = (k: string): number => p[col.get(k)![0]][2];
	for (let i = 0; i < t.length; i++) { const a = of.get(t[i])!, b = of.get(t[i % 3 === 2 ? i - 2 : i + 1])!; if (a === b) continue; for (const [x, y] of [[a, b], [b, a]]) { let m = near.get(x); if (!m) near.set(x, m = new Map()); m.set(y, (m.get(y) ?? 0) + 1); } }
	const base = Math.min(...[...col.keys()].map(low)), turn = new Map<string, string>();   // 壁の下の辺の向き（外向きの壁＝足形を左回り）
	for (let i = 0; i < t.length; i++) { const v = t[i], w = t[i % 3 === 2 ? i - 2 : i + 1], x = t[i % 3 === 0 ? i + 2 : i - 1], a = of.get(v)!, b = of.get(w)!, c = of.get(x)!; if (a !== b && (c === a || c === b) && p[v][2] === low(a) && p[w][2] === low(b) && p[x][2] > Math.min(p[v][2], p[w][2])) turn.set(a, b); }
	const keys = [...col.keys()], xy = (k: string): V3 => p[col.get(k)![0]], left = new Set(keys), out: number[] = []; let at: string | null = null;
	while (left.size) {
		let best: string | null = at === null ? null : turn.get(at) ?? null; if (best !== null && !left.has(best)) best = null;
		if (best === null) {   // 輪が閉じたら、床に近い柱のうち、いまの柱に近い物から
			let s: number[] | null = null; const o = at === null ? null : xy(at);
			for (const k of left) { const q = xy(k), linked = at !== null && near.get(at)?.has(k) ? 0 : 1, r = [low(k) === base ? 0 : 1, linked, o ? Math.abs(q[0] - o[0]) + Math.abs(q[1] - o[1]) : q[0] + q[1], q[0], q[1]]; if (!s || lex(r, s) < 0) { s = r; best = k; } }
		}
		at = best!; left.delete(at); out.push(...col.get(at)!);
	}
	const no = new Map(out.map((v, i) => [v, i])); if (recut) t = recut(no); const tri: V3[] = []; for (let i = 0; i < t.length; i += 3) { const a = no.get(t[i])!, b = no.get(t[i + 1])!, c = no.get(t[i + 2])!; tri.push(a < b && a < c ? [a, b, c] : b < c ? [b, c, a] : [c, a, b]); }
	tri.sort(lex); return { xy: Int32Array.from(out.flatMap(v => [p[v][0], p[v][1]])), z: Int32Array.from(out, v => p[v][2]), tris: Uint32Array.from(tri.flat()) };
}
const lex = (a: readonly number[], b: readonly number[]): number => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };

/** 1 棟。形の残らない物は null */
export function tidyMesh(m: MltMesh, st: TidyStats = tidyStats(), merge = true): MltMesh | null {
	const w = weld(m, st); st.verts[0] += m.z.length; st.tris[0] += m.tris.length / 3; if (!w) return null;
	let f = merge ? mergeFlat(w.p, w.t, st) : null; if (f && new Set(f.t).size === new Set(w.t).size) f = null;   // 頂点が減らない棟は、元の割り方のまま（割り直すと並びがばらけて、かえって縮まない）
	const r = order(w.p, f?.t ?? w.t, f?.recut); st.verts[1] += r.z.length; st.tris[1] += r.tris.length / 3; return r;
}
/** タイルの格子へ丸める前の形（m・p は x, y, z の並び）で、平らな面の余分な頂点を外す。元の形とのずれは tol（既定 2 mm）まで＝タイルの格子（約 10 cm・高さ 1 cm）より細かい。
 *  丸めた後では、壁の途中の頂点が格子の分だけ線から外れて「まっすぐ」と見分けられない */
export function simplifyFlat(q: { p: readonly number[]; t: readonly number[] }, tol = 0.002): { p: number[]; t: number[] } {
	const U = 1e-4, w = weld({ xy: Int32Array.from({ length: q.p.length / 3 * 2 }, (_, i) => Math.round(q.p[3 * (i >> 1) + (i & 1)] / U)), z: Int32Array.from({ length: q.p.length / 3 }, (_, i) => Math.round(q.p[3 * i + 2] / U)), tris: Uint32Array.from(q.t) }, tidyStats()); if (!w) return { p: [], t: [] };
	const t = mergeFlat(w.p, w.t, tidyStats(), tol / U).t, no = new Map<number, number>(), p: number[] = []; for (const v of t) if (!no.has(v)) { no.set(v, no.size); p.push(...w.p[v].map(c => c * U)); } return { p, t: t.map(v => no.get(v)!) };
}
/** ヒルベルト曲線の上の番号（16 段） */
function hilbert(x: number, y: number): number { let d = 0; for (let s = 32768; s > 0; s >>= 1) { const rx = x & s ? 1 : 0, ry = y & s ? 1 : 0; d += s * s * ((3 * rx) ^ ry); if (!ry) { if (rx) { x = 65535 - x; y = 65535 - y; } [x, y] = [y, x]; } } return d; }
/** 層 1 つ分。sort＝棟を近い順に並べ替える（番号が変わる＝from が元の番号。番号で棟を指す記録がある所では false）。group＝三角形の並びが同じ棟を続ける。まったく同じ棟（位置も形も ground も）は 1 つにする */
export function tidyMeshes(ms: readonly MltMesh[], ground: ArrayLike<number> | null = null, { merge = true, sort = true, group = true }: { merge?: boolean; sort?: boolean; group?: boolean } = {}): { meshes: MltMesh[]; ground: number[] | null; from: number[]; stats: TidyStats } {
	const stats = tidyStats(), seen = new Set<string>(), list: { m: MltMesh; i: number; h: number; k: string }[] = [], count = new Map<string, number>();
	ms.forEach((q, i) => {
		const m = tidyMesh(q, stats, merge); if (!m) return; const k = m.tris.join(), same = `${ground?.[i]}|${m.xy.join()}|${m.z.join()}|${k}`; if (seen.has(same)) { stats.sameMeshes++; return; } seen.add(same); count.set(k, (count.get(k) ?? 0) + 1);
		list.push({ m, i, k, h: hilbert(Math.min(65535, Math.max(0, m.xy[0] + 16384)), Math.min(65535, Math.max(0, m.xy[1] + 16384))) });
	});
	const g = (e: typeof list[number]): string => group && count.get(e.k)! > 7 ? e.k : "";
	if (sort) list.sort((a, b) => { const x = g(a), y = g(b); return x === y ? a.h - b.h || a.i - b.i : count.get(y)! * +!!y - count.get(x)! * +!!x || a.m.tris.length - b.m.tris.length || (x < y ? -1 : 1); });
	return { meshes: list.map(e => e.m), ground: ground ? list.map(e => ground[e.i]) : null, from: list.map(e => e.i), stats };
}
