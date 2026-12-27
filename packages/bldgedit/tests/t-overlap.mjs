// 重なる棟を地理院の足形に合わせる検定（通信なし・点群の組み立ては差し替え・足形の束は手元に作る）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { execFileSync } from "node:child_process"; import { fileURLToPath } from "node:url";
const { chooseByPoints, footprintOf, outlineOf, looseParts, overlapPlan, tileAt, tileFrame, buildBox, buildRoof, classifyMesh, emptyEdits } = await import("../src/index.ts"), { fixOverlaps } = await import("../node/area.mjs");
const rect = (x, y, w, h) => [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]], box = (x, y, w, h, z = 6) => buildBox([rect(x, y, w, h)], z, 0), S = (id, kind, mesh) => ({ id, kind, mesh });
{	// 重なる 2 棟＋足形 2 つ・触れるだけの隣・組み直しの無い重なり・LoD2 との重なり・足形の無い所・隣も巻き込む足形
	const shapes = [S("a", "edit", box(0, 0, 12, 10)), S("b", "edit", box(8, 0, 12, 10)), S("c", "box", box(20.05, 0, 10, 10)), S("d", "box", box(100, 0, 10, 10)), S("e", "box", box(105, 0, 10, 10)), S("f", "edit", box(200, 0, 10, 10)), S("g", "lod2", box(205, 0, 20, 20)), S("h", "edit", box(300, 0, 10, 10)), S("i", "edit", box(305, 0, 10, 10)), S("j", "edit", box(400, 0, 10, 10)), S("k", "edit", box(407, 0, 10, 10)), S("l", "box", box(417, 0, 10, 10))];
	const p = overlapPlan(shapes, [rect(0, 0, 10, 10), rect(10, 0, 10, 10), rect(400, 0, 17, 10), rect(415, 0, 12, 10), rect(20.05, 0, 10, 10)]);
	assert.equal(p.pairs, 4); assert.deepEqual(p.onLod2, ["f"]); const of = id => p.groups.find(g => g.members.includes(id));
	assert.deepEqual([of("a").members.sort(), of("a").prints.sort(), of("a").why], [["a", "b"], [0, 1], undefined]); assert.match(of("h").why, /足形が無い/); assert.deepEqual(of("j").members.sort(), ["j", "k", "l"].slice(0, of("j").members.length)); assert.equal(of("d"), undefined); assert.equal(of("c"), undefined);
}
{	// 屋根が別の地物に分かれた段付きの棟：床か、床も無ければ壁の下端で広さを数える
	const area = rs => rs.flat().reduce((s, r) => s + r.reduce((a, u, i) => { const w = r[(i + 1) % r.length]; return a + (u[0] * w[1] - w[0] * u[1]) / 2; }, 0), 0), only = (m, keep) => ({ ...m, t: m.t.filter((_, i) => { const z = [0, 1, 2].map(k => m.p[3 * m.t[i - i % 3 + k] + 2]); return keep(Math.min(...z), Math.max(...z)); }) });
	const L = [[[[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]]]], full = buildBox(L, 8, 0), flat = buildBox([rect(0, 0, 30, 30)], 8, 0), noRoof = only(full, lo => lo < 1), walls = only(full, (lo, hi) => lo < 1 && hi > 1);
	assert.ok(Math.abs(area(footprintOf(full)) - 500) < 1); assert.ok(area(outlineOf(noRoof)) < 5); assert.ok(Math.abs(area(footprintOf(noRoof)) - 500) < 1, `${area(footprintOf(noRoof))}`); assert.ok(Math.abs(area(footprintOf(walls)) - 500) < 1, `${area(footprintOf(walls))}`); assert.deepEqual(footprintOf(flat), outlineOf(flat));
	const small = overlapPlan([{ id: "big", kind: "box", mesh: noRoof }, { id: "s", kind: "edit", mesh: box(25, 0, 10, 10) }], []); assert.equal(small.pairs, 0, "屋根の無い床の上に立つ棟は、重なりではない");
	const roofed = overlapPlan([{ id: "big", kind: "box", mesh: full }, { id: "s", kind: "edit", mesh: box(25, 0, 10, 10) }], []); assert.deepEqual(roofed.hits, [["s", "big"]]);
	assert.deepEqual(chooseByPoints({ "0|": [400, 0, 0], "0,1|": [200, 0, 0], "1|": [50, 0, 0], "1,2|": [100, 0, 0], "2|": [20, 0, 0] }, 3, 0, undefined, [[1, 2]]), { how: "keep", keep: [0, 1] }, "重なりでない組（0 と 1）は両方残す");
}
{	// 足形が合う・足形が空き地・今の家が消える・決められない
	const t = (c, m, p) => chooseByPoints(c, m, p); assert.deepEqual(t({ "0|0": [400, 10, 0], "1|1": [400, 0, 5], "0,1|0": [40, 0, 0] }, 2, 2), { how: "prints" });
	assert.deepEqual(t({ "0|": [400, 0, 0], "0,1|0": [80, 0, 0], "1|0": [0, 400, 0] }, 2, 1), { how: "keep", keep: [0] }, "空き地の足形は使わず、建っている棟を残す");
	assert.equal(t({ "0|": [400, 0, 0], "0,1|": [100, 0, 0], "1|": [400, 0, 0] }, 2, 0).how, "leave", "どちらを消しても家が欠ける"); assert.equal(t({ "0|0": [5, 5, 400], "0,1|0": [0, 0, 90] }, 2, 1).how, "leave");
	const many = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`${i}|`, i % 2 ? [0, 200, 0] : [400, 0, 0]]).concat(Array.from({ length: 13 }, (_, i) => [`${i},${i + 1}|`, [60, 0, 0]]))); assert.deepEqual(t(many, 14, 0).keep, [0, 2, 4, 6, 8, 10, 12]);
}
const O = 12, N = tileAt(O, 139.7528, 35.6852), f = tileFrame(O, N), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "overlap-")), ll = rs => rs.map(r => r.map(([x, y]) => f.toLonLat(x, y)));
try {
	const up = (x, y, z) => { const m = box(x, y, 3, 3, 3); return { ...m, p: m.p.map((v, i) => i % 3 === 2 ? v + z : v) }; };   // 屋上の部品
	const mk = (i, m) => ({ id: `buildings3d|${i}`, layer: "buildings3d", index: i, props: {}, mesh: m, info: classifyMesh(m) }), bs = [mk(0, box(0, 0, 12, 10)), mk(1, box(8, 0, 12, 10)), mk(2, box(60, 0, 10, 10)), mk(3, up(2, 0, 5)), mk(4, up(14, 0, 40)), mk(5, up(62, 0, 6))], roof = (x, w) => buildRoof([rect(x, 0, w, 10)], { kind: "gable", eave: 5, rise: 3 }, 0);
	const sha = "b".repeat(64), e = emptyEdits(O, N, sha); e.items["buildings3d|0"] = { mesh: roof(0, 12), how: "lidar" }; e.items["buildings3d|1"] = { mesh: roof(8, 12), how: "lidar" }; e.items["buildings3d|2"] = { mesh: roof(60, 10), how: "lidar" };
	for (const [d, x] of [["edits", e], ["reports", { sha, made: "0" }]]) { fs.mkdirSync(path.join(tmp, d)); fs.writeFileSync(path.join(tmp, d, `${N}.json`), JSON.stringify(x)); }
	let calls = 0; const build = async ({ buildings, ids }) => { calls++; assert.deepEqual(ids, ["buildings|1000000", "buildings|1000001"]); assert.deepEqual(buildings.map(b => b.id), ["buildings3d|2", "buildings3d|3", "buildings3d|4", "buildings3d|5", "buildings|1000000", "buildings|1000001"]); return { built: { "buildings|1000000": roof(0, 10) }, attribution: "点群" }; }, go = () => fixOverlaps({ cell: { sha, model: { frame: f, buildings: bs } }, npix: N, work: tmp, prints: [rect(0, 0, 10, 10), rect(10, 0, 10, 10)].map(ll), license: "CC-BY-4.0", build, evidence: async ({ groups }) => { assert.deepEqual(groups.map(g => [g.members.length, g.prints.length]), [[2, 2]]); return [{ cells: { "0|0": [300, 0, 0], "0,1|0,1": [10, 0, 0], "1|1": [300, 0, 0] }, prints: [{ roof: 9, ground: 0 }, { roof: 12.3, ground: 0.2 }] }]; }, ground: () => 7 });
	const r = await go(); assert.deepEqual(r, { pairs: 1, onLod2: 0, fixed: 1, kept: 0, dropped: 0, lidar: 1, box: 1, left: {}, parts: 1, after: 0 }); await go(); assert.equal(calls, 1);
	const x = JSON.parse(fs.readFileSync(path.join(tmp, "edits", `${N}.json`))).items; assert.equal(x["buildings3d|0"].mesh, null); assert.equal(x["buildings3d|1"].mesh, null); assert.ok(x["buildings3d|2"].mesh); assert.equal(classifyMesh(x["new|1"].mesh).lod, 2); assert.equal(x["new|2"].mesh.ground, 7); assert.ok(Math.abs(classifyMesh(x["new|2"].mesh).height - 12.3) < 1e-6, "箱の高さは点群の屋根"); assert.match(x["new|1"].source, /地理院/);

	assert.equal(x["buildings3d|4"].mesh, null, "載る屋根の無い部品は外す"); assert.equal(x["buildings3d|3"], undefined); assert.equal(x["buildings3d|5"], undefined); assert.deepEqual(looseParts(bs, x), []);
	{	// 部品を見る前に直した升：点群なしで部品だけ外し、2 度目は何も変えない
		const F = d => path.join(tmp, d, `${N}.json`), J = d => JSON.parse(fs.readFileSync(F(d))), e = J("edits"), r = J("reports"); delete e.items["buildings3d|4"]; delete r.overlap.parts; r.made = "1"; fs.writeFileSync(F("edits"), JSON.stringify(e)); fs.writeFileSync(F("reports"), JSON.stringify(r));
		assert.equal((await go()).parts, 1); assert.equal(calls, 1); assert.equal(J("edits").items["buildings3d|4"].mesh, null); const made = J("reports").made; assert.notEqual(made, "1"); assert.equal((await go()).parts, 1); assert.equal(J("reports").made, made);
	}
	// 点群で数える：家は東西 0〜10 m だけに建ち、10〜20 m は空き地
	const py = path.join(tmp, "mk.py"), npz = path.join(tmp, "p.npz"), eo = path.join(tmp, "ev.json"), rq = path.join(tmp, "rq.json");
	fs.writeFileSync(py, `import sys, numpy as np
from pyproj import Transformer
t = Transformer.from_crs(6668, 6677, always_xy=True); lon, lat, mx, my = map(float, sys.argv[2:6]); X, Y = np.meshgrid(np.arange(-10, 30, .25), np.arange(-10, 20, .25)); X, Y = X.ravel(), Y.ravel(); h = (X > 0) & (X < 10) & (Y > 0) & (Y < 10)
x, y = t.transform(lon + X / mx, lat + Y / my); np.savez(sys.argv[1], p=np.c_[x, y, np.where(h, 38., 30.)], cls=np.where(h, 1, 2).astype("u1"), ret=np.full(len(X), 9, "u1"))
`); execFileSync("python3", [py, npz, f.lon, f.lat, f.mx, f.my].map(String)); fs.writeFileSync(rq, JSON.stringify({ epsg: 6677, out: eo, groups: [{ members: [[ll(rect(0, 0, 10, 10))], [ll(rect(8, 0, 12, 10))]], prints: [[ll(rect(10, 0, 10, 10))]] }] })); execFileSync("python3", [fileURLToPath(new URL("../pointcloud/evidence.py", import.meta.url)), npz, rq]);
	const [ev] = JSON.parse(fs.readFileSync(eo)); assert.ok(ev.cells["0|"][0] > 280 && ev.cells["1|0"][1] > 330, JSON.stringify(ev)); assert.deepEqual(chooseByPoints(ev.cells, 2, 1), { how: "keep", keep: [0] });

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
