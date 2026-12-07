// Overture の建物 → EqualTiles（→ MLT）の通り道（2026-12-07・全球の焼きで出た 2 つの落とし穴の検定）：
//   1. FIFO（--mixed=<fifo>）を読み切る（全球で createReadStream の読みが止まった＝FIFO は同期読み・lib/read-chunks.mjs）
//   2. タイルの一覧が大きい時は tiles.txt に書き、束ね（pack-healpix-pmtiles）がそれを読む（全球 1,815 万枚で index.json の JSON 文字列が上限を超えた・lib/tile-list.mjs）
//   3. --mlt：mlt（Rust の CLI）が在れば、束を MLT にして tile type 6・同じ枚数・メタの healpix 節が残るか（無ければ飛ばす＝CI）
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeTileList, readTileList } from "../scripts/lib/tile-list.mjs";

let fails = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) fails++; };
const HERE = path.dirname(fileURLToPath(import.meta.url)), SCRIPTS = path.join(HERE, "../scripts");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hpx-ov-")), out = path.join(tmp, "tiles"), pm = path.join(tmp, "pm");

// 0. 一覧の書き・読み（小さい＝配列・大きい＝tiles.txt）
{
	const d = path.join(tmp, "list"); fs.mkdirSync(d);
	const a = writeTileList(d, ["a", "b"], 5), b = writeTileList(d, ["x", "y", "z"], 2);
	ok(Array.isArray(a.tiles) && b.tiles === 3 && b.tileList === "tiles.txt", "一覧：小さい時は配列・大きい時は tiles.txt と枚数");
	ok((await readTileList(d, b)).join() === "x,y,z" && (await readTileList(d, a)).join() === "a,b", "一覧：どちらの形でも同じ列に読める");
	let threw = false; try { await readTileList(d, { tiles: 4, tileList: "tiles.txt" }); } catch { threw = true; }
	ok(threw, "一覧：行数が目録の枚数と合わなければ投げる");
}

// 1. 東京・大阪・パリの小さな建物 60 棟（Overture の取り出しと同じ GeoJSONSeq）を FIFO で流して焼く
const rows = [];
for (const [lon, lat] of [[139.767, 35.681], [135.5, 34.69], [2.35, 48.857]]) for (let i = 0; i < 20; i++) {
	const x = lon + (i % 5) * 0.004, y = lat + Math.floor(i / 5) * 0.004, d = 0.0002;
	rows.push(JSON.stringify({ type: "Feature", properties: { building: "yes", ...(i % 3 ? {} : { height: 10 + i }) }, geometry: { type: "Polygon", coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] } }));
}
const fifo = path.join(tmp, "in.fifo"); execFileSync("mkfifo", [fifo]);
const src = path.join(tmp, "in.geojsonl"); fs.writeFileSync(src, rows.join("\n") + "\n");
spawn("sh", ["-c", `sleep 1; cat "${src}" > "${fifo}"`], { stdio: "ignore", detached: true }).unref();   // 別の手が後から流す（本番の cat 帯… > fifo と同じ）
const bake = execFileSync(process.execPath, [path.join(SCRIPTS, "bake-healpix-osm.mjs"), `--mixed=${fifo}`, "--only=buildings", "--whole=buildings", "--min-order=12", `--out=${out}`, "--jobs=2", "--tile-list-inline=1"], { encoding: "utf8", timeout: 120000 });
const m = /採った (\d+) 件/.exec(bake.split("読み終わり")[1] ?? "");
ok(m && +m[1] === 60, `FIFO を読み切る（採った ${m?.[1]} 棟／60）`);
const idx = JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8"));
ok(idx.tileList === "tiles.txt" && typeof idx.tiles === "number" && idx.tiles > 1, `目録：一覧は tiles.txt（${idx.tiles} 枚）`);
const list = (await readTileList(out, idx));
ok(list.length === idx.tiles && list.every(r => fs.existsSync(path.join(out, r))), "tiles.txt の全行がタイルのファイル");

// 1b. 入口が違っても同じタイル（バイト列まで）：普通のファイル（同期読み）・標準入力（--mixed=-＝overture-buildings.py --out=- から 1 本の管）
{
	const tree = dir => list.map(r => r + ":" + fs.readFileSync(path.join(dir, r)).toString("base64")).join("\n"), want = tree(out);
	for (const [name, mixed, io] of [["ファイル", src, {}], ["標準入力（--mixed=-）", "-", { input: fs.readFileSync(src) }]]) {
		const o = path.join(tmp, "tiles-" + (mixed === "-" ? "stdin" : "file"));
		execFileSync(process.execPath, [path.join(SCRIPTS, "bake-healpix-osm.mjs"), `--mixed=${mixed}`, "--only=buildings", "--whole=buildings", "--min-order=12", `--out=${o}`, "--jobs=2"], { encoding: "utf8", timeout: 120000, stdio: ["pipe", "pipe", "pipe"], ...io });
		const i2 = JSON.parse(fs.readFileSync(path.join(o, "index.json"), "utf8"));
		ok(Array.isArray(i2.tiles) && i2.tiles.join() === list.join() && tree(o) === want, `${name}から焼いても FIFO と同じタイル（${i2.tiles.length} 枚・バイト列まで・一覧は数の順）`);
	}
}

// 2. 束ねる（tiles.txt から）
const p1 = execFileSync(process.execPath, [path.join(SCRIPTS, "pack-healpix-pmtiles.mjs"), `--in=${out}`, `--out=${pm}`, "--verify=50"], { encoding: "utf8" });
const ip = JSON.parse(fs.readFileSync(path.join(pm, "index.json"), "utf8"));
ok(ip.tiles === idx.tiles && ip.faces.reduce((s, f) => s + f.tiles, 0) === idx.tiles && !/違い [1-9]/.test(p1), `束ね：tiles.txt の ${idx.tiles} 枚を面 ${ip.faces.map(f => f.face).join(",")} に束ねて読み戻しが合う`);

// 3. --mlt（mlt が無ければ飛ばす）
let haveMlt = true; try { execFileSync("mlt", ["--version"], { stdio: "ignore" }); } catch { haveMlt = false; }
if (!haveMlt) console.log("- mlt（Rust の CLI）が無い＝--mlt の検定は飛ばす");
else {
	const pmM = path.join(tmp, "pm-mlt");
	execFileSync(process.execPath, [path.join(SCRIPTS, "pack-healpix-pmtiles.mjs"), `--in=${out}`, `--out=${pmM}`, "--verify=50", "--mlt"], { stdio: "pipe" });
	const im = JSON.parse(fs.readFileSync(path.join(pmM, "index.json"), "utf8"));
	ok(im.format === "mlt" && im.tiles === idx.tiles, "--mlt：目録は format mlt・同じ枚数");
	for (const f of im.faces) {
		const h = Buffer.alloc(127), fd = fs.openSync(path.join(pmM, f.file), "r"); fs.readSync(fd, h, 0, 127, 0); fs.closeSync(fd);
		ok(h[99] === 6 && h[98] === 2 && Number(h.readBigUint64LE(72)) === f.tiles, `--mlt：${f.file} は tile type 6・タイルは gzip・${f.tiles} 枚`);
	}
	ok(!fs.readdirSync(pmM).some(n => n.endsWith(".mvt.pmtiles")), "--mlt：MVT の仮の束は消える");
}
fs.rmSync(tmp, { recursive: true, force: true });
if (fails) { console.error(`${fails} 件 失敗`); process.exit(1); }
console.log("全部 OK");
