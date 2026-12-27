// 升の外へ動かした建物を、行き先の升へ渡す検定：屋上の立体・LoD3 の置き方・橋・新しい棟も一緒に。境目を形の直しだけで行き来しない
process.env.HPX_AUTHALIC = "1";
import assert from "node:assert/strict";
const B = await import("../src/index.ts"), O = 12, A = B.tileAt(O, 139.767, 35.681), f = B.tileFrame(O, A), sq = (x, y, s) => [[[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]]], near = (a, b, e = 0.02) => assert.ok(Math.abs(a - b) <= e, `${a} ≠ ${b}`);
const n0 = B.neighboursOf(f).find(n => n.edge), N = n0.npix, g = n0.frame, sha = n => String(n % 10).repeat(64), item = (id, mesh, source) => ({ id, layer: id.split("|")[0], index: 0, props: source ? { source } : {}, mesh, info: B.classifyMesh(mesh) });
const box = B.buildBox(sq(0, 0, 20), 10, 5), top = B.buildBox(sq(5, 5, 4), 14, 5, 10), other = B.buildBox(sq(-100, 0, 20), 10, 5), bridge = B.buildBox(sq(0, 100, 10), 6, 5, 5);
const cells = { [A]: { frame: f, buildings: [item("buildings3d|0", box, "plateau"), item("buildings3d|1", top, "plateau"), item("buildings3d|2", other)], structures: [item("bridges3d|0", bridge, "osm")], trees: [], other: {} }, [N]: { frame: g, buildings: [item("buildings3d|0", other)], structures: [], trees: [], other: {} } };
const load = async n => ({ sha: sha(n), model: cells[n] }), [de, dn] = f.fromLonLat(g.lon, g.lat), go = m => B.placeMesh(m, de, dn), hand = mesh => ({ mesh, how: "manual" }), start = items => ({ ...B.emptyEdits(O, A, sha(A)), items });
{
	const ref = { sha: "a".repeat(16), bytes: 9, scale: 1, deg: 30, e: de, n: dn, z: 0 }, e = start({ "buildings3d|0": { ...hand(go(box)), glb: ref, lod: 3 }, "buildings3d|1": hand(go(top)), "bridges3d|0": hand(go(bridge)), "new|1": hand(go(B.buildBox(sq(40, 40, 8), 9, 5))), "buildings3d|2": hand(B.setHeight(other, 20)) }), keep = structuredClone(e);
	const mine = { ...B.emptyEdits(O, N, sha(N)), items: { "new|1": hand(other) } }, r = await B.handOver([e, mine], load); assert.deepEqual(e, keep, "元の記録は変えない＝取り消せる"); assert.equal(Object.keys(mine.items).length, 1);
	const a = r.edits.find(x => x.npix === A), b = r.edits.find(x => x.npix === N); assert.equal(r.edits.length, 2); assert.deepEqual(a.items, { "buildings3d|0": hand(null), "buildings3d|1": hand(null), "bridges3d|0": hand(null), "buildings3d|2": e.items["buildings3d|2"] }, "元の升からは外れ、動かさない棟は残る");
	assert.deepEqual(Object.keys(b.items).sort(), ["new-bridges3d|1", "new|1", "new|2", "new|3", "new|4"], "行き先の升の編集とぶつからない"); B.checkEdits(b); B.checkEdits(a);
	const h = r.handed.find(x => x.id === "buildings3d|0"), m = b.items[h.toId], [x, y] = B.centre(m.mesh); near(x, 10); near(y, 10); assert.equal(m.mesh.ground, 5); assert.equal(m.was, "plateau"); assert.equal(m.source, undefined); near(m.glb.e, 0); near(m.glb.n, 0); assert.equal(m.glb.deg, 30); assert.equal(b.items["new-bridges3d|1"].was, "osm");
	const [lon, lat] = f.toLonLat(...B.centre(e.items["buildings3d|0"].mesh)), [lon2, lat2] = g.toLonLat(x, y); near(lon, lon2, 1e-9); near(lat, lat2, 1e-9);
}
{   // 境目：建物の中心は中・屋上の立体の中心だけが外 → 渡さない。行き先に記録が無ければ、作る
	let s = 0; while (!B.isOutside(f, B.placeMesh(box, de * s, dn * s))) s += 0.0005; const e = start({ "buildings3d|0": hand(B.placeMesh(box, de * (s - 0.001), dn * (s - 0.001))), "buildings3d|1": hand(B.placeMesh(top, de * (s + 0.002), dn * (s + 0.002))) });
	assert.equal((await B.handOver([e], load)).handed.length, 0, "屋上の立体だけでは移らない"); const r = await B.handOver([start({ "new|1": hand(go(box)) })], load); assert.deepEqual(r.edits.map(x => [x.npix, x.sha, Object.keys(x.items)]), [[A, sha(A), []], [N, sha(N), ["new|1"]]]);
	const edge = B.placeMesh(box, de * s, dn * s); assert.equal(B.hasLeft(f, edge, B.setHeight(edge, 20)), false, "元から境の外にある棟は、直しただけでは移らない"); assert.equal(B.hasLeft(f, edge, B.placeMesh(edge, de * 0.1, dn * 0.1)), true); assert.equal(B.hasLeft(f, go(box), box), false, "戻せば移らない");
}
assert.equal((await B.handOver([start({ "buildings3d|0": { mesh: go(box), how: "lidar" } })], load)).handed.length, 0, "点群で組んだ棟は対象にしない"); assert.equal((await B.handOver([{ ...start({ "new|1": hand(go(box)) }), sha: "f".repeat(64) }], load)).handed.length, 0, "古い記録は触らない");
console.log("✓ bldgedit：升の外へ動かした建物を、行き先の升へ渡す");
