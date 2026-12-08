// t-gsi-bake: 地理院の最適化ベクトルタイル（メルカトル）→ EqualTiles の焼き（bake-healpix-osm.mjs --gsi・lib/gsi-vt.mjs）の検定。
// 守るもの＝(1) 層の決まり（RdCL→roads の kind・Anno→places・AdmBdry→boundaries）(2) Norder ごとに決まった z から取る
// (3) 縁取りで重なった分が二重にならない・タイルの枠で切った線がつながり直る (4) 建物は割らずに 1 枚に 1 回だけ (5) index.json の replaces。
// 合成の地理院タイル＝各タイルに「枠をはみ出したままの」形を入れる（本物の縁取りより厳しい）＝枠で切らないと二重になって落ちる。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { encodeHpxVt } from "../src/healpixvt.ts";
import { decodeMVT } from "../src/decode.ts";
import { writePMTiles } from "../../geopbf/src/convert/pmtiles.ts";
import { classifyGsi, gsiZoomFor, gsiFlagOk, gsiTileRange, gsiStitch } from "../scripts/lib/gsi-vt.mjs";
import { osmHeightIndex, osmHeightDir, plateauDir, gsiBuildingHeight, prepareOsmHeights, roofHeight } from "../scripts/lib/gsi-height.mjs";
import { osmBuildingHeight } from "../src/healpixvt.ts";
import { osmNameIndex } from "../scripts/lib/gsi-names.mjs";
import { hpxTilePointLonLat } from "../src/healpixvt.ts";
import { lonLatToNest } from "../src/healpix.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };

// 1. 層の決まり
ok(classifyGsi("RdCL", { vt_rdctg: "国道", vt_code: 2703 }, "LineString").props.kind === "highway" && classifyGsi("RdCL", { vt_rdctg: "国道", vt_code: 2703 }, "LineString").props.is_bridge, "RdCL 国道の橋 → roads highway・is_bridge");
ok(classifyGsi("RdCL", { vt_rdctg: "市区町村道等", vt_code: 2704, vt_rnkwidth: "5.5m-13m未満" }, "LineString").props.kind === "minor_road" && classifyGsi("RdCL", { vt_rdctg: "市区町村道等", vt_code: 2704 }, "LineString").props.is_tunnel, "RdCL 市区町村道のトンネル → minor_road・is_tunnel");
ok(classifyGsi("RdCL", { vt_rdctg: "市区町村道等", vt_code: 2701, vt_rnkwidth: "3m未満" }, "LineString").props.kind === "path" && classifyGsi("RdCL", { vt_rdctg: "その他", vt_code: 2731 }, "LineString").props.kind_detail === "steps", "細い道 → path・階段 → steps");
ok(classifyGsi("RailCL", { vt_rtcode: "地下鉄", vt_railstate: "地下" }, "LineString").props.kind_detail === "subway" && classifyGsi("RailCL", { vt_rtcode: "地下鉄", vt_railstate: "地下" }, "LineString").min === 9, "RailCL 地下鉄 → rail/subway・Norder 9 から");
ok(classifyGsi("Anno", { vt_code: 110, vt_text: "新宿区" }, "Point").props.kind === "suburb" && classifyGsi("Anno", { vt_code: 110, vt_text: "横浜市" }, "Point").props.kind === "city" && classifyGsi("Anno", { vt_code: 422, vt_text: "東京" }, "Point").props.kind === "station", "Anno → places（区＝suburb・市＝city・駅＝station）");
ok(["city", "city", "town", "city", "town"].every((k, i) => classifyGsi("Anno", { vt_code: [1301, 1302, 1303, 1401, 1402][i], vt_text: "福岡" }, "Point")?.props.kind === k), "引いた縮尺の都市名（1301〜1303・1401〜1402）を拾う");
ok(classifyGsi("Anno", { vt_code: 3214, vt_text: "小学校" }, "Point") === null && classifyGsi("Anno", { vt_code: 110 }, "Point") === null, "地図記号の注記・名前の無い注記は採らない");
ok(classifyGsi("AdmBdry", { vt_code: 1211 }, "LineString").layer === "boundaries" && classifyGsi("AdmBdry", { vt_code: 1221 }, "LineString") === null, "AdmBdry 都府県界 → boundaries・所属界は捨てる");
ok(classifyGsi("RvrCL", { vt_code: 5302 }, "LineString") === null && classifyGsi("Cntr", {}, "LineString") === null, "枯れ川・等高線は採らない");
ok(gsiZoomFor(4).z === 7 && gsiZoomFor(12).z === 15 && gsiZoomFor(13).z === 16 && gsiZoomFor(13).view === "hi" && gsiZoomFor(12).view === "lo", "Norder k ← z k＋3・Norder 13 は z16 の z17 の見え方");
ok(gsiFlagOk({ vt_flag17: 2 }, "hi") && !gsiFlagOk({ vt_flag17: 2 }, "lo") && !gsiFlagOk({ vt_flag17: 0 }, "hi") && gsiFlagOk({}, "lo"), "vt_flag17 の見え方");
ok(gsiFlagOk({ vt_flag17: 0 }, "hi", "RdCL") && gsiFlagOk({ vt_flag17: 0 }, "hi", "RailCL") && !gsiFlagOk({ vt_flag17: 2 }, "hi", "RdCL") && !gsiFlagOk({ vt_flag17: 0 }, "hi", "WA"), "道と鉄道の中心線は Norder 13 でも z16 以下の見え方（地理院の z17 は道を道路縁で描く）");

// 隣り合う 2 棟（壁を共有し、その壁が枠を横切る）はつながらない＝切り口の区間（両端）が一致する欠片だけつなぐ
{
	const F = 4096 * 4 * 1000, sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
	const g = gsiStitch([{ rings: [sq(F - 40, 0, F, 40)], props: { a: 1 } }, { rings: [sq(F, 0, F + 40, 40)], props: { a: 1 } }, { rings: [sq(F - 40, 40, F, 80)], props: { b: 1 } }, { rings: [sq(F, 40, F + 40, 80)], props: { b: 1 } }], 16, 4096);
	ok(g.length === 2 && g.every(x => x.parts === 2 && x.coords.length === 1), `壁を共有する隣の建物とはつながらない（${g.length} 棟・欠片 ${g.map(x => x.parts)}）`);
	// つないだ欠片は融けて 1 つの輪に＝枠の線の上の辺（つなぎ目）が残らない。穴のある欠片も
	const onSeam = c => c.some(r => r.some((q, i) => i && Math.abs(q[0] - (-180 + 360 * (F / 4 / 4096) / 2 ** 16)) < 1e-9 && Math.abs(r[i - 1][0] - q[0]) < 1e-12));
	ok(!g.some(x => onSeam(x.coords)) && g.every(x => x.coords[0].length === 5), `つないだ建物につなぎ目の辺が残らない（輪の点 ${g.map(x => x.coords[0].length)}）`);
	const ring = (x0, y0, x1, y1) => sq(x0, y0, x1, y1), hole = (x0, y0, x1, y1) => sq(x0, y0, x1, y1).reverse();
	const h = gsiStitch([{ rings: [ring(F - 40, 0, F, 40), hole(F - 30, 10, F - 20, 20)], props: {} }, { rings: [ring(F, 0, F + 40, 40)], props: {} }], 16, 4096);
	ok(h.length === 1 && h[0].coords.length === 2, `穴のある欠片も融けて外周 1・穴 1（輪 ${h[0]?.coords.length}）`);
}

// 建物の高さ：重なる OSM の建物の高さ（代表点を含む物・逆に OSM の代表点を含む物）→ 無ければ種別の仮の高さ
{
	const sq = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
	const ix = osmHeightIndex([[45, 0, sq(139.7000, 35.6900, 139.7010, 35.6910)], [8, 3, sq(139.7100, 35.6900, 139.7102, 35.6902)]]);
	const a = gsiBuildingHeight(ix, [sq(139.7002, 35.6902, 139.7008, 35.6908)], 3102);   // OSM の中にある地理院の建物
	const b = gsiBuildingHeight(ix, [sq(139.7099, 35.6899, 139.7105, 35.6905)], 3101);   // 地理院の方が大きい（OSM の代表点を含む）
	const c = gsiBuildingHeight(ix, [sq(139.7200, 35.6900, 139.7202, 35.6902)], 3103), d = gsiBuildingHeight(null, [sq(0, 0, 1, 1)], 9999);
	ok(a.height === 45 && a.height_src === "osm" && b.height === 8 && b.min_height === 3 && c.height === 30 && c.height_src === "gsi" && d === null, `建物の高さ：OSM の重ね（${a.height}・${b.height}/${b.min_height}）・種別の既定（${c.height}）・どちらも無い（${d}）`);
	{   // 英語名の引き（lib/gsi-names.mjs）：同じ名前で一番近い物・市区町村は広く（40 km）・町丁目は近くだけ（3 km）・駅は駅どうし（「駅」の有無は問わない）
	const nx = osmNameIndex([["甲府市", "Kofu", 138.568, 35.662, 0], ["本町", "Honcho A", 139.70, 35.69, 0], ["本町", "Honcho B", 139.80, 35.69, 0], ["渋谷", "Shibuya", 139.698, 35.664, 0], ["渋谷", "Shibuya Station", 139.7016, 35.658, 1], ["東京駅", "Tokyo Station", 139.767, 35.681, 1]]);
	ok(nx("甲府市", "city", 138.60, 35.546) === "Kofu" && nx("甲府市", "city", 139.9, 35.6) === null, "英語名：市区町村は 40 km まで・それより遠い同名は付けない");
	ok(nx("本町", "neighbourhood", 139.801, 35.691) === "Honcho B" && nx("本町", "neighbourhood", 139.75, 35.69) === null, "英語名：町丁目は近く（3 km）の同名だけ");
	ok(nx("渋谷", "station", 139.7015, 35.6581) === "Shibuya Station" && nx("渋谷", "neighbourhood", 139.6985, 35.6641) === "Shibuya", "英語名：駅は駅どうし・地名は地名どうし");
	ok(nx("東京", "station", 139.767, 35.681) === "Tokyo Station", "英語名：駅は「駅」の有無を問わない");
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gsi-h-")), src = path.join(dir, "b.geojsonseq"), out = path.join(dir, "h");
	const ft = (tags, r) => "\x1e" + JSON.stringify({ type: "Feature", properties: tags, geometry: { type: "Polygon", coordinates: [[...r, r[0]]] } });
	fs.writeFileSync(src, [ft({ building: "yes", height: "120" }, sq(139.7, 35.69, 139.701, 35.691)), ft({ building: "yes" }, sq(139.7, 35.69, 139.701, 35.691)), ft({ building: "yes", "building:levels": "4" }, sq(10, 10, 10.001, 10.001)), ft({ highway: "primary", height: "3" }, sq(139.7, 35.69, 139.701, 35.691))].join("\n") + "\n");
	const n = await prepareOsmHeights(src, out, [139, 35, 140, 36], osmBuildingHeight), files = fs.readdirSync(out), dix = osmHeightDir(out);
	const e = gsiBuildingHeight(dix, [sq(139.7002, 35.6902, 139.7008, 35.6908)], 3101);
	ok(n === 1 && files.length === 1 && /^\d+_\d+\.ndjson$/.test(files[0]) && e.height === 120 && e.height_src === "osm", `OSM の建物から高さの分かる物だけ・箱の中だけ・z12 の升ごと（${n} 棟・${files}・${e.height} m）`);
	// PLATEAU の屋根の点（z12 の升ごと）＝建物の中の点の最大が OSM より先。中に点が無ければ OSM
	const pd = path.join(dir, "plateau"); fs.mkdirSync(pd); fs.writeFileSync(path.join(pd, files[0]), "[139.7004,35.6904,77,300]\n[139.7005,35.6905,80.5,400]\n[139.7006,35.6906,95,3]\n[139.7050,35.6950,300,500]\n");
	const pl = plateauDir(pd), f = gsiBuildingHeight(dix, [sq(139.7002, 35.6902, 139.7008, 35.6908)], 3101, pl), g = gsiBuildingHeight(dix, [sq(139.7101, 35.6901, 139.7102, 35.6902)], 3101, pl);
	ok(f.height === 80.5 && f.height_src === "plateau" && g.height_src !== "plateau", `PLATEAU の屋根の点が先・屋上の小さな設備（95 m・3 m²）は拾わない（${f.height} ${f.height_src}・点の無い建物は ${g.height_src}）`);
	ok(roofHeight([[0, 0, 30, 1000], [0, 0, 45, 10], [0, 0, 260, 5]]) === 30 && roofHeight([[0, 0, 12, 50], [0, 0, 14, 30]]) === 14 && roofHeight([[0, 0, 8, 5]]) === 8 && roofHeight([[0, 0, 10], [0, 0, 20]]) === 10, "屋根の高さ＝高い方から屋根の 5%（20〜200 m²）に届いた所");
	fs.rmSync(dir, { recursive: true, force: true });
}

// 2. 合成の地理院の束（東京の小さな箱）を焼く
const BOX = [139.70, 35.68, 139.72, 35.695], EXT = 4096;
const merc = (lon, lat, z) => { const n = 2 ** z, s = Math.sin(lat * Math.PI / 180); return [(lon + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };
const road = [[139.7012, 35.6875], [139.7188, 35.6875]];   // 箱の中を東西に走る国道（どの段でもタイルの枠を何度も跨ぐ）
const bldg = (() => { const [x, y] = merc(139.7, 35.69, 16), cx = (Math.floor(x) + 1), cy = y; const ll = (gx, gy) => { const n = 2 ** 16; return [gx / n * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * gy / n))) * 180 / Math.PI]; }; const d = 30 / EXT; return [ll(cx - d * 0.4, cy - d), ll(cx + d * 1.6, cy - d), ll(cx + d * 1.6, cy + d), ll(cx - d * 0.4, cy + d)]; })();   // z16 のタイルの縦の枠を跨ぐ建物（代表点は東側）
// 大きな建物（z16 のタイル 2 枚半の幅）＝どのタイルでも余白（80 刻み）の端で切れている＝元の時点で欠けている（地理院の実データと同じ形）。つないで 1 棟に戻るか
const big = [[139.7062, 35.6852], [139.7194, 35.6852], [139.7194, 35.6858], [139.7062, 35.6858]], small = [[139.7101, 35.6921], [139.7103, 35.6921], [139.7103, 35.6922], [139.7101, 35.6922]];
const BUF = 80, clampBuf = q => [Math.min(EXT + BUF, Math.max(-BUF, q[0])), Math.min(EXT + BUF, Math.max(-BUF, q[1]))];
const tiles = [];
for (let k = 10; k <= 13; k++) {
	const { z } = gsiZoomFor(k), r = gsiTileRange(BOX, z);
	for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
		const local = ([lon, lat]) => { const [gx, gy] = merc(lon, lat, z); return [Math.round((gx - x) * EXT), Math.round((gy - y) * EXT)]; };
		const layers = [
			{ name: "RdCL", extent: EXT, features: [{ type: "line", parts: [road.map(local)], props: { vt_rdctg: "国道", vt_code: 2701 } }] },
			{ name: "Anno", extent: EXT, features: [{ type: "point", parts: [[local([139.71, 35.69])]], props: { vt_code: 110, vt_text: "新宿区" } }] },
			{ name: "AdmBdry", extent: EXT, features: [{ type: "line", parts: [[[139.705, 35.67], [139.705, 35.70]].map(local)], props: { vt_code: 1211 } }] },
			// 川の線：本流はどの z にも・用水路は z14 から（地理院の実データと同じ入り方）
			{ name: "RvrCL", extent: EXT, features: [{ type: "line", parts: [[[139.7015, 35.6935], [139.7185, 35.6935]].map(local)], props: { vt_code: 5301 } }, ...(z >= 14 ? [{ type: "line", parts: [[[139.7015, 35.6925], [139.7185, 35.6925]].map(local)], props: { vt_code: 5301 } }] : [])] },
		];
		if (z === 16) {
			const fs_ = [{ type: "polygon", parts: [[...bldg, bldg[0]].map(local)], props: { vt_lvorder: 0, vt_code: 3102 } }, { type: "polygon", parts: [[...small, small[0]].map(local)], props: { vt_code: 3101 } }];
			const b = [...big, big[0]].map(local).map(clampBuf); if (new Set(b.map(q => q.join())).size >= 4) fs_.push({ type: "polygon", parts: [b], props: { vt_code: 3103 } });
			layers.push({ name: "BldA", extent: EXT, features: fs_ });
		}
		// MVT の面は y 下向きで外周が正の面積＝合成の輪の向きを合わせる
		for (const L of layers) for (const f of L.features) if (f.type === "polygon") { const r0 = f.parts[0]; let a = 0; for (let i = 0; i < r0.length - 1; i++) a += r0[i][0] * r0[i + 1][1] - r0[i + 1][0] * r0[i][1]; if (a < 0) r0.reverse(); }
		tiles.push({ z, x, y, data: encodeHpxVt(layers) });
	}
}
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gsi-bake-")), pm = path.join(dir, "gsi.pmtiles"), out = path.join(dir, "out");
fs.writeFileSync(pm, await writePMTiles(tiles, {}, { tileType: 1, compression: "gzip" }));
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/bake-healpix-osm.mjs");
// 英語名：OSM の地名の点（新宿区＝Shinjuku・注記から約 1 km）。遠い同名（札幌の「新宿区」＝ありえない見本）は使わない
const osmN = path.join(dir, "osm-names.geojsonseq");
fs.writeFileSync(osmN, [{ name: "新宿区", "name:en": "Shinjuku", place: "suburb", at: [139.70, 35.694] }, { name: "新宿区", "name:en": "Far Away", place: "suburb", at: [141.35, 43.06] }, { name: "名無し", place: "suburb", at: [139.71, 35.69] }]
	.map(o => JSON.stringify({ type: "Feature", properties: { name: o.name, ...(o["name:en"] ? { "name:en": o["name:en"] } : {}), place: o.place }, geometry: { type: "Point", coordinates: o.at } })).join("\n") + "\n");
const log = execFileSync(process.execPath, [SCRIPT, `--gsi=${pm}`, `--box=${BOX.join(",")}`, "--min-order=10", "--order=13", `--out=${out}`, "--jobs=2", `--gsi-names=${osmN}`], { encoding: "utf8" });
ok(/OSM の英語名：1 点/.test(log), "英語名の前準備：箱の中で name:en を持つ点だけ（1 点）");
const osmB = path.join(dir, "osm-bld.geojsonseq");   // 大きな建物（3103）に重なる OSM の建物（高さ 150 m）＝その高さが付く・他の 2 棟は種別の既定
fs.writeFileSync(osmB, JSON.stringify({ type: "Feature", properties: { building: "office", height: "150" }, geometry: { type: "Polygon", coordinates: [[[139.7060, 35.6850], [139.7196, 35.6850], [139.7196, 35.6860], [139.7060, 35.6860], [139.7060, 35.6850]]] } }) + "\n");
const outB = path.join(dir, "bld"), logB = execFileSync(process.execPath, [SCRIPT, `--gsi=${pm}`, `--box=${BOX.join(",")}`, "--min-order=10", "--order=13", `--out=${outB}`, "--jobs=2", "--only=buildings", `--gsi-heights=${osmB}`], { encoding: "utf8" });
const idxB = JSON.parse(fs.readFileSync(path.join(outB, "index.json"), "utf8"));
ok(idxB.layers.join() === "buildings" && idxB.replaces?.join() === "buildings" && idxB.cover?.cells.length > 0 && idxB.tiles.every(t => t.startsWith("Norder13/")), `建物の束：層は buildings だけ・replaces＝buildings と cover（日本の中は OSM の建物を出さない）・Norder 13 だけ（${idxB.tiles.length} 枚）`);
ok(/欠片 \d+ → \d+ 棟/.test(logB), `枠をまたぐ建物をつないだ記録（${/枠をまたぐ建物：[^\n]*/.exec(logB)?.[0]}）`);
{
	const blds = [];
	for (const rel of idxB.tiles) { const npix = +/Npix(\d+)/.exec(rel)[1], t = decodeMVT(fs.readFileSync(path.join(outB, rel))); for (const f of t.buildings?.features ?? []) { let w = 180, e = -180, s = 90, n = -90; for (let i = 0; i < f.geom.coords.length; i += 2) { const ll = hpxTilePointLonLat(13, npix, f.geom.coords[i], f.geom.coords[i + 1], EXT); w = Math.min(w, ll[0]); e = Math.max(e, ll[0]); s = Math.min(s, ll[1]); n = Math.max(n, ll[1]); } blds.push({ code: f.props.kind_detail, h: f.props.height, src: f.props.height_src, w, e, s, n }); } }
	const byCode = c => blds.filter(b => b.code === c);
	ok(blds.length === 3 && byCode(3101).length === 1 && byCode(3102).length === 1 && byCode(3103).length === 1, `建物は 3 棟が 1 回ずつ（${blds.map(b => b.code).join(",")}）`);
	const B = byCode(3103)[0];
	ok(B?.h === 150 && B.src === "osm" && byCode(3101)[0]?.h === 6 && byCode(3102)[0]?.h === 12 && byCode(3102)[0]?.src === "gsi" && /OpenStreetMap/.test(idxB.source), `建物の高さ：OSM の重ね（${B?.h}）・種別の既定（${byCode(3101)[0]?.h}・${byCode(3102)[0]?.h}）・出典に OSM`);
	ok(B && Math.abs(B.w - 139.7062) < 2e-6 && Math.abs(B.e - 139.7194) < 2e-6 && Math.abs(B.s - 35.6852) < 2e-6 && Math.abs(B.n - 35.6858) < 2e-6, `余白で切れた大きな建物が元の大きさの 1 棟に戻る（${B && [B.w, B.e].map(v => v.toFixed(5))}）`);
}
const idx = JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8"));
ok(idx.replaces?.join(",") === "roads,water,places,boundaries" && /国土地理院最適化ベクトルタイル/.test(idx.source) && !idx.layers.includes("earth") && !idx.layers.includes("buildings"), `index.json：replaces・出典（${idx.source}）`);
{
	const tokyo7 = lonLatToNest(139.71, 35.69, 7);
	ok(idx.cover?.order === 7 && idx.cover.cells.includes(tokyo7), `index.json：中身の範囲（Norder 7 のセル ${idx.cover?.cells}）`);
	const PACK = path.join(path.dirname(SCRIPT), "pack-healpix-pmtiles.mjs"), pmOut = path.join(dir, "pm");
	execFileSync(process.execPath, [PACK, `--in=${out}`, `--out=${pmOut}`, "--verify=20"], { encoding: "utf8" });
	const pi = JSON.parse(fs.readFileSync(path.join(pmOut, "index.json"), "utf8"));
	ok(pi.replaces?.join() === idx.replaces.join() && pi.cover?.cells.join() === idx.cover.cells.join() && pi.faces.length === 1 && pi.faces[0].face === 1, "束ねた目録にも replaces と cover が写る・面は N1 だけ");
}
ok(/Norder 13 ← 地理院 z16/.test(log) && /Norder 10 ← 地理院 z13/.test(log), "段ごとの z が記録に出る");

// 3. 焼いたタイルを読む：道は段ごとに 1 本につながる（端の総延長が元と同じ）・建物は Norder 13 にだけ・1 回だけ
const byOrder = {};
for (const rel of idx.tiles) {
	const k = +/^Norder(\d+)/.exec(rel)[1], npix = +/Npix(\d+)/.exec(rel)[1], t = decodeMVT(fs.readFileSync(path.join(out, rel)));
	const o = byOrder[k] ??= { roads: 0, ends: 0, bld: 0, places: 0, bnd: 0, lonSpan: [180, -180] };
	for (const f of t.roads?.features ?? []) { o.roads++; o.ends += f.geom.ends.length; for (let i = 0; i < f.geom.coords.length; i += 2) { const ll = hpxTilePointLonLat(k, npix, f.geom.coords[i], f.geom.coords[i + 1], EXT); o.lonSpan[0] = Math.min(o.lonSpan[0], ll[0]); o.lonSpan[1] = Math.max(o.lonSpan[1], ll[0]); } }
	for (const f of t.water?.features ?? []) if (f.props.kind === "river") for (let i = 1; i < f.geom.coords.length; i += 2) { const ll = hpxTilePointLonLat(k, npix, f.geom.coords[i - 1], f.geom.coords[i], EXT); (o.rivLat ??= new Set()).add(ll[1] > 35.693 ? "main" : "canal"); }
	for (const f of t.places?.features ?? []) if (f.props.name === "新宿区") o.en = (o.en ?? 0) + (f.props["name:en"] === "Shinjuku" ? 1 : 0);
	o.bld += t.buildings?.features.length ?? 0; o.places += t.places?.features.length ?? 0; o.bnd += t.boundaries?.features.length ?? 0;
	if (t.roads) ok(t.roads.features.every(f => f.props.kind === "highway"), `N${k}/${npix}：道は highway`);
}
for (let k = 10; k <= 13; k++) {
	const o = byOrder[k];
	// 線は HEALPix のタイルごとに 1 本（つながり直る）＝部品の数＝道のあるタイルの数
	ok(o && o.ends === o.roads, `N${k}：道は各タイルで 1 本につながる（部品 ${o?.ends}・地物 ${o?.roads}）`);
	ok(o && Math.abs(o.lonSpan[0] - 139.7012) < 1e-5 && Math.abs(o.lonSpan[1] - 139.7188) < 1e-5, `N${k}：道の両端が元どおり（${o?.lonSpan.map(v => v.toFixed(5))}）`);
	ok(o && o.places === 1, `N${k}：注記は 1 回だけ（縁取りの二重なし・${o?.places}）`);
	ok(o && o.en === 1, `N${k}：注記に OSM の英語名が付く（--gsi-names・${o?.en}）`);
}
{
	const riv = k => [...(byOrder[k].rivLat ?? [])].sort().join();
	ok([10, 11, 12].every(k => riv(k) === "main") && riv(13) === "canal,main", `川の線：Norder 10〜12 は地理院 z13 の本流だけ・用水路は Norder 13 から（${[10, 11, 12, 13].map(k => `N${k}=${riv(k)}`).join(" ")}）`);
}
ok([10, 11, 12, 13].every(k => !byOrder[k].bld), "基図の束（既定）には建物が入らない");
if (!process.env.KEEP) fs.rmSync(dir, { recursive: true, force: true }); else console.log(dir);
if (fails) { console.error(`t-gsi-bake: ${fails} 件の失敗`); process.exit(1); }
console.log("t-gsi-bake: ok");
