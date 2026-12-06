// t-healpix-vt: ベクタを HEALPix のタイルに切る純関数（src/healpixvt.ts）の検定。
// 物差し＝HEALPix は等積：経緯度の矩形 [lon0,lon1]×[lat0,lat1] の面積は (lon1−lon0)·(sin lat1 − sin lat0)。面の座標の面積（面 1 枚＝全球の 1/12）の合計がこれと合えば、
// 隙間・重なり・面の取り違え・向きの裏返りのどれも無い。加えて、切った頂点を経緯度へ戻して元の図形の内に在る事、線の切り口が隣のタイルと同じ点である事を見る。
import { hpxSplitFaces, hpxSliceFace, hpxTileGeoms, hpxTilePointLonLat, hpxFaceWindow, encodeHpxVt, hpxWholeTile } from "../src/healpixvt.ts";
import { lonLatToNest, xyfToLonLat, hpxCorners } from "../src/healpix.ts";
import { decodeTile } from "../../geopbf/src/convert/mvt-decode.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
const R = Math.PI / 180;
const area = r => { let a = 0; for (let i = 0; i < r.length; i++) { const u = r[i], v = r[(i + 1) % r.length]; a += u[0] * v[1] - v[0] * u[1]; } return a / 2; };
const rect = (w, s, e, n) => ({ type: "polygon", coords: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
const sr = (w, s, e, n) => (e - w) * R * (Math.sin(n * R) - Math.sin(s * R));   // 矩形の立体角
const FACE_SR = 4 * Math.PI / 12;

// 1. 面の窓は面を含む（面の 4 隅が窓の内）
{
	let bad = 0;
	for (let f = 0; f < 12; f++) { const [w, s, e, n] = hpxFaceWindow(f); for (const [lon, lat] of hpxCorners(0, f)) { let l = lon; while (l < w - 1e-9) l += 360; while (l > e + 1e-9) l -= 360; if ((Math.abs(lat) < 89.999 && l < w - 1e-9) || lat < s - 1e-9 || lat > n + 1e-9) bad++; /* 極の隅の経度は決まらない＝緯度だけ見る */ } }
	ok(bad === 0, "面の窓（経緯度の矩形）は面の 4 隅を含む");
}

// 2. 等積：色々な矩形で、面ごと・タイルごとの面積の合計が立体角と合う
const cases = [
	["日本域", 122, 24, 148, 46],
	["面の境をまたぐ（赤道帯の内）", 30, -20, 60, 20],
	["180° 線をまたぐ", 170, -30, 190, 30],
	["180° 線をまたぐ（−180..180 の書き方）", 170, -10, -170, 10],
	["3 面の角（経度 0・緯度 41.8）", -10, 30, 10, 55],
	["4 面の角（経度 45・緯度 0）", 35, -10, 55, 10],
	["冠の面どうしの境（経度 90・高緯度）", 70, 50, 110, 85],
	["北極に届く", 0, 60, 120, 90],
	["南半球の冠と赤道帯", -100, -80, -20, -10],
	["帯ぐるり一周の半分", -180, -5, 180, 5],
];
for (const [name, w, s, e0, n] of cases) {
	const e = e0 < w ? e0 + 360 : e0, g = e0 < w ? { type: "polygon", coords: [[[w, s], [e0, s], [e0, n], [w, n]]] } : rect(w, s, e, n), want = sr(w, s, e, n);
	const faces = hpxSplitFaces(g), aF = faces.reduce((t, f) => t + f.parts.reduce((u, p) => u + area(p), 0), 0) * FACE_SR;
	ok(Math.abs(aF / want - 1) < 1e-6, `${name}：面の座標の面積が立体角と合う（${faces.length} 面・比 ${(aF / want).toFixed(8)}）`);
	const ORDER = 3, EXT = 4096, tiles = hpxTileGeoms(g, ORDER, EXT), aT = tiles.reduce((t, f) => t + f.parts.reduce((u, p) => u + area(p), 0), 0) / (EXT * EXT * 4 ** ORDER) * FACE_SR;
	ok(Math.abs(aT / want - 1) < 2e-4, `${name}：order ${ORDER} のタイルに刻んでも合う（${tiles.length} 枚・比 ${(aT / want).toFixed(6)}）`);
	// 戻す：タイルの頂点を経緯度へ戻すと元の矩形の内（刻みの丸めぶんの余裕）
	let out = 0; const eps = 0.02;
	for (const t of tiles) for (const p of t.parts) for (const q of p) {
		const ll = hpxTilePointLonLat(ORDER, t.npix, q[0], q[1], EXT); let lon = ll[0]; while (lon < w - eps) lon += 360; while (lon > e + eps) lon -= 360;
		if (Math.abs(ll[1]) < 89.9 && (lon < w - eps || ll[1] < s - eps || ll[1] > n + eps)) out++;
	}
	ok(out === 0, `${name}：タイルの頂点を経緯度へ戻すと元の矩形の内（外 ${out} 点）`);
	ok(tiles.every(t => t.parts.every(p => area(p) > 0)), `${name}：輪の向きは元のまま（反時計回り＝正の面積）`);
}

// 3. 極を一周する輪（緯度 80° の円＝北極の蓋・南緯 70° の円＝南極の蓋）
for (const [name, lat, pole] of [["北極の蓋", 80, 90], ["南極の蓋", -70, -90]]) {
	const ring = []; for (let i = 0; i < 72; i++) ring.push([-180 + i * 5, lat]);
	const g = { type: "polygon", coords: [ring] }, want = 2 * Math.PI * Math.abs(Math.sin(pole * R) - Math.sin(lat * R));
	const faces = hpxSplitFaces(g), a = faces.reduce((t, f) => t + f.parts.reduce((u, p) => u + Math.abs(area(p)), 0), 0) * FACE_SR;
	ok(faces.length === 4 && Math.abs(a / want - 1) < 1e-6, `${name}（極を一周する輪）：冠の 4 面に分かれ、面積が合う（比 ${(a / want).toFixed(8)}）`);
}

// 4. 全球を覆う矩形＝12 面ぜんぶが面いっぱい
{
	const faces = hpxSplitFaces(rect(-180, -90, 180, 90));
	ok(faces.length === 12 && faces.every(f => Math.abs(f.parts.reduce((u, p) => u + area(p), 0) - 1) < 1e-6), "全球の矩形は 12 面をちょうど埋める");
}

// 5. 線：切り口は隣のタイルと同じ点・長さが保たれる
{
	const line = { type: "line", coords: [[[100, -50], [140, 10], [200, 60], [260, 85], [300, 20]]] };
	const ORDER = 2, EXT = 4096, tiles = hpxTileGeoms(line, ORDER, EXT), ends = new Map();
	const key = (t, q) => { const ll = hpxTilePointLonLat(ORDER, t.npix, q[0], q[1], EXT); return `${(((ll[0] % 360) + 360) % 360).toFixed(2)},${ll[1].toFixed(2)}`; };
	for (const t of tiles) for (const p of t.parts) for (const q of [p[0], p[p.length - 1]]) { const k = key(t, q); ends.set(k, (ends.get(k) || 0) + 1); }
	const odd = [...ends.values()].filter(v => v % 2).length;
	ok(tiles.length > 8 && odd === 2, `線：切り口は 2 つずつ対になる（タイル ${tiles.length} 枚・対にならない端＝線の両端の ${odd} 点）`);
	// 細かく刻んだ元の線の各点が、どれかのタイルの線の近くに在る
	let miss = 0;
	const segs = []; for (const t of tiles) for (const p of t.parts) for (let i = 1; i < p.length; i++) { const a = hpxTilePointLonLat(ORDER, t.npix, p[i - 1][0], p[i - 1][1], EXT, []), b = hpxTilePointLonLat(ORDER, t.npix, p[i][0], p[i][1], EXT, []); segs.push([a, b]); }
	const near = (lon, lat) => segs.some(([a, b]) => { let ax = a[0], bx = b[0]; ax += Math.round((lon - ax) / 360) * 360; bx += Math.round((ax - bx) / 360) * 360; const dx = bx - ax, dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((lon - ax) * dx + (lat - a[1]) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(ax + dx * t - lon, a[1] + dy * t - lat) < 0.15; });
	const c = line.coords[0]; for (let i = 1; i < c.length; i++) for (let k = 0; k <= 40; k++) { const lon = c[i - 1][0] + (c[i][0] - c[i - 1][0]) * k / 40, lat = c[i - 1][1] + (c[i][1] - c[i - 1][1]) * k / 40; if (!near(lon, lat)) miss++; }
	ok(miss === 0, `線：元の線の上の点は、切った線の上に在る（外れ ${miss}）`);
}

// 6. 点：その点を含むタイルに入る
{
	const pts = [[139.7, 35.7], [-0.1, 51.5], [0, 90], [180, 0], [-77, -89], [45, 0.001]];
	const tiles = hpxTileGeoms({ type: "point", coords: [pts] }, 6);
	ok(tiles.reduce((n, t) => n + t.parts[0].length, 0) === pts.length && pts.every(p => tiles.some(t => t.npix === lonLatToNest(p[0], p[1], 6))), "点：その点を含むタイルに入る");
}

// 7. MVT に詰めて、今の復号器で読み戻す
{
	const tiles = hpxTileGeoms(rect(130, 30, 140, 40), 3), t = tiles[0];
	const line = hpxTileGeoms({ type: "line", coords: [[[130, 30], [140, 40]]] }, 3).find(x => x.npix === t.npix);
	const buf = encodeHpxVt([{ name: "land", features: [{ id: 7, type: "polygon", parts: t.parts, props: { kind: "test", n: 3, h: -1.5, ok: true } }] }, { name: "roads", features: line ? [{ type: "line", parts: line.parts, props: { kind: "trunk" } }] : [] }]);
	const dec = decodeTile(buf), f = dec[0].features[0];
	ok(dec.length === 2 && dec[0].name === "land" && dec[0].extent === 4096 && f.id === 7 && f.type === 3, "MVT：層・id・種別が読み戻せる");
	ok(f.props.kind === "test" && f.props.n === 3 && f.props.h === -1.5 && f.props.ok === true, "MVT：属性（文字・整数・小数・真偽）が読み戻せる");
	const flat = t.parts.map(p => [...p, p[0]].flat());
	ok(JSON.stringify(f.geometry) === JSON.stringify(flat) || JSON.stringify(f.geometry) === JSON.stringify(t.parts.map(p => p.flat())), `MVT：座標が読み戻せる（${f.geometry[0].length / 2} 点）`);
}
// 8. 間引き（粗い段）：線の両端とタイルの縁の点は動かない・曲がりは tol の内・小さい多角形は捨てる
{
	const { hpxSimplify } = await import("../src/healpixvt.ts");
	const wav = []; for (let i = 0; i <= 400; i++) wav.push([i * 10, 2000 + Math.round(300 * Math.sin(i / 20) + (i % 2))]);   // 1 刻みのぎざぎざを載せた波
	const t = { order: 5, npix: 0, type: "line", parts: [[[0, 100], ...wav.slice(1, -1), [4096, 2300]]] }, s = hpxSimplify(t, 1.5);
	const p = s.parts[0], q = t.parts[0];
	ok(p.length < q.length / 3 && p[0][0] === 0 && p[p.length - 1][0] === 4096, `間引き：点が減る（${q.length} → ${p.length}）・両端（タイルの縁）は残る`);
	let worst = 0; for (const u of q) { let best = Infinity; for (let i = 1; i < p.length; i++) { const a = p[i - 1], b = p[i], dx = b[0] - a[0], dy = b[1] - a[1], k = Math.max(0, Math.min(1, ((u[0] - a[0]) * dx + (u[1] - a[1]) * dy) / (dx * dx + dy * dy || 1))); best = Math.min(best, Math.hypot(a[0] + dx * k - u[0], a[1] + dy * k - u[1])); } worst = Math.max(worst, best); }
	ok(worst <= 1.5 + 1e-9, `間引き：元の点は間引いた線から tol の内（最大 ${worst.toFixed(2)} 刻み）`);
	const sq = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]];
	const polys = hpxSimplify({ order: 5, npix: 0, type: "polygon", parts: [sq(10, 10, 2), sq(100, 100, 50), [[0, 0], [2000, 0], [4096, 0], [4096, 4096], [0, 4096]]] }, 1.5, 8);
	ok(polys.parts.length === 2 && polys.parts[0].length === 4 && polys.parts[1].length === 5, "間引き：小さい多角形は捨てる・縁に乗る点（切り口）は残す");
	ok(hpxSimplify({ order: 5, npix: 0, type: "polygon", parts: [sq(10, 10, 2)] }, 1.5, 8) === null, "間引き：何も残らないタイルは null");
}
// 9. 線をつなぐ：2 本だけ出会う端点でつなぐ・枝分かれと縁ではつながない・短い離れ線は捨てる
{
	const { hpxMergeLines } = await import("../src/healpixvt.ts");
	const m = hpxMergeLines([[[10, 10], [20, 10]], [[30, 10], [20, 10]], [[30, 10], [40, 20]], [[100, 100], [110, 100]], [[110, 100], [120, 100]], [[110, 100], [110, 120]]]);
	const len = p => p.length;
	ok(m.length === 4 && m.some(p => len(p) === 4 && ((p[0][0] === 10 && p[3][0] === 40) || (p[0][0] === 40 && p[3][0] === 10))), `つなぐ：向きの違う 3 本が 1 本に・三叉路の 3 本はそのまま（${m.length} 本）`);
	const e = hpxMergeLines([[[0, 50], [100, 50]], [[0, 50], [0, 50.5].map(Math.round)], [[4096, 7], [4000, 7]], [[4096, 7], [4000, 90]]]);
	ok(e.filter(p => p.length === 2).length >= 3, "つなぐ：タイルの縁の点ではつながない");
	const ring = hpxMergeLines([[[10, 10], [20, 10]], [[20, 10], [20, 20]], [[20, 20], [10, 10]]]);
	ok(ring.length === 1 && ring[0].length === 4, "つなぐ：輪になる 3 本は 1 本（止まる）");
	const s = hpxMergeLines([[[10, 10], [11, 10]], [[11, 10], [12, 10]], [[0, 5], [1, 5]], [[500, 500], [600, 500]]], 4096, 4);
	ok(s.length === 2, "つなぐ：縁に触れない短い線（つないでも 4 刻み未満）は捨てる・縁に触れる短い線は残す");
	const total = a => a.reduce((n, p) => n + p.length - 1, 0), raw = []; for (let i = 0; i < 50; i++) raw.push([[i * 10, 7], [i * 10 + 10, 7]]);
	const j = hpxMergeLines(raw.sort(() => 0.5 - ((raw.length * 7919) % 13) / 13));
	ok(j.length === 1 && total(j) === 50, "つなぐ：50 本の列が 1 本・辺の数は変わらない");
}
// ── 建物を切らずに丸ごと 1 枚へ（hpxWholeTile・2026-12-05）──
{
	const O = 12, E = 4096, ringArea = r => { let a = 0; for (let i = 0; i < r.length; i++) { const u = r[i], v = r[(i + 1) % r.length]; a += u[0] * v[1] - v[0] * u[1]; } return a / 2; };
	// 東京駅の近くで、段 12 のタイルの境目をまたぐ 60 m 角の建物を探す
	const box = (lon, lat, d) => ({ type: "polygon", coords: [[[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]]] });
	let g = null, cut = null;
	for (let i = 0; i < 400 && !g; i++) { const b = box(139.76 + i * 0.0002, 35.68, 0.0006), t = hpxTileGeoms(b, O, E); if (t.length > 1) { g = b; cut = t; } }
	const w = hpxWholeTile(g, O, E);
	ok(g && w && cut.length > 1, `境目をまたぐ建物：切ると ${cut?.length} 枚・丸ごとなら 1 枚`);
	ok(cut.some(t => t.npix === w.npix), "丸ごとのタイルは切った時のどれか（重心のタイル）");
	const aw = Math.abs(ringArea(w.parts[0])), ac = cut.reduce((s, t) => s + t.parts.reduce((u, p) => u + Math.abs(ringArea(p)), 0), 0);
	ok(Math.abs(aw - ac) / ac < 0.002, `面積は切った物の和と同じ（${aw.toFixed(0)} / ${ac.toFixed(0)}）`);
	ok(w.parts[0].some(p => p[0] < 0 || p[0] > E || p[1] < 0 || p[1] > E), "座標はタイルの外へはみ出す");
	const back = w.parts[0].map(p => hpxTilePointLonLat(O, w.npix, p[0], p[1], E)), src = g.coords[0].slice(0, 4);
	ok(src.every(q => back.some(b => Math.abs(b[0] - q[0]) < 2e-6 && Math.abs(b[1] - q[1]) < 2e-6)), "頂点を地球へ戻すと元の経緯度（タイルの外の分も）");
	ok(ringArea(w.parts[0]) > 0, "外周の向きは保つ（y 上向きで反時計回り）");
	// 穴のある建物：穴も同じタイルの刻みで
	const hole = { type: "polygon", coords: [g.coords[0], [[g.coords[0][0][0] + 0.0002, 35.6802], [g.coords[0][0][0] + 0.0002, 35.6804], [g.coords[0][0][0] + 0.0004, 35.6804], [g.coords[0][0][0] + 0.0004, 35.6802], [g.coords[0][0][0] + 0.0002, 35.6802]]] };
	const wh = hpxWholeTile(hole, O, E);
	ok(wh && wh.parts.length === 2 && ringArea(wh.parts[1]) < 0, "穴は 2 つ目の輪・向きは逆");
	// 180° 線をまたぐ建物
	const dl = hpxWholeTile({ type: "polygon", coords: [[[179.9998, -16.5], [-179.9998, -16.5], [-179.9998, -16.4996], [179.9998, -16.4996], [179.9998, -16.5]]] }, O, E);
	ok(dl && Math.abs(ringArea(dl.parts[0])) > 0, "180° 線をまたいでも 1 枚に");
	// 面の境目をまたぐ建物も切らない（2026-12-06）：重心の面のタイルへ丸ごと・座標は面の外へはみ出す・地球へ戻すと元の経緯度
	const near = (bk, src, tol = 8e-6) =>   // 段 12・4096 刻みの 1 刻み ≒ 0.39 m
	 src.every(q => bk.some(b => Math.abs(((b[0] - q[0] + 540) % 360) - 180) < tol && Math.abs(b[1] - q[1]) < tol));
	const faceOf = t => Math.floor(t.npix / 4 ** O);
	const cases = [];
	for (let lat = 20; lat < 42 && cases.length < 1; lat += 0.0005) { const b = box(10.0, lat, 0.0006); if (new Set(hpxSplitFaces(b).map(x => x.face)).size > 1) cases.push(["赤道の面と北の冠の面（斜めの縁）", b]); }
	for (let lat = -20; lat > -42 && cases.length < 2; lat -= 0.0005) { const b = box(100.0, lat, 0.0006); if (new Set(hpxSplitFaces(b).map(x => x.face)).size > 1) cases.push(["赤道の面と南の冠の面", b]); }
	cases.push(["北の冠の面どうし（東経 90°・中国の N0 と N1）", box(89.9997, 45.0, 0.0006)], ["南の冠の面どうし（西経 90°）", box(-90.0003, -60.0, 0.0006)], ["面 4 つが集まる角（東経 90°・北緯 41.81°）", box(89.9997, 41.8100, 0.0006)],
		["赤道の面どうし（東経 45°・赤道）", box(44.9997, -0.0003, 0.0006)], ["本初子午線の冠の面どうし", box(-0.0003, 50.0, 0.0006)]);
	for (const [name, b] of cases) {
		const nf = new Set(hpxSplitFaces(b).map(x => x.face)).size, t = hpxWholeTile(b, O, E);
		const bk = t && t.parts[0].map(p => hpxTilePointLonLat(O, t.npix, p[0], p[1], E));
		ok(nf > 1 && t && t.parts.length === 1 && near(bk, b.coords[0].slice(0, 4)) && ringArea(t.parts[0]) > 0, `面の境をまたぐ建物を丸ごと 1 枚に：${name}（${nf} 面・面 ${t ? faceOf(t) : "-"}）`);
	}
	// 重心で入れ先を決める：片側に頂点が多い形でも、面積の多い側のタイル・面へ
	{
		// 東経 90° をまたぐ横長の箱（西 20 m・東 60 m）の西の辺に頂点を 40 個足す＝頂点の平均は西（N0）・重心は東（N1）
		const w0 = 89.99975, e0 = 90.00075, s0 = 45, n0 = 45.0003, ring = [[w0, s0], [e0, s0], [e0, n0], [w0, n0]];
		for (let i = 1; i <= 40; i++) ring.push([w0, n0 - (n0 - s0) * i / 41]);
		const mean = ring.reduce((a, p) => a + p[0], 0) / ring.length, t = hpxWholeTile({ type: "polygon", coords: [[...ring, ring[0]]] }, O, E);
		ok(mean < 90 && t && faceOf(t) === 1, `重心のある面へ（頂点の平均は東経 ${mean.toFixed(5)}°＝N0・重心は N1 → 面 ${t ? faceOf(t) : "-"}）`);
		// 穴は重心から引く：東半分に大きな穴がある箱は西へ
		const outer = [[89.9995, s0], [90.0006, s0], [90.0006, n0], [89.9995, n0], [89.9995, s0]], hole2 = [[90.00005, s0 + 0.00002], [90.00005, n0 - 0.00002], [90.00055, n0 - 0.00002], [90.00055, s0 + 0.00002], [90.00005, s0 + 0.00002]];
		const t1 = hpxWholeTile({ type: "polygon", coords: [outer] }, O, E), t2 = hpxWholeTile({ type: "polygon", coords: [outer, hole2] }, O, E);
		ok(t1 && t2 && faceOf(t1) === 1 && faceOf(t2) === 0 && t2.parts.length === 2, "穴のぶんは重心から引く（穴なし＝N1・東に穴＝N0）");
	}
	ok(hpxWholeTile({ type: "line", coords: [[[0, 0], [1, 1]]] }, O, E) === null && hpxWholeTile(box(139.76, 35.68, 1e-9), O, E) === null, "線・刻みより小さい建物は null");
}
console.log(fails ? `${fails} failed` : "all passed"); process.exit(fails ? 1 : 0);
