// 鉄塔と径間の 3D の属性（2026-12-25・設計「鉄塔と高圧線の 3D：全国に出す作り」・bake-healpix-osm.mjs の --power-opl）。
// 元＝OSM の power=line の way と power=tower の節点（osmium cat -f opl）。決め方（設計の「焼き方の決め方」1〜9）：
//   1 つながり＝way の節点の並びのまま隣の鉄塔どうしを 1 径間（地理院の線に寄せて並べ直さない）
//   2 径間の上限＝SPAN_MAX_M（1.2 km）を超えたら張らない
//   3 高さ＝OSM の height（5〜250 m）・無ければ電圧から（500 kV 80・275 kV 60・154 kV 45・それ以下 30 m）
//   4 電圧＝way の値・無ければ 30 m 以内の地理院の線（--mixed の power=line・survey demo/ の属性）から
//   5 電線の本数＝cables・無ければ circuits×3・それも無ければ電圧から（154 kV 以上は 6 本）
//   6 腕の向き＝前後の鉄塔の方向の二等分に直角（分岐の鉄塔は電圧の一番高い way）
//   7 張らない鉄塔＝廃線（name・note に「廃線」・disused 等）と、どの way にも属さない鉄塔は立てるが wire＝0
//     撤去の印（demolished:power・removed:power・razed:power）がある way は線も、その線だけの鉄塔も出さない（Kenji 2026-12-29「描かない」だけ＝元のデータは残る）
//   8 地面＝鉄塔の足元の標高（height(lon, lat) を渡された時・建物の ground と同じ）
//   9 2D の線の印＝地理院の線のうち 3D の径間から AIR_M（40 m）以内を通る部分に air＝1（描く側が z15 以上で消す）
//  10 折れ曲がりの鉄塔＝線が曲がる所には必ず支えがある（Kenji 2026-12-26「線が折れ曲がっているところに鉄塔が無い場合、鉄塔を挿入しましょう」）：
//     a) OSM の way の、鉄塔と鉄塔の間の鉄塔でない節点が、前後を結ぶ直線から BEND_M より離れる所に足す（鉄塔だけを結ぶと角を切る）。ほかの way と分け合う端の節点にも足す（つながりが切れない）
//     b) 3D の径間が沿わない地理院の線の区間（GSI_RUN_M 以上）のうち、両端が在る鉄塔につながる物（知られた架空線の途切れ）は、折れ点に鉄塔を足して張る。
//        片端でもつながらない区間は張らない＝航空写真で折れ点 15 か所を見て鉄塔は 1 基も無く、地中線・電柱の線・撤去済みが混ざる（gsiOnlyKm に数える・--power-gsi-only で張る）。同じ向きの径間が TWIN_M 以内に沿う区間は同じ線のずれ＝足さない（二重にしない）
//  11 電線が地面より低くなる径間＝途中の鉄塔が抜けている（Kenji 2026-12-26）：普通のたるみ（WIRE_SAG）で一番低くなる所（尾根の上・平地なら中ほど）に鉄塔を足し、
//     近く（GSI_SNAP_M・径間の 1/4 以内）に同じ向きの地理院の線があれば、線の上へ垂直に寄せる。どの径間も地面より上になるまで繰り返す。海（標高 0 以下）と、足すと径間が SPLIT_MIN_M より短くなる所には足さない
//  12 残りの仕上げ＝径間の途中の標高を見て、一番下の電線が地面から CLEAR_M 以上になるまでたるみを減らし（径間の s・千分率）、
//     ぴんと張っても足りなければ両端の鉄塔を高くする（OSM の height がある鉄塔はそのまま・LIFT_MAX_M まで）
// 返り＝GeoJSONSeq の行（鉄塔の点・径間の線・印を付けて切り分けた地理院の線）。--mixed の鉄塔と線はこれに置き換える
import fs from "node:fs";
import { SPAN_MAX_M, TOWER_H_STEP, WIRE_SAG, wirePoints, towerTypeOf, towerHeightOf } from "../../src/towershape.ts";

export const AZ_STEP = Math.PI / 64;
export const AIR_M = 40, KV_NEAR_M = 30, AIR_PIECE_M = 20;
/** 柱（pole）の高さ・この電圧（kV）以上の線の柱は電圧から高さを決める（そこだけ電線が大きく下がらない）・折れ曲がりと見る直線からの離れ・足す鉄塔と在る鉄塔の間の最小・地理院の線だけで張る区間の最小・同じ線のずれと見る離れ・区間の端からつなぐ鉄塔の最大（m） */
export const POLE_H = 15, POLE_KV = 100, BEND_M = 5, NEW_GAP_M = 60, GSI_RUN_M = 100, TWIN_M = 120, JOIN_M = 400;
const R = Math.PI / 180, KY = 110950, kx = y => 111320 * Math.cos(y * R);
const dec = s => s.replace(/%([0-9a-f]+)%/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
const tagsOf = s => Object.fromEntries(s.split(",").filter(Boolean).map(kv => { const i = kv.indexOf("="); return [kv.slice(0, i), dec(kv.slice(i + 1))]; }));
/** 電圧（V の ; 区切り）→ 一番高い kV（0＝不明） */
export const kvOf = v => Math.max(0, ...String(v ?? "").split(/[;,]/).map(x => parseFloat(x)).filter(Number.isFinite)) / 1000;
export const cablesOf = (t, kv) => { const c = parseInt(String(t.cables ?? "").split(/[;,]/)[0], 10); if (c > 0) return c; const k = parseInt(String(t.circuits ?? "").split(/[;,]/)[0], 10); if (k > 0) return k * 3; return kv >= 154 ? 6 : 3; };
export const isDisused = t => /廃線|廃止/.test(`${t.name ?? ""} ${t.note ?? ""} ${t.description ?? ""}`) || !!(t.disused || t["disused:power"] || t.abandoned || t["abandoned:power"]) || t.line === "disused";
/** 撤去済みの印（power=line が残っていても、もう無い） */
export const isGone = t => ["demolished", "removed", "razed"].some(k => t[`${k}:power`] && t[`${k}:power`] !== "no");

/** 線分の格子（cell 度）：線分 [x0,y0,x1,y1,…] を外接矩形の升へ */
function grid(cell) {
	const m = new Map(), key = (i, j) => i * 1e6 + j;
	return {
		add(a, b, v) { for (let i = Math.floor(Math.min(a[0], b[0]) / cell); i <= Math.floor(Math.max(a[0], b[0]) / cell); i++) for (let j = Math.floor(Math.min(a[1], b[1]) / cell); j <= Math.floor(Math.max(a[1], b[1]) / cell); j++) { const k = key(i, j); (m.get(k) ?? m.set(k, []).get(k)).push([a, b, v]); } },
		near(p, f) { const i = Math.floor(p[0] / cell), j = Math.floor(p[1] / cell); for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const s of m.get(key(i + di, j + dj)) ?? []) f(s); },
	};
}
/** 点 p と線分 ab の距離（m・p のまわりの平面） */
function segDist(p, a, b) {
	const k = kx(p[1]), ax = (a[0] - p[0]) * k, ay = (a[1] - p[1]) * KY, bx = (b[0] - p[0]) * k, by = (b[1] - p[1]) * KY, dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
	const t = l2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
	return Math.hypot(ax + dx * t, ay + dy * t);
}
/** 電線の地面からの離れ・これより張らないたるみ（割合）・鉄塔を高くする上限（m）・径間の途中で標高を見る数 */
export const CLEAR_M = 8, SAG_MIN = 0.005, LIFT_MAX_M = 40, CLEAR_N = 9;
/** 抜けた鉄塔を足す時の、片側の径間の最小・標高を見る間隔・地理院の線へ寄せる最大の離れ（m） */
export const SPLIT_MIN_M = 80, SPLIT_STEP_M = 50, GSI_SNAP_M = 100;
/** 一番下の電線を吊る高さ（鉄塔の高さに対する割合） */
const LOW = t => Math.min(...wirePoints(t, 6).map(p => p[1]));
/** 径間の途中の標高 g（t＝k/(n+1)）に対し、離れ CLEAR_M を保てるたるみ（割合・上限 WIRE_SAG）と、SAG_MIN でも足りない高さ（m・足りれば 0）。za・zb＝両端の一番下の電線の標高・L＝径間 m */
export function clearSpan(za, zb, L, g) {
	let sag = WIRE_SAG, lack = 0;
	g.forEach((v, i) => {
		if (!Number.isFinite(v)) return;
		const t = (i + 1) / (g.length + 1), q = 4 * t * (1 - t) * L, room = za + (zb - za) * t - v - CLEAR_M;
		sag = Math.min(sag, room / q); lack = Math.max(lack, SAG_MIN * q - room);
	});
	return { sag: Math.max(SAG_MIN, sag), lack };
}
/** 折れ線 P から、直線のずれが tol（m）を超える点だけを残した番号の列（両端は必ず残る・Douglas-Peucker） */
export function bendsOf(P, tol) {
	const keep = new Set([0, P.length - 1]), st = [[0, P.length - 1]];
	while (st.length) {
		const [a, b] = st.pop(); let bi = -1, bd = tol;
		for (let i = a + 1; i < b; i++) { const d = segDist(P[i], P[a], P[b]); if (d > bd) { bd = d; bi = i; } }
		if (bi > 0) { keep.add(bi); st.push([a, bi], [bi, b]); }
	}
	return [...keep].sort((x, y) => x - y);
}
/** 線分 ab と cd の向きの差（度・0〜90） */
function angDiff(a, b, c, d) {
	const k = kx(a[1]), t = (p, q) => Math.atan2((q[1] - p[1]) * KY, (q[0] - p[0]) * k) / R, x = Math.abs(t(a, b) - t(c, d)) % 180;
	return Math.min(x, 180 - x);
}
const dist = (a, b) => Math.hypot((b[0] - a[0]) * kx((a[1] + b[1]) / 2), (b[1] - a[1]) * KY);

/** opl＝OSM の power の OPL のファイル・gsiLines＝地理院の線の地物（GeoJSON・properties にタグ）の列・height＝(lon, lat) → 標高 m（無ければ gnd なし）・box＝[w,s,e,n]（この中の鉄塔と径間だけ・省けば全部） */
export async function power3d({ opl, gsiLines = [], gsiOnly = false, height = null, groundStep = 1, box = null }) {
	const nodes = new Map(), ways = [];
	for (const ln of fs.readFileSync(opl, "utf8").split("\n")) {
		if (ln[0] === "n") { const m = /^n(\d+) .* T(\S*) x(\S+) y(\S+)/.exec(ln); if (m) nodes.set(m[1], { id: m[1], p: [+m[3], +m[4]], t: tagsOf(m[2]) }); }
		else if (ln[0] === "w") { const m = /^w(\d+) .* T(\S*) N(\S*)/.exec(ln); if (!m) continue; const t = tagsOf(m[2]); if (t.power === "line") ways.push({ id: m[1], t, n: m[3].split(",").map(x => x.slice(1)) }); }
	}
	const inBox = p => !box || (p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]);
	// 地理院の線（電圧を借りる・2D の印を付ける）
	const gl = grid(0.005);
	for (const f of gsiLines) for (const part of f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates) for (let i = 1; i < part.length; i++) gl.add(part[i - 1], part[i], f.properties);
	const kvNear = p => { let best = KV_NEAR_M, kv = 0; gl.near(p, ([a, b, pr]) => { const d = segDist(p, a, b), v = kvOf(pr.voltage); if (v > 0 && d < best) { best = d; kv = v; } }); return kv; };
	// way ごとの電圧・本数・廃線
	const st = { ways: ways.length, towers: 0, spans: 0, tooLong: 0, disused: 0, lonely: 0, kvBorrowed: 0, junction: 0, gnd: 0, airParts: 0, bendOsm: 0, pole: 0, bendGsi: 0, gsiWays: 0, gsiKm: 0, gsiOnlyKm: 0, twinKm: 0, gsiTooLong: 0, missing: 0, missingGsi: 0, sagCut: 0, lifted: 0, stillLow: 0, gone: [], goneTowers: 0 };
	// 足す鉄塔（在る鉄塔・足した鉄塔の NEW_GAP_M 以内には足さず、その鉄塔を使う）
	const tg = grid(0.005), addT = q => { tg.add(q.p, q.p, q); return q; };
	for (const q of nodes.values()) if (q.t.power === "tower") addT(q);
	const nearT = (p, max) => { let best = null, bd = max; tg.near(p, ([, , q]) => { const d = dist(p, q.p); if (d <= bd) { bd = d; best = q; } }); return best; };
	const newT = (id, p) => { const q = { id, p, t: { power: "tower" }, why: "gsi" }; nodes.set(id, q); return addT(q); };
	// 折れ点に足すのは鉄塔と鉄塔の間だけ・つなぎ目に足すのは鉄塔を持つ way どうしだけ：変電所の構内の引き回し（line＝bay・busbar や鉄塔の無い way・最後の鉄塔から先）の折れ点に足すと、構内に鉄塔の林が立つ（2026-12-26）
	const real = w => !/^(bay|busbar)$/.test(w.t.line ?? "") && w.n.some(id => nodes0.has(id)), nodes0 = new Set([...nodes.values()].filter(q => q.t.power === "tower").map(q => q.id));
	const use = new Map(); for (const w of ways) if (real(w)) for (const id of new Set(w.n)) use.set(id, (use.get(id) ?? 0) + 1);
	for (const w of ways) {
		const ns = w.n.map(id => nodes.get(id)).filter(Boolean), T0 = q => q.t.power === "tower", put = q => {
			if (T0(q)) return q;
			const near = nearT(q.p, NEW_GAP_M); if (near) return near;
			q.t = { ...q.t, power: "tower" }; q.why = "bend"; st.bendOsm++; return addT(q);
		};
		const pole = q => { q.t = { ...q.t, power: "tower", ...((kvOf(w.t.voltage) || kvNear(q.p)) >= POLE_KV ? {} : { height: q.t.height ?? String(POLE_H) }) }; q.why = "pole"; st.pole++; return addT(q); };   // 鉄塔と鉄塔の間の柱（OSM の pole）＝低い支えとしてそのまま使う（飛ばすと電線が実際の線から外れる）
		const cut = ns.flatMap((q, i) => T0(q) || i === 0 || i === ns.length - 1 ? [i] : []), ts = [];
		for (let c = 0; c < cut.length; c++) {
			const q = ns[cut[c]]; if (T0(q) || (real(w) && use.get(q.id) > 1)) ts.push(put(q));   // 端が鉄塔でなく、ほかの way と分け合う節点＝つなぎ目
			if (c + 1 < cut.length) { const seg = ns.slice(cut[c], cut[c + 1] + 1); const bends = new Set(bendsOf(seg.map(x => x.p), BEND_M)), both = nodes0.has(seg[0].id) && nodes0.has(seg[seg.length - 1].id) && real(w); for (let i = 1; i < seg.length - 1; i++) { if (both && seg[i].t.power === "pole") ts.push(pole(seg[i])); else if (both && bends.has(i)) ts.push(put(seg[i])); } }
		}
		w.ts = ts.filter((q, i) => q !== ts[i - 1]);
		w.kv = kvOf(w.t.voltage);
		if (!w.kv && w.ts.length >= 2) { const a = w.ts[0].p, b = w.ts[Math.min(1, w.ts.length - 1)].p; w.kv = kvNear([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]); if (w.kv) st.kvBorrowed++; }
		w.cables = cablesOf(w.t, w.kv); w.gone = isGone(w.t); w.off = w.gone || isDisused(w.t); if (w.gone) st.gone.push(w.id);
	}
	const pairKey = (a, b) => a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`, skip = new Set();   // skip＝張らない組（地理院の線の折れ点を通る方で張った長い組）
	// 地理院の線だけがある区間（10 の b）：径間から AIR_M より離れた続き → 折れ点に鉄塔
	{
		const sp = grid(0.01);
		for (const w of ways) for (let i = 1; i < w.ts.length; i++) if (dist(w.ts[i - 1].p, w.ts[i].p) <= SPAN_MAX_M) sp.add(w.ts[i - 1].p, w.ts[i].p, 1);
		let seq = 0;
		for (const f of gsiLines) {
			if (f.properties?.power !== "line") continue;
			for (const part of f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates) {
				const runs = []; let cur = null, cut = false;   // cut＝径間が沿う所で切れた端（近い鉄塔へつなぐ）・線そのものの端は NEW_GAP_M だけ
				const end = () => { if (cur?.tail) cur.p.push(cur.tail); if (cur && cur.len >= GSI_RUN_M) runs.push(cur); cur = null; };
				for (let i = 1; i < part.length; i++) {
					const a = part[i - 1], b = part[i], L = dist(a, b), k = Math.max(1, Math.ceil(L / AIR_PIECE_M)), at = t => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
					for (let s = 0; s < k; s++) {
						const m = at((s + 0.5) / k); let hit = false, twin = false;
						sp.near(m, ([c, d]) => { if (hit) return; const x = segDist(m, c, d); if (x <= AIR_M) hit = true; else if (x <= TWIN_M && angDiff(a, b, c, d) <= 20) twin = true; });
						if (hit) { if (cur) cur.cutB = true; end(); cut = true; continue; }
						cur ??= { p: [at(s / k)], len: 0, twin: 0, cutA: cut }; cut = false;
						cur.len += L / k; if (twin) cur.twin += L / k;
						if (s === k - 1) { cur.p.push(b); cur.tail = null; } else cur.tail = at((s + 1) / k);
					}
				}
				end();
				for (const r of runs) {
					const tied = (cut, q) => { if (cut) return true; const t = nearT(q, NEW_GAP_M); return !!t && t.why !== "gsi"; };
					if (!gsiOnly && !(tied(r.cutA, r.p[0]) && tied(r.cutB, r.p[r.p.length - 1]))) { st.gsiOnlyKm += r.len / 1000; continue; }
					if (r.twin > r.len / 2) { st.twinKm += r.len / 1000; continue; }
					const P = bendsOf(r.p, BEND_M).map(i => r.p[i]), last = P.length - 1;
					const ts = P.map((p, i) => nearT(p, (i === 0 && r.cutA) || (i === last && r.cutB) ? JOIN_M : NEW_GAP_M) ?? (st.bendGsi++, newT(`g${seq++}`, p))).filter((q, i, A) => q !== A[i - 1]);
					if (ts.length < 2) continue;
					for (let i = 1; i < ts.length; i++) if (dist(ts[i - 1].p, ts[i].p) > SPAN_MAX_M) st.gsiTooLong++;
					ways.push({ id: `g${seq++}`, t: f.properties, n: [], ts, gsi: true }); st.gsiWays++; st.gsiKm += r.len / 1000;
				}
			}
		}
		// 上限を超えて離れた OSM の組の両端が、どちらも地理院の線の側でつながった＝そちらで張る（直線でもう 1 本張らない）
		const gT = new Set(ways.filter(w => w.gsi).flatMap(w => w.ts.map(q => q.id)));
		for (const w of ways) if (!w.gsi) for (let i = 1; i < w.ts.length; i++) { const a = w.ts[i - 1], b = w.ts[i]; if (gT.has(a.id) && gT.has(b.id) && dist(a.p, b.p) > SPAN_MAX_M) skip.add(pairKey(a, b)); }
		for (const w of ways) if (w.gsi) { w.kv = kvOf(w.t.voltage); w.cables = cablesOf(w.t, w.kv); w.off = isDisused(w.t); }
		st.gsiKm = Math.round(st.gsiKm); st.twinKm = Math.round(st.twinKm); st.gsiOnlyKm = Math.round(st.gsiOnlyKm);
	}
	if (height) {   // 11：電線が地面より低くなる所に、抜けた鉄塔を足す（同じ鉄塔の組は 1 回だけ考え、ほかの way でも同じ列を使う）
		// 足す所は一番低くなる点を地理院の線へ垂直に寄せる：航空写真に写っていた抜けた鉄塔 11 基は、線から中央値 6 m・一番低くなる点から 17 m・線の折れ点からは約 60 m だった（2026-12-26）
		const snap = (p, a, b, L) => {
			let best = p, bd = Math.min(GSI_SNAP_M, L / 4);
			gl.near(p, ([c, d]) => {
				if (angDiff(a, b, c, d) > 30) return;
				const k = kx(p[1]), ux = (d[0] - c[0]) * k, uy = (d[1] - c[1]) * KY, l2 = ux * ux + uy * uy; if (!(l2 > 0)) return;
				const t = Math.max(0, Math.min(1, ((p[0] - c[0]) * k * ux + (p[1] - c[1]) * KY * uy) / l2)), q = [c[0] + (d[0] - c[0]) * t, c[1] + (d[1] - c[1]) * t], x = dist(p, q);
				if (x < bd && dist(q, a) >= SPLIT_MIN_M * 0.8 && dist(q, b) >= SPLIT_MIN_M * 0.8) { bd = x; best = q; }
			});
			if (best !== p) st.missingGsi++; return best;
		};
		const cache = new Map(), gs = new Map(); let seq = 0, done = 0;
		const gAt = q => { let g = gs.get(q.id); if (!g) gs.set(q.id, g = height(q.p[0], q.p[1])); return g; };
		const hOf = (q, kv) => { const h = parseFloat(String(q.t.height ?? "")); return h > 5 && h < 250 ? h : towerHeightOf(kv); };
		const split = async (a, b, w, depth) => {
			const L = dist(a.p, b.p); if (L < SPLIT_MIN_M * 2 || depth > 7) return [];
			const n = Math.ceil(L / SPLIT_STEP_M) - 1, at = t => [a.p[0] + (b.p[0] - a.p[0]) * t, a.p[1] + (b.p[1] - a.p[1]) * t], low = LOW(towerTypeOf(w.kv, w.cables));
			const [ga, gz, ...g] = await Promise.all([gAt(a), gAt(b), ...Array.from({ length: n }, (_, k) => { const p = at((k + 1) / (n + 1)); return height(p[0], p[1]); })]);
			if (!Number.isFinite(ga) || !Number.isFinite(gz)) return [];
			const za = ga + hOf(a, w.kv) * low, zb = gz + hOf(b, w.kv) * low; let under = false, bi = -1, bd = Infinity;
			g.forEach((v, k) => {
				if (!Number.isFinite(v)) return;
				const t = (k + 1) / (n + 1), d = za + (zb - za) * t - 4 * WIRE_SAG * L * t * (1 - t) - v; if (d < 0) under = true;
				if (v > 0 && Math.min(t, 1 - t) * L >= SPLIT_MIN_M && d < bd) { bd = d; bi = k; }
			});
			if (!under || bi < 0) return [];
			const q = { id: `m${seq++}`, p: snap(at((bi + 1) / (n + 1)), a.p, b.p, L), t: { power: "tower" }, why: "missing" }; nodes.set(q.id, q); st.missing++;
			const [l, r] = await Promise.all([split(a, q, w, depth + 1), split(q, b, w, depth + 1)]);
			return [...l, q, ...r];
		};
		const jobs = ways.filter(w => !w.off && w.ts.length > 1).sort((x, y) => y.kv - x.kv); let i = 0;
		const tick = setInterval(() => process.stderr.write(`\r[power3d] 抜けた鉄塔 ${done}/${jobs.length} way・足した ${st.missing}   `), 5000);
		await Promise.all(Array.from({ length: 32 }, async () => { while (i < jobs.length) {
			const w = jobs[i++], ts = [w.ts[0]];
			for (let k = 1; k < w.ts.length; k++) {
				const a = w.ts[k - 1], b = w.ts[k], fw = a.id < b.id, key = pairKey(a, b);
				if (!(skip.has(key) && !w.gsi) && (inBox(a.p) || inBox(b.p))) { let c = cache.get(key); if (!c) cache.set(key, c = fw ? split(a, b, w, 0) : split(b, a, w, 0)); const add = await c; ts.push(...(fw ? add : [...add].reverse())); }
				ts.push(b);
			}
			w.ts = ts; done++;
		} }));
		clearInterval(tick);
	}
	// 鉄塔ごとに主の way（電圧の一番高い way・廃線は後回し）と前後の鉄塔
	const T = new Map(), deg = new Map();
	for (const w of ways) for (let i = 0; i < w.ts.length; i++) {
		const q = w.ts[i]; deg.set(q.id, (deg.get(q.id) ?? 0) + 1);
		let o = T.get(q.id); if (!o) T.set(q.id, o = { q, best: null, prev: null, next: null, live: false });
		if (!w.gone) o.live = true;
		const better = !o.best || (o.best.off && !w.off) || (o.best.off === w.off && w.kv > o.best.kv);
		if (better) { o.best = w; o.prev = w.ts[i - 1] ?? null; o.next = w.ts[i + 1] ?? null; }
	}
	for (const q of nodes.values()) if (q.t.power === "tower" && !T.has(q.id)) T.set(q.id, { q, best: null, prev: null, next: null });
	const out = [];
	const gndOf = async o => { if (!height || o.gDone) return; o.gDone = true; const g = await height(o.q.p[0], o.q.p[1]); if (Number.isFinite(g)) { o.gnd = Math.round(g / groundStep) * groundStep; st.gnd++; } };
	// 足元の標高は先にまとめて読む（DEM が URL だと 1 基ずつ待つと全国 25 万基で時間が掛かる＝32 本並べる・2026-12-25）
	if (height) {
		const todo = [...T.values()].filter(o => inBox(o.q.p)); let i = 0, done = 0;
		const tick = setInterval(() => process.stderr.write(`\r[power3d] 足元の標高 ${done}/${todo.length}   `), 5000);
		await Promise.all(Array.from({ length: 32 }, async () => { while (i < todo.length) { await gndOf(todo[i++]); done++; } }));
		clearInterval(tick); process.stderr.write(`\r[power3d] 足元の標高 ${done}/${todo.length}\n`);
	}
	for (const o of T.values()) {
		const { q, best, prev, next } = o, kv = best?.kv ?? 0, n = best?.cables ?? 3;
		const h0 = parseFloat(String(q.t.height ?? "")), H = h0 > 5 && h0 < 250 ? h0 : towerHeightOf(kv);
		o.h = Math.round(H / TOWER_H_STEP) * TOWER_H_STEP; o.t = towerTypeOf(kv, n); o.n = n;
		if ((deg.get(q.id) ?? 0) >= 3) st.junction++;
		// 腕の向き：前後の鉄塔の方向（単位）の和＝二等分の向き v、腕はそれに直角（東から反時計回り・0〜π）
		const k = kx(q.p[1]), dirs = [];
		if (prev) { const dx = (q.p[0] - prev.p[0]) * k, dy = (q.p[1] - prev.p[1]) * KY, l = Math.hypot(dx, dy); if (l > 0) dirs.push([dx / l, dy / l]); }
		if (next) { const dx = (next.p[0] - q.p[0]) * k, dy = (next.p[1] - q.p[1]) * KY, l = Math.hypot(dx, dy); if (l > 0) dirs.push([dx / l, dy / l]); }
		let vx = 0, vy = 0; for (const d of dirs) { vx += d[0]; vy += d[1]; }
		const az = Math.hypot(vx, vy) > 1e-6 ? Math.atan2(vx, -vy) : 0;   // u＝(−v_y, v_x)
		// 刻み π/64（約 2.8°・腕の先で最大 0.5 m）＝値の種類が 64 に減り、束の値の表で使い回せる（2026-12-25 Kenji「刻みを粗く」）。π は 0 と同じ向き
		o.az = Math.round(((Math.round((((az % Math.PI) + Math.PI) % Math.PI) / AZ_STEP) % 64) * AZ_STEP) * 1e4) / 1e4;
		o.wire = best && !best.off ? 1 : 0; o.why = q.why; if (!best) st.lonely++;
	}
	// 径間の列（way の隣り合う鉄塔どうし・廃線は張らない・上限を超えたら張らない）
	const S = [], seen = new Set();
	for (const w of ways) {
		if (w.off) { st.disused++; continue; }
		for (let i = 1; i < w.ts.length; i++) {
			const A = T.get(w.ts[i - 1].id), B = T.get(w.ts[i].id), key = pairKey(A.q, B.q);
			if (seen.has(key) || (skip.has(key) && !w.gsi)) continue; seen.add(key);
			const L = dist(A.q.p, B.q.p); if (!(L > 1)) continue;
			if (L > SPAN_MAX_M) { st.tooLong++; continue; }
			S.push({ w, A, B, L, mid: [(A.q.p[0] + B.q.p[0]) / 2, (A.q.p[1] + B.q.p[1]) / 2] });
		}
	}
	if (height) {   // 11：電線を地面に潜らせない
		const todo = S.filter(s => inBox(s.mid)); let i = 0;
		await Promise.all(Array.from({ length: 32 }, async () => { while (i < todo.length) {
			const s = todo[i++], [a, b] = [s.A.q.p, s.B.q.p]; await gndOf(s.A); await gndOf(s.B);
			s.g = await Promise.all(Array.from({ length: CLEAR_N }, (_, k) => { const t = (k + 1) / (CLEAR_N + 1); return height(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t); }));
		} }));
		const fit = s => s.A.gnd === undefined || s.B.gnd === undefined ? null : clearSpan(s.A.gnd + s.A.h * LOW(s.A.t), s.B.gnd + s.B.h * LOW(s.B.t), s.L, s.g);
		const free = o => { const h = parseFloat(String(o.q.t.height ?? "")); return !(h > 5 && h < 250); };
		for (const s of todo) { const r = fit(s); if (r?.lack > 0) for (const o of [s.A, s.B]) if (free(o)) o.lift = Math.max(o.lift ?? 0, Math.min(LIFT_MAX_M, r.lack / LOW(o.t))); }
		for (const o of T.values()) if (o.lift) { o.h = Math.ceil((o.h + o.lift) / TOWER_H_STEP) * TOWER_H_STEP; st.lifted++; }
		for (const s of todo) { const r = fit(s); if (!r) continue; if (r.lack > 0) st.stillLow++; const v = Math.floor(r.sag * 1000); if (v < Math.round(WIRE_SAG * 1000)) { s.s = v; st.sagCut++; } }
	}
	for (const o of T.values()) {
		const { q } = o;
		if (!inBox(q.p)) continue;
		if (o.best && !o.live) { st.goneTowers++; continue; }   // 撤去された線だけの鉄塔
		await gndOf(o);
		const props = { ...q.t, power: "tower", h: o.h, az: o.az, t: o.t, n: o.n, wire: o.wire }; if (o.gnd !== undefined) props.gnd = o.gnd;
		out.push({ type: "Feature", properties: props, geometry: { type: "Point", coordinates: q.p } }); st.towers++;
	}
	const spans = grid(0.01);
	for (const { w, A, B, mid, s } of S) {
		spans.add(A.q.p, B.q.p, 1);
		if (!inBox(mid)) continue;
		// 両端の高さ・向き・型・足元は持たない＝描く側が端の鉄塔から引く（src/power-span.ts・2026-12-25 Kenji「径間は鉄塔から引く」）
		const props = { power: "span", n: w.cables }; if (w.kv) props.voltage = w.kv; if (s !== undefined) props.s = s;
		out.push({ type: "Feature", properties: props, geometry: { type: "LineString", coordinates: [A.q.p, B.q.p] } }); st.spans++;
	}
	// 地理院の線に印（3D の径間から AIR_M 以内の部分＝air 1）：AIR_PIECE_M ごとの中点で判定し、同じ印の続きを 1 本に
	const nearSpan = p => { let hit = false; spans.near(p, ([a, b]) => { if (!hit && segDist(p, a, b) <= AIR_M) hit = true; }); return hit; };
	for (const f of gsiLines) {
		if (f.properties?.power !== "line") { out.push(f); continue; }   // 配電線（minor_line）には印を付けない
		const parts = f.geometry.type === "LineString" ? [f.geometry.coordinates] : f.geometry.coordinates;
		for (const part of parts) {
			let cur = null, flag = -1;
			const flush = () => { if (cur && cur.length >= 2) { out.push({ type: "Feature", properties: flag ? { ...f.properties, air: 1 } : f.properties, geometry: { type: "LineString", coordinates: cur } }); if (flag) st.airParts++; } };
			for (let i = 1; i < part.length; i++) {
				const a = part[i - 1], b = part[i], k = Math.max(1, Math.ceil(dist(a, b) / AIR_PIECE_M));
				for (let s = 0; s < k; s++) {   // 頂点は元のまま・印の変わる所にだけ 1 点足す（線を細かくしない）
					const p0 = [a[0] + (b[0] - a[0]) * s / k, a[1] + (b[1] - a[1]) * s / k], p1 = [a[0] + (b[0] - a[0]) * (s + 1) / k, a[1] + (b[1] - a[1]) * (s + 1) / k];
					const fl = nearSpan([(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2]) ? 1 : 0;
					if (fl !== flag) { if (cur && s) cur.push(p0); flush(); cur = [s ? p0 : a]; flag = fl; }
				}
				cur.push(b);
			}
			flush();
		}
	}
	// 足した鉄塔の一覧（航空写真で位置を確かめる用・Kenji 2026-12-26）：why＝bend（折れ点）／gsi（地理院の線だけの区間）／missing（電線が地面より低くなる所）
	const added = [...T.values()].filter(o => o.why && inBox(o.q.p)).map(o => ({ type: "Feature", properties: { why: o.why, kv: o.best?.kv ?? 0, h: o.h }, geometry: { type: "Point", coordinates: o.q.p } }));
	return { features: out, stats: st, added };
}
