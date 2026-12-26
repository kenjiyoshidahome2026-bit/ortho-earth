// 面を Norder P の升ごとに分けた束（parts・scripts/split-healpix-parts.mjs と src/hpx-parts.ts・2026-12-26）：
// 小さな面の束を作り、分け、全部のタイルが元と同じバイト列で、読む側の hpxFileFor が選ぶファイルから読めるか
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createFaceWriter, openPm } from "../scripts/lib/pm-face-writer.mjs";
import { checkHpxParts, hpxFileFor, packHpxParts } from "../src/hpx-parts.ts";

let fails = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) fails++; };
const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hpx-parts-")), src = path.join(tmp, "src"), out = path.join(tmp, "out");
fs.mkdirSync(src);

// 元の束：面 3 と 7、段 2〜6。中身は番地から決める（同じ中身の続き＝海の run も混ぜる）
const idx = { made: "2026-12-26T00:00:00Z", format: "pbf", layers: ["roads"], extent: 4096, minOrder: 2, maxOrder: 6, faces: [] };
const content = (f, z, x, y) => (z === 6 && x < 8) ? Buffer.from("sea") : Buffer.from(`${f}/${z}/${x}/${y}`);
const all = [];
const { zxyToTileId } = await import("../../geopbf/src/convert/pmtiles.ts");
for (const face of [3, 7]) {
	const list = [];
	for (let z = 2; z <= 6; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) if ((x * 7 + y * 3 + z) % 5 !== 0) list.push([zxyToTileId(z, x, y), z, x, y]);
	list.sort((a, b) => a[0] - b[0]);
	const w = createFaceWriter(path.join(src, `face${face}.pmtiles`), { face, idx, name: "t", attribution: "t" });
	for (const [, z, x, y] of list) { await w.add(z, x, y, content(face, z, x, y)); all.push([face, z, x, y]); }
	const r = await w.finish(); idx.faces.push({ face, file: `face${face}.pmtiles`, tiles: r.tiles, bytes: r.bytes });
}
fs.writeFileSync(path.join(src, "index.json"), JSON.stringify(idx));

execFileSync(process.execPath, [path.join(HERE, "../scripts/split-healpix-parts.mjs"), `--in=${src}`, `--out=${out}`, "--order=4", "--verify=300"], { stdio: "pipe" });
const ni = JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8"));
ok(ni.parts?.order === 4 && ni.parts.minOrder === 4, "目録に parts（order 4・minOrder 4）");
ok(ni.made === idx.made && ni.faces.length === 2, "made と面はそのまま");
const parts = checkHpxParts(ni.parts, "t");
ok(parts && parts.files.every(f => fs.existsSync(path.join(out, f.file))), "parts のファイルが全部在る");
ok(ni.parts.files.every(f => /^face\d+-4-\d+-\d+\.pmtiles$/.test(f.file)), "名前は face{f}-{P}-{ix}-{iy}.pmtiles");

// 読む側：hpxFileFor が選ぶファイルから全部のタイルを読み、元と比べる
const faceUrl = new Map(ni.faces.map(f => [f.face, f.file])), fileFor = hpxFileFor(parts, faceUrl, (_face, file) => file);
const open = new Map(), get = f => { let p = open.get(f); if (!p) open.set(f, p = openPm(path.join(out, f))); return p; };
let bad = 0, lowFace = 0, high = 0;
for (const [face, z, x, y] of all) {
	const file = fileFor(z, { face, ix: x, iy: y });
	if (!file) { bad++; continue; }
	if (z < 4) { if (file === `face${face}.pmtiles`) lowFace++; } else high++;
	const b = get(file).getTile(z, x, y);
	if (!b || Buffer.compare(b, content(face, z, x, y)) !== 0) bad++;
}
ok(bad === 0, `全 ${all.length} 枚が元と同じ（違い ${bad}）`);
ok(lowFace > 0 && high > 0, "段 4 未満は面のファイル・4 以上は升のファイル");
ok(fileFor(5, { face: 3, ix: 0, iy: 0 }) === "face3-4-0-0.pmtiles", "段 5 の (0,0) は升 (0,0)");
const missing = [...Array(16).keys()].flatMap(ix => [...Array(16).keys()].map(iy => [ix, iy])).find(([ix, iy]) => !parts.files.some(f => f.face === 3 && f.ix === ix && f.iy === iy));
ok(!missing || fileFor(4, { face: 3, ix: missing[0], iy: missing[1] }) === undefined, "升のファイルが無い所は undefined");
for (const p of open.values()) p.close();

// 詰めた形（main → worker へ渡す）でも同じファイルを選ぶ
const packed = checkHpxParts(structuredClone(packHpxParts(ni)).parts, "t"), fileFor2 = hpxFileFor(packed, faceUrl, (_face, file) => file);
ok(packed.files instanceof Float64Array && all.every(([face, z, x, y]) => fileFor(z, { face, ix: x, iy: y }) === fileFor2(z, { face, ix: x, iy: y })), "詰めた目録でも選ぶファイルは同じ");
const odd = { parts: { order: 1, minOrder: 1, files: [{ face: 0, ix: 0, iy: 0, file: "other.pmtiles" }] } };
ok(packHpxParts(odd) === odd && packHpxParts(idx) === idx, "名前が決まりと違う・parts が無い目録は触らない");

// 形の確かめ
let threw = false; try { checkHpxParts({ order: 4, minOrder: 3, files: [] }, "t"); } catch { threw = true; }
ok(threw, "minOrder < order は投げる");
ok(checkHpxParts(undefined, "t") === null, "parts が無ければ null");

fs.rmSync(tmp, { recursive: true, force: true });
if (fails) { console.error(`hpx-parts: ${fails} 件 NG`); process.exit(1); }
console.log("hpx-parts: OK");
