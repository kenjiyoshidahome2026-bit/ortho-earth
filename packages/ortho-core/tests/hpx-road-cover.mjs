// t-hpx-road-cover: 立体の道（橋のメッシュ）の下の道路の線を切り取る（目録の roadCover・2026-12-23・河津七滝ループ橋）
// 守るもの＝①中心線に沿う所だけ切れる（端は残る・切れ目は中心線の端） ②下をくぐる道・トンネル・離れた並行の道は残る ③輪（2 周する道）も消える ④目録の形 ⑤束の重ね：最も細かい段だけ・名前の写し（roads@base）は残る
// node tests/hpx-road-cover.mjs
import { cutCoveredRoads, parseRoadCover } from "../src/hpx-road-cover.ts";
import { lonLatToNest, lonLatToXYF, cellOf, xyfToLonLat } from "../src/healpix.ts";
import { buildBuildings, meshShade } from "../src/buildings.ts";
import { BUILDING_WGSL } from "../src/gpu/wgsl.ts";
import { combineHpxVtSources, checkHpxVtIndex } from "../src/healpix-vt-src.ts";
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const O = 12, C = [138.939, 34.7918], npix = lonLatToNest(...C, O), cell = cellOf(O, npix), E = 4096, KX = 111320 * Math.cos(C[1] * Math.PI / 180), KY = 110950;
const ll = (e, n) => [C[0] + e / KX, C[1] + n / KY], px = (e, n) => { const q = lonLatToXYF(...ll(e, n)); return [(q.x * 2 ** O - cell.ix) * E, (q.y * 2 ** O - cell.iy) * E].map(Math.round); };
const back = (x, y) => { const q = xyfToLonLat(cell.face, (cell.ix + x / E) / 2 ** O, (cell.iy + y / E) / 2 ** O); return [(q[0] - C[0]) * KX, (q[1] - C[1]) * KY]; };
const line = (pts, props = {}) => ({ type: "LineString", props, id: undefined, geom: { coords: Int32Array.from(pts.flatMap(p => px(...p))), ends: [pts.length * 2] } });
const layer = (...features) => ({ extent: E, features });
const parts = f => { const o = []; let s = 0; for (const e of f.geom.ends) { const q = []; for (let i = s; i < e; i += 2) q.push(back(f.geom.coords[i], f.geom.coords[i + 1])); o.push(q); s = e; } return o; };
const cover = { r: 7, lines: [[ll(-50, 0), ll(0, 0), ll(50, 0)]] };
{
	const L = layer(line([[-150, 3], [150, 3]], { a: 1 }), line([[0, -80], [0, 80]]), line([[-150, 2], [150, 2]], { is_tunnel: true }), line([[-150, 20], [150, 20]]));
	const Q = cutCoveredRoads(L, O, npix, cover), P = parts(Q.features[0]);
	ok(Q !== L && P.length === 2 && Q.features[0].props.a === 1, "沿う線は真ん中が抜けて 2 本に（属性は残る）");
	ok(Math.abs(P[0].at(-1)[0] + 56) < 4 && Math.abs(P[1][0][0] - 56) < 4 && Math.abs(P[0][0][0] + 150) < 1 && Math.abs(P[1].at(-1)[0] - 150) < 1, `切れ目＝中心線の端（${P[0].at(-1)[0].toFixed(1)}・${P[1][0][0].toFixed(1)} m）・外の端は元のまま`);
	ok(Q.features.slice(1).every((f, i) => f === L.features[i + 1]), "横切る道・トンネル・20 m 離れた並行の道はそのまま");
	const cv = []; cutCoveredRoads(L, O, npix, cover, cv); const V = cv.length === 1 ? parts(cv[0]) : [];
	ok(V.length === 1 && cv[0].props.a === 1 && Math.abs(V[0][0][0] - P[0].at(-1)[0]) < 0.1 && Math.abs(V[0].at(-1)[0] - P[1][0][0]) < 0.1, "切り取った区間は別に残り、両端が残した線の切れ目と合う");
	const far = layer(line([[300, 300], [400, 300]])); ok(cutCoveredRoads(far, O, npix, cover) === far, "関係の無い層は同じ物を返す");
	ok(cutCoveredRoads(layer(line([[-40, 0], [40, 1]])), O, npix, cover).features.length === 0, "全部が下なら地物ごと無くなる");
}
{
	const ring = Array.from({ length: 81 }, (_, i) => [40 * Math.cos(i * Math.PI / 20), 40 * Math.sin(i * Math.PI / 20)]), c = { r: 7, lines: [ring.map(p => ll(...p))] };
	ok(cutCoveredRoads(layer(line(ring.map(p => [p[0] * 1.05, p[1] * 1.05]))), O, npix, c).features.length === 0, "2 周する輪も消える（2 m のずれ）");
}
{
	ok(!parseRoadCover(null) && !parseRoadCover({ r: 0, lines: [[[0, 0], [1, 1]]] }) && !parseRoadCover({ r: 7, lines: [[[0, 0]]] }) && !parseRoadCover({ r: 7, lines: [["x", "y"]] }), "形の違う目録は無い物とする");
	const i = { minOrder: 12, maxOrder: 12, layers: ["bridges3d"], faces: [] }; ok(checkHpxVtIndex({ ...i, roadCover: cover }).roadCover?.r === 7 && !("roadCover" in checkHpxVtIndex({ ...i, roadCover: 1 })), "目録が roadCover を通す");
	const src = (maxOrder, layers, mk, extra = {}) => ({ index: async () => ({ minOrder: 4, maxOrder, extent: E, layers, faces: [{ face: cell.face, file: "f.pmtiles", tiles: 1, bytes: 1 }], ...extra }), raw: async () => null, nearest: async () => null, tile: async () => mk() });
	const base = src(12, ["roads"], () => ({ roads: layer(line([[-40, 0], [40, 0]])) })), br = src(12, ["bridges3d"], () => ({ bridges3d: layer() }), { roadCover: cover });
	const t = await combineHpxVtSources(base, br).tile(O, npix), t2 = await combineHpxVtSources(base, br).tile(O, npix, null, new Set(["roads"])), t3 = await combineHpxVtSources(base, br).tile(10, Math.floor(npix / 16));
	ok(t.roads.features.length === 0 && t["roads@base"].features.length === 1, "重ね：線は消え、名前の写し（roads@base）は残る");
	ok(t2.roads.features.length === 0, "橋の層を頼まない読み（道だけ）でも消える");
	ok(t.roads2d?.features.length === 1 && t2.roads2d?.features.length === 1 && !t3.roads2d, "切り取った線は層 roads2d に入る（粗い段には無い）");
	ok(t3.roads.features.length === 1, "粗い段（橋を描かない遠景）では消さない");
}
{
	// 橋のメッシュは道の線と一緒に：建物の層を頼まない普通のタイル（段飛ばしの束の kind "e"）に入り、建物だけの取り足し（kind "b"）には入らない
	const mesh = { type: "Polygon", props: {}, geom: { coords: Int32Array.from([0, 0, 100, 0, 0, 100]), ends: [6], mesh: { z: Int32Array.from([0, 0, 100]), tris: Uint32Array.from([0, 1, 2]), unit: 0.1 } } };
	const src = (layers, mk, extra = {}) => ({ index: async () => ({ minOrder: 4, maxOrder: 12, extent: E, layers, faces: [{ face: cell.face, file: "f.pmtiles", tiles: 1, bytes: 1 }], ...extra }), raw: async () => null, nearest: async () => null, tile: async () => mk() });
	const s = combineHpxVtSources(src(["roads"], () => ({ roads: layer(line([[-40, 0], [40, 0]])) })), [src(["buildings", "bridges3d"], () => ({ bridges3d: layer(mesh) })), src(["bridges3d"], () => ({ bridges3d: layer(mesh) }), { roadCover: cover })]);
	const names = await s.layerNames(), e = await s.tile(O, npix, null, new Set(["roads", "roads3d"])), b = await s.tile(O, npix, null, new Set(["buildings", "bridges3d"]));
	ok(names.includes("roads3d") && names.includes("bridges3d"), "層の一覧に立体の道の層（roads3d）が出る");
	ok(e.roads3d?.features.length === 1 && e.roads.features.length === 0, "道のタイルに橋が付く（線は切れている）");
	ok(!b.roads3d && b.bridges3d.features.length === 1, "建物だけの取り足しには付かない（PLATEAU の橋梁はそのまま）");
	const sh = l => buildBuildings({ layers: { [l]: layer(mesh) }, z: 15, x: 0, y: 0 }, [0, 0], { buildings: { layer: "buildings" } }).shade[0], a = sh("roads3d");
	ok(a >= 3 && a < 4 && Math.abs(a - 1 - sh("bridges3d")) < 1e-6 && meshShade(1, 1) < 3, "立体の道の頂点は 3 以上 4 未満の印（建物・PLATEAU の橋梁は 3 未満のまま）");
	ok(/let stand = a_shade >= 3\.0 && a_shade < 4\.0;/.test(BUILDING_WGSL) && /1\.0, stand( \|\| tree)?( \|\| pw)?\)/.test(BUILDING_WGSL), "シェーダは印の頂点を平らにしない");
	ok(/if \(stand && F\.fineP\.z < 0\.0\) \{ bk = 0\.0; \}/.test(BUILDING_WGSL) && /let thr = abs\(F\.fineP\.z\)/.test(BUILDING_WGSL), "引いた視点（下限が負）では印の頂点だけ描かない");
}
if (fails) { console.error(fails + " FAIL"); process.exit(1); }
