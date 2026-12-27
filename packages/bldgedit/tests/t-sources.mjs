// 棟ごとの出どころ（属性 source）：書き込みの道具・公開と書き出しで保たれること・直した棟の符号（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { openDir, openStore } = await import("../node/store.mjs"), { buildPatch, sha256 } = await import("../node/publish.mjs"), { exportMlt } = await import("../node/export.mjs"), { editSource } = await import("../node/cell.mjs"), { stampTile } = await import("../../ortho-core/scripts/stamp-sources.mjs");
const { writeBundle, sq, LAYERS } = await import("./bundle.mjs"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), { encodeMltMeshLayer } = await import("../../tile-formats/src/mlt-mesh.ts"), { decodeMLT } = await import("../node/setup.mjs"), B = await import("../src/index.ts");
const O = 12, A = B.tileAt(O, 139.767, 35.681), c = cellOf(O, A), fr = B.tileFrame(O, A), layer = (name, ms) => encodeMltMeshLayer(name, 16384, ms.map(m => B.toTileMesh(m, fr)), ms.map(m => m.ground)), of = (b, l) => decodeMLT(new Uint8Array(b))[l].features.map(f => f.props.source);
assert.equal(editSource({ how: "manual" }, "plateau"), "plateau"); assert.equal(editSource({ how: "manual" }), undefined); assert.equal(editSource({ how: "lidar", source: "都の点群" }, "osm"), "都の点群+osm"); assert.equal(editSource({ how: "lidar", source: "都の点群+osm" }, "osm"), "都の点群+osm"); assert.equal(editSource({ how: "lidar" }), "lidar");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldgsrc-"));
try {
	const box = (x, h) => B.buildBox(sq(x, 0, 10), h, 3), a0 = Buffer.concat([layer("buildings3d", [box(0, 5), box(50, 6), box(100, 7)]), layer("bridges3d", [box(150, 2)])]), table = { buildings3d: ["plateau", "osm", "tokyo-lidar+plateau"], bridges3d: ["plateau"] };
	assert.throws(() => stampTile(new Uint8Array(a0), { buildings3d: ["plateau"], bridges3d: ["plateau"] }), /1 棟.*3 棟/); assert.throws(() => stampTile(new Uint8Array(a0), { buildings3d: table.buildings3d }), /bridges3d/);
	const a1 = stampTile(new Uint8Array(a0), table); assert.deepEqual(of(a1, "buildings3d"), table.buildings3d); assert.deepEqual(of(a1, "bridges3d"), table.bridges3d);
	const run = async (bytes, items) => {
		const dir = fs.mkdtempSync(path.join(tmp, "r-")), live = path.join(dir, "live"); await writeBundle(path.join(live, "buildings"), O, c.face, [[A, bytes]]); await writeBundle(path.join(live, "buildings-patch"), O, c.face, [[A, bytes]], { replaces: LAYERS, cover: { order: O, cells: [A] } });
		const store = openStore({ read: openDir(live) }), edits = { ...B.emptyEdits(O, A, sha256((await store.tile(O, A)).bytes)), items }, built = await buildPatch({ store, edits: [edits], work: path.join(dir, "work") }), out = fs.readFileSync(path.join(built.dir, `out-${c.face}`, `${c.ix}-${c.iy}.mlt`));
		assert.deepEqual(Buffer.from((await exportMlt({ store, npix: A, edits, level: 2, dir: path.join(dir, "ex") })).bytes), out, "書き出しと公開は同じバイト列"); return out;
	};
	const items = { "buildings3d|0": { mesh: box(0, 9), how: "manual" }, "buildings3d|1": { mesh: box(50, 9), how: "lidar", source: "都の点群", license: "CC-BY-4.0" }, "bridges3d|0": { mesh: box(150, 3), how: "manual" } };
	const b = await run(a1, items); assert.deepEqual(of(b, "buildings3d").sort(), ["plateau", "tokyo-lidar+plateau", "都の点群+osm"].sort()); assert.deepEqual(of(b, "bridges3d"), ["plateau"]);
	const plain = await run(a0, { "buildings3d|0": { mesh: box(0, 9), how: "manual" } }); assert.deepEqual(of(plain, "buildings3d"), [undefined, undefined, undefined], "出どころの無いタイルを手で直しても列は増えない");
	const mixed = await run(a0, { "buildings3d|0": items["buildings3d|1"] }); assert.deepEqual(of(mixed, "buildings3d").sort(), ["unknown", "unknown", "都の点群"].sort(), "分からない棟は unknown と明記する");
	console.log("✓ bldgedit：棟ごとの出どころ（書き込み・公開・書き出しで保つ）");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
