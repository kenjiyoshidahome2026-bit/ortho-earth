// t-mesh-orient：焼く側の巻きそろえ（mesh-orient.ts）。巻きを混ぜた立方体・積み重ねた 2 段・全部裏返し・壁 1 枚（閉じていない面）
import { orientOutward } from "../src/mesh-orient.ts";
let fails = 0;
const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const vol = (p, t) => { let s = 0; for (let i = 0; i < t.length; i += 3) { const a = t[i] * 3, b = t[i + 1] * 3, d = t[i + 2] * 3; s += p[a] * (p[b + 1] * p[d + 2] - p[b + 2] * p[d + 1]) + p[a + 1] * (p[b + 2] * p[d] - p[b] * p[d + 2]) + p[a + 2] * (p[b] * p[d + 1] - p[b + 1] * p[d]); } return s; };
const tri = (p, t, i) => { const a = t[i] * 3, b = t[i + 1] * 3, d = t[i + 2] * 3, ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[d] - p[a], vy = p[d + 1] - p[a + 1], vz = p[d + 2] - p[a + 2]; return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]; };
// 箱（中心が原点・東西 w・南北 w・高さ z0〜z1）。外向き（右手系）の巻き
function box(w, z0, z1, o = 0) {
	const h = w / 2, p = [-h, -h, z0, h, -h, z0, h, h, z0, -h, h, z0, -h, -h, z1, h, -h, z1, h, h, z1, -h, h, z1];
	const q = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]], t = [];
	for (const [a, b, c, d] of q) t.push(o + a, o + b, o + c, o + a, o + c, o + d);
	return { p, t };
}
const allOut = (p, t) => { for (let i = 0; i < t.length; i += 3) { const n = tri(p, t, i); let cx = 0, cy = 0, cz = 0; for (let k = 0; k < 3; k++) { cx += p[t[i + k] * 3]; cy += p[t[i + k] * 3 + 1]; cz += p[t[i + k] * 3 + 2]; } if (n[0] * cx + n[1] * cy + n[2] * (cz / 3 - 15 * 3 / 3) < -1e-9 && Math.abs(n[2]) < 1e-9) return false; } return true; };
{
	const { p, t } = box(10, -15, 15);
	ok(vol(p, t) > 0, "箱の元の巻きは外向き（体積が正）");
	const u = Uint32Array.from(t); ok(orientOutward(p, u) === 0, "揃っている箱は何も裏返さない");
	const m = Uint32Array.from(t); for (const k of [1, 4, 7, 9, 10]) { const i = k * 3, s = m[i + 1]; m[i + 1] = m[i + 2]; m[i + 2] = s; }
	ok(orientOutward(p, m) === 5 && m.every((v, i) => v === t[i]), "5 枚混ぜた箱は 5 枚裏返して元に戻る");
	const r = Uint32Array.from(t); for (let i = 0; i < r.length; i += 3) { const s = r[i + 1]; r[i + 1] = r[i + 2]; r[i + 2] = s; }
	ok(orientOutward(p, r) === 12 && r.every((v, i) => v === t[i]), "全部内向きの箱は全部裏返る");
}
{   // 閉じていない面：高い塔の足元に、本体と離れた低い屋根（重心より下＝体積では裏になる）。屋根の無い胴（床が真上から見える）は壁を外向きのまま
	const T = box(10, 0, 100), p = [...T.p, 10, -5, 5, 20, -5, 5, 20, 5, 5, 10, 5, 5].map((v, i) => i % 3 === 2 ? v - 60 : v), t = [...T.t, 8, 9, 10, 8, 10, 11], m = Uint32Array.from(t);
	orientOutward(p, m); ok(m.every((v, i) => v === t[i]), "足元の離れた屋根は上向き"); const r = Uint32Array.from(t); for (const i of [36, 39]) { const s = r[i + 1]; r[i + 1] = r[i + 2]; r[i + 2] = s; } orientOutward(p, r); ok(r.every((v, i) => v === t[i]), "裏の屋根は表に直る");
	const B = box(10, -5, 5), body = [...B.t.slice(0, 6), ...B.t.slice(12)], q = Uint32Array.from(body); for (let i = 0; i < q.length; i += 3) { const s = q[i + 1]; q[i + 1] = q[i + 2]; q[i + 2] = s; } orientOutward(B.p, q); ok(q.every((v, i) => v === body[i]), "屋根の無い胴の壁は外向き");
	// 小さな面が裏でつながった壁：塔の壁 4 枚（下の縁に、裏向きの狭い庇がつながる）は、広い壁の方で決まる
	const C = box(10, -20, 20), P = [...C.p, -5, -6, 0, 5, -6, 0], w = [...C.t, 4, 5, 9, 4, 9, 8], v = Uint32Array.from(w); for (let i = 0; i < v.length; i += 3) { const s = v[i + 1]; v[i + 1] = v[i + 2]; v[i + 2] = s; }
	orientOutward(P, v); ok(C.t.every((x, i) => v[i] === x), "向きは広い方の票で決まる");
}
{   // 積み重ねた 2 段（下の箱の天井と上の箱の床が同じ頂点＝その辺は 4 枚で共有）・上の段だけ内向き
	const A = box(20, -15, 0), B = box(10, 0, 15);
	const p = [...A.p, ...B.p], tb = B.t.map(v => v + 8), t = [...A.t, ...tb];
	const m = Uint32Array.from(t); for (let i = A.t.length; i < m.length; i += 3) { const s = m[i + 1]; m[i + 1] = m[i + 2]; m[i + 2] = s; }
	orientOutward(p, m);
	ok(m.every((v, i) => v === t[i]), "積み重ねた 2 段：上の段だけ内向きでも両方外向きにそろう");
}
{   // 壁 1 枚（閉じていない面）：2 枚の三角形の巻きが逆なら、どちらかにそろう
	const p = [0, 0, 0, 10, 0, 0, 10, 0, 10, 0, 0, 10], m = Uint32Array.from([0, 1, 2, 0, 3, 2]);
	orientOutward(p, m); const a = tri(p, m, 0), b = tri(p, m, 3);
	ok(a[1] * b[1] > 0, "壁 1 枚の 2 枚の三角形は同じ向きにそろう");
}
{   // 焼く側（mesh-tiles.mjs）で本当に掛かっていること（2026-12-07：import だけで呼ばれておらず「直した 0」が続いた）
	const { meshToHpxTiles } = await import("../scripts/lib/mesh-tiles.mjs");
	const B = box(20, 0, 30), n = B.p.length / 3, lon = new Float64Array(n), lat = new Float64Array(n), h = new Float64Array(n);
	for (let i = 0; i < n; i++) { lon[i] = 139.7 + B.p[3 * i] / 90000; lat[i] = 35.68 + B.p[3 * i + 1] / 111000; h[i] = B.p[3 * i + 2]; }
	const inward = Uint32Array.from(B.t); for (let i = 0; i < inward.length; i += 3) { const s = inward[i + 1]; inward[i + 1] = inward[i + 2]; inward[i + 2] = s; }
	ok(meshToHpxTiles({ lon, lat, h, idx: Uint32Array.from(B.t) }, 13, 16384).stats.flipped === 0, "焼く側：外向きの箱は 0 枚");
	ok(meshToHpxTiles({ lon, lat, h, idx: inward }, 13, 16384).stats.flipped === 12, "焼く側：内向きの箱は 12 枚とも裏返す");
}
if (fails) { console.error(`mesh-orient: ${fails} 件 NG`); process.exit(1); }
console.log("mesh-orient: all passed");
