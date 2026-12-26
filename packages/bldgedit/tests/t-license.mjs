// 出典とライセンス：混ぜてよい・人が確かめる・止める の見分けと、公開・履歴への通り道の検定（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { openDir, openStore } = await import("../node/store.mjs"), { buildPatch, uploadPatch, sha256 } = await import("../node/publish.mjs"), { readHistory } = await import("../node/history.mjs");
const { meshTile, writeBundle, sq, LAYERS } = await import("./bundle.mjs"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), B = await import("../src/index.ts");
const O = 12, A = B.tileAt(O, 139.767, 35.681), F = cellOf(O, A).face, box = B.buildBox(sq(0, 0, 10), 8, 3), item = x => ({ mesh: box, how: "manual", ...x });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldglic-"));
try {
	const live = path.join(tmp, "live"), work = path.join(tmp, "work"), a0 = meshTile(O, A, [B.buildBox(sq(0, 0, 10), 5, 3)]); await writeBundle(path.join(live, "buildings"), O, F, [[A, a0]]); await writeBundle(path.join(live, "buildings-patch"), O, F, [[A, a0]], { replaces: LAYERS, cover: { order: O, cells: [A] } });
	const store = openStore({ read: openDir(live) }), sha = sha256((await store.tile(O, A)).bytes), build = items => buildPatch({ store, edits: [{ ...B.emptyEdits(O, A, sha), items }], work });
	assert.deepEqual(B.sourceUses({ ...B.emptyEdits(O, A, sha), items: { "buildings3d|0": item(), "new|1": { mesh: null, how: "manual", source: "x" } } }), [], "手で直しただけの棟と消した棟は数えない");
	for (const license of ["CC-BY-SA", "NC-ND", "unknown", undefined]) await assert.rejects(build({ "buildings3d|0": item({ source: "ある点群", ...(license ? { license } : {}) }) }), /混ぜられない.*ある点群/, String(license));
	assert.throws(() => B.checkEdits({ ...B.emptyEdits(O, A, sha), items: { "buildings3d|0": item({ license: "WTF" }) } }), /license/);
	const own = await build({ "buildings3d|0": item({ license: "own" }) }); assert.equal(own.ask, false);
	const ask = await build({ "buildings3d|0": item({ source: "ある市（CC BY 4.0）", license: "CC-BY-4.0" }), "new|1": item({ source: "ある市（CC BY 4.0）", license: "CC-BY-4.0" }) }); assert.equal(ask.ask, true); assert.equal(ask.tiles[0].uses[0].count, 2);
	await assert.rejects(uploadPatch({ store, built: ask, work }), /確かめて/); await uploadPatch({ store, built: ask, work, licenseOk: true });
	assert.deepEqual((await readHistory(store, O, A)).versions.at(-1).licenses, [{ source: "ある市（CC BY 4.0）", license: "CC-BY-4.0", count: 2, confirmed: true }]);
	console.log("✓ bldgedit：出典とライセンス（見分け・公開の前に止める・履歴に残す）");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
