// t-infra-bake: 日本だけの「索道と送電線」の束（2026-12-25・Kenji「V2 にあったロープウェイ・リフト（地理院）と高圧線・鉄塔（OSM）をまとめる」）。
// bake-healpix-osm.mjs --gsi=<地理院> --mixed=<OSM の送電線と鉄塔> --only=aerialways,power で 1 つの束に焼く。
// 守るもの＝(1) 地理院の RailCL の 索道 → 層 aerialways（鉄道の roads には入らない）(2) OSM の power=line・minor_line → 層 power の線・power=tower → 点
// (3) 電圧は kV の一番高い値 (4) replaces は空（基図の層を置き換えない）(5) --only に power が無い焼き（基図）には送電線が混ざらない (6) 出典に地理院と OSM
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { encodeHpxVt } from "../src/healpixvt.ts";
import { decodeMVT } from "../src/decode.ts";
import { writePMTiles } from "../../geopbf/src/convert/pmtiles.ts";
import { classifyGsi, gsiZoomFor, gsiTileRange } from "../scripts/lib/gsi-vt.mjs";

let fails = 0;
const ok = (c, m) => { console.log(`${c ? "ok  " : "FAIL"} ${m}`); if (!c) fails++; };
const BOX = [138.84, 36.90, 138.86, 36.92], EXT = 4096;   // 苗場のあたり（合成）
const merc = (lon, lat, z) => { const n = 2 ** z, s = Math.sin(lat * Math.PI / 180); return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };

ok(classifyGsi("RailCL", { vt_rtcode: "索道" }, "LineString")?.layer === "aerialways", "RailCL の索道 → aerialways");
ok(classifyGsi("RailCL", { vt_rtcode: "JR" }, "LineString")?.layer === "roads", "RailCL の JR は今まで通り roads");

const lift = [[138.842, 36.905], [138.858, 36.915]], rail = [[138.842, 36.902], [138.858, 36.902]];
const tiles = [];
for (let k = 8; k <= 12; k += 2) {
	const { z } = gsiZoomFor(k), r = gsiTileRange(BOX, z);
	for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
		const local = ([lon, lat]) => { const [gx, gy] = merc(lon, lat, z); return [Math.round((gx - x) * EXT), Math.round((gy - y) * EXT)]; };
		tiles.push({ z, x, y, data: encodeHpxVt([{ name: "RailCL", extent: EXT, features: [
			{ type: "line", parts: [lift.map(local)], props: { vt_rtcode: "索道", vt_code: 2801 } },
			{ type: "line", parts: [rail.map(local)], props: { vt_rtcode: "JR", vt_code: 2801 } },
		] }]) });
	}
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "infra-bake-")), pm = path.join(dir, "gsi.pmtiles"), out = path.join(dir, "out");
fs.writeFileSync(pm, await writePMTiles(tiles, {}, { tileType: 1, compression: "gzip" }));
// OSM（osmium export の形＝properties にタグ）：送電線・配電線・地下の線（採らない）・鉄塔・電柱（採らない）
const F = (properties, geometry) => JSON.stringify({ type: "Feature", properties, geometry });
const osm = path.join(dir, "power.geojsonseq");
fs.writeFileSync(osm, [
	F({ power: "line", voltage: "275000;66000", name: "新潟幹線" }, { type: "LineString", coordinates: [[138.841, 36.91], [138.859, 36.91]] }),
	F({ power: "minor_line", voltage: "6600" }, { type: "LineString", coordinates: [[138.85, 36.901], [138.85, 36.919]] }),
	F({ power: "cable", voltage: "66000" }, { type: "LineString", coordinates: [[138.845, 36.901], [138.845, 36.919]] }),
	F({ power: "tower", height: "60", ref: "12" }, { type: "Point", coordinates: [138.85, 36.91] }),
	F({ power: "pole" }, { type: "Point", coordinates: [138.851, 36.911] }),
].join("\n") + "\n");
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/bake-healpix-osm.mjs");
const LOG = execFileSync(process.execPath, [SCRIPT, `--gsi=${pm}`, `--mixed=${osm}`, "--only=aerialways,power", `--box=${BOX.join(",")}`, "--min-order=8", "--step=2", "--order=12", `--out=${out}`, "--jobs=2", "--no-tunnel-portals"], { encoding: "utf8" });
if (process.env.INFRA_LOG) console.log(LOG);   // 焼きの記録を見る時
const idx = JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8"));
ok(idx.layers.slice().sort().join() === "aerialways,power", `層は aerialways と power だけ（${idx.layers}）`);
ok(Array.isArray(idx.replaces) && idx.replaces.length === 0, `replaces は空＝基図の層を置き換えない（${JSON.stringify(idx.replaces)}）`);
ok(/国土地理院/.test(idx.source) && /OpenStreetMap/.test(idx.source), `出典に地理院と OSM（${idx.source}）`);
const seen = {};
for (const rel of idx.tiles) {
	const k = +/^Norder(\d+)/.exec(rel)[1], t = decodeMVT(fs.readFileSync(path.join(out, rel))), o = seen[k] ??= { lift: 0, rail: 0, line: 0, minor: 0, tower: 0, pole: 0, cable: 0, kv: new Set(), h: new Set() };
	for (const f of t.aerialways?.features ?? []) if (f.props.kind === "aerialway") o.lift++;
	o.rail += t.roads?.features.length ?? 0;
	for (const f of t.power?.features ?? []) {
		if (f.props.kind === "line") { o.line++; o.kv.add(f.props.voltage); }
		if (f.props.kind === "minor_line") o.minor++;
		if (f.props.kind === "tower") { o.tower++; o.h.add(f.props.height); }
		if (f.props.kind === "pole") o.pole++;
		if (f.props.kind === "cable") o.cable++;
	}
}
ok(Object.keys(seen).map(Number).sort((a, b) => a - b).join() === "8,10,12", `段は 8・10・12（${Object.keys(seen)}）`);
ok([8, 10, 12].every(k => seen[k]?.lift > 0 && seen[k].rail === 0), "索道はどの段にも・鉄道（JR）は入らない");
ok(seen[8]?.line > 0 && seen[8].minor === 0 && seen[10]?.minor > 0, "送電線は Norder 8 から・配電線は 10 から");
ok([...(seen[8]?.kv ?? [])].join() === "275", `電圧は一番高い値の kV（${[...(seen[8]?.kv ?? [])]}）`);
ok(seen[12]?.tower === 1 && !seen[10]?.tower && [...seen[12].h].join() === "60", "鉄塔は Norder 12 にだけ・高さ 60 m");
ok(Object.values(seen).every(o => o.pole === 0 && o.cable === 0), "電柱と地下の線は入らない");
// 基図の焼き（--only に power が無い）に送電線は混ざらない
const outB = path.join(dir, "base");
execFileSync(process.execPath, [SCRIPT, `--mixed=${osm}`, "--only=roads,water", "--min-order=8", "--order=12", `--out=${outB}`, "--jobs=1", "--no-tunnel-portals"], { encoding: "utf8" });
const idxB = JSON.parse(fs.readFileSync(path.join(outB, "index.json"), "utf8"));
ok(!(idxB.layers ?? []).includes("power"), `基図の焼きに power の層は無い（${idxB.layers}）`);
fs.rmSync(dir, { recursive: true, force: true });
if (fails) { console.error(`${fails} 件失敗`); process.exit(1); }
console.log("t-infra-bake: all ok");
