// t-plateau-heights: PLATEAU の焼き（PLQ のメッシュ・球の世界座標）→ 屋根の点（scripts/plateau-heights.mjs）の検定。
// 守るもの＝(1) 屋根（上向きの面）だけ・壁と底は採らない (2) 高さ＝(r−1)×6371000 (3) 経緯度に戻る (4) 市区町村ごとに LOD の高い方だけ。
import { roofPointsOfMesh, setsToRead } from "../scripts/plateau-heights.mjs";
import { packPLQ, unpackPLQ } from "@ortho-earth/globe/meshq.js";

let fails = 0;
const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const R = 6371000, D = Math.PI / 180;
const world = (lon, lat, h) => { const r = 1 + h / R, cb = Math.cos(lat * D); return [cb * Math.cos(lon * D) * r, Math.sin(lat * D) * r, cb * Math.sin(lon * D) * r]; };
// 箱 1 棟（約 20 m 四方・高さ 30 m）＝底 2 枚・天 2 枚・壁 8 枚
const lon0 = 139.70, lat0 = 35.69, d = 0.0002, H = 30;
const corners = [[lon0, lat0], [lon0 + d, lat0], [lon0 + d, lat0 + d], [lon0, lat0 + d]];
const v = [...corners.map(c => world(c[0], c[1], 0)), ...corners.map(c => world(c[0], c[1], H))];
const origin = v[0], pos = new Float32Array(v.flatMap(p => [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]]));
const tris = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7]]; for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; tris.push([i, j, j + 4], [i, j + 4, i + 4]); }
const pts = roofPointsOfMesh({ pos, idx: Uint32Array.from(tris.flat()), origin });
ok(pts.length === 2, `屋根の 2 枚だけ（${pts.length} 点）`);
ok(pts.every(p => Math.abs(p[2] - H) <= 0.5), `高さ 30 m（${pts.map(p => p[2])}）`);
ok(pts.every(p => p[0] > lon0 && p[0] < lon0 + d && p[1] > lat0 && p[1] < lat0 + d), `点は箱の中（${pts.map(p => p.slice(0, 2).map(x => x.toFixed(5)))}）`);
// PLQ に詰めて戻す（箱は角柱部へ行き、戻す時に押し出される）でも同じ
{
	const idx = Uint32Array.from(tris.flat()), nrm = new Int8Array(pos.length / 3 * 4);   // 法線は使わない（屋根は形から判定）
	const u8 = packPLQ({ pos, nrm, idx, origin, bbox: [lon0, lat0, lon0 + d, lat0 + d], lodH: null, lodCounts: [idx.length], twoSided: 0, maskCells: null });
	const m = unpackPLQ(u8, { throw: true }), q = m ? roofPointsOfMesh(m) : [];
	ok(q.length >= 1 && q.every(p => Math.abs(p[2] - H) <= 0.5 && p[0] > lon0 && p[0] < lon0 + d), `PLQ を通しても屋根の高さ 30 m（${q.length} 点・${q.map(p => p[2])}）`);
}
const sets = setsToRead([
	{ name: "千代田区", base: "https://x/13101-bldg-lod1-texture-latest/", lod: 1 }, { name: "千代田区", base: "https://x/13101-bldg-lod2-notexture-latest/", lod: 2 },
	{ name: "橋", base: "https://x/13101-brid-lod2/", lod: 2, noMask: true }, { name: "港区", base: "https://x/13103-bldg-lod1/", lod: 1 }]);
ok(sets.length === 2 && sets.some(s => s.lod === 2 && s.base.includes("13101")) && sets.some(s => s.base.includes("13103")), `市区町村ごとに LOD の高い方・橋は飛ばす（${sets.map(s => s.base)}）`);
console.log(fails ? `t-plateau-heights: ${fails} 件の失敗` : "t-plateau-heights: ok");
process.exit(fails ? 1 : 0);
