#!/usr/bin/env node
// PLATEAU の建物（LOD2＝屋根・壁の三角形）を EqualTiles の MLT に焼く試し（2026-12-06・Kenji「やってみましょう」「比べるなら 3D Tiles や glTF と」）。
// 元＝PLATEAU の焼き（R2 の GIS/plateau/v{DECODE_VER}/{slug}/・PLQ＝球の世界座標・建物ごとに足元を r＝1 へ接地済み）＝頂点の高さ＝(r−1)×6371000。
// 出力＝<out>/Norder{k}/Dir{d}/Npix{n}.mlt ＋ index.json（format "mlt"・replaces ["buildings"]）。束ねるのは pack-healpix-pmtiles.mjs（--in=<out>）。
// 書式は packages/tile-formats/src/mlt-mesh.ts（MLT の三角形の口＋頂点の列の後ろに z）。棟の分け方は packages/ortho-core/scripts/lib/mesh-tiles.mjs。
//
//   node apps/japan-map/scripts/plateau-equaltiles.mjs --out=<置き場> [--only=新宿区] [--box=w,s,e,n] [--order=13] [--extent=16384]
//        [--src=<焼きの URL か手元の bake-out/plateau>] [--compare] [--jobs=6]
//   --all      R2 に焼きのある全部の市区町村（建物・同じ市区町村に LOD1 と LOD2 があれば高い方）。市区町村ごとにタイルの欠片を <out>/parts/ に書き、
//              最後に同じタイルの欠片を 1 枚にまとめる（市区町村の境のタイル）。済んだ市区町村は parts/done.txt で飛ばす＝止めても続きから
//   --replaces 目録の replaces（既定 buildings＝?plateau= の試しで OSM／地理院の建物を消す）。--replaces= で無し＝足形の束（地理院）と一緒に読む時
//   --fallback-src=<置き場>  --src に焼きが無い市区町村はここから読む（手元の bake-out/plateau＝bake-plateau.mjs --only-list で足した分）
//   --bridges  橋梁のセット（plateau-sets.json の noMask・brid）も焼く＝別の層 --bridge-layer（既定 bridges3d）。--all では建物の後ろに足す
//              （建物の欠片の番号は変わらない＝済んだ建物は飛ばして橋梁だけ焼き足せる）。--only と一緒なら名前に合う橋梁のセットだけ
//              橋梁は R2 の焼き（PLQ）ではなく配信の 3D Tiles を直に読み、橋（gml_id）ごとに接地し、区境で隣の区のデータにもある同じ橋は 1 つだけ残す
//              （2026-12-13・PLQ の橋梁はバッチの最低点で接地＝新宿区は飯田橋 36 m 基準で西新宿の橋が約 26 m 浮き、渋谷区の同じ橋と上下 2 段に見えた）。
//              --bridges-plq で前の読み方（PLQ）。--bridges-only（--all と）＝橋梁だけの束（建物の束の橋の層を差し替える時・patch-mlt-layer.mjs）
//   --layer    層の名前（既定 buildings3d＝地理院の足形 buildings と同じタイルに並べられる・読む側は両方を描く）
//   --box      その箱に掛かるバッチだけ（バッチ＝3D Tiles の葉 32 枚ぶん・省けば市区町村の全部）
//   --compare  同じバッチについて、配られている 3D Tiles（b3dm）の大きさを取り、同じ三角形の glTF（GLB・素のまま／Draco）を作って大きさを比べる
//              （GLB は大きさを測るだけで残さない。<out>/compare.json に書く）
import fs from "node:fs";
import zlib from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unpackPLQ, packPLQ, bakeDir } from "@ortho-earth/globe/meshq.js";
import { DECODE_VER, decodeBatch, setDecodeEnv, collectLeafTiles } from "@ortho-earth/globe/meshdecode.js";
import { setLoaderOptions } from "@loaders.gl/core";
import draco3d from "draco3d";
import { meshToHpxTiles, meshComponents } from "../../../packages/ortho-core/scripts/lib/mesh-tiles.mjs";
import { encodeMltMeshLayer, Z_UNIT_M } from "../../../packages/tile-formats/src/mlt-mesh.ts";
import { hpxPath, hpxLatMode, hpxEllipsoid } from "../../../packages/ortho-core/src/healpix.ts";
import { setsToRead } from "./plateau-heights.mjs";
import { bridgeGround } from "./lib/bridge-ground.mjs";
import { register } from "node:module";
register("../../../packages/tile-formats/src/node-hook.mjs", import.meta.url);   // @maplibre/mlt の拡張子なしの import を Node で解く（欠片をまとめる時の解読）
const { decodeMLT } = await import("../../../packages/tile-formats/src/mlt.ts");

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

/** 橋梁のセットの葉タイル（tileset の走査・3 回まで）。取れなかった葉が出ると橋が欠けたまま焼ける＝decodeBatch の前に全部取れるか確かめ、取れなければ止める */
async function bridgeLeaves(set) {
	let leaves = null;
	for (let a = 0; a < 3 && !leaves; a++) { try { leaves = await collectLeafTiles(set.base + "tileset.json"); } catch (e) { console.warn(`  ${set.name}：tileset 取れず（${a + 1} 回目）`, e?.message ?? e); await new Promise(r => setTimeout(r, 2000 * (a + 1))); } }
	if (!leaves) throw new Error(`${set.name}：tileset が取れない`);
	return leaves;
}

async function main() {
	const OUT = arg("out"), SRC = String(arg("src", "https://api.ortho-earth.com/bucket/GIS/plateau/")).replace(/\/?$/, "/"), ONLY = arg("only", "新宿区"), ORDER = +arg("order", 13), EXTENT = +arg("extent", 16384), JOBS = +arg("jobs", 6), COMPARE = !!arg("compare"), ALL = !!arg("all"), LAYER = String(arg("layer", "buildings3d"));
	const BRIDGES_ONLY = !!arg("bridges-only"), BRIDGES = !!arg("bridges") || BRIDGES_ONLY, BLAYER = String(arg("bridge-layer", "bridges3d")), BRIDGES_PLQ = !!arg("bridges-plq");
	const isBridge = s => !!s.noMask && /brid/.test(s.base), layerOf = s => isBridge(s) ? BLAYER : LAYER;
	const FALLBACK = arg("fallback-src") ? String(arg("fallback-src")).replace(/\/?$/, "/") : null;
	const REPL = arg("replaces", "buildings") === true ? [] : String(arg("replaces", "buildings")).split(",").filter(Boolean);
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
	const catalog = JSON.parse(fs.readFileSync(path.join(APP, "public/plateau-sets.json"), "utf8"));
	const sets = ALL ? [...(BRIDGES_ONLY ? [] : setsToRead(catalog)), ...(BRIDGES ? catalog.filter(isBridge) : [])]
		: catalog.filter(s => (BRIDGES ? isBridge(s) : !s.noMask && /-bldg-/.test(s.base)) && (s.name.includes(ONLY) || s.base.includes(ONLY)));
	if (!ALL && sets.length !== 1) { console.error(`--only=${ONLY} に合う建物のセットが ${sets.length} 個（1 個に絞って下さい）：${sets.map(s => s.name).join("・")}`); process.exit(2); }
	const PARTS = path.join(OUT, "parts"), doneF = path.join(PARTS, "done.txt");
	if (ALL) fs.mkdirSync(PARTS, { recursive: true }); else { fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true }); }
	const done = new Set(ALL && fs.existsSync(doneF) ? fs.readFileSync(doneF, "utf8").split("\n").filter(Boolean) : []);
	const tot = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 }, missing = ALL && fs.existsSync(path.join(PARTS, "missing.txt")) ? fs.readFileSync(path.join(PARTS, "missing.txt"), "utf8").split("\n").filter(Boolean) : [];
	const cmp = { batches: 0, b3dmTiles: 0, b3dm: 0, b3dmGz: 0, b3dmMissing: 0, plq: 0, plqGz: 0, glb: 0, glbGz: 0, glbDraco: 0, glbDracoGz: 0, srcTris: 0 };
	const t0 = Date.now(); let k = 0, tiles = new Map();
	// 橋梁（配信の 3D Tiles を直に・橋ごとの接地・区境の重複は 1 つ）：焼いた gml_id は parts/bridge-seen.txt に残す＝止めて続きからでも重複を外せる
	const seenF = path.join(PARTS, "bridge-seen.txt"), fg = { skip: new Set(ALL && fs.existsSync(seenF) ? fs.readFileSync(seenF, "utf8").split("\n").filter(Boolean) : []), seen: new Set(), skipped: 0 };
	if (BRIDGES && !BRIDGES_PLQ) {
		setLoaderOptions({ modules: { draco3d } });
		const ex = path.join(APP, "public/plateau-exclude.json");
		setDecodeEnv({ ell: false, tileConcurrency: 8, bridgeDedupe: fg, bridgeGround, exclude: fs.existsSync(ex) ? JSON.parse(fs.readFileSync(ex, "utf8")) : null });
	}
	for (const set of sets) {
		k++;
		if (BRIDGES && !BRIDGES_PLQ && isBridge(set)) {   // 橋梁＝配信の 3D Tiles から
			if (done.has(set.base)) continue;
			const st = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 }, sk0 = fg.skipped;
			const leaves = await bridgeLeaves(set);
			for (let i = 0; i < leaves.length; i += 32) {
				const mesh = await decodeBatch(set.base, leaves.slice(i, i + 32), null, null, null, true, null, null);
				for (const g of fg.seen) fg.skip.add(g);
				if (ALL && fg.seen.size) fs.appendFileSync(seenF, [...fg.seen].map(g => g + "\n").join(""));
				fg.seen.clear();
				if (!mesh) continue;
				const m = unpackPLQ(packPLQ(mesh)); if (!m) continue;
				const { stats } = meshToHpxTiles(meshLonLatH(m), ORDER, EXTENT, Z_UNIT_M, tiles);
				for (const s in st) st[s] += stats[s];
			}
			for (const s in tot) tot[s] += st[s];
			if (ALL) {
				for (const [npix, meshes] of tiles) { const d = path.join(PARTS, String(npix)); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${k}.mlt`), encodeMltMeshLayer(layerOf(set), EXTENT, meshes)); }
				tiles = new Map();
				fs.appendFileSync(doneF, set.base + "\n");
			}
			console.log(`  [${k}/${sets.length}] ${set.name}：葉 ${leaves.length} 枚・${st.buildings} 棟・三角形 ${st.tris}・区境の重複で外した三角形 ${fg.skipped - sk0}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
			continue;
		}
		const retry = FALLBACK && missing.includes(set.name);   // 前の回に焼きが無かった物は --fallback-src でもう一度探す
		if (done.has(set.base) && !retry) continue;
		let dir = SRC + bakeDir(set.base, DECODE_VER, false), mf = await get(dir + "manifest.json");
		if (!mf && FALLBACK) { dir = FALLBACK + bakeDir(set.base, DECODE_VER, false); mf = await get(dir + "manifest.json"); }
		if (!mf && retry) { console.log(`  [${k}/${sets.length}] ${set.name}：まだ焼きが無い`); continue; }
		if (retry) { missing.splice(missing.indexOf(set.name), 1); fs.writeFileSync(path.join(PARTS, "missing.txt"), missing.map(s => s + "\n").join("")); }
		if (!mf) { missing.push(set.name); console.log(`  [${k}/${sets.length}] ${set.name}：焼きが無い`); if (ALL) { fs.appendFileSync(doneF, set.base + "\n"); fs.appendFileSync(path.join(PARTS, "missing.txt"), set.name + "\n"); } continue; }
		const man = JSON.parse(new TextDecoder().decode(mf));
		const hit = b => !BOX || !b.bbox || (b.bbox[0] <= BOX[2] && b.bbox[2] >= BOX[0] && b.bbox[1] <= BOX[3] && b.bbox[3] >= BOX[1]);
		const batches = man.batches.filter(hit); cmp.batches += batches.length;
		if (!ALL) console.log(`[plateau-equaltiles] ${set.name}：${batches.length}/${man.batches.length} バッチ ← ${dir} → ${OUT}（Norder ${ORDER}・extent ${EXTENT}・z ${Z_UNIT_M} m）`);
		const st = { buildings: 0, tris: 0, verts: 0, dropped: 0, offFace: 0, flipped: 0 };
		let i = 0;
		await Promise.all(Array.from({ length: JOBS }, async () => {
			while (i < batches.length) {
				const b = batches[i++], u8 = await get(dir + b.f); if (!u8) continue;
				const m = unpackPLQ(u8); if (!m) continue;
				const g = meshLonLatH(m), { stats } = meshToHpxTiles(g, ORDER, EXTENT, Z_UNIT_M, tiles);
				for (const s in st) st[s] += stats[s];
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
		for (const s in tot) tot[s] += st[s];
		if (ALL) {   // 市区町村ぶんの欠片を書いて忘れる（記憶を持ち越さない）
			for (const [npix, meshes] of tiles) { const d = path.join(PARTS, String(npix)); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, `${k}.mlt`), encodeMltMeshLayer(layerOf(set), EXTENT, meshes)); }
			tiles = new Map();
			fs.appendFileSync(doneF, set.base + "\n");
			console.log(`  [${k}/${sets.length}] ${set.name}（LOD${set.lod ?? /-lod(\d)/.exec(set.base)?.[1] ?? "?"}）：${batches.length} バッチ・${st.buildings} 棟・三角形 ${st.tris}（巻きを直した ${st.flipped}）・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
		}
	}
	// タイルを書く（--all は欠片をまとめる）
	const list = []; let bytes = 0, gz = 0;
	const put = (npix, u8) => { const rel = hpxPath(ORDER, npix, "mlt"), f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, u8); list.push(rel); bytes += u8.length; gz += gzLen(u8); };
	if (ALL) {
		fs.rmSync(path.join(OUT, `Norder${ORDER}`), { recursive: true, force: true });
		let merged = 0;
		for (const n of fs.readdirSync(PARTS)) {
			if (!/^\d+$/.test(n)) continue;
			const fs_ = fs.readdirSync(path.join(PARTS, n)).filter(f => f.endsWith(".mlt")).sort();
			if (fs_.length === 1) { put(+n, new Uint8Array(fs.readFileSync(path.join(PARTS, n, fs_[0])))); continue; }
			const byLayer = new Map();   // 層ごと（建物・橋梁）に集めて、層を並べた 1 枚に（MLT の層は長さ付き＝つなげば 1 枚）
			for (const f of fs_) for (const [ln, L] of Object.entries(decodeMLT(new Uint8Array(fs.readFileSync(path.join(PARTS, n, f)))))) {
				if (!L?.features) continue; if (!byLayer.has(ln)) byLayer.set(ln, []);
				for (const ft of L.features) byLayer.get(ln).push({ xy: ft.geom.coords, z: ft.geom.mesh.z, tris: ft.geom.mesh.tris });
			}
			const enc = [...byLayer].sort(([a], [b]) => a < b ? -1 : 1).map(([ln, ms]) => encodeMltMeshLayer(ln, EXTENT, ms)), u8 = new Uint8Array(enc.reduce((s, e) => s + e.length, 0));
			enc.reduce((o, e) => (u8.set(e, o), o + e.length), 0);
			put(+n, u8); merged++;
		}
		console.log(`  市区町村の境でまとめたタイル ${merged} 枚`);
	} else for (const [npix, meshes] of tiles) put(npix, encodeMltMeshLayer(layerOf(sets[0]), EXTENT, meshes));
	const source = ALL ? `PLATEAU ${BRIDGES_ONLY ? "橋梁" : `建物${BRIDGES ? "・橋梁" : ""}`} ${sets.length - missing.length} セット${BRIDGES && !BRIDGES_PLQ ? "（橋梁は橋ごとに接地・区境の重複は 1 つ）" : ""}` : `PLATEAU ${sets[0].name}（${sets[0].base}）`;
	fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source, attribution: "3D都市モデル（Project PLATEAU）国土交通省（CC BY 4.0）", format: "mlt", layers: ALL ? [...(BRIDGES_ONLY ? [] : [LAYER]), ...(BRIDGES ? [BLAYER] : [])] : [layerOf(sets[0])], ...(REPL.length ? { replaces: REPL } : {}), minOrder: ORDER, maxOrder: ORDER, extent: EXTENT, zUnit: Z_UNIT_M, tiles: list, bytes }) + "\n");
	const MB = n => (n / 1e6).toFixed(2) + " MB";
	console.log(`済み（${((Date.now() - t0) / 1000).toFixed(0)} 秒）：${tot.buildings} 棟・三角形 ${tot.tris}（巻きを直した ${tot.flipped}）・頂点 ${tot.verts}（つぶれて捨てた三角形 ${tot.dropped}・面をまたいで捨てた棟 ${tot.offFace}）${ALL ? `（今回焼いた分。続きからの時は前の回の分を含まない）` : ""}`);
	if (missing.length) console.log(`  焼きが無い市区町村 ${missing.length}：${missing.join("・")}`);
	console.log(`  MLT（EqualTiles）：${list.length} 枚・${MB(bytes)}・gzip ${MB(gz)}`);
	if (COMPARE) {
		Object.assign(cmp, { mltTiles: list.length, mlt: bytes, mltGz: gz, ...tot, set: sets.map(s => s.name).join("・"), order: ORDER, extent: EXTENT });
		fs.writeFileSync(path.join(OUT, "compare.json"), JSON.stringify(cmp, null, 1) + "\n");
		console.log(`  3D Tiles（配布の b3dm ${cmp.b3dmTiles} 枚${cmp.b3dmMissing ? `・取れず ${cmp.b3dmMissing}` : ""}）：${MB(cmp.b3dm)}・gzip ${MB(cmp.b3dmGz)}`);
		console.log(`  glTF（GLB・位置と添字だけ）：${MB(cmp.glb)}・gzip ${MB(cmp.glbGz)}`);
		console.log(`  glTF＋Draco（位置 16 ビット）：${MB(cmp.glbDraco)}・gzip ${MB(cmp.glbDracoGz)}`);
		console.log(`  PLQ（今の R2 の焼き）：${MB(cmp.plq)}・gzip ${MB(cmp.plqGz)}`);
	}
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) await main();
