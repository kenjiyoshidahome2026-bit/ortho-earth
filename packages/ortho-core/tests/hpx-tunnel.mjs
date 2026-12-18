// t-hpx-tunnel: トンネルを坑口と坑口を結ぶ直線の高さで描く（2026-12-17・Kenji「入口と出口を標高差を少なく結んでほしい」）。
// 守るもの＝①焼き：トンネルの way を端と端でつなぎ、まとまりの端を坑口にする（道と鉄道は別・9 つ以上は way ごと） ②属性 tun の形
// ③読む側：点を坑口 A→B へ投影した高さ（縁で切れても同じ点は同じ高さ）・坑口 3 つ以上は近い 2 つ ④build.ts：トンネルの層の線分に hab（m＋HAB_BIAS）・坑口の無い地物は 0
// ⑤bakeLineHeights（?ground=tiles）が坑口の高さを地面で上書きしない
// node tests/hpx-tunnel.mjs
const { tunnelPortals, tunnelAttr } = await import("../scripts/lib/tunnel-portals.mjs");
const { parseTunnelPortals, tunnelHeightAt } = await import("../src/tunnel.ts");
const { buildTileDrawList } = await import("../src/build.ts");
const { bakeLineHeights } = await import("../src/hpxbuild.ts");
const { HAB_BIAS } = await import("../src/scene.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const near = (a, b, e = 1e-3) => Math.abs(a - b) < e;
{
	// 3 本の way がつながる道のトンネル（A─B─C─D）＋同じ点を通る鉄道のトンネル（別のまとまり）＋輪
	const ways = [
		{ parts: [[[8.0, 46.0], [8.01, 46.0]]], group: "h" },
		{ parts: [[[8.01, 46.0], [8.02, 46.0]]], group: "h" },
		{ parts: [[[8.03, 46.0], [8.02, 46.0]]], group: "h" },   // 逆向きでもつながる
		{ parts: [[[8.01, 46.0], [8.01, 46.05]]], group: "r" },
		{ parts: [[[9, 47], [9.01, 47], [9, 47]]], group: "h" },
	];
	const ps = tunnelPortals(ways);
	ok(ps[0].length === 2 && ps[0] === ps[1] && ps[1] === ps[2], "つながる way は同じ坑口の組");
	ok(ps[0].some(q => q[0] === 8.0) && ps[0].some(q => q[0] === 8.03), "坑口＝まとまりの両端（8.00 と 8.03）");
	ok(ps[3].length === 2 && ps[3][0][0] === 8.01 && ps[3][1][1] === 46.05, "鉄道は道とまとめない＝自分の両端");
	ok(ps[4] === null, "輪（両端が同じ点）は坑口を決めない");
	ok(tunnelAttr(ps[0], [1000.26, 812.7]) === "8,46,1000.5;8.03,46,812.5", `tun の形（${tunnelAttr(ps[0], [1000.26, 812.7])}）`);
	// 9 つ以上の端（地下鉄の網）＝way ごと
	const star = Array.from({ length: 9 }, (_, i) => ({ parts: [[[0, 0], [Math.cos(i), Math.sin(i)]]], group: "r" }));
	const sp = tunnelPortals(star);
	ok(sp.every((p, i) => p.length === 2 && p[1][0] === Math.cos(i)), "坑口が 9 つ以上＝way ごとの両端");
}
{
	const pp = parseTunnelPortals("8,46,1000;8.03,46,700");
	ok(pp && pp.length === 6, "tun を読む");
	ok(parseTunnelPortals("8,46,1000") === null && parseTunnelPortals("x") === null && parseTunnelPortals(undefined) === null, "読めない・坑口 1 つは null");
	ok(near(tunnelHeightAt(8, 46, pp), 1000) && near(tunnelHeightAt(8.03, 46, pp), 700) && near(tunnelHeightAt(8.015, 46.001, pp), 850), "高さ＝坑口の間の直線（中ほどは 850 m）");
	ok(near(tunnelHeightAt(7.9, 46, pp), 1000) && near(tunnelHeightAt(8.1, 46, pp), 700), "坑口の外は坑口の高さ");
	const p3 = parseTunnelPortals("0,0,100;1,0,200;0,1,500");
	ok(near(tunnelHeightAt(0.5, 0, p3), 150), "坑口 3 つ＝近い 2 つを結ぶ");
	const pw = parseTunnelPortals("179.99,0,100;-179.99,0,300");
	ok(near(tunnelHeightAt(180, 0, pw), 200), "経度 180 度を跨ぐトンネル");
}
{
	// build.ts（焼き→解読→枠→組み立て）：トンネルの層（metadata ortho:tunnel）の線分に hab。坑口の無い地物は 0・トンネルでない層は hab 無し
	const { encodeHpxVt, hpxTileGeoms } = await import("../src/healpixvt.ts");
	const { hpxToTileFrame } = await import("../src/tilegrid.ts");
	const { buildHpxTilePayload } = await import("../src/tilepayload.ts");
	const { decodeMVT } = await import("../src/decode.ts");
	const { lonLatToNest } = await import("../src/healpix.ts");
	const C = [139.767, 35.681], ORDER = 12, A = [C[0] - 0.002, C[1]], B = [C[0] + 0.002, C[1] + 0.001];
	const home = lonLatToNest(C[0], C[1], ORDER), feats = [];
	const add = (coords, props) => { for (const t of hpxTileGeoms({ type: "line", coords: [coords] }, ORDER)) if (t.npix === home) feats.push({ type: "line", parts: t.parts, props }); };
	add([A, C, B], { kind: "rail", is_tunnel: 1, tun: `${A[0]},${A[1]},1000;${B[0]},${B[1]},500` });
	add([[C[0] - 0.002, C[1] - 0.001], [C[0] + 0.002, C[1] - 0.001]], { kind: "rail", is_tunnel: 1 });
	const style = { layers: [
		{ id: "t", type: "line", "source-layer": "roads", metadata: { "ortho:tunnel": true }, filter: ["has", "is_tunnel"], paint: { "line-color": "#000" } },
		{ id: "r", type: "line", "source-layer": "roads", paint: { "line-color": "#000" } },
	] };
	const p = buildHpxTilePayload(hpxToTileFrame(decodeMVT(encodeHpxVt([{ name: "roads", features: feats }]))), { order: ORDER, npix: home }, style);
	const t = p.dl.ops.find(o => o.id === "t"), r = p.dl.ops.find(o => o.id === "r");
	ok(t && t.hab && t.hab.length === t.half.length * 2, "トンネルの層に hab（線分ごとに 2 値）");
	const [ox, oy] = p.origin, want = (lon, lat) => tunnelHeightAt(lon, lat, parseTunnelPortals(`${A[0]},${A[1]},1000;${B[0]},${B[1]},500`));
	let good = 0, zero = 0, bad = 0;
	const { ctlLLArray } = await import("../src/tilelocal.ts");
	ok(!!t.ctl, "HEALPix のタイルの頂点はタイルの中の座標（位置の格子を添える・tilelocal.ts）");
	const T1 = t.ctl ? ctlLLArray(t.ctl, t.P1) : t.P1, T2 = t.ctl ? ctlLLArray(t.ctl, t.P2) : t.P2;   // 経緯度の差へ
	for (let i = 0; i < t.half.length; i++) {
		if (t.hab[2 * i] === 0) { zero++; continue; }
		const h1 = t.hab[2 * i] - HAB_BIAS, h2 = t.hab[2 * i + 1] - HAB_BIAS;
		if (near(h1, want(ox + T1[2 * i], oy + T1[2 * i + 1]), 0.5) && near(h2, want(ox + T2[2 * i], oy + T2[2 * i + 1]), 0.5) && h1 >= 500 && h1 <= 1000) good++; else bad++;
	}
	ok(good > 0 && bad === 0, `坑口のある地物＝坑口の間の直線の高さ＋HAB_BIAS（${good} 本）`);
	ok(zero > 0, "坑口の無い地物の線分は 0（地面の標高を引く）");
	ok(r && !r.hab, "トンネルでない層は hab を持たない");
	// bakeLineHeights（?ground=tiles）は坑口の高さを残す
	const before = Float32Array.from(t.hab);
	await bakeLineHeights(p, ORDER, home, { dem: { index: async () => ({ width: 512 }), surfaceHeights: async (o, n, lons) => new Float32Array(lons.length).fill(3000) } }, new Set([t.li]));
	let kept = true, filled = true; for (let i = 0; i < before.length; i++) { if (before[i] > 0 && t.hab[i] !== before[i]) kept = false; if (before[i] === 0 && !(t.hab[i] > 0)) filled = false; }
	ok(kept, "地面の高さを焼いても坑口から決めた高さは残る");
	ok(filled, "坑口の無い線分も高さが付く（ほかの線と同じ）");
}
{
	// 焼き（bake-healpix-osm.mjs）の通し：way 3 本に割れた道のトンネル＋地上の道を流し、坑口の地面の高さ（--ground-dem）を tun に付けて切るか
	const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path"), zlib = await import("node:zlib");
	const { execFileSync } = await import("node:child_process");
	const { fileURLToPath } = await import("node:url");
	const { encodeHpxDemDiff, hpxUpsampleQuadrant } = await import("../src/elevation/healpixdemdiff.ts");
	const { cellOf, hpxPixelLonLat, hpxCount, hpxPath } = await import("../src/healpix.ts");
	const { createHpxDem, checkHpxDemIndex } = await import("../src/elevation/hpxdem.ts");
	const { decodeMVT } = await import("../src/decode.ts");
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hpx-tun-")), demDir = path.join(tmp, "dem"), W = 16, TOP = 2;
	const f = (lon, lat) => 500 + 1000 * (lon - 8) + 200 * (lat - 46);   // 坑口で違う高さになるなめらかな地面
	const recon = new Map();
	for (let k = 0; k <= TOP; k++) for (let n = 0; n < hpxCount(k); n++) {
		const c = cellOf(k, n), h = new Float32Array(W * W), ll = [0, 0];
		for (let r = 0; r < W; r++) for (let x = 0; x < W; x++) { hpxPixelLonLat(k, c, W, x, r, ll); h[r * W + x] = Math.round(f(ll[0], ll[1])); }
		const pred = k ? hpxUpsampleQuadrant(recon.get(`${k - 1}/${n >> 2}`), n & 3, W, 1) : null, e = encodeHpxDemDiff(h, pred, W, 0, 1);
		recon.set(`${k}/${n}`, e.recon);
		const file = path.join(demDir, hpxPath(k, n, "hpxd")); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, zlib.deflateRawSync(e.bytes));
	}
	fs.writeFileSync(path.join(demDir, "index.json"), JSON.stringify({ format: "hpxd", minOrder: 0, maxOrder: TOP, width: W, attribution: "test" }));
	const L = (coords, tags) => JSON.stringify({ type: "Feature", properties: tags, geometry: { type: "LineString", coordinates: coords } });
	const A = [8.60, 46.60], M1 = [8.61, 46.59], M2 = [8.62, 46.58], B = [8.63, 46.57];
	const src = path.join(tmp, "in.geojsonl");
	fs.writeFileSync(src, [
		L([[8.59, 46.61], A], { highway: "primary" }),
		L([A, M1], { highway: "primary", tunnel: "yes", layer: "-1" }),
		L([M2, M1], { highway: "primary", tunnel: "yes", layer: "-1" }),   // 向きが逆の way
		L([M2, B], { highway: "primary", tunnel: "yes", layer: "-1" }),
		L([B, [8.64, 46.56]], { highway: "primary" }),
	].join("\n") + "\n");
	const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/bake-healpix-osm.mjs"), out = path.join(tmp, "tiles");
	const log = execFileSync(process.execPath, [SCRIPT, `--mixed=${src}`, "--only=roads", "--min-order=10", "--order=12", `--out=${out}`, "--jobs=2", `--ground-dem=${demDir}`], { encoding: "utf8", timeout: 120000, stdio: ["ignore", "pipe", "pipe"] });
	ok(/トンネル：way 3 本・坑口を付けた 3 本・坑口 2 点/.test(log), "焼き：way 3 本を 1 本のトンネルにまとめ、坑口 2 点の高さを付けた");
	const idx = JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8"));
	const dem = createHpxDem({ index: checkHpxDemIndex({ faces: Array.from({ length: 12 }, (_, face) => ({ face, file: `face${face}.pmtiles` })), ...JSON.parse(fs.readFileSync(path.join(demDir, "index.json"), "utf8")) }), lowMem: true, fetchRaw: async (o, n) => new Uint8Array(fs.readFileSync(path.join(demDir, hpxPath(o, n, "hpxd")))) });
	const hA = Math.round((await dem.height(A[0], A[1], 9)) * 2) / 2, hB = Math.round((await dem.height(B[0], B[1], 9)) * 2) / 2;
	const tuns = new Set(), plain = [];
	for (const rel of idx.tiles) { const t = decodeMVT(new Uint8Array(fs.readFileSync(path.join(out, rel)))); for (const ft of t.roads?.features ?? []) { if (ft.props.is_tunnel) tuns.add(String(ft.props.tun)); else plain.push(ft); } }
	ok(tuns.size === 1 && [...tuns][0] === `${A[0]},${A[1]},${hA};${B[0]},${B[1]},${hB}`, `どの段・どのタイルのトンネルも同じ坑口（${[...tuns].join(" | ")}）`);
	ok(hA !== hB && plain.length > 0 && plain.every(ft => ft.props.tun === undefined), "地上の道は tun を持たない・坑口の高さは違う");
	execFileSync(process.execPath, [SCRIPT, `--mixed=${src}`, "--only=roads", "--min-order=12", `--out=${out}-nd`, "--jobs=1"], { encoding: "utf8", timeout: 120000, stdio: ["ignore", "pipe", "pipe"] });
	const i2 = JSON.parse(fs.readFileSync(path.join(out + "-nd", "index.json"), "utf8"));
	let n2 = 0; for (const rel of i2.tiles) for (const ft of decodeMVT(new Uint8Array(fs.readFileSync(path.join(out + "-nd", rel)))).roads?.features ?? []) if (ft.props.is_tunnel) { n2++; if (ft.props.tun !== undefined) n2 = -999; }
	ok(n2 > 0, "--ground-dem が無い時もトンネルは切る（坑口は付けない）");
	fs.rmSync(tmp, { recursive: true, force: true });
}
if (fails) { console.error(`${fails} 件失敗`); process.exit(1); }
console.log("t-hpx-tunnel: ok");
