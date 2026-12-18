// t-hpx-line-height: 線の端点の焼いた高さ（op.hab＝今はトンネルだけ・ほかの線は GPU が地面を読む）を運ぶ道（scene.ts → 描き手）と、建物の焼いた足元。
// 守るもの＝①結合（mergeTiles）で hab が線分の並びのまま運ばれ、焼いていないタイルの分は 0 ②シェーダ：基の線・classic（X）・md の 3 つとも hab を読む
// node tests/hpx-line-height.mjs
const { mergeTiles, opBuffers, HAB_BIAS, bldAnchorBaked } = await import("../src/scene.ts");
const W = await import("../src/gpu/wgsl.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const line = (li, pts) => { const n = pts.length - 1, P1 = new Float32Array(n * 2), P2 = new Float32Array(n * 2); for (let i = 0; i < n; i++) { P1.set(pts[i], i * 2); P2.set(pts[i + 1], i * 2); } return { kind: "line", li, P1, P2, col: new Uint8Array(n * 4), half: new Float32Array(n).fill(1) }; };
const fill = li => ({ kind: "fill", li, pos: new Float32Array(6), col: new Uint8Array(12), idx: new Uint32Array([0, 1, 2]) });
const payload = origin => ({ origin, dl: { ops: [fill(0), line(1, [[0, 0], [0.01, 0], [0.01, 0.02]]), line(2, [[-0.01, 0], [0, 0.01]])] }, labels: [], buildings: null, z: 12, bytes: 0 });
{
	// 結合：高さを焼いたタイル（トンネル＝build.ts の writeTunnelHab）と焼いていないタイル
	const p = payload([139, 35]), q = payload([139.1, 35]), a = p.dl.ops[1];
	a.hab = Float32Array.from([500, 510, 510, 520].map(h => h + HAB_BIAS));
	ok(opBuffers(p.dl.ops).includes(a.hab.buffer), "worker から運ぶ束に hab が入る");
	const sc = mergeTiles([{ key: "0/0/0", origin: p.origin }, { key: "0/1/0", origin: q.origin }], k => ({ ops: (k === "0/0/0" ? p : q).dl.ops, buildings: null }), { origin: [139, 35] });
	const L = sc.layers.find(l => l.kind === "line" && l.li === 1);
	ok(L.hab && L.hab.length === L.half.length * 2 && L.hab[0] === a.hab[0] && L.hab[4] === 0 && L.hab[7] === 0, "結合：hab は線分の並びのまま・焼いていないタイルの分は 0");
}
{
	const code = t => t.replace(/\/\/.*$/gm, "");
	const base = W.LINE_WGSL, x = W.lineXWgsl(W.LINE_WGSL, "t"), md = W.mdLineWgsl(W.LINE_WGSL, "t");
	ok(base.includes("@location(9) hab: vec2f") && x.includes("@location(9) hab: vec2f"), "基の線・classic（X）は属性 9 で hab を受ける");
	ok(md.includes("@group(3) @binding(2) var<storage, read> HAB: array<vec2f>") && md.includes("let hab = HAB[seg];") && !md.includes("@location(9)"), "md は線分プールと同じ番号の列から hab を引く");
	for (const [n, s] of [["基", base], ["X", x], ["md", md]]) ok(code(s).includes("if (hab.x > 1.0 && hab.y > 1.0) { elA = hab.x - 20000.0; elB = hab.y - 20000.0; } else { elA = elevLine(la1); elB = elevLine(la2); }") && code(s).includes("fn groundAt(ll: vec2f) -> vec2f"), `${n}：焼いてあれば標高テクスチャを引かない`);
	ok(HAB_BIAS === 20000, "シェーダの 20000 と HAB_BIAS が同じ");
	ok(typeof W.LINE_SH_WGSL === "string" && typeof W.LINE_CLIP_WGSL === "string" && W.LINE_CLIP_WGSL.includes("hab"), "影・断面の派生もそのまま掛かる");
}
// 建物：足元は束に焼いた地面（buildings.base・頂点ごと・m＋HAB_BIAS）。描き手へは基準点の列で渡す（x > 1000＝焼いた高さ）
{
	const bld = () => ({ pos: new Float32Array(15), shade: new Float32Array(5).fill(1), anchor: new Float32Array([0.01, 0.02, 0.01, 0.02, 0.01, 0.02, 0.03, 0, 0.03, 0]) });
	const p = { origin: [139, 35], dl: { ops: [] }, labels: [], buildings: bld(), z: 15, bytes: 0 };
	p.buildings.base = new Float32Array([1425.1, 1425.1, 1425.1, 1425.3, 1425.3].map(h => h + HAB_BIAS));
	const b = p.buildings.base;
	const an = bldAnchorBaked(p.buildings);
	ok(an !== p.buildings.anchor && Math.abs(an[0] - b[0]) < 1e-3 && an[1] === 0 && an[6] === b[3] && p.buildings.anchor[0] === Math.fround(0.01), "描き手へ渡す基準点の列＝[高さ, 0]（元の基準点は書き換えない）");
	const q = { origin: [139.1, 35], buildings: bld() };
	ok(bldAnchorBaked(q.buildings) === q.buildings.anchor, "焼いていない建物は基準点のまま");
	const sc = mergeTiles([{ key: "0/0/0", origin: p.origin }, { key: "0/1/0", origin: q.origin }], k => ({ ops: [], buildings: (k === "0/0/0" ? p : q).buildings }), { origin: [139, 35] });
	ok(sc.buildings.base && sc.buildings.base.length === 10 && sc.buildings.base[0] === b[0] && sc.buildings.base[5] === 0, "結合：base は頂点の並びのまま・焼いていないタイルの分は 0");
	const m = bldAnchorBaked(sc.buildings);
	ok(m[0] === b[0] && Math.abs(m[10] - (0.1 + 0.01)) < 1e-5, "結合後：焼いた頂点は高さ・焼いていない頂点は（原点を合わせた）基準点");
	ok(opBuffers([], p.buildings).includes(b.buffer), "worker から運ぶ束に base が入る");
	const code = t => t.replace(/\/\/.*$/gm, "");
	for (const [n, s] of [["基", W.BUILDING_WGSL], ["影を受ける", W.BUILDING_SH_WGSL], ["影を落とす", W.BUILDING_CAST_WGSL], ["断面", W.BUILDING_CLIP_WGSL], ["md", W.mdBldWgsl(W.BUILDING_WGSL, "t")]])
		ok(code(s).includes("if (a_anchor.x > 1000.0) { base = (a_anchor.x - 20000.0) * F.elevP.x; }"), `建物のシェーダ（${n}）：焼いてあれば標高テクスチャを引かない`);
	ok(W.mdBldWgsl(W.BUILDING_WGSL, "t").includes("select(a_tile + a_anchor0, a_anchor0, a_anchor0.x > 1000.0)"), "md：焼いた高さの列にはタイルの原点の差を足さない");
}
process.exit(fails ? 1 : 0);
