#!/usr/bin/env node
// 点群から組んだ 3D モデル（GLB）→ EqualTiles の建物の重ね束の元（MLT のメッシュ・建物の束の一番細かい段）（2026-12-23・Kenji「点群から GLB を経由して MLT の一番細かい面で最適化」）
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/glb-equaltiles.mjs <model.glb> <置き場> [--order=12] [--extent=16384] [--error=<m>] [--layer=buildings3d] [--per-node] [--name=] [--attribution=] [--source=]
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs --in=<置き場> --out=<束>
//
// GLB の隣の <model>.json（anchor＝[経度, 緯度]・GLB の原点・東北上の m、glTF の y が上・-z が北）を読む（apps/geihinkan・apps/kawazu と同じ）。
// 1. 全メッシュの位置だけを取る（法線・色は MLT に無い＝描き手が面の向きで陰影をつける）
// 2. 同じ位置（1 mm）の頂点を 1 つにし、つぶれた三角形を捨てる（GLB は法線の違いで頂点が割れている）
// 3. その段のタイルの格子（extent の 1 目）を地上の m で測り、許す誤差（既定はその半分）まで meshoptimizer で三角形を減らす
//    ＝格子より細かい形は丸めで消えるので、その分の三角形を配らない。平らな屋根・壁の細かい升はまとめて大きな三角形に
// 4. 1 棟＝地物 1 つ（--per-node＝節 1 つを 1 棟。無ければ GLB 全体で 1 棟）・代表点のタイルへ丸ごと（mesh-tiles.mjs）・ground＝一番低い点の海抜（0.5 m 刻み）・z は足元から
// 目録は covers:["buildings"]（下の建物の束の足形のうち、このメッシュの真下に代表点が入る物だけを外す・lod2-national-overlay）
import fs from "node:fs";
import path from "node:path";
import { MeshoptSimplifier } from "meshoptimizer";
import { meshToHpxTiles } from "./lib/mesh-tiles.mjs";
import { hpxPath, hpxLatMode, hpxEllipsoid, lonLatToXYF } from "../src/healpix.ts";
import { encodeMltMeshLayer, Z_UNIT_M } from "../../tile-formats/src/mlt-mesh.ts";

const pos = process.argv.slice(2).filter(a => !a.startsWith("--")), opt = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith("--")).map(a => { const [k, ...v] = a.slice(2).split("="); return [k, v.length ? v.join("=") : "1"]; }));
const [IN, OUT] = pos, ORDER = +(opt.order ?? 12), EXTENT = +(opt.extent ?? 16384), LAYER = opt.layer ?? "buildings3d";

/** GLB → 錨・東北上の m の頂点（x 東・y 北・z 上）と三角形。nodes＝メッシュを持つ節ごとの { name, from, to }（idx の範囲） */
export function readGlb(buf) {
	const jl = buf.readUInt32LE(12), J = JSON.parse(buf.subarray(20, 20 + jl).toString()), B = buf.subarray(28 + jl), P = [], I = [], nodes = [];
	const view = a => { const v = J.bufferViews[a.bufferView]; return (v.byteOffset ?? 0) + (a.byteOffset ?? 0); };
	const walk = (n, M) => {   // 節の変換（平行移動・拡大だけ。回転のある節は読まない）
		const nd = J.nodes[n], t = nd.translation ?? [0, 0, 0], s = nd.scale ?? [1, 1, 1];
		if (nd.rotation && nd.rotation.some((q, i) => Math.abs(q - (i === 3 ? 1 : 0)) > 1e-9) || nd.matrix) throw new Error(`glb: 回転・行列のある節 ${nd.name ?? n} は未対応`);
		const m = { t: [M.t[0] + M.s[0] * t[0], M.t[1] + M.s[1] * t[1], M.t[2] + M.s[2] * t[2]], s: [M.s[0] * s[0], M.s[1] * s[1], M.s[2] * s[2]] };
		const from = I.length;
		if (nd.mesh !== undefined) for (const p of J.meshes[nd.mesh].primitives) {
			if ((p.mode ?? 4) !== 4) continue;
			const A = J.accessors[p.attributes.POSITION], o = view(A), st = J.bufferViews[A.bufferView].byteStride ?? 12, base = P.length / 3;
			if (A.componentType !== 5126) throw new Error("glb: POSITION は float だけ");
			for (let i = 0; i < A.count; i++) { const x = B.readFloatLE(o + i * st), y = B.readFloatLE(o + i * st + 4), z = B.readFloatLE(o + i * st + 8); P.push(m.t[0] + m.s[0] * x, -(m.t[2] + m.s[2] * z), m.t[1] + m.s[1] * y); }
			if (p.indices === undefined) { for (let i = 0; i < A.count; i++) I.push(base + i); continue; }
			const X = J.accessors[p.indices], io = view(X), rd = { 5121: k => B[io + k], 5123: k => B.readUInt16LE(io + 2 * k), 5125: k => B.readUInt32LE(io + 4 * k) }[X.componentType];
			for (let i = 0; i < X.count; i++) I.push(base + rd(i));
		}
		if (I.length > from) nodes.push({ name: nd.name ?? String(n), from, to: I.length });
		for (const c of nd.children ?? []) walk(c, m);
	};
	for (const n of J.scenes[J.scene ?? 0].nodes) walk(n, { t: [0, 0, 0], s: [1, 1, 1] });
	return { pos: Float64Array.from(P), idx: Uint32Array.from(I), nodes, asset: J.asset ?? {} };
}

/** 同じ位置（step m）の頂点を 1 つに・つぶれた三角形と同じ三角形の重なり（裏表の両面は残す）を捨てる */
export function weld(pos, idx, step = 1e-3) {
	const key = new Map(), P = [], map = new Uint32Array(pos.length / 3);
	const used = new Uint8Array(map.length); for (const i of idx) used[i] = 1;
	for (let i = 0; i < map.length; i++) {
		if (!used[i]) continue;
		const k = `${Math.round(pos[3 * i] / step)},${Math.round(pos[3 * i + 1] / step)},${Math.round(pos[3 * i + 2] / step)}`;
		let j = key.get(k); if (j === undefined) { key.set(k, j = P.length / 3); P.push(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]); } map[i] = j;
	}
	const T = [], seen = new Set();
	for (let t = 0; t < idx.length; t += 3) {
		const a = map[idx[t]], b = map[idx[t + 1]], c = map[idx[t + 2]]; if (a === b || b === c || a === c) continue;
		const r = a < b ? (a < c ? [a, b, c] : [c, a, b]) : (b < c ? [b, c, a] : [c, a, b]), k = r.join(",");   // 巻きを保ったまま回して一意に
		if (seen.has(k)) continue; seen.add(k); T.push(a, b, c);
	}
	return { pos: Float32Array.from(P), idx: Uint32Array.from(T) };
}

/** 錨でのその段のタイルの格子 1 目の地上の長さ（m・東西と南北の大きい方） */
export function gridStep(lon, lat, order, extent) {
	const D = Math.PI / 180, R = 6378137, f = { face: 0, x: 0, y: 0 }, g = { face: 0, x: 0, y: 0 }, N = 2 ** order * extent, e = 1e-5;
	lonLatToXYF(lon, lat, f);
	lonLatToXYF(lon + e, lat, g); const ex = Math.hypot(g.x - f.x, g.y - f.y) * N / (e * D * R * Math.cos(lat * D));
	lonLatToXYF(lon, lat + e, g); const ny = Math.hypot(g.x - f.x, g.y - f.y) * N / (e * D * R);
	return 1 / Math.min(ex, ny);
}

if (import.meta.url === `file://${process.argv[1]}`) {
	if (!IN || !OUT) { console.error("<model.glb> <置き場> が要ります"); process.exit(2); }
	const META = JSON.parse(fs.readFileSync(IN.replace(/\.glb$/, ".json"), "utf8")), [LON, LAT] = META.anchor;
	const g = readGlb(fs.readFileSync(IN)), q = gridStep(LON, LAT, ORDER, EXTENT), err = +(opt.error ?? q / 2);
	const D = Math.PI / 180, e2 = 0.00669438002290, ww = 1 - e2 * Math.sin(LAT * D) ** 2, ME = 6378137 / Math.sqrt(ww) * Math.cos(LAT * D) * D, MN = 6378137 * (1 - e2) / ww ** 1.5 * D;   // 錨の東北上（m）→ 経緯度（GRS80 の曲率半径・geihinkan の 3-build.py と同じ）
	const tiles = new Map(), stats = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 }, grounds = new Map(); let nWeld = 0, nSimp = 0, sErr = 0;
	await MeshoptSimplifier.ready;
	for (const nd of opt["per-node"] ? g.nodes : [{ name: "", from: 0, to: g.idx.length }]) {
		const w = weld(g.pos, g.idx.subarray(nd.from, nd.to)), [sIdx, se] = MeshoptSimplifier.simplify(w.idx, w.pos, 3, 0, err, ["ErrorAbsolute"]);
		nWeld += w.idx.length / 3; nSimp += sIdx.length / 3; sErr = Math.max(sErr, se); if (!sIdx.length) continue;
		const nv = w.pos.length / 3, lon = new Float64Array(nv), lat = new Float64Array(nv), z = new Float64Array(nv);
		for (let i = 0; i < nv; i++) { lon[i] = LON + w.pos[3 * i] / ME; lat[i] = LAT + w.pos[3 * i + 1] / MN; z[i] = w.pos[3 * i + 2]; }
		let zmin = Infinity; for (let t = 0; t < sIdx.length; t++) zmin = Math.min(zmin, z[sIdx[t]]);
		const ground = Math.floor(zmin * 2) / 2;   // 0.5 m 刻み（SPEC 5 節）
		meshToHpxTiles({ lon, lat, h: Array.from(z, v => v - ground), idx: sIdx }, ORDER, EXTENT, Z_UNIT_M, tiles, { whole: true, stats });
		for (const [n, ms] of tiles) { let a = grounds.get(n); if (!a) grounds.set(n, a = []); while (a.length < ms.length) a.push(ground); }
	}
	const list = []; let bytes = 0;
	fs.rmSync(path.join(OUT, `Norder${ORDER}`), { recursive: true, force: true });
	for (const [npix, ms] of tiles) { const u = encodeMltMeshLayer(LAYER, EXTENT, ms, grounds.get(npix)), rel = hpxPath(ORDER, npix, "mlt"), f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, u); list.push(rel); bytes += u.length; }
	const name = opt.name ?? path.basename(IN, ".glb");
	fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), name,
		source: opt.source ?? g.asset.generator ?? name, attribution: opt.attribution ?? g.asset.copyright ?? "",
		format: "mlt", layers: [LAYER], covers: ["buildings"], minOrder: ORDER, maxOrder: ORDER, extent: EXTENT, zUnit: Z_UNIT_M,
		buildings: stats.buildings, triangles: stats.tris, simplify: { grid: +q.toFixed(4), error: +err.toFixed(4), result: +(sErr).toFixed(4) }, tiles: list, bytes }) + "\n");
	console.log(`${name}：三角形 ${g.idx.length / 3} → 溶接 ${nWeld} → 簡略 ${nSimp} → タイル ${stats.tris}（頂点 ${stats.verts}・つぶれ ${stats.dropped}）`);
	console.log(`格子 1 目 ${(q * 100).toFixed(1)} cm・許す誤差 ${(err * 100).toFixed(1)} cm・結果 ${(sErr * 100).toFixed(1)} cm・ground ${[...new Set([...grounds.values()].flat())].slice(0, 6).join(",")} m・${stats.buildings} 棟・${list.join(" ")}・${bytes} bytes`);
}
