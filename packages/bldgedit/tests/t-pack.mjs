// 編集の記録を 1 つのファイルで運ぶ検定：往復で変わらない・GLB も一緒・壊れた物と違う物は訳を言って断る
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
const B = await import("../src/index.ts"), box = B.buildBox([[[[0, 0], [9, 0], [9, 9], [0, 9]]]], 10, 5), glb = new Uint8Array(5000).map((_, i) => i * 7), sha = createHash("sha256").update(glb).digest("hex").slice(0, 16), glbs = new Map([[sha, glb]]);
const ref = { sha, bytes: glb.length, scale: 1, deg: 0, e: 0, n: 0, z: 0 }, cell = (n, x) => ({ ...B.emptyEdits(12, n, String(n % 10).repeat(64)), ...x });
const a = cell(1, { items: { "buildings3d|3": { mesh: box, how: "manual", lod: 3, glb: ref }, "buildings|0": { mesh: null, how: "manual" }, "new|1": { mesh: box, how: "lidar", source: "東京都", license: "CC-BY-4.0" } }, trees: { "newtree|1": { e: 1, n: 2, h: 8, d: 4, ground: null, kind: 1 }, "trees|5": null } }), b = cell(2, { restore: { v: 3, sha: "c".repeat(64) } });
const made = "2026-12-28T00:00:00.000Z", file = B.packEdits({ made, cells: [a, b], glbs }), r = await B.unpackEdits(file);
assert.equal(r.made, made); assert.deepEqual(r.cells, [a, b], "升・木・出典・ライセンス・戻す版まで同じ"); assert.deepEqual([...r.glbs], [...glbs]); assert.deepEqual(B.glbShas([a, b]), [sha]);
assert.throws(() => B.packEdits({ made, cells: [a], glbs: new Map() }), /GLB/, "GLB を持てないなら書き出さない");
assert.deepEqual((await B.unpackEdits(B.packEdits({ made, cells: [cell(3, {})], glbs }))).cells, [], "編集の無い升は入れない");
const bad = (x, re) => assert.rejects(B.unpackEdits(x), re), raw = gunzipSync(file), edit = f => { const c = Buffer.from(raw); f(c); return new Uint8Array(gzipSync(c)); }, head = s => { const j = Buffer.from(s), h = Buffer.alloc(12); h.write("OESTUDIO"); h.writeUInt32LE(j.length, 8); return new Uint8Array(gzipSync(Buffer.concat([h, j]))); };
await bad(new Uint8Array([1, 2, 3]), /ではありません/); await bad(new Uint8Array(gzipSync("hello, this is not it")), /ではありません/); await bad(file.slice(0, 200), /壊れて/); await bad(edit(c => { c[c.length - 1] ^= 1; }), /壊れて/); await bad(new Uint8Array(gzipSync(raw.subarray(0, raw.length - 10))), /壊れて/);
await bad(head('{"version":2}'), /新しい版/); await bad(head('{"version":1,"cells":[{"version":1}],"glbs":[]}'), /記録が壊れている/); await bad(head(JSON.stringify({ version: 1, made, cells: [a], glbs: [] })), /壊れて/);
console.log("✓ bldgedit：編集の記録を 1 つのファイルで運ぶ");
