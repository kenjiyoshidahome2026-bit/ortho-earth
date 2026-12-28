#!/usr/bin/env node
// t-equalparquet: EqualParquet（geopbf/equalparquet）の往復・タイルごとの GeoPBF への切り出し・拒む物・CLI。
globalThis.ImageData ??= class ImageData { };
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { GeoPBFBase } from "../src/pbf-base.ts";
import { toEqualParquet, openEqualParquet, tileReach, Overview } from "../src/convert/equalparquet.ts";
import { toGeoParquet, fromGeoParquet } from "../src/convert/geoparquet.ts";
import { hpxNest, hpxLevelDeg } from "../src/convert/hpx.ts";
import { hpxCenter } from "../src/convert/overview.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
const throws = async (f, re, msg) => { try { await f(); ok(false, msg + "（通ってしまった）"); } catch (e) { ok(re.test(e.message), `${msg}: ${e.message}`); } };

let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const sq = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w], [x, y]];
const feats = [];
const add = (geometry, more = {}) => feats.push({ type: "Feature", properties: { i: feats.length, name: "n" + feats.length % 7, ...more }, geometry });
for (let k = 0; k < 2500; k++) add({ type: "Polygon", coordinates: [sq(139.5 + rnd() * 0.4, 35.5 + rnd() * 0.3, 0.0001 + rnd() * 0.0003)] });
for (let k = 0; k < 40; k++) add({ type: "Polygon", coordinates: [sq(130 + rnd() * 8, 32 + rnd() * 5, 0.05 + rnd())] });
for (let k = 0; k < 60; k++) add({ type: "Point", coordinates: [rnd() * 360 - 180, rnd() * 178 - 89] });
add({ type: "LineString", coordinates: [[139.6, 35.6], [139.61, 35.62], [139.63, 35.6]] });
add({ type: "MultiPolygon", coordinates: [[sq(-0.001, 51.5, 0.002)], [sq(0.01, 51.5, 0.001)]] });
add({ type: "Polygon", coordinates: [sq(20, 10, 40), sq(30, 20, 5)] });
const make = async (fs, name = "eq") => new GeoPBFBase({ name, precision: 7, attribution: "出典", worker: false }).set(structuredClone({ type: "FeatureCollection", features: fs }));
const pbf = await make(feats);
const rowsOf = (p) => { const o = []; for (let i = 0; i < p.length; i++) { const f = p.getFeature(i); o.push([f.properties.i, JSON.stringify([f.geometry, Object.entries(f.properties).sort()])]); } return o; };
const canon = (list) => JSON.stringify(list.sort((a, b) => a[0] - b[0]));
const want = canon(rowsOf(pbf));

const { buffer } = await toEqualParquet(pbf, { gpu: false, rows: 300 });
const back = (await fromGeoParquet(buffer)).pbf;
ok(canon(rowsOf(back)) === want, "GeoPBF → EqualParquet → GeoPBF で形も属性も同じ");
ok(back.keys.join() === "i,name" && back.name() === "eq" && back.attribution() === "出典", "番号と段の列は属性にならない・名前と出典は残る");
const all = await toGeoParquet(pbf, { gpu: false, order: "healpix", intGeometry: true, hpxGeometry: true });
ok((await fromGeoParquet(all.buffer)).pbf.keys.join() === "i,name", "描く用の幾何の写しも属性にならない");
const own = await make([{ type: "Feature", properties: { i: 0, hpx: 5, hpx_level: 2 }, geometry: { type: "Point", coordinates: [1, 2] } }]);
ok((await fromGeoParquet((await toGeoParquet(own, { gpu: false })).buffer)).pbf.keys.join() === "hpx,hpx_level,i", "目録の無い GeoParquet の同名の属性は残る");

// 切り出し
let bytes = 0;
const eq = await openEqualParquet({ size: buffer.length, read: async (from, len) => { bytes += len; return buffer.subarray(from, from + len); } });
const T = 9, got = [], seen = new Set(), ids = [];
let whole = true, fit = true;
for await (const t of eq.split(T)) {
	ids.push(4 * 4 ** t.order + t.npix);
	for (const r of rowsOf(t.pbf)) { if (seen.has(r[0])) whole = false; seen.add(r[0]); got.push(r); }
	if (t.pbf.length !== t.features || t.order > T) whole = false;
	for (let i = 0; i < t.pbf.length; i++) {   // 地物の広がり ≤ タイルの幅（だから隣 1 枚まで見れば取りこぼさない）
		const c = t.pbf.getFeature(i).geometry.coordinates.flat(9), xs = c.filter((_, k) => k % 2 === 0), ys = c.filter((_, k) => k % 2 === 1);
		if (Math.max(...ys) - Math.min(...ys) > hpxLevelDeg(t.order) + 1e-9) fit = false;
	}
}
ok(whole && canon(got) === want, `split：${ids.length} 枚を全部足すと元の地物（重なりも欠けも無し）`);
ok(fit, "split：地物の広がりはタイルの幅以内");
ok(ids.length > 20 && ids.every((x, k) => !k || x > ids[k - 1]), "split：粗い段から番号順");
const opened = bytes; bytes = 0;
const npix = hpxNest(139.7, 35.65, T), one = await eq.tile(T, npix);
const LINE = 2600;   // 線の中点もこのタイルの中
const inTile = feats.filter(f => { if (f.properties.i === LINE) return hpxNest(139.6145, 35.6107, T) === npix; if (f.properties.i >= 2500) return false; const c = f.geometry.coordinates[0]; return hpxNest((c[0][0] + c[2][0]) / 2, (c[0][1] + c[2][1]) / 2, T) === npix; }).map(f => f.properties.i);
ok(one.features === inTile.length && rowsOf(one.pbf).map(r => r[0]).sort((a, b) => a - b).join() === inTile.join(), `tile：代表点がその中に在る地物だけ（${one.features}）`);
ok(bytes < buffer.length / 2 && opened > 0, `tile：要る所だけ読む（${bytes} / ${buffer.length} B）`);
ok(await eq.tile(T, hpxNest(-140, -40, T)) === null, "tile：何も無い所は null");

await throws(async () => openEqualParquet((await toGeoParquet(pbf, { gpu: false })).buffer), /no "equaltiles:hpx"/, "ただの GeoParquet は拒む");
await throws(async () => openEqualParquet((await toGeoParquet(pbf, { gpu: false, order: "healpix", healpix: { lat: "geodetic" } })).buffer), /authalic/, "測地緯度の版は拒む");
await throws(() => eq.tile(17, 0), /order/, "段の範囲"); await throws(() => eq.tile(0, 12), /npix/, "番号の範囲");

// 引いた時の集計
ok([0, 1, 2, 9, 16].every(q => Array.from({ length: 600 }, (_, i) => Math.floor((i + 0.5) / 600 * 12 * 4 ** q)).every(c => hpxNest(...hpxCenter(q, c), q) === c)), "overview：升の番号 → 中心 → 番号");
const cover = async (q, by, ...gs) => { const o = new Overview(q, by); o.add(await make(gs.map((g, i) => ({ type: "Feature", properties: { k: i }, geometry: g })))); const r = await o.build(); let sum = 0; const cells = new Set(); for (let i = 0; i < r.pbf.length; i++) { const f = r.pbf.getFeature(i); for (const p of f.geometry.type === "Point" ? [f.geometry.coordinates] : f.geometry.coordinates) { sum += f.properties.share; cells.add(hpxNest(p[0], p[1], r.order)); } } return { sum, cells, r }; };
const areaOf = (w, s, e, n, q) => (e - w) / 360 * (Math.sin(n * Math.PI / 180) - Math.sin(s * Math.PI / 180)) / 2 * 12 * 4 ** q, poly = (...r) => ({ type: "Polygon", coordinates: r });
{ const a = await cover(12, undefined, poly(sq(139.5, 35.5, 0.1))); ok(Math.abs(a.sum / areaOf(139.5, 35.5, 139.6, 35.6, 12) - 1) < 0.02, `overview：面の広さ（${a.sum.toFixed(1)} 升）`); }
{ const a = await cover(8, undefined, poly(sq(84, 36, 12), sq(88, 40, 4))), want = areaOf(84, 36, 96, 48, 8) - areaOf(88, 40, 92, 44, 8); ok(Math.abs(a.sum / want - 1) < 0.02 && !a.cells.has(hpxNest(90, 42, 8)) && [[86, 42], [89.99, 37], [90.01, 46], [94, 42]].every(p => a.cells.has(hpxNest(...p, 8))), `overview：基底の面の境と穴（${a.sum.toFixed(0)} / ${want.toFixed(0)} 升）`); }
{ const a = await cover(16, undefined, poly(sq(60, 0, 60))); ok(a.r.order < 10 && a.r.cells <= 300000, `overview：大きい面は升を粗くする（段 ${a.r.order}・${a.r.cells} 升）`); }
{ const a = await cover(12, "k", poly(sq(139.5, 35.5, 0.001)), poly(sq(139.5, 35.5, 0.001)), { type: "Point", coordinates: [1, 2] }); ok(a.r.pbf.length === 3 && [0, 1, 2].every(k => a.r.pbf.getFeature(k).properties.k === k), "overview：属性の値ごと"); }
await throws(async () => new Overview(5, "i").add(pbf), /more than 64/, "overview：値が多すぎる属性");

// CLI
const dir = mkdtempSync(join(tmpdir(), "eqpq-")), cli = new URL("../src/cli/geopbf.ts", import.meta.url).pathname;
try {
	const run = (...a) => execFileSync(process.execPath, [cli, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
	writeFileSync(join(dir, "a.geopbf"), new Uint8Array(pbf.arrayBuffer));
	run("equalparquet", join(dir, "a.geopbf"), join(dir, "a.parquet"), "--row-group", "300");
	run("equalsplit", join(dir, "a.parquet"), join(dir, "out"), "--order", String(T));
	const idx = JSON.parse(readFileSync(join(dir, "out/index.json"), "utf8")), [o, n, count, len] = idx.tiles.at(-1), f = readFileSync(join(dir, `out/${o}/${n}.geopbf`));
	const reach = idx.tiles.map(t => t[4]); ok(reach.every(r => r >= 0 && r <= 1) && reach.some(r => r > 0) && reach.some(r => r === 0) && reach.at(-1) === tileReach((await openEqualParquet(buffer).then(e => e.tile(o, n)))), `CLI：index.json のはみ出し（最大 ${Math.max(...reach)}）`);
	ok(idx.features === feats.length && idx.tiles.length === ids.length && idx.attribution === "出典", "CLI：equalparquet → equalsplit の index.json");
	ok(idx.overview.order > 0 && idx.overview.order <= T + 4 && (await new GeoPBFBase({ worker: false }).set(new Uint8Array(gunzipSync(readFileSync(join(dir, "out", idx.overview.file)))))).keys.includes("share") && idx.overview.by === undefined, "CLI：overview.geopbf");
	ok(f.length === len && (await new GeoPBFBase({ worker: false }).set(new Uint8Array(gunzipSync(f)))).length === count, "CLI：1 枚を GeoPBF として開ける");
	let code = 0; try { run("equalsplit", join(dir, "a.parquet"), join(dir, "x")); } catch (e) { code = e.status; } ok(code === 2, "CLI：--order が無ければ使い方の誤り");
} finally { rmSync(dir, { recursive: true, force: true }); }

if (fails) { console.error(`equalparquet: ${fails} failed`); process.exit(1); }
console.log("equalparquet: all passed");
