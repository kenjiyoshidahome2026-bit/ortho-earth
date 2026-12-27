// 置き場の往復の検定：小さな束を手元に作る → 編集を当てる → 上げる → 読み戻す（通信なし）。mlt が無い機械では LoD0 を外す道だけ飛ばす
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { decodeMLT, CORE_SCRIPTS } = await import("../node/setup.mjs"), { openDir, openStore } = await import("../node/store.mjs"), { buildPatch, uploadPatch, sha256, run } = await import("../node/publish.mjs");
const { createFaceWriter } = await import("../../ortho-core/scripts/lib/pm-face-writer.mjs"), { encodeMltMeshLayer } = await import("../../tile-formats/src/mlt-mesh.ts"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), { zxyToTileId } = await import("../../geopbf/src/convert/pmtiles.ts");
const { tileAt, tileFrame, buildBox, buildRoof, toTileMesh, readBuildings, emptyEdits } = await import("../src/index.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldgedit-")), O = 12, A = tileAt(O, 139.767, 35.681), C = tileAt(O, 139.70, 35.69), F = cellOf(O, A).face, sq = (x, y, s) => [[[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]]];
const tile = (n, boxes) => { const f = tileFrame(O, n), ms = boxes.map(([x, y, s, h, g]) => [toTileMesh(buildBox(sq(x, y, s), h, g), f), g]); return Buffer.concat([encodeMltMeshLayer("buildings3d", 16384, ms.map(m => m[0]), ms.map(m => m[1])), encodeMltMeshLayer("bridges3d", 16384, [ms[0][0]], [0])]); };
const common = { made: "2026-12-01T00:00:00.000Z", lat: "authalic", ellipsoid: "WGS84", layers: ["buildings", "buildings3d", "bridges3d"], format: "mlt", minOrder: O, maxOrder: O, extent: 4096 };
async function bundle(dir, tiles, extra) {
	fs.mkdirSync(dir, { recursive: true }); const w = createFaceWriter(path.join(dir, `face${F}.pmtiles`), { face: F, idx: common, name: "t", attribution: "" });
	for (const [n, b] of tiles.sort((p, q) => { const a = cellOf(O, p[0]), b = cellOf(O, q[0]); return zxyToTileId(O, a.ix, a.iy) - zxyToTileId(O, b.ix, b.iy); })) { const c = cellOf(O, n); await w.add(O, c.ix, c.iy, b); }
	const r = await w.finish(), idx = { ...common, ...extra, attribution: "元の出典", faces: [{ face: F, file: `face${F}.pmtiles`, tiles: r.tiles, bytes: r.bytes }], tiles: r.tiles, bytes: r.bytes }; fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(idx)); return idx;
}
try {
	const live = path.join(tmp, "live"), parts = path.join(tmp, "parts"), work = path.join(tmp, "work"), a0 = tile(A, [[0, 0, 10, 5, 3], [50, 0, 12, 8, 3], [0, 60, 9, 4, 3.5]]), c0 = tile(C, [[0, 0, 10, 5, 30]]);
	await bundle(path.join(live, "buildings"), [[A, a0], [A + 1, c0]], {});
	await bundle(path.join(live, "buildings-patch"), [[C, c0]], { replaces: common.layers, cover: { order: O, cells: [C] } });
	await run(process.execPath, [path.join(CORE_SCRIPTS, "split-healpix-parts.mjs"), `--in=${path.join(live, "buildings-patch")}`, `--out=${path.join(parts, "buildings-patch")}`, "--order=2"]);
	const store = openStore({ read: openDir(live), parts: openDir(parts) });
	const t0 = await store.tile(O, A); assert.equal(t0.from, "buildings"); assert.equal(Buffer.compare(Buffer.from(t0.bytes), a0), 0); assert.equal((await store.tile(O, C)).from, "buildings-patch");
	assert.equal((await store.tile(O, A + 3)).bytes, null, "建物の無い所");

	const e = emptyEdits(O, A, sha256(t0.bytes)), roof = buildRoof(sq(50, 0, 12), { kind: "gable", eave: 6, rise: 3 }, 3);
	e.items["buildings3d|1"] = { mesh: roof, how: "lidar" }; e.items["buildings3d|2"] = { mesh: null, how: "manual" }; e.items["new|1"] = { mesh: buildBox(sq(100, 100, 8), 20, 4), how: "manual" };
	await assert.rejects(buildPatch({ store, edits: [{ ...e, sha: "0".repeat(64) }], work }), /変わった/, "別の版のタイルには当てない");
	await assert.rejects(buildPatch({ store, edits: [], work }), /編集がありません/);
	{   // 2 升の編集を 1 度に組む：それぞれの升に、その升の編集だけが当たる
		const e2 = emptyEdits(O, C, sha256(c0)); e2.items["new|1"] = { mesh: buildBox(sq(20, 20, 8), 20, 30), how: "manual" }; const two = await buildPatch({ store, edits: [e, e2], work });
		assert.deepEqual(two.tiles.map(t => [t.npix, t.before.buildings3d, t.after.buildings3d]), [[A, 3, 3], [C, 1, 2]]); assert.deepEqual(two.index.cover.cells.slice().sort((a, b) => a - b), [A, C].sort((a, b) => a - b));
	}
	const built = await buildPatch({ store, edits: [e], work, attribution: "点群の出典" });
	assert.deepEqual(built.tiles[0].after, { buildings3d: 3, bridges3d: 1 });
	assert.equal(JSON.parse(fs.readFileSync(path.join(live, "buildings-patch/index.json"))).made, common.made, "組み立ては置き場を変えない");
	const r = await uploadPatch({ store, built, work });
	const idx = JSON.parse(fs.readFileSync(path.join(live, "buildings-patch/index.json"))), pidx = JSON.parse(fs.readFileSync(path.join(parts, "buildings-patch/index.json")));
	assert.equal(idx.made, r.made); assert.equal(pidx.made, r.made); assert.deepEqual(idx.cover.cells, [A, C].sort((x, y) => x - y)); assert.equal(idx.attribution, "元の出典 · 点群の出典"); assert.equal(pidx.tiles, 2);
	assert.equal(JSON.parse(fs.readFileSync(path.join(r.backup, "index.json"))).made, common.made); assert.ok(fs.existsSync(path.join(r.backup, `face${F}.pmtiles`)));

	const t1 = await store.tile(O, A); assert.equal(t1.from, "buildings-patch"); const m = readBuildings(decodeMLT(new Uint8Array(t1.bytes)), O, A);
	assert.deepEqual(m.buildings.map(b => b.info.lod), [1, 2, 1], "残した箱・切妻・新しい箱"); assert.deepEqual(m.buildings.map(b => b.mesh.ground), [3, 3, 4]); assert.ok(Math.abs(m.buildings[1].info.height - 9) < 0.02); assert.deepEqual(m.structures.map(s => s.id), ["bridges3d|0"]); assert.deepEqual(m.other, {});
	assert.equal(Buffer.compare(Buffer.from((await store.tile(O, C)).bytes), c0), 0, "触っていないタイルはバイト列のまま");
	await assert.rejects(uploadPatch({ store, built, work }), /変わった/, "同じ組み立てを 2 度は上げない");
	{
		// LoD3：GLB と目録も一緒に出る → 動かすと入れ替わる → 消すと目録から外れる
		const { writeGlb, applyRef, mergeParts, readGlb, itemRef, lod3Owner, moveRef, placeMesh, centre } = await import("../src/index.ts"), { readLod3, sha16 } = await import("../node/lod3.mjs"), f = tileFrame(O, A), raw = writeGlb([{ id: "x", mesh: buildRoof(sq(0, 0, 10), { kind: "hip", eave: 4, rise: 2 }, 0) }], f, { lon: f.lon, lat: f.lat, ground: 0 }), load = async s => s === sha16(raw) ? raw : store.write.bytes(`buildings-lod3/${(await readLod3(store)).items.find(i => i.file.includes(s)).file}`);
		const ref = { sha: sha16(raw), bytes: raw.length, scale: 1, deg: 0, e: 200, n: 0, z: 0 }, mk = r => { const e = emptyEdits(O, A, ""); e.items["new|1"] = { mesh: applyRef(mergeParts(readGlb(raw).parts), r, 4), how: "manual", lod: 3, glb: r }; return e; };
		const go = async e => { e.sha = sha256((await store.tile(O, A)).bytes); await uploadPatch({ store, built: await buildPatch({ store, edits: [e], work, loadGlb: load }), work }); return (await readLod3(store)).items; }, bs = async () => readBuildings(decodeMLT(new Uint8Array((await store.tile(O, A)).bytes)), O, A).buildings;
		const [a] = await go(mk(ref)); assert.ok(fs.existsSync(path.join(live, "buildings-lod3", a.file))); assert.equal(a.npix, A); assert.equal(a.ground, 4); assert.equal(a.height, 6);
		const o = lod3Owner(a, f, await bs()); assert.equal(o.mesh.ground, 4); const e = emptyEdits(O, A, ""), r2 = moveRef(itemRef(a, f), centre(o.mesh), 30, 0, 90); e.items[o.id] = { mesh: placeMesh(o.mesh, 30, 0, 90), how: "manual", lod: 3, glb: r2 };
		const list = await go(e); assert.equal(list.length, 1); assert.notEqual(list[0].file, a.file); assert.ok(Math.abs(f.fromLonLat(list[0].lon, list[0].lat)[0] - f.fromLonLat(a.lon, a.lat)[0] - 30) < 0.1);
		const o2 = lod3Owner(list[0], f, await bs()), d = emptyEdits(O, A, ""); d.items[o2.id] = { mesh: null, how: "manual" }; assert.equal((await go(d)).length, 0);
		t1.bytes = (await store.tile(O, A)).bytes; pidx.made = (await store.refresh()).made; r.made = pidx.made; Object.assign(pidx, JSON.parse(fs.readFileSync(path.join(parts, "buildings-patch/index.json"))));
	}
	const e2 = emptyEdits(O, A, sha256(t1.bytes)); e2.items["buildings3d|0"] = { mesh: null, how: "manual" }; const b2 = await buildPatch({ store, edits: [e2], work });
	pidx.made = "2020-01-01T00:00:00.000Z"; fs.writeFileSync(path.join(parts, "buildings-patch/index.json"), JSON.stringify(pidx)); await assert.rejects(uploadPatch({ store, built: b2, work }), /写しが古い/); assert.equal((await store.refresh()).made, r.made, "写しが古い時は何も上げない");
	console.log("✓ bldgedit：束の読み・組み立て・上げ・読み戻し・控え・版の食い違い");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
