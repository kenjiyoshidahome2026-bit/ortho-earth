// メッシュを整えても形が変わらないこと：体積・平面ごとの広さ・閉じ方が、整数のままぴったり同じ
import assert from "node:assert/strict"; import { register } from "node:module";
register("../src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../src/mlt.ts"), { encodeMltMeshLayer } = await import("../src/mlt-mesh.ts"), { tidyMeshes, weldTile, stripOrder } = await import("../src/mesh-tidy.ts");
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

const st0 = () => ({ sameVerts: 0, flatTris: 0, sameTris: 0, sameMeshes: 0 }), tidy = (m, st = st0()) => stripOrder(weldTile(m, st));
{	// 同じ位置の頂点・同じ三角形・つぶれた三角形・使わない頂点
	const m = prism([[0, 0], [70, 10], [60, 80], [-5, 60]], 500), n = m.z.length, d = mk([...Array.from({ length: n }, (_, i) => V(m, i)), ...Array.from({ length: n }, (_, i) => V(m, i)), [999, 999, 9]], [...m.tris.slice(0, 18), ...Array.from(m.tris.slice(18), v => v + n), ...m.tris.slice(0, 3), 0, n, 1]);
	const st = st0(), r = tidy(d, st); same(m, r); assert.equal(r.z.length, n); assert.deepEqual(st, { sameVerts: n, flatTris: 1, sameTris: 1, sameMeshes: 0 }); assert.equal(weldTile(mk([[0, 0, 0], [1, 1, 1], [2, 2, 2]], [0, 1, 2]), st0()), null);
}
{	// 並べ替えは、三角形（位置と巻き）の集まりを変えない。離れた塊・辺を 3 枚で分け合う形・使わない頂点でも
	const bag = m => { const o = []; for (let i = 0; i < m.tris.length; i += 3) { const q = [0, 1, 2].map(k => V(m, m.tris[i + k]).join()), k = q.indexOf([...q].sort()[0]); o.push([q[k], q[(k + 1) % 3], q[(k + 2) % 3]].join(" ")); } return o.sort(); };
	let s = 11; const R = n => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) % n;
	for (let k = 0; k < 400; k++) {
		const N = 3 + R(30), p = [...new Set(Array.from({ length: N }, () => [R(40), R(40), R(9)].join()))].map(q => q.split(",").map(Number)), t = []; for (let i = 0; i < R(60); i++) { const [a, b, c] = [R(p.length), R(p.length), R(p.length)]; if (a !== b && b !== c && c !== a) t.push(a, b, c); }
		const m = mk(p, t), r = stripOrder(m); assert.deepEqual(bag(r), bag(m)); assert.equal(r.z.length, p.length); assert.deepEqual(Array.from(r.z, (_, i) => V(r, i).join()).sort(), p.map(q => q.join()).sort());
	}
	const w = 90, q = prism([[0, 0], [w, 4], [2 * w, 0], [2 * w, 50], [0, 50]], 700, 30), r = tidy(q); same(q, r);
}
{	// 層：まったく同じ棟は 1 つ、位置の違う棟は残る。添字を差で書いても、公式の解読器でそのまま解ける
	const a = prism([[0, 0], [50, 0], [50, 30], [0, 30]], 700), b = prism([[90, 0], [140, 0], [140, 30], [90, 30]], 700), t = tidyMeshes([a, b, a, a], [1, 2, 1, 3]);
	assert.equal(t.stats.sameMeshes, 1); assert.deepEqual(t.from, [0, 1, 3]);
	for (const deltaIndex of [false, true]) { const L = decodeMLT(encodeMltMeshLayer("buildings3d", 16384, t.meshes, t.ground, { deltaIndex })).buildings3d; L.features.forEach((f, i) => { assert.deepEqual([...f.geom.coords], [...t.meshes[i].xy]); assert.deepEqual([...f.geom.mesh.z], [...t.meshes[i].z]); assert.deepEqual([...f.geom.mesh.tris], [...t.meshes[i].tris]); assert.equal(f.props.ground, t.ground[i]); }); }
}
console.log("✓ mesh-tidy：形は同じまま、重なりが無くなる");
