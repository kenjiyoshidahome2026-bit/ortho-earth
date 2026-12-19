// t-wgsl-terrtile: タイル単位の地面のシェーダ（gpu/wgsl.ts の terrTileWgsl＝TERRAIN_WGSL の派生）の文面の検定。
// 守るもの＝①差し替えの錨が全部当たる（当たらなければ投げる）②頂点・画素とも標高テクスチャを引かない（elev( が vs・fs に残らない）
// ③逆向きの深度（rzWgsl）・画素ごとの深度（fragDepthWgsl）・軽い標高（elevCheapWgsl）の派生がそのまま掛かる（mkMod が "terrain" の名で通す）
// node tests/wgsl-terrtile.mjs（WGSL の検証そのものは実機の WebGPU で＝ここは文面だけ）
const W = await import("../src/gpu/wgsl.ts");
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const s = W.terrTileWgsl();
const vs = s.slice(s.indexOf("@vertex fn vs("), s.indexOf("@fragment fn fs(")), fs = s.slice(s.indexOf("@fragment fn fs("));
ok(vs.includes("@location(0) a_ij: vec3f, @location(2) a_tile: vec4f, @location(3) a_q: vec4f") && vs.includes("groundQ(u32(a_q.y), ij, a_tile.w, a_q.x)") && vs.includes("textureLoad(gCtl, c0, 0)") && vs.includes("textureLoad(gTileTex, ij, 0)"), "頂点の入力＝共有の格子の角 (i, j, スカート)・タイルの原点の差・スカート・標高の刻み。標高は 16 bit の束・位置は位置の格子・勾配は絵から読む（CPU は網も角ごとの経緯度も作らない）");
const code = t => t.replace(/\/\/.*$/gm, "");   // 注釈は除く
ok(!/\belev\w*\(/.test(code(vs)) && !/\belev\w*\(/.test(code(fs)), "vs・fs とも標高テクスチャを引かない");
ok(fs.includes("let h0 = gT.r;") && fs.includes("gT.g * d") && fs.includes("gT.b * d") && fs.includes("gmEN = gT.gb;"), "陰影と材質はタイルの絵（画素ごと）の高さと勾配から");
ok(!/\bin\.h\b/.test(code(fs)) && /smoothstep\(1\.0, 100\.0, gT\.r\)/.test(fs), "海と陸の透かしも画素ごとの高さ（頂点の高さを使わない）");
ok(s.includes("@group(3) @binding(0) var gTileTex: texture_2d<f32>") && s.includes("@location(14) tuv: vec2f"), "絵は group(3)・位置の varying は 14");
ok(fs.indexOf("textureSampleLevel(gTileTex") < fs.indexOf("discard"), "絵を引くのは discard より前");
ok(s.includes("@location(13) grad: vec2f"), "勾配の varying は派生（9〜12・15）と重ならない番号");
ok(vs.includes("(h - a_gs.z) * F.elevP.x"), "スカートの頂点は a_gs.z だけ下げる");
ok(/ij\.x == nI \|\| ij\.y == nI/.test(vs) && vs.includes("groundCoarser(llE, llE + gxy * 0.01, i32(a_q.z + 0.5))") && s.includes("fn groundCoarser("), "縁の角は隣のより粗い段の面の高さへ合わせる（段の違う境に壁を作らない・2026-12-19）");
for (const [name, f] of [["rzWgsl", c => W.rzWgsl(c, "terrain")], ["fragDepthWgsl", c => W.fragDepthWgsl(c, "terrain")], ["elevCheapWgsl", c => W.elevCheapWgsl(c)]]) {
	let out = null; try { out = f(s); } catch (e) { console.error(String(e)); }
	ok(typeof out === "string" && out.includes("a_tile"), `${name} が掛かる`);
}
let threw = false; try { W.terrTileWgsl("nothing"); } catch { threw = true; }
ok(threw, "元の文面が変わって錨が外れたら投げる");
process.exit(fails ? 1 : 0);
