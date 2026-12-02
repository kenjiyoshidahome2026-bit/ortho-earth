// t-hpx-hypso: 引いた世界の基底＝EqualTiles の段彩の絵（src/hpxhypso.ts）と、描き手のシェーダの式（gpu/wgsl.ts の hpxHypsoUV）。
// 守るもの＝①海（0 以下）は海の色・陸は地色の上に段の色を濃さで重ねた色 ②面は 4×3 に並び、縁取りは縁の画素を伸ばした帯
// ③粗い写しは枠ごとに閉じる（隣の面の色が混ざらない）④絵の上の位置の式＝healpix.ts の locToXYF と同じ面・同じ (x, y)（シェーダの式を JS に写して全球で突き合わせる）
// ⑤シェーダが絵を気候場の枠から引き、WP.hpx が門 ⑥粗さの段は画面の 1 画素に入る絵の画素の log2
// node tests/hpx-hypso.mjs（WGSL の検証そのものは naga と実機の WebGPU で＝ここは式と文面）
const H = await import("../src/hpxhypso.ts");
const { lonLatToXYF } = await import("../src/healpix.ts");
const W = await import("../src/gpu/wgsl.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };

// 段：0 m 透明 → 0.5 m 緑 → 1000 m 茶（事前乗算）
const ramp = { elev: [0, 0.5, 1000], rgba: [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 0, 1], n: 3 };
const opt = { ramp, land: [1, 1, 1], sea: [0, 0, 1], opacity: 0.5 };
{
	const img = H.hpxHypsoFace(Float32Array.from([-10, 0, 0.5, 1000, NaN, 500.25, 0.25, 2000, 0]), 3, opt);
	const px = i => [...img.subarray(i * 4, i * 4 + 4)];
	ok(String(px(0)) === "0,0,255,255" && String(px(1)) === "0,0,255,255" && String(px(4)) === "0,0,255,255", "0 以下と無効な値は海の色");
	ok(String(px(2)) === "128,255,128,255", "陸＝地色の上に段の色を濃さ 0.5 で（0.5 m＝緑）");
	ok(String(px(3)) === "255,128,128,255" && String(px(7)) === "255,128,128,255", "段の端より上は端の色");
	ok(px(6)[1] === 255 && px(6)[0] > 128 && px(6)[0] < 255, "段の色が透ける低地の縁は地色へ寄る");
	const sh = H.hpxHypsoFace(Float32Array.from([100, 100, 100, 100, 100, 100, 300000, 300000, 300000]), 3, { ...opt, shade: 1, opacity: 0 }), flat = H.hpxHypsoFace(new Float32Array(9).fill(100), 3, { ...opt, shade: 1, opacity: 0 });
	ok(flat[0] === 255 && sh[4 * 4] < 255 && sh[0] === 255, "陰影：y の先へ登る斜面は暗く・平らな所は変わらない");
}
{
	const S = 16, faces = Array.from({ length: 12 }, (_, f) => new Float32Array(S * S).fill(f % 2 ? 1000 : -1));   // 奇数の面＝陸・偶数の面＝海
	faces[5] = null;
	const a = H.buildHpxHypsoAtlas(faces, S, opt);
	ok(a.cell === S + 16 && a.width === a.cell * 4 && a.height === a.cell * 3 && a.gutter === 8, "枠＝絵＋両側の縁取り・全体は 4×3");
	ok(a.levels.length === 4 && a.levels[3].length === (a.width >> 3) * (a.height >> 3) * 4, "粗い写しは縁取りが 1 画素になる段まで");
	const at = (l, x, y) => { const w = a.width >> l, p = (y * w + x) * 4; return String([...a.levels[l].subarray(p, p + 3)]); };
	let pure = true;
	for (let l = 0; l < a.levels.length; l++) { const c = a.cell >> l; for (let f = 0; f < 12; f++) for (const [dx, dy] of [[0, 0], [c - 1, 0], [0, c - 1], [c - 1, c - 1], [c >> 1, c >> 1]]) {
		const want = f % 2 && f !== 5 ? "255,128,128" : "0,0,255";
		if (at(l, (f % 4) * c + dx, (f >> 2) * c + dy) !== want) pure = false;
	} }
	ok(pure, "どの段でも、枠の隅まで自分の面の色だけ（縁取りは縁を伸ばす・無い面は海・隣と混ざらない）");
	ok(String(a.low.map(v => Math.round(v * 255))) === "128,255,128", "低地の色＝標高 1 m の陸の色");
	let threw = false; try { H.buildHpxHypsoAtlas(faces, 12, opt); } catch { threw = true; }
	ok(threw, "2 の冪でない幅は投げる");
}
{
	// シェーダの式（hpxHypsoUV）を JS に写した物＝文面から取り出して数値で確かめる
	const src = W.TERRAIN_WGSL, i = src.indexOf("fn hpxHypsoUV(ll: vec2f) -> vec2f {"), j = src.indexOf("\n}", i);
	ok(i > 0 && j > i, "hpxHypsoUV が地形のシェーダに入っている");
	const body = src.slice(i, j);
	ok(/za <= 0\.6666666666666666/.test(body) && body.includes("face = 4.0 + (ifp - 4.0 * floor(ifp / 4.0));") && body.includes("face = ifm + 8.0;") && body.includes("face = ntt + 8.0; x = jP; y = jM;") && body.includes("x = 1.0 - jM; y = 1.0 - jP;"), "面と (x, y) の式は locToXYF と同じ形");
	const f32 = Math.fround, fl = Math.floor;
	const uvOf = (lon, lat, sF, gF) => {
		const z = f32(Math.sin(Math.max(-90, Math.min(90, lat)) * 0.017453292519943295)), za = Math.abs(z);
		let tt = f32(lon / 90); tt = f32(tt - 4 * fl(tt / 4));
		let face, x, y;
		if (za <= 0.6666666666666666) { const jP = f32(0.5 + tt - 0.75 * z), jM = f32(0.5 + tt + 0.75 * z), ifp = fl(jP), ifm = fl(jM); face = ifp === ifm ? 4 + (ifp - 4 * fl(ifp / 4)) : ifp < ifm ? ifp : ifm + 8; x = jM - ifm; y = 1 - (jP - ifp); }
		else { const ntt = Math.min(3, fl(tt)), tp = tt - ntt, tmp = f32(Math.sqrt(3 * (1 - za))), jP = tp * tmp, jM = (1 - tp) * tmp; if (z > 0) { face = ntt; x = 1 - jM; y = 1 - jP; } else { face = ntt + 8; x = jP; y = jM; } }
		const row = fl(face / 4), col = face - 4 * row, c = v => Math.max(0, Math.min(1, v));
		return { face, x, y, u: (col + gF + c(x) * sF) * 0.25, v: (row + gF + c(y) * sF) / 3 };
	};
	const a = { size: 512, gutter: 8, cell: 528 }, sF = a.size / a.cell, gF = a.gutter / a.cell;
	let worst = 0, faceMiss = 0, n = 0;
	for (let lat = -89.5; lat <= 89.5; lat += 3.7) for (let lon = -179.3; lon < 540; lon += 4.1) {
		const r = lonLatToXYF(lon, lat), s = uvOf(lon, lat, sF, gF), [u, v] = H.hpxHypsoAtlasUV(r.face, r.x, r.y, a);
		n++;
		if (r.face !== s.face) { const edge = Math.min(r.x, 1 - r.x, r.y, 1 - r.y); if (edge > 1e-4) faceMiss++; continue; }   // 面の縁ちょうど（f32 の丸め）は隣の面でもよい
		worst = Math.max(worst, Math.abs(u - s.u) * a.cell * 4, Math.abs(v - s.v) * a.cell * 3);
	}
	ok(faceMiss === 0 && worst < 0.02, `全球 ${n} 点：シェーダの式と locToXYF は同じ面・絵の上のずれは ${worst.toFixed(4)} 画素（経度の一周の先も）`);
	const eq = uvOf(0, 0, sF, gF), np = uvOf(45, 89.999, sF, gF), sp = uvOf(200, -89.999, sF, gF);
	ok(eq.face === 4 && np.face === 0 && sp.face === 10, "赤道 0°＝E0（面 4）・北極の近く 45°E＝N0・南極の近く 200°E＝S2（面 10）");
	// 陸の面だけ色を付けた絵で、経緯度 → 絵の画素 が正しい面に落ちる
	const S = 16, faces = Array.from({ length: 12 }, (_, f) => new Float32Array(S * S).fill(f === 6 ? 1000 : -1)), at = H.buildHpxHypsoAtlas(faces, S, opt);
	const pick = (lon, lat) => { const s = uvOf(lon, lat, at.size / at.cell, at.gutter / at.cell), x = Math.min(at.width - 1, fl(s.u * at.width)), y = Math.min(at.height - 1, fl(s.v * at.height)), p = (y * at.width + x) * 4; return String([...at.levels[0].subarray(p, p + 3)]); };
	ok(pick(180, 0) === "255,128,128" && pick(-180, 5) === "255,128,128" && pick(0, 0) === "0,0,255" && pick(180, 80) === "0,0,255", "E2（面 6＝経度 180° の赤道）だけ陸の絵＝そこだけ陸の色が返る");
}
{
	for (const [name, s] of [["地形", W.TERRAIN_WGSL], ["球の床", W.GLOBE_WGSL ?? ""]]) {
		if (!s) { ok(false, `${name}のシェーダが見つからない`); continue; }
		ok(s.includes("hpx: vec4f,") && s.includes("hpxLow: vec4f,"), `${name}：WorldPal に絵の門と低地の色`);
	}
	const t = W.TERRAIN_WGSL, g = W.GLOBE_WGSL ?? "";
	ok(t.includes("if (WP.hpx.x > 0.5) { landC = mix(landC, tHpxHypso(in.ll), P.p2.y); shade = mix(shade, 1.0, P.p2.y); }") && /fn tHpxHypso[^}]*textureSampleLevel\(climTex, climSamp, uv, l0\)/.test(t), "地形：絵が在れば気候場の枠から絵を引き、地形の陰影は外す（球の床と同じ色＝傾けても変わらない）");
	ok(g.includes("if (G.whP.x > 0.001 && WP.hpx.x > 0.5) {") && g.includes("} else if (G.whP.x > 0.001 && G.whP.y > 0.5) {") && /fn gHpxHypso[^}]*textureSampleLevel\(gClimTex, gSamp, uv, l0\)/.test(g), "球の床：絵が在れば絵を貼るだけ（標高アトラスを待たない）・無ければ今までの全球ハイプソ");
	ok(g.includes("if (WP.hpx.x > 0.5) { hyp = WP.hpxLow.rgb; }"), "海面下の陸は絵の低地の色で塗る");
	ok(W.terrTileWgsl().includes("tHpxHypso(in.ll)"), "タイル単位の地面の派生にも同じ枝が入る");
}
{
	const lod0 = H.hpxHypsoLod(H.HPX_FACE_SIDE_M / 512 / 6378137, 512, 4);
	ok(Math.abs(lod0) < 1e-9 && Math.abs(H.hpxHypsoLod(4 * H.HPX_FACE_SIDE_M / 512 / 6378137, 512, 4) - 2) < 1e-9, "粗さの段＝画面の 1 画素に絵の画素が 1 つで 0・4 つで 2");
	ok(H.hpxHypsoLod(1e-9, 512, 4) === 0 && H.hpxHypsoLod(1, 512, 4) === 3, "粗さの段は 0〜最後の段に収める");
}
{
	// 写実の色（引いた地球）：海は深いほど暗い青・氷床（気候場の極地）は白・乾いた低地は砂色・湿った低地は緑。絵は 4×6＝下 3 段
	const S = 16, clim = { width: 4, height: 2, data: new Uint8Array(4 * 2 * 4) };
	for (let i = 0; i < 8; i++) { clim.data[i * 4] = i < 4 ? 255 : 0; clim.data[i * 4 + 1] = 0; }   // 北半球＝乾燥・南半球＝湿潤
	const px = (img, i) => [...img.subarray(i * 4, i * 4 + 3)];
	const sea = H.hpxHypsoRealFace(4, Float32Array.from({ length: S * S }, (_, i) => i < S * S / 2 ? -100 : -5000), S, { clim, shade: 0 });
	const sh = px(sea, 0), dp = px(sea, S * S - 1);
	ok(sh[2] > sh[0] && dp[2] > dp[0] && dp[0] + dp[1] + dp[2] < sh[0] + sh[1] + sh[2], "写実：海は青・深いほど暗い");
	const n = px(H.hpxHypsoRealFace(0, new Float32Array(S * S).fill(200), S, { clim, shade: 0 }), S * S / 2 + S / 2), so = px(H.hpxHypsoRealFace(8, new Float32Array(S * S).fill(200), S, { clim, shade: 0 }), S * S / 2 + S / 2);
	ok(n[0] > n[1] && n[1] > n[2] && so[1] > so[0] && so[1] > so[2], "写実：乾いた低地は砂色・湿った低地は緑");
	const ice = { width: 1, height: 1, data: Uint8Array.from([0, 255, 0, 255]) }, ic = px(H.hpxHypsoRealFace(8, new Float32Array(S * S).fill(2500), S, { clim: ice, shade: 0 }), 0);
	ok(ic[0] > 235 && ic[1] > 235 && ic[2] > 235, "写実：氷床（気候場の極地）は白");
	const ap = px(H.hpxHypsoRealFace(8, new Float32Array(S * S).fill(100), S, { shade: 0 }), 0);   // S0 の隅 (0,0)＝南極点の側
	ok(ap[0] > 235 && ap[2] > 235, "写実：気候場が無くても南極は白（緯度からの近似）");
	const faces = Array.from({ length: 12 }, () => new Float32Array(S * S).fill(-3000)), a = H.buildHpxHypsoAtlas(faces, S, { ...opt, real: { clim } });
	ok(a.rows === 6 && a.height === a.cell * 6 && a.lowReal?.length === 3 && H.buildHpxHypsoAtlas(faces, S, opt).rows === 3, "写実つきの絵は 4×6（下 3 段）・無しは 4×3");
	const at = (u, v) => { const x = Math.min(a.width - 1, Math.floor(u * a.width)), y = Math.min(a.height - 1, Math.floor(v * a.height)), p = (y * a.width + x) * 4; return [...a.levels[0].subarray(p, p + 3)]; };
	const m = at(...H.hpxHypsoAtlasUV(6, 0.5, 0.5, a)), r = at(...H.hpxHypsoAtlasUV(6, 0.5, 0.5, a, true));
	ok(String(m) === "0,0,255" && r[2] > r[0] * 2 && r[2] < 130, "上の段＝地図の海の色・下の段＝写実の深い青");
	ok(H.hpxHypsoRealK(1) === 1 && H.hpxHypsoRealK(5) === 0 && Math.abs(H.hpxHypsoRealK(2.5, 2, 3) - 0.5) < 1e-9, "写実の割合：引くと 1・寄せると 0");
	const t = W.TERRAIN_WGSL, g = W.GLOBE_WGSL ?? "";
	ok(t.includes("let u2 = uv + vec2f(0.0, 0.5); c = mix(c, mix(textureSampleLevel(climTex, climSamp, u2, l0)") && g.includes("let u2 = uv + vec2f(0.0, 0.5); c = mix(c, mix(textureSampleLevel(gClimTex, gSamp, u2, l0)"), "シェーダ：写実の段（下半分）を WP.hpxLow.w の割合で混ぜる");
}
// 海の段彩（seaRamp）：標高 0 未満は深さの段・0 と無効な値は海の色・陸は変わらない
{
	const ramp = { elev: [0, 1000], rgba: [0, 0, 0, 0, 1, 0, 0, 1], n: 2 }, seaRamp = { elev: [-4000, 0], rgba: [0, 0, 0.5, 1, 0.5, 0.5, 1, 1], n: 2 };
	const o = { ramp, land: [1, 1, 1], sea: [0.5, 0.5, 1] }, h = Float32Array.from([-4000, -2000, 0, NaN, 500, -9000, -1, 1, 0]);
	const a = H.hpxHypsoFace(h, 3, o), b = H.hpxHypsoFace(h, 3, { ...o, seaRamp }), px = (im, i) => [im[i * 4], im[i * 4 + 1], im[i * 4 + 2]].join();
	ok(px(b, 0) === "0,0,128" && px(b, 5) === "0,0,128" && px(b, 1) === "64,64,191", `海の段彩：深さで色が変わる（−4000 m ${px(b, 0)}・−2000 m ${px(b, 1)}）`);
	ok(px(b, 2) === px(a, 2) && px(b, 3) === px(a, 3) && px(b, 4) === px(a, 4) && px(a, 0) === "128,128,255", "海の段彩：標高 0・無効な値・陸は段なしと同じ（段なしの海は 1 色）");
}
process.exit(fails ? 1 : 0);
