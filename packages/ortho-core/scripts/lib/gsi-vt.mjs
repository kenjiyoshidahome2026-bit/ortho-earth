// 地理院の最適化ベクトルタイル（optimal_bvmap-v1・メルカトルの z4〜16）を EqualTiles の層へ移す決まり（2026-12-05・Kenji「地理院ベクターをHEALPix化しよう」）。
// 層名と kind は OSM の束（bake-healpix-osm.mjs）に合わせる＝描く側の style をそのまま使える。地理院にしか無い細かさは kind_detail と別の属性へ。
//   RdCL → roads（vt_rdctg＝道路の種別で highway／major_road／minor_road／path）・RailCL → roads（kind＝rail）
//   WA → water（面）・RvrCL → water（線・kind＝river）・Anno → places（注記の分類 vt_code で kind）
//   AdmBdry → boundaries（新しい層・kind＝region／county）・BldA → buildings（別の束・最も細かい段だけ）
// 段の対応：Norder k は地理院の z＝k＋3 から取る（北緯 35 度で Norder k のタイル ≒ 地理院 z k＋2.3 のタイル＝1 段細かい方から）。
//   Norder 13 以上は z16 を z17 の見え方（vt_flag17＝1・2）で使う。z16 は z17 の細部まで持つ（README）。
// 属性名と符号は style/std.json と「注記分類コード・地物種別コード一覧」（optbv_featurecodes）から。地理院は検証中で属性名が変わることがある＝ここ 1 か所に閉じ込める。

/** Norder k に使う地理院の z と、vt_flag17 の見方（"lo"＝z16 以下の見え方・"hi"＝z17 の見え方） */
export function gsiZoomFor(k) { return k >= 13 ? { z: 16, view: "hi" } : { z: Math.min(16, Math.max(4, k + 3)), view: "lo" }; }

/** その見え方で採る地物か（vt_flag17：0＝z16 以下だけ・1＝両方・2＝z17 だけ・無し＝両方） */
export function gsiFlagOk(p, view) {
	const f = p.vt_flag17; if (f === undefined || f === null) return true;
	return view === "hi" ? f === 1 || f === 2 : f === 0 || f === 1;
}

// 道（RdCL）：vt_code＝27XY（X＝0〜3 の道の種類・3＝階段、Y＝1 通常部・2 雪覆い・3 橋・高架・4 トンネル）
const ROAD_KIND = { "高速自動車国道等": "highway", "国道": "highway", "主要道路": "major_road", "都道府県道": "major_road" };
const ROAD_MIN = { highway: 4, major_road: 6, minor_road: 10, path: 11 };
const NARROW = new Set(["3m未満", "1.5m未満", "1.5m-3m未満"]);
function road(p) {
	const code = +p.vt_code || 0, kd = p.vt_rdctg ?? "", sub = Math.floor(code / 10) % 10, part = code % 10;
	let kind = ROAD_KIND[kd];
	if (!kind) kind = sub === 3 || sub === 2 || NARROW.has(p.vt_rnkwidth) ? "path" : "minor_road";
	const o = { kind, kind_detail: sub === 3 ? "steps" : kd || "その他" };
	if (p.vt_rnkwidth) o.width = p.vt_rnkwidth;
	if (part === 3) o.is_bridge = true;
	if (part === 4) o.is_tunnel = true;
	const lv = +p.vt_lvorder; if (lv) o.layer = lv;   // 立体交差の上下（0＝地面・描く側が高さに足す＝OSM の layer と同じ使い方）
	return { layer: "roads", min: ROAD_MIN[kind], props: o };
}
// 鉄道（RailCL）：vt_rtcode＝JR／JR以外／地下鉄／路面…・vt_railstate＝橋・高架／トンネル／地下／雪覆い…
function rail(p) {
	const rt = String(p.vt_rtcode ?? ""), st = String(p.vt_railstate ?? "");
	const detail = /地下鉄/.test(rt) ? "subway" : /路面/.test(rt) ? "tram" : "rail";
	const o = { kind: "rail", kind_detail: detail };
	if (st === "橋・高架") o.is_bridge = true;
	if (st === "トンネル" || st === "地下" || st === "雪覆い") o.is_tunnel = true;
	const lv = +p.vt_lvorder; if (lv) o.layer = lv;
	return { layer: "roads", min: detail === "subway" ? 9 : detail === "tram" ? 10 : 6, props: o };
}
// 注記（Anno）→ 地名の点。市区町村（110）は名前の終わりで市・町・村・区を分ける。他の分類は今の style が描かない kind で入れる（描かれないだけ）
const ANNO = new Map([
	[140, ["state", 4]], [210, ["neighbourhood", 10]], [220, ["hamlet", 11]], [800, ["neighbourhood", 10]],
	[422, ["station", 9]],
	[311, ["peak", 8]], [312, ["peak", 8]], [313, ["peak", 11]], [314, ["peak", 6]], [315, ["peak", 8]], [316, ["peak", 10]], [810, ["peak", 10]],
	[321, ["water_name", 9]], [322, ["water_name", 9]], [820, ["water_name", 10]],
	[341, ["sea", 5]], [344, ["sea", 4]], [345, ["sea", 7]], [840, ["sea", 9]], [841, ["sea", 9]],
	[351, ["island", 6]], [352, ["island", 9]], [850, ["island", 10]],
	[441, ["aerodrome", 8]],
]);
function anno(p) {
	const name = p.vt_text; if (!name) return null;
	const code = +p.vt_code;
	let kind, min;
	if (code === 110) {
		const s = String(name);
		if (/市$/.test(s)) { kind = "city"; min = 5; } else if (/区$/.test(s)) { kind = "suburb"; min = 9; } else if (/町$/.test(s)) { kind = "town"; min = 7; } else if (/村$/.test(s)) { kind = "village"; min = 9; } else { kind = "town"; min = 7; }
	} else { const a = ANNO.get(code); if (!a) return null; [kind, min] = a; }
	return { layer: "places", min, props: { name: String(name), kind, kind_detail: code } };
}

/**
 * 地理院の 1 地物 → { layer, min, props, whole? }。null＝採らない。
 * @param {string} L 地理院の層名
 * @param {Record<string, unknown>} p 属性
 * @param {"Point"|"LineString"|"Polygon"} gt 形
 */
export function classifyGsi(L, p, gt) {
	switch (L) {
		case "RdCL": return gt === "LineString" ? road(p) : null;
		case "RailCL": return gt === "LineString" ? rail(p) : null;
		case "WA": return gt === "Polygon" ? { layer: "water", min: 5, props: { kind: "water" } } : null;
		case "RvrCL": { const c = +p.vt_code; if (gt !== "LineString" || c === 5302 || c === 5322) return null; return { layer: "water", min: 7, props: { kind: "river" } }; }   // 枯れ川部・地下の人工水路は捨てる
		case "Anno": return gt === "Point" ? anno(p) : null;
		case "AdmBdry": { const c = +p.vt_code; if (gt !== "LineString") return null; return c === 1211 ? { layer: "boundaries", min: 4, props: { kind: "region" } } : c === 1212 ? { layer: "boundaries", min: 9, props: { kind: "county" } } : null; }
		case "BldA": return gt === "Polygon" ? { layer: "buildings", min: 99, whole: true, props: { source: "gsi" } } : null;
		default: return null;
	}
}

// ── メルカトルのタイルの中の座標 → 経緯度（タイルの枠ちょうどで切る＝隣のタイルの縁取り分と二重にならない）──
// 切り口の点は、地球全体の通し座標（z の段のタイル番号×extent＋中の座標）で、端点を決まった順に並べてから求める＝隣のタイルと同じ点になる（線をつなぎ直せる）。
const lonOf = (gx, n) => gx / n * 360 - 180;
const latOf = (gy, n) => Math.atan(Math.sinh(Math.PI * (1 - 2 * gy / n))) * 180 / Math.PI;
function cutAt(a, b, axis, c) {   // 線分 ab と 軸＝c の交点（端点の順によらず同じ値）
	const [p, q] = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1]) ? [a, b] : [b, a];
	const t = (c - p[axis]) / (q[axis] - p[axis]);
	return axis === 0 ? [c, p[1] + (q[1] - p[1]) * t] : [p[0] + (q[0] - p[0]) * t, c];
}
function clipRing(ring, x0, y0, x1, y1) {   // Sutherland–Hodgman（閉じた輪・最後の点＝最初の点は持たない）
	let out = ring;
	for (const [axis, c, keepLess] of [[0, x0, false], [0, x1, true], [1, y0, false], [1, y1, true]]) {
		const inp = out; out = []; if (!inp.length) break;
		const inside = q => keepLess ? q[axis] <= c : q[axis] >= c;
		for (let i = 0; i < inp.length; i++) {
			const cur = inp[i], prev = inp[(i + inp.length - 1) % inp.length], ci = inside(cur), pi = inside(prev);
			if (ci) { if (!pi) out.push(cutAt(prev, cur, axis, c)); out.push(cur); }
			else if (pi) out.push(cutAt(prev, cur, axis, c));
		}
	}
	return out;
}
function clipLine(line, x0, y0, x1, y1) {   // 折れ線 → 箱の中の切れの列
	const pieces = []; let cur = null;
	const inBox = q => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
	for (let i = 0; i + 1 < line.length; i++) {
		let a = line[i], b = line[i + 1];
		// 線分を箱で切る（Liang–Barsky・交点は cutAt で決まった順に）
		let ok = true;
		for (const [axis, c, keepLess] of [[0, x0, false], [0, x1, true], [1, y0, false], [1, y1, true]]) {
			const ia = keepLess ? a[axis] <= c : a[axis] >= c, ib = keepLess ? b[axis] <= c : b[axis] >= c;
			if (!ia && !ib) { ok = false; break; }
			if (ia && !ib) b = cutAt(a, b, axis, c); else if (!ia && ib) a = cutAt(a, b, axis, c);
		}
		if (!ok) { if (cur) { pieces.push(cur); cur = null; } continue; }
		if (cur && (cur[cur.length - 1][0] !== a[0] || cur[cur.length - 1][1] !== a[1])) { pieces.push(cur); cur = null; }
		if (!cur) cur = [a];
		cur.push(b);
		if (!inBox(line[i + 1])) { pieces.push(cur); cur = null; }
	}
	if (cur) pieces.push(cur);
	return pieces.filter(p => p.length >= 2);
}

/**
 * 地理院のタイルの 1 地物の形（decodeMVT の flat 形）→ 経緯度の形（bake-healpix-osm の emit の形）。タイルの枠で切る。
 * whole＝切らずに、外周の頂点の平均がこのタイルにある物だけ採る（建物＝代表点のタイル 1 枚に丸ごと）。
 * @returns {{ type: "point"|"line"|"polygon", coords: number[][][] } | null}
 */
export function gsiGeomToLonLat(f, z, x, y, extent, whole = false) {
	const n = 2 ** z * extent, ox = x * extent, oy = y * extent, x0 = ox, y0 = oy, x1 = ox + extent, y1 = oy + extent;
	const { coords: c, ends } = f.geom, rings = []; let s = 0;
	for (const e of ends) { const r = []; for (let i = s; i < e; i += 2) r.push([ox + c[i], oy + c[i + 1]]); rings.push(r); s = e; }   // ends＝平らな配列の添字（2 つで 1 点）
	const ll = r => r.map(q => [lonOf(q[0], n), latOf(q[1], n)]);
	if (f.type === "Point") {
		const pts = rings.flat().filter(q => q[0] >= x0 && q[0] < x1 && q[1] >= y0 && q[1] < y1);
		return pts.length ? { type: "point", coords: [ll(pts)] } : null;
	}
	if (f.type === "LineString") {
		const parts = rings.flatMap(r => clipLine(r, x0, y0, x1, y1)).map(ll);
		return parts.length ? { type: "line", coords: parts } : null;
	}
	// 面：最初の輪が外周・同じ向きの輪は外周・逆向きは穴（MVT の約束）。経緯度では「外周＝正の面積・穴＝負」（bake-healpix-osm の約束）にそろえる
	const open = rings.map(r => r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r).filter(r => r.length >= 3);
	if (!open.length) return null;
	const area = r => { let s = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; s += p[0] * q[1] - q[0] * p[1]; } return s; };
	const outerSign = Math.sign(area(open[0])) || 1;
	const llR = (r, isOuter = Math.sign(area(r)) === outerSign) => { const q = r.map(p => [lonOf(p[0], n), latOf(p[1], n)]); if ((area(q) > 0) !== isOuter) q.reverse(); q.push(q[0]); return q; };
	if (whole) {
		const o = open[0]; let mx = 0, my = 0; for (const q of o) { mx += q[0]; my += q[1]; } mx /= o.length; my /= o.length;
		if (!(mx >= x0 && mx < x1 && my >= y0 && my < y1)) return null;
		return { type: "polygon", coords: open.map(llR) };
	}
	const out = [];
	for (const r of open) { const k = clipRing(r, x0, y0, x1, y1); if (k.length >= 3) out.push(llR(k, Math.sign(area(r)) === outerSign)); }
	return out.length ? { type: "polygon", coords: out } : null;
}

/** 経緯度の箱 → その z で掛かるタイルの範囲（両端を含む） */
export function gsiTileRange(box, z) {
	const n = 2 ** z, tx = lon => Math.min(n - 1, Math.max(0, Math.floor((lon + 180) / 360 * n)));
	const ty = lat => { const s = Math.sin(lat * Math.PI / 180); return Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n))); };
	return { x0: tx(box[0]), x1: tx(box[2]), y0: ty(box[3]), y1: ty(box[1]) };
}

export const GSI_DEFAULT_URL = "https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles";
export const JAPAN_BOX = [122.5, 20.0, 154.5, 46.0];
