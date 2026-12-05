// t-buildings-typed: 建物の組み立て（buildBuildings）を型付き配列へ直に書く版（2026-12-03）が、旧の素直な書き方（number[] へ push）と
// 1 ビットも違わない頂点・陰影・基準点を出す事の検定。穴のある棟・下端（min_height）のある棟・高さの無い棟・HEALPix とメルカトルの両方。
import earcut from "earcut";
import { buildBuildings } from "../src/buildings.ts";
import { decodeMVT, polygons } from "../src/decode.ts";
import { encodeHpxVt, hpxTileGeoms } from "../src/healpixvt.ts";
import { hpxToTileFrame, hpxTileProj, healpixGrid } from "../src/tilegrid.ts";
import { tileLocalToLonLat } from "../src/tile.ts";
import { worldRadiusM } from "../src/camera.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };

// 旧の書き方（2026-12-02 までの buildings.ts と同じ計算・EXAG 1・屋根 1.0／壁 0.76・2026-12-05 から壁は辺の印入り）
function reference({ layers, z, x, y, proj = null }, origin, schema) {
	const B = schema.buildings, src = layers[B.layer], [ox, oy] = origin, R = worldRadiusM();
	const pos = [], shade = [], anchor = [];
	const pjF = proj ? proj.toLonLat(src.extent, 0, 0) : null;
	const toLL = pjF ? (px, py) => { const o = [0, 0]; pjF(px, py, o, 0); return o; } : (px, py) => tileLocalToLonLat(x, y, z, px, py, src.extent);
	for (const f of src.features) {
		const hk = B.heightKey ? +f.props[B.heightKey] : NaN, bk = B.minHeightKey ? +f.props[B.minHeightKey] : NaN;
		const hM = hk > 0 ? hk : B.defaultHeight || 10, h = hM / R, h0 = bk > 0 && bk < hM ? bk / R : 0;
		for (const [flat, holes] of polygons(f.geom)) {
			const nv = flat.length / 2, ll = [];
			for (let i = 0; i < nv; i++) { const [lon, lat] = toLL(flat[i * 2], flat[i * 2 + 1]); ll.push([lon - ox, lat - oy]); }
			const ax = ll[0][0], ay = ll[0][1], tris = earcut(flat, holes, 2);
			for (const i of tris) { pos.push(ll[i][0], ll[i][1], h); shade.push(1); anchor.push(ax, ay); }
			if (h0 > 0) for (const i of tris) { pos.push(ll[i][0], ll[i][1], h0); shade.push(0.76); anchor.push(ax, ay); }
			const rs = [0, ...(holes || []), nv];
			for (let r = 0; r < rs.length - 1; r++) for (let i = rs[r]; i < rs[r + 1]; i++) {
				const j = i + 1 < rs[r + 1] ? i + 1 : rs[r], p0 = ll[i], p1 = ll[j];
				pos.push(p0[0], p0[1], h0, p1[0], p1[1], h0, p1[0], p1[1], h, p0[0], p0[1], h0, p1[0], p1[1], h, p0[0], p0[1], h);
				for (const sh of [10, 12, 32, 10, 32, 30]) { shade.push(sh); anchor.push(ax, ay); }   // 壁の辺の印（2026-12-05・WALL_EDGE＋u×2＋v×20＝描き手が 0.76 と辺の座標へ読み解く）
			}
		}
	}
	return pos.length ? { pos: new Float32Array(pos), shade: new Float32Array(shade), anchor: new Float32Array(anchor) } : null;
}
const same = (a, b) => {
	if (!a || !b) return a === b;
	for (const k of ["pos", "shade", "anchor"]) { const p = a[k], q = b[k]; if (p.length !== q.length) return false; for (let i = 0; i < p.length; i++) if (!Object.is(p[i], q[i])) return false; }
	return true;
};

// 東京の N12 に 1500 棟（5 棟に 1 つは中庭の穴・7 棟に 1 つは下端 3 m・3 棟に 1 つは高さ無し）
const C = [139.767, 35.681], ORDER = 12, tiles = new Map();
let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 1500; i++) {
	const x = C[0] + (rnd() - 0.5) * 0.02, y = C[1] + (rnd() - 0.5) * 0.02, d = 0.0001 + rnd() * 0.0004;
	const rings = [[[x, y], [x + d, y], [x + d, y + d], [x + d / 2, y + d * 1.3], [x, y + d], [x, y]]];
	if (i % 5 === 0) rings.push([[x + d * 0.3, y + d * 0.3], [x + d * 0.3, y + d * 0.6], [x + d * 0.6, y + d * 0.6], [x + d * 0.6, y + d * 0.3], [x + d * 0.3, y + d * 0.3]]);
	const props = {}; if (i % 3) props.height = 5 + i % 40; if (i % 7 === 0) props.min_height = 3;
	for (const t of hpxTileGeoms({ type: "polygon", coords: rings }, ORDER)) (tiles.get(t.npix) ?? tiles.set(t.npix, []).get(t.npix)).push({ type: "polygon", parts: t.parts, props });
}
const schema = { buildings: { layer: "buildings", heightKey: "height", minHeightKey: "min_height", defaultHeight: 10 } };
let n = 0, bad = 0, verts = 0;
for (const [npix, features] of tiles) {
	const t = { order: ORDER, npix }, bytes = encodeHpxVt([{ name: "buildings", features }]);
	const arg = () => ({ layers: hpxToTileFrame(decodeMVT(bytes)), z: 15, x: 0, y: 0, proj: hpxTileProj(t) }), o = healpixGrid.origin(t);
	const A = reference(arg(), o, schema), B = buildBuildings(arg(), o, schema);
	n++; if (!same(A, B)) bad++; verts += B ? B.shade.length : 0;
}
ok(n >= 3 && bad === 0 && verts > 50000, `HEALPix：${n} 枚・${verts} 頂点が旧の書き方と同じ`);
const merc = { layers: decodeMVT(encodeHpxVt([{ name: "buildings", features: [...tiles.values()][0] }])), z: 15, x: 29105, y: 12903 };
const M = buildBuildings(merc, [139.76, 35.68], schema);
ok(M && same(reference(merc, [139.76, 35.68], schema), M), `メルカトル：${M ? M.shade.length : 0} 頂点が旧の書き方と同じ`);
ok(buildBuildings({ layers: { buildings: { extent: 4096, features: [] } }, z: 15, x: 0, y: 0 }, [0, 0], schema) === null, "建物が無ければ null");

if (fails) { console.error(`buildings-typed: ${fails} 件 NG`); process.exit(1); }
console.log("buildings-typed: all passed");
