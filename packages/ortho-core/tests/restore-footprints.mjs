// restore-footprints.mjs の検定（2027-01-02）：統合で消えた足形のうち、今の立体にも今の足形にも乗らない物だけを戻す
import assert from "node:assert/strict";
const { pickLost, footKey } = await import("../scripts/restore-footprints.mjs");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; console.log(`✓ ${m}`); };
const box = (x, y, w, h, height = 5) => { const c = [x, y, x + w, y, x + w, y + h, x, y + h, x, y]; return { type: "Polygon", props: { height }, geom: { coords: Int32Array.from(c), ends: [10] } }; };
const key = f => f.geom.coords[0];
const kept = box(0, 0, 10, 10), gone = box(100, 0, 10, 10), covered = box(200, 0, 10, 10), twin = box(1, 1, 9, 9), half = box(300, 0, 10, 10);
const hit = (x, y) => (x >= 200 && x <= 210) || (x >= 300 && x <= 303);
const r = pickLost([kept, gone, covered, twin, half], [kept], hit, 0.7);
ok(r.back.map(key).join() === "100,300", "消えた足形だけを戻す（今ある物・今の立体に乗る物・今の足形に乗る物は戻さない）");
ok(r.onPoint === 1 && r.onFoot === 1, "戻さなかった訳を数える");
ok(pickLost([half], [], hit, 0.2).back.length === 0, "--min-area を下げると、少し重なる物も戻さない");
ok(pickLost([gone, gone], [], null).back.length === 1, "同じ足形が 2 つあっても 1 つだけ戻す");
ok(footKey(gone) === footKey(box(100, 0, 10, 10)) && footKey(gone) !== footKey(box(100, 0, 10, 10, 6)), "足形の見分けは範囲・点の数・高さ");
console.log(`restore-footprints: ${n} 件 OK`);
