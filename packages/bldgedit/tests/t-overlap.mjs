// 重なる棟を地理院の足形に合わせる検定（通信なし・点群の組み立ては差し替え・足形の束は手元に作る）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { execFileSync } from "node:child_process"; import { fileURLToPath } from "node:url";
const { overlapPlan, tileAt, tileFrame, buildBox, buildRoof, classifyMesh, emptyEdits } = await import("../src/index.ts"), { fixOverlaps } = await import("../node/area.mjs");
const rect = (x, y, w, h) => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]], box = (x, y, w, h, z = 6) => buildBox([rect(x, y, w, h)], z, 0), S = (id, kind, mesh) => ({ id, kind, mesh });
{	// 重なる 2 棟＋足形 2 つ・触れるだけの隣・組み直しの無い重なり・LoD2 との重なり・足形の無い所・隣も巻き込む足形
	const shapes = [S("a", "edit", box(0, 0, 12, 10)), S("b", "edit", box(8, 0, 12, 10)), S("c", "box", box(20.05, 0, 10, 10)), S("d", "box", box(100, 0, 10, 10)), S("e", "box", box(105, 0, 10, 10)), S("f", "edit", box(200, 0, 10, 10)), S("g", "lod2", box(205, 0, 20, 20)), S("h", "edit", box(300, 0, 10, 10)), S("i", "edit", box(305, 0, 10, 10)), S("j", "edit", box(400, 0, 10, 10)), S("k", "edit", box(407, 0, 10, 10)), S("l", "box", box(417, 0, 10, 10))];
	const p = overlapPlan(shapes, [rect(0, 0, 10, 10), rect(10, 0, 10, 10), rect(400, 0, 17, 10), rect(415, 0, 12, 10), rect(20.05, 0, 10, 10)]);
	assert.equal(p.pairs, 4); assert.deepEqual(p.onLod2, ["f"]); const of = id => p.groups.find(g => g.members.includes(id));
	assert.deepEqual([of("a").members.sort(), of("a").prints.sort(), of("a").why], [["a", "b"], [0, 1], undefined]); assert.match(of("h").why, /足形が無い/); assert.deepEqual(of("j").members.sort(), ["j", "k", "l"].slice(0, of("j").members.length)); assert.equal(of("d"), undefined); assert.equal(of("c"), undefined);
}
const O = 12, N = tileAt(O, 139.7528, 35.6852), f = tileFrame(O, N), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "overlap-")), ll = rs => rs.map(r => r.map(([x, y]) => f.toLonLat(x, y)));
try {
	const mk = (i, m) => ({ id: `buildings3d|${i}`, layer: "buildings3d", index: i, props: {}, mesh: m, info: classifyMesh(m) }), bs = [mk(0, box(0, 0, 12, 10)), mk(1, box(8, 0, 12, 10)), mk(2, box(60, 0, 10, 10))], roof = (x, w) => buildRoof([rect(x, 0, w, 10)], { kind: "gable", eave: 5, rise: 3 }, 0);
	const sha = "b".repeat(64), e = emptyEdits(O, N, sha); e.items["buildings3d|0"] = { mesh: roof(0, 12), how: "lidar" }; e.items["buildings3d|1"] = { mesh: roof(8, 12), how: "lidar" }; e.items["buildings3d|2"] = { mesh: roof(60, 10), how: "lidar" };
	for (const [d, x] of [["edits", e], ["reports", { sha, made: "0" }]]) { fs.mkdirSync(path.join(tmp, d)); fs.writeFileSync(path.join(tmp, d, `${N}.json`), JSON.stringify(x)); }
	let calls = 0; const build = async ({ buildings, ids }) => { calls++; assert.deepEqual(ids, ["gsi|0", "gsi|1"]); assert.deepEqual(buildings.map(b => b.id), ["buildings3d|2", "gsi|0", "gsi|1"]); return { built: { "gsi|0": roof(0, 10) }, attribution: "点群" }; }, go = () => fixOverlaps({ cell: { sha, model: { frame: f, buildings: bs } }, npix: N, work: tmp, prints: [rect(0, 0, 10, 10), rect(10, 0, 10, 10)].map(ll), license: "CC-BY-4.0", build, ground: () => 7 });
	const r = await go(); assert.deepEqual(r, { pairs: 1, onLod2: 0, fixed: 1, lidar: 1, box: 1, left: {}, after: 0 }); await go(); assert.equal(calls, 1);
	const x = JSON.parse(fs.readFileSync(path.join(tmp, "edits", `${N}.json`))).items; assert.equal(x["buildings3d|0"].mesh, null); assert.equal(x["buildings3d|1"].mesh, null); assert.ok(x["buildings3d|2"].mesh); assert.equal(classifyMesh(x["new|1"].mesh).lod, 2); assert.equal(x["new|2"].mesh.ground, 7); assert.match(x["new|1"].source, /地理院/);

	// 地理院の束（geodetic の MVT）を作り、経緯度に戻るか
	const mvt = path.join(tmp, "mvt.mjs"), g = path.join(tmp, "gsi"), url = p => new URL(p, import.meta.url).href, want = ll(rect(0, 0, 15, 10));
	fs.writeFileSync(mvt, `process.env.HPX_AUTHALIC="0"; import fs from "node:fs"; const { encodeHpxVt } = await import(${JSON.stringify(url("../../ortho-core/src/healpixvt.ts"))}), { createFaceWriter } = await import(${JSON.stringify(url("../../ortho-core/scripts/lib/pm-face-writer.mjs"))}), { lonLatToNest, cellOf, lonLatToXYF } = await import(${JSON.stringify(url("../../ortho-core/src/healpix.ts"))});
const w = ${JSON.stringify(want[0])}, n = lonLatToNest(...w[0], 13), c = cellOf(13, n), pts = w.map(p => { const q = lonLatToXYF(...p); return [Math.round((q.x * 8192 - c.ix) * 4096), Math.round((q.y * 8192 - c.iy) * 4096)]; }), b = encodeHpxVt([{ name: "buildings", extent: 4096, features: [{ type: "polygon", parts: [[...pts, pts[0]]], props: {} }] }]);
fs.mkdirSync(${JSON.stringify(g)}); const idx = { made: "x", lat: "geodetic", ellipsoid: "WGS84", minOrder: 13, maxOrder: 13, format: "mvt", layers: ["buildings"], extent: 4096 }, W = createFaceWriter(${JSON.stringify(g)} + "/face" + c.face + ".pmtiles", { face: c.face, idx, name: "t", attribution: "" }); await W.add(13, c.ix, c.iy, Buffer.from(b)); await W.finish(); fs.writeFileSync(${JSON.stringify(g)} + "/index.json", JSON.stringify({ ...idx, faces: [{ face: c.face, file: "face" + c.face + ".pmtiles" }] }));`);
	const run = (...a) => execFileSync(process.execPath, a, { env: { ...process.env, HPX_AUTHALIC: "0" }, stdio: ["ignore", "pipe", "inherit"] }).toString(); run(mvt);
	const [x0, y0] = want[0][0], file = path.join(tmp, "g.json"); run(fileURLToPath(new URL("../node/gsi.mjs", import.meta.url)), `--box=${[x0 - 0.002, y0 - 0.002, x0 + 0.002, y0 + 0.002]}`, `--out=${file}`, `--gsi=${g}`);
	const got = JSON.parse(fs.readFileSync(file)); assert.equal(got.length, 1); for (const q of want[0]) { const [e0, n0] = f.fromLonLat(...q); assert.ok(got[0][0].some(p => { const [e1, n1] = f.fromLonLat(...p); return Math.hypot(e1 - e0, n1 - n0) < 0.3; }), "足形の角が 0.3 m 以内"); }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log("✓ bldgedit：重なりを地理院の足形に合わせる（選び方・組み直し・足形の束の読み）");
