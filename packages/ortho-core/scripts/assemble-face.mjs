#!/usr/bin/env node
// 元の面の束（--base）＋差分（--parts＝lib/face-part.mjs・統合や直し込みの出力）から、面の束を直に組む（2026-12-19）。
//   タイルの山（1 枚 1 ファイル）を作らない＝面 0 の統合で 37 GB・409 万個のファイルを書いて読み直していた手間と場所が要らない（2026-12-14 夜に空きが 3 GB まで減って止まった）。
//   差分に無いタイルは元の束のまま・差分の升は「頭（元のタイル／組み直したタイル／無し）＋足すもの」・頭も足すものも無い升は消す。
//   書いた後、無作為の --verify 枚を読み戻して、元の束と差分から組み直したバイト列と突き合わせる（＋消したはずの升・無いはずの升が出てこないか）。
//
//   --into=<今の統合済みの面の束>：区画だけ統合し直した差分（merge-lod2-buildings --areas）の時に要る。区画の中＝元の束（--base）＋差分・区画の外＝--into のまま。
//     区画は差分に書いてある物を使う（分けて回した差分は、どれも同じ区画のはず）。--into が無いと区画の外の LoD2 が消えるので、止める
//
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/assemble-face.mjs --base=<face{f}.pmtiles> --face=<f> --parts=<差分の頭,…> --out=<束の置き場> [--into=<面の束>] [--name=] [--attribution=] [--verify=2000]
//   差分で変わる升の建物は、形を変えずに小さく書く（lib/tidy-tile.mjs・2026-12-31・--no-tidy＝しない）。変わらない升は元のバイト列のまま＝patch-bundle が「変わった升」を取り違えない。束の全部を小さくする時は tidy-buildings.mjs
//   出力：<out>/face{f}.pmtiles ＋ <out>/index.json（pack-healpix-pmtiles と同じ形）
if (!process.execArgv.some(a => a.startsWith("--max-old-space-size"))) {   // 面 0 は 400 万枚＝索引と中身の鍵で既定の上限を超える（pack-healpix-pmtiles と同じ）
	const { spawnSync } = await import("node:child_process");
	const r = spawnSync(process.execPath, ["--max-old-space-size=24000", ...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit" });
	process.exit(r.status ?? 1);
}
import fs from "node:fs";
import path from "node:path";
import { openPMTiles } from "./lib/pm-read.mjs";
import { createFaceWriter, openPm } from "./lib/pm-face-writer.mjs";
import { openPart } from "./lib/face-part.mjs";
import { areaSet } from "./lib/areas.mjs";
import { tidyOne } from "./lib/tidy-tile.mjs";
import { tileIdToZxy, zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { nestOf, cellOf, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";

const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const BASE = opt("base"), FACE = +opt("face"), PARTS = (opt("parts") ?? "").split(",").filter(Boolean), OUT = opt("out"), INTO = opt("into"), VERIFY = +opt("verify", 2000), TIDY = !process.argv.includes("--no-tidy");
if (!BASE || !Number.isFinite(FACE) || !OUT) { console.error("--base= --face= --out= が要ります（--parts= は差分の頭・無ければ元の束を写すだけ）"); process.exit(2); }
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0);

const base = await openPMTiles(BASE), into = INTO ? await openPMTiles(INTO) : null; let baseIds = await base.list();
const metaOf = f => { if (/^https?:\/\//.test(f)) return {}; const p = openPm(f), m = p.metadata ?? {}; p.close(); return m; };
for (const f of [BASE, ...(INTO ? [INTO] : [])]) { const m = metaOf(f); if (m.healpix && m.healpix.face !== FACE) { console.error(`${f} は面 ${m.healpix.face}（--face=${FACE}）`); process.exit(1); } }
const baseMeta = metaOf(INTO ?? BASE);   // 名前・出典・層は、できあがりの元になる束から

// 差分：升 → どの差分か（2 つの差分に同じ升があれば止める）
const parts = PARTS.map(openPart), owner = new Map(); let order = null, extent = null; const layers = new Set((baseMeta.vector_layers ?? []).map(l => l.id));
// 区画だけの差分（replace＝元の束が統合前）：区画の外は --into から写す
const rep = parts.filter(p => p.meta.replace), sameAreas = rep.every(p => p.meta.areas.join() === rep[0].meta.areas.join());
if (rep.length && (rep.length !== parts.length || !sameAreas)) { console.error("区画の違う差分（か、面の全部の差分）が混ざっている"); process.exit(1); }
if (rep.length && !INTO) { console.error(`区画 ${rep[0].meta.areas.join(",")} だけの差分＝--into=<今の統合済みの面の束> が要ります（無いと区画の外の LoD2 が消える）`); process.exit(2); }
if (INTO && !rep.length) { console.error("--into= は merge-lod2-buildings --areas の差分にだけ使う（ほかの差分は --base に統合済みの束を渡す）"); process.exit(2); }
const areas = rep.length ? areaSet(rep[0].meta.areas, FACE) : null;
for (const p of parts) {
	if (p.meta.face !== FACE) { console.error(`差分の面 ${p.meta.face}（--face=${FACE}）`); process.exit(1); }
	if (order !== null && p.meta.order !== order) { console.error("差分の Norder が揃っていない"); process.exit(1); }
	order = p.meta.order; extent ??= p.meta.extent; for (const l of p.meta.layers ?? []) layers.add(l);
	for (const n of p.items.keys()) { if (areas && !areas.has(order, n)) { console.error(`升 ${n} が差分の区画の外にある`); process.exit(1); } if (owner.has(n)) { console.error(`升 ${n} が 2 つの差分にある`); process.exit(1); } owner.set(n, p); }
}
let nInto = 0;
if (areas) {   // 区画の中＝元の束の升・外＝今の束の升。番号の順に混ぜる
	const inA = id => { const [z, x, y] = tileIdToZxy(id); return areas.has(z, nestOf(z, FACE, x, y)); };
	const a = baseIds.filter(inA), b = (await into.list()).filter(id => !inA(id)); nInto = b.length;
	const m = []; let i = 0, j = 0; while (i < a.length || j < b.length) m.push(j >= b.length || (i < a.length && a[i] < b[j]) ? a[i++] : b[j++]);
	baseIds = m;
}
// 差分にしか無い升（元の束に無いタイル＝LoD2 だけの升）を、番号の順に元の束の列へ混ぜる
const baseNest = new Set(), extra = [];
for (const id of baseIds) { const [z, x, y] = tileIdToZxy(id); baseNest.add(nestOf(z, FACE, x, y)); order ??= z; }
for (const n of owner.keys()) if (!baseNest.has(n)) { const c = cellOf(order, n); extra.push(zxyToTileId(order, c.ix, c.iy)); }
extra.sort((a, b) => a - b);
console.log(`[assemble] 面 ${FACE}：元 ${baseIds.length} 枚・差分 ${parts.length} 個（${owner.size} 升・元に無い升 ${extra.length}）${areas ? `・区画 ${areas.list.join(",")}（外の ${nInto} 枚は今の束から）` : ""}・${sec()} 秒`);

fs.mkdirSync(OUT, { recursive: true });
const file = `face${FACE}.pmtiles`, outFile = path.join(OUT, file), ATTR = opt("attribution", baseMeta.attribution ?? "");
const idx = { format: "mlt", layers: [...layers], extent: extent ?? baseMeta.healpix?.extent ?? 4096 };
const w = createFaceWriter(outFile, { face: FACE, idx, name: opt("name", baseMeta.name ?? `face ${FACE}`), attribution: ATTR });
const expect = async (id) => {   // できあがりのバイト列（消す＝null）
	const [z, x, y] = tileIdToZxy(id), n = nestOf(z, FACE, x, y), p = owner.get(n);
	const t = (!p || p.items.get(n)[1] === 1) ? await (areas && !areas.has(z, n) ? into : base).get(z, x, y) : null;
	const raw = t ? t.data : null;
	const b = p ? p.build(n, raw) : raw;
	return p && b && TIDY ? Buffer.from(tidyOne(b).bytes) : b;
};
const all = [];   // できあがりの番号（読み戻しの抜き取り用）
let i = 0, j = 0, nDel = 0;
while (i < baseIds.length || j < extra.length) {
	const id = j >= extra.length || (i < baseIds.length && baseIds[i] < extra[j]) ? baseIds[i++] : extra[j++];
	const b = await expect(id), [z, x, y] = tileIdToZxy(id);
	if (!b) { nDel++; continue; }
	await w.add(z, x, y, b); all.push(id);
	if (all.length % 200000 === 0) process.stdout.write(`\r  ${all.length} 枚・${sec()} 秒   `);
}
const R = await w.finish();
console.log(`\r  面 ${FACE}：${R.tiles} 枚（中身 ${R.contents} 種・消した升 ${nDel}）→ ${file} ${(R.bytes / 1e6).toFixed(1)} MB・${sec()} 秒`);

if (VERIFY > 0) {
	let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
	const r = openPm(outFile), pick = new Set();
	for (let k = 0; k < Math.min(VERIFY, all.length); k++) pick.add(all[Math.floor(rnd() * all.length)]);
	// 差分の升は全部の種類から少しずつ（頭＝無し・元・組み直し）
	const byHead = [[], [], []]; for (const [n, p] of owner) byHead[p.items.get(n)[1]].push(n);
	for (const hs of byHead) for (let k = 0; k < Math.min(200, hs.length); k++) { const n = hs[Math.floor(rnd() * hs.length)], c = cellOf(order, n); pick.add(zxyToTileId(order, c.ix, c.iy)); }
	let bad = 0, ghosts = 0, tried = 0;
	for (const id of pick) {
		const [z, x, y] = tileIdToZxy(id), want = await expect(id), got = r.getTile(z, x, y);
		if (!want ? got : !got || !Buffer.from(got).equals(Buffer.from(want))) { bad++; if (bad < 4) console.error(`    ✗ 読み戻しが違う：${z}/${x}/${y}`); }
	}
	const have = new Set(all), n1 = 1 << order;
	for (let k = 0; k < 20000 && tried < 200; k++) { const x = Math.floor(rnd() * n1), y = Math.floor(rnd() * n1), id = zxyToTileId(order, x, y); if (have.has(id)) continue; tried++; if (r.getTile(order, x, y)) ghosts++; }
	const cnt = Number(r.header.readBigUint64LE(72));
	r.close();
	console.log(`    読み戻し：${pick.size} 枚中 違い ${bad}・無いはずのタイル ${tried} 個中 出てきた ${ghosts}・枚数 ${cnt}（${all.length} のはず）`);
	if (bad || ghosts || cnt !== all.length) { console.error("読み戻しが合わない＝止める"); process.exit(1); }
}
for (const p of parts) p.close(); base.close(); into?.close();
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), attribution: ATTR || undefined, layers: idx.layers, format: "mlt", minOrder: order, maxOrder: order, extent: idx.extent, faces: [{ face: FACE, file, tiles: R.tiles, bytes: R.bytes }], tiles: R.tiles, bytes: R.bytes }) + "\n");
console.log(`[assemble] 済み：${R.tiles} 枚・${(R.bytes / 1e6).toFixed(1)} MB・${sec()} 秒`);
