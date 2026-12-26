#!/usr/bin/env node
// 木の束（bake-osm-trees.mjs → pack --mlt・層 trees・N12）を、建物の束の局所の差し替え（buildings-patch）に層 trees として混ぜる
//   （Kenji 2026-12-25「最終的には、建物の束に混ぜましょう。オプションで出す出さないを決めましょう」→ 仕様「正しいです」）。
//   面の束（4.8 GB）は焼き直さない：木のある升だけ「今の升（前の差し替えにあればそれ・無ければ本体）＋層 trees」を差し替えの束に入れる。
//   MLT のタイルは層を並べただけ＝バイト列をつなぐ（patch-mlt-layer.mjs と同じ）。目録の layers・replaces に trees を足す。
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/tokyo-trees/add-trees-patch.mjs --live=<本体の面の束 face1.pmtiles> --prev=<今の差し替えの束の置き場> --trees=<木の束の置き場> --out=<置き場> [--face=1]
//   --prev に木を混ぜた後の差し替えを渡してもよい（前の木は外して新しい木に替える＝木の束を焼き直した時）。
//   --keep=1：--prev の木は残し、--trees の木がある升だけ足す（別の街を足す時・その升に前の木があればそこだけ替える）。--live は升を {ix}-{iy}.mlt で取り出した置き場でもよい
//   出力：<out>/face{f}.pmtiles（前の差し替えの升＋木のある升）＋ <out>/index.json。他の面の束は前の差し替えから写す
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { openPMTiles } from "../lib/pm-read.mjs";
import { createFaceWriter, openPm } from "../lib/pm-face-writer.mjs";
import { tileIdToZxy, zxyToTileId } from "../../../geopbf/src/convert/pmtiles.ts";
import { nestOf, cellOf, hpxLatMode, hpxEllipsoid, hpxLatMismatch } from "../../src/healpix.ts";
register("../../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../../tile-formats/src/mlt.ts");

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const LIVE = opt("live"), PREV = opt("prev"), TREES = opt("trees"), OUT = opt("out"), FACE = +(opt("face") ?? 1), KEEP = opt("keep") === "1", LAYER = "trees";
if (!LIVE || !PREV || !TREES || !OUT) { console.error("--live= --prev= --trees= --out= が要ります"); process.exit(2); }
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);
const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
// MLT のタイルを層の塊に分ける（swap-merged-mesh-layer.mjs と同じ）→ 層 trees の塊だけ外す
function blocks(buf) { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }, tag = varint(buf, q); let name = null; if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); } out.push({ name, bytes: buf.subarray(st, en) }); p.i = en; } return out; }
const cat = parts => { const u8 = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); parts.reduce((o, p) => (u8.set(p, o), o + p.length), 0); return u8; };

const prevIdx = JSON.parse(fs.readFileSync(path.join(PREV, "index.json"), "utf8")), treeIdx = JSON.parse(fs.readFileSync(path.join(TREES, "index.json"), "utf8"));
for (const j of [prevIdx, treeIdx]) { const m = hpxLatMismatch(j.lat, j.ellipsoid); if (m) { console.error(`${m}（HPX_AUTHALIC=1 を付ける・外すで合わせる）`); process.exit(1); } }
const order = prevIdx.cover.order;
if (treeIdx.minOrder !== order || treeIdx.maxOrder !== order) { console.error(`木の束の段 ${treeIdx.minOrder}〜${treeIdx.maxOrder} が差し替えの段 ${order} と違う`); process.exit(1); }
const DIR = fs.statSync(LIVE).isDirectory(), liveMeta = DIR ? {} : openPm(LIVE).metadata;
if (!DIR && liveMeta.healpix?.face !== FACE) { console.error(`${LIVE} は面 ${liveMeta.healpix?.face}（--face=${FACE}）`); process.exit(1); }
const live = DIR ? { get: async (z, x, y) => { const f = path.join(LIVE, `${x}-${y}.mlt`); if (!fs.existsSync(f)) throw new Error(`本体の升 ${x}-${y} が ${LIVE} に無い`); return { data: fs.readFileSync(f) }; } } : await openPMTiles(LIVE);

// 前の差し替え（この面）：tileId → bytes（null＝cover の中で中身なし＝本体の建物を消す升）
const prevTiles = new Map(), pf = prevIdx.faces.find(f => f.face === FACE);
if (pf) { const p = await openPMTiles(path.join(PREV, pf.file)); for (const id of await p.list()) { const [z, x, y] = tileIdToZxy(id); prevTiles.set(id, (await p.get(z, x, y)).data); } p.close(); }
for (const n of prevIdx.cover.cells) { const c = cellOf(order, n); if (c.face !== FACE) continue; const id = zxyToTileId(order, c.ix, c.iy); if (!prevTiles.has(id)) prevTiles.set(id, null); }
// 前の差し替えに木が混ざっていれば外す（混ぜ直し＝今の束をそのまま --prev にできる・木の無くなった升も古い木が残らない）
const tf = treeIdx.faces.find(f => f.face === FACE);
if (!tf) { console.error(`木の束に面 ${FACE} が無い`); process.exit(1); }
const tp = await openPMTiles(path.join(TREES, tf.file)), treeIds = new Set(await tp.list()), countTrees = L => (L?.features ?? []).reduce((s, f) => s + (f.geom?.coords?.length ?? 0) / 2, 0);
let nStrip = 0, nGone = 0;
for (const [id, b] of prevTiles) {
	if (!b || (KEEP && !treeIds.has(id))) continue; const u = new Uint8Array(b), bl = blocks(u);
	if (!bl.some(x => x.name === LAYER)) continue;
	const kept = bl.filter(x => x.name !== LAYER).map(x => x.bytes), nb = cat(kept);
	if (Object.keys(decodeMLT(nb)).length + 1 !== Object.keys(decodeMLT(u)).length) { const [z, x, y] = tileIdToZxy(id); console.error(`升 ${z}/${x}/${y} の層 trees を外せない`); process.exit(1); }
	nGone += countTrees(decodeMLT(u)[LAYER]); prevTiles.set(id, kept.length ? nb : null); nStrip++;
}
console.error(`前の差し替え：升 ${prevTiles.size}（前の木を外した升 ${nStrip}）・${sec()} 秒`);

// 木のある升：今の升（前の差し替え→本体）から層 trees を外し、木の層を後ろにつなぐ
const all = new Map(prevTiles);
let nPrev = 0, nLive = 0, nNew = 0, nTrees = 0;
for (const id of treeIds) {
	const [z, x, y] = tileIdToZxy(id); if (z !== order) continue;
	const tb = new Uint8Array((await tp.get(z, x, y)).data), TL = decodeMLT(tb)[LAYER];
	if (!TL?.features?.length || Object.keys(decodeMLT(tb)).length !== 1) { console.error(`木のタイル ${z}/${x}/${y} が層 trees だけでない`); process.exit(1); }
	nTrees += countTrees(TL);
	let base = null;
	if (prevTiles.has(id)) { base = prevTiles.get(id); nPrev++; } else { const t = await live.get(z, x, y); base = t ? new Uint8Array(t.data) : null; base ? nLive++ : nNew++; }
	if (base && decodeMLT(base)[LAYER]) { console.error(`升 ${z}/${x}/${y} の本体に層 trees がある`); process.exit(1); }
	all.set(id, base ? cat([base, tb]) : tb);
}
tp.close(); live.close?.();
console.error(`木のある升 ${nPrev + nLive + nNew}（前の差し替えの上 ${nPrev}・本体の上 ${nLive}・建物の無い升 ${nNew}）・木 ${nTrees} 本・${sec()} 秒`);

// 面の束
const layers = [...new Set([...(prevIdx.layers ?? (liveMeta.vector_layers ?? []).map(l => l.id)), LAYER])], extent = prevIdx.extent ?? liveMeta.healpix?.extent ?? 4096;
fs.mkdirSync(OUT, { recursive: true });
const keys = [...all.keys()].sort((a, b) => a - b), file = `face${FACE}.pmtiles`;
const w = createFaceWriter(path.join(OUT, file), { face: FACE, idx: { format: "mlt", layers, extent }, name: "EqualTiles buildings patch", attribution: liveMeta.attribution ?? "" });
for (const id of keys) { const b = all.get(id); if (b) { const [z, x, y] = tileIdToZxy(id); await w.add(z, x, y, b); } }
const R = await w.finish();
{ const p = openPm(path.join(OUT, file)); for (const id of keys) { const [z, x, y] = tileIdToZxy(id), g = p.getTile(z, x, y), b = all.get(id); if (!!g !== !!b || (b && Buffer.compare(g, b) !== 0)) throw new Error(`読み戻しが違う：${z}/${x}/${y}`); } p.close(); }

// 目録：他の面は前の差し替えから写す・出典に木の元を足す
const faces = [];
for (const f of prevIdx.faces) if (f.face !== FACE) { if (path.resolve(PREV) !== path.resolve(OUT)) fs.copyFileSync(path.join(PREV, f.file), path.join(OUT, f.file)); faces.push(f); }
faces.push({ face: FACE, file, tiles: R.tiles, bytes: R.bytes }); faces.sort((a, b) => a.face - b.face);
const cells = [...prevIdx.cover.cells.filter(n => cellOf(order, n).face !== FACE), ...keys.map(id => { const [z, x, y] = tileIdToZxy(id); return nestOf(z, FACE, x, y); })].sort((a, b) => a - b);
const addAttr = (a, b) => !b ? a : !a ? b : a.includes(b) ? a : `${a} · ${b}`;
const idx = { ...prevIdx, made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), attribution: addAttr(prevIdx.attribution, treeIdx.attribution), layers, replaces: [...new Set([...(prevIdx.replaces ?? layers), LAYER])],
	cover: { order, cells }, faces, tiles: faces.reduce((s, f) => s + f.tiles, 0), bytes: faces.reduce((s, f) => s + f.bytes, 0), trees: { source: KEEP ? addAttr(prevIdx.trees?.source, treeIdx.source) : treeIdx.source, made: treeIdx.made, count: nTrees + (KEEP ? (prevIdx.trees?.count ?? 0) - nGone : 0) } };
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(idx) + "\n");
console.error(`済み：升 ${cells.length}（中身 ${idx.tiles}）・${(idx.bytes / 1e6).toFixed(2)} MB・層 ${layers.join(",")}・${sec()} 秒`);
