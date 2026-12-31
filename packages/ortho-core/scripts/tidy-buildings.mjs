#!/usr/bin/env node
// もう焼いてある建物の束（MLT・面ごとの PMTiles）を、焼き直さずに、形を変えずに小さくする（2026-12-31 Kenji「世界中の建物のMLTを形を変えずにシンプル化したい」）。
//   HPX_AUTHALIC=1 node packages/ortho-core/scripts/tidy-buildings.mjs --in=<束の置き場（index.json と face*.pmtiles）> --out=<別の置き場> [--faces=0,3] [--doubles] [--jobs=<働き手の数>]
//     --doubles＝同じ場所に二重に入っている立体の棟も外す（1 升の中だけ・見た目は変わらない棟だけ）。外した棟の一覧を <out>/doubles-face{f}.json に残す
//   新しく焼く時は pack-healpix-pmtiles.mjs と assemble-face.mjs が同じ整えをする（この台本は要らない）
import fs from "node:fs";
import path from "node:path";
import { tidyFace, tidyLine } from "./lib/tidy-buildings.mjs";
import { hpxLatMismatch } from "../src/healpix.ts";

const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3), IN = opt("in"), OUT = opt("out"), doubles = process.argv.includes("--doubles");
if (!IN || !OUT || path.resolve(IN) === path.resolve(OUT)) { console.error("--in= と、それとは別の --out= が要ります"); process.exit(2); }
const idx = JSON.parse(fs.readFileSync(path.join(IN, "index.json"), "utf8")), bad = hpxLatMismatch(idx.lat, idx.ellipsoid); if (bad) { console.error(`${bad}（HPX_AUTHALIC=1 を付ける・外すで合わせる）`); process.exit(1); }
if (idx.format !== "mlt" || idx.parts) { console.error("面ごとの MLT の束だけ（升ごとに分けた束は、分ける前の束を整えてから split-healpix-parts）"); process.exit(1); }
const only = opt("faces")?.split(",").map(Number); fs.mkdirSync(OUT, { recursive: true }); const faces = [];
for (const f of idx.faces) {
	if (only && !only.includes(f.face)) continue; const t0 = Date.now(), r = await tidyFace(path.join(IN, f.file), path.join(OUT, f.file), { doubles, ...(opt("jobs") ? { jobs: +opt("jobs") } : {}), log: s => process.stdout.write(`\r  面 ${f.face}：${s}   `) });
	if (doubles) fs.writeFileSync(path.join(OUT, `doubles-face${f.face}.json`), JSON.stringify(r.gone)); faces.push({ ...f, tiles: r.tiles, bytes: r.after }); console.log(`\r  面 ${f.face}：${tidyLine(r)}・${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
}
const total = k => faces.reduce((s, f) => s + f[k], 0); fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ ...idx, made: new Date().toISOString(), faces, tiles: total("tiles"), bytes: total("bytes") }) + "\n");
