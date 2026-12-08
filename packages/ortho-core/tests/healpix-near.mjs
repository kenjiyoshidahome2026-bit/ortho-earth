// t-healpix-near: HEALPix で近くの点を探す部品（src/healpix-near.ts）とビット版の 8 近傍（src/healpix.ts）の検定。
// 守るもの＝「面が違っても取りこぼさない」：極・3 面しか集まらない角（8 点）・4 面の角・面の辺に寄せた点で、総当たりと突き合わせる。緯度の版 2 つとも。
import { hpxNeighbors, hpxNeighborsWrap, hpxCount, nestOf, lonLatToNest, xyfToLonLat, hpxZToLat, hpxIsAuthalic, setHpxAuthalic } from "../src/healpix.ts";
import { HPX_KEY_ORDER, HPX_SCALE_MIN_M, HPX_SCALE_MAX_M, hpxEcef, hpxChordM, hpxKey, hpxKeySameCell, hpxKeyCommonOrder, hpxKeyRange, hpxCoverOrder, hpxWindowCells, hpxDiscCells, hpxDiscCover, createHpxPointIndex } from "../src/healpix-near.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
const was = hpxIsAuthalic();

// 1. ビット版の 8 近傍＝素朴な版（座標へ展開 → hpxWrap）と同じ
{
	let bad = 0, n = 0;
	for (const k of [0, 1, 2, 5, 7]) for (let p = 0; p < hpxCount(k); p++) { n++; if (hpxNeighbors(k, p).join() !== hpxNeighborsWrap(k, p).join()) bad++; }
	ok(bad === 0, `hpxNeighbors（ビット版）：order 0/1/2/5/7 の全 ${n} セルが素朴な版と一致`);
	bad = 0; n = 0;
	const k = 14, N = 2 ** k;
	for (let f = 0; f < 12; f++) for (let t = 0; t < 8000; t++) {
		const e = t % 4, a = Math.floor(rnd() * N), ix = t < 8 ? (t & 1 ? N - 1 : 0) : e === 0 ? 0 : e === 1 ? N - 1 : a, iy = t < 8 ? (t & 2 ? N - 1 : 0) : e === 2 ? 0 : e === 3 ? N - 1 : a;
		const p = nestOf(k, f, ix, iy); n++;
		if (hpxNeighbors(k, p).join() !== hpxNeighborsWrap(k, p).join()) bad++;
	}
	ok(bad === 0, `hpxNeighbors（ビット版）：order 14 の面の辺と角 ${n} セルが素朴な版と一致`);
	ok(hpxNeighbors(15, 12345678).join() === hpxNeighborsWrap(15, 12345678).join(), "order 15 以上は素朴な版の道");
}

// 2. 物差しの定数：面内の座標 1 あたりの地面の長さ（特異値）を測り直し、定数の内側に収まること（緯度の版 2 つ）
{
	const P = (f, x, y) => { const ll = xyfToLonLat(f, x, y); return hpxEcef(ll[0], ll[1]); };
	let smin = Infinity, smax = 0;
	for (const mode of [false, true]) {
		setHpxAuthalic(mode);
		const h = 1e-6, us = []; for (let i = 0; i < 80; i++) us.push((i + 0.5) / 80); us.push(1e-5, 1e-3, 1 - 1e-3, 1 - 1e-5 - 2 * h);
		for (let f = 0; f < 12; f++) for (const x of us) for (const y of us) {
			const p = P(f, x, y), px = P(f, x + h, y), py = P(f, x, y + h), a = [0, 1, 2].map(i => (px[i] - p[i]) / h), b = [0, 1, 2].map(i => (py[i] - p[i]) / h);
			const aa = a[0] * a[0] + a[1] * a[1] + a[2] * a[2], bb = b[0] * b[0] + b[1] * b[1] + b[2] * b[2], ab = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
			const tr = aa + bb, d = Math.sqrt(Math.max(0, tr * tr / 4 - (aa * bb - ab * ab)));
			smin = Math.min(smin, Math.sqrt(Math.max(0, tr / 2 - d))); smax = Math.max(smax, Math.sqrt(tr / 2 + d));
		}
	}
	ok(smin >= HPX_SCALE_MIN_M && smin < HPX_SCALE_MIN_M * 1.02, `縮尺の下限：実測 ${(smin / 1e3).toFixed(1)} km ≥ 定数 ${HPX_SCALE_MIN_M / 1e3} km（2% 以内）`);
	ok(smax <= HPX_SCALE_MAX_M && smax > HPX_SCALE_MAX_M * 0.98, `縮尺の上限：実測 ${(smax / 1e3).toFixed(1)} km ≤ 定数 ${HPX_SCALE_MAX_M / 1e3} km（2% 以内）`);
}

// 特別な点：両極・3 面の角 8 点・4 面の角 4 点・面の辺の上
const specials = () => {
	const lat23 = hpxZToLat(2 / 3), s = [[0, 90], [0, -90]];
	for (let k = 0; k < 4; k++) s.push([k * 90, lat23], [k * 90, -lat23], [45 + k * 90, 0], [45 + k * 90, lat23 / 2], [k * 90 + 20, lat23]);
	return s;
};
const near = (s, lo, hi) => {   // 特別な点の周り（度の対数で一様）
	const off = 10 ** (lo + rnd() * (hi - lo)), a = rnd() * 2 * Math.PI, lat = Math.max(-90, Math.min(90, s[1] + off * Math.sin(a)));
	return [((s[0] + off * Math.cos(a) / Math.max(0.02, Math.cos(Math.min(89.9, Math.abs(lat)) * Math.PI / 180)) + 540) % 360) - 180, lat];
};

for (const mode of [false, true]) {
	setHpxAuthalic(mode);
	const name = mode ? "authalic" : "geodetic", sp = specials(), lons = [], lats = [];
	for (let i = 0; i < 12000; i++) { lons.push(rnd() * 360 - 180); lats.push(Math.asin(rnd() * 2 - 1) * 180 / Math.PI); }
	for (const s of sp) for (let i = 0; i < 900; i++) { const p = near(s, -3.5, 0.5); lons.push(p[0]); lats.push(p[1]); }
	for (let i = 0; i < 40; i++) { lons.push(139.7671); lats.push(35.6812); }   // 同じ所に重なった点（最も細かい段でも 16 個を超える）
	const n = lons.length, idx = createHpxPointIndex(lons, lats);

	// 3. 鍵のビット比べ
	{
		let bad = 0;
		for (let t = 0; t < 4000; t++) {
			const i = Math.floor(rnd() * n), j = t % 2 ? Math.floor(rnd() * n) : Math.min(n - 1, i + 1), a = hpxKey(lons[i], lats[i]), b = hpxKey(lons[j], lats[j]);
			let common = -1;
			for (let k = 0; k <= HPX_KEY_ORDER; k++) { const same = lonLatToNest(lons[i], lats[i], k) === lonLatToNest(lons[j], lats[j], k); if (same) common = k; if (hpxKeySameCell(a, b, k) !== same) bad++; }
			if (hpxKeyCommonOrder(a, b) !== common) bad++;
			const r = hpxKeyRange(5, lonLatToNest(lons[i], lats[i], 5)); if (!(a >= r[0] && a < r[1])) bad++;
		}
		ok(bad === 0, `${name}：鍵のビット比べ（同じセルか・共通の段・区間）が番号の計算と一致`);
	}

	// 4. 円の検索＝総当たりと同じ（半径 50 m〜3,000 km＝窓と上からの両方）
	{
		let miss = 0, extra = 0, order = 0, hits = 0, win = 0, top = 0, cov = 0;
		for (let t = 0; t < 400; t++) {
			const q = near(sp[t % sp.length], -4, 0), r = t % 40 === 39 ? 9e6 : 10 ** (1.7 + rnd() * 4.8), got = idx.within(q[0], q[1], r);
			const truth = []; for (let i = 0; i < n; i++) { const d = hpxChordM(q[0], q[1], lons[i], lats[i]); if (d <= r) truth.push(i); }
			const set = new Set(got.map(h => h.i)); hits += truth.length;
			for (const i of truth) if (!set.has(i)) miss++;
			if (set.size !== got.length || got.length > truth.length) extra++;
			for (let i = 1; i < got.length; i++) if (got[i].d < got[i - 1].d) order++;
			const k = hpxCoverOrder(r), w = hpxWindowCells(q[0], q[1], r, k), d = hpxDiscCells(q[0], q[1], r, k);
			if (w) { win++; if (new Set(w).size !== w.length) extra++; } else top++;
			// 被覆そのもの：当たりの点のセルが、窓にも上からの被覆にも入っている
			const ws = w && new Set(w), ds = new Set(d);
			for (const i of truth) { const c = lonLatToNest(lons[i], lats[i], k); if ((ws && !ws.has(c)) || !ds.has(c)) cov++; }
			if (hpxDiscCover(q[0], q[1], r).order !== k) extra++;
		}
		ok(miss === 0 && extra === 0 && order === 0, `${name}：円の検索 400 回（当たり ${hits} 点・窓 ${win} 回・上から ${top} 回）が総当たりと一致・近い順（取りこぼし ${miss}）`);
		ok(cov === 0, `${name}：窓の被覆も上からの被覆も、当たりの点のセルを全部含む`);
	}

	// 5. k 近傍＝総当たりと同じ距離の並び
	{
		let bad = 0;
		for (let t = 0; t < 200; t++) {
			const q = t === 0 ? [139.7671, 35.6812] : near(sp[t % sp.length], -4, 0.5), K = t === 0 ? 30 : 1 + (t % 12), got = idx.nearest(q[0], q[1], K);
			const d = Float64Array.from(lons, (_, i) => hpxChordM(q[0], q[1], lons[i], lats[i])).sort();
			if (got.length !== K || new Set(got.map(h => h.i)).size !== K) bad++;
			for (let i = 0; i < got.length; i++) if (Math.abs(got[i].d - d[i]) > 1e-6 || Math.abs(hpxChordM(q[0], q[1], lons[got[i].i], lats[got[i].i]) - got[i].d) > 1e-6) { bad++; break; }
		}
		ok(bad === 0, `${name}：k 近傍 200 回（極・面の角の周り・k＝1〜12 と重なった 30 点）が総当たりと同じ並び`);
		const lim = idx.nearest(0, 90, 50, 2000), all = idx.within(0, 90, 2000);
		ok(lim.length === Math.min(50, all.length) && lim.every(h => h.d <= 2000), `${name}：nearest の距離の上限（北極から 2 km・${lim.length} 点）`);
	}
}
{
	const e = createHpxPointIndex([], []);
	ok(e.size === 0 && e.within(0, 0, 1e6).length === 0 && e.nearest(0, 0, 3).length === 0, "空の索引");
	ok(Math.abs(hpxChordM(0, 0, 0, 1) - 110574) < 5, "直線距離：赤道から緯度 1° は約 110.57 km");
}
setHpxAuthalic(was);
if (fails) { console.error(`\n${fails} 件の不合格`); process.exit(1); }
console.log("\nt-healpix-near: 全て合格");
