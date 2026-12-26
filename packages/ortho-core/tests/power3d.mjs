// 鉄塔と径間の焼き（scripts/lib/power3d.mjs）：折れ曲がりに鉄塔を足す・真っすぐな所には足さない・同じ線のずれは二重にしない
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { power3d, bendsOf, clearSpan, CLEAR_M } from "../scripts/lib/power3d.mjs";
let fail = 0;
const ok = (n, c, note = "") => { if (!c) fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${note ? "  " + note : ""}`); };
const LON = 139, LAT = 36, KX = 111320 * Math.cos(LAT * Math.PI / 180), KY = 110950, ll = (x, y) => [LON + x / KX, LAT + y / KY];   // m → 経緯度
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "power3d-"));
const run = async (nodes, ways, gsi = [], height = null) => {
	const f = path.join(dir, "p.opl"), used = new Set();
	fs.writeFileSync(f, [...nodes.map(([id, x, y, t = ""]) => { const p = ll(x, y); used.add(id); return `n${id} v1 dV c0 t i0 u T${t} x${p[0].toFixed(7)} y${p[1].toFixed(7)}`; }),
		...ways.map(([id, ns, t = "power=line,voltage=154000"]) => `w${id} v1 dV c0 t i0 u T${t} N${ns.map(n => "n" + n).join(",")}`)].join("\n") + "\n");
	const r = await power3d({ opl: f, height, gsiLines: gsi.map(P => ({ type: "Feature", properties: { power: "line", voltage: "66000" }, geometry: { type: "LineString", coordinates: P.map(q => ll(...q)) } })) });
	return { ...r, towers: r.features.filter(x => x.properties.power === "tower"), spans: r.features.filter(x => x.properties.power === "span") };
};
const T = "power=tower";
ok("折れ点の拾い：3 m のふらつきは残さない・50 m の角は残す", bendsOf([ll(0, 0), ll(100, 28), ll(200, 50), ll(300, 0)], 5).join() === "0,2,3");
{
	const r = await run([[1, 0, 0, T], [2, 200, 80], [3, 400, 0, T], [4, 600, 2], [5, 800, 0, T]], [[1, [1, 2, 3, 4, 5]]]);
	ok("OSM：曲がる節点（80 m）に足し、まっすぐな途中の節点（2 m）には足さない", r.stats.bendOsm === 1 && r.towers.length === 4 && r.spans.length === 3);
	ok("足した鉄塔も高さ・腕・電線を持つ", r.towers.every(t => t.properties.h === 45 && t.properties.wire === 1));
}
{
	const r = await run([[1, 0, 0, T], [2, 300, 0], [3, 600, 0, T], [4, 300, 300, T]], [[1, [1, 2]], [2, [2, 3]], [3, [2, 4]]]);
	ok("OSM：way どうしが分け合う端の節点に足す＝3 本がつながる", r.stats.bendOsm === 1 && r.spans.length === 3);
	const e = await run([[1, 0, 0, T], [2, 300, 0, T], [3, 400, 0]], [[1, [1, 2, 3]]]);
	ok("OSM：どことも分け合わない端（変電所など）には足さない", e.towers.length === 2 && e.spans.length === 1);
}
{
	const osm = [[1, 0, 0, T], [2, 300, 0, T]], w = [[1, [1, 2]]];
	const r = await run(osm, w, [[[0, 5], [300, 5], [600, 5], [900, 400], [1200, 400]]]);
	ok("地理院の線だけの続き：折れ点と端に足して、在る鉄塔へつなぐ", r.stats.gsiWays === 1 && r.towers.length === 5 && r.spans.length === 4, JSON.stringify([r.towers.length, r.spans.length]));
	ok("つながりが切れない＝径間の端はどれも鉄塔", r.spans.every(s => s.geometry.coordinates.every(c => r.towers.some(t => t.geometry.coordinates.join() === c.join()))));
	const d = await run(osm, w, [[[0, 80], [300, 80]]]);
	ok("同じ向きの径間が 80 m 横にある線は足さない（二重にしない）", d.stats.gsiWays === 0 && d.towers.length === 2 && d.spans.length === 1);
	const l = await run(osm, w, [[[5000, 5000], [8000, 5000]]]);
	ok("3 km まっすぐな線：径間の上限を超えるので張らず、数を返す", l.spans.length === 1 && l.stats.gsiTooLong === 1);
}
{   // 電線は地面に潜らない
	const n2 = L => [[1, 0, 0, T], [2, L, 0, T]], w = [[1, [1, 2]]], x = lon => (lon - LON) * KX;
	const flat = await run(n2(300), w, [], () => 100), far = await run(n2(1100), w, [], () => 100);
	ok("平地の 300 m はそのまま・1,100 m はたるみを減らす", flat.spans[0].properties.s === undefined && far.spans[0].properties.s < 35 && far.stats.lifted === 0, String(far.spans[0].properties.s));
	const low = r => { const s = r.spans[0], h = r.towers[0].properties.h; return s.properties.s / 1000 * 1100 <= h * 0.59 - CLEAR_M + 1e-6; };
	ok("減らした後の一番下の電線は地面から 8 m 以上", low(far));
	const hill = await run(n2(600), w, [], lon => 100 + 30 * Math.max(0, 1 - Math.abs(x(lon) - 300) / 200));
	ok("途中が 30 m 高い尾根：両端の鉄塔を高くして越える", hill.stats.lifted === 2 && hill.stats.stillLow === 0 && hill.towers.every(t => t.properties.h > 45), String(hill.towers[0].properties.h));
	const tall = await run([[1, 0, 0, T + ",height=30"], [2, 600, 0, T + ",height=30"]], w, [], lon => 100 + 30 * Math.max(0, 1 - Math.abs(x(lon) - 300) / 200));
	ok("OSM の高さがある鉄塔は変えず、足りない径間を数える", tall.towers.every(t => t.properties.h === 30) && tall.stats.stillLow === 1);
	ok("谷を渡る径間はたるみを減らさない", clearSpan(130, 130, 800, [60, 20, 60]).lack === 0 && clearSpan(130, 130, 800, [60, 20, 60]).sag === 0.035);
}
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
