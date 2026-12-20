// t-ground-mesh: タイルの地面の網（gpu/groundmesh.ts）。node tests/ground-mesh.mjs
// 守るもの＝①歩幅 1 は rtinGridMesh と同じ三角形 ②どの歩幅も塊をちょうど覆い、縁は全部の角を通る（隙間なし）③groundSurfaceAt が網の面と同じ高さ ④塊のずれ（これで歩幅を選ぶ）
import { groundMesh, groundSurfaceAt, groundBlocks, GROUND_STEPS } from "../src/gpu/groundmesh.ts";
import { rtinGridMesh } from "../src/elevation/hpxrtin.ts";
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const K = 16, N = K + 1, g = groundMesh(K), V = k => [g.vert[3 * k], g.vert[3 * k + 1]], key = t => t.map(p => p.join(",")).sort().join("|");
const tris = r => { const o = []; for (let i = g.ranges[r][0]; i < g.ranges[r][0] + g.ranges[r][1]; i += 3) o.push([g.tri[i], g.tri[i + 1], g.tri[i + 2]].map(V)); return o; };
const m = rtinGridMesh(N, false), want = new Set(); for (let i = 0; i < m.tri.length; i += 3) want.add(key([0, 1, 2].map(q => [m.xy[2 * m.tri[i + q]], m.xy[2 * m.tri[i + q] + 1]])));
const t1 = tris(0); ok(t1.length === want.size && t1.every(t => want.has(key(t))), "歩幅 1＝今までの網と同じ三角形");
const h = Float64Array.from({ length: N * N }, (_, i) => Math.sin(i * 12.9898) * 1000), H = p => h[p[1] * N + p[0]];
GROUND_STEPS.forEach((s, r) => {
	const T = tris(r), area = T.map(([a, b, c]) => ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2), E = new Map();
	for (const t of T) for (let q = 0; q < 3; q++) { const e = key([t[q], t[(q + 1) % 3]]); E.set(e, (E.get(e) || 0) + 1); }
	const open = [...E].filter(e => e[1] === 1).map(e => e[0].split("|").map(p => p.split(",").map(Number)));
	ok(area.every(a => a > 0) && area.reduce((a, b) => a + b) === K * K && Math.max(...E.values()) <= 2, `歩幅 ${s}：重なりも裏返りも無く塊を覆う（${T.length} 枚）`);
	ok(open.length === 4 * K && open.every(([a, b]) => Math.hypot(a[0] - b[0], a[1] - b[1]) === 1), `歩幅 ${s}：縁は全部の角を通る`);
	let worst = 0; for (const [a, b, c] of T) for (const [u, v] of [[1 / 3, 1 / 3], [.1, .7], [.6, .3], [.02, .03]]) {
		const w = 1 - u - v, x = a[0] * w + b[0] * u + c[0] * v, y = a[1] * w + b[1] * u + c[1] * v;
		worst = Math.max(worst, Math.abs(H(a) * w + H(b) * u + H(c) * v - groundSurfaceAt(K, s, x, y).reduce((z, q) => z + H(q) * q[2], 0)));
	}
	ok(worst < 1e-6, `歩幅 ${s}：groundSurfaceAt＝描く面`);
});
const n = 129, flat = groundBlocks(new Uint16Array(n * n).fill(7), n); ok(flat.nb === 8 && flat.err.every(e => e.every(v => v === 0)), "平らなら落としてもずれない");
const pk = new Uint16Array(n * n); pk[(16 * 2 + 5) * n + 16 * 3 + 7] = 900; const b = groundBlocks(pk, n); ok(b.err[0][2 * 8 + 3] === 900 && b.hi[2 * 8 + 3] === 900 && b.err[0].filter(v => v > 0).length === 1, "落とす頂の高さがその塊のずれになる");
const sm = groundBlocks(new Uint16Array(81), 9); ok(sm.K === 8 && sm.err[0][0] === 0 && sm.err[1][0] === Infinity && groundMesh(8).ranges[2][1] === 0, "小さい塊は歩幅 4 にしない");
process.exit(fails ? 1 : 0);
