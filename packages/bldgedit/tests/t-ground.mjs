// 地面の読みと、足元を地面に合わせる検定（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
const { tileFrame, tileAt, tileGround, groundUnder, settle, buildBox } = await import("../src/index.ts");
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m ?? ""} ${a} ≈ ${b}`), f = tileFrame(12, tileAt(12, 139.767, 35.681));
const slope = async (lon, lat) => { const [e, n] = f.fromLonLat(lon, lat); return 30 + 0.1 * e - 0.05 * n; }, at = await tileGround(f, slope, 32);
near(at(0, 0), 30, 0.02, "真ん中"); near(at(210, -330), 30 + 21 + 16.5, 0.02, "斜面");
const box = buildBox([[[[0, 0], [20, 0], [20, 10], [0, 10]]]], 6, 3);
near(groundUnder(box, at), 29.5, 0.02, "足元＝低い側の角");
const s = settle(box, at); near(s.mesh.ground, 29.5, 0.02, "海抜"); near(s.shift, 26.5, 0.02, "動かした高さ"); assert.deepEqual(s.mesh.p, box.p, "形は変わらない");
const up = { ...box, p: box.p.map((v, i) => i % 3 === 2 ? v + 2 : v) }; near(settle(up, at).mesh.ground, 27.5, 0.02, "形の一番低い所が地面に着く");
assert.equal(await tileGround(f, async () => NaN, 4), null, "標高が無い");
const half = await tileGround(f, async (lon, lat) => f.fromLonLat(lon, lat)[0] < 0 ? 5 : NaN, 16); near(half(-300, 0), 5, 1e-9, "在る所だけでつなぐ"); assert.ok(Number.isNaN(half(500, 0))); assert.equal(settle(buildBox([[[[500, 0], [510, 0], [510, 9]]]], 3, 1), half), null);
const [ox, oy] = f.toLocal(1.05, 0.5), wide = await tileGround(f, slope, 32, 4); near(wide(ox, oy), 30 + 0.1 * ox - 0.05 * oy, 0.05, "升の外側"); near(wide(0, 0), 30, 0.02); assert.ok(Math.abs(at(ox, oy) - wide(ox, oy)) > 1, "pad が無ければ縁の値");
console.log("✓ t-ground PASS");
