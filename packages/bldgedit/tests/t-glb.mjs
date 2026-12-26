// GLB の往復の検定：書く → 読む → 元の場所に戻る。よその道具が付ける変換（回転・行列・入れ子・量子化・鏡）と、読めない物の断り方
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
const B = await import("../src/index.ts"), { readGlb: coreRead } = await import("../../ortho-core/scripts/glb-equaltiles.mjs");
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m ?? ""} ${a} ≠ ${b}`), f = B.tileFrame(12, B.tileAt(12, 139.767, 35.681)), sq = (x, y, s) => [[[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]]];
const vol = m => { let v = 0; for (let i = 0; i < m.t.length; i += 3) { const [a, b, c] = [0, 1, 2].map(k => m.p.slice(3 * m.t[i + k], 3 * m.t[i + k] + 3)); v += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]); } return v / 6; };
const house = B.buildRoof(sq(300, -200, 12), { kind: "gable", eave: 6, rise: 3 }, 21), part = { ...B.buildBox(sq(303, -197, 2), 11, 22, 8) }, [lon, lat] = f.toLonLat(306, -194), anchor = { lon, lat, ground: 21, order: 12, npix: f.npix, sha: "a".repeat(64) };
const glb = B.writeGlb([{ id: "buildings3d|7", mesh: house }, { id: "buildings3d|8", mesh: part }], f, anchor, "出典"), r = B.readGlb(glb);
assert.deepEqual(r.anchor, anchor); assert.deepEqual(r.parts.map(p => p.id), ["buildings3d|7", "buildings3d|8"]); assert.equal(r.textured, false);
const back = r.parts.map((p, i) => B.placeAtAnchor(p.mesh, f, r.anchor, [21, 22][i])); assert.ok(B.sameShape(back[0], house, 0.001)); assert.ok(B.sameShape(back[1], part, 0.001)); near(vol(back[0]), vol(house), 0.05, "向きと体積"); assert.equal(back[1].ground, 22);
assert.ok(!B.sameShape(B.placeMesh(house, 0.05, 0), house));
const c = coreRead(Buffer.from(glb)); assert.equal(c.nodes.length, 2, "本体の読み手（glb-equaltiles）でも読める"); near(Math.min(...c.pos.filter((_, i) => i % 3 === 2)), 0, 1e-6);

// 中の JSON を書き換えて、よその書き出しをまねる
const edit = fn => { const v = new DataView(glb.buffer), jl = v.getUint32(12, true), J = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jl))), bin = glb.slice(28 + jl), nb = fn(J, bin) ?? bin; let s = JSON.stringify(J); while (Buffer.byteLength(s) % 4) s += " "; const j = Buffer.from(s), h = Buffer.alloc(20), k = Buffer.alloc(8); h.writeUInt32LE(0x46546c67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(28 + j.length + nb.length, 8); h.writeUInt32LE(j.length, 12); h.writeUInt32LE(0x4e4f534a, 16); k.writeUInt32LE(nb.length, 0); k.writeUInt32LE(0x004e4942, 4); return new Uint8Array(Buffer.concat([h, j, k, nb])); };
const q = Math.SQRT1_2, place = x => B.placeAtAnchor(B.readGlb(x).parts[0].mesh, f, anchor, 21);
// 親で +90° 回し、子の行列で戻す＝同じ場所
const nested = edit(J => { J.nodes.push({ name: "parent", rotation: [q, 0, 0, q], children: [0] }); J.nodes[0].matrix = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1]; J.scenes[0].nodes = [2]; }); assert.ok(B.sameShape(place(nested), house, 0.001), "回転と行列と入れ子");
assert.equal(B.readGlb(nested).parts[0].id, "buildings3d|7");
const mirror = edit(J => { J.nodes[0].scale = [-1, 1, 1]; J.scenes[0].nodes = [0]; }); near(vol(place(mirror)), vol(house), 0.05, "鏡に映しても面は外向き"); 
const cm = B.readGlb(edit(J => { J.scenes[0].nodes = [0]; delete J.asset.extras; delete J.nodes[0].extras; J.nodes[0].scale = [100, 100, 100]; })); assert.equal(cm.anchor, null); assert.equal(cm.parts[0].id, null);
const at = B.placeAtPoint(B.mergeParts(cm.parts), 50, 60, 4, 0.01), b = B.boxOf(at); [[0, 44], [1, 54], [2, 56], [3, 66]].forEach(([i, v]) => near(b[i], v, 0.01)); near(B.zRange(at)[0], 0, 1e-9); near(B.zRange(at)[1], 9, 0.01); assert.equal(at.ground, 4);
const quant = edit((J, bin) => { const a = J.accessors[0], v = J.bufferViews[0], n = a.count, o = Buffer.alloc(n * 8), d = new DataView(bin.buffer, bin.byteOffset); for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) o.writeInt16LE(Math.round(d.getFloat32(v.byteOffset + 12 * i + 4 * k, true) * 100), i * 8 + 2 * k); J.bufferViews[0] = { buffer: 0, byteOffset: bin.length, byteLength: o.length, byteStride: 8 }; Object.assign(a, { componentType: 5122 }); J.nodes[0].scale = [0.01, 0.01, 0.01]; J.extensionsRequired = ["KHR_mesh_quantization"]; J.buffers[0].byteLength = bin.length + o.length; return Buffer.concat([bin, o]); }); assert.ok(B.sameShape(place(quant), house, 0.02), "量子化した座標");
assert.throws(() => B.readGlb(edit(J => { J.extensionsRequired = ["KHR_draco_mesh_compression"]; })), /圧縮なし/); assert.throws(() => B.readGlb(edit(J => { J.buffers[0].uri = "a.bin"; })), /1 つの GLB/); assert.throws(() => B.readGlb(new Uint8Array(40)), /GLB ではない/); assert.throws(() => B.readGlb(glb.subarray(0, glb.length - 8)), /切れて/); assert.throws(() => B.readGlb(edit(J => { J.accessors[0].count = 1e6; })), /長さ/);
assert.throws(() => B.readGlb(edit(J => { J.nodes[0].children = [0]; })), /つながり/);
{
	// LoD3：置き方（倍率・向き・場所）を焼き込んだ GLB は、エンジンの錨の約束（asset.extras.orthoEarth）で同じ所に立つ
	const raw = edit(J => { delete J.asset.extras; delete J.nodes[0].extras; J.scenes[0].nodes = [0]; }), whole = B.mergeParts(B.readGlb(raw).parts), ref = { sha: "0".repeat(16), bytes: raw.length, scale: 0.5, deg: 30, e: -40, n: 25, z: 1.5 }, m = B.applyRef(whole, ref, 12), moved = B.placeMesh(m, 7, -3, 50);
	assert.ok(B.sameShape(B.applyRef(whole, B.moveRef(ref, B.centre(m), 7, -3, 50), 12), moved, 0.01), "建物の動きに GLB が付いて行く");
	const w = B.wrapGlb(raw, ref, f, B.centre(m), 12), g = B.readGlb(w), { orthoEarthAnchorOf } = await import("../../globe/src/meshdecode.ts"), J = JSON.parse(new TextDecoder().decode(w.subarray(20, 20 + new DataView(w.buffer).getUint32(12, true)))), a = orthoEarthAnchorOf(J);
	assert.ok(B.sameShape(B.placeAtAnchor(B.mergeParts(g.parts), f, g.anchor), m, 0.01), "焼き込んで読み戻す"); const [e, n] = f.fromLonLat(a.lon, a.lat); near(e, B.centre(m)[0], 1e-3); near(n, B.centre(m)[1], 1e-3); assert.equal(a.heading, 0);
	assert.equal(Buffer.compare(Buffer.from(w.subarray(w.length - 100)), Buffer.from(raw.subarray(raw.length - 100))), 0, "形と画像のバイト列は変えない");
	const it = { file: "1/0123456789abcdef.glb", bytes: 1, ...B.lod3Item(m, f, 6) }, others = [{ mesh: B.buildBox(sq(-60, 25, 5), 5, 12) }, { mesh: m }]; assert.equal(B.lod3Owner(it, f, others), others[1]); assert.equal(B.lod3Owner(it, f, others.slice(0, 1)), null);
}
const grid = B.buildBox([[Array.from({ length: 400 }, (_, i) => [10 * Math.cos(i * Math.PI / 200), 10 * Math.sin(i * Math.PI / 200)])]], 5, 0), slim = await B.simplifyMesh(grid, 0.1); assert.ok(slim.t.length < grid.t.length / 3); near(vol(slim), vol(grid), vol(grid) * 0.03, "減らしても体積はほぼ同じ");
console.log("✓ bldgedit：GLB の往復・変換・量子化・断り方");
