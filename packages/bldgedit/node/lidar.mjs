// 点群 → LoD2：選んだ棟の足形のまわりの点を切り出し（pointcloud/crop.py）、屋根の面と壁を組み（ortho-core の lidar-buildings.py）、編集する形にして返す。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { MeshoptSimplifier } from "meshoptimizer";
import { run } from "./publish.mjs";
import { CORE_SCRIPTS, ROOT } from "./setup.mjs";
import { readGlb, weld } from "../../ortho-core/scripts/glb-equaltiles.mjs";
import { metresPerDegree } from "../src/frame.ts";

const CROP = path.join(ROOT, "packages/bldgedit/pointcloud/crop.py"), EVIDENCE = path.join(ROOT, "packages/bldgedit/pointcloud/evidence.py"), BUILD = path.join(CORE_SCRIPTS, "kokkai/lidar-buildings.py");

/** 点群の出どころの一覧（crop.py が持つ） */
export async function listSources(python = "python3") { return JSON.parse((await run(python, [CROP, "--list"])).trim()); }

/** 編集の棟 → lidar-buildings.py の足形の形（tiles2json.mjs と同じ） */
export function footprintJson(b, frame) {
	const ll = (e, n) => frame.toLonLat(e, n), tile = `${frame.ix}-${frame.iy}`, head = { tile, layer: b.layer, i: b.index, props: b.props };
	if (b.rings) {   // 足形：輪は閉じて渡す
		const p = [], ends = []; for (const r of b.rings.flat()) { for (const q of [...r, r[0]]) p.push(ll(q[0], q[1])); ends.push(2 * p.length); }
		return { ...head, p, ends };
	}
	const p = [], z = []; for (let i = 0; i < b.mesh.p.length; i += 3) { p.push(ll(b.mesh.p[i], b.mesh.p[i + 1])); z.push(b.mesh.p[i + 2]); }
	return { ...head, p, ends: [2 * p.length], z, tris: b.mesh.t };
}

/** GLB（節 1 つ＝1 棟・海抜の高さ）→ 編集する形の列。error＝三角形を減らす時に許すずれ（m） */
export async function glbToMeshes(file, frame, error = 0.3) {
	await MeshoptSimplifier.ready;
	const g = readGlb(fs.readFileSync(file)), [LON, LAT] = JSON.parse(fs.readFileSync(file.replace(/\.glb$/, ".json"), "utf8")).anchor, [mx, my] = metresPerDegree(LAT);
	return g.nodes.map(nd => {
		const w = weld(g.pos, g.idx.subarray(nd.from, nd.to)), [idx] = MeshoptSimplifier.simplify(w.idx, w.pos, 3, 0, error, ["ErrorAbsolute"]); if (!idx.length) return null;
		const id = new Map(), p = [], t = []; let zmin = Infinity; for (const i of idx) zmin = Math.min(zmin, w.pos[3 * i + 2]);
		const ground = Math.floor(zmin * 2) / 2;   // 束の決まり＝0.5 m 刻み
		for (const i of idx) { let j = id.get(i); if (j === undefined) { id.set(i, j = p.length / 3); const [e, n] = frame.fromLonLat(LON + w.pos[3 * i] / mx, LAT + w.pos[3 * i + 1] / my); p.push(e, n, w.pos[3 * i + 2] - ground); } t.push(j); }
		return { p, t, ground };
	});
}

/** buildings＝タイルの全棟（木の見分けに使う）・ids＝組む棟。source＝{ id } か { files: [道か URL], epsg, attribution, license } */
export async function lidarLod2({ buildings, ids, frame, source, dir, cache, python = "python3", error = 0.3, log = () => {}, signal, jobs = Math.max(1, Math.min(6, os.availableParallelism() - 1)) }) {
	fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
	const want = new Set(ids), pick = buildings.filter(b => want.has(b.id)); if (!pick.length) throw new Error("建物が選ばれていない");
	const boxes = pick.map(b => { let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity; for (let i = 0; i < b.mesh.p.length; i += 3) { e0 = Math.min(e0, b.mesh.p[i]); e1 = Math.max(e1, b.mesh.p[i]); n0 = Math.min(n0, b.mesh.p[i + 1]); n1 = Math.max(n1, b.mesh.p[i + 1]); } return [...frame.toLonLat(e0 - 15, n0 - 15), ...frame.toLonLat(e1 + 15, n1 + 15)]; });
	const req = path.join(dir, "request.json"), npz = path.join(dir, "points.npz"), around = path.join(dir, "around.json");
	fs.writeFileSync(req, JSON.stringify({ source, boxes, cache, out: npz, view: path.join(dir, "points.bin"), frame: { lon: frame.lon, lat: frame.lat, mx: frame.mx, my: frame.my } }));
	await run(python, [CROP, req], { log, signal });
	const meta = JSON.parse(fs.readFileSync(path.join(dir, "points.json"), "utf8"));
	fs.writeFileSync(around, JSON.stringify(buildings.map(b => footprintJson(b, frame))));
	const n = Math.min(jobs, Math.ceil(pick.length / 6)), built = {}, skipped = {}; let done = 0;
	await Promise.all(Array.from({ length: n }, async (_, k) => {   // 束を分けて別のプロセスで並べる（macOS で fork を使わない）
		const part = pick.filter((_, i) => i % n === k), fp = path.join(dir, `fp-${k}.json`), glb = path.join(dir, `out-${k}.glb`);
		fs.writeFileSync(fp, JSON.stringify(part.map(b => footprintJson(b, frame))));
		await run(python, [BUILD, npz, glb, `--footprints=${fp}`, `--around=${around}`, "--force=1", "--edge=0", "--jobs=1", `--crs=${meta.epsg}`, `--copyright=${meta.attribution}`], { signal });
		const read = s => JSON.parse(fs.readFileSync(glb.replace(".glb", s), "utf8")), rep = read(".replaced.json");
		for (const [, layer, i, why] of read(".skipped.json")) skipped[`${layer}|${i}`] = why;
		if (rep.length) { const ms = await glbToMeshes(glb, frame, error); if (ms.length !== rep.length) throw new Error("組めた棟と一覧の数が違う"); rep.forEach(([, layer, i], q) => { if (ms[q]) built[`${layer}|${i}`] = ms[q]; }); }
		done += part.length; log(`組んだ ${done} / ${pick.length} 棟`);
	}));
	for (const id of ids) if (!built[id] && !skipped[id]) skipped[id] = "点群の範囲の外";
	return { built, skipped, points: path.join(dir, "points.bin"), attribution: meta.attribution, license: meta.license ?? "unknown", count: meta.count };
}

/** 重なりの組ごとに、点群でいま建っている所を数える。groups＝[{ members, prints }]（どれも東・北 m の多角形の列）。返り＝evidence.py の出力 */
export async function overlapEvidence({ groups, frame, source, dir, cache, python = "python3", log = () => {}, signal }) {
	fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); const ll = ps => ps.map(p => p.map(r => r.map(([e, n]) => frame.toLonLat(e, n))));
	const boxes = groups.map(g => { let e0 = Infinity, n0 = Infinity, e1 = -Infinity, n1 = -Infinity; for (const [e, n] of [...g.members, ...g.prints].flat(3)) { e0 = Math.min(e0, e); e1 = Math.max(e1, e); n0 = Math.min(n0, n); n1 = Math.max(n1, n); } return [...frame.toLonLat(e0 - 15, n0 - 15), ...frame.toLonLat(e1 + 15, n1 + 15)]; });
	const req = path.join(dir, "request.json"), npz = path.join(dir, "points.npz"), ask = path.join(dir, "groups.json"), out = path.join(dir, "evidence.json");
	fs.writeFileSync(req, JSON.stringify({ source, boxes, cache, out: npz, view: path.join(dir, "points.bin"), frame: { lon: frame.lon, lat: frame.lat, mx: frame.mx, my: frame.my } })); await run(python, [CROP, req], { log, signal });
	const meta = JSON.parse(fs.readFileSync(path.join(dir, "points.json"), "utf8")); fs.writeFileSync(ask, JSON.stringify({ epsg: meta.epsg, out, groups: groups.map(g => ({ members: g.members.map(ll), prints: g.prints.map(ll) })) }));
	await run(python, [EVIDENCE, npz, ask], { log, signal }); return JSON.parse(fs.readFileSync(out, "utf8"));
}
