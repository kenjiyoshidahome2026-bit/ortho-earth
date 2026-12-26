// 升ごとの履歴の検定：公開で版が増える → 前の版に戻す（バイト列のまま・編集を重ねる）→ ほかの道具の変更を埋める（通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { openDir, openStore } = await import("../node/store.mjs"), { buildPatch, uploadPatch, sha256 } = await import("../node/publish.mjs"), { readHistory, readVersion } = await import("../node/history.mjs"), { modelOf } = await import("../node/cell.mjs");
const { meshTile, writeBundle, sq, LAYERS, MADE } = await import("./bundle.mjs"), { cellOf } = await import("../../ortho-core/src/healpix.ts"), { tileAt, buildBox, buildRoof, emptyEdits, writeGlb, tileFrame, applyRef, mergeParts, readGlb } = await import("../src/index.ts"), { sha16, readLod3 } = await import("../node/lod3.mjs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bldghist-")), O = 12, A = tileAt(O, 139.767, 35.681), C = tileAt(O, 139.70, 35.69), F = cellOf(O, A).face;
try {
	const live = path.join(tmp, "live"), work = path.join(tmp, "work"), a0 = meshTile(O, A, [buildBox(sq(0, 0, 10), 5, 3), buildBox(sq(50, 0, 12), 8, 3)]), c0 = meshTile(O, C, [buildBox(sq(0, 0, 10), 5, 30)]);
	await writeBundle(path.join(live, "buildings"), O, F, [[A, a0]]); await writeBundle(path.join(live, "buildings-patch"), O, F, [[C, c0]], { replaces: LAYERS, cover: { order: O, cells: [C] } });
	const store = openStore({ read: openDir(live) }), now = async (n = A) => (await store.tile(O, n)).bytes, glbs = new Map(), same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
	const go = async (edit, n = A) => { const e = emptyEdits(O, n, sha256(await now(n))); edit(e); const built = await buildPatch({ store, edits: [e], work, loadGlb: async s => glbs.get(s) }), r = await uploadPatch({ store, built, work }); assert.equal(r.historyError, null); return r; }, rows = async (n = A) => (await readHistory(store, O, n)).versions;
	assert.deepEqual(await rows(), [], "まだ公開していない升には履歴が無い");

	const r1 = await go(e => { e.items["buildings3d|1"] = { mesh: buildRoof(sq(50, 0, 12), { kind: "gable", eave: 6, rise: 3 }, 3), how: "lidar", source: "点群の出典", license: "ODbL-1.0" }; }), t1 = await now();
	let h = await rows(); assert.deepEqual(h.map(v => [v.v, v.kind, v.made]), [[0, "base", MADE], [1, "edit", r1.made]]); assert.equal(h[0].from, "buildings"); assert.deepEqual(h[1].sources, ["点群の出典"]); assert.deepEqual(h[1].edits, { dropped: 1, added: 1 }); assert.deepEqual(h[1].counts, { buildings3d: 2, bridges3d: 1 });
	assert.ok(same((await readVersion(store, O, A, 0)).bytes, a0)); assert.ok(same((await readVersion(store, O, A, 1)).bytes, t1)); assert.deepEqual(await rows(C), [], "触っていない升には増えない");

	// LoD3 を足してから、初めの形に戻す＝バイト列も目録も元どおり
	const raw = writeGlb([{ id: "x", mesh: buildRoof(sq(0, 0, 10), { kind: "hip", eave: 4, rise: 2 }, 0) }], tileFrame(O, A), { lon: tileFrame(O, A).lon, lat: tileFrame(O, A).lat, ground: 0 }), ref = { sha: sha16(raw), bytes: raw.length, scale: 1, deg: 0, e: 200, n: 0, z: 0 }; glbs.set(ref.sha, raw);
	await go(e => { e.items["new|1"] = { mesh: applyRef(mergeParts(readGlb(raw).parts), ref, 4), how: "manual", lod: 3, glb: ref }; }); assert.equal((await readLod3(store)).items.length, 1); assert.equal((await rows())[2].lod3.length, 1);
	const r3 = await go(e => { e.restore = { v: 0, sha: h[0].sha }; }); assert.ok(same(await now(), a0), "前の版のバイト列のまま"); assert.ok(same(await now(C), c0)); assert.equal((await readLod3(store)).items.length, 0);
	h = await rows(); assert.deepEqual([h[3].v, h[3].kind, h[3].restored, h[3].made], [3, "restore", 0, r3.made]); assert.equal(h[3].file, h[0].file); assert.equal(fs.readdirSync(path.join(live, "buildings-history", String(A))).length, 4, "同じ中身は 1 つだけ置く");
	await go(e => { e.restore = { v: 2, sha: h[2].sha }; e.items["buildings3d|0"] = { mesh: null, how: "manual" }; }); assert.equal((await readLod3(store)).items.length, 1, "戻すと LoD3 の目録も戻る"); assert.equal(modelOf(await now(), O, A).buildings.length, 2);
	await assert.rejects(go(e => { e.restore = { v: 0, sha: "0".repeat(64) }; }), /中身が/); await assert.rejects(go(e => { e.restore = { v: 99, sha: h[0].sha }; }), /版 99 は無い/);

	// ほかの道具が差し替えの束を変えた → 次の公開で outside の行が入る
	const c1 = meshTile(O, C, [buildBox(sq(0, 0, 10), 7, 30)]); await go(e => { e.items["new|1"] = { mesh: buildBox(sq(30, 0, 8), 4, 30), how: "manual" }; }, C); await writeBundle(path.join(live, "buildings-patch"), O, F, [[A, await now()], [C, c1]], { made: "2026-12-20T00:00:00.000Z", replaces: LAYERS, cover: { order: O, cells: [A, C].sort((x, y) => x - y) } }); await store.refresh();
	await go(e => { e.items["buildings3d|0"] = { mesh: buildBox(sq(0, 0, 10), 9, 30), how: "manual" }; }, C); const hc = await rows(C); assert.deepEqual(hc.map(v => v.kind), ["base", "edit", "outside", "edit"]); assert.ok(same((await readVersion(store, O, C, 2)).bytes, c1));

	// 中身が壊れていたら使わない
	const f = path.join(live, "buildings-history", String(C), hc[0].file); fs.writeFileSync(f, "x"); await assert.rejects(readVersion(store, O, C, 0), /目録と違う/);
	console.log("✓ bldgedit：升ごとの履歴（版の記録・前の版に戻す・ほかの道具の変更）");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
