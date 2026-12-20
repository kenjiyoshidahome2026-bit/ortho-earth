#!/usr/bin/env node
// 局所の差し替えの束（2026-12-19 Kenji「局所のリプレイスをうまく行う手法を確立して、試しにいくつか上げてみましょう」）。
//   区画を直すたびに面の束（面 0 は 16 GB）を R2 へ上げ直さない：変わったタイルだけを小さな束（buildings-patch/）に入れ、読む側が
//   目録の replaces（層の名前）と cover（その升の番号）で、本体の建物の束のその升の層を丸ごと差し替える（healpix-vt-src の combineHpxVtSources・地理院の束と同じ仕組み）。
//   cover の中で差し替えの束にタイルが無い升＝本体の建物を消す（直しで升が空になった時）。
//   差し替えの束が大きくなったら、面の束へ畳み込んで（assemble-face の出力をそのまま上げる）、差し替えの束を空にする。
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/patch-bundle.mjs --live=<R2 に今ある面の束（手元の写し）> --new=<直した面の束> --face=<f> --out=<置き場>
//        [--parts=<差分の頭,…>]  … 調べる升を差分（lib/face-part.mjs）に書いてある升だけにする（無ければ全部の升を比べる）
//        [--prev=<今の差し替えの束の置き場>]  … 前の差し替えを引き継ぐ（同じ升を両方が直していたら止める＝直しは「本体＋前の差し替え」の上で作ること）
//   出力：<out>/face{f}.pmtiles（変わった升だけ）＋ <out>/index.json（replaces・cover・faces）。--prev の他の面の束は写す
import fs from "node:fs";
import path from "node:path";
import { openPMTiles } from "./lib/pm-read.mjs";
import { createFaceWriter, openPm } from "./lib/pm-face-writer.mjs";
import { openPart } from "./lib/face-part.mjs";
import { tileIdToZxy, zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { nestOf, cellOf, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const LIVE = opt("live"), NEW = opt("new"), FACE = +opt("face"), OUT = opt("out"), PREV = opt("prev"), PARTS = (opt("parts") ?? "").split(",").filter(Boolean);
if (!LIVE || !NEW || !Number.isFinite(FACE) || !OUT) { console.error("--live= --new= --face= --out= が要ります"); process.exit(2); }
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);
fs.mkdirSync(OUT, { recursive: true });

const live = await openPMTiles(LIVE), neu = await openPMTiles(NEW), liveMeta = openPm(LIVE).metadata;
if (liveMeta.healpix?.face !== FACE) { console.error(`${LIVE} は面 ${liveMeta.healpix?.face}（--face=${FACE}）`); process.exit(1); }
const layers = (liveMeta.vector_layers ?? []).map(l => l.id), extent = liveMeta.healpix?.extent ?? 4096;
if (!layers.length) { console.error("本体の束の層が分からない（vector_layers が空）"); process.exit(1); }

// 調べる升（tileId）
let ids;
if (PARTS.length) {
	const s = new Set();
	for (const p of PARTS.map(openPart)) for (const n of p.items.keys()) { const c = cellOf(p.meta.order, n); if (c.face !== FACE) throw new Error(`差分の升 ${n} は面 ${c.face}`); s.add(zxyToTileId(p.meta.order, c.ix, c.iy)); }
	ids = [...s];
} else ids = [...new Set([...(await live.list()), ...(await neu.list())])];
ids.sort((a, b) => a - b);
console.error(`調べる升 ${ids.length}・${sec()} 秒`);

// 変わった升：中身が違う（足された・変わった）か、本体にあって新しい束に無い（消えた）
const changed = [];   // [tileId, bytes|null]
for (const id of ids) {
	const [z, x, y] = tileIdToZxy(id), a = await live.get(z, x, y), b = await neu.get(z, x, y);
	if (!a && !b) continue;
	if (a && b && Buffer.compare(a.data, b.data) === 0) continue;
	changed.push([id, b ? b.data : null]);
}
console.error(`変わった升 ${changed.length}（消えた ${changed.filter(c => !c[1]).length}）・${sec()} 秒`);

// 前の差し替え
let prevIdx = null; const prevTiles = new Map();   // tileId → bytes（この面）
if (PREV) {
	prevIdx = JSON.parse(fs.readFileSync(path.join(PREV, "index.json"), "utf8"));
	if (prevIdx.cover && prevIdx.cover.order !== prevIdx.minOrder) throw new Error("前の差し替えの cover の段が束の段と違う");
	const f = prevIdx.faces.find(f => f.face === FACE);
	if (f) { const p = await openPMTiles(path.join(PREV, f.file)); for (const id of await p.list()) { const [z, x, y] = tileIdToZxy(id); prevTiles.set(id, (await p.get(z, x, y)).data); } p.close(); }
	const order = prevIdx.cover.order;
	for (const n of prevIdx.cover.cells) { const c = cellOf(order, n); if (c.face !== FACE) continue; const id = zxyToTileId(order, c.ix, c.iy); if (!prevTiles.has(id)) prevTiles.set(id, null); }
	const both = changed.filter(([id]) => prevTiles.has(id));
	if (both.length) { console.error(`前の差し替えと同じ升を ${both.length} 枚直している（例 ${both.slice(0, 3).map(c => tileIdToZxy(c[0]).join("/")).join("・")}）。直しは本体＋前の差し替えの上で作ってください`); process.exit(1); }
}
const all = new Map([...prevTiles, ...changed]);
const keys = [...all.keys()].sort((a, b) => a - b);
const orders = new Set(keys.map(id => tileIdToZxy(id)[0]));
if (orders.size !== 1) { console.error(`差し替えの升の段が 1 つでない：${[...orders].join(",")}`); process.exit(1); }
const order = [...orders][0];

// 面の束（中身のある升だけ）
const file = `face${FACE}.pmtiles`, w = createFaceWriter(path.join(OUT, file), { face: FACE, idx: { format: "mlt", layers, extent }, name: "EqualTiles buildings patch", attribution: liveMeta.attribution ?? "" });
for (const id of keys) { const b = all.get(id); if (b) { const [z, x, y] = tileIdToZxy(id); await w.add(z, x, y, b); } }
const R = w.count ? await w.finish() : null;
if (!R) fs.rmSync(path.join(OUT, file), { force: true });

// 読み戻し
if (R) { const p = openPm(path.join(OUT, file)); for (const id of keys) { const [z, x, y] = tileIdToZxy(id), g = p.getTile(z, x, y), b = all.get(id); if (!!g !== !!b || (b && Buffer.compare(g, b) !== 0)) throw new Error(`読み戻しが違う：${z}/${x}/${y}`); } p.close(); }

// 目録：他の面は前の差し替えから写す
const faces = [];
for (const f of prevIdx?.faces ?? []) if (f.face !== FACE) { if (path.resolve(PREV) !== path.resolve(OUT)) fs.copyFileSync(path.join(PREV, f.file), path.join(OUT, f.file)); faces.push(f); }
if (R) faces.push({ face: FACE, file, tiles: R.tiles, bytes: R.bytes });
faces.sort((a, b) => a.face - b.face);
const cells = [...(prevIdx?.cover?.cells ?? []).filter(n => cellOf(order, n).face !== FACE), ...keys.map(id => { const [z, x, y] = tileIdToZxy(id); return nestOf(z, FACE, x, y); })].sort((a, b) => a - b);
const idx = { made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), attribution: liveMeta.attribution || undefined, layers, format: "mlt", minOrder: order, maxOrder: order, extent,
	replaces: layers, cover: { order, cells }, faces, tiles: faces.reduce((s, f) => s + f.tiles, 0), bytes: faces.reduce((s, f) => s + f.bytes, 0) };
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(idx) + "\n");
console.error(`済み：升 ${cells.length}（中身 ${idx.tiles}・消す ${cells.length - idx.tiles}）・${(idx.bytes / 1e6).toFixed(2)} MB・面 ${faces.map(f => f.face).join(",")}・${sec()} 秒`);
