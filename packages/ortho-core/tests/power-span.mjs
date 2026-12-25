// t-power-span: 径間の両端を鉄塔から引く（src/power-span.ts・2026-12-25 Kenji「径間は鉄塔から引く」）。
// 端の鉄塔が同じタイルにある時・隣のタイルにある時（タイルの境をまたぐ径間）・端の鉄塔が見つからない時（描かない）。
import { decodeMVT } from "../src/decode.ts";
import { encodeHpxVt, hpxTileGeoms, hpxWholeLine } from "../src/healpixvt.ts";
import { lonLatToNest } from "../src/healpix.ts";
import { resolveSpanEnds, needsSpanEnds } from "../src/power-span.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };

// 東へ 300 m ずつの 3 基：A と B は同じタイル、C は境の向こう（B─C の径間は境をまたぐ）
const A = [138.8000, 35.7450];
let lon = A[0], B = null, C = null;
const nA = lonLatToNest(A[0], A[1], 12);
for (let i = 1; i < 200 && !C; i++) { const p = [A[0] + i * 0.0033, A[1]]; if (lonLatToNest(p[0], p[1], 12) === nA) B = p; else C = p; }
ok(B && C, `境をまたぐ並び（A・B は ${nA}、C は ${lonLatToNest(C[0], C[1], 12)}）`);
const towerAt = (p, props) => { const g = hpxTileGeoms({ type: "point", coords: [[p]] }, 12, 4096)[0]; return { npix: g.npix, f: { type: "point", parts: g.parts, props: { kind: "tower", ...props } } }; };
const span = (p, q) => { const g = hpxWholeLine({ type: "line", coords: [[p, q]] }, 12, 4096); return { npix: g.npix, f: { type: "line", parts: g.parts, props: { kind: "span", n: 6, voltage: 500 } } }; };
const tA = towerAt(A, { h: 80, az: 1.5708, t: 3, n: 6, wire: 1, gnd: 1500 }), tB = towerAt(B, { h: 60, az: 1.4726, t: 0, n: 6, wire: 1, gnd: 1490 }), tC = towerAt(C, { h: 45, az: 1.6690, t: 1, n: 6, wire: 1, gnd: 1480 });
const sAB = span(A, B), sBC = span(B, C), lost = span(A, [A[0], A[1] + 0.002]);   // lost＝北の端に鉄塔が無い
const tiles = new Map();
for (const x of [tA, tB, tC, sAB, sBC, lost]) { if (!tiles.has(x.npix)) tiles.set(x.npix, []); tiles.get(x.npix).push(x.f); }
const dec = np => tiles.has(np) ? decodeMVT(encodeHpxVt([{ name: "power", extent: 4096, features: tiles.get(np) }])) : { __empty: true };
const reads = [];
const nbr = async (o, np) => { reads.push(np); return dec(np); };
const out = new Map();
for (const np of tiles.keys()) { const d = dec(np); out.set(np, needsSpanEnds(d) ? await resolveSpanEnds(d, 12, np, nbr) : d); }
const spans = [...out.values()].flatMap(d => (d.power?.features ?? []).filter(f => f.props.kind === "span"));
const ends = s => [s.props.ha, s.props.hb].sort((a, b) => a - b).join(",");
ok(spans.length === 2, `端の鉄塔が見つからない径間は捨てる（残り ${spans.length} 本）`);
ok(spans.some(s => ends(s) === "60,80" && s.props.ga != null && s.props.gb != null), "同じタイルの両端（A─B）：高さ 80・60 と足元が書き足される");
ok(spans.some(s => ends(s) === "45,60"), "境をまたぐ径間（B─C）：隣のタイルの鉄塔 C（45 m）も引ける");
const bc = spans.find(s => ends(s) === "45,60");
ok(bc && [bc.props.ta, bc.props.tb].sort().join(",") === "0,1" && [bc.props.aza, bc.props.azb].every(v => v > 1.4 && v < 1.7), "型と腕の向きも端の鉄塔の値");
ok(reads.length > 0 && reads.every(np => np !== nA || tiles.has(np)), `隣のタイルを読んだ（${reads.length} 回）`);
ok(!needsSpanEnds(out.get(sBC.npix)), "書き足した後は引かなくてよい（前の束の径間も同じ）");
if (fails) { console.error(`${fails} 件失敗`); process.exit(1); }
console.log("t-power-span: all ok");
