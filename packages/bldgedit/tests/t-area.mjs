// 範囲をまとめて LoD2 にする決まりの検定（通信なし・点群の組み立ては差し替え）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const { cellsIn, pickBuildings, blocksOf, judge, tileAt, tileFrame, buildBox, buildRoof, classifyMesh, sinkWalls, zRange } = await import("../src/index.ts"), { runCell } = await import("../node/area.mjs");
const O = 12, area = JSON.parse(fs.readFileSync(new URL("../areas/yamanote.json", import.meta.url))), cells = cellsIn(area.ring, O, area.from);
assert.ok(cells.length > 25 && cells.length < 60, `${cells.length} 升`); assert.ok(cells.every((c, i) => !i || c.distance >= cells[i - 1].distance)); for (const p of [...area.ring, area.from]) assert.ok(cells.some(c => c.npix === tileAt(O, ...p)));

const N = tileAt(O, ...area.from), frame = tileFrame(O, N), sq = (x, y, s) => [[[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]]];
const b = (i, mesh, lod, props = {}) => ({ id: `${lod === 0 ? "buildings" : "buildings3d"}|${i}`, layer: "", index: i, props, mesh, info: { ...classifyMesh(mesh), ...(lod === 0 ? { lod: 0 } : {}) } });
const gable = (x, y, s, eave = 6) => buildRoof(sq(x, y, s), { kind: "gable", eave, rise: 3 }, 0);
const bs = [b(0, buildBox(sq(0, 0, 10), 8, 0), 0), b(1, buildBox(sq(20, 0, 10), 8, 0), 1), b(2, gable(40, 0, 10), 2), b(3, buildBox(sq(60, 0, 20), 30, 0), 1), b(4, buildBox(sq(65, 5, 5), 33, 0, 30), 1), b(5, buildBox(sq(42, 2, 6), 8, 0), 0), b(6, buildBox(sq(400, 0, 10), 8, 0), 0, { height: 8 }), b(7, buildBox(sq(38, -40, 30), 5, 0), 1), b(8, gable(45, -35, 10, 40), 2)], model = { frame, buildings: bs };
assert.deepEqual([...pickBuildings(model).values()], ["target", "target", "lod2", "stepped", "part", "covered", "target", "covered", "lod2"]);
assert.ok([...pickBuildings(model, [[0, 0], [1, 0], [1, 1]]).values()].every(s => s === "outside"));
assert.deepEqual(blocksOf([bs[0], bs[1], bs[6]]).map(l => l.length), [2, 1]);
assert.equal(judge(bs[0], gable(0, 0, 10)).state, "lod2"); assert.equal(judge(bs[0], buildBox(sq(0, 0, 10), 30, 0)).state, "flat"); assert.equal(judge(bs[1], buildBox(sq(20, 0, 10), 9, 0)).state, "same");
assert.equal(judge(bs[1], gable(20, 0, 5)).state, "review"); assert.equal(judge(bs[6], gable(400, 0, 10, 40)).state, "review");

{   // 部品の下の屋根が抜けた建物も「もう LoD2」＝触らない。床も無い物（壁だけ）と、床だけある物
	const box = buildBox(sq(60, 0, 20), 30, 0), z = (m, i) => [0, 1, 2].map(k => m.p[3 * m.t[i + k] + 2]), keep = f => { const t = []; for (let i = 0; i < box.t.length; i += 3) if (f(z(box, i))) t.push(...box.t.slice(i, i + 3)); return { ...box, t }; };
	for (const m of [keep(q => Math.min(...q) < 1 && Math.max(...q) > 29), keep(q => Math.min(...q) < 1)]) assert.deepEqual([...pickBuildings({ frame, buildings: [b(3, m, 1), bs[4]] }).values()], ["stepped", "part"]);
}
{ const m = gable(0, 0, 10), k = sinkWalls(m, () => -2.2), top = x => zRange(x)[1] + x.ground; assert.equal(k.mesh.ground, -3); assert.equal(k.down, 3); assert.ok(Math.abs(top(k.mesh) - top(m)) < 1e-9, "屋根の海抜は変わらない"); assert.equal(zRange(k.mesh)[0], 0); assert.equal(k.mesh.p.filter((v, i) => i % 3 === 2 && v === 0).length, m.p.filter((v, i) => i % 3 === 2 && v === 0).length); assert.equal(sinkWalls(m, () => 1).down, 0); assert.equal(sinkWalls(m, () => NaN), null); assert.ok(sinkWalls(buildBox(sq(0, 0, 40), 9, 0), (x, y) => Math.abs(x - 20) < 3 ? -2 : 0.2).down >= 2.5, "壁の途中のへこみ"); }
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "area-")); try {
	let calls = 0; const picks = pickBuildings(model), cell = { sha: "a".repeat(64), from: "buildings", model, picks, counts: {}, targets: {} };
	const build = async ({ ids }) => { calls++; for (const id of ids) assert.equal(picks.get(id), "target"); if (ids.includes("buildings|6")) throw new Error("x\nこの場所の点群が見つからない"); return { built: { "buildings|0": gable(0, 0, 10), "buildings3d|1": gable(20, 0, 5) }, skipped: { "buildings3d|9": "小さい" }, attribution: "点群" }; };
	const go = o => runCell({ cell, npix: N, work: tmp, source: {}, license: "CC-BY-4.0", build, ground: () => -2.2, ...o });
	assert.equal((await go({ maxBlocks: 1 })).report.blocksDone, 1); const r = await go({}); assert.equal(calls, 2, "済んだ区画は組み直さない"); assert.equal(r.report.blocksDone, 2);
	assert.deepEqual(Object.keys(r.edits.items), ["buildings|0"]); assert.deepEqual(Object.keys(r.review), ["buildings3d|1"]); assert.equal(r.edits.items["buildings|0"].mesh.ground, -3); assert.equal(r.report.foot.sunk, 2); assert.equal(r.report.small, 1); assert.deepEqual(r.report.skipped, { 点群が無い: 1 }); assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, "edits", `${N}.json`))).items["buildings|0"].license, "CC-BY-4.0");
	await assert.rejects(runCell({ cell, npix: N, work: path.join(tmp, "b"), source: {}, build: async () => { throw new Error("通信の失敗"); } }), /通信/);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(`✓ bldgedit：範囲の升の並び（${cells.length} 升）・LoD2 を飛ばす選び方・採否・続きから`);
