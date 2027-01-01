// t-osm-building-height: OSM の建物の高さ（2026-12-02・本人「OSM の建物も高さを出せるように」）。
// 守るもの＝①タグ → 高さ（height・単位・building:levels × 3 m・min_height・誤記を捨てる）②MVT の器を通っても数のまま ③押し出し：heightKey が在る棟はその高さ・無い棟は既定・min_height の棟は下端から上だけ＋底
// node tests/osm-building-height.mjs
import { osmMeters, osmBuildingHeight, encodeHpxVt } from "../src/healpixvt.ts";
import { hpxToTileFrame } from "../src/tilegrid.ts";
import { buildHpxTilePayload } from "../src/tilepayload.ts";
import { decodeMVT } from "../src/decode.ts";
import { lonLatToNest } from "../src/healpix.ts";
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
ok(osmMeters("12") === 12 && osmMeters("12.5 m") === 12.5 && osmMeters("12,5") === 12.5 && Math.abs(osmMeters("40 ft") - 12.192) < 1e-9 && Math.abs(osmMeters("40'") - 12.192) < 1e-9, "長さ：m・小数・カンマ・フィート");
ok(Number.isNaN(osmMeters("high")) && Number.isNaN(osmMeters(undefined)) && Number.isNaN(osmMeters("3 floors")), "読めない値は NaN");
ok(eq(osmBuildingHeight({ building: "yes", height: "634" }), { height: 634 }), "height をそのまま");
ok(eq(osmBuildingHeight({ building: "yes", "building:levels": "5" }), { height: 15 }), "階数 × 3 m");
ok(eq(osmBuildingHeight({ "building:levels": "5", "roof:levels": "1" }), { height: 18 }), "屋根の階も足す");
ok(eq(osmBuildingHeight({ height: "20.3", "building:levels": "2" }), { height: 20.5 }), "height が階数より優先・0.5 m 刻み");
ok(eq(osmBuildingHeight({ height: "30", min_height: "10" }), { height: 30, min_height: 10 }) && eq(osmBuildingHeight({ height: "30", "building:min_level": "2" }), { height: 30, min_height: 6 }), "浮いている部分の下端（min_height・building:min_level）");
ok(eq(osmBuildingHeight({ building: "yes" }), {}) && eq(osmBuildingHeight({ height: "0" }), {}) && eq(osmBuildingHeight({ height: "5000" }), {}) && eq(osmBuildingHeight({ height: "10", min_height: "12" }), { height: 10 }), "分からない・0・1 km 超・下端が屋根より上＝持たない");
// 押し出し：同じ四角を 3 棟（高さ 50 m・高さなし・高さ 30 m で下端 10 m）
const ORDER = 12, npix = lonLatToNest(139.7, 35.68, ORDER), sq = (x0, y0) => [[x0, y0], [x0 + 200, y0], [x0 + 200, y0 + 200], [x0, y0 + 200]];
const mvt = encodeHpxVt([{ name: "buildings", features: [
	{ type: "polygon", parts: [sq(500, 500)], props: osmBuildingHeight({ height: "50" }) },
	{ type: "polygon", parts: [sq(1500, 500)], props: {} },
	{ type: "polygon", parts: [sq(2500, 500)], props: osmBuildingHeight({ height: "30", min_height: "10" }) }] }]);
const dec = decodeMVT(mvt);
ok(dec.buildings.features[0].props.height === 50 && dec.buildings.features[2].props.min_height === 10 && dec.buildings.features[1].props.height === undefined, "MVT の器を通っても数のまま");
const build = schema => buildHpxTilePayload(hpxToTileFrame(decodeMVT(mvt)), { order: ORDER, npix }, { layers: [], schema }, { bldMinZ: 14 }).buildings;
const R = 6371008.8, zs = b => { const s = new Set(); for (let i = 2; i < b.pos.length; i += 3) s.add(Math.round(b.pos[i] * R * 10) / 10); return [...s].sort((a, c) => a - c); };
const withKey = build({ buildings: { layer: "buildings", defaultHeight: 10, heightKey: "height", minHeightKey: "min_height" } }), noKey = build({ buildings: { layer: "buildings", defaultHeight: 10 } });
ok(eq(zs(noKey), [0, 10]), `申告なし＝全部 10 m（今まで通り・${zs(noKey)}）`);
ok(eq(zs(withKey), [0, 10, 30, 50]), `heightKey＝50 m・既定 10 m・30 m（下端 10 m）（${zs(withKey)}）`);
ok(withKey.pos.length / 3 === noKey.pos.length / 3 + 6, "下端のある棟だけ底の面（三角形 2 枚）が増える");
// 下端のある棟（3 棟目）の頂点に高さ 0 が無い
{ const n3 = noKey.pos.length / 3 / 3, tail = withKey.pos.subarray(n3 * 2 * 3); let min = Infinity; for (let i = 2; i < tail.length; i += 3) min = Math.min(min, tail[i] * R); ok(Math.abs(min - 10) < 0.05, `下端のある棟は地面まで壁を下ろさない（最も低い頂点 ${min.toFixed(1)} m）`); }
// 高さの記録が無い小さな棟（2027-01-02）：5.8 m 角（約 34 m²）は 3 m・11.6 m 角は 10 m のまま・高さの記録があれば広さに依らない
{ const { SMALL_BUILDING, assumedHeight } = await import("../src/bldheight.ts");
	const q = (x0, n) => [[x0, 500], [x0 + n, 500], [x0 + n, 500 + n], [x0, 500 + n]], small = v => decodeMVT(encodeHpxVt([{ name: "buildings", features: v.map(([n, props], i) => ({ type: "polygon", parts: [q(500 + i * 400, n)], props })) }]));
	const S = { buildings: { layer: "buildings", defaultHeight: 10, ...SMALL_BUILDING, heightKey: "height" } }, run = (v, sch = S) => zs(buildHpxTilePayload(hpxToTileFrame(small(v)), { order: ORDER, npix }, { layers: [], schema: sch }, { bldMinZ: 14 }).buildings);
	ok(eq(run([[15, {}]]), [0, 3]) && eq(run([[30, {}]]), [0, 10]), "高さの記録が無い棟：50 m² 未満は 3 m・広い棟は 10 m");
	ok(eq(run([[15, { height: 8 }]]), [0, 8]), "小さくても高さの記録があればその高さ");
	ok(eq(run([[15, {}]], { buildings: { layer: "buildings", defaultHeight: 10 } }), [0, 10]), "申告の無いソースは今まで通り");
	ok(assumedHeight(SMALL_BUILDING, () => 50) === 10 && assumedHeight(SMALL_BUILDING, () => 49.9) === 3, "境は 50 m²"); }
process.exit(fails ? 1 : 0);
