// t-infra-bake: 日本だけの「索道と送電線」の束（2026-12-25・Kenji「V2 にあったロープウェイ・リフト（地理院）と高圧線・鉄塔（OSM）をまとめる」）。
// bake-healpix-osm.mjs --gsi=<地理院> --mixed=<OSM の送電線と鉄塔> --only=aerialways,power で 1 つの束に焼く。
// 守るもの＝(1) 地理院の RailCL の 索道 → 層 aerialways（鉄道の roads には入らない）(2) OSM の power=line・minor_line → 層 power の線・power=tower → 点
// (3) 電圧は kV の一番高い値 (4) replaces は空（基図の層を置き換えない）(5) --only に power が無い焼き（基図）には送電線が混ざらない (6) 出典に地理院と OSM
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { encodeHpxVt, hpxTilePointLonLat } from "../src/healpixvt.ts";
import { decodeMVT } from "../src/decode.ts";
import { writePMTiles } from "../../geopbf/src/convert/pmtiles.ts";
import { classifyGsi, gsiZoomFor, gsiTileRange } from "../scripts/lib/gsi-vt.mjs";

let fails = 0;
const ok = (c, m) => { console.log(`${c ? "ok  " : "FAIL"} ${m}`); if (!c) fails++; };
const BOX = [138.84, 36.90, 138.86, 36.92], EXT = 4096;   // 苗場のあたり（合成）
const merc = (lon, lat, z) => { const n = 2 ** z, s = Math.sin(lat * Math.PI / 180); return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };

ok(classifyGsi("RailCL", { vt_rtcode: "索道" }, "LineString")?.layer === "aerialways", "RailCL の索道 → aerialways");
ok(["トンネル", "地下"].every(s => classifyGsi("RailCL", { vt_rtcode: "索道", vt_railstate: s }, "LineString") === null), "索道のトンネル・地下の区間は描かない");
ok(classifyGsi("RailCL", { vt_rtcode: "索道", vt_railstate: "橋・高架" }, "LineString")?.layer === "aerialways" && classifyGsi("RailCL", { vt_rtcode: "JR", vt_railstate: "トンネル" }, "LineString")?.props.is_tunnel, "地上に出る索道と、鉄道のトンネルは今まで通り");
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
// 鉄塔と径間の 3D（--power-opl・lib/power3d.mjs・2026-12-25）：つながり・上限・分岐の向き・廃線の印・2D の線の印 air
//   w1 500 kV：n1 ─(1.21 km＝張らない)─ n2 ─ n3 ─ n4・w3 154 kV：n3 ─ n7（n3＝分岐・向きは 500 kV の w1）・w2 66 kV の廃線：n5 ─ n6・n8＝どの way にも属さない
const N = { 1: [138.8405, 36.91], 2: [138.8541, 36.91], 3: [138.8571, 36.91], 4: [138.8591, 36.91], 5: [138.85, 36.915], 6: [138.853, 36.915], 7: [138.857, 36.905], 8: [138.845, 36.918] };
const opl = path.join(dir, "power.opl");
fs.writeFileSync(opl, [
	...Object.entries(N).map(([id, [x, y]]) => `n${id} v1 dV c0 t2025-01-01T00:00:00Z i0 u T${id === "2" ? "power=tower,height=60" : "power=tower"} x${x} y${y}`),
	"n9 v1 dV c0 t2025-01-01T00:00:00Z i0 u T x138.8473 y36.91",   // 鉄塔でない節点（飛ばす）
	"w1 v1 dV c0 t2025-01-01T00:00:00Z i0 u Tpower=line,voltage=500000,circuits=2 Nn1,n9,n2,n3,n4",
	"w2 v1 dV c0 t2025-01-01T00:00:00Z i0 u Tpower=line,voltage=66000,disused=yes Nn5,n6",
	"w3 v1 dV c0 t2025-01-01T00:00:00Z i0 u Tpower=line,voltage=154000 Nn3,n7",
].join("\n") + "\n");
const out3 = path.join(dir, "out3d");
const LOG3 = execFileSync(process.execPath, [SCRIPT, `--mixed=${osm}`, `--power-opl=${opl}`, "--only=power", `--box=${BOX.join(",")}`, "--min-order=8", "--step=2", "--order=12", `--out=${out3}`, "--jobs=2", "--no-tunnel-portals"], { encoding: "utf8" });
if (process.env.INFRA_LOG) console.log(LOG3);
const idx3 = JSON.parse(fs.readFileSync(path.join(out3, "index.json"), "utf8")), towers = [], spans = [], lines12 = [];
let coarseAir = 0;
for (const rel of idx3.tiles) {
	const [, k, n] = /^Norder(\d+)\/(?:Dir\d+\/)?Npix(\d+)/.exec(rel).map(Number), t = decodeMVT(fs.readFileSync(path.join(out3, rel)));
	const ll = (x, y) => Array.from(hpxTilePointLonLat(k, n, x, y, EXT));
	for (const f of t.power?.features ?? []) {
		const c = f.geom.coords;
		if (f.props.kind === "tower") towers.push({ ...f.props, p: ll(c[0], c[1]) });
		if (f.props.kind === "span") spans.push({ ...f.props, a: ll(c[0], c[1]), b: ll(c[c.length - 2], c[c.length - 1]), k });
		if (f.props.kind === "line" && k === 12) lines12.push(f.props);
		if (f.props.kind === "line" && k < 12 && f.props.air) coarseAir++;
	}
}
const m = (a, b) => Math.hypot((a[0] - b[0]) * 89300, (a[1] - b[1]) * 110950), at = q => towers.find(o => m(o.p, q) < 0.5);
ok(towers.length === 8 && towers.every(o => o.h > 0 && o.t >= 0 && o.n > 0 && o.az >= 0), `鉄塔 8 基に高さ・型・本数・向き（${towers.length}）`);
ok(spans.length === 3 && spans.every(s => s.k === 12), `径間は 3 本（n2─n3・n3─n4・n3─n7）・最も細かい段だけ（${spans.length}）`);
ok(spans.every(s => at(s.a) && at(s.b)), "径間の両端は鉄塔の点と同じ所（0.5 m 以内）＝点と線がつながる");
ok(!spans.some(s => (m(s.a, N[1]) < 1 || m(s.b, N[1]) < 1)), "1.2 km を超える径間（n1─n2）は張らない");
ok(!spans.some(s => m(s.a, N[5]) < 1 || m(s.b, N[5]) < 1) && at(N[5])?.wire === 0 && at(N[6])?.wire === 0 && at(N[8])?.wire === 0, "廃線（n5─n6）と孤立（n8）は立てるが張らない（wire 0）");
ok(Math.abs(at(N[3])?.az - Math.PI / 2) < 0.01 && at(N[3])?.t === 3, `分岐の n3 は 500 kV の w1 に直角（az ${at(N[3])?.az}・型 ${at(N[3])?.t}）`);
ok(at(N[2])?.h === 60 && at(N[3])?.h === 80 && at(N[7])?.h === 45, "高さ：OSM の height（60）・無ければ電圧から（500 kV 80・154 kV の端の n7 は 45）");
const s23 = spans.find(s => (m(s.a, N[2]) < 1 && m(s.b, N[3]) < 1) || (m(s.a, N[3]) < 1 && m(s.b, N[2]) < 1));
ok(s23 && s23.voltage === 500 && s23.n === 6 && s23.ha == null && s23.aza == null && s23.ga == null, "径間は電圧と本数だけ（circuits 2 → 6 本）・両端の属性は持たない（描く側が鉄塔から引く）");
ok(towers.every(o => Math.abs(o.az / (Math.PI / 64) - Math.round(o.az / (Math.PI / 64))) < 0.01 && o.az < Math.PI), "腕の向きは π/64 刻み（0 以上 π 未満）");
ok(lines12.some(p => p.air === 1) && lines12.some(p => !p.air) && coarseAir === 0, "2D の線：径間に沿う所だけ air 1（張らない所は 2D のまま）・粗い段には印を付けない");
// 基図の焼き（--only に power が無い）に送電線は混ざらない
const outB = path.join(dir, "base");
execFileSync(process.execPath, [SCRIPT, `--mixed=${osm}`, "--only=roads,water", "--min-order=8", "--order=12", `--out=${outB}`, "--jobs=1", "--no-tunnel-portals"], { encoding: "utf8" });
const idxB = JSON.parse(fs.readFileSync(path.join(outB, "index.json"), "utf8"));
ok(!(idxB.layers ?? []).includes("power"), `基図の焼きに power の層は無い（${idxB.layers}）`);
fs.rmSync(dir, { recursive: true, force: true });
if (fails) { console.error(`${fails} 件失敗`); process.exit(1); }
console.log("t-infra-bake: all ok");
