// 基図のタイルの仕上げ（2026-12-17・面 1 の後処理で試して Kenji OK → 焼き手に入れる）。焼き手（bake-healpix-osm.mjs --roads-thin）と後処理（post-base-roads.mjs）の両方がここを使う。
//   ①道：細い道（minor_road）・小道（path）は最も細かい段（fine）にだけ置く。各段を見せる最も細かい z の 1 px（刻み tol）で間引き、間引いた後 2 px（minLen）未満の切れ端を捨てる
//     （タイルの縁に触れる線は短くても残す＝隣のタイルへ続く）。
//   ②川の線（water の線）：同じタイルの water の面の中にある所を切り捨てる（湖を貫く川の中心線＝傾けると塗りの上に線が見えた・琵琶湖）。
// 地物の形＝{ type: "line"|"polygon"|"point", parts: [[[x, y], …], …], props }（面の輪は閉じ点なし）
import { hpxSimplify } from "../../src/healpixvt.ts";

export const THIN_KINDS = new Set(["minor_road", "path"]);
const lenOf = p => { let L = 0; for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]); return L; };

/** 面（輪の列）を、線を切るための索引にする：横の帯ごとに辺を入れる */
export function polyIndex(rings, ext) {
	const B = 128, lo = -ext, span = ext * 3, bands = Array.from({ length: B }, () => []);
	const band = y => Math.max(0, Math.min(B - 1, Math.floor((y - lo) / span * B)));
	const edges = [];
	for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
		const a = r[j], b = r[i]; if (a[1] === b[1] && a[0] === b[0]) continue;
		const id = edges.push([a[0], a[1], b[0], b[1]]) - 1;
		for (let k = band(Math.min(a[1], b[1])), K = band(Math.max(a[1], b[1])); k <= K; k++) bands[k].push(id);
	}
	const inside = (x, y) => {   // 偶奇（x の正の向きへの半直線）
		let w = false;
		for (const id of bands[band(y)]) { const [x1, y1, x2, y2] = edges[id]; if ((y1 > y) !== (y2 > y) && x < (x2 - x1) * (y - y1) / (y2 - y1) + x1) w = !w; }
		return w;
	};
	const cuts = (ax, ay, bx, by) => {   // 線分 a→b と辺の交わり（t の列）
		const ts = [], seen = new Set();
		for (let k = band(Math.min(ay, by)), K = band(Math.max(ay, by)); k <= K; k++) for (const id of bands[k]) {
			if (seen.has(id)) continue; seen.add(id);
			const [x1, y1, x2, y2] = edges[id], dx = bx - ax, dy = by - ay, ex = x2 - x1, ey = y2 - y1, den = dx * ey - dy * ex;
			if (!den) continue;
			const t = ((x1 - ax) * ey - (y1 - ay) * ex) / den, u = ((x1 - ax) * dy - (y1 - ay) * dx) / den;
			if (t > 0 && t < 1 && u >= 0 && u <= 1) ts.push(t);
		}
		return ts.sort((a, b) => a - b);
	};
	return { inside, cuts, n: edges.length };
}

/** 線（部分の列）から、面の中の所を切り捨てる */
export function clipOutside(parts, ix) {
	const out = [];
	for (const p of parts) {
		let cur = [];
		const flush = () => { if (cur.length >= 2) out.push(cur); cur = []; };
		for (let i = 1; i < p.length; i++) {
			const [ax, ay] = p[i - 1], [bx, by] = p[i], ts = [0, ...ix.cuts(ax, ay, bx, by), 1];
			for (let k = 1; k < ts.length; k++) {
				const t0 = ts[k - 1], t1 = ts[k], tm = (t0 + t1) / 2;
				const P = t => [Math.round(ax + (bx - ax) * t), Math.round(ay + (by - ay) * t)];
				if (ix.inside(ax + (bx - ax) * tm, ay + (by - ay) * tm)) { flush(); continue; }
				const s = P(t0), e = P(t1);
				const l = cur[cur.length - 1];
				if (!l || l[0] !== s[0] || l[1] !== s[1]) { flush(); cur.push(s); }
				if (e[0] !== s[0] || e[1] !== s[1]) cur.push(e);
			}
		}
		flush();
	}
	return out;
}

export const newPostStats = () => ({ tiles: 0, roadIn: 0, roadOut: 0, thinDropped: 0, shortDropped: 0, vIn: 0, vOut: 0, wlIn: 0, wlVIn: 0, wlVOut: 0, wlGone: 0 });

/**
 * 1 タイルの層（名前 → 地物の列）を仕上げる。返り＝同じ形の新しい列（地物のほかの持ち物は写す）。
 * @param {number} z 段
 * @param {Map<string, object[]>|Record<string, object[]>} layers
 * @param {{ ext: number, fine: number, tol?: number, minLen?: number, stats?: object }} o
 */
export function postBaseTile(z, layers, o) {
	const { ext, fine, tol = 6, minLen = 12, stats: st = newPostStats() } = o;
	const onEdge = p => p.some(q => q[0] <= 0 || q[1] <= 0 || q[0] >= ext || q[1] >= ext);
	const get = n => layers instanceof Map ? layers.get(n) : layers[n];
	const out = {};
	st.tiles++;
	for (const name of layers instanceof Map ? layers.keys() : Object.keys(layers)) {
		const list = get(name); if (!list?.length) continue;
		let ix = null;
		if (name === "water" && list.some(f => f.type === "line")) { const rings = list.filter(f => f.type === "polygon").flatMap(f => f.parts); if (rings.length) ix = polyIndex(rings, ext); }
		const feats = [];
		for (const f of list) {
			let parts = f.parts;
			if (name === "roads" && f.type === "line") {
				st.roadIn++; for (const p of parts) st.vIn += p.length;
				if (z < fine && THIN_KINDS.has(f.props?.kind)) { st.thinDropped++; continue; }
				const s = hpxSimplify({ type: "line", parts }, tol, 0, ext); parts = (s?.parts ?? []).filter(p => p.length >= 2 && (lenOf(p) >= minLen || onEdge(p)));
				if (!parts.length) { st.shortDropped++; continue; }
				st.roadOut++; for (const p of parts) st.vOut += p.length;
			} else if (name === "water" && f.type === "line" && ix) {
				st.wlIn++; for (const p of parts) st.wlVIn += p.length;
				parts = clipOutside(parts, ix).filter(p => lenOf(p) >= minLen || onEdge(p));
				if (!parts.length) { st.wlGone++; continue; }
				for (const p of parts) st.wlVOut += p.length;
			}
			feats.push(parts === f.parts ? f : { ...f, parts });
		}
		if (feats.length) out[name] = feats;
	}
	return out;
}
