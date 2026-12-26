// 建物と木のほかに升へ入っている物（点群の円盤・知らない札の枠）が、公開と書き出しで 1 byte も変わらず残る検定（通信なし）
//   EqualTiles の点群・Gaussian splat は kind "surfels" の別の束（SPEC 7 節）で配る。同じ升のタイルに枠が混ざっても、この道具が落とさない事を保証する
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { openDir, openStore } = await import("../node/store.mjs"), { buildPatch, uploadPatch, sha256 } = await import("../node/publish.mjs"), { exportMlt } = await import("../node/export.mjs"), { modelOf } = await import("../node/cell.mjs");
const { meshTile, writeBundle, sq, LAYERS } = await import("./bundle.mjs"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), B = await import("../src/index.ts");
const { encodeSurfels, decodeSurfels, encodeClasses, wrapFrame, surfelFrames, FRAME_SURFELS, FRAME_CLASSES } = await import("../../../sdk/splat/src/surfel-block.ts");
const O = 12, A = B.tileAt(O, 139.767, 35.681), C = B.tileAt(O, 139.70, 35.69), F = cellOf(O, A).face, n = 500, at = (k, s) => Float64Array.from({ length: n }, (_, i) => ((i * k) % 997) / 997 * s);
const discs = encodeSurfels({ n, alpha: 255, u: at(31, 0.99), v: at(57, 0.99), z: at(13, 40), s: new Float32Array(n * 3).fill(0.05), rot: new Uint32Array(n).fill(77), rgb: Uint32Array.from({ length: n }, (_, i) => i * 7) });
const extra = [wrapFrame(FRAME_SURFELS, discs), wrapFrame(FRAME_CLASSES, encodeClasses(new Uint8Array(n).fill(6))), wrapFrame(0x7a, new Uint8Array([1, 2, 3]))].map(b => Buffer.from(b));
const kept = bytes => surfelFrames(bytes).filter(f => f.tag !== 1 && f.tag !== 2).map(f => Buffer.from(wrapFrame(f.tag, f.body)).toString("hex")), want = extra.map(b => b.toString("hex"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldgpass-"));
try {
	const live = path.join(tmp, "live"), work = path.join(tmp, "work"), a0 = Buffer.concat([meshTile(O, A, [B.buildBox(sq(0, 0, 10), 5, 3)]), ...extra]); await writeBundle(path.join(live, "buildings"), O, F, [[A, a0]]); await writeBundle(path.join(live, "buildings-patch"), O, F, [[C, a0]], { replaces: LAYERS, cover: { order: O, cells: [C] } });
	const store = openStore({ read: openDir(live) }), get = async () => (await store.tile(O, A)).bytes, edits = B.emptyEdits(O, A, sha256(await get())); assert.equal(modelOf(await get(), O, A).buildings.length, 1, "知らない枠があっても建物は読める");
	edits.items["buildings3d|0"] = { mesh: B.buildBox(sq(0, 0, 10), 8, 3), how: "manual" };
	for (const level of [1, 2]) assert.deepEqual(kept((await exportMlt({ store, npix: A, edits, level, dir: path.join(tmp, "ex" + level) })).bytes), want, `LoD${level} の書き出し`);
	await uploadPatch({ store, built: await buildPatch({ store, edits: [edits], work }), work }); const b = await get(); assert.deepEqual(kept(b), want, "公開"); assert.ok(Math.abs(modelOf(b, O, A).buildings[0].info.height - 8) < 0.02);
	assert.equal(decodeSurfels(surfelFrames(b).find(f => f.tag === FRAME_SURFELS).body).n, n);
	console.log("✓ bldgedit：点群の円盤と知らない枠が、公開と書き出しでそのまま残る");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
