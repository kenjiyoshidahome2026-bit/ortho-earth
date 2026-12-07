// t-buildings-typed: 建物の組み立て（buildBuildings）を型付き配列へ直に書く版（2026-12-03）が、旧の素直な書き方（number[] へ push）と
// 1 ビットも違わない頂点・陰影・基準点を出す事の検定。穴のある棟・下端（min_height）のある棟・高さの無い棟・HEALPix とメルカトルの両方。
import earcut from "earcut";
import { buildBuildings, meshShadeDecode } from "../src/buildings.ts";
import { decodeMVT, polygons } from "../src/decode.ts";
import { encodeHpxVt, hpxTileGeoms } from "../src/healpixvt.ts";
import { hpxToTileFrame, hpxTileProj, healpixGrid } from "../src/tilegrid.ts";
import { tileLocalToLonLat } from "../src/tile.ts";
import { worldRadiusM } from "../src/camera.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };

// 旧の書き方（2026-12-02 までの buildings.ts と同じ計算・EXAG 1・屋根 1.0／壁 0.76・2026-12-05 から壁は辺の印入り＝比べる時は 0.76 に読み解く）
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
				for (let k = 0; k < 6; k++) { shade.push(0.76); anchor.push(ax, ay); }
			}
		}
	}
	return pos.length ? { pos: new Float32Array(pos), shade: new Float32Array(shade), anchor: new Float32Array(anchor) } : null;
}
const same = (a, b) => {
	if (!a || !b) return a === b;
	const wall = v => v >= 5 ? Math.fround(0.76) : v;   // 壁の辺の印（2026-12-05・WALL_EDGE＋2k）は描き手が 0.76 へ読み解く＝陰影として同じ
	for (const k of ["pos", "shade", "anchor"]) { const p = a[k], q = b[k]; if (p.length !== q.length) return false; for (let i = 0; i < p.length; i++) if (!Object.is(k === "shade" ? wall(p[i]) : p[i], k === "shade" ? wall(q[i]) : q[i])) return false; }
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

// 壁の辺の印：縦の輪郭線は外形の角（折れ 25° 超）だけ＝四角の壁は両端とも角・32 角形（丸い外形）の壁は角なし
{
	const wallFlags = (ring) => {
		const t = { order: ORDER, npix: 0 }; let got = null;
		for (const g of hpxTileGeoms({ type: "polygon", coords: [ring] }, ORDER)) { const tt = { order: ORDER, npix: g.npix }, bytes = encodeHpxVt([{ name: "buildings", features: [{ type: "polygon", parts: g.parts, props: { height: 20 } }] }]); got = buildBuildings({ layers: hpxToTileFrame(decodeMVT(bytes)), z: 15, x: 0, y: 0, proj: hpxTileProj(tt) }, healpixGrid.origin(tt), schema); break; }
		const ks = []; for (const v of got?.shade ?? []) if (v >= 5) ks.push(Math.round((v - 10) / 2)); return ks;
	};
	const x = C[0], y = C[1], d = 0.0003, sq = [[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]];
	const circ = []; for (let i = 0; i <= 32; i++) { const a = i / 32 * 2 * Math.PI; circ.push([x + d * Math.cos(a), y + d * Math.sin(a) * 0.81]); }
	const S = wallFlags(sq), R = wallFlags(circ);
	ok(S.length > 0 && S.every(k => (k & 12) === 12), `四角の壁は両端が角（${S.length} 頂点）`);
	ok(R.length > 0 && R.every(k => (k & 12) === 0), `丸い外形の壁は角なし＝縦の線を出さない（${R.length} 頂点）`);
	ok([...S, ...R].every(k => k >= 0 && k <= 15), "印は 0〜15 の整数");
}

// メッシュの建物（PLATEAU LOD2）：陰影は明るさと光の分（meshShade）。見えている側の面の向きで光が当たる＝巻きが逆の三角形は裏から見えるので、
//   シェーダが光の分を裏返す（front_facing）。巻きが混ざっていても・全部逆でも、外から見た陰影は同じ（Kenji 2026-12-07「時たま黒い面」「まだ完全じゃない」）・光は南西の上空から
{
	// 立方体（タイル内の座標 2000〜2100・高さ 0〜30 m）。頂点 0〜3＝下（北西・北東・南東・南西：タイルの y は下＝南へ）、4〜7＝上
	const xy = [2000, 2000, 2100, 2000, 2100, 2100, 2000, 2100], coords = [...xy, ...xy], zs = [0, 0, 0, 0, 30, 30, 30, 30];
	const quads = [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]];   // 下・上・北・東・南・西（外向き）
	const tris = []; for (const [a, b, c, d] of quads) tris.push(a, b, c, a, c, d);
	const flipped = new Set([1, 4, 7, 9]);
	const flipSome = tris.slice(); for (const t of flipped) { const i = t * 3; [flipSome[i + 1], flipSome[i + 2]] = [flipSome[i + 2], flipSome[i + 1]]; }   // 下・北・東・南の 1 枚ずつを裏返す
	const tileOf = tr => ({ layers: { buildings3d: { extent: 4096, features: [{ props: {}, geom: { type: 3, coords: new Float64Array(coords), mesh: { z: new Float64Array(zs), tris: new Uint32Array(tr), unit: 1 } } }] } }, z: 15, x: 29105, y: 12903 });
	// 外から見た陰影：表から見える三角形は 明るさ＋光、裏から見える（巻きが逆）三角形は 明るさ−光
	const seen = (tr, back) => { const g = buildBuildings(tileOf(tr), [139.76, 35.68], schema); return g ? [...g.shade].filter((_, i) => i % 3 === 0).map((v, t) => { const [b, s] = meshShadeDecode(v); return Math.round((b + (back(t) ? -s : s)) * 1000) / 1000; }) : null; };
	const A = seen(tris, () => false), B = seen(flipSome, t => flipped.has(t)), R = seen([...tris].reverse(), () => true);
	ok(A && A.length === 12, "立方体：12 枚の三角形");
	ok(A && B && A.every((v, i) => v === B[i]), `一部の巻きが逆でも外から見た陰影は同じ（${JSON.stringify(A)} / ${JSON.stringify(B)}）`);
	const face = k => A[k * 2];   // 面ごとの最初の三角形
	ok(face(4) > face(2) && face(5) > face(3), `南の壁は北より・西の壁は東より明るい（南 ${face(4)} 北 ${face(2)} 西 ${face(5)} 東 ${face(3)}）`);
	ok(R && R.slice().reverse().every((v, i) => v === A[i]), "全部裏返しても外から見た陰影は同じ");
	ok(face(0) === 1 && face(1) === 1, `屋根と底は 1（${face(1)}・${face(0)}）`);
}

if (fails) { console.error(`buildings-typed: ${fails} 件 NG`); process.exit(1); }
console.log("buildings-typed: all passed");
