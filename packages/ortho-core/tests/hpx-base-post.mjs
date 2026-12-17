// t-hpx-base-post: 基図の仕上げ（2026-12-17）。①湖の切れ端の外周の後ろに来た島の穴も、それを含む外周に付く（粗い段のヒューロン湖でマニトゥーリン島が消えた）
//   ②--roads-thin の仕上げ：細い道は最も細かい段だけ・2 px 未満の切れ端は捨てる（縁に触れる線は残す）・川の線は水の面の中を切り捨てる
// node tests/hpx-base-post.mjs
const { topoSimplify } = await import("../scripts/lib/hpx-topo.mjs");
const { postBaseTile, newPostStats } = await import("../scripts/lib/base-post.mjs");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const area2 = r => { let a = 0; for (let i = 0, n = r.length; i < n; i++) { const u = r[i], v = r[(i + 1) % n]; a += u[0] * v[1] - v[0] * u[1]; } return a; };
const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const rev = r => [...r].reverse();
// ① 湖がタイルの切れで 2 つの地物に分かれ、右の地物は「右半分・小さい湖の切れ端・右半分の中の島」の順（島の穴の直前は小さい切れ端＝前はそこに付いて溶かす時に捨てられた）
const W = (parts) => ({ type: "polygon", key: "lake", props: { kind: "lake" }, parts });
const r = topoSimplify({ water: [W([sq(0, 0, 1500, 3000)]), W([sq(1500, 0, 3000, 3000), sq(3500, 3500, 3900, 3900), rev(sq(1800, 1000, 2600, 2000))])] }, { tol: 8, minArea: 16, extent: 4096 });
const parts = r.water.flatMap(f => f.parts), holes = parts.filter(p => Math.sign(area2(p)) === -1);
ok(holes.length === 1, `島の穴が残る（穴 ${holes.length}）`);
ok(holes.length === 1 && Math.abs(area2(holes[0])) > 1.5e6, "残った穴は島の大きさ（800×1000）");
// ② 道と川
const E = 4096, line = (kind, pts) => ({ type: "line", props: { kind }, parts: [pts] });
const lay = () => ({
	roads: [line("minor_road", [[100, 100], [900, 100]]), line("major_road", [[100, 200], [900, 200]]), line("major_road", [[500, 500], [505, 500]]), line("major_road", [[0, 600], [5, 600]])],
	water: [{ type: "polygon", props: { kind: "lake" }, parts: [sq(1000, 1000, 2000, 2000)] }, line("river", [[500, 1500], [2500, 1500]])],
});
const st = newPostStats();
const c = postBaseTile(10, lay(), { ext: E, fine: 12, stats: st });
ok(!c.roads.some(f => f.props.kind === "minor_road"), "段 10 では細い道を抜く");
ok(c.roads.length === 2, `幹線は残る・5 単位の切れ端は捨てる・縁に触れる切れ端は残す（${c.roads.length} 本）`);
const f12 = postBaseTile(12, lay(), { ext: E, fine: 12 });
ok(f12.roads.some(f => f.props.kind === "minor_road"), "段 12 では細い道を残す");
const riv = c.water.find(f => f.type === "line");
ok(riv && riv.parts.length === 2, `川は湖の中を切られて 2 本（${riv?.parts.length}）`);
ok(riv && riv.parts.every(p => p.every(q => q[0] <= 1000 || q[0] >= 2000)), "切った後の川は湖の外だけ");
ok(c.water.some(f => f.type === "polygon"), "湖の面はそのまま");
ok(st.thinDropped === 1 && st.shortDropped === 1 && st.wlIn === 1, `数（${JSON.stringify(st)}）`);
if (fails) { console.error(`✗ ${fails} 件`); process.exit(1); }
console.log("✓ hpx-base-post");
