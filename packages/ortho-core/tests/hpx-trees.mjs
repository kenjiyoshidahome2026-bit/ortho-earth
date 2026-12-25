// t-hpx-trees: 森に木を生やす（trees.ts・?trees=1 の試し・2026-12-23・河津ループ橋の周り）
// 守るもの＝①森の面の中だけに立つ ②同じ番地なら同じ木（読み直しても同じ）・番地が違えば違う ③祖先の面を切り出しても子の範囲だけ ④建物の描き手に載る印（4 以上 5 未満）とシェーダが平らにしない
// node tests/hpx-trees.mjs
import { plantTrees, addTrees, osmTrees, OSM_TREE_LAYER, TREE_LAYER, TREE_ATTRS, TREE_STRIDE, SPACING_M } from "../src/trees.ts";
import { buildBuildings, expandTrees } from "../src/buildings.ts";
import { healpixGrid, hpxTileProj } from "../src/tilegrid.ts";
import { hpxTileCtl } from "../src/build.ts";
import { treeExpandWgsl, treeVertCount } from "../src/treeshape.ts";
import { ctlLL } from "../src/tilelocal.ts";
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
	// 道（major_road・縦の 1 本・x=2048）と水の面（右上の角）には立たない
	const road = { extent: E, features: [{ type: "LineString", id: undefined, props: { kind: "major_road" }, geom: { coords: Int32Array.from([2048, 0, 2048, 4096]), ends: [4] } }] };
	const water = L(poly(sq(3500, 3500, 4096, 4096), "water"));
	const T = plantTrees({ layer: L(poly(sq(0, 0, 4096, 4096))), d: 0, sx: 0, sy: 0 }, 12, 777, E, SIDE, {}, { roads: road, water });
	const c = T.features[0].geom.coords, mPer = E / SIDE; let onRoad = 0, inWater = 0, nearRoad = 0;
	for (let i = 0; i < c.length; i += 2) { const dx = Math.abs(c[i] - 2048) / mPer; if (dx < 8) onRoad++; if (dx < 12) nearRoad++; if (c[i] > 3530 && c[i + 1] > 3530) inWater++; }
	ok(onRoad === 0 && nearRoad > 0 && inWater === 0, `道の幅＋樹冠（8 m）と水の面には立たない（道から 8〜12 m に ${nearRoad} 本）`);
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
	ok(g && g.shade.every(v => v >= 6 && v < 7) && g.pos.some((v, i) => i % 3 === 2 && v > 0), "建物の描き手に載る（印は 6 以上 7 未満＝足元は地面のタイル・高さがある）");
	ok(/let tree = a_shade >= 4\.0 && a_shade < 7\.0;/.test(BUILDING_WGSL) && /stand \|\| tree( \|\| pw)?\)/.test(BUILDING_WGSL) && /fn bldBase\(/.test(BUILDING_WGSL), "シェーダは木を平らにせず、種類の緑で塗る");
}
{
	// タイルの中の座標の経路（EqualTiles の本当の描き方）：木は頂点にせず 1 本 8 B（針葉樹が先）・三角形に開くと前と同じ所・同じ高さ
	const t = { order: 12, npix: 1234567 }, proj = hpxTileProj(t), origin = healpixGrid.origin(t), ctl = hpxTileCtl(proj, origin);
	const T = plantTrees({ layer: L(poly(sq(0, 0, 1200, 1200))), d: 0, sx: 0, sy: 0 }, 12, t.npix, E, SIDE);
	const n = T.features[0].geom.coords.length / 2, A = T.features[0].props[TREE_ATTRS];
	const g = buildBuildings({ layers: { [TREE_LAYER]: T }, z: 15, x: 0, y: 0, proj, ctl }, origin, { buildings: { layer: "buildings" } });
	ok(g && g.trees && g.trees.w.length === n * 3 && g.shade.length === 0, `タイルの中の座標では 1 本 12 B（${n} 本＝${n * 12} B・頂点は 0）`);
	let con = 0; for (let i = 0; i < n; i++) if (A[i * TREE_STRIDE + 2] < 0.5) con++;
	const kinds = Array.from({ length: n }, (_, i) => (g.trees.w[i * 3 + 1] >> 16) & 3);
	ok(g.trees.nCon === con && kinds.slice(0, con).every(k => k === 0) && kinds.slice(con).every(k => k > 0), `針葉樹（${con} 本）が先`);
	const e = expandTrees(g), g0 = buildBuildings({ layers: { [TREE_LAYER]: T }, z: 15, x: 0, y: 0 }, origin, { buildings: { layer: "buildings" } });
	ok(e.shade.length === g0.shade.length && !e.trees, `三角形に開くと前と同じ頂点の数（${e.shade.length}）`);
	// 木ごとに（足元・天辺の高さ・樹冠の一番外の半径）を前の経路（経緯度の差）と比べる：並びは違う（針葉樹が先）＝足元の近い木どうしで
	const g1 = buildBuildings({ layers: { [TREE_LAYER]: T }, z: 15, x: 0, y: 0, proj }, origin, { buildings: { layer: "buildings" } });
	const ky = 111320, kx = ky * Math.cos(origin[1] * Math.PI / 180), R = 6371000;
	const trees = (G, toM) => { const m = new Map(); for (let i = 0; i < G.shade.length; i++) { const k = G.anchor[i * 2] + "," + G.anchor[i * 2 + 1]; let r = m.get(k); if (!r) m.set(k, r = { a: toM(G.anchor[i * 2], G.anchor[i * 2 + 1]), h: 0, r: 0 }); const p = toM(G.pos[i * 3], G.pos[i * 3 + 1]); r.h = Math.max(r.h, G.pos[i * 3 + 2] * R); r.r = Math.max(r.r, Math.hypot(p[0] - r.a[0], p[1] - r.a[1])); } return [...m.values()]; };
	const A1 = trees(e, (u, w) => { const o = [0, 0]; ctlLL(ctl, u, w, o); return [o[0] * kx, o[1] * ky]; }), B1 = trees(g1, (x, y) => [x * kx, y * ky]);
	let worst = 0;
	for (const t of A1) { let best = null, bd = Infinity; for (const u of B1) { const d = Math.hypot(t.a[0] - u.a[0], t.a[1] - u.a[1]); if (d < bd) { bd = d; best = u; } } worst = Math.max(worst, bd, Math.abs(t.h - best.h), Math.abs(t.r - best.r)); }
	ok(A1.length === B1.length, `木の数が同じ（${A1.length}）`);
	ok(worst < 0.6, `前の経路と同じ形（ずれ最大 ${worst.toFixed(2)} m）`);
	ok(e.shade.every(v => v >= 6 && v < 7), "開いた頂点も木の印（6 以上 7 未満）");
	ok(treeVertCount(n, g.trees.nCon) === e.shade.length - 0 && /OUT\[o \+ 2u\] = bitcast<u32>\(4\.0 \+ te/.test(treeExpandWgsl()), "GPU で開く計算は同じ頂点の数・同じ印");
}
{   // OSM の木の束（?trees=osm）：点（MultiPoint）の木を、高さ・種類つきの木の層に（高さが無い木は街路樹の目安・同じ所は同じ木）
	const mk = () => ({ [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 0, h: 0 }, geom: { coords: Int32Array.from([100, 200, 300, 400]), ends: [] } }, { type: "Point", props: { kind: 1, h: 9 }, geom: { coords: Int32Array.from([1000, 1000]), ends: [] } }] } });
	const a = mk(), b = mk();
	ok(osmTrees(a, 12, 20797730) && osmTrees(b, 12, 20797730), "OSM の木の層を作る");
	const at = a[TREE_LAYER].features[0].props[TREE_ATTRS], xy = a[TREE_LAYER].features[0].geom.coords;
	ok(xy.length === 6 && xy[0] === 100 && xy[5] === 1000, "点の数と位置がそのまま");
	const S = TREE_STRIDE;
	ok(at[2] === 0 && at[0] >= 8 && at[0] <= 14 && at[S + 2] === 0 && at[2 * S + 2] !== 0 && Math.abs(at[2 * S] - 9) < 1e-6 && at[4] === 1, "針葉樹の印・高さが無い木は 8〜14 m・高さのある木はその高さ");
	ok(at.every((v, i) => v === b[TREE_LAYER].features[0].props[TREE_ATTRS][i]), "同じ所は同じ木");
	ok(!osmTrees({}, 12, 0), "木の層が無いタイルは何もしない");
}
{   // 樹冠の直径（d・点群から）＝横の伸び：8 B の上 6 bit に入り、開いた形の幅になる（d が無い木は前と同じ形）
	const t = { order: 12, npix: 20797730 }, proj = hpxTileProj(t), origin = healpixGrid.origin(t), ctl = hpxTileCtl(proj, origin);
	const mk = d => ({ [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 1, h: 10, d }, geom: { coords: Int32Array.from([2048, 2048]), ends: [] } }] } });
	const width = d => { const o = mk(d); osmTrees(o, 12, t.npix); const g = buildBuildings({ layers: { [TREE_LAYER]: o[TREE_LAYER] }, z: 15, x: 0, y: 0, proj, ctl }, origin, { buildings: { layer: "buildings" } });
		const e = expandTrees(g); let r = 0; const a = [e.anchor[0], e.anchor[1]], p = [0, 0], q = [0, 0]; ctlLL(ctl, a[0], a[1], q);
		for (let i = 0; i < e.shade.length; i++) { ctlLL(ctl, e.pos[i * 3], e.pos[i * 3 + 1], p); r = Math.max(r, Math.hypot((p[0] - q[0]) * 111320 * Math.cos(origin[1] * Math.PI / 180), (p[1] - q[1]) * 111320)); }
		return { r, w: g.trees.w[1] >>> 26 }; };
	const w0 = width(0), w1 = width(12);
	ok(w0.w === 32 && Math.abs(w0.r - 3.8) < 0.3, `直径を知らない木は高さからの形（半径 ${w0.r.toFixed(2)} m）`);
	ok(Math.abs(w1.r - 6) < 0.4, `直径 12 m の木は半径 6 m（${w1.r.toFixed(2)} m・印 ${w1.w}）`);
	{ const o = { [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 1, h: 40 }, geom: { coords: Int32Array.from([2048, 2048]), ends: [] } }] } }; osmTrees(o, 12, t.npix);
		const g = buildBuildings({ layers: { [TREE_LAYER]: o[TREE_LAYER] }, z: 15, x: 0, y: 0, proj, ctl }, origin, { buildings: { layer: "buildings" } }), e = expandTrees(g); let top = 0; for (let i = 0; i < e.shade.length; i++) top = Math.max(top, e.pos[i * 3 + 2]);
		ok(Math.abs((g.trees.w[1] & 255) * 0.25 - 40) < 0.13 && /f32\(w1 & 0xffu\) \* 0\.25/.test(treeExpandWgsl()), "高さ 40 m の木も切らずに持つ（0.25 m 刻み・63.75 m まで）"); }
	ok(/let wd = f32\(select\(wq, 32u, wq == 0u\)\) \/ 32\.0;/.test(treeExpandWgsl()), "GPU で開く計算も横の伸びを読む");
}
{   // 足元の標高（ground・建物と同じ m＋HAB_BIAS）：12 B の 3 語目に入り、開いた頂点の base になる（Kenji 2026-12-25「groundは必要です」）
	const t = { order: 12, npix: 20797730 }, proj = hpxTileProj(t), origin = healpixGrid.origin(t), ctl = hpxTileCtl(proj, origin);
	const o = { [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 1, h: 10, d: 6, ground: 37.5 }, geom: { coords: Int32Array.from([2048, 2048]), ends: [] } }, { type: "Point", props: { kind: 0, h: 10 }, geom: { coords: Int32Array.from([1000, 1000]), ends: [] } }] } };
	osmTrees(o, 12, t.npix);
	const g = buildBuildings({ layers: { [TREE_LAYER]: o[TREE_LAYER] }, z: 15, x: 0, y: 0, proj, ctl }, origin, { buildings: { layer: "buildings" } }), f = new Float32Array(g.trees.w.buffer, g.trees.w.byteOffset, g.trees.w.length);
	ok(f[2] === 0 && f[5] === 37.5 + 20000, `足元の標高は 3 語目（針葉樹＝なし 0・広葉樹＝${f[5] - 20000} m）`);
	const e = expandTrees(g);
	ok(e.base && e.base[0] === 0 && e.base[e.base.length - 1] === 20037.5, "三角形に開くと広葉樹の頂点の base が焼いた足元・ground の無い木は 0");
	{ const o2 = { [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 1, h: 10, ground: "12.5,,40" }, geom: { coords: Int32Array.from([100, 100, 2000, 2000, 3000, 3000]), ends: [] } }] } };
		osmTrees(o2, 12, t.npix); const at = o2[TREE_LAYER].features[0].props[TREE_ATTRS], S = TREE_STRIDE;
		ok(at[5] === 20012.5 && at[S + 5] === 0 && at[2 * S + 5] === 20040, "ground が点の順の文字列なら木ごとの足元（空＝標高の束から）"); }
	ok(/OUT\[o \+ 4u\] = select\(0u, w2, bitcast<f32>\(w2\) > 1\.0\)/.test(treeExpandWgsl()) && /W\[t \* 3u \+ 2u\]/.test(treeExpandWgsl()), "GPU で開く計算も 3 語目を足元に書く");
}
{   // 道に掛かる OSM の木は道の端の外へ（Kenji 2026-12-24「道の上にも生えてる」）
	const sideM = 1000, mPer = 4096 / sideM;
	const own = { [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 1, h: 8 }, geom: { coords: Int32Array.from([2048, 2050, 2048, 3000]), ends: [] } }] },
		roads: { extent: 4096, features: [{ type: "LineString", props: { kind: "major_road" }, geom: { coords: Int32Array.from([0, 2048, 4096, 2048]), ends: [4] } }] } };
	ok(osmTrees(own, 12, 20797730, {}, sideM), "道のあるタイルでも木を作る");
	const xy = own[TREE_LAYER].features[0].geom.coords, need = (5 + 8 * 0.38) * mPer;
	ok(Math.abs(xy[1] - 2048) >= need - 1 && xy[0] === 2048, `道の上の木は道の端（${(need / mPer).toFixed(1)} m）の外へ（ずらした後 ${((xy[1] - 2048) / mPer).toFixed(1)} m）`);
	ok(xy[3] === 3000, "道から離れた木は動かさない");
}
{   // 点群の木（直径を知っている）は幹だけ道の外へ＝並木の樹冠は道に掛かってよい・挟まれても落とさない
	const sideM = 1000, mPer = 4096 / sideM;
	const own = { [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 1, h: 12, d: 10 }, geom: { coords: Int32Array.from([2048, 2048 + 6 * 4]), ends: [] } }] },
		roads: { extent: 4096, features: [{ type: "LineString", props: { kind: "major_road" }, geom: { coords: Int32Array.from([0, 2048, 4096, 2048]), ends: [4] } }] } };
	osmTrees(own, 12, 20797730, {}, sideM);
	const xy = own[TREE_LAYER].features[0].geom.coords;
	ok(xy.length === 2 && Math.abs(xy[1] - 2048) / mPer < 7, `点群の並木は道の端のすぐ外（道の中心から ${(Math.abs(xy[1] - 2048) / mPer).toFixed(1)} m）`);
}
{   // 水の面の上の木は立てない・川の線からは押し出す（Kenji 2026-12-24「なるだけ道や水の上に生やさないで」）
	const sideM = 1000, mPer = 4096 / sideM, sq = (x0, y0, x1, y1) => Int32Array.from([x0, y0, x1, y0, x1, y1, x0, y1, x0, y0]);
	const own = { [OSM_TREE_LAYER]: { extent: 4096, features: [{ type: "Point", props: { kind: 1, h: 8 }, geom: { coords: Int32Array.from([500, 500, 2000, 2000, 3000, 1000]), ends: [] } }] },
		water: { extent: 4096, features: [{ type: "Polygon", props: { kind: "water" }, geom: { coords: sq(0, 0, 1000, 1000), ends: [10] } }, { type: "LineString", props: { kind: "river" }, geom: { coords: Int32Array.from([0, 1000, 4096, 1000]), ends: [4] } }] } };
	ok(osmTrees(own, 12, 20797730, {}, sideM), "水のあるタイルでも木を作る");
	const xy = own[TREE_LAYER].features[0].geom.coords;
	ok(xy.length === 4 && xy[0] === 2000, `水の面の上の木は立てない（残り ${xy.length / 2} 本）`);
	ok(Math.abs(xy[3] - 1000) >= (6 + 8 * 0.38) * mPer - 1, "川の線の上の木は川の端の外へ");
}
if (fails) { console.error(fails + " FAIL"); process.exit(1); }
