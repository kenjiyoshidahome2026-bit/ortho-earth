// 升の書き出しの検定：MLT（LoD1・LoD2）と 3D Tiles（位置・段・属性）。通信なし
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { unzipSync } from "fflate";
const { openDir, openStore } = await import("../node/store.mjs"), { sha256 } = await import("../node/publish.mjs"), { exportMlt, exportTileset } = await import("../node/export.mjs"), { modelOf, counts } = await import("../node/cell.mjs");
const { meshTile, writeBundle, sq, LAYERS } = await import("./bundle.mjs"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), { loadGeoid, geoidHeight } = await import("../../ortho-core/src/geoid.ts"), { tileAt, tileFrame, buildBox, buildRoof, emptyEdits, toEcef } = await import("../src/index.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldgexp-")), O = 12, A = tileAt(O, 139.767, 35.681), C = tileAt(O, 139.70, 35.69), F = cellOf(O, A).face, fr = tileFrame(O, A);
try {
	const live = path.join(tmp, "live"), dir = path.join(tmp, "export"), a0 = meshTile(O, A, [buildBox(sq(0, 0, 10), 5, 3), buildRoof(sq(600, 500, 12), { kind: "gable", eave: 6, rise: 4 }, 30), buildBox(sq(2, 2, 3), 8, 3, 5)]);
	await writeBundle(path.join(live, "buildings"), O, F, [[A, a0]]); await writeBundle(path.join(live, "buildings-patch"), O, F, [[C, a0]], { replaces: LAYERS, cover: { order: O, cells: [C] } });
	const store = openStore({ read: openDir(live) }), e = emptyEdits(O, A, sha256(a0)); e.items["new|1"] = { mesh: buildRoof(sq(100, 100, 8), { kind: "hip", eave: 5, rise: 2 }, 4), how: "manual" };
	const lods = b => modelOf(b, O, A).buildings.map(x => [x.info.lod, x.info.raised]);

	const m2 = await exportMlt({ store, npix: A, level: 2, dir }); assert.equal(Buffer.compare(Buffer.from(m2.bytes), a0), 0, "編集なしの LoD2 は、いまのタイルそのもの"); assert.equal(m2.structures, 1);
	const m1 = await exportMlt({ store, npix: A, level: 1, dir }); assert.deepEqual(lods(m1.bytes), [[1, false], [1, false]]); assert.deepEqual(counts(m1.bytes), { buildings3d: 2, bridges3d: 1 }); assert.equal(m1.notes.length, 1); const b = modelOf(m1.bytes, O, A).buildings[1]; assert.equal(b.mesh.ground, 30); assert.ok(b.info.height > 6.5 && b.info.height < 9.5);
	const m3 = await exportMlt({ store, npix: A, edits: e, level: 2, dir }); assert.equal(modelOf(m3.bytes, O, A).buildings.length, 4, "編集を当てて出す"); assert.equal((await store.tile(O, A)).from, "buildings", "置き場は変えない");
	await assert.rejects(exportMlt({ store, npix: A, edits: { ...e, sha: "0".repeat(64) }, level: 2, dir }), /変わった/);

	const t = await exportTileset({ store, npix: A, edits: e, levels: [1, 2], attribution: "追加の出典" }), z = unzipSync(t.bytes), ts = JSON.parse(new TextDecoder().decode(z["tileset.json"])); assert.deepEqual(Object.keys(z).sort(), ["ATTRIBUTION.txt", "lod1.glb", "lod2.glb", "tileset.json"]); assert.match(ts.asset.extras.attribution, /元の出典 · 追加の出典/);
	assert.equal(ts.asset.version, "1.1"); assert.equal(ts.root.content.uri, "lod1.glb"); assert.ok(ts.root.geometricError >= 5); assert.equal(ts.root.children[0].content.uri, "lod2.glb"); assert.equal(ts.root.children[0].geometricError, 0);
	// 頂点を地心直交座標に戻し、元の建物の角から求めた物と比べる
	await loadGeoid(); const glb = z["lod2.glb"], v = new DataView(glb.buffer, glb.byteOffset, glb.byteLength), jl = v.getUint32(12, true), J = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jl))), bin = 28 + jl, M = ts.root.transform; assert.equal(v.getUint32(8, true), glb.length); assert.equal(bin % 8, 0);
	const acc = k => { const a = J.accessors[k], w = a.type === "VEC3" ? 3 : 1, o = bin + J.bufferViews[a.bufferView].byteOffset; return (i, c = 0) => v.getFloat32(o + 4 * (i * w + c), true); }, P = acc(0), Nn = acc(1), id = acc(2), n = J.accessors[0].count, S = J.extensions.EXT_structural_metadata.propertyTables[0]; assert.equal(S.count, 5, "建物 4 つと橋 1 つ"); const lod = i => glb[bin + J.bufferViews[S.properties.lod.values].byteOffset + i], kinds = J.bufferViews[S.properties.kind.values]; assert.deepEqual([0, 1, 2, 3, 4].map(lod), [1, 2, 1, 2, 255]); assert.equal(new TextDecoder().decode(glb.subarray(bin + kinds.byteOffset, bin + kinds.byteOffset + kinds.byteLength)), "building".repeat(4) + "bridges3d");
	const [lon, lat] = fr.toLonLat(600, 500), want = toEcef(lon, lat, 30 + 6 + geoidHeight(lon, lat)); let best = Infinity, up = 0;
	for (let i = 0; i < n; i++) { const x = P(i), y = -P(i, 2), h = P(i, 1), q = [0, 1, 2].map(k => M[k] * x + M[4 + k] * y + M[8 + k] * h + M[12 + k]); best = Math.min(best, Math.hypot(...q.map((c, k) => c - want[k]))); if (id(i) === 0 && Nn(i, 1) > 0.99) up++; for (const [k, [a, r]] of [[0, [x, 0]], [1, [y, 1]], [2, [h, 2]]]) { const B = ts.root.boundingVolume.box; assert.ok(Math.abs(a - B[k]) <= B[3 + 4 * r]); } }
	assert.ok(best < 0.12, `軒の角が ${best.toFixed(3)} m ずれた（タイルの格子は約 0.1 m）`); assert.ok(up >= 3, "屋根の法線は上向き");
	assert.equal(unzipSync((await exportTileset({ store, npix: A, levels: [1] })).bytes)["lod2.glb"], undefined);
	console.log("✓ bldgedit：升の書き出し（MLT・3D Tiles の LoD1・LoD2）");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
