#!/usr/bin/env node
// 建物を何棟か、組み直した 3D（glb-equaltiles.mjs の出力）に入れ替えて、差し替えの束（buildings-patch）の面を作る（2026-12-23・国会議事堂の周り）
//   面の束を焼き直さず、触る升だけを「今の升 − 入れ替える棟 ＋ 新しい棟」に組み直す。ほかの棟は形も順も同じ。立体の棟を入れ替える升の、ほかの立体の層（橋など）は並びと書き方だけ変え（木や足形だけの時はバイト列のまま）、立体でない層はバイト列のまま。
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/patch-meshes.mjs --live=<R2 と同じ面の束> --prev=<今の差し替えの束> --face=<f> --out=<置き場>
//        --add=<glb-equaltiles の出力>[:<外す棟.json>],…  [--put=<升の置き場>] [--swap=<層>:<置き場>]… [--notes=] [--attribution=]
//     --live は面の束（face{f}.pmtiles）か、升を {ix}-{iy}.mlt で取り出した置き場
//     --put は丸ごと置き換える升（{ix}-{iy}.mlt・0 B＝建物の無い升）。そのバイト列を「今の升」とみなし、その上に --add を当てる。--add が触らなければバイト列のまま入る
//     --swap は層 1 つ（木など）を丸ごと替える。置き場の {ix}-{iy}.mlt＝その層だけの MLT（0 B＝層を外す）。ほかの層には触らない
//     外す棟.json＝[["ix-iy", 層, 地物の番号], …]。無ければ、新しいメッシュの真上に代表点がある棟を外す
//   出力：<out>/face{f}.pmtiles と index.json（prev のほかの面の束は写さない＝置き場にある物をそのまま使う）
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { register } from "node:module";
import { openPMTiles } from "./lib/pm-read.mjs";
import { createFaceWriter, openPm } from "./lib/pm-face-writer.mjs";
import { createPart, openPart, HEAD_NONE, HEAD_CONV } from "./lib/face-part.mjs";
import { outerRing, mvtPolygons } from "./lib/mlt-poly.mjs";
import { repPoint, footIndex } from "./drop-covered-buildings.mjs";
import { tileIdToZxy, zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { encodeTile } from "../../geopbf/src/convert/mvt.ts";
import { nestOf, cellOf, hpxLatMode, hpxEllipsoid, hpxLatMismatch } from "../src/healpix.ts";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts"), { tidyMeshes, stripOrder } = await import("../../tile-formats/src/mesh-tidy.ts");
/** 書き直す層は、形を変えずに整えて書く（重なる頂点・三角形を無くし、縮みやすい並びにする） */
const same = {}, meshLayer = (extent, ms, name) => { const t = tidyMeshes(ms, ms.map(m => m.g)); if (t.meshes.length < ms.length) { same[name] = ms.length - t.meshes.length; console.log(`升 ${name}：位置も形もまったく同じ棟 ${same[name]} 棟を 1 つにした`); } return encodeMltMeshLayer(MESH, extent, t.meshes, t.ground, { deltaIndex: true, source: sourcesOf(t.from.map(i => ms[i].s)) }); };
/** 棟ごとの出どころの列。書いてある棟が 1 つも無ければ列を足さない。混じれば、無い棟は unknown と明記する */
const sourcesOf = s => s.some(Boolean) ? s.map(v => v || "unknown") : null;

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const LIVE = opt("live"), PREV = opt("prev"), FACE = +opt("face"), PUT = opt("put"), OUT = opt("out"), ADD = (opt("add") ?? "").split(",").filter(Boolean).map(a => a.split(":"));
const MLT = opt("mlt") ?? path.join(os.homedir(), ".cargo/bin/mlt"), FLAT = "buildings", MESH = "buildings3d";
if (!LIVE || !PREV || !Number.isFinite(FACE) || !OUT || !ADD.length) { console.error("--live= --prev= --face= --add= --out= が要ります"); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });
const prevIdx = JSON.parse(fs.readFileSync(path.join(PREV, "index.json"), "utf8")), P = prevIdx.minOrder;
{ const m = hpxLatMismatch(prevIdx.lat, prevIdx.ellipsoid); if (m) { console.error(m); process.exit(1); } }

const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
/** 升 → 層ごとのバイト列（そのまま連結し直せる） */
function blocks(buf) { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }, tag = varint(buf, q); let name = null; if (tag === 1 || tag === 2) { const l = varint(buf, q); name = Buffer.from(buf.buffer, buf.byteOffset + q.i, l).toString("utf8"); } out.push({ name, bytes: buf.subarray(st, en) }); p.i = en; } return out; }
const meshesOf = L => (L?.features ?? []).filter(f => f.geom.mesh).map(f => ({ xy: f.geom.coords, z: f.geom.mesh.z, tris: f.geom.mesh.tris, g: f.props?.ground ?? 0, s: f.props?.source }));

/** 棟を触らない立体の層（橋など）：数も形もそのまま、並びと書き方だけ変える。ground と source 以外の属性がある層はバイト列のまま */
const relayer = (b, L) => !L?.features.length || L.features.some(f => !f.geom.mesh || !Number.isFinite(f.props?.ground) || Object.keys(f.props).some(k => k !== "ground" && k !== "source")) ? b.bytes : encodeMltMeshLayer(b.name, L.extent, L.features.map(f => stripOrder({ xy: f.geom.coords, z: f.geom.mesh.z, tris: f.geom.mesh.tris })), L.features.map(f => f.props.ground), { deltaIndex: true, source: sourcesOf(L.features.map(f => f.props.source)) });
const prevFace = prevIdx.faces.find(f => f.face === FACE), prevPm = prevFace ? await openPMTiles(path.join(PREV, prevFace.file)) : null;
const prevCells = new Set(prevIdx.cover.cells), dirLive = fs.statSync(LIVE).isDirectory(), livePm = dirLive ? null : await openPMTiles(LIVE);
/** 今 地図に出ている升（前の差し替えがあればそちら） */
const swaps = new Map(), swapIn = n => [...(swaps.get(n)?.values() ?? [])].filter(b => b.length);   // 升 → 層 → その層だけの MLT
for (const a of process.argv.filter(a => a.startsWith("--swap="))) { const [layer, dir] = a.slice(7).split(/:(.*)/s); for (const f of fs.readdirSync(dir)) { const m = /^(\d+)-(\d+)\.mlt$/.exec(f), n = m && nestOf(P, FACE, +m[1], +m[2]); if (m) (swaps.get(n) ?? swaps.set(n, new Map()).get(n)).set(layer, fs.readFileSync(path.join(dir, f))); } }
const addLayer = l => [...new Set([...l, ...[...swaps.values()].flatMap(m => [...m].filter(([, b]) => b.length).map(([k]) => k))])], LAYERS = addLayer(prevIdx.layers);
const puts = new Map(); if (PUT) for (const f of fs.readdirSync(PUT)) { const m = /^(\d+)-(\d+)\.mlt$/.exec(f); if (m) puts.set(nestOf(P, FACE, +m[1], +m[2]), fs.readFileSync(path.join(PUT, f))); }
async function current(n) {
	if (puts.has(n)) return puts.get(n).length ? puts.get(n) : null;
	const c = cellOf(P, n); if (prevCells.has(n)) return (await prevPm.get(P, c.ix, c.iy))?.data ?? null;
	if (dirLive) { const b = fs.readFileSync(path.join(LIVE, `${c.ix}-${c.iy}.mlt`)); return b.length ? b : null; }   // 無ければ止まる＝取り出し忘れ・0 B＝本体にタイルが無い升
	return (await livePm.get(P, c.ix, c.iy))?.data ?? null;
}

// 新しい棟：升 → メッシュ・外す棟
const add = new Map(), drop = new Map(), over = [], get = (m, k, v) => m.get(k) ?? (m.set(k, v), v);
let EXT = 0;
for (const [dir, list] of ADD) {
	const j = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")), m = hpxLatMismatch(j.lat, j.ellipsoid);
	if (m || j.maxOrder !== P || (EXT && EXT !== j.extent)) { console.error(`${dir}：段・extent・緯度の版が合わない ${m ?? ""}`); process.exit(1); } EXT = j.extent;
	for (const rel of j.tiles) {
		const n = +rel.match(/Npix(\d+)/)[1], c = cellOf(P, n); if (c.face !== FACE) throw new Error(`${rel} は面 ${c.face}`);
		const ms = meshesOf(decodeMLT(new Uint8Array(fs.readFileSync(path.join(dir, rel))))[MESH]); get(add, n, []).push(...ms);
		if (!list) for (const q of ms) over.push({ c, q });
	}
	if (list) for (const [t, layer, i] of JSON.parse(fs.readFileSync(list, "utf8"))) { const [x, y] = t.split("-").map(Number); get(drop, nestOf(P, FACE, x, y), new Set()).add(`${layer}|${i}`); }
}
for (const { c } of over) for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (!dirLive || fs.existsSync(path.join(LIVE, `${c.ix + dx}-${c.iy + dy}.mlt`))) get(drop, nestOf(P, FACE, c.ix + dx, c.iy + dy), new Set());   // 足元が隣の升へはみ出す分も見る

const idOf = n => { const c = cellOf(P, n); return zxyToTileId(P, c.ix, c.iy); }, cells = [...new Set([...add.keys(), ...drop.keys(), ...swaps.keys()])].sort((a, b) => idOf(a) - idOf(b)), part = createPart(path.join(OUT, "part"), { face: FACE, order: P }), tail = new Map(), touched = [];
for (const n of cells) {
	const c = cellOf(P, n), raw = await current(n); if (!raw) { const bs = [...(add.has(n) ? [meshLayer(EXT, add.get(n), `${c.ix}-${c.iy}`)] : []), ...swapIn(n)]; if (bs.length) { part.put(n, HEAD_NONE, bs); touched.push(n); } continue; }
	const buf = new Uint8Array(raw), tile = decodeMLT(buf), off = new Set(drop.get(n) ?? []), listed = off.size;
	const tr = []; for (const { c: o, q } of over) { const dx = (o.ix - c.ix) * EXT, dy = (o.iy - c.iy) * EXT; if (Math.max(Math.abs(o.ix - c.ix), Math.abs(o.iy - c.iy)) > 1) continue; for (const v of q.tris) tr.push(q.xy[2 * v] + dx, q.xy[2 * v + 1] + dy); }
	if (tr.length) {
		const hit = footIndex(Float64Array.from(tr), -EXT, 2 * EXT), k = (tile[FLAT]?.extent ?? EXT) / EXT;
		tile[FLAT]?.features.forEach((f, i) => { const r = f.type === "Polygon" ? outerRing(f) : []; if (r.length < 3) return; const [x, y] = repPoint(r); if (hit(x / k, y / k)) off.add(`${FLAT}|${i}`); });
		tile[MESH]?.features.forEach((f, i) => { const a = f.geom.coords; let x = 0, y = 0; for (let j = 0; j < a.length; j += 2) { x += a[j]; y += a[j + 1]; } if (hit(2 * x / a.length, 2 * y / a.length)) off.add(`${MESH}|${i}`); });
	}
	if (!off.size && !add.has(n) && !swaps.has(n)) continue;
	const nf = [...off].filter(k => k.startsWith(FLAT + "|")).length, nm = off.size - nf, fresh = add.get(n) ?? [], bl = blocks(buf);
	const rest = bl.filter(b => b.name !== FLAT && b.name !== MESH && !swaps.get(n)?.has(b.name)).map(b => nm || fresh.length ? relayer(b, tile[b.name]) : b.bytes), ms = [...meshesOf(tile[MESH]).filter((_, i) => !off.has(`${MESH}|${i}`)), ...fresh];
	const old = bl.find(b => b.name === MESH)?.bytes; if (!nm && !fresh.length) { if (old) rest.push(old); } else if (ms.length) rest.push(meshLayer(tile[MESH]?.extent ?? EXT, ms, `${c.ix}-${c.iy}`));
	rest.push(...swapIn(n));
	const flat = bl.find(b => b.name === FLAT)?.bytes;
	if (nf) {
		const feats = tile[FLAT].features.filter((_, i) => !off.has(`${FLAT}|${i}`)).map(f => ({ id: f.id, type: 3, tags: Object.entries(f.props).filter(([, v]) => v !== null && v !== undefined), geometry: mvtPolygons(f) }));
		if (feats.length) { await part.mvt(n, Buffer.from(encodeTile({ name: FLAT, extent: tile[FLAT].extent, features: feats })), tile[FLAT].extent, FLAT); tail.set(n, rest); } else part.put(n, HEAD_NONE, rest);
	} else part.put(n, HEAD_NONE, flat ? [flat, ...rest] : rest);
	touched.push(n);
	console.log(`升 ${c.ix}-${c.iy}：足形 ${tile[FLAT]?.features.length ?? 0} → −${nf}・立体 ${tile[MESH]?.features.length ?? 0} → −${nm} ＋${fresh.length}（一覧 ${listed}・真上で ${off.size - listed}）・${buf.length} B`);
}
const conv = await part.convert(MLT); for (const [n, rest] of tail) part.put(n, HEAD_CONV, rest); conv?.close();
part.finish({ layers: LAYERS, extent: prevIdx.extent, format: "mlt", lat: hpxLatMode() });

// 前の差し替え ＋ 今の升 → 面の束
const built = openPart(path.join(OUT, "part")), all = new Map();
if (prevPm) for (const id of await prevPm.list()) { const [z, x, y] = tileIdToZxy(id); all.set(id, (await prevPm.get(z, x, y)).data); }
for (const n of touched) { const c = cellOf(P, n); const b = built.build(n, null), id = zxyToTileId(P, c.ix, c.iy); if (b) all.set(id, Buffer.from(b)); else all.delete(id); }
for (const [n, b] of puts) if (!touched.includes(n)) { const c = cellOf(P, n), id = zxyToTileId(P, c.ix, c.iy); if (b.length) all.set(id, b); else all.delete(id); touched.push(n); }
const keys = [...all.keys()].sort((a, b) => a - b), file = `face${FACE}.pmtiles`, attribution = [prevIdx.attribution, opt("attribution")].filter(Boolean).join(" · ");
const w = createFaceWriter(path.join(OUT, file), { face: FACE, idx: { format: "mlt", layers: LAYERS, extent: prevIdx.extent }, name: "EqualTiles buildings patch", attribution });
for (const id of keys) { const [z, x, y] = tileIdToZxy(id); await w.add(z, x, y, all.get(id)); }
const R = await w.finish(), back = openPm(path.join(OUT, file));
for (const id of keys) { const [z, x, y] = tileIdToZxy(id); if (Buffer.compare(back.getTile(z, x, y), Buffer.from(all.get(id)))) throw new Error(`読み戻しが違う：${z}/${x}/${y}`); }
back.close();
const faces = [...prevIdx.faces.filter(f => f.face !== FACE), { face: FACE, file, tiles: R.tiles, bytes: R.bytes }].sort((a, b) => a.face - b.face);
const idx = { ...prevIdx, layers: LAYERS, ...(prevIdx.replaces ? { replaces: addLayer(prevIdx.replaces) } : {}), made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), attribution: attribution || undefined, notes: [prevIdx.notes, opt("notes")].filter(Boolean).join(" | ") || undefined,
	cover: { order: P, cells: [...new Set([...prevIdx.cover.cells, ...touched])].sort((a, b) => a - b) }, faces, tiles: faces.reduce((s, f) => s + f.tiles, 0), bytes: faces.reduce((s, f) => s + f.bytes, 0) };
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(idx) + "\n"); fs.writeFileSync(path.join(OUT, "same.json"), JSON.stringify(same));   // 1 つにまとめた棟の数（呼んだ側の数の突き合わせ用）
for (const s of [".spool", ".json", ".conv.pmtiles"]) fs.rmSync(path.join(OUT, "part" + s), { force: true });
for (const n of touched) { const c = cellOf(P, n); fs.writeFileSync(path.join(OUT, `${c.ix}-${c.iy}.mlt`), all.get(zxyToTileId(P, c.ix, c.iy)) ?? new Uint8Array()); }
console.log(`面 ${FACE}：触った升 ${touched.length}・束 ${R.tiles} 枚・${(R.bytes / 1e6).toFixed(2)} MB`);
