// 鉄塔と径間の焼き（scripts/lib/power3d.mjs）：折れ曲がりに鉄塔を足す・真っすぐな所には足さない・同じ線のずれは二重にしない
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { power3d, bendsOf, clearSpan, CLEAR_M } from "../scripts/lib/power3d.mjs";
let fail = 0;
const ok = (n, c, note = "") => { if (!c) fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${note ? "  " + note : ""}`); };
const LON = 139, LAT = 36, KX = 111320 * Math.cos(LAT * Math.PI / 180), KY = 110950, ll = (x, y) => [LON + x / KX, LAT + y / KY];   // m → 経緯度
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "power3d-"));
const run = async (nodes, ways, gsi = [], height = null, gsiOnly = false) => {
	const f = path.join(dir, "p.opl"), used = new Set();
	fs.writeFileSync(f, [...nodes.map(([id, x, y, t = ""]) => { const p = ll(x, y); used.add(id); return `n${id} v1 dV c0 t i0 u T${t} x${p[0].toFixed(7)} y${p[1].toFixed(7)}`; }),
		...ways.map(([id, ns, t = "power=line,voltage=154000"]) => `w${id} v1 dV c0 t i0 u T${t} N${ns.map(n => "n" + n).join(",")}`)].join("\n") + "\n");
	const r = await power3d({ opl: f, height, gsiOnly, gsiLines: gsi.map(P => ({ type: "Feature", properties: { power: "line", voltage: "66000" }, geometry: { type: "LineString", coordinates: P.map(q => ll(...q)) } })) });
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
	const yard = await run([[1, 0, 0, T], [2, 300, 0], [3, 300, 80], [4, 360, 80], [5, 360, 160], [6, 420, 160]], [[1, [1, 2, 3, 4]], [2, [4, 5, 6]], [3, [3, 5, 6], "power=line,line=busbar"]]);
	ok("変電所の構内（最後の鉄塔から先・鉄塔の無い way・母線）の折れ点には足さない", yard.towers.length === 1 && yard.stats.bendOsm === 0);
	const e = await run([[1, 0, 0, T], [2, 300, 0, T], [3, 400, 0]], [[1, [1, 2, 3]]]);
	ok("OSM：どことも分け合わない端（変電所など）には足さない", e.towers.length === 2 && e.spans.length === 1);
}
{
	const N = [[1, 0, 0, T], [2, 300, 0, T], [3, 600, 0, T], [4, 300, 300, T]], live = [1, [2, 4]], gsi = [[[0, 5], [600, 5]]];
	const g = await run(N, [live, [2, [1, 2, 3], "power=line,voltage=66000,demolished:power=line"]], gsi);
	ok("撤去の印がある線：電線も、その線だけの鉄塔も出さない・ほかの線と分け合う鉄塔は残る", g.spans.length === 1 && g.towers.length === 2 && g.stats.gone.join() === "2" && g.stats.goneTowers === 2 && g.stats.gsiWays === 0, JSON.stringify([g.towers.length, g.spans.length]));
	const d = await run(N, [live, [2, [1, 2, 3], "power=line,voltage=66000,disused=yes"]]);
	ok("廃線（撤去の印なし）：今まで通り、鉄塔は立てて電線は張らない", d.spans.length === 1 && d.towers.length === 4);
}
{
	const osm = [[1, 0, 0, T], [2, 300, 0, T]], w = [[1, [1, 2]]];
	const r = await run(osm, w, [[[0, 5], [300, 5], [600, 5], [900, 400], [1200, 400]]], null, true);
	ok("地理院の線だけの続き：折れ点と端に足して、在る鉄塔へつなぐ", r.stats.gsiWays === 1 && r.towers.length === 5 && r.spans.length === 4, JSON.stringify([r.towers.length, r.spans.length]));
	ok("つながりが切れない＝径間の端はどれも鉄塔", r.spans.every(s => s.geometry.coordinates.every(c => r.towers.some(t => t.geometry.coordinates.join() === c.join()))));
	ok("片端がどこにもつながらない地理院の線だけの区間は、既定では張らず km を数える", await run(osm, w, [[[0, 5], [300, 5], [600, 5], [900, 400], [1200, 400]]]).then(q => q.stats.gsiWays === 0 && q.stats.gsiOnlyKm === 1 && q.towers.length === 2));
	const pl = await run([[1, 0, 0, T], [2, 50, 20, "power=pole"], [3, 100, 25, "power=pole"], [4, 200, 0, T]], [[1, [1, 2, 3, 4], "power=line,voltage=66000"]]);
	const ph = await run([[1, 0, 0, T], [2, 100, 20, "power=pole"], [3, 200, 0, T]], [[1, [1, 2, 3]]]);
	ok("154 kV の線の途中の柱は、低くせず電圧の高さ", ph.towers.length === 3 && ph.towers.every(t => t.properties.h === 45));
	ok("鉄塔の間の柱：低い支えとしてそのまま通る", pl.stats.pole === 2 && pl.spans.length === 3 && pl.towers.filter(t => t.properties.h === 15).length === 2);
	const d = await run(osm, w, [[[0, 80], [300, 80]]]);
	ok("同じ向きの径間が 80 m 横にある線は足さない（二重にしない）", d.stats.gsiWays === 0 && d.towers.length === 2 && d.spans.length === 1);
	const g = await run([[1, 0, 0, T], [2, 2000, 0, T]], [[1, [1, 2]]], [[[0, 5], [700, 300], [1400, 300], [2000, 5]]], () => 100);
	ok("OSM の鉄塔が 2 km 離れ、地理院の線が曲がって結ぶ所：曲がる方だけで張る（直線でもう 1 本張らない）", g.stats.gsiWays === 1 && g.spans.every(s => s.geometry.coordinates.some(c => c[1] > LAT + 100 / KY)) && g.spans.length === g.towers.length - 1, JSON.stringify([g.towers.length, g.spans.length]));
	const l = await run(osm, w, [[[5000, 5000], [8000, 5000]]], null, true);
	ok("3 km まっすぐな線：径間の上限を超えるので張らず、数を返す", l.spans.length === 1 && l.stats.gsiTooLong === 1);
}
{   // 電線が地面より低くなる＝鉄塔が抜けている（Kenji 2026-12-26）
	const n2 = (L, t = "") => [[1, 0, 0, T + t], [2, L, 0, T + t]], w = [[1, [1, 2]]], x = lon => (lon - LON) * KX, hill = (h, r) => lon => 100 + h * Math.max(0, 1 - Math.abs(x(lon) - 300) / r);
	const flat = await run(n2(300), w, [], () => 100), far = await run(n2(1100), w, [], () => 100), over = await run(n2(3000), w, [], () => 100);
	ok("平地の 300 m はそのまま", flat.stats.missing === 0 && flat.spans.length === 1 && flat.spans[0].properties.s === undefined);
	ok("平地の 1,100 m は途中に 1 基足す・3 km も足して全部つながる", far.stats.missing === 1 && far.spans.length === 2 && over.spans.length === over.towers.length - 1 && over.stats.tooLong === 0, `${far.stats.missing}・${over.stats.missing}`);
	const r = await run(n2(600), w, [], hill(40, 200)), m = r.towers.find(t => !/^(0|600)$/.test(String(Math.round(x(t.geometry.coordinates[0])))));
	ok("尾根：足す鉄塔は尾根の上", r.stats.missing === 1 && Math.abs(x(m.geometry.coordinates[0]) - 300) <= 30 && r.stats.stillLow === 0);
	const sn = await run(n2(600), w, [[[0, 0], [300, 38], [600, 0]]], hill(40, 200)), ms = sn.towers.map(t => (t.geometry.coordinates[1] - LAT) * KY).filter(y => y > 1);
	ok("足す所は、同じ向きの地理院の線の上へ寄せる", sn.stats.missing === 1 && sn.stats.missingGsi === 1 && ms.length === 1 && ms[0] > 30, String(ms));
	ok("海の上には足さない", (await run(n2(1100), w, [], () => 0)).stats.missing === 0);
	ok("谷を渡る径間には足さず、たるみも減らさない", (await run(n2(1000), w, [], lon => x(lon) > 100 && x(lon) < 900 ? 20 : 100)).stats.missing === 0 && clearSpan(130, 130, 800, [60, 20, 60]).lack === 0 && clearSpan(130, 130, 800, [60, 20, 60]).sag === 0.035);
	const near = await run(n2(550), w, [], () => 100);
	ok("地面すれすれ（足すほどではない）はたるみを減らして 8 m 離す", near.stats.missing === 0 && near.spans[0].properties.s < 35 && near.spans[0].properties.s / 1000 * 550 <= 45 * 0.59 - CLEAR_M + 1e-6, String(near.spans[0].properties.s));
	const sh = await run([[1, 0, 0, T], [2, 150, 0, T]], w, [], lon => Math.abs(x(lon) - 75) < 40 ? 135 : 100);
	ok("短くて足せない径間は両端を高くする・OSM の高さがある鉄塔は変えない", sh.stats.missing === 0 && sh.stats.lifted === 2 && (await run([[1, 0, 0, T + ",height=30"], [2, 150, 0, T + ",height=30"]], w, [], lon => Math.abs(x(lon) - 75) < 40 ? 135 : 100)).towers.every(t => t.properties.h === 30));
}
fs.rmSync(dir, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
