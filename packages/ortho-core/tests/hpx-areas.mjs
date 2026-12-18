// 12×64 の区画を指定して直す口（scripts/lib/areas.mjs）と、区画の差分を今の束へ組む assemble-face --into（2026-12-19）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseAreas, areaOf } from "../scripts/lib/areas.mjs";
import { createPart, HEAD_NONE, HEAD_BASE } from "../scripts/lib/face-part.mjs";
import { createFaceWriter, openPm } from "../scripts/lib/pm-face-writer.mjs";
import { zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { lonLatToNest, cellOf, nestOf } from "../src/healpix.ts";

let fails = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) fails++; };
const throws = (f, m) => { let t = false; try { f(); } catch { t = true; } ok(t, m); };

// ── 指定の読み方 ──
ok(parseAreas(undefined, undefined, 3) === null, "指定が無ければ面の全部（null）");
ok(parseAreas("233,200-202", undefined, 3).list.join() === "200,201,202,233", "番号と範囲");
const ny = lonLatToNest(-74.01, 40.71, 12), nyArea = areaOf(12, ny), face = Math.floor(nyArea / 64);
ok(parseAreas(undefined, "-74.01,40.71", face).list.join() === String(nyArea) && parseAreas(undefined, "-74.01,40.71", face).has(12, ny), "経緯度の区画＝その升を含む区画");
throws(() => parseAreas("100", undefined, 3), "別の面の区画は止める"); throws(() => parseAreas("768", undefined, 11), "767 を超える番号は止める");
throws(() => parseAreas("2x", undefined, 0), "読めない番号は止める"); throws(() => parseAreas("", undefined, 0), "空の指定は止める（面の全部にしない）"); throws(() => parseAreas(undefined, "200,40", 0), "範囲の外の経度は止める");

// 縁：区画 A の角の升の隣は near・2 つ離れた升は near でない
const O = 6, s = 2 ** O, w = s / 8, A = parseAreas("0", undefined, 0), at = (x, y) => nestOf(O, 0, x, y);
ok(A.has(O, at(w - 1, 0)) && !A.has(O, at(w, 0)) && A.near(O, at(w, 0)) && A.near(O, at(w, w)) && !A.near(O, at(w + 1, 0)), "near＝区画の中と 8 つの隣だけ");

// ── 組む：区画の中＝元の束＋差分・外＝今の束 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hpx-areas-")), SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/assemble-face.mjs");
const bundle = async (file, cells) => { const wr = createFaceWriter(file, { face: 0, idx: { format: "mlt", layers: ["buildings"], extent: 4096 }, name: "t", attribution: "© t" });
	for (const [x, y, v] of [...cells].sort((a, b) => zxyToTileId(O, a[0], a[1]) - zxyToTileId(O, b[0], b[1]))) await wr.add(O, x, y, Buffer.from(v)); await wr.finish(); };
const inside = [[0, 0], [1, 0], [2, 3], [w - 1, w - 1]], outside = [[w, 0], [w, w], [40, 50]];
const base = path.join(tmp, "base.pmtiles"), now = path.join(tmp, "now.pmtiles"), part = path.join(tmp, "p");
await bundle(base, [...inside, ...outside].map(([x, y]) => [x, y, `over ${x} ${y}`]));
await bundle(now, [...inside.map(([x, y]) => [x, y, `broken ${x} ${y}`]), ...outside.map(([x, y]) => [x, y, `merged ${x} ${y}`]), [5, 5, "stale"], [41, 50, "lod2 only"]]);
const write = (prefix, extra = []) => { const p = createPart(prefix, { face: 0, order: O }); p.put(at(1, 0), HEAD_BASE, [Buffer.from("+lod2")]); p.put(at(2, 3), HEAD_NONE, []); p.put(at(6, 6), HEAD_NONE, [Buffer.from("new")]); for (const n of extra) p.put(n, HEAD_NONE, [Buffer.from("x")]);
	p.finish({ layers: ["buildings", "buildings3d"], extent: 4096, format: "mlt", areas: [0], replace: true }); };
write(part);
const run = (...a) => spawnSync(process.execPath, [SCRIPT, `--base=${base}`, "--face=0", ...a], { encoding: "utf8" }), out = path.join(tmp, "out");
const r = run(`--parts=${part}`, `--into=${now}`, `--out=${out}`);
ok(r.status === 0, `組めた${r.status ? `：${r.stderr}` : ""}`);
const pm = openPm(path.join(out, "face0.pmtiles")), get = (x, y) => pm.getTile(O, x, y)?.toString() ?? null;
ok(get(0, 0) === "over 0 0" && get(w - 1, w - 1) === `over ${w - 1} ${w - 1}`, "区画の中で差分に無い升＝元の束（今の束の壊れた中身は残らない）");
ok(get(1, 0) === "over 1 0+lod2" && get(6, 6) === "new", "区画の中の差分＝足した升・新しい升");
ok(get(2, 3) === null && get(5, 5) === null, "区画の中で消えた升は残らない");
ok(outside.every(([x, y]) => get(x, y) === `merged ${x} ${y}`) && get(41, 50) === "lod2 only", "区画の外＝今の束のまま");
pm.close();
ok(run(`--parts=${part}`, `--out=${path.join(tmp, "no")}`).status !== 0 && !fs.existsSync(path.join(tmp, "no")), "--into= が無ければ書く前に止める（区画の外の LoD2 が消えるため）");
write(path.join(tmp, "q"), [at(w, 0)]);
ok(run(`--parts=${path.join(tmp, "q")}`, `--into=${now}`, `--out=${path.join(tmp, "no2")}`).status !== 0, "区画の外の升を持つ差分は止める");
fs.rmSync(tmp, { recursive: true, force: true });
if (fails) { console.error(`${fails} 件`); process.exit(1); } console.log("all passed");
