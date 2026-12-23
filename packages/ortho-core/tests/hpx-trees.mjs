// t-hpx-trees: 森に木を生やす（trees.ts・?trees=1 の試し・2026-12-23・河津ループ橋の周り）
// 守るもの＝①森の面の中だけに立つ ②同じ番地なら同じ木（読み直しても同じ）・番地が違えば違う ③祖先の面を切り出しても子の範囲だけ ④建物の描き手に載る印（4 以上 5 未満）とシェーダが平らにしない
// node tests/hpx-trees.mjs
import { plantTrees, addTrees, TREE_LAYER, TREE_ATTRS, SPACING_M } from "../src/trees.ts";
import { buildBuildings } from "../src/buildings.ts";
import { BUILDING_WGSL } from "../src/gpu/wgsl.ts";
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const E = 4096, SIDE = 1592;
const sq = (a, b, c, d) => Int32Array.from([a, b, c, b, c, d, a, d, a, b]);
const poly = (coords, kind = "forest") => ({ type: "Polygon", id: undefined, props: { kind }, geom: { coords, ends: [coords.length] } });
const L = (...f) => ({ extent: E, features: f });
{
	const T = plantTrees({ layer: L(poly(sq(0, 0, 2048, 4096)), poly(sq(2048, 0, 4096, 4096), "grass")), d: 0, sx: 0, sy: 0 }, 12, 1234567, E, SIDE);
	const c = T.features[0].geom.coords, n = c.length / 2, full = (SIDE / SPACING_M) ** 2;
	let out = 0; for (let i = 0; i < n; i++) if (c[i * 2] > 2048 + E / Math.round(SIDE / SPACING_M) * 0.5 || c[i * 2] < 0) out++;   // 升の中で揺らす分（半升）は縁を越えてよい
	ok(out === 0 && n > full * 0.4 && n < full * 0.52, `森（左半分）の中だけに立つ（${n} 本・草地には立たない）`);
	const T2 = plantTrees({ layer: L(poly(sq(0, 0, 2048, 4096))), d: 0, sx: 0, sy: 0 }, 12, 1234567, E, SIDE), T3 = plantTrees({ layer: L(poly(sq(0, 0, 2048, 4096))), d: 0, sx: 0, sy: 0 }, 12, 1234568, E, SIDE);
	ok(String(T2.features[0].geom.coords) === String(c) && String(T2.features[0].props[TREE_ATTRS]) === String(T.features[0].props[TREE_ATTRS]), "同じ番地なら同じ木");
	ok(String(T3.features[0].geom.coords) !== String(c), "隣の番地は違う木");
}
{
	// 祖先（1 段上）の右上 1/4 が森＝子 (sx, sy)＝(1, 1) は全部森・(0, 0) は無し
	const anc = L(poly(sq(2048, 2048, 4096, 4096)));
	const a = plantTrees({ layer: anc, d: 1, sx: 1, sy: 1 }, 12, 4 * 1000 + 3, E, SIDE), b = plantTrees({ layer: anc, d: 1, sx: 0, sy: 0 }, 12, 4 * 1000, E, SIDE);
	ok(a && a.features[0].geom.coords.length / 2 > (SIDE / SPACING_M) ** 2 * 0.85 && !b, "祖先の面から子の範囲だけを切り出す");
	const own = {}; ok(await addTrees(own, 12, 4 * 1000 + 3, SIDE, async () => ({ landuse: anc })) && own[TREE_LAYER], "自分に緑の層が無ければ祖先から");
}
{
	const T = plantTrees({ layer: L(poly(sq(0, 0, 400, 400))), d: 0, sx: 0, sy: 0 }, 12, 99, E, SIDE);
	const g = buildBuildings({ layers: { [TREE_LAYER]: T }, z: 15, x: 0, y: 0 }, [0, 0], { buildings: { layer: "buildings" } });
	ok(g && g.shade.every(v => v >= 4 && v < 5) && g.pos.some((v, i) => i % 3 === 2 && v > 0), "建物の描き手に載る（印は 4 以上 5 未満・高さがある）");
	ok(/let tree = a_shade >= 4\.0 && a_shade < 5\.0;/.test(BUILDING_WGSL) && /stand \|\| tree\)/.test(BUILDING_WGSL) && /fn bldBase\(/.test(BUILDING_WGSL), "シェーダは木を平らにせず、種類の緑で塗る");
}
if (fails) { console.error(fails + " FAIL"); process.exit(1); }
