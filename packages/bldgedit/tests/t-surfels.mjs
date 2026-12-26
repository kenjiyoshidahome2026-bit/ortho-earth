// 円盤の束（surfels）を升で読む：番地・位置・小分けの束・分類・間引き・範囲・地面合わせ
process.env.HPX_AUTHALIC = "1";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import assert from "node:assert/strict"; import { gzipSync } from "node:zlib";
const { createFaceWriter } = await import("../../ortho-core/scripts/lib/pm-face-writer.mjs"), { cellOf, lonLatToXYF } = await import("../../ortho-core/src/healpix.ts"), { zxyToTileId } = await import("../../geopbf/src/convert/pmtiles.ts");
const { wrapFrame, encodeSurfels, encodeClasses, FRAME_SURFELS, FRAME_CLASSES } = await import("../../../sdk/splat/src/surfel-block.ts"), { tileFrame, tileAt, cloudShift, fitRoof, buildRoof, classifyMesh } = await import("../src/index.ts"), { openSurfels, readCellSurfels, surfelLod2, surfelView, surfelSets } = await import("../node/surfels.mjs");

const npix = tileAt(12, 138.39, 34.97), f = tileFrame(12, npix), dir = fs.mkdtempSync(path.join(os.tmpdir(), "surfels-")), idx = { made: "2026-12-01T00:00:00Z", lat: "authalic", ellipsoid: "WGS84", layers: [], format: "mlt", minOrder: 11, maxOrder: 14, extent: 4096 };
/** 東・北 m の点の列 → 段 z のタイルの束 */
function tiles(z, pts, cls) {
	const by = new Map(), N = 2 ** z;
	for (const p of pts) { const [lon, lat] = f.toLonLat(p[0], p[1]), c = lonLatToXYF(lon, lat), x = Math.floor(c.x * N), y = Math.floor(c.y * N), k = `${x}-${y}`; (by.get(k) ?? by.set(k, { x, y, p: [] }).get(k)).p.push([c.x * N - x, c.y * N - y, p[2], p[3], p[4]]); }
	return [...by.values()].map(({ x, y, p }) => {
		const n = p.length, b = wrapFrame(FRAME_SURFELS, encodeSurfels({ n, alpha: 255, u: p.map(q => Math.min(q[0], 0.9999)), v: p.map(q => Math.min(q[1], 0.9999)), z: p.map(q => q[2]), s: new Float32Array(3 * n).fill(0.5), rot: new Uint32Array(n), rgb: p.map(q => q[4]) })), c = Uint8Array.from(p, q => q[3]);
		return { z, x, y, b: Buffer.concat(cls ? [b, wrapFrame(FRAME_CLASSES, encodeClasses(c, gzipSync(c)))] : [b]) };
	});
}
const id = t => zxyToTileId(t.z, t.x, t.y);
async function pm(file, ts) { const w = createFaceWriter(path.join(dir, file), { face: f.face, idx, name: "t", attribution: "" }); for (const t of ts.sort((a, b) => id(a) - id(b))) await w.add(t.z, t.x, t.y, t.b); return w.finish(); }

const pts = []; for (let e = -400; e <= 400; e += 50) for (let n = -400; n <= 400; n += 50) pts.push([e, n, 10 + (e + 400) / 100, e > 0 ? 64 : 0, (e + 400) & 0x3ffff]);
const out = [[f.toLocal(1.2, 0.5)[0], f.toLocal(1.2, 0.5)[1], 99, 0, 1]];   // 隣の升の点＝粗い段のタイルに一緒に入る
await pm("face1.pmtiles", [...tiles(11, [...pts, ...out], false), ...tiles(12, pts, false)]);
const fine = tiles(14, pts, true), P = new Map(); for (const t of fine) { const k = `${t.x >> 4}-${t.y >> 4}`; (P.get(k) ?? P.set(k, []).get(k)).push(t); }
const files = []; for (const [k, ts] of P) { const [ix, iy] = k.split("-").map(Number), file = `face1-10-${k}.pmtiles`; await pm(file, ts); files.push({ face: f.face, ix, iy, file }); }
fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ ...idx, kind: "surfels", encoding: "surfel-block-v6", attribution: "合成", bounds: [138, 34, 139, 35], faces: [{ face: f.face, file: "face1.pmtiles" }], parts: { order: 10, minOrder: 13, files } }));

const set = await openSurfels(dir);
for (const [order, tol] of [[14, 0.06], [12, 0.25], [11, 0.5]]) {
	const r = await readCellSurfels(set, f, { order }); assert.equal(r.n, pts.length, `段 ${order} の数（隣の升の点は入らない）`); assert.equal(r.order, order);
	const near = () => pts.every(p => Array.from({ length: r.n }, (_, i) => i).some(i => Math.hypot(r.e[i] - p[0], r.north[i] - p[1]) < tol && Math.abs(r.z[i] - p[2]) < 0.01 && r.rgb[i] === p[4])); assert.ok(near(), `段 ${order} の位置・高さ・色`);
}
const all = await readCellSurfels(set, f), box = await readCellSurfels(set, f, { boxes: [[-10, -10, 60, 60]] }), few = await readCellSurfels(set, f, { max: 100 });
assert.equal(all.order, 14); assert.equal(all.cls.filter(c => c === 64).length, pts.filter(p => p[3] === 64).length, "分類が付いて来る");
assert.equal(box.n, 4, "範囲の中だけ"); assert.ok(few.n <= 100 && few.total === pts.length, "間引き");
const v = surfelView(all); assert.equal(v.length, 5 * all.n); assert.equal(v[4], all.rgb[0]);
assert.equal((await readCellSurfels(set, tileFrame(12, tileAt(12, 139.7, 35.7)))).n, 0, "束の外は空");
await set.close();
await assert.rejects(openSurfels(path.join(dir, "none")), /目録が無い/);
fs.mkdirSync(path.join(dir, "b")); fs.writeFileSync(path.join(dir, "b/index.json"), JSON.stringify({ kind: "surfels", encoding: "other" })); await assert.rejects(openSurfels(path.join(dir, "b")), /ではない/);
const sets = await surfelSets([`surfels-shizuoka=${dir}`, dir]); assert.equal(sets["surfels-shizuoka"].base, dir); assert.equal(sets["surfels-shizuoka"].license, "ODbL-1.0"); assert.equal(Object.values(sets)[1].license, "unknown", "知らない束は公開を止める側に倒す");
const cloud = []; for (let e = 0; e < 200; e += 5) for (let n = 0; n < 200; n += 5) cloud.push(e, n, 20 + (e % 25 === 0 ? 0 : 6)); assert.equal(cloudShift(cloud, 3, () => 21.5), 1.5); assert.equal(cloudShift(cloud, 3, () => NaN), 0);

// 屋根の当てはめ：1 m おきの点（±5 cm の揺れ・2 割の外れ）から、元の屋根が戻るか
let seed = 7; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647, rect = [[[0, 0], [12, 0], [12, 8], [0, 8]]];
const cloudOf = (parts, spec, g = 20) => { const e = [], n = [], z = [], h = spec && buildRoof(parts, spec, g), top = (x, y) => { let m = -1; for (let i = 0; i < h.t.length; i += 3) { const [a, b, c] = [0, 1, 2].map(j => h.p.slice(3 * h.t[i + j], 3 * h.t[i + j] + 3)), d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]); if (Math.abs(d) < 1e-6) continue; const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / d, v = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / d; if (u >= 0 && v >= 0 && u + v <= 1) m = Math.max(m, a[2] + u * (b[2] - a[2]) + v * (c[2] - a[2])); } return m; };
	for (let x = -7; x < 20; x++) for (let y = -7; y < 16; y++) { const px = x + rnd() * 0.6, py = y + rnd() * 0.6, t = h ? top(px, py) : -1; e.push(px); n.push(py); z.push(g + (t < 0 ? 0 : t) + (rnd() - 0.5) * 0.1 + (t > 0 && rnd() < 0.2 ? rnd() * 2 : 0)); } return { e, n, z, length: e.length }; };
for (const spec of [{ kind: "flat", eave: 6, rise: 0 }, { kind: "gable", eave: 5, rise: 2, angle: 0 }, { kind: "gable", eave: 5, rise: 2.4, angle: 90 }, { kind: "hip", eave: 5.5, rise: 2.4, angle: 0 }, { kind: "shed", eave: 4, rise: 2, angle: 0 }]) {
	const r = fitRoof([rect], cloudOf([rect], spec)), s = r.specs?.[0]; assert.ok(s, `${spec.kind}：${r.why}`); assert.equal(s.kind, spec.kind); assert.ok(Math.abs(s.eave - spec.eave) < 0.4 && Math.abs(s.rise - spec.rise) < 0.5, JSON.stringify([s, spec])); assert.ok(Math.abs(r.mesh.ground - 20) < 0.15);
}
assert.equal(fitRoof([rect], cloudOf([rect], null)).why, "屋根の点が足りない", "建物の無い所は組まない"); assert.equal(fitRoof([rect], { e: [], n: [], z: [], length: 0 }).why, "まわりの地面の点が足りない");
{	// 束から通しで：1 棟は組め、範囲の外の 1 棟は訳つきで残る
	const c = cloudOf([rect], { kind: "gable", eave: 5, rise: 2, angle: 0 }), q = c.e.map((e, i) => [e, c.n[i], c.z[i], 0, 5]); await pm("face1.pmtiles", tiles(14, q, false)); fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ ...idx, kind: "surfels", encoding: "surfel-block-v6", faces: [{ face: f.face, file: "face1.pmtiles" }] }));
	const s2 = await openSurfels(dir), far = [[[300, 300], [310, 300], [310, 310], [300, 310]]], b = (id, r) => ({ id, rings: [r], mesh: buildRoof([r], { kind: "flat", eave: 3, rise: 0 }, 20) }), r = await surfelLod2({ buildings: [b("a", rect), b("b", far), b("c", rect)], ids: ["a", "b"], frame: f, set: s2 }); await s2.close();
	assert.deepEqual(Object.keys(r.built), ["a"]); assert.deepEqual(r.skipped, { b: "点群の範囲の外" }); assert.equal(classifyMesh(r.built.a).lod, 2);
}
fs.rmSync(dir, { recursive: true }); console.log("surfels: ok");
