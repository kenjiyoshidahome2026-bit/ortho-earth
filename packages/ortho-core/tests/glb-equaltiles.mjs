// GLB（節 2 つの箱）→ glb-equaltiles --per-node → MLT：棟が 2 つ・三角形が減っても箱のまま・足元の高さが棟ごと
import assert from "node:assert"; import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { execFileSync } from "node:child_process"; import { register } from "node:module";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");
const N = 6, bin = [], views = [], acc = [], meshes = [];
const put = (a, target, extra) => { const b = Buffer.from(a.buffer); views.push({ buffer: 0, byteOffset: bin.reduce((s, x) => s + x.length, 0), byteLength: b.length, target }); bin.push(b); acc.push({ bufferView: views.length - 1, ...extra }); return acc.length - 1; };
for (const [x0, base, h] of [[0, 10.2, 20], [60, 30.7, 8]]) {   // 各面を N×N に割った箱（平らな面の細かい三角形は減るはず）
	const P = [], I = [], S = 20, quad = f => { const o = P.length / 3; for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) P.push(...f(i / N, j / N)); for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const a = o + j * (N + 1) + i; I.push(a, a + 1, a + N + 2, a, a + N + 2, a + N + 1); } };
	const at = (e, n, u) => [x0 + e * S, base + u * h, -n * S];
	quad((s, t) => at(s, t, 1)); quad((s, t) => at(s, 0, t)); quad((s, t) => at(1, s, t)); quad((s, t) => at(1 - s, 1, t)); quad((s, t) => at(0, 1 - s, t));
	meshes.push({ primitives: [{ attributes: { POSITION: put(Float32Array.from(P), 34962, { componentType: 5126, count: P.length / 3, type: "VEC3" }) }, indices: put(Uint32Array.from(I), 34963, { componentType: 5125, count: I.length, type: "SCALAR" }) }] });
}
const B = Buffer.concat(bin); let j = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0, 1] }], nodes: [{ mesh: 0 }, { mesh: 1 }], meshes, accessors: acc, bufferViews: views, buffers: [{ byteLength: B.length }] })); j = Buffer.concat([j, Buffer.alloc((4 - j.length % 4) % 4, 32)]);
const u32 = (...v) => { const b = Buffer.alloc(4 * v.length); v.forEach((x, i) => b.writeUInt32LE(x, 4 * i)); return b; }, D = fs.mkdtempSync(path.join(os.tmpdir(), "glb-")), f = path.join(D, "a.glb");
fs.writeFileSync(f, Buffer.concat([u32(0x46546c67, 2, 28 + j.length + B.length, j.length, 0x4e4f534a), j, u32(B.length, 0x004e4942), B])); fs.writeFileSync(path.join(D, "a.json"), JSON.stringify({ anchor: [139.7449, 35.6759] }));
execFileSync(process.execPath, [new URL("../scripts/glb-equaltiles.mjs", import.meta.url).pathname, f, path.join(D, "o"), "--per-node"], { env: { ...process.env, HPX_AUTHALIC: "1" } });
const idx = JSON.parse(fs.readFileSync(path.join(D, "o/index.json"), "utf8")), fs_ = idx.tiles.flatMap(t => decodeMLT(new Uint8Array(fs.readFileSync(path.join(D, "o", t)))).buildings3d.features);
assert.equal(idx.lat, "authalic"); assert.equal(fs_.length, 2);
assert.deepEqual(fs_.map(q => q.props.ground), [10, 30.5]);
for (const [i, h] of [[0, 20.2], [1, 8.2]]) { const { z, tris } = fs_[i].geom.mesh; assert.ok(Math.abs(Math.max(...z) / 100 - h) < .02); assert.equal(tris.length / 3, 10); }   // 箱の上と横 4 面＝三角形 10
fs.rmSync(D, { recursive: true }); console.log("glb-equaltiles: ok");
