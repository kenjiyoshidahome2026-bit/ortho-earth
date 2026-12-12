// t-hpx-smooth: 寄った時のカーブの角を丸める（hpxsmooth.ts・2026-12-12）。
// 守るもの＝①線の両端・タイルの縁の上の点は動かない ②直角は切られて点が増える・ほぼまっすぐは増えない ③閉じた輪は閉じたまま ④層の目を 8 倍にして extent も 8 倍 ⑤道・水以外の層は触らない
// node tests/hpx-smooth.mjs
const { smoothTile } = await import("../src/hpxsmooth.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const feat = (type, pts, ends) => ({ type, props: {}, id: 0, geom: { coords: Int32Array.from(pts.flat()), ends: ends ?? [pts.length * 2] } });
const tile = () => ({
	roads: { extent: 4096, features: [feat("LineString", [[0, 1000], [2000, 1000], [2000, 3000]]), feat("LineString", [[100, 100], [2000, 110], [4000, 120]])] },
	water: { extent: 4096, features: [feat("Polygon", [[0, 0], [2000, 500], [4096, 0], [4096, 4096], [0, 4096], [0, 0]])] },
	buildings: { extent: 4096, features: [feat("Polygon", [[10, 10], [20, 10], [20, 20], [10, 10]])] },
});
const t = smoothTile(tile());
const [a, b] = t.roads.features, c = a.geom.coords, n = c.length / 2;
ok(t.roads.extent === 4096 * 8 && t.water.extent === 4096 * 8 && t.buildings.extent === 4096, "道・水の層は目を 8 倍・建物は触らない");
ok(c[0] === 0 && c[1] === 8000 && c[2 * n - 2] === 16000 && c[2 * n - 1] === 24000, "線の両端は動かない（8 倍の目で）");
ok(n === 2 + 4 && !Array.from({ length: n }, (_, i) => c[2 * i] === 16000 && c[2 * i + 1] === 8000).some(Boolean), `直角の角は切られる（点 ${n}・角の点そのものは消える）`);
ok(b.geom.coords.length === 6, "ほぼまっすぐな角は切らない");
const w = t.water.features[0].geom.coords, m = w.length / 2;
ok(w[0] === w[2 * m - 2] && w[1] === w[2 * m - 1], "閉じた輪は閉じたまま");
const onEdge = Array.from({ length: m }, (_, i) => [w[2 * i], w[2 * i + 1]]).filter(([x, y]) => x === 0 || y === 0 || x === 32768 || y === 32768).length;
ok(onEdge >= 5 && Array.from({ length: m }, (_, i) => [w[2 * i], w[2 * i + 1]]).some(([x, y]) => x === 32768 && y === 32768), "縁の上の角（四隅）は動かない＝継ぎ目が開かない");
ok(t.buildings.features[0].geom.coords[2] === 20, "建物の形はそのまま");
{
	// 交差点：2 本の線が (2000, 1000) を通る＝その角は切らない
	const t2 = smoothTile({ roads: { extent: 4096, features: [feat("LineString", [[0, 1000], [2000, 1000], [2000, 3000]]), feat("LineString", [[2000, 1000], [3000, 200]])] } });
	const c2 = t2.roads.features[0].geom.coords, has = Array.from({ length: c2.length / 2 }, (_, i) => c2[2 * i] === 16000 && c2[2 * i + 1] === 8000).some(Boolean);
	ok(has, "交差点（2 本の線が通る点）は動かさない");
}
{
	// 隣り合う緑地：境の点 (2000, 2000) は両方の面にある＝動かさない
	const t3 = smoothTile({ landuse: { extent: 4096, features: [feat("Polygon", [[1000, 1000], [2000, 2000], [1000, 3000], [1000, 1000]]), feat("Polygon", [[2000, 2000], [3000, 1000], [3000, 3000], [2000, 2000]])] } });
	const c3 = t3.landuse.features[0].geom.coords;
	ok(t3.landuse.extent === 32768 && Array.from({ length: c3.length / 2 }, (_, i) => c3[2 * i] === 16000 && c3[2 * i + 1] === 16000).some(Boolean), "緑地も丸める・隣の面と共有する点は動かさない");
}
process.exit(fails ? 1 : 0);
