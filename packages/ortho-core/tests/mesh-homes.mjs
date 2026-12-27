// 焼く側：升の境で、屋上の部品が載っている建物と同じ升に入るか（2026-12-27）
import assert from "node:assert/strict";
import { hpxCorners, nestToLonLat, lonLatToNest } from "../src/healpix.ts";
import { meshToHpxTiles } from "../scripts/lib/mesh-tiles.mjs";
const O = 12, A = lonLatToNest(139.7528, 35.6852, O), c = nestToLonLat(O, A), k = hpxCorners(O, A), ex = (k[0][0] + k[1][0]) / 2, ey = (k[0][1] + k[1][1]) / 2, kx = 111320 * Math.cos(ey * Math.PI / 180), ky = 110540;
const l = Math.hypot((c[0] - ex) * kx, (c[1] - ey) * ky), ux = (c[0] - ex) * kx / l, uy = (c[1] - ey) * ky / l;   // 境から A の中への向き
const M = { lon: [], lat: [], h: [], idx: [] }, box = (d, s, z0, z1) => { const o = M.lon.length; for (const z of [z0, z1]) for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { M.lon.push(ex + (ux * d + x * s) / kx); M.lat.push(ey + (uy * d + y * s) / ky); M.h.push(z); } for (const [a, b, e, f] of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]]) M.idx.push(o + a, o + b, o + e, o + a, o + e, o + f); };
box(-10, 30, 0, 20); box(-5, 20, 20.05, 100); box(6, 4, 100.05, 104);   // 低層（隣の升）＋塔＋屋上の部品（中心は A の中）
box(6.5, 3, 300, 304);   // 載る物の無い部品は自分の位置のまま
box(200, 10, 0, 30); box(203, 3, 30.02, 33);   // A の中の建物と部品
const arr = { lon: Float64Array.from(M.lon), lat: Float64Array.from(M.lat), h: Float64Array.from(M.h), idx: Uint32Array.from(M.idx) }, { tiles } = meshToHpxTiles(arr, O, 16384), n = Object.fromEntries([...tiles].map(([p, m]) => [p === A ? "A" : "隣", m.map(q => Math.max(...q.z) / 100)]));
assert.deepEqual(n, { 隣: [20, 100, 104], A: [304, 30, 33] }); console.log("✓ mesh-homes：屋上の部品は、載っている建物と同じ升");
