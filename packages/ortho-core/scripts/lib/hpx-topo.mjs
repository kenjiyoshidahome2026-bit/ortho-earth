// 境目を共有したままの間引き（2026-12-10・Kenji「基図と緑・地名を 1 束・MLT・境目共有の間引き」・設計書「本焼き前に決める EqualTiles の DEM とベクターの形」）。
// 1 枚のタイルの面（landuse・water の面・earth）を、①同じ層・同じ属性の面を溶かし（polygon-clipping の union）
// ②全部の輪を「交わる点（隣り合う面が分かれる所）とタイルの縁の点」で弧に割り、同じ弧（向きは問わない）は 1 度だけ Douglas–Peucker で間引く
// ③弧をつなぎ直して輪に戻し、小さな島と穴（minArea 未満）を捨てる。隣り合う面は同じ弧を使う＝継ぎ目に隙間も重なりも出ない。
// 座標はタイルの刻み（整数・0〜extent）。多角形ごとに間引くと棘と隙間が出た（Mac mini の試し）。
import polygonClipping from "polygon-clipping";

const area2 = r => { let a = 0; for (let i = 0, n = r.length; i < n; i++) { const u = r[i], v = r[(i + 1) % n]; a += u[0] * v[1] - v[0] * u[1]; } return a; };   // 符号付き面積の 2 倍

/** 輪の列（外周と穴が混ざる・外周の向き＝最初の輪の向き）→ 多角形の列（[外周, 穴…]）。穴はそれを含む外周へ（先に来た外周の後ろの穴は直前の外周へ＝OSM の切り方の並び） */
function polysOf(parts, outerSign) {
	const out = [], holes = [];
	for (const r of parts) {
		if (r.length < 3) continue;
		if (Math.sign(area2(r)) === outerSign || !out.length) out.push([r]);
		else holes.push([r, out.length - 1]);
	}
	// 穴は、それを含む外周（含むものが幾つもあれば一番小さい外周）へ付ける。含む外周が無い時だけ直前の外周へ（2026-12-17 Kenji：粗い段のヒューロン湖でマニトゥーリン島が消えた。
	//   湖を溶かし合わせる前のタイルの切れでは、島の穴の直前に別の外周（同じ湖の切れ端）が来ることがあり、穴がその外周に付いて union で捨てられ、島が湖に塗りつぶされた）
	for (const [h, prev] of holes) {
		let best = -1, bestA = Infinity;
		for (let i = 0; i < out.length; i++) {
			const o = out[i][0], A = Math.abs(area2(o));
			if (A < bestA && ringHas(o, h)) { best = i; bestA = A; }
		}
		out[best >= 0 ? best : prev].push(h);
	}
	return out;
}
/** 輪 h が輪 o の中か（h の頂点の多数決＝o と頂点や辺を分け合う輪でも決まる） */
function ringHas(o, h) {
	let inn = 0, outn = 0;
	for (let k = 0, step = Math.max(1, Math.floor(h.length / 8)); k < h.length && inn + outn < 9; k += step) {
		const [x, y] = h[k]; let w = false, on = false;
		for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
			const xi = o[i][0], yi = o[i][1], xj = o[j][0], yj = o[j][1];
			if (xi === x && yi === y) { on = true; break; }
			if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) w = !w;
		}
		if (!on) { if (w) inn++; else outn++; }
	}
	return inn > outn;
}
const close = r => (r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r : [...r, r[0]]);

/** 同じ属性の地物を 1 つに溶かす。失敗（数値の行き詰まり）は溶かさずに返す */
function dissolve(feats, outerSign) {
	if (feats.length < 2) return feats;
	try {
		const geoms = feats.map(f => polysOf(f.parts, outerSign).map(p => p.map(close)));
		const u = polygonClipping.union(...geoms);
		const parts = [];
		for (const poly of u) poly.forEach((ring, j) => {
			const q = []; for (const p of ring) { const x = Math.round(p[0]), y = Math.round(p[1]), l = q[q.length - 1]; if (!l || l[0] !== x || l[1] !== y) q.push([x, y]); }
			while (q.length > 1 && q[0][0] === q[q.length - 1][0] && q[0][1] === q[q.length - 1][1]) q.pop();
			if (q.length < 3 || area2(q) === 0) return;
			// 向きは輪ごとに決める：union の多角形の最初の輪＝外周＝outerSign・残り＝穴＝逆（2026-12-12 広島：まとめて裏返す作りだと、外周が逆の向きで出た輪が穴に化け、陸が抜けた）
			if ((Math.sign(area2(q)) === outerSign) !== (j === 0)) q.reverse();
			parts.push(q);
		});
		return parts.length ? [{ ...feats[0], parts }] : [];
	} catch { return feats; }
}

/** DP（両端は動かさない）。p＝点の列・tol＝許し（刻み）。返り＝残す点の列 */
function dp(p, tol) {
	if (p.length <= 2) return p;
	const keep = new Uint8Array(p.length); keep[0] = keep[p.length - 1] = 1;
	const st = [[0, p.length - 1]];
	while (st.length) {
		const [i, j] = st.pop(); if (j - i < 2) continue;
		const dx = p[j][0] - p[i][0], dy = p[j][1] - p[i][1], L = Math.hypot(dx, dy); let m = -1, md = tol;
		for (let k = i + 1; k < j; k++) { const d = L ? Math.abs((p[k][0] - p[i][0]) * dy - (p[k][1] - p[i][1]) * dx) / L : Math.hypot(p[k][0] - p[i][0], p[k][1] - p[i][1]); if (d > md) { md = d; m = k; } }
		if (m >= 0) { keep[m] = 1; st.push([i, m], [m, j]); }
	}
	return p.filter((_, i) => keep[i]);
}

/**
 * layers＝{ 層の名前: [{ type, parts, props, key }…] }（同じタイル・面だけを渡す）。tol＝間引きの許し（刻み）・minArea＝捨てる輪の面積（刻み²）。
 * 溶かす・間引く・捨てるを済ませた地物を同じ形で返す（層の中の並びは保つ＝溶かした地物は、その属性の最初の地物の位置）。
 */
export function topoSimplify(layers, { tol, minArea, extent = 4096, dissolveKinds = true }) {
	const names = Object.keys(layers);
	// 外周の向き＝タイルの約束（y 下向きの整数で正の面積・decode.ts の polygons と同じ）で決め打ち。
	// 以前は「最初の地物の最初の輪」から推していたが、それが穴の切れ端だと向きが全部ひっくり返り、陸の大きな輪が穴に化けた（2026-12-12 広島の N6・世界で 1 枚）
	const outerSign = 1;
	// ① 溶かす
	const res = {};
	for (const L of names) {
		const by = new Map(), order = [];
		for (const f of layers[L]) { let g = by.get(f.key); if (!g) { by.set(f.key, g = []); order.push(f.key); } g.push(f); }
		res[L] = dissolveKinds ? order.flatMap(k => dissolve(by.get(k), outerSign)) : layers[L];
	}
	// ② 交わる点を探す：点ごとに、最初に見た両隣（順不同）と違う両隣の出現があれば交わる点。タイルの縁の点も止める
	const K = (x, y) => (x + 32768) * 65536 + (y + 32768);
	const seen = new Map(), junction = new Set();
	const onEdge = q => q[0] <= 0 || q[1] <= 0 || q[0] >= extent || q[1] >= extent;
	for (const L of names) for (const f of res[L]) for (const r of f.parts) {
		const n = r.length;
		for (let i = 0; i < n; i++) {
			const q = r[i], k = K(q[0], q[1]);
			if (onEdge(q)) { junction.add(k); continue; }
			const a = K(r[(i + n - 1) % n][0], r[(i + n - 1) % n][1]), b = K(r[(i + 1) % n][0], r[(i + 1) % n][1]), lo = Math.min(a, b), hi = Math.max(a, b);
			const s = seen.get(k);
			if (!s) seen.set(k, [lo, hi]); else if (s[0] !== lo || s[1] !== hi) junction.add(k);
		}
	}
	// ③ 弧に割って間引く（同じ弧は控えから）
	const arcs = new Map();
	const simpArc = seq => {   // seq＝点の列（両端は交わる点）。向きをそろえた鍵で控える
		const ks = seq.map(q => K(q[0], q[1])), fwd = ks[0] < ks[ks.length - 1] || (ks[0] === ks[ks.length - 1] && ks.length > 2 && ks[1] <= ks[ks.length - 2]);
		const key = (fwd ? ks : [...ks].reverse()).join(",");
		let s = arcs.get(key);
		if (!s) { s = dp(fwd ? seq : [...seq].reverse(), tol); arcs.set(key, s); }
		return fwd ? s : [...s].reverse();
	};
	let rings = 0, dropped = 0, ptsIn = 0, ptsOut = 0;
	for (const L of names) {
		const outF = [];
		for (const f of res[L]) {
			const parts = [];
			for (const r0 of f.parts) {
				const n = r0.length; ptsIn += n; rings++;
				let js = []; for (let i = 0; i < n; i++) if (junction.has(K(r0[i][0], r0[i][1]))) js.push(i);
				let ring;
				if (!js.length) {   // 交わりの無い輪：いちばん小さい鍵の点と、そこから最も遠い点で 2 つの弧に（どの地物から見ても同じ割り方）
					let s = 0; for (let i = 1; i < n; i++) if (K(r0[i][0], r0[i][1]) < K(r0[s][0], r0[s][1])) s = i;
					let far = s, fd = -1; for (let i = 0; i < n; i++) { const d = Math.hypot(r0[i][0] - r0[s][0], r0[i][1] - r0[s][1]); if (d > fd) { fd = d; far = i; } }
					js = [s, far].sort((a, b) => a - b); if (js[0] === js[1]) js = [js[0]];
				}
				ring = [];
				for (let j = 0; j < js.length; j++) {
					const a = js[j], b = js[(j + 1) % js.length], seq = [];
					for (let i = a; ; i = (i + 1) % n) { seq.push(r0[i]); if (i === b && seq.length > 1) break; if (seq.length > n + 1) break; }
					const s = simpArc(seq); for (let i = 0; i < s.length - 1; i++) ring.push(s[i]);
				}
				const a = Math.abs(area2(ring)) / 2;
				if (ring.length < 3 || a < minArea) { dropped++; continue; }
				if (Math.sign(area2(ring)) !== Math.sign(area2(r0))) ring.reverse();   // 間引きで向きが裏返った輪（ねじれ）を元の向きへ＝外周が穴に化けない（2026-12-12 広島）
				ptsOut += ring.length; parts.push(ring);
			}
			// 外周が消えた多角形の穴も消す（穴だけ残ると塗りが反転する）
			const keep = []; let outerAlive = false;
			for (const r of parts) { const outer = Math.sign(area2(r)) === outerSign; if (outer) outerAlive = true; if (outer || outerAlive) keep.push(r); }
			if (keep.length) outF.push({ ...f, parts: keep });
		}
		res[L] = outF;
	}
	return Object.assign(res, { __stats: { rings, dropped, ptsIn, ptsOut, arcs: arcs.size } });
}
