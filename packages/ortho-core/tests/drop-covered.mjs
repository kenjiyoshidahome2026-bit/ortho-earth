// drop-covered-buildings.mjs の検定（2026-12-06）：PLATEAU の建物の足元に代表点が入る地理院の棟だけを外す・ほかの地物と層はバイト単位でそのまま
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { register } from "node:module";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { dropFeatures, repPoint, coveredFraction, footIndex } = await import("../scripts/drop-covered-buildings.mjs");
const { encodeHpxVt } = await import("../src/healpixvt.ts");
const { lonLatToXYF, hpxPath, nestOf } = await import("../src/healpix.ts");
const { meshToHpxTiles } = await import("../scripts/lib/mesh-tiles.mjs");
const { encodeMltMeshLayer } = await import("../../tile-formats/src/mlt-mesh.ts");
const { decodeMVT } = await import("../src/decode.ts");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; console.log("✓", m); };

ok(JSON.stringify(repPoint([[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]])) !== JSON.stringify([0, 0]) && (() => { const p = repPoint([[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]]); return p[0] > 0 && p[1] > 0 && (p[0] < 2 || p[1] < 2); })(), "L 字の代表点は輪の中");

// 新宿の 2 棟：PLATEAU の箱（20 m 角）と、その 100 m 東の地理院だけの棟
const ORDER = 13, EP = 16384, EG = 4096, LON = 139.6917, LAT = 35.6895, mx = 111320 * Math.cos(LAT * Math.PI / 180), my = 111320;
const ll = (e, nn) => [LON + e / mx, LAT + nn / my];
const lon = [], lat = [], h = [], idx = [];
const V = (e, nn, u) => { const [a, b] = ll(e, nn); lon.push(a); lat.push(b); h.push(u); return h.length - 1; };
const q = (a, b, c, d) => idx.push(a, b, c, a, c, d);
const B = [[0, 0], [20, 0], [20, 20], [0, 20]];
for (let i = 0; i < 4; i++) { const p = B[i], r = B[(i + 1) % 4]; q(V(p[0], p[1], 0), V(r[0], r[1], 0), V(r[0], r[1], 40), V(p[0], p[1], 40)); }
q(V(0, 0, 40), V(20, 0, 40), V(20, 20, 40), V(0, 20, 40));
const { tiles } = meshToHpxTiles({ lon: Float64Array.from(lon), lat: Float64Array.from(lat), h: Float64Array.from(h), idx: Uint32Array.from(idx) }, ORDER, EP);
const [[npix, meshes]] = [...tiles];
const f = { face: 0, x: 0, y: 0 }; lonLatToXYF(LON, LAT, f); const N = 2 ** ORDER, ix = Math.floor(f.x * N), iy = Math.floor(f.y * N);
assert.equal(npix, nestOf(ORDER, f.face, ix, iy));
const toG = (e, nn) => { const [a, b] = ll(e, nn); lonLatToXYF(a, b, f); return [Math.round((f.x * N - ix) * EG), Math.round((f.y * N - iy) * EG)]; };
const ring = pts => pts.map(([e, nn]) => toG(e, nn));
const mvt = encodeHpxVt([
	{ name: "buildings", extent: EG, features: [
		{ id: 1, type: "polygon", parts: [ring([[1, 1], [19, 1], [19, 19], [1, 19], [1, 1]])], props: { kind: "building", height: 12 } },
		{ id: 2, type: "polygon", parts: [ring([[100, 0], [110, 0], [110, 10], [100, 10], [100, 0]])], props: { kind: "building", height: 6 } }] },
	{ name: "other", extent: EG, features: [{ id: 3, type: "point", parts: [[toG(5, 5)]], props: { a: 1 } }] }]);

// 層ごとの単体
const hitBox = p => { const lo = toG(0, 0), hi = toG(20, 20); return p[0] >= Math.min(lo[0], hi[0]) && p[0] <= Math.max(lo[0], hi[0]) && p[1] >= Math.min(lo[1], hi[1]) && p[1] <= Math.max(lo[1], hi[1]); };
const r = dropFeatures(mvt, "buildings", hitBox), d = decodeMVT(r.bytes);
ok(r.dropped === 1 && r.kept === 1 && d.buildings.features.length === 1 && d.buildings.features[0].id === 2 && d.buildings.features[0].props.height === 6, "重なる 1 棟だけ外す（属性はそのまま）");
ok(d.other.features.length === 1 && d.other.features[0].props.a === 1, "ほかの層は触らない");
ok(dropFeatures(mvt, "buildings", () => false).bytes.length === mvt.length, "外す物が無ければ同じ長さ");

// 道具を通して：束 → 外す → タイルの山
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dropcov-")), raw = path.join(dir, "raw"), pm = path.join(dir, "pm"), pl = path.join(dir, "pl"), out = path.join(dir, "out");
const rel = hpxPath(ORDER, npix, "mvt"); fs.mkdirSync(path.dirname(path.join(raw, rel)), { recursive: true }); fs.writeFileSync(path.join(raw, rel), mvt);
fs.writeFileSync(path.join(raw, "index.json"), JSON.stringify({ source: "test", layers: ["buildings", "other"], replaces: ["buildings"], minOrder: ORDER, maxOrder: ORDER, extent: EG, tiles: [rel], bytes: mvt.length }));
const root = fileURLToPath(new URL("../../../", import.meta.url));
execFileSync(process.execPath, [path.join(root, "packages/ortho-core/scripts/pack-healpix-pmtiles.mjs"), `--in=${raw}`, `--out=${pm}`, "--verify=0"], { stdio: "pipe" });
const prel = hpxPath(ORDER, npix, "mlt"); fs.mkdirSync(path.dirname(path.join(pl, prel)), { recursive: true }); fs.writeFileSync(path.join(pl, prel), encodeMltMeshLayer("buildings3d", EP, meshes));
fs.writeFileSync(path.join(pl, "index.json"), JSON.stringify({ format: "mlt", layers: ["buildings3d"], minOrder: ORDER, maxOrder: ORDER, extent: EP, tiles: [prel] }));
const log = execFileSync(process.execPath, [path.join(root, "packages/ortho-core/scripts/drop-covered-buildings.mjs"), `--gsi=${pm}`, `--plateau=${pl}`, `--out=${out}`], { encoding: "utf8" });
const o = decodeMVT(new Uint8Array(fs.readFileSync(path.join(out, rel)))), oi = JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8"));
ok(o.buildings.features.length === 1 && o.buildings.features[0].id === 2 && /外した 1 棟/.test(log), "道具：PLATEAU の束と重なる棟を外す");
ok(oi.tiles.length === 1 && oi.replaces?.[0] === "buildings" && oi.extent === EG && !oi.faces, "道具：目録は元の物（replaces・extent）を引き継ぎ、タイルの一覧は新しい");
fs.rmSync(dir, { recursive: true, force: true });
// 面積で外す（2026-12-09）：中庭のある輪（ロの字）で代表点が中庭の外に落ちても、足形の 7 割以上が足元に入れば外す
{ const ring = [[0, 0], [10, 0], [10, 10], [0, 10]], all = () => true, none = () => false, left = x => x < 8;
  ok(coveredFraction(ring, all) === 1 && coveredFraction(ring, none) === 0, "面積の割合：全部と無し");
  const f = coveredFraction(ring, left); ok(f > 0.75 && f < 0.85, `面積の割合：左 8 割（${f.toFixed(2)}）`);
  const L = [[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10]], fl = coveredFraction(L, (x, y) => x < 2 || y < 2); ok(fl === 1, "L 字：輪の外の格子点は数えない"); }
// 点につぶれた三角形（2027-01-02）：同じ格子の中の離れた所まで「足元」とみなさない。普通の三角形と壁は前のまま
{ const hit = footIndex(Float64Array.from([10, 10, 10, 10, 10, 10, /* 壁 */ 20, 20, 30, 20, 25, 20, 50, 50, 60, 50, 50, 60]), 0, 128, 2);
  ok(!hit(20, 30) && !hit(10, 10), "つぶれた三角形：上に何も無い所は足元でない"); ok(!hit(25, 25), "壁だけの三角形も足元でない"); ok(hit(52, 52) && !hit(59, 59), "面のある三角形は前のまま"); }
console.log(`drop-covered: ${n} 件 OK`);
