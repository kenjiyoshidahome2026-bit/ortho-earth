// 3 次元のメッシュの建物（mlt-mesh・PLATEAU LOD2 の試し・2026-12-06）の検定。node packages/tile-formats/tests/t-mlt-mesh.mjs
//  ① 書いた層が公式の解読器（@maplibre/mlt）で解け、decodeMLT が geom.mesh（z・tris）を返す  ② 普通の層と同じタイルに連結できる
//  ③ 経緯度と高さのメッシュ → タイルへ分ける（mesh-tiles）→ MLT → 解読 → タイルの枠 → buildBuildings が、元の位置（10 cm 以内）と高さ（1 cm 以内）の三角形を返す
import assert from "node:assert/strict";
import { register } from "node:module";
register("../src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../src/mlt.ts");
const { encodeMltMeshLayer, splitMltMeshes, Z_UNIT_M } = await import("../src/mlt-mesh.ts");
const { decodeTile: decodeLib, encodeTile } = await import("@maplibre/mlt");
const { meshToHpxTiles, meshComponents } = await import("../../ortho-core/scripts/lib/mesh-tiles.mjs");
const { hpxToTileFrame, hpxTileProj } = await import("../../ortho-core/src/tilegrid.ts");
const { buildBuildings, meshShadeDecode } = await import("../../ortho-core/src/buildings.ts");
// 表から見た明るさ（陰影は 2 + 基準 + 日差しの符号化＝裏から見ると日差しが逆・2026-12-07 両面の陰影）
const seen = (a, back = false) => { if (a < 2) return a; const [b, s] = meshShadeDecode(a); return +(b + (back ? -s : s)).toFixed(4); };

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("  ✔", name); };

const A = { xy: Int32Array.from([0, 0, 100, 0, 100, 100, 0, 100, 50, 50]), z: Int32Array.from([1000, 1000, 1000, 1000, 1500]), tris: Uint32Array.from([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]) };
const B = { xy: Int32Array.from([-5, 7, 20000, 3, 20, -40]), z: Int32Array.from([0, -3, 70000]), tris: Uint32Array.from([0, 1, 2]) };
t("公式の解読器で解ける・decodeMLT が mesh を返す（1 棟・2 棟・頂点が奇数個）", () => {
	for (const set of [[A, B], [A], [B]]) {
		const b = encodeMltMeshLayer("buildings", 16384, set);
		const ft = decodeLib(b)[0];
		assert.equal(ft.name, "buildings"); assert.equal(ft.extent, 16384); assert.equal(ft.geometryVector.numGeometries, set.length);
		const L = decodeMLT(b).buildings;
		assert.equal(L.features.length, set.length);
		set.forEach((m, i) => { const g = L.features[i].geom; assert.equal(L.features[i].type, "Polygon"); assert.deepEqual([...g.coords], [...m.xy]); assert.deepEqual([...g.mesh.z], [...m.z]); assert.deepEqual([...g.mesh.tris], [...m.tris]); assert.equal(g.mesh.unit, Z_UNIT_M); assert.deepEqual(g.ends, [m.xy.length]); });
	}
});
t("普通の層と同じタイルに連結できる・need で選べる", () => {
	const plain = encodeTile([{ name: "roads", extent: 4096, features: [{ geometry: { type: "LineString", coordinates: [[0, 0], [10, 10]] }, properties: { kind: "path" } }] }]);
	const mesh = encodeMltMeshLayer("buildings", 16384, [A]);
	const tile = new Uint8Array(plain.length + mesh.length); tile.set(plain); tile.set(mesh, plain.length);
	const d = decodeMLT(tile);
	assert.equal(d.roads.features[0].type, "LineString"); assert.ok(!d.roads.features[0].geom.mesh); assert.ok(d.buildings.features[0].geom.mesh);
	assert.deepEqual(Object.keys(decodeMLT(tile, new Set(["roads"]))), ["roads"]);
});
t("三角形分割済みの普通の面（z の無い GpuVector）はメッシュにしない", () => {
	// 頂点の列の長さが約束（2N + 2·ceil(N/2)）と違えば mesh を付けない：公式の符号化器は三角形を書かないので、解読器の口（splitMltMeshes）で確かめる
	assert.equal(splitMltMeshes(1, new Int32Array(8), new Uint32Array(6), new Uint32Array([0, 2]), new Uint32Array([0, 4])), null);
});

// 切妻屋根の家（新宿・10 m × 6 m・軒 6 m・棟 9 m）と箱（40 m 北・高さ 30 m）
const LON = 139.6917, LAT = 35.6895, mx = 111320 * Math.cos(LAT * Math.PI / 180), my = 111320;
const lon = [], lat = [], h = [], idx = [];
const V = (e, nn, u) => { lon.push(LON + e / mx); lat.push(LAT + nn / my); h.push(u); return h.length - 1; };
const quad = (a, b, c, d) => idx.push(a, b, c, a, c, d);
{	// 家：壁ごと・屋根ごとに頂点を持つ（位置で束ねる前＝PLQ と同じく面ごとに別の頂点）
	const P = (e, nn, u) => V(e, nn, u);
	quad(P(0, 0, 0), P(10, 0, 0), P(10, 0, 6), P(0, 0, 6)); quad(P(10, 6, 0), P(0, 6, 0), P(0, 6, 6), P(10, 6, 6));
	idx.push(P(0, 0, 6), P(0, 6, 6), P(0, 3, 9)); quad(P(0, 6, 0), P(0, 0, 0), P(0, 0, 6), P(0, 6, 6));
	idx.push(P(10, 6, 6), P(10, 0, 6), P(10, 3, 9)); quad(P(10, 0, 0), P(10, 6, 0), P(10, 6, 6), P(10, 0, 6));
	quad(P(0, 0, 6), P(10, 0, 6), P(10, 3, 9), P(0, 3, 9)); quad(P(10, 6, 6), P(0, 6, 6), P(0, 3, 9), P(10, 3, 9));
	const b = [[0, 40], [8, 40], [8, 48], [0, 48]];
	for (let i = 0; i < 4; i++) { const p = b[i], q = b[(i + 1) % 4]; quad(P(p[0], p[1], 0), P(q[0], q[1], 0), P(q[0], q[1], 30), P(p[0], p[1], 30)); }
	quad(P(0, 40, 30), P(8, 40, 30), P(8, 48, 30), P(0, 48, 30));
}
const src = { lon: Float64Array.from(lon), lat: Float64Array.from(lat), h: Float64Array.from(h), idx: Uint32Array.from(idx) };
t("位置で束ねて棟に分ける（家と箱＝2 棟）", () => { const c = meshComponents(src.lon, src.lat, src.h, src.idx); assert.equal(c.comps.length, 2); });
t("焼く → MLT → 解読 → 組み立て：位置 10 cm・高さ 1 cm 以内・屋根と壁の陰影", () => {
	const ORDER = 13, EXT = 16384, { tiles, stats } = meshToHpxTiles(src, ORDER, EXT);
	assert.equal(stats.buildings, 2); assert.equal(stats.tris, src.idx.length / 3); assert.equal(stats.offFace, 0);
	assert.ok(stats.verts < src.lon.length, "位置で束ねて頂点が減る");
	let nTri = 0; const got = [];
	for (const [npix, meshes] of tiles) {
		const data = hpxToTileFrame(decodeMLT(encodeMltMeshLayer("buildings", EXT, meshes)));
		const origin = [LON, LAT], g = buildBuildings({ layers: data, z: 15, x: 0, y: 0, proj: hpxTileProj({ order: ORDER, npix }) }, origin, { buildings: { layer: "buildings", heightKey: "height" } });
		assert.ok(g);
		for (let i = 0; i < g.shade.length; i++) got.push([g.pos[3 * i] * mx, g.pos[3 * i + 1] * my, g.pos[3 * i + 2] * 6371000, seen(g.shade[i])]);
		nTri += g.shade.length / 3;
		for (let i = 0; i < g.shade.length; i++) assert.ok(Math.hypot(g.anchor[2 * i] * mx, g.anchor[2 * i + 1] * my) < 60, "基準点は棟の中");
	}
	assert.equal(nTri, src.idx.length / 3);
	// 元の頂点はどれも、焼いた頂点のどれかと 10 cm・1 cm 以内
	for (let i = 0; i < src.lon.length; i++) {
		const e = (src.lon[i] - LON) * mx, nn = (src.lat[i] - LAT) * my;
		assert.ok(got.some(p => Math.hypot(p[0] - e, p[1] - nn) < 0.1 && Math.abs(p[2] - src.h[i]) < 0.011), `頂点 ${i}（${e.toFixed(2)}, ${nn.toFixed(2)}, ${src.h[i]}）`);
	}
	const roofFlat = got.filter(p => Math.abs(p[2] - 30) < 0.02 && p[3] > 0.999), ridge = got.filter(p => Math.abs(p[2] - 9) < 0.02);
	assert.ok(roofFlat.length >= 6, "箱の屋根は明るさ 1"); assert.ok(ridge.length > 0);
	// 同じ壁（箱の南面・y＝40 m・鉛直）の 2 枚の三角形は同じ明るさ（法線の符号の誤差で明暗に割れない）
	const tri = []; for (let i = 0; i < got.length; i += 3) tri.push(got.slice(i, i + 3));
	const wallS = tri.filter(t3 => t3.every(p => Math.abs(p[1] - 40) < 0.05 && p[0] > -0.1 && p[0] < 8.1));
	assert.equal(wallS.length, 2); assert.equal(wallS[0][0][3], wallS[1][0][3], "南の壁の 2 枚は同じ明るさ");
	const wallN = tri.filter(t3 => t3.every(p => Math.abs(p[1] - 48) < 0.05 && p[0] > -0.1 && p[0] < 8.1 && p[2] < 30.5) && !t3.every(p => Math.abs(p[2] - 30) < 0.02));
	assert.equal(wallN.length, 2); assert.equal(wallN[0][0][3], wallN[1][0][3]); assert.ok(wallN[0][0][3] < wallS[0][0][3], "南の壁は北の壁より明るい（巻きを内向きに揃えた後の光＝北を向いたカメラから見える面が明るい）");
	const sh = new Set(got.map(p => p[3].toFixed(3))); assert.ok(sh.size >= 5, "面の向きで明るさが分かれる"); for (const p of got) assert.ok(p[3] > 0.55 && p[3] <= 1.001, `明るさ ${p[3]}`);
});
t("足形の層（buildings）とメッシュの層（buildings3d）が同じタイルに在れば両方を描く", () => {
	const ORDER = 13, EXT = 16384, { tiles } = meshToHpxTiles(src, ORDER, EXT), [[npix, meshes]] = [...tiles].slice(0, 1);
	const foot = encodeTile([{ name: "buildings", extent: EXT, features: [{ geometry: { type: "Polygon", coordinates: [[[100, 100], [400, 100], [400, 400], [100, 400]]] }, properties: { height: 12 } }] }]);
	const mesh = encodeMltMeshLayer("buildings3d", EXT, meshes), tile = new Uint8Array(foot.length + mesh.length); tile.set(foot); tile.set(mesh, foot.length);
	const schema = { buildings: { layer: "buildings", heightKey: "height" } }, proj = hpxTileProj({ order: ORDER, npix }), origin = [LON, LAT];
	const both = buildBuildings({ layers: hpxToTileFrame(decodeMLT(tile)), z: 15, x: 0, y: 0, proj }, origin, schema);
	const onlyMesh = buildBuildings({ layers: hpxToTileFrame(decodeMLT(mesh)), z: 15, x: 0, y: 0, proj }, origin, schema);
	const onlyFoot = buildBuildings({ layers: hpxToTileFrame(decodeMLT(foot)), z: 15, x: 0, y: 0, proj }, origin, schema);
	assert.equal(both.shade.length, onlyMesh.shade.length + onlyFoot.shade.length);
	assert.ok(onlyFoot.shade.length > 0 && onlyMesh.shade.length > 0);
});
t("橋梁の層（bridges3d）も建物のメッシュと並べて描く", () => {
	const ORDER = 13, EXT = 16384, { tiles } = meshToHpxTiles(src, ORDER, EXT), [[npix, meshes]] = [...tiles].slice(0, 1);
	const a = encodeMltMeshLayer("buildings3d", EXT, meshes), b = encodeMltMeshLayer("bridges3d", EXT, meshes), tile = new Uint8Array(a.length + b.length); tile.set(a); tile.set(b, a.length);
	const schema = { buildings: { layer: "buildings" } }, proj = hpxTileProj({ order: ORDER, npix }), origin = [LON, LAT];
	const both = buildBuildings({ layers: hpxToTileFrame(decodeMLT(tile)), z: 15, x: 0, y: 0, proj }, origin, schema);
	const one = buildBuildings({ layers: hpxToTileFrame(decodeMLT(b)), z: 15, x: 0, y: 0, proj }, origin, schema);
	assert.ok(one.shade.length > 0); assert.equal(both.shade.length, 2 * one.shade.length);
});
t("巻きが逆の棟も同じ明るさ（Kenji 2026-12-06「時折、少し暗いものが混じります」）", () => {
	const ORDER = 13, EXT = 16384, shades = (idx, back) => { const out = [];
		for (const [npix, meshes] of meshToHpxTiles({ ...src, idx }, ORDER, EXT).tiles) { const g = buildBuildings({ layers: hpxToTileFrame(decodeMLT(encodeMltMeshLayer("buildings3d", EXT, meshes))), z: 15, x: 0, y: 0, proj: hpxTileProj({ order: ORDER, npix }) }, [LON, LAT], { buildings: { layer: "buildings" } }); for (let i = 0; i < g.shade.length; i += 3) out.push(+seen(g.shade[i], back).toFixed(3)); }
		return out.sort((a, b) => a - b); };
	const rev = Uint32Array.from(src.idx); for (let i = 0; i < rev.length; i += 3) { const k = rev[i + 1]; rev[i + 1] = rev[i + 2]; rev[i + 2] = k; }
	const a = shades(Uint32Array.from(src.idx), false), b = shades(rev, false);   // 焼く側（orientOutward）が巻きを外向きにそろえる＝同じ明るさ
	assert.ok(new Set(a).size >= 5); assert.deepEqual(b, a);
});
t("出どころの列 source：公式の解読器で棟ごとに読める・ground と並ぶ・形は変わらない", () => {
	const ms = [0, 1, 2, 3].map(k => ({ xy: Int32Array.from([k, 0, k + 9, 0, k, 9]), z: Int32Array.from([0, 5, k]), tris: Uint32Array.from([0, 1, 2]) })), source = ["plateau", "tokyo-lidar+plateau", "plateau", "国土地理院"], ground = [1, 2.5, -3, 0];
	for (const deltaIndex of [false, true]) for (const g of [ground, null]) {
		const f = decodeMLT(encodeMltMeshLayer("buildings3d", 16384, ms, g, { deltaIndex, source })).buildings3d.features;
		assert.deepEqual(f.map(q => q.props.source), source); assert.deepEqual(f.map(q => q.props.ground), g ?? [undefined, undefined, undefined, undefined]); f.forEach((q, i) => { assert.deepEqual([...q.geom.coords], [...ms[i].xy]); assert.deepEqual([...q.geom.mesh.z], [...ms[i].z]); });
	}
	assert.throws(() => encodeMltMeshLayer("x", 16384, ms, ground, { source: ["a"] }), /source length/);
});
console.log(`t-mlt-mesh: ${n} 件 OK`);
