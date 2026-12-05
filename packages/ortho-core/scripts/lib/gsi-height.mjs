// 地理院の建物（BldA）に高さを付ける（2026-12-05・Kenji「ビルの高さを出すには？」→ OSM の重ねと種別の既定、の両方を入れる）。
// 地理院の建物は高さを持たない。そこで (1) 重なる OSM の建物に height／building:levels があればその値（osmBuildingHeight と同じ決まり）、
// (2) 無ければ地理院の種別（vt_code）で仮の高さ。PLATEAU のある所は後で PLATEAU の高さに置き換える。
// 重なりの見方：地理院の建物の代表点を含む OSM の建物（いちばん小さい物）→ 無ければ、代表点が地理院の建物の中にある OSM の建物（いちばん大きい物）。
import fs from "node:fs";
import readline from "node:readline";

/** 種別の仮の高さ（m）：3101 普通建物・3102 堅ろう建物・3103 高層建物・3111／3112 無壁舎 */
export const GSI_CLASS_HEIGHT = { 3101: 6, 3102: 12, 3103: 30, 3111: 3, 3112: 3 };

// 面積と重心は最初の点を原点にして測る（経緯度のままだと小さな建物で桁落ちする）
const area = r => { const ox = r[0][0], oy = r[0][1]; let s = 0; for (let i = 0, n = r.length; i < n; i++) { const p = r[i], q = r[(i + 1) % n]; s += (p[0] - ox) * (q[1] - oy) - (q[0] - ox) * (p[1] - oy); } return s / 2; };
const centroid = r => { const ox = r[0][0], oy = r[0][1]; let a = 0, x = 0, y = 0; for (let i = 0, n = r.length; i < n; i++) { const px = r[i][0] - ox, py = r[i][1] - oy, qx = r[(i + 1) % n][0] - ox, qy = r[(i + 1) % n][1] - oy, c = px * qy - qx * py; a += c; x += (px + qx) * c; y += (py + qy) * c; } if (!a) { let mx = 0, my = 0; for (const p of r) { mx += p[0]; my += p[1]; } return [mx / r.length, my / r.length]; } return [ox + x / (3 * a), oy + y / (3 * a)]; };
const inRing = (pt, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
/** 輪の代表点：重心が輪の中ならそれ・外（L 字など）なら輪の中の点を横の線で探す */
function repPoint(r) {
	const c = centroid(r); if (inRing(c, r)) return c;
	const y = c[1], xs = [];
	for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1])); }
	xs.sort((a, b) => a - b); let best = null, w = -1;
	for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > w) { w = xs[i + 1] - xs[i]; best = [(xs[i] + xs[i + 1]) / 2, y]; }
	return best ?? c;
}

// 全国では高さの分かる OSM の建物が数百万＝1 つの JSON にすると文字列の上限（約 512 MB）を超え、働き手ごとに全部持つと重い。
// そこでメルカトル z12 の升（約 10 km）ごとのファイル（行ごとの JSON）に分けて書き、働き手は要る升だけ読む（近頃使った 256 升を覚える）。
const SZ = 12;
const tileOf = (lon, lat) => { const n = 2 ** SZ, s = Math.sin(lat * Math.PI / 180); return [Math.min(n - 1, Math.max(0, Math.floor((lon + 180) / 360 * n))), Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)))]; };
const tilesOfBox = (b, f) => { const [x0, y1] = tileOf(b[0], b[1]), [x1, y0] = tileOf(b[2], b[3]); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) f(`${x}_${y}`); };

/**
 * OSM の建物（GeoJSONSeq・osmium export の出力・属性＝タグ）から、高さの分かる物だけを z12 の升ごとのファイルへ（焼きの前に 1 度・働き手はこれを読む）。
 * @param {(tags: object) => { height?: number, min_height?: number }} heightOf osmBuildingHeight
 * @returns {Promise<number>} 書いた建物の数
 */
export async function prepareOsmHeights(src, outDir, box, heightOf) {
	fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true });
	const rl = readline.createInterface({ input: fs.createReadStream(src), crlfDelay: Infinity }), buf = new Map(); let n = 0, size = 0;
	const flush = () => { for (const [k, a] of buf) fs.appendFileSync(`${outDir}/${k}.ndjson`, a.join("")); buf.clear(); size = 0; };
	for await (let line of rl) {
		if (line.charCodeAt(0) === 0x1e) line = line.slice(1);
		if (!line.trim()) continue;
		let f; try { f = JSON.parse(line); } catch { continue; }
		const t = f.properties ?? {}; if (!t.building || t.building === "no") continue;
		const h = heightOf(t); if (!(h.height > 0)) continue;
		const g = f.geometry; const polys = g?.type === "Polygon" ? [g.coordinates] : g?.type === "MultiPolygon" ? g.coordinates : null; if (!polys) continue;
		for (const p of polys) {
			const r = p[0]; if (!r || r.length < 4) continue;
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of r) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
			if (box && (x1 < box[0] || x0 > box[2] || y1 < box[1] || y0 > box[3])) continue;
			const rec = JSON.stringify([h.height, h.min_height ?? 0, r.slice(0, -1).map(q => [Math.round(q[0] * 1e7) / 1e7, Math.round(q[1] * 1e7) / 1e7])]) + "\n";
			tilesOfBox([x0, y0, x1, y1], k => { (buf.get(k) ?? buf.set(k, []).get(k)).push(rec); size += rec.length; }); n++;
			if (size > 64e6) flush();
		}
	}
	flush();
	return n;
}

const CELL = 0.002;   // 升目の大きさ（度）＝約 200 m
/** 建物の列（[height, min_height, ring]）→ 引ける形 */
export function osmHeightIndex(list) {
	const grid = new Map(), items = [];
	for (const [h, mh, r] of list) {
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of r) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
		const it = { h, mh, r, box: [x0, y0, x1, y1], a: Math.abs(area(r)), rep: repPoint(r) }, i = items.push(it) - 1;
		for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) { const k = cx * 1e6 + cy; (grid.get(k) ?? grid.set(k, []).get(k)).push(i); }
	}
	return { near: box => near({ grid, items }, box) };
}
function near(ix, box) {
	const seen = new Set(), out = [];
	for (let cx = Math.floor(box[0] / CELL); cx <= Math.floor(box[2] / CELL); cx++) for (let cy = Math.floor(box[1] / CELL); cy <= Math.floor(box[3] / CELL); cy++) for (const i of ix.grid.get(cx * 1e6 + cy) ?? []) if (!seen.has(i)) { seen.add(i); out.push(ix.items[i]); }
	return out;
}
/** prepareOsmHeights の升のファイルの置き場 → 引ける形（要る升だけ読む・近頃の 256 升を覚える） */
export function osmHeightDir(dir, keep = 256) {
	const cache = new Map();
	const shard = k => {
		let ix = cache.get(k);
		if (ix) { cache.delete(k); cache.set(k, ix); return ix; }
		const f = `${dir}/${k}.ndjson`;
		ix = fs.existsSync(f) ? osmHeightIndex(fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l))) : null;
		cache.set(k, ix); if (cache.size > keep) cache.delete(cache.keys().next().value);
		return ix;
	};
	return { near: box => { const out = [], seen = new Set(); tilesOfBox(box, k => { const ix = shard(k); if (ix) for (const it of ix.near(box)) if (!seen.has(it)) { seen.add(it); out.push(it); } }); return out; } };
}

/**
 * 建物の中の屋根の点 [lon, lat, h, 面積?] → 建物の高さ。いちばん高い点は屋上の設備（塔屋・アンテナ）のことがある（新宿の都庁で約 17 m 高く出た）
 * ＝高い方から面積を足して、屋根の面積の 5%（20 m² 以上・最大 200 m²）に届いた所の高さ。面積の無い点は 1 m² と数える。
 */
export function roofHeight(pts) {
	if (!pts.length) return 0;
	let total = 0; for (const p of pts) total += p[3] ?? 1;
	const need = Math.min(total, 200, Math.max(20, total * 0.05));
	const s = [...pts].sort((a, b) => b[2] - a[2]); let acc = 0;
	for (const p of s) { acc += p[3] ?? 1; if (acc >= need) return p[2]; }
	return s[s.length - 1][2];
}

/** PLATEAU の屋根の点（apps/japan-map/scripts/plateau-heights.mjs の出力＝z12 の升ごとの行 [lon,lat,h]）→ 引ける形（要る升だけ読む） */
export function plateauDir(dir, keep = 256) {
	const cache = new Map();
	const shard = k => {
		let g = cache.get(k);
		if (g !== undefined) { cache.delete(k); cache.set(k, g); return g; }
		const f = `${dir}/${k}.ndjson`; g = null;
		if (fs.existsSync(f)) { g = new Map(); for (const l of fs.readFileSync(f, "utf8").split("\n")) { if (!l) continue; const p = JSON.parse(l), c = Math.floor(p[0] / CELL) * 1e6 + Math.floor(p[1] / CELL); (g.get(c) ?? g.set(c, []).get(c)).push(p); } }
		cache.set(k, g); if (cache.size > keep) cache.delete(cache.keys().next().value);
		return g;
	};
	return { points: box => { const out = []; tilesOfBox(box, k => { const g = shard(k); if (!g) return; for (let cx = Math.floor(box[0] / CELL); cx <= Math.floor(box[2] / CELL); cx++) for (let cy = Math.floor(box[1] / CELL); cy <= Math.floor(box[3] / CELL); cy++) for (const p of g.get(cx * 1e6 + cy) ?? []) if (p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3]) out.push(p); }); return out; } };
}

/**
 * 地理院の建物 1 棟の高さ。rings＝経緯度の輪の列（外周＝正の面積・閉じていてもよい）。
 * 優先＝PLATEAU（建物の中にある屋根の点の最大）→ OSM（重なる建物）→ 地理院の種別の既定。
 * @returns {{ height: number, min_height?: number, height_src: "plateau"|"osm"|"gsi" } | null}
 */
export function gsiBuildingHeight(ix, rings, kindDetail, pl = null) {
	if (pl && rings.length) {
		const inside = [];
		for (const r0 of rings) {
			if (area(r0) <= 0) continue;   // 外周だけ（穴の中の点は数えない程度の差は無視）
			const r = r0.length > 1 && r0[0][0] === r0[r0.length - 1][0] && r0[0][1] === r0[r0.length - 1][1] ? r0.slice(0, -1) : r0;
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of r) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
			for (const p of pl.points([x0, y0, x1, y1])) if (inRing(p, r)) inside.push(p);
		}
		const h = roofHeight(inside); if (h > 0) return { height: h, height_src: "plateau" };
	}
	if (ix && rings.length) {
		let outer = rings[0], oa = 0; for (const r of rings) { const a = area(r); if (a > oa) { oa = a; outer = r; } }
		const o = outer.length > 1 && outer[0][0] === outer[outer.length - 1][0] && outer[0][1] === outer[outer.length - 1][1] ? outer.slice(0, -1) : outer;
		const p = repPoint(o);
		let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity; for (const q of o) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
		let hit = null;
		for (const it of ix.near([p[0], p[1], p[0], p[1]])) if (p[0] >= it.box[0] && p[0] <= it.box[2] && p[1] >= it.box[1] && p[1] <= it.box[3] && inRing(p, it.r) && (!hit || it.a < hit.a)) hit = it;
		if (!hit) for (const it of ix.near([x0, y0, x1, y1])) if (it.rep[0] >= x0 && it.rep[0] <= x1 && it.rep[1] >= y0 && it.rep[1] <= y1 && inRing(it.rep, o) && (!hit || it.a > hit.a)) hit = it;
		if (hit) return { height: hit.h, ...(hit.mh > 0 ? { min_height: hit.mh } : {}), height_src: "osm" };
	}
	const d = GSI_CLASS_HEIGHT[kindDetail];
	return d ? { height: d, height_src: "gsi" } : null;
}
