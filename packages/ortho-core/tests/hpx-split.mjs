// 建物を基図の束から分ける（scripts/split-healpix-pmtiles.mjs・2026-12-05）：小さな面の束を作り、分けて、層のバイト列が元と同じか・読み口で重ねると元と同じ層か
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { encodeHpxVt } from "../src/healpixvt.ts";
import { lonLatToNest, cellOf } from "../src/healpix.ts";
import { mvtLayers, openPm } from "../scripts/split-healpix-pmtiles.mjs";

let fails = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) fails++; };
const HERE = path.dirname(fileURLToPath(import.meta.url)), SCRIPTS = path.join(HERE, "../scripts");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hpx-split-")), tiles = path.join(tmp, "tiles"), pm = path.join(tmp, "pm"), base = path.join(tmp, "base"), bld = path.join(tmp, "bld");

// 東京の周りの段 10〜12 のタイル：段 12 の半分に建物・1 枚は建物だけ・段 10 は道だけ
const sq = [[[100, 100], [200, 100], [200, 200], [100, 200], [100, 100]]];
const line = [[[0, 0], [4096, 4096]]];
const want = new Map(), list = [];
for (const z of [10, 11, 12]) {
	const c = lonLatToNest(139.767, 35.681, z);
	for (let k = 0; k < (z === 12 ? 8 : 2); k++) {
		const npix = c + k, layers = [];
		const onlyBld = z === 12 && k === 7;
		if (!onlyBld) layers.push({ name: "earth", features: [{ type: "Polygon", parts: sq, props: { kind: "earth" } }] }, { name: "roads", features: [{ type: "LineString", parts: line, props: { kind: "primary", name: `r${z}-${k}` } }] });
		if (z === 12 && k % 2 === 1) layers.push({ name: "buildings", features: [{ type: "Polygon", parts: sq, props: { height: 10 + k } }] });
		const rel = `Norder${z}/Dir${Math.floor(npix / 10000) * 10000}/Npix${npix}.mvt`, file = path.join(tiles, rel);
		fs.mkdirSync(path.dirname(file), { recursive: true }); const b = encodeHpxVt(layers); fs.writeFileSync(file, b);
		want.set(`${z}/${npix}`, b); list.push(rel);
	}
}
fs.writeFileSync(path.join(tiles, "index.json"), JSON.stringify({ made: "t0", source: "test", layers: ["earth", "roads", "buildings"], minOrder: 10, maxOrder: 12, extent: 4096, tiles: list, bytes: 0 }));
execFileSync(process.execPath, [path.join(SCRIPTS, "pack-healpix-pmtiles.mjs"), `--in=${tiles}`, `--out=${pm}`, "--verify=0"], { stdio: "pipe" });
const face = cellOf(10, lonLatToNest(139.767, 35.681, 10)).face;
fs.renameSync(path.join(pm, "index.json"), path.join(pm, `index-face${face}.json`));
const out = execFileSync(process.execPath, [path.join(SCRIPTS, "split-healpix-pmtiles.mjs"), `--in=${pm}`, `--base=${base}`, `--out=${bld}`, "--verify=100"], { encoding: "utf8" });
ok(/違い 0/.test(out), "分けた後の読み戻し（元の層＝基図の層＋建物の層）");

const ib = JSON.parse(fs.readFileSync(path.join(base, "index.json"), "utf8")), io = JSON.parse(fs.readFileSync(path.join(bld, "index.json"), "utf8"));
ok(ib.layers.join() === "earth,roads" && io.layers.join() === "buildings", "目録の層：基図は建物を抜いた層・建物の束は建物だけ");
ok(io.minOrder === 12 && io.maxOrder === 12 && ib.minOrder === 10 && ib.maxOrder === 12, "建物の束は段 12 だけ・基図は元の段のまま");
ok(io.faces[0].tiles === 4 && ib.faces[0].tiles === 11, "建物の束は建物のあるタイルだけ（4 枚）・基図は建物だけのタイルを持たない（11 枚）");
ok(ib.made !== "t0" && io.made !== "t0", "目録の made は新しい（読み口の ?v= が変わる）");

const rb = openPm(path.join(base, `face${face}.pmtiles`)), ro = openPm(path.join(bld, `face${face}.pmtiles`));
let same = 0, total = 0;
for (const [k, b] of want) {
	const [z, npix] = k.split("/").map(Number), c = cellOf(z, npix), orig = mvtLayers(Buffer.from(b));
	const got = [...(rb.getTile(z, c.ix, c.iy) ? mvtLayers(rb.getTile(z, c.ix, c.iy)) : []), ...(ro.getTile(z, c.ix, c.iy) ? mvtLayers(ro.getTile(z, c.ix, c.iy)) : [])];
	const sig = ls => ls.map(l => `${l.name}:${l.bytes.toString("hex")}`).sort().join("|");
	total++; if (sig(orig) === sig(got)) same++;
}
ok(same === total, `全部のタイル（${total} 枚）で基図＋建物＝元の層（バイト単位）`);
ok(rb.metadata.vector_layers.every(l => l.id !== "buildings") && ro.metadata.vector_layers.every(l => l.id === "buildings") && ro.metadata.healpix?.scheme === "healpix-face", "メタ：層の一覧を分け、healpix の約束はそのまま");
rb.close(); ro.close();

// 同じ面をもう 1 度＝済み（飛ばす）
const again = execFileSync(process.execPath, [path.join(SCRIPTS, "split-healpix-pmtiles.mjs"), `--in=${pm}`, `--base=${base}`, `--out=${bld}`], { encoding: "utf8" });
ok(/済み/.test(again), "済んだ面は飛ばす");
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : "all passed"); process.exit(fails ? 1 : 0);
