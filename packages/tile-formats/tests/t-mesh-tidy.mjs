// メッシュを整えても形が変わらないこと：体積・平面ごとの広さ・閉じ方が、整数のままぴったり同じ
import assert from "node:assert/strict"; import { register } from "node:module";
register("../src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../src/mlt.ts"), { encodeMltMeshLayer } = await import("../src/mlt-mesh.ts"), { tidyMesh, tidyMeshes, tidyStats, simplifyFlat } = await import("../src/mesh-tidy.ts");
const mk = (p, t) => ({ xy: Int32Array.from(p.flatMap(q => [q[0], q[1]])), z: Int32Array.from(p, q => q[2]), tris: Uint32Array.from(t) });
const V = (m, i) => [m.xy[2 * i], m.xy[2 * i + 1], m.z[i]], gcd = (a, b) => b ? gcd(b, a % b) : Math.abs(a);
const look = m => {   // 平面（向きつき）→ 広さ、体積×6、相手のいない辺
	const planes = new Map(), edges = new Map(); let vol = 0;
	for (let i = 0; i < m.tris.length; i += 3) {
		const [a, b, c] = [0, 1, 2].map(k => V(m, m.tris[i + k])), u = b.map((v, k) => v - a[k]), w = c.map((v, k) => v - a[k]), n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], g = gcd(gcd(n[0], n[1]), n[2]);
		for (const [x, y] of [[a, b], [b, c], [c, a]]) { const k = `${x}>${y}`, r = `${y}>${x}`; if (edges.get(r)) edges.set(r, edges.get(r) - 1); else edges.set(k, (edges.get(k) ?? 0) + 1); }
		vol += a[0] * n[0] + a[1] * n[1] + a[2] * n[2]; if (!g) continue; const h = n.map(v => v / g), k = `${h.map(v => v + 0)}|${h[0] * a[0] + h[1] * a[1] + h[2] * a[2]}`; planes.set(k, (planes.get(k) ?? 0) + g);
	}
	return { planes: [...planes].sort(), vol, open: [...edges.values()].reduce((a, b) => a + b, 0) };
};
const prism = (ring, h, z0 = 0) => { const n = ring.length, p = ring.flatMap(([x, y]) => [[x, y, z0], [x, y, z0 + h]]), t = []; for (let i = 0; i < n; i++) { const a = 2 * i, b = 2 * ((i + 1) % n); t.push(a, b, b + 1, a, b + 1, a + 1); } for (let i = 1; i + 1 < n; i++) t.push(1, 2 * i + 1, 2 * i + 3, 0, 2 * i + 2, 2 * i); return mk(p, t); };
const same = (m, r) => { const a = look(m), b = look(r); assert.deepEqual(b.planes, a.planes); assert.equal(b.vol, a.vol); assert.equal(a.open, 0); assert.equal(b.open, 0); };

{	// 箱。辺の途中に頂点がある物は 8 点・12 枚に戻る
	const m = prism([[0, 0], [50, 0], [100, 0], [100, 40], [100, 80], [0, 80]], 900), r = tidyMesh(m); same(m, r); assert.equal(r.z.length, 8); assert.equal(r.tris.length, 36);
	assert.deepEqual([...r.z], [0, 900, 0, 900, 0, 900, 0, 900], "柱ごとに下・上");
}
{	// 同じ位置の頂点・同じ三角形・つぶれた三角形・使わない頂点
	const m = prism([[0, 0], [70, 10], [60, 80], [-5, 60]], 500), n = m.z.length, d = mk([...Array.from({ length: n }, (_, i) => V(m, i)), ...Array.from({ length: n }, (_, i) => V(m, i)), [999, 999, 9]], [...m.tris.slice(0, 18), ...Array.from(m.tris.slice(18), v => v + n), ...m.tris.slice(0, 3), 0, n, 1]);
	const st = tidyStats(), r = tidyMesh(d, st); same(m, r); assert.equal(r.z.length, n); assert.equal(st.sameTris, 1); assert.equal(tidyMesh(mk([[0, 0, 0], [1, 1, 1], [2, 2, 2]], [0, 1, 2])), null);
}
{	// 斜めの足形・凹んだ足形・積み重ねた箱を乱数で
	let s = 11; const R = n => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) % n;
	for (let k = 0; k < 400; k++) {
		const w = 20 + R(200), d = 20 + R(200), a = 1 + R(9), b = R(9), q = (x, y) => [x * a - y * b, x * b + y * a], ring = [[0, 0], [w, 0], [2 * w, 0], [2 * w, d], [w, d], [0, d]].map(v => q(...v)), m = prism(ring, 100 + R(2000), R(50)), r = tidyMesh(m); same(m, r); assert.ok(r.z.length <= m.z.length);
		assert.deepEqual(tidyMesh(r), r, "2 度かけても同じ");
	}
}
{	// 層：まったく同じ棟は 1 つ、位置の違う棟は残る。添字を差で書いても、公式の解読器でそのまま解ける
	const a = prism([[0, 0], [50, 0], [50, 30], [0, 30]], 700), b = prism([[90, 0], [140, 0], [140, 30], [90, 30]], 700), t = tidyMeshes([a, b, a, a], [1, 2, 1, 3]);
	assert.equal(t.stats.sameMeshes, 1); assert.deepEqual([...t.from].sort(), [0, 1, 3]);
	for (const deltaIndex of [false, true]) { const L = decodeMLT(encodeMltMeshLayer("buildings3d", 16384, t.meshes, t.ground, { deltaIndex })).buildings3d; L.features.forEach((f, i) => { assert.deepEqual([...f.geom.coords], [...t.meshes[i].xy]); assert.deepEqual([...f.geom.mesh.z], [...t.meshes[i].z]); assert.deepEqual([...f.geom.mesh.tris], [...t.meshes[i].tris]); assert.equal(f.props.ground, t.ground[i]); }); }
}
{	// 丸める前：途中の頂点は外れ、円柱の壁は痩せない
	const box = prism([[0, 0], [5000, 0.4], [10000, 0], [10000, 8000], [0, 8000]], 6000), f = m => ({ p: Array.from(m.z, (_, i) => V(m, i).map(v => v / 1000)).flat(), t: [...m.tris] }); assert.equal(simplifyFlat(f(box)).p.length / 3, 8);
	const cyl = prism(Array.from({ length: 256 }, (_, i) => [Math.cos(i * Math.PI / 128), Math.sin(i * Math.PI / 128)].map(v => Math.round(10000 * v))), 5000), r = simplifyFlat(f(cyl)); let v = 0; for (let i = 0; i < r.t.length; i += 3) { const [a, b, c] = [0, 1, 2].map(k => r.p.slice(3 * r.t[i + k], 3 * r.t[i + k] + 3)); v += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]); }
	assert.ok(Math.abs(v / 6 / (Math.PI * 500) - 1) < 1e-3, `円柱の体積 ${v / 6}`);
}
console.log("✓ mesh-tidy：形は同じまま、重なりが無くなる");
