// 編集の部品の検定（画面・通信なし）
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
const B = await import("../src/index.ts"), { classifyMesh, buildBox, buildRoof, outlineOf, moveFace, moveVertex, setHeight, placeMesh, joinMesh, zRange, ringArea, tileFrame, tileAt, toTileMesh, checkEdits, emptyEdits, minRect } = B;
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m ?? ""} ${a} ≈ ${b}`);
/** 閉じた立体の体積（床は無い＝足元 z=0 なら床の分は 0） */
const volume = m => { let v = 0; for (let i = 0; i < m.t.length; i += 3) { const [a, b, c] = [0, 1, 2].map(k => m.p.slice(3 * m.t[i + k], 3 * m.t[i + k] + 3)); v += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6; } return v; };
const rect = [[[0, 0], [20, 0], [20, 10], [0, 10]]], L = [[[0, 0], [20, 0], [20, 10], [10, 10], [10, 20], [0, 20]]], hole = [[[0, 0], [20, 0], [20, 20], [0, 20]], [[5, 5], [5, 15], [15, 15], [15, 5]]];

{	// 番地：東京・面 0・極・面の縁・日付変更線で、タイルの座標 ↔ m が往復する
	for (const [lon, lat] of [[139.767, 35.681], [8.54, 47.37], [-74, 40.7], [0.001, 89.9], [-70.66, -33.45], [179.9999, 10], [45, 41.81]]) {
		const n = tileAt(12, lon, lat), f = tileFrame(12, n);
		for (const [x, y] of [[0.5, 0.5], [0.01, 0.99], [1.02, 0.5], [0.5, -0.02]]) { const [e, k] = f.toLocal(x, y), q = f.toTile(e, k); near(q[0], x, 1e-6, `${lon},${lat}`); near(q[1], y, 1e-6, `${lon},${lat}`); }
		const [e, k] = f.fromLonLat(lon, lat), t = f.toTile(e, k); assert.ok(t[0] >= 0 && t[0] <= 1 && t[1] >= 0 && t[1] <= 1, "点は自分のタイルの中");
	}
	const f = tileFrame(12, tileAt(12, 139.767, 35.681)), a = f.toLocal(0, 0), b = f.toLocal(1, 1), c = f.toLocal(1, 0), d = f.toLocal(0, 1);
	near(Math.abs((b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])) / 2 / 1e6, 510.0656 / 12 / 4 ** 12 * 1e6, 0.002, "タイルの面積（km²）");
}
{	// 屋根：高さ・体積・LoD
	const box = buildBox([rect], 6, 3); assert.equal(classifyMesh(box).lod, 1); near(volume(box), 1200, 1e-6, "箱の体積");
	const g = buildRoof([rect], { kind: "gable", eave: 6, rise: 3 }, 0); near(zRange(g)[1], 9, 1e-9); near(volume(g), 1200 + 300, 1e-6, "切妻の体積"); assert.equal(classifyMesh(g).lod, 2);
	const h = buildRoof([rect], { kind: "hip", eave: 6, rise: 3 }, 0); near(zRange(h)[1], 9, 1e-9); near(volume(h), 1200 + 3 * 100 / 2 * 1 + 3 * 100 / 3, 1e-6, "寄棟の体積");
	const s = buildRoof([rect], { kind: "shed", eave: 6, rise: 2 }, 0); near(volume(s), 1200 + 200, 1e-6, "片流れの体積"); near(zRange(s)[1], 8, 1e-9);
	const y = buildRoof([rect], { kind: "pyramid", eave: 6, rise: 3 }, 0); near(volume(y), 1200 + 200, 1e-6, "方形の体積");
	const gl = buildRoof([L], { kind: "gable", eave: 5, rise: 2, angle: 0 }, 0); near(zRange(gl)[1], 7, 1e-9); assert.ok(volume(gl) > 1500);
	near(volume(buildBox([hole], 4, 0)), 1200, 1e-6, "中庭のある箱");
	near(Math.abs(minRect([[0, 0], [10, 10], [5, 15], [-5, 5]]).angle), 45, 1e-9);
}
{	// 立体 → 足形：屋根の形によらず元の足形
	for (const [r, a] of [[rect, 200], [L, 300], [hole, 300]]) for (const kind of ["flat", "gable", "hip", "shed"]) {
		const o = outlineOf(buildRoof([r], { kind, eave: 5, rise: kind === "flat" ? 0 : 2 }, 0)); assert.equal(o.length, 1, kind); near(o[0].reduce((q, x) => q + ringArea(x), 0), a, 0.5, kind); assert.equal(o[0].length, r.length);
	}
}
{	// 面の上げ下げ・頂点・高さ・移動
	const box = buildBox([rect], 6, 0), roof = [...Array(box.t.length / 3).keys()].find(i => [0, 1, 2].every(k => box.p[3 * box.t[3 * i + k] + 2] > 5));
	for (const d of [2, -3]) { const m = moveFace(box, roof, d); near(volume(m), 200 * (6 + d), 1e-6, "屋根を動かした体積"); assert.equal(m.t.length, box.t.length, "余分な面が出ない"); }
	const two = joinMesh(box, buildBox([[[[5, 2], [10, 2], [10, 6], [5, 6]]]], 3, 6)); near(volume(two), 1200 + 60 + 40, 1e-6, "上に載せたブロック（底の面は無い＝40 は底の分）");
	const wall = [...Array(box.t.length / 3).keys()].find(i => i !== roof && [0, 1, 2].some(k => box.p[3 * box.t[3 * i + k] + 2] < 1)); assert.deepEqual(moveFace(box, wall, 2).p, box.p, "壁は上げ下げしない");
	const v = [...Array(box.p.length / 3).keys()].find(i => box.p[3 * i] === 20 && box.p[3 * i + 1] === 10 && box.p[3 * i + 2] === 6);
	const mv = moveVertex(box, v, 2, 0, 0); near(volume(mv), 6 * 210, 1e-6, "角を横へ＝壁は縦のまま"); near(zRange(moveVertex(box, v, 0, 0, 1))[1], 7, 1e-9);
	const g = buildRoof([rect], { kind: "gable", eave: 6, rise: 3 }, 0), t = setHeight(g, 12); near(volume(t), volume(g) + 600, 1e-6, "壁だけ伸びる"); near(zRange(setHeight(g, 2))[1], 2, 1e-9);
	const r = placeMesh(g, 5, -3, 90); near(volume(r), volume(g), 1e-6); near(Math.min(...r.p.filter((_, i) => i % 3 === 0)), 10, 1e-6);
}
{	// 束の格子へ：5 cm ほどの丸めで形が保たれ、巻きは外向き
	const f = tileFrame(12, tileAt(12, 139.767, 35.681)), g = placeMesh(buildRoof([rect], { kind: "hip", eave: 6, rise: 3 }, 4), 300, -200, 17), m = toTileMesh(g, f), back = { p: [], t: [...m.tris], ground: 4 };
	for (let i = 0; i < m.z.length; i++) back.p.push(...f.toLocal(m.xy[2 * i] / 16384, m.xy[2 * i + 1] / 16384), m.z[i] / 100);
	near(volume(back), volume(g), 12, "丸めた後の体積"); assert.equal(classifyMesh(back).lod, 2);
}
{	// 編集の記録の検査
	const e = emptyEdits(12, 5, "0".repeat(64)); e.items["buildings|3"] = { mesh: null, how: "manual" }; assert.equal(checkEdits(JSON.parse(JSON.stringify(e))).npix, 5);
	for (const bad of [null, { ...e, sha: "x" }, { ...e, items: { "roads|1": { mesh: null, how: "manual" } } }, { ...e, items: { "new|1": { how: "manual", mesh: { p: [0, 0, 0], t: [0, 1, 2], ground: 0 } } } }]) assert.throws(() => checkEdits(bad));
}
{
	// 屋上の部品：足形の上に載る物だけを拾い、下の建物の動きに付いて行く
	const own = buildBox([[[[0, 0], [20, 0], [20, 10], [0, 10]]]], 6, 3), up = (x, y) => ({ mesh: buildBox([[[[x, y], [x + 2, y], [x + 2, y + 2], [x, y + 2]]]], 8, 3, 6) }), a = up(4, 4), b = up(30, 4);
	assert.equal(classifyMesh(a.mesh).raised, true); assert.equal(classifyMesh(own).raised, false); assert.deepEqual(B.partsOn(own, [a, b]), [a]);
	{	// 升の中の持ち主：塔屋の上の塔屋も、地面に建つ棟までたどる。下に何も無い立体は none
		const F = B.tileFrame(12, B.tileAt(12, 139.767, 35.681)), mk = (i, mesh) => ({ id: `b${i}`, layer: "buildings3d", index: i, props: {}, mesh, info: classifyMesh(mesh) }), top = { ...a.mesh, p: a.mesh.p.map((v, i) => i % 3 === 2 ? v + 2 : v) };
		const r = B.planStrays({ npix: F.npix, model: { frame: F, buildings: [mk(0, own), mk(1, a.mesh), mk(2, top), mk(3, b.mesh)] }, edits: null }, []);
		assert.deepEqual(r, { strays: [], none: ["b3"], own: [{ id: "b1", owner: "b0", how: "join" }, { id: "b2", owner: "b0", how: "join" }] });
	}
	const f = B.followOwner(a.mesh, own, setHeight(own, 9), 5, 0); assert.deepEqual(zRange(f).map(v => Math.round(v * 1e6) / 1e6), [9, 11]); near(B.centre(f)[0], 10, 1e-9);
	near(B.centre(B.followOwner(a.mesh, own, placeMesh(own, 0, 0, 180), 0, 0, 180))[0], 15, 1e-9, "下の建物の中心まわりに回る");
	const g = B.followOwner(a.mesh, own, { ...own, ground: 5 }); assert.equal(g.ground, 5); near(zRange(g)[0], 6, 1e-9);
}
console.log("✓ bldgedit：番地・屋根・足形・編集・格子・記録");
