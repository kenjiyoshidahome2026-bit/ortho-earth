// t-hpx-topo-winding: 溶かして間引いた後も、外周は外周の向き・穴は穴の向きのまま（2026-12-12 広島：陸の大きな輪が逆の向きで出て穴に化け、陸の下地が抜けた）
// node tests/hpx-topo-winding.mjs
const { topoSimplify } = await import("../scripts/lib/hpx-topo.mjs");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const area2 = r => { let a = 0; for (let i = 0, n = r.length; i < n; i++) { const u = r[i], v = r[(i + 1) % n]; a += u[0] * v[1] - v[0] * u[1]; } return a; };
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];   // 正の向き
const rev = r => [...r].reverse();
const F = (parts, key = "earth") => ({ type: "polygon", key, props: { kind: "earth" }, parts });
// 陸 2 枚（隣り合う）＋穴のある陸 1 枚・溶かすと 1 つの外周＋穴
const layers = { earth: [F([sq(0, 0, 2000, 2000)]), F([sq(2000, 0, 4000, 2000)]), F([sq(0, 2000, 4000, 4000), rev(sq(1000, 2500, 3000, 3500))])] };
const r = topoSimplify(layers, { tol: 8, minArea: 16, extent: 4096 });
const parts = r.earth.flatMap(f => f.parts), signs = parts.map(p => Math.sign(area2(p)));
ok(parts.length === 2, `輪は外周 1・穴 1（${parts.length}）`);
ok(signs[0] === 1, "最初の輪＝外周＝正の向き");
ok(signs.slice(1).every(s => s === -1), "残り＝穴＝負の向き");
const big = parts.reduce((a, p) => Math.abs(area2(p)) > Math.abs(area2(a)) ? p : a);
ok(Math.sign(area2(big)) === 1, "いちばん大きい輪は外周（陸が穴に化けない）");
// 最初の地物の最初の輪が穴の切れ端（負の向き）でも、陸の向きはひっくり返らない（広島の N6 の型）
const r2 = topoSimplify({ water: [F([rev(sq(100, 100, 300, 300))], "water")], earth: [F([sq(0, 0, 4000, 4000)]), F([sq(0, 0, 4000, 4000).map(([x, y]) => [x, y])])] }, { tol: 8, minArea: 16, extent: 4096 });
const e2 = r2.earth.flatMap(f => f.parts);
ok(e2.length >= 1 && e2.every(p => Math.sign(area2(p)) === 1), "先頭が穴の切れ端でも、陸の外周は正の向き");
if (fails) { console.error(`${fails} 件落ちた`); process.exit(1); }
