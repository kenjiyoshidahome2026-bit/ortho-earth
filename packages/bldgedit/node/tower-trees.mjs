#!/usr/bin/env node
// 鉄塔と重なる木（--wires=1 で、電線の下の読み違えも）を外す編集を作る。置き場には書かない（公開は publish.mjs の buildPatch → uploadPatch で）。
//   node packages/bldgedit/node/tower-trees.mjs --cells=<升の番号の JSON の列> --out=<置き場> [--live=<建物の束の根>] [--infra=<鉄塔の束>] [--wires=1] [--keep=<外さない木の JSON：[[経度, 緯度], …]・3 m 以内の木を残す>]
//     出力：<out>/edits/<npix>.json（木を消す編集だけ）と <out>/report.json（升ごとの数・外す木の一覧・鉄塔から 15 m 以内に残る木）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
process.env.HPX_AUTHALIC ??= "1";
const { decodeMLT } = await import("./setup.mjs"), { openDir, openStore } = await import("./store.mjs"), { sha256 } = await import("./publish.mjs"), { modelOf } = await import("./cell.mjs");
const { readTowers, treesAtTowers, readSpans, treesAtWires, treeSize, emptyEdits, checkEdits, POWER_LAYER } = await import("../src/index.ts"), { hpxLatMismatch } = await import("../../ortho-core/src/healpix.ts");

/** 升 1 つ分。infra＝鉄塔の束（openDir）・index＝その目録。隣の 8 升の鉄塔も見る */
export async function towerTrees({ store, infra, index, npix, open = new Map(), wires = false, keep = [] }) {
	const order = store.patchIndex?.minOrder ?? (await store.refresh()).minOrder; if (index.maxOrder !== order) throw new Error(`鉄塔の束の段が違う（${index.maxOrder}・建物は ${order}）`);
	const cur = await store.tile(order, npix), m = modelOf(cur.bytes, order, npix), fr = m.frame, N = 2 ** order, towers = [], spans = [], none = { npix, trees: m.trees.length, towers: 0, hits: [], wires: [], near: [], edits: null }; if (!m.trees.length) return none;
	const file = index.faces.find(f => f.face === fr.face)?.file; if (!file) return none;
	if (!open.has(file)) open.set(file, await infra.pmtiles(file, index.made)); const pm = open.get(file);
	for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const x = fr.ix + dx, y = fr.iy + dy; if (x < 0 || y < 0 || x >= N || y >= N) continue; const b = (await pm.get(order, x, y))?.data, L = b && decodeMLT(new Uint8Array(b), new Set([POWER_LAYER]))[POWER_LAYER]; if (L) { towers.push(...readTowers(L.features, L.extent, fr, dx, dy)); if (wires) spans.push(...readSpans(L.features, L.extent, fr, dx, dy)); } }
	const at = new Map(m.trees.map(t => [t.id, t])), show = (t, w, dist) => { const [lon, lat] = fr.toLonLat(t.e, t.n); return { lon: +lon.toFixed(6), lat: +lat.toFixed(6), kind: t.kind, h: t.h, r: +treeSize(t).r.toFixed(1), dist: +dist.toFixed(1), tower: { h: w.h, t: w.t } }; };
	const saved = new Set(keep.flatMap(([lon, lat]) => { const [e, n] = fr.fromLonLat(lon, lat); return m.trees.filter(t => Math.hypot(t.e - e, t.n - n) < 3).map(t => t.id); }));
	const hits = treesAtTowers(m.trees, towers).filter(h => !saved.has(h.id)), gone = new Set(hits.map(h => h.id)), under = [...treesAtWires(m.trees, spans)].filter(([id]) => !gone.has(id) && !saved.has(id)), near = []; for (const [id] of under) gone.add(id);
	 for (const t of m.trees) if (!gone.has(t.id)) for (const w of towers) { const d = Math.hypot(t.e - w.e, t.n - w.n); if (d < 15) { near.push(show(t, w, d)); break; } }
	const edits = gone.size ? checkEdits({ ...emptyEdits(order, npix, sha256(cur.bytes)), trees: Object.fromEntries([...gone].map(id => [id, null])) }) : null;
	return { npix, trees: m.trees.length, towers: towers.filter(w => fr.toTile(w.e, w.n).every(v => v >= 0 && v < 1)).length, hits: hits.map(h => ({ id: h.id, why: h.why, ...show(at.get(h.id), towers[h.tower], h.dist) })), wires: under.map(([id, d]) => { const t = at.get(id), [lon, lat] = fr.toLonLat(t.e, t.n); return { id, lon: +lon.toFixed(6), lat: +lat.toFixed(6), h: t.h, dist: +d.toFixed(1) }; }), near, edits };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d, CELLS = opt("cells"), OUT = opt("out"); if (!CELLS || !OUT) { console.error("--cells= --out= が要ります"); process.exit(2); }
	const ROOT = "https://r2.equaltiles.org/GIS/hpx/jtrial/world/", store = openStore({ read: openDir(opt("live", ROOT)) }), infra = openDir(opt("infra", ROOT + "japan-infra/")), index = await infra.json("index.json"); if (!index) throw new Error("鉄塔の束の目録が無い");
	{ const bad = hpxLatMismatch(index.lat, index.ellipsoid); if (bad) throw new Error(bad); }
	fs.rmSync(path.join(OUT, "edits"), { recursive: true, force: true }); fs.mkdirSync(path.join(OUT, "edits"), { recursive: true });
	const cells = JSON.parse(fs.readFileSync(CELLS, "utf8")), rows = [], open = new Map(), keep = opt("keep") ? JSON.parse(fs.readFileSync(opt("keep"), "utf8")) : []; await store.refresh(); let i = 0;
	await Promise.all(Array.from({ length: 6 }, async () => { while (i < cells.length) { const r = await towerTrees({ store, infra, index, npix: cells[i++], open, wires: opt("wires") === "1", keep }); if (r.edits) fs.writeFileSync(path.join(OUT, "edits", `${r.npix}.json`), JSON.stringify(r.edits)); delete r.edits; rows.push(r); } }));
	rows.sort((a, b) => a.npix - b.npix); const hits = rows.flatMap(r => r.hits), n = f => hits.filter(f).length;
	const sum = { cells: rows.length, trees: rows.reduce((s, r) => s + r.trees, 0), towers: rows.reduce((s, r) => s + r.towers, 0), touched: rows.filter(r => r.hits.length + r.wires.length).length, remove: hits.length, conifer: n(h => h.kind === 0), base: n(h => h.why === "base"), arm: n(h => h.why === "arm"), tall: n(h => h.why === "tall"), wires: rows.reduce((s, r) => s + r.wires.length, 0), near15: rows.reduce((s, r) => s + r.near.length, 0) };
	fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify({ sum, made: store.patchIndex.made, infra: index.made, rows })); console.log(JSON.stringify(sum));
}
