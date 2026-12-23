// t-hpx-road-cover: 立体の道（橋のメッシュ）の下の道路の線を切り取る（目録の roadCover・2026-12-23・河津七滝ループ橋）
// 守るもの＝①中心線に沿う所だけ切れる（端は残る・切れ目は中心線の端） ②下をくぐる道・トンネル・離れた並行の道は残る ③輪（2 周する道）も消える ④目録の形 ⑤束の重ね：最も細かい段だけ・頼まれた時だけ分ける・名前の写し（roads@base）は残る ⑥倍率の門
// node tests/hpx-road-cover.mjs
import { cutCoveredRoads, parseRoadCover } from "../src/hpx-road-cover.ts";
import { lonLatToNest, lonLatToXYF, cellOf, xyfToLonLat } from "../src/healpix.ts";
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
	const R = cutCoveredRoads(L, O, npix, cover), Q = R.rest, P = parts(Q.features[0]), U = parts(R.covered.features[0]);
	ok(R.covered.features.length === 1 && R.covered.features[0].props.a === 1 && U.length === 1 && Math.hypot(U[0][0][0] - P[0].at(-1)[0], U[0][0][1] - P[0].at(-1)[1]) < 1e-6 && Math.hypot(U[0].at(-1)[0] - P[1][0][0], U[0].at(-1)[1] - P[1][0][1]) < 1e-6, "切り取った線は別の層に残り、両端が残りの線とぴったりつながる");
	ok(P.length === 2 && Q.features[0].props.a === 1, "沿う線は真ん中が抜けて 2 本に（属性は残る）");
	ok(Math.abs(P[0].at(-1)[0] + 56) < 4 && Math.abs(P[1][0][0] - 56) < 4 && Math.abs(P[0][0][0] + 150) < 1 && Math.abs(P[1].at(-1)[0] - 150) < 1, `切れ目＝中心線の端（${P[0].at(-1)[0].toFixed(1)}・${P[1][0][0].toFixed(1)} m）・外の端は元のまま`);
	ok(Q.features.slice(1).every((f, i) => f === L.features[i + 1]), "横切る道・トンネル・20 m 離れた並行の道はそのまま");
	const far = layer(line([[300, 300], [400, 300]])); ok(cutCoveredRoads(far, O, npix, cover) === null, "関係の無い層は分けない");
	ok(cutCoveredRoads(layer(line([[-40, 0], [40, 1]])), O, npix, cover).rest.features.length === 0, "全部が下なら地物ごと無くなる");
}
{
	const ring = Array.from({ length: 81 }, (_, i) => [40 * Math.cos(i * Math.PI / 20), 40 * Math.sin(i * Math.PI / 20)]), c = { r: 7, lines: [ring.map(p => ll(...p))] };
	ok(cutCoveredRoads(layer(line(ring.map(p => [p[0] * 1.05, p[1] * 1.05]))), O, npix, c).rest.features.length === 0, "2 周する輪も消える（2 m のずれ）");
}
{
	ok(!parseRoadCover(null) && !parseRoadCover({ r: 0, lines: [[[0, 0], [1, 1]]] }) && !parseRoadCover({ r: 7, lines: [[[0, 0]]] }) && !parseRoadCover({ r: 7, lines: [["x", "y"]] }), "形の違う目録は無い物とする");
	const i = { minOrder: 12, maxOrder: 12, layers: ["bridges3d"], faces: [] }; ok(checkHpxVtIndex({ ...i, roadCover: cover }).roadCover?.r === 7 && !("roadCover" in checkHpxVtIndex({ ...i, roadCover: 1 })), "目録が roadCover を通す");
	const src = (maxOrder, layers, mk, extra = {}) => ({ index: async () => ({ minOrder: 4, maxOrder, extent: E, layers, faces: [{ face: cell.face, file: "f.pmtiles", tiles: 1, bytes: 1 }], ...extra }), raw: async () => null, nearest: async () => null, tile: async () => mk() });
	const base = src(12, ["roads"], () => ({ roads: layer(line([[-40, 0], [40, 0]])) })), br = src(12, ["bridges3d"], () => ({ bridges3d: layer() }), { roadCover: cover });
	const need = new Set(["roads", "roads@base", "roads@covered"]), c = combineHpxVtSources(base, br);
	const t = await c.tile(O, npix, null, need), t2 = await c.tile(O, npix, null, new Set(["roads"])), t3 = await c.tile(10, Math.floor(npix / 16), null, need), t4 = await c.tile(O, npix);
	ok(t.roads.features.length === 0 && t["roads@covered"].features.length === 1 && t["roads@base"].features.length === 1, "重ね：線は roads@covered へ移り、名前の写し（roads@base）は残る");
	ok([t2, t4].every(q => q.roads.features.length === 1 && !q["roads@covered"]), "roads@covered を頼まない読み（この層を持たない style）では線を切らない");
	ok(t3.roads.features.length === 1, "粗い段（橋を描かない遠景）では分けない");
}
{
	const { viewZoomHidden } = await import("../src/paintzoom.ts");
	ok(!viewZoomHidden({ vx: 16.5 }, 13.5, 0) && !viewZoomHidden({ vx: 16.5 }, 16.4, 1) && viewZoomHidden({ vx: 16.5 }, 16.5, 0) && !viewZoomHidden({}, 20, 0) && !viewZoomHidden(null, 5, 0) && viewZoomHidden({ vz: 14 }, 13.9, 0) && !viewZoomHidden({ vz: 14 }, 14, 0), "倍率の門：vx 以上で隠す・vz 未満で隠す・無ければいつも描く");
}
if (fails) { console.error(fails + " FAIL"); process.exit(1); }
