// t-healpix-dem: 標高の EqualTiles をメルカトルの標高タイルから焼く純関数（src/elevation/healpixdem.ts）の検定。
// 守るもの＝①メルカトルの画素の規約（画素中心）②標本が真値と合う（向き・巻き・タイルの境）③無いタイル・無効な画素は NaN で、重みから外す
// ④親＝2×2 平均（無い子・NaN を外す）⑤RGB の符号化の往復（整数 m・透明＝無効）⑥箱の当たり判定。
// node tests/healpix-dem.mjs
const { mercPx, mercPy, mercTilesForPoints, sampleMercTiles, hpxParentDem, encodeMapboxRGBA, decodeMapboxRGBA, ringTouchesBox, MERC_MAX_LAT } = await import("../src/elevation/healpixdem.ts");
const { hpxTilePoints } = await import("../src/elevation/healpixbake.ts");
const { lonLatToNest, hpxBoundary } = await import("../src/healpix.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const R = Math.PI / 180;
const f = (lon, lat) => 2000 + 1500 * Math.sin(3 * lon * R) * Math.cos(2 * lat * R) + 400 * Math.cos(11 * lat * R);
// 合成のメルカトルのタイル（z・幅 T・画素中心に真値）
const Z = 6, T = 64, size = T * 2 ** Z;
const lonOf = px => (px + 0.5) / size * 360 - 180, latOf = py => Math.atan(Math.sinh(Math.PI * (1 - 2 * (py + 0.5) / size))) / R;
const made = new Map(), asked = [];
const tile = (x, y) => { const k = x + "," + y; let t = made.get(k); if (!t) { t = new Float32Array(T * T); for (let r = 0; r < T; r++) for (let q = 0; q < T; q++) t[r * T + q] = f(lonOf(x * T + q), latOf(y * T + r)); made.set(k, t); } return t; };
const get = (x, y) => { asked.push(x + "," + y); return tile(x, y); };

ok(Math.abs(mercPx(-180, 0, 256) + 0.5) < 1e-9 && Math.abs(mercPx(180, 0, 256) - 255.5) < 1e-9 && Math.abs(mercPy(0, 3, 256) - (1024 - 0.5)) < 1e-6, "画素の規約：西の端＝−0.5・東の端＝幅−0.5・赤道＝真ん中");
ok(Math.abs(mercPy(MERC_MAX_LAT, 2, 256) + 0.5) < 1e-6 && Math.abs(mercPy(latOf(100), Z, T) - 100) < 1e-6, "緯度：限りの緯度＝−0.5・画素中心の緯度はその画素へ戻る");
{
	const n = lonLatToNest(138.7, 35.4, 5), pts = hpxTilePoints(5, n, 32), need = mercTilesForPoints(pts, Z, T);
	asked.length = 0;
	const h = sampleMercTiles(pts, get, Z, T);
	let worst = 0; for (let i = 0; i < h.length; i++) worst = Math.max(worst, Math.abs(h[i] - f(pts.lon[i], pts.lat[i])));
	ok(worst < 3, `標本が真値と合う（最大 ${worst.toFixed(2)} m）`);
	ok(new Set(asked).size > 0 && [...new Set(asked)].every(k => need.has(k)), `触るタイルは mercTilesForPoints の集合の内（${need.size} 枚）`);
	const none = sampleMercTiles(pts, () => null, Z, T);
	ok(none.every(v => v !== v), "無いタイル＝NaN");
	const first = [...need][0], part = sampleMercTiles(pts, (x, y) => (x + "," + y) === first ? null : tile(x, y), Z, T);
	const nan = part.filter(v => v !== v).length;
	let w2 = 0; for (let i = 0; i < part.length; i++) if (part[i] === part[i]) w2 = Math.max(w2, Math.abs(part[i] - f(pts.lon[i], pts.lat[i])));
	ok(need.size > 1 ? nan > 0 && nan < part.length && w2 < 40 : true, `1 枚だけ無い＝そこだけ NaN・境は在る側の画素で埋める（NaN ${nan} 点・最大 ${w2.toFixed(1)} m）`);
}
{
	const n = lonLatToNest(179.9, -17, 4), pts = hpxTilePoints(4, n, 32), h = sampleMercTiles(pts, get, Z, T);
	let worst = 0; for (let i = 0; i < h.length; i++) worst = Math.max(worst, Math.abs(h[i] - f(pts.lon[i], pts.lat[i])));
	ok(worst < 6 && h.every(v => v === v), `180° 線をまたぐタイルも合う（最大 ${worst.toFixed(2)} m）`);
	const pole = hpxTilePoints(2, lonLatToNest(10, 89, 2), 16), hp = sampleMercTiles(pole, get, Z, T);
	ok(hp.some(v => v !== v) && [...hp].every((v, i) => (v !== v) === (pole.lat[i] > MERC_MAX_LAT)), "メルカトルの限りより極側だけ NaN");
}
{
	const W = 4, a = new Float32Array(16).fill(100), b = new Float32Array(16).fill(NaN); b[0] = 8; b[1] = 4;
	const p = hpxParentDem([a, b, null, a], W);
	ok(p[0] === 100 && p[1] === 100 && p[2] === 6 && p[3] !== p[3] && p[8] !== p[8] && p[10] === 100, "親：子 i は列 (i&1)・行 (i>>1) の象限・NaN と無い子を外した平均");
	ok(hpxParentDem([null, null, null, null], W) === null && hpxParentDem([b.map(() => NaN), null, null, null], W) === null, "全部無い＝null");
}
{
	const h = Float32Array.from([0, -412.4, 8848.6, NaN, 12.5]), rgba = encodeMapboxRGBA(h), back = decodeMapboxRGBA(rgba);
	ok(back[0] === 0 && Math.abs(back[1] + 412) < 0.05 && Math.abs(back[2] - 8849) < 0.05 && back[3] !== back[3] && rgba[15] === 0 && Math.abs(back[4] - 13) < 0.05, "符号化の往復：整数 m に丸める・NaN は透明");
	ok(Math.abs(decodeMapboxRGBA(encodeMapboxRGBA(h, 0.1))[1] + 412.4) < 0.05 && encodeMapboxRGBA(Float32Array.from([NaN, NaN])) === null, "step 0.1＝0.1 m まで・全部無効＝null");
}
{
	const ring = hpxBoundary(6, lonLatToNest(139.7, 35.7, 6), 4);
	ok(ringTouchesBox(ring, [128, 30, 146, 46]) && !ringTouchesBox(ring, [0, 30, 20, 46]) && !ringTouchesBox(ring, [128, 40, 146, 46]), "箱の当たり：東京のタイルは日本の箱に当たり、欧州・北の箱には当たらない");
	ok(ringTouchesBox(hpxBoundary(1, lonLatToNest(179, 30, 1), 4), [128, 30, 146, 46]), "180° 線をまたぐ縁は緯度だけで見る（取りこぼさない）");
}
console.log(fails ? `${fails} failed` : "all passed"); process.exit(fails ? 1 : 0);
