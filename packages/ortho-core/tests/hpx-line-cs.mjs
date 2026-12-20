// t-hpx-line-cs: 線分ごとに 1 回だけ計算して描く線（gpu/linecs.ts・2026-12-20）。node tests/hpx-line-cs.mjs
// 守るもの＝①受け皿は要る分だけ（足りなければ伸びる・しばらく余れば縮む・使わなければ 0）②index は 4 頂点/線分で旧 6 頂点と同じ三角形・三角形の先頭は同じ頂点（flat）
// ③仕事の表は全部の線分をちょうど 1 回ずつ、draw ごとに続いた書き先へ ④シェーダは元の線から作る（anchor が外れたら例外）・SegOut の大きさ
import assert from "node:assert/strict";
import { segCap, segIndex, packSegWork, SEG_BYTES } from "../src/gpu/linecs.ts";
import { LINE_WGSL, mdLineCsWgsl, mdLineQWgsl, rzWgsl, lineDbgWgsl, SEG_OUT_WGSL } from "../src/gpu/wgsl.ts";
let n = 0; const t = (name, fn) => { fn(); n++; console.log("  ✔", name); };

t("受け皿：伸びる・揺れでは作り直さない・120 コマ余れば縮む・使わなければ 0", () => {
	let s = segCap(0, 100000, 0); assert.ok(s.cap >= 125000 && s.cap < 130000);
	const c0 = s.cap;
	for (const need of [90000, 120000, 60000, c0]) { s = segCap(s.cap, need, s.low); assert.equal(s.cap, c0); }
	for (let i = 0; i < 119; i++) { s = segCap(s.cap, 10000, s.low); assert.equal(s.cap, c0); }
	assert.equal(segCap(s.cap, 80000, s.low).low, 0);   // 途中で戻れば数え直し
	s = segCap(s.cap, 10000, s.low); assert.ok(s.cap >= 12500 && s.cap < 17000);
	for (let i = 0; i < 120; i++) s = segCap(s.cap, 0, s.low);
	assert.equal(s.cap, 0);
	s = segCap(4096, 10, 0); for (let i = 0; i < 300; i++) s = segCap(s.cap, 10, s.low); assert.equal(s.cap, 4096);   // 最小の大きさで揺れない
});
t("index：旧 CORNERS の 2 つの三角形と同じ角・先頭はどちらも頂点 2", () => {
	const a = segIndex(13); assert.equal(a.length, 18);
	for (let s = 0; s < 3; s++) {
		const v = [...a.slice(s * 6, s * 6 + 6)].map(x => x - s * 4);
		assert.deepEqual([[...v.slice(0, 3)].sort(), [...v.slice(3)].sort()], [[0, 1, 2], [1, 2, 3]]);
		assert.equal(v[0], 2); assert.equal(v[3], 2);
	}
});
t("仕事の表：どの線分もちょうど 1 回・draw ごとに続いた書き先", () => {
	const ab = new ArrayBuffer(64 * 32), f = new Float32Array(ab), u = new Uint32Array(ab), counts = [6 * 130, 6, 0, 6 * 64], firsts = [600, 60, 0, 6000], org = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
	const r = packSegWork(f, u, 8, 1000, counts, firsts, org), seen = new Map();
	assert.equal(r.w, 8 + 3 + 1 + 0 + 1); assert.equal(r.out, 1000 + 195); assert.deepEqual([...r.at], [1000, 1130, 1131, 1131]);
	for (let w = 8; w < r.w; w++) for (let i = 0; i < u[w * 8 + 5]; i++) { const o = u[w * 8 + 6] + i; assert.ok(!seen.has(o)); seen.set(o, [u[w * 8 + 4] + i, f[w * 8]]); }
	assert.equal(seen.size, 195);
	counts.forEach((c, j) => { for (let i = 0; i < c / 6; i++) assert.deepEqual(seen.get(r.at[j] + i), [firsts[j] / 6 + i, org[j * 3]]); });
});
t("シェーダ：計算は cs だけ・vs は読むだけ・画素シェーダは元のまま", () => {
	const q = mdLineQWgsl(LINE_WGSL, "t"), { cs, vs } = mdLineCsWgsl(LINE_WGSL), fs = s => s.slice(s.indexOf("@fragment fn fs("));
	assert.equal(fs(vs), fs(q)); assert.ok(!cs.includes("@vertex") && !cs.includes("@fragment") && cs.includes("@compute @workgroup_size(64)"));
	const body = cs.slice(cs.indexOf("fn segOf("), cs.indexOf("@compute")), v = vs.slice(vs.indexOf("@vertex fn vs("), vs.indexOf("// 端の先の覆い"));
	for (const w of ["elevLine(la1)", "lineEnd(jDir(ca", "elevQm(", "lineGroundW(relDa", "relD(q1)"]) { assert.ok(body.includes(w), w); assert.ok(!v.includes(w), w); }
	assert.ok(!body.includes("corner") && !/\bo\.(pos|sp)\b/.test(body) && !/\bvi\b/.test(body));
	// 元の頂点シェーダで代入している varying は、位置と四隅の sp を除いて全部 SegOut にある
	const orig = q.slice(q.indexOf("@vertex fn vs("), q.indexOf("// 端の先の覆い"));
	for (const m of new Set([...orig.matchAll(/\bo\.(\w+) =/g)].map(x => x[1]))) if (m !== "pos" && m !== "sp") { assert.ok(new RegExp(`\\b${m}: `).test(SEG_OUT_WGSL), m); assert.ok(v.includes(`o.${m} = S.${m};`), m); }
});
t("SegOut の大きさ＝SEG_BYTES・逆向きの深度と ?linedbg も掛かる・元が変われば例外", () => {
	const S = { vec4f: 16, vec2f: 8, f32: 4 }, f = [...SEG_OUT_WGSL.matchAll(/\w+: (vec4f|vec2f|f32)/g)].map(m => S[m[1]]); let o = 0;
	for (const b of f) { assert.equal(o % b, 0); o += b; }   // 隙間なく並ぶ
	assert.equal(o, SEG_BYTES); assert.equal(o % 16, 0);
	const c = mdLineCsWgsl(LINE_WGSL); for (const s of [c.cs, c.vs]) assert.ok(!rzWgsl(s, "t").includes("1.4426950"));
	for (const w of ["noelev", "nolift", "nojoin", "none"]) assert.notEqual(mdLineCsWgsl(lineDbgWgsl(LINE_WGSL, w)).cs, c.cs, w);
	assert.throws(() => mdLineCsWgsl(LINE_WGSL.replace("\tvar base = sb; var capSign", "\tvar base = sb;  var capSign")), /anchor/);
});
console.log(`hpx-line-cs: ${n} 件 OK`);
