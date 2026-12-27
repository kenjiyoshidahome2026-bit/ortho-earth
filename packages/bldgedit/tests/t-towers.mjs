// 鉄塔と重なる木の見分けと、編集の組み立て（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
const B = await import("../src/index.ts"), { towerTris } = await import("../../ortho-core/src/towershape.ts"), { towerTrees } = await import("../node/tower-trees.mjs"), { cellOf, nestOf } = await import("../../ortho-core/src/healpix.ts");
const tree = (id, e, n, x = {}) => ({ id, e, n, ground: 3, kind: 0, h: 12, d: 4, ...x }), W = { e: 0, n: 0, h: 60, az: 0, t: 0 }, ids = (ts, ws = [W]) => B.treesAtTowers(ts, ws).map(h => `${h.id}:${h.why}`);
// 高さ 60 m・型 0：足の間の半分 4.5 m・腕 9 m・碍子の下端 35.4 m
assert.deepEqual(ids([tree("中心", 0, 0), tree("足のすぐ外", 6, 0), tree("離れた木", 7, 0), tree("広葉樹も", 1, 2, { kind: 1 })]), ["中心:base", "足のすぐ外:base", "広葉樹も:base"]);
assert.deepEqual(ids([tree("低い木", 8, 0, { d: 2 }), tree("腕に届く木", 8, 0, { h: 40, d: 2 }), tree("線の向き", 0, 8, { h: 40, d: 2 })]), ["腕に届く木:arm", "線の向き:tall"]);
assert.deepEqual(ids([tree("線の向き", 0, 8, { h: 40, d: 2 })], [{ ...W, az: Math.PI / 2 }]), ["線の向き:arm"], "腕の向きで回す");
assert.deepEqual(ids([tree("10 m・20 m", 0, 9.9, { h: 20, d: 1 }), tree("10 m・19 m", 0, 9.9, { h: 19, d: 1 }), tree("14 m・30 m", 0, 14, { h: 30, d: 1 }), tree("14 m・29 m", 0, 14, { h: 29, d: 1 }), tree("16 m・40 m", 0, 16, { h: 40, d: 1 })]), ["10 m・20 m:tall", "14 m・30 m:tall"]);
{ const S = [{ a: [0, 0], b: [100, 0] }], w = [tree("下", 50, 5, { h: 26 }), tree("低い", 50, 0, { h: 24 }), tree("離れた", 50, 10, { h: 30 }), tree("広葉樹", 50, 0, { h: 30, kind: 1 }), tree("端の先", 110, 0, { h: 30 })]; assert.deepEqual([...B.treesAtWires(w, S)], [["下", 5], ["広葉樹", 0]]); }
assert.deepEqual(B.treesAtTowers([tree("a", 9, 0)], [W, { ...W, e: 10 }]).map(h => h.tower), [1], "近い方の鉄塔");
for (const t of [0, 1, 2, 3]) { const p = towerTris(t), X = B.treesAtTowers([tree("x", 0, 0)], [{ ...W, t }]); assert.equal(X.length, 1); let base = 0; for (let i = 0; i < p.length; i += 3) if (p[i + 2] < 0.001) base = Math.max(base, Math.abs(p[i])); assert.ok(base > 0.05 && base < 0.1); }
// 隣の升に立つ鉄塔も見る・木を消す編集になる
const O = 12, A = B.tileAt(O, 139.767, 35.681), c = cellOf(O, A), fr = B.tileFrame(O, A), pt = (x, y, props) => ({ type: "Point", props, geom: { coords: Int32Array.from([x, y]), ends: [2] }, id: undefined });
const L = [pt(5, 2000, { kind: "tower", h: 60, t: 0, az: 0 }), pt(9, 9, { kind: "tower" }), pt(9, 9, { kind: "line", h: 5 })], own = B.readTowers(L, 4096, fr), next = B.readTowers(L, 4096, fr, 1, 0);
assert.equal(own.length, 1, "高さの無い点と線は鉄塔に数えない"); assert.ok(fr.toTile(own[0].e, own[0].n)[0] < 0.01); assert.ok(Math.abs(fr.toTile(next[0].e, next[0].n)[0] - 1 - 5 / 4096) < 1e-6);
const g = B.tileFrame(O, nestOf(O, c.face, c.ix + 1, c.iy)), q = g.toLonLat(...g.toLocal(5 / 4096, 2000 / 4096)), r = fr.toLonLat(next[0].e, next[0].n); assert.ok(Math.hypot((q[0] - r[0]) * fr.mx, (q[1] - r[1]) * fr.my) < 0.05, "隣の升の座標と同じ所");
const sp = B.readSpans([{ type: "LineString", props: { kind: "span" }, geom: { coords: Int32Array.from([0, 0, 2048, 0, 4096, 0]), ends: [6] } }, { type: "LineString", props: { kind: "line" }, geom: { coords: Int32Array.from([0, 0, 9, 9]), ends: [4] } }], 4096, fr); assert.equal(sp.length, 2); assert.deepEqual(sp[0].b, sp[1].a);
const store = { patchIndex: { minOrder: O }, tile: async () => ({ bytes: null }) }; assert.equal((await towerTrees({ store, infra: null, index: { maxOrder: O, faces: [] }, npix: A })).edits, null, "木の無い升");
await assert.rejects(towerTrees({ store, infra: null, index: { maxOrder: 10, faces: [] }, npix: A }), /段が違う/);
console.log("✓ bldgedit：鉄塔と重なる木");
