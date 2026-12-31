#!/usr/bin/env node
// HEALPix のタイルの山（Norder{k}/Dir{d}/Npix{n}.mvt ＋ index.json）を、面ごとの PMTiles（face{f}.pmtiles・最大 12 個）に束ねる（2026-11-27）。
// 本人（2026-11-27）「12個に分けてpmタイル化というのはどうですか？」。HEALPix の面 1 つは段 k で 2^k × 2^k の四分木＝PMTiles の z/x/y と同じ形なので、
//   z ＝ Norder・x ＝ 面の中の ix（北東向き）・y ＝ 面の中の iy（北西向き）
// と読み替えるだけで、PMTiles v3 の仕様（Hilbert の番号・索引・Range 読み）をそのまま借りられる。y はメルカトルの「上から下」に直さない（iy のまま）。
// ＝既製のビューア（pmtiles.io 等）で開くと位置はでたらめになる。メタデータの healpix 節にこの約束を書く。全国 20 万枚（小さいファイルの山）を 1 回の PUT と Range 読みに変える。
// 形は geopbf の writePMTiles と同じ（同じ中身のタイルは 1 回だけ格納・タイルと索引は gzip）。書き方は流し書き＝面 1 つが十数 GB でも記憶に載せない（2026-11-29・全球）。
//
// 使い方（repo の根から）:
//   node packages/ortho-core/scripts/pack-healpix-pmtiles.mjs                       # bake-out/hpx/osm → bake-out/hpx/osm-pm/face{f}.pmtiles
//   … --in=bake-out/hpx/osm-japan --out=bake-out/hpx/osm-pm --name="OSM Japan" --verify=500   # 束ねた後、無作為 500 枚を読み戻して元と突き合わせる（既定 200・0 で省く）
//   … --mlt[=<mlt>] [--keep-mvt]   # MLT の束にする（Rust の mlt convert --profile web --verify・面ごと）
//   建物の層（buildings・buildings3d）を持つ MLT の束は、最後に形を変えずに小さく書き直す（lib/tidy-buildings.mjs・2026-12-31）。--no-tidy＝しない・--doubles＝同じ場所に二重に入っている立体の棟も外す（一覧は <out>/doubles-face{f}.json）
// 出力：<out>/face{f}.pmtiles ＋ <out>/index.json { made, source, layers, minOrder, maxOrder, extent, faces: [{ face, file, tiles, bytes }], tiles, bytes }
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cellOf, hpxLatMismatch, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";
import { execFileSync } from "node:child_process";
import { readTileList } from "./lib/tile-list.mjs";
import { zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { createFaceWriter, openPm } from "./lib/pm-face-writer.mjs";
import { tidyFaceInPlace, tidyLine, wantsTidy } from "./lib/tidy-buildings.mjs";

// 記憶の上限：面 1 つが 900 万枚を超えると、タイルの一覧と中身の索引だけで Node の既定の上限（約 4 GB）を超えた（全球の面 0・630 万枚で落ちた・2026-11-29）＝上限を上げて自分を起こし直す
if (!process.execArgv.some(a => a.startsWith("--max-old-space-size"))) {
	const { spawnSync } = await import("node:child_process");
	const r = spawnSync(process.execPath, ["--max-old-space-size=24000", ...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit" });
	process.exit(r.status ?? 1);
}
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const IN = path.resolve(ROOT, opt("in", "bake-out/hpx/osm")), OUT = path.resolve(ROOT, opt("out", "bake-out/hpx/osm-pm")), VERIFY = +opt("verify", 200);
const idx = JSON.parse(fs.readFileSync(path.join(IN, "index.json"), "utf8")), t0 = Date.now();
{ const m = hpxLatMismatch(idx.lat, idx.ellipsoid); if (m) { console.error(`[pack] ${m}（HPX_AUTHALIC=1 を付ける・外すで合わせる）`); process.exit(1); } }   // 束の緯度の版（geodetic／authalic）がこの台本の版と違えば止める
// 出典表記：--attribution-file=<ファイル>／--attribution=<文> ＞ 目録の attribution ＞ 目録の source（2026-12-01：GLO-30 の Copernicus 表記が抜けた）
const ATTR = opt("attribution-file", null) ? fs.readFileSync(path.resolve(ROOT, opt("attribution-file")), "utf8").trim() : opt("attribution", null) ?? idx.attribution ?? idx.source ?? "";
const TILES = await readTileList(IN, idx);   // index.json の tiles（配列）か tiles.txt（100 万枚超・lib/tile-list.mjs）
if (!TILES.length) { console.error(`タイルの一覧が無い：${path.join(IN, "index.json")}`); process.exit(1); }
// --mlt[=<mlt の実行ファイル>]：MVT のタイルの山から、面ごとに MLT の束を直に作る（2026-12-07・Kenji「最終的に overture の MLT 変換がストレートにできればいい」）。
//   面ごとに MVT の束を仮に書いて読み戻しを確かめ、Rust の `mlt convert <MVT の束> <MLT の束> --profile web --tile-compression gzip --verify`（v0.9.1〜・地物の順を保つ・全層を解いて元と突き合わせる）で MLT にし、MVT の仮の束は消す（--keep-mvt で残す）。
//   出力の束の頭は tile type 6（MLT）・メタの healpix 節は mlt convert がそのまま写す（確かめる）。目録は format:"mlt"。
const MLT = process.argv.some(a => a === "--mlt" || a.startsWith("--mlt=")) ? (opt("mlt") || "mlt") : null, KEEP_MVT = process.argv.includes("--keep-mvt");
if (MLT && idx.format && idx.format !== "mvt") { console.error(`--mlt は MVT のタイルの山だけ（format=${idx.format}）`); process.exit(1); }
if (MLT) { try { execFileSync(MLT, ["--version"], { stdio: "ignore" }); } catch { console.error(`mlt が無い（${MLT}）＝cargo install mlt --locked（rustc 1.98〜）`); process.exit(1); } }

const DOUBLES = process.argv.includes("--doubles"), TIDY = !process.argv.includes("--no-tidy") && (MLT || idx.format === "mlt") && wantsTidy(idx.layers);

// タイルを面ごとに分ける（パス → order・npix → 面・ix・iy）
const faces = new Map();
for (const rel of TILES) {
	const m = /^Norder(\d+)\/Dir\d+\/Npix(\d+)\.\w+$/.exec(rel); if (!m) { console.error(`読めないパス：${rel}`); process.exit(1); }
	const z = +m[1], c = cellOf(z, +m[2]);
	(faces.get(c.face) ?? faces.set(c.face, []).get(c.face)).push({ rel, z, x: c.ix, y: c.iy });
}
console.log(`[hpx-pm] ${path.relative(ROOT, IN)}（${TILES.length} 枚）${MLT ? "・MLT へ" : ""}→ ${path.relative(ROOT, OUT)}・面 ${[...faces.keys()].sort((a, b) => a - b).join(",")}`);
fs.mkdirSync(OUT, { recursive: true });
const made = []; let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const RASTER = ["png", "jpg", "jpeg", "webp", "hpxd"].includes(idx.format);   // 画像と hpxd は gzip を掛けない（書き手の側で決める・目録の format にも使う）
// 流し書き・頭の組み方・読み戻しの読み手は lib/pm-face-writer.mjs（2026-12-19・統合／直し込みから直に束ねる assemble-face.mjs と共用）
for (const face of [...faces.keys()].sort((a, b) => a - b)) {
	const list = faces.get(face);
	for (const t of list) t.id = zxyToTileId(t.z, t.x, t.y);
	list.sort((a, b) => a.id - b.id);
	const file = `face${face}.pmtiles`, mvtFile = MLT ? `face${face}.mvt.pmtiles` : file, outFile = path.join(OUT, mvtFile);
	const w = createFaceWriter(outFile, { face, idx, name: opt("name", `${path.basename(IN)} face ${face}`), attribution: ATTR });
	for (let i = 0; i < list.length; i++) {
		const t = list[i]; await w.add(t.z, t.x, t.y, fs.readFileSync(path.join(IN, t.rel)));
		if (i % 51200 === 0) process.stdout.write(`\r  面 ${face}：${i}/${list.length} 枚   `);
	}
	const { raw, contents, zmin, zmax, bytes: faceBytes } = await w.finish();
	let size = faceBytes;
	console.log(`\r  面 ${face}：${list.length} 枚（中身 ${contents} 種）・元 ${(raw / 1e6).toFixed(1)} MB → ${file} ${(size / 1e6).toFixed(1)} MB（${(size / raw * 100).toFixed(0)}%）・Norder ${zmin}..${zmax}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
	if (VERIFY > 0) {   // 読み戻し：無作為の VERIFY 枚＋各段の 1 枚目が、元のファイルと同じバイト列か。無いはずのタイルが null か
		const r = openPm(outFile), pick = new Set(); for (let i = 0; i < Math.min(VERIFY, list.length); i++) pick.add(Math.floor(rnd() * list.length));
		const seenZ = new Set(); list.forEach((t, i) => { if (!seenZ.has(t.z)) { seenZ.add(t.z); pick.add(i); } });
		let bad = 0; for (const i of pick) { const t = list[i], got = r.getTile(t.z, t.x, t.y); if (!got || !got.equals(fs.readFileSync(path.join(IN, t.rel)))) { bad++; if (bad < 4) console.error(`    ✗ 読み戻しが違う：${t.rel}`); } }
		const have = new Set(list.map(t => t.id)); let ghosts = 0, tried = 0;
		// 無いはずのタイルを 200 個そろうまで探す（旧＝200 回引いて「隣が在れば飛ばす」＝陸続きの面ではほとんど在って、日本の束で 14 個しか試せなかった・2026-12-02）。
		//   候補＝在るタイルと同じ段の、(a) 近く（±1〜8 升ずらす＝目録の境目）と (b) その段の全域から無作為（海・範囲の外）を交互に。全部埋まった段ばかりでも止まるよう 2 万回で打ち切る
		for (let i = 0; i < 20000 && tried < 200; i++) {
			const t = list[Math.floor(rnd() * list.length)], n = 1 << t.z; if (n < 2) continue;   // Norder 0＝1 枚四方
			const d = () => (1 + Math.floor(rnd() * 8)) * (rnd() < 0.5 ? -1 : 1);
			const x = i & 1 ? Math.floor(rnd() * n) : t.x + d(), y = i & 1 ? Math.floor(rnd() * n) : t.y + d();
			if (x < 0 || y < 0 || x >= n || y >= n || have.has(zxyToTileId(t.z, x, y))) continue;
			tried++; if (r.getTile(t.z, x, y)) ghosts++;
		}
		console.log(`    読み戻し：${pick.size} 枚中 違い ${bad}・無いはずのタイル ${tried} 個中 出てきた ${ghosts}・メタ healpix.face=${r.metadata.healpix?.face}`);
		r.close();
		if (bad || ghosts) { console.error("読み戻しが合わない＝止める"); process.exit(1); }
	}
	if (MLT) size = toMlt(face, outFile, path.join(OUT, file), list);
	let tiles = list.length;
	if (TIDY) { const r = await tidyFaceInPlace(path.join(OUT, file), { doubles: DOUBLES }); size = r.after; tiles = r.tiles; if (DOUBLES) fs.writeFileSync(path.join(OUT, `doubles-face${face}.json`), JSON.stringify(r.gone)); console.log(`    ${tidyLine(r)}`); }
	made.push({ face, file, tiles, bytes: size });
}
// MVT の束（読み戻し済み）→ MLT の束。返り＝MLT の束の大きさ
function toMlt(face, mvtPath, mltPath, list) {
	const t1 = Date.now(); fs.rmSync(mltPath, { force: true });
	// --tile-compression gzip：付けないと mlt convert はタイルを縮めずに格納し、MVT（gzip）の束より大きくなる（シンガポール 42 枚で 108 %・付けると 76 %・OSM の基図 face8 は 888 → 868 MB・2026-12-07）
	execFileSync(MLT, ["convert", mvtPath, mltPath, "--profile", "web", "--tile-compression", "gzip", "--verify"], { stdio: ["ignore", "ignore", "inherit"] });
	const r = openPm(mltPath), h = r.header, n = Number(h.readBigUint64LE(72));
	const bad = [];
	if (h[99] !== 6) bad.push(`tile type ${h[99]}（6＝MLT のはず）`);
	if (n !== list.length) bad.push(`タイルの数 ${n}（${list.length} のはず）`);
	if (r.metadata.healpix?.face !== face) bad.push(`メタの healpix.face＝${r.metadata.healpix?.face}`);
	for (const t of [list[0], list[list.length >> 1], list[list.length - 1]]) if (!r.getTile(t.z, t.x, t.y)) bad.push(`${t.rel} が無い`);
	r.close();
	if (bad.length) { console.error(`MLT の束が合わない（面 ${face}）：${bad.join("・")}`); process.exit(1); }
	const size = fs.statSync(mltPath).size, mvt = fs.statSync(mvtPath).size;
	if (!KEEP_MVT) fs.rmSync(mvtPath);
	console.log(`    MLT：${(mvt / 1e6).toFixed(1)} → ${(size / 1e6).toFixed(1)} MB（${(size / mvt * 100).toFixed(0)}%）・${((Date.now() - t1) / 1000).toFixed(0)} 秒`);
	return size;
}
const bytes = made.reduce((s, m) => s + m.bytes, 0);
fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: idx.source, attribution: ATTR || undefined, layers: idx.layers, replaces: Array.isArray(idx.replaces) && idx.replaces.length ? idx.replaces : undefined, cover: idx.cover ?? undefined, roadCover: idx.roadCover ?? undefined, covers: Array.isArray(idx.covers) && idx.covers.length ? idx.covers : undefined, levels: idx.levels ?? undefined, orderStep: idx.orderStep ?? undefined, units: idx.units ?? undefined   /* 下の束の足形を棟ごとに外す層（mesh3d-equaltiles・写さないと読む側が外さない） */, ...(!RASTER && (MLT || idx.format === "mlt") ? { format: "mlt" } : {}), minOrder: idx.minOrder, rootOrder: idx.rootOrder ?? undefined, maxOrder: idx.maxOrder, extent: idx.extent, ...(RASTER ? { kind: idx.kind, format: idx.format, encoding: idx.encoding, width: idx.width, step: idx.step, tol: idx.tol, fine: idx.fine ?? undefined, box: idx.box ?? undefined, from: idx.from } : {}), faces: made, tiles: TILES.length, bytes }) + "\n");
console.log(`[hpx-pm] ${made.length} 個・${(bytes / 1e6).toFixed(1)} MB（元 ${((idx.bytes ?? 0) / 1e6).toFixed(1)} MB・${TILES.length} 枚）・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
