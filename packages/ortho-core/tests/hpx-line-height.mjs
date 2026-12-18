// t-hpx-line-height: 線の端点へ地面の高さを焼く道（hpxbuild.ts の bakeLineHeights → scene.ts の hab → 描き手）。
// 守るもの＝①焼いた値＝番地の地面（surfaceHeights）＋HAB_BIAS・地面と同じ誤差の式 ②標高の無い番地・NaN は 0（焼いていない）
// ③結合（mergeTiles）で hab が線分の並びのまま運ばれ、焼いていないタイルの分は 0 ④シェーダ：基の線・classic（X）・md の 3 つとも hab を読む
// node tests/hpx-line-height.mjs
const { bakeLineHeights, bakeBuildingHeights, straightenTunnels } = await import("../src/hpxbuild.ts");
const { mergeTiles, opBuffers, HAB_BIAS, bldAnchorBaked } = await import("../src/scene.ts");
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
	// 線の高さは GPU が地面のタイルから読む（2026-12-18）＝トンネルの無いタイルは引かない（標高を待たない）
	await bakeLineHeights(p, 11, 1234, { dem, maxOrder: 9 });
	ok(calls.length === 0 && p.dl.ops.every(op => !op.hab), "トンネルの無いタイルは地面を引かない＝標高を待たずに出す");
	await bakeLineHeights(p, 11, 1234, { dem, maxOrder: 9 }, new Set([1, 2]));
	const [f, a, b] = p.dl.ops;
	ok(calls.length === 1 && calls[0].n === 6 && calls[0].order === 11 && calls[0].npix === 1234 && calls[0].o.maxOrder === 9, "トンネルの線だけ地面を 1 度だけ引く（線分 3 本＝端点 6 つ）");
	ok(calls[0].err === hpxGroundError(11, 512), `誤差は地面と同じ式（段 11＝${calls[0].err.toFixed(2)} m）`);
	ok(!f.hab && a.hab.length === 4 && b.hab.length === 2, "線の op だけに hab（線分ごとに 2 値）");
	ok([...a.hab, ...b.hab].every(h => h > HAB_BIAS + 1000), "トンネルの線＝地面の高さ＋HAB_BIAS から坑口の無い鎖は最も低い所で水平（値の細部は hpx-tunnel.mjs）");
	ok(opBuffers(p.dl.ops).includes(a.hab.buffer), "worker から運ぶ束に hab が入る");
	// 結合：焼いたタイルと焼いていないタイル
	const q = payload([139.1, 35]);
	const sc = mergeTiles([{ key: "0/0/0", origin: p.origin }, { key: "0/1/0", origin: q.origin }], k => ({ ops: (k === "0/0/0" ? p : q).dl.ops, buildings: null }), { origin: [139, 35] });
	const L = sc.layers.find(l => l.kind === "line" && l.li === 1);
	ok(L.hab && L.hab.length === L.half.length * 2 && L.hab[0] === a.hab[0] && L.hab[4] === 0 && L.hab[7] === 0, "結合：hab は線分の並びのまま・焼いていないタイルの分は 0");
}
{
	const p = payload([0, 0]);
	await bakeLineHeights(p, 11, 1, { dem: { ...dem, surfaceHeights: async () => null } }, new Set([1, 2]));
	ok(p.dl.ops.every(op => !op.hab), "標高の無い番地は焼かない（描く側が標高を引く）");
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
// 建物：足元（1 棟＝1 つの基準点）の高さを焼く＝buildings.base（頂点ごと）。同じ基準点が続く頂点は 1 度だけ引く。描き手へは基準点の列で渡す（x > 1000＝焼いた高さ）
{
	const bld = () => ({ pos: new Float32Array(15), shade: new Float32Array(5).fill(1), anchor: new Float32Array([0.01, 0.02, 0.01, 0.02, 0.01, 0.02, 0.03, 0, 0.03, 0]) });
	const p = { origin: [139, 35], dl: { ops: [] }, labels: [], buildings: bld(), z: 15, bytes: 0 };
	calls.length = 0;
	await bakeBuildingHeights(p, 12, 77, { dem });
	ok(calls.length === 1 && calls[0].n === 2 && calls[0].order === 12 && calls[0].npix === 77, "建物：基準点は棟ごとに 1 度だけ引く（5 頂点＝2 棟）");
	const b = p.buildings.base;
	ok(b.length === 5 && Math.abs(b[0] - (1390.1 + 35.02 + HAB_BIAS)) < 0.01 && b[0] === b[2] && Math.abs(b[3] - (1390.3 + 35 + HAB_BIAS)) < 0.01, "建物：base＝足元の地面の高さ＋HAB_BIAS（頂点ごと）");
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
{
	// トンネル（2026-12-12）：坑口と坑口の間は直線・坑口が 1 つなら水平・坑口が無ければ鎖の上の最も低い所で水平・地上の線はそのまま
	const mk = (li, pts, hs) => { const o = line(li, pts); o.hab = Float32Array.from(hs); return o; };
	const road = mk(1, [[-0.01, 0], [0, 0]], [500, 500]), road2 = mk(1, [[0.03, 0], [0.04, 0]], [700, 700]);
	const tun = mk(9, [[0, 0], [0.01, 0], [0.03, 0]], [500, 900, 900, 700]);   // 両端が坑口（地上の道とつながる）・中は山の上 900
	straightenTunnels([road, road2, tun], new Set([9]));
	ok(Math.abs(tun.hab[0] - 500) < 1e-3 && Math.abs(tun.hab[3] - 700) < 1e-3 && Math.abs(tun.hab[1] - (500 + 200 / 3)) < 1e-2 && tun.hab[1] === tun.hab[2], "両端が坑口：長さに比例した直線（山の上の 900 を通らない）");
	ok(road.hab[0] === 500 && road2.hab[1] === 700, "地上の線はそのまま");
	const one = mk(9, [[0, 0], [0.01, 0], [0.02, 0.01]], [500, 900, 900, 950]);   // 片方だけ坑口（右はタイルの縁で切れた）
	straightenTunnels([road, one], new Set([9]));
	ok([...one.hab].every(h => Math.abs(h - 500) < 1e-3), "坑口が 1 つ：その高さで水平");
	const none = mk(9, [[0.1, 0.1], [0.11, 0.1]], [1200, 800]);
	straightenTunnels([road, none], new Set([9]));
	ok(none.hab[0] === 800 && none.hab[1] === 800, "坑口が無い：鎖の上の最も低い所で水平");
	const raw = mk(9, [[0, 0], [0.01, 0]], [0, 0]);
	straightenTunnels([road, raw], new Set([9]));
	ok(raw.hab[0] === 0 && raw.hab[1] === 0, "地面を焼けなかった鎖はそのまま（0＝描く側が引く）");
}
process.exit(fails ? 1 : 0);
