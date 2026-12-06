#!/usr/bin/env node
// PLATEAU の建物（LOD2＝屋根・壁の三角形）を EqualTiles の MLT に焼く試し（2026-12-06・Kenji「やってみましょう」「比べるなら 3D Tiles や glTF と」）。
// 元＝PLATEAU の焼き（R2 の GIS/plateau/v{DECODE_VER}/{slug}/・PLQ＝球の世界座標・建物ごとに足元を r＝1 へ接地済み）＝頂点の高さ＝(r−1)×6371000。
// 出力＝<out>/Norder{k}/Dir{d}/Npix{n}.mlt ＋ index.json（format "mlt"・replaces ["buildings"]）。束ねるのは pack-healpix-pmtiles.mjs（--in=<out>）。
// 書式は packages/tile-formats/src/mlt-mesh.ts（MLT の三角形の口＋頂点の列の後ろに z）。棟の分け方は packages/ortho-core/scripts/lib/mesh-tiles.mjs。
//
//   node apps/japan-map/scripts/plateau-equaltiles.mjs --out=<置き場> [--only=新宿区] [--box=w,s,e,n] [--order=13] [--extent=16384]
//        [--src=<焼きの URL か手元の bake-out/plateau>] [--compare] [--jobs=6]
//   --box      その箱に掛かるバッチだけ（バッチ＝3D Tiles の葉 32 枚ぶん・省けば市区町村の全部）
//   --compare  同じバッチについて、配られている 3D Tiles（b3dm）の大きさを取り、同じ三角形の glTF（GLB・素のまま／Draco）を作って大きさを比べる
//              （GLB は大きさを測るだけで残さない。<out>/compare.json に書く）
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unpackPLQ, bakeDir } from "@ortho-earth/globe/meshq.js";
import { DECODE_VER } from "@ortho-earth/globe/meshdecode.js";
import { meshToHpxTiles, meshComponents } from "../../../packages/ortho-core/scripts/lib/mesh-tiles.mjs";
import { encodeMltMeshLayer, Z_UNIT_M } from "../../../packages/tile-formats/src/mlt-mesh.ts";
import { hpxPath } from "../../../packages/ortho-core/src/healpix.ts";

const APP = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (k, d = null) => { const a = process.argv.find(s => s.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3) : (process.argv.includes(`--${k}`) ? true : d); };
const R = 6371000, D = 180 / Math.PI;
const gunz = u8 => u8.length > 2 && u8[0] === 0x1f && u8[1] === 0x8b ? new Uint8Array(zlib.gunzipSync(u8)) : u8;   // R2 の焼きは gzip のまま届くことがある
const gzLen = u8 => zlib.gzipSync(u8, { level: 6 }).length;

/** PLQ 1 本（unpackPLQ の戻り）→ 頂点ごとの経度・緯度（度）・高さ（m）と三角形の添字 */
export function meshLonLatH(m) {
	const o = m.origin ?? [0, 0, 0], P = m.pos, n = P.length / 3, lon = new Float64Array(n), lat = new Float64Array(n), h = new Float64Array(n);
	for (let i = 0; i < n; i++) { const x = o[0] + P[3 * i], y = o[1] + P[3 * i + 1], z = o[2] + P[3 * i + 2], r = Math.hypot(x, y, z); lon[i] = Math.atan2(z, x) * D; lat[i] = Math.asin(y / r) * D; h[i] = (r - 1) * R; }
	return { lon, lat, h, idx: m.idx };
}

// ── glTF（GLB）：比べるための物。位置（バッチの原点からの差 m・東／北／上）と添字だけ＝MLT と同じ中身（法線・属性なし） ──
/** 位置で束ねた頂点（m・東北上）と添字 */
export function weldedEnu(g) {
	const { id } = meshComponents(g.lon, g.lat, g.h, g.idx), n = id.reduce((a, b) => Math.max(a, b), 0) + 1, pos = new Float32Array(n * 3);
	let lo0 = Infinity, la0 = Infinity; for (let i = 0; i < g.lon.length; i++) { if (g.lon[i] < lo0) lo0 = g.lon[i]; if (g.lat[i] < la0) la0 = g.lat[i]; }
	const kx = 111320 * Math.cos(la0 / D);
	for (let i = 0; i < g.lon.length; i++) { const j = id[i] * 3; pos[j] = (g.lon[i] - lo0) * kx; pos[j + 1] = (g.lat[i] - la0) * 111320; pos[j + 2] = g.h[i]; }
	const idx = new Uint32Array(g.idx.length); for (let i = 0; i < idx.length; i++) idx[i] = id[g.idx[i]];
	return { pos, idx };
}
function glb(json, bin) {
	let j = Buffer.from(JSON.stringify(json)); if (j.length % 4) j = Buffer.concat([j, Buffer.alloc(4 - j.length % 4, 0x20)]);
	let b = Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength); if (b.length % 4) b = Buffer.concat([b, Buffer.alloc(4 - b.length % 4)]);
	const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
	const jh = Buffer.alloc(8); jh.writeUInt32LE(j.length, 0); jh.writeUInt32LE(0x4e4f534a, 4);
	const bh = Buffer.alloc(8); bh.writeUInt32LE(b.length, 0); bh.writeUInt32LE(0x004e4942, 4);
	return new Uint8Array(Buffer.concat([head, jh, j, bh, b]));
}
const minmax = pos => { const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < pos.length; i++) { const k = i % 3; if (pos[i] < mn[k]) mn[k] = pos[i]; if (pos[i] > mx[k]) mx[k] = pos[i]; } return { min: mn, max: mx }; };
/** 素の GLB（位置 float32・添字 uint32） */
export function glbPlain({ pos, idx }) {
	const bin = new Uint8Array(pos.byteLength + idx.byteLength); bin.set(new Uint8Array(pos.buffer, pos.byteOffset, pos.byteLength)); bin.set(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength), pos.byteLength);
	return glb({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
		buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962 }, { buffer: 0, byteOffset: pos.byteLength, byteLength: idx.byteLength, target: 34963 }],
		accessors: [{ bufferView: 0, componentType: 5126, count: pos.length / 3, type: "VEC3", ...minmax(pos) }, { bufferView: 1, componentType: 5125, count: idx.length, type: "SCALAR" }] }, bin);
}
let dracoEnc = null;
/** Draco で縮めた GLB（KHR_draco_mesh_compression・位置 bits ビット） */
export async function glbDraco({ pos, idx }, bits = 16) {
	dracoEnc ??= await (await import("draco3d")).default.createEncoderModule({});
	const E = dracoEnc, enc = new E.Encoder(), mb = new E.MeshBuilder(), mesh = new E.Mesh();
	mb.AddFacesToMesh(mesh, idx.length / 3, idx);
	const pa = mb.AddFloatAttributeToMesh(mesh, E.POSITION, pos.length / 3, 3, pos);
	enc.SetAttributeQuantization(E.POSITION, bits); enc.SetSpeedOptions(3, 3); enc.SetEncodingMethod(E.MESH_EDGEBREAKER_ENCODING);
	const out = new E.DracoInt8Array(), len = enc.EncodeMeshToDracoBuffer(mesh, out);
	if (!(len > 0)) throw new Error("draco: encode failed");
	const bin = new Uint8Array(len); for (let i = 0; i < len; i++) bin[i] = out.GetValue(i);
	E.destroy(out); E.destroy(mesh); E.destroy(mb); E.destroy(enc);
	return glb({ asset: { version: "2.0" }, extensionsUsed: ["KHR_draco_mesh_compression"], extensionsRequired: ["KHR_draco_mesh_compression"], scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
		meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: pa } } } }] }],
		buffers: [{ byteLength: bin.length }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
		accessors: [{ componentType: 5126, count: pos.length / 3, type: "VEC3", ...minmax(pos) }, { componentType: 5125, count: idx.length, type: "SCALAR" }] }, bin);
}

async function main() {
	const OUT = arg("out"), SRC = String(arg("src", "https://api.ortho-earth.com/bucket/GIS/plateau/")).replace(/\/?$/, "/"), ONLY = arg("only", "新宿区"), ORDER = +arg("order", 13), EXTENT = +arg("extent", 16384), JOBS = +arg("jobs", 6), COMPARE = !!arg("compare");
	const BOX = arg("box") ? String(arg("box")).split(",").map(Number) : null;
	if (!OUT || OUT === true) { console.error("--out=<置き場> が要ります"); process.exit(2); }
	async function get(url) {
		if (!/^https?:/.test(url)) return fs.existsSync(url) ? gunz(new Uint8Array(fs.readFileSync(url))) : null;
		for (let a = 0; a < 4; a++) {
			try { const r = await fetch(url); if (r.ok) return gunz(new Uint8Array(await r.arrayBuffer())); if (r.status === 404) return null; } catch { /* 再試行 */ }
			await new Promise(r => setTimeout(r, 1000 * (a + 1)));
		}
		throw new Error(`取れない：${url}`);
	}
	const sets = JSON.parse(fs.readFileSync(path.join(APP, "public/plateau-sets.json"), "utf8")).filter(s => !s.noMask && /-bldg-/.test(s.base) && (s.name.includes(ONLY) || s.base.includes(ONLY)));
	if (sets.length !== 1) { console.error(`--only=${ONLY} に合う建物のセットが ${sets.length} 個（1 個に絞って下さい）：${sets.map(s => s.name).join("・")}`); process.exit(2); }
	const set = sets[0], dir = SRC + bakeDir(set.base, DECODE_VER, false), mf = await get(dir + "manifest.json");
	if (!mf) { console.error(`焼きが無い：${dir}manifest.json`); process.exit(1); }
	const man = JSON.parse(new TextDecoder().decode(mf));
	const hit = b => !BOX || !b.bbox || (b.bbox[0] <= BOX[2] && b.bbox[2] >= BOX[0] && b.bbox[1] <= BOX[3] && b.bbox[3] >= BOX[1]);
	const batches = man.batches.filter(hit);
	console.log(`[plateau-equaltiles] ${set.name}：${batches.length}/${man.batches.length} バッチ ← ${dir} → ${OUT}（Norder ${ORDER}・extent ${EXTENT}・z ${Z_UNIT_M} m）`);
	fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
	const tiles = new Map(), tot = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0 };
	const cmp = { batches: batches.length, b3dmTiles: 0, b3dm: 0, b3dmGz: 0, b3dmMissing: 0, plq: 0, plqGz: 0, glb: 0, glbGz: 0, glbDraco: 0, glbDracoGz: 0, srcTris: 0 };
	let i = 0; const t0 = Date.now();
	await Promise.all(Array.from({ length: JOBS }, async () => {
		while (i < batches.length) {
			const b = batches[i++], u8 = await get(dir + b.f); if (!u8) continue;
			const m = unpackPLQ(u8); if (!m) continue;
			const g = meshLonLatH(m), { stats } = meshToHpxTiles(g, ORDER, EXTENT, Z_UNIT_M, tiles);
			for (const k in tot) tot[k] += stats[k];
			if (COMPARE) {
				cmp.plq += u8.length; cmp.plqGz += gzLen(u8); cmp.srcTris += g.idx.length / 3;
				const w = weldedEnu(g), p = glbPlain(w); cmp.glb += p.length; cmp.glbGz += gzLen(p);
				const d = await glbDraco(w); cmp.glbDraco += d.length; cmp.glbDracoGz += gzLen(d);
				for (const t of b.t ?? []) {   // 配られている 3D Tiles の葉（b3dm）＝大きさだけ
					const u = man.prefix + man.tiles[t], raw = await get(/^https?:/.test(u) ? u : set.base + u).catch(() => null);
					if (!raw) { cmp.b3dmMissing++; continue; }
					cmp.b3dmTiles++; cmp.b3dm += raw.length; cmp.b3dmGz += gzLen(raw);
				}
			}
		}
	}));
	// タイルを書く
	const list = []; let bytes = 0, gz = 0;
	for (const [npix, meshes] of tiles) {
		const u8 = encodeMltMeshLayer("buildings", EXTENT, meshes), rel = hpxPath(ORDER, npix, "mlt"), f = path.join(OUT, rel);
		fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, u8); list.push(rel); bytes += u8.length; gz += gzLen(u8);
	}
	fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), source: `PLATEAU ${set.name}（${set.base}）`, attribution: "国土交通省 Project PLATEAU", format: "mlt", layers: ["buildings"], replaces: ["buildings"], minOrder: ORDER, maxOrder: ORDER, extent: EXTENT, zUnit: Z_UNIT_M, tiles: list, bytes }) + "\n");
	const MB = n => (n / 1e6).toFixed(2) + " MB";
	console.log(`済み（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${tot.buildings} 棟・三角形 ${tot.tris}・頂点 ${tot.verts}（つぶれて捨てた三角形 ${tot.dropped}・面をまたいで捨てた棟 ${tot.offFace}）`);
	console.log(`  MLT（EqualTiles）：${list.length} 枚・${MB(bytes)}・gzip ${MB(gz)}`);
	if (COMPARE) {
		Object.assign(cmp, { mltTiles: list.length, mlt: bytes, mltGz: gz, ...tot, set: set.name, base: set.base, order: ORDER, extent: EXTENT });
		fs.writeFileSync(path.join(OUT, "compare.json"), JSON.stringify(cmp, null, 1) + "\n");
		console.log(`  3D Tiles（配布の b3dm ${cmp.b3dmTiles} 枚${cmp.b3dmMissing ? `・取れず ${cmp.b3dmMissing}` : ""}）：${MB(cmp.b3dm)}・gzip ${MB(cmp.b3dmGz)}`);
		console.log(`  glTF（GLB・位置と添字だけ）：${MB(cmp.glb)}・gzip ${MB(cmp.glbGz)}`);
		console.log(`  glTF＋Draco（位置 16 ビット）：${MB(cmp.glbDraco)}・gzip ${MB(cmp.glbDracoGz)}`);
		console.log(`  PLQ（今の R2 の焼き）：${MB(cmp.plq)}・gzip ${MB(cmp.plqGz)}`);
	}
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
