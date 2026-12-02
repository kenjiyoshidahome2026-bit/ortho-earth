// t-hpx-line-height: 線の端点へ地面の高さを焼く道（hpxbuild.ts の bakeLineHeights → scene.ts の hab → 描き手）。
// 守るもの＝①焼いた値＝番地の地面（surfaceHeights）＋HAB_BIAS・地面と同じ誤差の式 ②標高の無い番地・NaN は 0（焼いていない）
// ③結合（mergeTiles）で hab が線分の並びのまま運ばれ、焼いていないタイルの分は 0 ④シェーダ：基の線・classic（X）・md の 3 つとも hab を読む
// node tests/hpx-line-height.mjs
const { bakeLineHeights } = await import("../src/hpxbuild.ts");
const { mergeTiles, opBuffers, HAB_BIAS } = await import("../src/scene.ts");
const { hpxGroundError } = await import("../src/elevation/hpxdem.ts");
const W = await import("../src/gpu/wgsl.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const line = (li, pts) => { const n = pts.length - 1, P1 = new Float32Array(n * 2), P2 = new Float32Array(n * 2); for (let i = 0; i < n; i++) { P1.set(pts[i], i * 2); P2.set(pts[i + 1], i * 2); } return { kind: "line", li, P1, P2, col: new Uint8Array(n * 4), half: new Float32Array(n).fill(1) }; };
const fill = li => ({ kind: "fill", li, pos: new Float32Array(6), col: new Uint8Array(12), idx: new Uint32Array([0, 1, 2]) });
const payload = origin => ({ origin, dl: { ops: [fill(0), line(1, [[0, 0], [0.01, 0], [0.01, 0.02]]), line(2, [[-0.01, 0], [0, 0.01]])] }, labels: [], buildings: null, z: 12, bytes: 0 });
const calls = [];
const dem = { index: async () => ({ minOrder: 2, maxOrder: 9, width: 512 }),
	surfaceHeights: async (order, npix, lons, lats, err, o) => { calls.push({ order, npix, err, o, n: lons.length }); const out = new Float32Array(lons.length); for (let i = 0; i < out.length; i++) out[i] = i === 3 ? NaN : lons[i] * 10 + lats[i]; return out; } };
{
	const p = payload([139, 35]);
	await bakeLineHeights(p, 11, 1234, { dem, maxOrder: 9 });
	const [f, a, b] = p.dl.ops;
	ok(calls.length === 1 && calls[0].n === 6 && calls[0].order === 11 && calls[0].npix === 1234 && calls[0].o.maxOrder === 9, "地面は 1 度だけ引く（線分 3 本＝端点 6 つ）");
	ok(calls[0].err === hpxGroundError(11, 512), `誤差は地面と同じ式（段 11＝${calls[0].err.toFixed(2)} m）`);
	ok(!f.hab && a.hab.length === 4 && b.hab.length === 2, "線の op だけに hab（線分ごとに 2 値）");
	ok(Math.abs(a.hab[0] - (1390 + 35 + HAB_BIAS)) < 0.01 && Math.abs(a.hab[1] - (1390.1 + 35 + HAB_BIAS)) < 0.01, "値＝端点の地面の高さ＋HAB_BIAS（P1・P2 の順）");
	ok(a.hab[3] === 0, "NaN の点は 0（焼いていない）");
	ok(opBuffers(p.dl.ops).includes(a.hab.buffer), "worker から運ぶ束に hab が入る");
	// 結合：焼いたタイルと焼いていないタイル
	const q = payload([139.1, 35]);
	const sc = mergeTiles([{ key: "0/0/0", origin: p.origin }, { key: "0/1/0", origin: q.origin }], k => ({ ops: (k === "0/0/0" ? p : q).dl.ops, buildings: null }), { origin: [139, 35] });
	const L = sc.layers.find(l => l.kind === "line" && l.li === 1);
	ok(L.hab && L.hab.length === L.half.length * 2 && L.hab[0] === a.hab[0] && L.hab[4] === 0 && L.hab[7] === 0, "結合：hab は線分の並びのまま・焼いていないタイルの分は 0");
}
{
	const p = payload([0, 0]);
	await bakeLineHeights(p, 11, 1, { dem: { ...dem, surfaceHeights: async () => null } });
	ok(p.dl.ops.every(op => !op.hab), "標高の無い番地は焼かない（描く側が標高を引く）");
}
{
	const code = t => t.replace(/\/\/.*$/gm, "");
	const base = W.LINE_WGSL, x = W.lineXWgsl(W.LINE_WGSL, "t"), md = W.mdLineWgsl(W.LINE_WGSL, "t");
	ok(base.includes("@location(9) hab: vec2f") && x.includes("@location(9) hab: vec2f"), "基の線・classic（X）は属性 9 で hab を受ける");
	ok(md.includes("@group(3) @binding(2) var<storage, read> HAB: array<vec2f>") && md.includes("let hab = HAB[seg];") && !md.includes("@location(9)"), "md は線分プールと同じ番号の列から hab を引く");
	for (const [n, s] of [["基", base], ["X", x], ["md", md]]) ok(code(s).includes("if (hab.x > 1.0 && hab.y > 1.0) { elA = hab.x - 20000.0; elB = hab.y - 20000.0; } else { elA = elevL(la1); elB = elevL(la2); }"), `${n}：焼いてあれば標高テクスチャを引かない`);
	ok(HAB_BIAS === 20000, "シェーダの 20000 と HAB_BIAS が同じ");
	ok(typeof W.LINE_SH_WGSL === "string" && typeof W.LINE_CLIP_WGSL === "string" && W.LINE_CLIP_WGSL.includes("hab"), "影・断面の派生もそのまま掛かる");
}
process.exit(fails ? 1 : 0);
