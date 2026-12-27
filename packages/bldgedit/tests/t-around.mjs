// まわりの升の検定（通信なし）：数・向き・辺を分け合っているか
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
const B = await import("../src/index.ts"), O = 12;
const f = B.tileFrame(O, B.tileAt(O, 139.767, 35.681)), l = B.neighboursOf(f);
assert.equal(l.length, 8); assert.equal(new Set(l.map(n => n.npix)).size, 8);
assert.deepEqual(l.filter(n => n.edge).map(n => B.windName(n.azimuth)).sort(), ["北東", "北西", "南東", "南西"].sort());
assert.deepEqual(l.filter(n => !n.edge).map(n => B.windName(n.azimuth)).sort(), ["北", "南", "東", "西"].sort());
/** 升の四隅（真ん中の升の東・北 m） */
const corners = (g, o) => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => o.fromLonLat(...g.toLonLat(...g.toLocal(x, y))));
const shared = (a, b, o) => corners(a, o).filter(p => corners(b, o).some(q => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.5)).length;
for (const n of l) { assert.equal(shared(f, n.frame, f), n.edge ? 2 : 1); assert.ok(B.neighboursOf(n.frame).some(x => x.npix === f.npix), "隣から見ても隣"); }
// 面の境目（面 1 の右端）でも、辺の隣は 4 つで、辺を分け合う
const { nestOf } = await import("../../ortho-core/src/healpix.ts"), N = 2 ** O, g = B.tileFrame(O, nestOf(O, 1, N - 1, 1000)), m = B.neighboursOf(g).filter(n => n.edge);
assert.equal(m.length, 4); assert.ok(m.some(n => n.frame.face !== 1)); for (const n of m) assert.equal(shared(g, n.frame, g), 2);
console.log("✓ t-around：8 升・向き・辺と角・面の境目");
