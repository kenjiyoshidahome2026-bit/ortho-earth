#!/usr/bin/env node
// OpenStreetMap の生データ（PBF）を、HEALPix のベクタタイル（MVT の器・座標は面ごとの x, y＝docs/design/healpix.md §5）に焼く（2026-11-27・日本域の試し焼き）。
// 本人裁定（2026-11-27）「OSM の生データ＋日本域で行きましょう」。PBF の読み方は歩ける道の網（packages/citytwin/scripts/bake-walk-japan.mjs）と同じ＝GDAL の ogr2ogr で 1 度読む。
//
// 使い方（repo の根から・手元の Mac で＝brew install gdal）:
//   node packages/ortho-core/scripts/bake-healpix-osm.mjs                      # 日本の PBF（無ければ Geofabrik から約 2.3 GB）→ Norder 4..12
//   node packages/ortho-core/scripts/bake-healpix-osm.mjs --pbf=<file.osm.pbf>  # 手元の PBF（県・地方の PBF＝試し焼き）
//   node packages/ortho-core/scripts/bake-healpix-osm.mjs --box=139.5,35.5,140,35.9   # 範囲だけ
//   … --order=12 --min-order=4 --extent=4096 --out=bake-out/hpx/osm --jobs=<働き手の数> --readers=2 --pack-only（残っている仮の束から詰め直す） --keep-tmp（仮の束を消さない）
//   … --face=<0..11>   # その面のタイルだけ出す。全球＝1 度切って（--keep-tmp）、--pack-only --keep-tmp --face=N --out=… で 1 面ずつ詰める（仮の束の場所は --tmp=）
//   … --gsi[=<PMTiles>] --box=… --order=13 --out=bake-out/hpx/gsi-japan   # 地理院の最適化ベクトルタイルから焼く（既定＝地理院の URL を Range で読む・層の決まりは lib/gsi-vt.mjs）。建物は --only=buildings で別の束
//   … --gsi --mixed=<送電線と鉄塔の GeoJSONSeq> --only=aerialways,power --min-order=8 --step=2 --order=12 --out=bake-out/hpx/japan-infra   # 日本だけの索道（地理院）と送電線・鉄塔（OSM）の束（2026-12-25）
//       送電線と鉄塔の元：osmium tags-filter japan-latest.osm.pbf w/power=line,minor_line n/power=tower -o power.osm.pbf && osmium export power.osm.pbf -f geojsonseq -o power.geojsonseq
//       [--power-opl=<OSM の power の OPL> --ground-dem=<標高の束>]＝鉄塔と径間の 3D の属性（lib/power3d.mjs・2026-12-25）。OPL＝osmium cat power.osm.pbf -f opl -o power.opl
//   … --lines=<a.geojsonl> --polys=<b.geojsonl>   # ogr2ogr の代わりにファイルを直に読む（検定用・GeoJSONSeq か、ogr2ogr と同じ CSV＝1 行目が WKT,…）
// 層（Protomaps の層名と kind に寄せる＝今の style が効きやすい）と、出し始める段（Norder k ≒ メルカトルの z k+2.6）:
//   roads     … 道（kind＝highway／major_road／minor_road／path・kind_detail＝highway の値）と鉄道（kind＝rail）
//   water     … 水面（多角形・kind＝water）と水路（線・kind＝river／canal／stream）
//   buildings … 建物（多角形・最も細かい段だけ＝既定 Norder 12。11 だと都心の 1 枚が約 710 KB・2 万 4 千棟＝重すぎた＝2026-11-27 の試し焼き）
//   landuse   … 緑（多角形・kind＝park／forest／grass／cemetery／golf_course）。Norder --landuse-max（既定 10）まで＝それより細かい段は持たない（読む側が祖先を下に敷く・陸 earth と同じ考え）
//   places    … 点の名前（kind＝city／town／village／suburb／quarter／neighbourhood／hamlet／station・name・name:en・population）。段ごとに出す種類を絞る（粗い段は大きな町だけ）
//   （landuse と places は 2026-11-30 に足した。--only=landuse,places で、この 2 つだけの束（全球の焼きの足し＝osm-world-plus）を作る）
// 海岸線（陸の多角形）は PBF からは出ない（osmcoastline の仕事）＝入れていない。地名・施設の点もまだ。
// 間引き：最も細かい段は丸めるだけ。粗い段は Douglas–Peucker（1.5 刻み）と小さい多角形の切り捨て。タイルの縁の点は動かさない。
// 線のまとめ：タイルごと・層ごとに、属性が同じ線を 1 つの地物にまとめ、端点が 2 本だけ出会う所でつなぐ（`hpxMergeLines`）。粗い段はつないだ後にもう 1 度間引き、縁に触れない短い線（4 刻み未満）を捨てる。
//   （東京の試し焼きで Norder 7・8 の 1 枚が約 600 KB＝細かい段より重かった＝短い way が 1 本ずつ別の地物だったため・2026-11-27）
// 並列（2026-11-27・本人「可能ならば並列化しませんか？」）：読む口（ogr2ogr）は 1 本ずつ（--readers=2 で線と面を同時＝記憶に余裕がある時だけ）、切る・間引く・タイルへ詰めるのは働き手（worker_threads・既定＝コア数−1・--jobs=N）へ配る。
//   働き手ごとに別の仮のファイルへ書く＝取り合いは無い。タイルの中の地物と部品は並べ直す＝働き手の数によらず同じタイルになる。
// 出力：bake-out/hpx/osm/Norder{k}/Dir{d}/Npix{n}.mvt ＋ index.json { made, source, layers, minOrder, maxOrder, extent, tiles, bytes }。上げるのは uploader のボタン。
//   タイルが 100 万枚を超える時は、一覧を tiles.txt（1 行 1 枚）に書き、index.json は tiles＝枚数・tileList＝"tiles.txt"（全球の Overture の建物 1,815 万枚で JSON 文字列の上限を超えた・2026-12-07）。
//   --mixed=- ＝標準入力から読む（`overture-buildings.py --out=- | … --mixed=-`＝中間の GeoJSONSeq を置かない）。
//   --stall-warn=<秒>（既定 600）：読む・切るの進みがその間止まったら stderr に知らせる。FIFO（--mixed=<fifo>）は同期読み（lib/read-chunks.mjs）。
// 許諾：© OpenStreetMap contributors（ODbL）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { Readable } from "node:stream";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";
import { hpxPath, cellOf, nestOf, hpxLatMode, hpxEllipsoid, lonLatToNest } from "../src/healpix.ts";
import { hpxSplitFaces, hpxSliceFace, hpxSimplify, hpxMergeLines, encodeHpxVt, osmBuildingHeight, hpxWholeTile, hpxWholeLine, hpxTilePointLonLat } from "../src/healpixvt.ts";
import { power3d } from "./lib/power3d.mjs";
import { readHpxIndex } from "../src/hpx-local.ts";
import { decodeMVT } from "../src/decode.ts";
import { openPMTiles } from "./lib/pm-read.mjs";
import { postBaseTile, newPostStats } from "./lib/base-post.mjs";
import { readChunks, linesSync, stallWatch } from "./lib/read-chunks.mjs";
import { writeTileList } from "./lib/tile-list.mjs";
import { tunnelPortals, tunnelAttr } from "./lib/tunnel-portals.mjs";
import { topoSimplify } from "./lib/hpx-topo.mjs";
import { createHpxDem, checkHpxDemIndex } from "../src/elevation/hpxdem.ts";
import { prepareOsmHeights, osmHeightDir, plateauDir, gsiBuildingHeight } from "./lib/gsi-height.mjs";
import { prepareOsmNames, osmNameFile } from "./lib/gsi-names.mjs";
import { classifyGsi, gsiGeomToLonLat, gsiBuildingPart, gsiStitch, gsiFlagOk, gsiZoomFor, gsiTileRange, GSI_DEFAULT_URL, JAPAN_BOX, RIVER_COARSE_ORDER, RIVER_FINE_ORDER } from "./lib/gsi-vt.mjs";

const SELF = fileURLToPath(import.meta.url), ROOT = path.join(path.dirname(SELF), "../../..");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const MAX = +opt("order", 12), MIN = +opt("min-order", 4), EXT = +opt("extent", 4096);
const OUT = path.resolve(ROOT, opt("out", "bake-out/hpx/osm")), TMP = opt("tmp") ? path.resolve(ROOT, opt("tmp")) : OUT + "-tmp", OSM = path.join(ROOT, "bake-out/osm");
const BOX = opt("box")?.split(",").map(Number), LINES = opt("lines"), POLYS = opt("polys"), MIXED = opt("mixed"), POWER_OPL = opt("power-opl");   // --mixed＝線と面が混ざった GeoJSONSeq（osmium export の出力・FIFO でもよい）＝形で線か面かを決める
const CELL = opt("cell")?.split("/").map(Number) ?? null;   // --cell=<k>/<npix>：その区画（Norder k の 1 マス）の中のタイルだけ出す（2026-12-13・全球の建物を区画ごとに「読む→焼く→消す」で回す。建物は重心のタイル＝区画の境で二重にならない）
const FACE = opt("face") === undefined ? -1 : +opt("face");   // --face=<0..11>：その面のタイルだけ出す（全球＝面の窓で切り出した PBF を 1 面ずつ焼く。窓は隣の面にはみ出すので、はみ出した分は捨てる）
const JOBS = Math.max(1, +opt("jobs", Math.max(1, Math.min(12, os.availableParallelism() - 1))));
const GEOFABRIK = "https://download.geofabrik.de/asia/japan-latest.osm.pbf";
const LAYERS = ["earth", "landuse", "water", "roads", "buildings", "places", "boundaries", "aerialways", "power"];   // boundaries＝行政界（地理院の束だけ・2026-12-05）・aerialways（索道）と power（送電線・鉄塔）＝日本だけの別の束（2026-12-25）
// --gsi[=<PMTiles のファイルか URL>]：OSM の代わりに地理院の最適化ベクトルタイル（メルカトル）を読む（2026-12-05・Kenji「地理院ベクターをHEALPix化しよう」）。
//   Norder k は地理院の z＝k＋3 から（Norder 13 以上は z16 の z17 の見え方）＝間引きは地理院が各段でした物をそのまま使う。層の決まりは lib/gsi-vt.mjs。
//   範囲は --box（既定＝日本の箱）。出来た束の index.json に replaces（描く側が OSM の同じ名前の層を置き換える）を書く。建物（BldA）は --only=buildings で別の束へ
const GSI = process.argv.some(a => a === "--gsi" || a.startsWith("--gsi=")) ? (opt("gsi") || GSI_DEFAULT_URL) : null;
const GSI_REPLACES = ["roads", "water", "places", "boundaries"];
// --gsi-heights=<OSM の建物の GeoJSONSeq（osmium export・属性＝タグ）>：地理院の建物に重なる OSM の建物の高さを付ける。無い建物は種別の仮の高さ（lib/gsi-height.mjs）
const GSI_HEIGHTS = opt("gsi-heights");
// --gsi-names=<OSM の点の GeoJSONSeq（osmium export・属性＝タグ）>：地理院の注記（places）に、同じ名前で一番近い OSM の地名・駅の name:en を付ける（lib/gsi-names.mjs）。
//   地理院の注記は日本語だけ＝付けないと ?names=en が日本の中で効かない（Kenji 2026-12-08「次の焼き直しで英語名を付ける」）
//   作り方：osmium tags-filter japan-latest.osm.pbf n/place n/railway=station -o names.osm.pbf && osmium export names.osm.pbf -f geojsonseq -o names.geojsonseq
const GSI_NAMES = opt("gsi-names");
// --gsi-plateau=<置き場>：PLATEAU の屋根の点（apps/japan-map/scripts/plateau-heights.mjs の出力）。あれば OSM より先に使う
const GSI_PLATEAU = opt("gsi-plateau") ? path.resolve(opt("gsi-plateau")) : null;
const ONLY = opt("only") ? new Set(opt("only").split(",")) : process.argv.some(a => a === "--gsi" || a.startsWith("--gsi=")) ? new Set(["water", "roads", "places", "boundaries"]) : null;   // 地理院：既定は建物を抜いた基図（建物は --only=buildings で別の束・関東の試し焼きで基図の N13 の 9 割が建物だった・2026-12-05）
// --whole=buildings：この層の多角形はタイルの境目で切らず、重心（面積で重み付け）のタイル 1 枚に丸ごと持たせる（最も細かい段だけ・2026-12-05 Kenji「境目で切れた建物を 1 棟に」・重心は 2026-12-06「重心のある方に残す」）。
//   座標はタイルの外へも面の外へもはみ出す（面の境をまたぐ建物も切らない）。hpxWholeTile が null（潰れた形など）の時だけ今までどおり切る
const WHOLE = opt("whole") ? new Set(opt("whole").split(",")) : null;   // --only=landuse,places：この層だけ焼く（他の層の分類は捨てる・陸 --land も層 earth が入っていなければ読まない）
const LANDUSE_MAX = Math.min(MAX, +opt("landuse-max", 10));
// 陸（--land=<陸の多角形の .shp＝osmdata.openstreetmap.de の land-polygons-split-4326>）：層 earth・kind＝earth。Norder --land-max（既定 9）まで＝それより細かい段は持たない
//   （陸だけの真四角のタイルが全球で数千万枚になるのを避ける。読む側は祖先の earth を引き伸ばす。Norder 9 の 1 刻み ≒ 5 m）
const LAND = opt("land"), LAND_MAX = Math.min(MAX, +opt("land-max", 9));
// 段飛ばし（2026-12-10・Kenji「OSM は偶数段 N4〜N12 の 1 束・z の切替えは整数のみ」）：--step=2 で minOrder から 2 段おきの段だけを焼く。
//   目録に levels { step, zoomOffset }（読む側は段 N を z N+zoomOffset 〜 N+zoomOffset+step で使う＝OSM は 1）。--land-max・--landuse-max は束の段に合わせる（8・10）
const STEP = +opt("step", 1), ZOOM_OFFSET = +opt("zoom-offset", 1), onGrid = k => (k - MIN) % STEP === 0;
// 出し始めの段を束に在る段へ切り下げる（2026-12-16 Kenji「他も調べてちゃんと治しましょう」）：出し始めの段（ROAD・WATERWAY・GREEN・水の面…）は全部の段を焼く前提の値。
//   段飛ばしでは奇数の段の物が次の在る段まで入らず、z で 2 つ遅れていた（湖の面 5→6＝段 4 では五大湖・カスピ海が陸・川 7→8 など）。在る段のうち、その段以下で最も細かい段から出す
const snapMin = m => m <= MIN ? MIN : MIN + Math.floor((m - MIN) / STEP) * STEP;
// --roads-thin（2026-12-17・面 1 の後処理で試して Kenji OK・lib/base-post.mjs）：道を軽くし、湖の中の川の線を切る。
//   道の出し始めは在る段へ切り上げる（出始めが奇数段の道は上の段から＝N11 の service・小道は N12）・細い道（minor_road）と小道（path）は最も細かい段だけ。
//   詰める時：道は各段を見せる最も細かい z の 1 px（刻み --road-tol=6）で間引き、2 px（--road-min-len=12）未満の切れ端を捨てる（N12 も）。川の線は同じタイルの水の面の中を切り捨てる
const ROADS_THIN = process.argv.includes("--roads-thin"), ROAD_TOL = +opt("road-tol", 6), ROAD_MIN_LEN = +opt("road-min-len", 12);
const ceilMin = m => m <= MIN ? MIN : MIN + Math.ceil((m - MIN) / STEP) * STEP;
const startOf = cls => !ROADS_THIN || cls.layer !== "roads" ? snapMin(cls.min) : cls.props?.kind === "minor_road" || cls.props?.kind === "path" ? MAX : Math.min(MAX, ceilMin(cls.min));
// --topo：面（landuse・water の面・earth）を、最も細かい段より粗い段で「境目を共有したまま」間引く（lib/hpx-topo.mjs）。切る時は間引かず、詰める時にタイルごとに溶かして弧で間引く。
//   許し：粗い段は 512 px の 1 px（刻み 8）・landuse の最も細かい段（--landuse-max）は 0.25 px（刻み 2）。島と穴は 2×2 px 未満を捨てる
// --ground-dem=<標高の束の置き場（hpxd のタイルの山＋index.json）> [--ground-order=9]：建物 1 棟ごとに足元の地面の高さ（m・0.5 m 刻み）を属性 ground に焼く
//   （2026-12-10・Kenji「建物 1 棟に地面の標高を N9 だけから焼き込む」＝描く時の標高引きと、届く順の沈み・浮きを無くす）。基準点＝外周の頂点の平均
const GROUND_DEM = opt("ground-dem") ? (/^https?:\/\//.test(opt("ground-dem")) ? opt("ground-dem").replace(/\/?$/, "/") : path.resolve(ROOT, opt("ground-dem"))) : null, GROUND_ORDER = +opt("ground-order", 9), GROUND_STEP = +opt("ground-step", 0.5);   // --ground-step=1：低スペック用の束（2026-12-13 Kenji「基底は１mで大丈夫」）
const TOPO = process.argv.includes("--topo"), TOPO_LAYERS = new Set(["landuse", "water", "earth"]);
// トンネルの坑口（2026-12-17・Kenji 2026-12-15 の決定＝次回の基図の焼きで必須）：roads 層のトンネル（is_tunnel）の way は働き手が切らずに親へ返し、親が全部を読み終えてから
//   端と端でつないで 1 本のトンネルにまとめ、坑口（まとまりの端）とその地面の高さ（--ground-dem の Norder --ground-order）を属性 tun に付けて切る（lib/tunnel-portals.mjs）。
//   描く側はトンネルの線の高さを坑口と坑口を結ぶ直線にする（packages/ortho-core/src/tunnel.ts）。--ground-dem が無い時は坑口を付けない（知らせる）。--no-tunnel-portals で前のまま
const TUNNELS = !process.argv.includes("--no-tunnel-portals");
if (!(MAX >= MIN && MIN >= 0 && MAX <= 14)) { console.error("--order ≥ --min-order ≥ 0・--order ≤ 14"); process.exit(1); }

let gdem = null; const gpm = [];
const groundDem = () => gdem ??= createHpxDem({ index: checkHpxDemIndex((j => ({ faces: Array.from({ length: 12 }, (_, face) => ({ face, file: `face${face}.pmtiles` })), ...j }))(JSON.parse(fs.readFileSync(path.join(GROUND_DEM, "index.json"), "utf8")))),   /* 詰める前の束（faces が無い）も読む */ lowMem: true,
	fetchRaw: async (o, n) => {
		// 面ごとの PMTiles（face{f}.pmtiles・束ねた標高）があればそこから（2026-12-13・タイルの山を消した後でも焼ける）。無ければタイルの山
		const c = cellOf(o, n), pf = path.join(GROUND_DEM, `face${c.face}.pmtiles`);
		if (fs.existsSync(pf)) { const pm = await (gpm[c.face] ??= openPMTiles(pf)); const t = await pm.get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; }
		const f = path.join(GROUND_DEM, hpxPath(o, n, "hpxd")); return fs.existsSync(f) ? new Uint8Array(fs.readFileSync(f)) : null; } });

/** OSM の layer（立体交差の上下・-5〜5 の整数）を、0 でない時だけ持たせる＝高架・地下の線の高さの手掛かり（描く側が地面の高さに足す） */
function osmLayer(t, p) { const l = parseInt(String(t.layer ?? ""), 10); if (l && l >= -5 && l <= 5) p.layer = l; }
// ── 層分け：タグ → { layer, type, min（出し始める段）, props }。null＝採らない ──
const ROAD = { motorway: ["highway", 4], motorway_link: ["highway", 7], trunk: ["highway", 4], trunk_link: ["highway", 7], primary: ["major_road", 6], primary_link: ["major_road", 8], secondary: ["major_road", 7], secondary_link: ["major_road", 9],
	tertiary: ["major_road", 8], tertiary_link: ["major_road", 10], unclassified: ["minor_road", 10], residential: ["minor_road", 10], living_street: ["minor_road", 10], road: ["minor_road", 10], service: ["minor_road", 11], pedestrian: ["minor_road", 11], track: ["path", 11],
	path: ["path", 11], footway: ["path", 11], cycleway: ["path", 11], steps: ["path", 11], bridleway: ["path", 11] };
const RAIL = { rail: 6, subway: 9, light_rail: 9, monorail: 9, tram: 10, narrow_gauge: 9, funicular: 10 };
const WATERWAY = { river: 7, canal: 9, stream: 11, ditch: 11, drain: 11 };
// 送電線と鉄塔（2026-12-25・Kenji「高圧線・鉄塔情報（OSM ベース）」・日本だけの別の束 --only=power）：kind＝line（power=line）／minor_line／tower（power=tower・点）。
//   voltage＝一番高い電圧（kV・"275000;66000" → 275）。地下の線（power=cable）は入れない。電柱（power=pole）は数が多すぎる＝入れない
//   --only に power を書いた時だけ採る（基図・建物の焼きに混ざらない＝束は 4 つに分ける決まり・Kenji 2026-12-12）
const POWER_LINE = { line: 8, minor_line: 10 }, POWER_TOWER_MIN = 12, POWER_ON = !!ONLY?.has("power");
// 3D（--power-opl・lib/power3d.mjs・2026-12-25）：鉄塔に h（m）・az（腕の向き rad）・t（型 0〜3）・n（電線の本数）・gnd（地面 m）・wire（0＝張らない）、
//   径間（kind＝span・2 点の線・中点のタイルに丸ごと・最も細かい段だけ）に n・voltage と、たるみを減らした径間だけ s（千分率）（両端の属性は描く側が端の鉄塔から引く＝src/power-span.ts）、2D の線に air＝1（3D の径間から 40 m 以内・最も細かい段だけ）
const num = v => { const x = parseFloat(String(v ?? "")); return Number.isFinite(x) ? x : undefined; };
function powerProps(t, kind) {
	const p = { kind }, v = Math.max(0, ...String(t.voltage ?? "").split(/[;,]/).map(x => parseFloat(x)).filter(Number.isFinite));
	if (kind === "span") { const k = num(t.voltage); if (k) p.voltage = k; }
	else if (v >= 1000) p.voltage = Math.round(v / 1000);
	if (kind !== "span") { if (t.name) p.name = t.name; if (t.operator) p.operator = t.operator; if (t.ref) p.ref = t.ref; }
	if (kind === "tower") { const h = parseFloat(String(t.height ?? "")); if (h > 0 && h < 500) p.height = Math.round(h); for (const k of ["h", "az", "t", "n", "gnd", "wire"]) { const x = num(t[k]); if (x !== undefined) p[k] = x; } }
	if (kind === "span") for (const k of ["n", "s"]) { const x = num(t[k]); if (x !== undefined) p[k] = x; }
	if ((kind === "line" || kind === "minor_line") && t.air === "1") p.air = 1;
	return p;
}
function classifyLine(t) {
	if (POWER_ON && t.power && POWER_LINE[t.power] !== undefined) return { layer: "power", min: POWER_LINE[t.power], props: powerProps(t, t.power), nameFrom: 12 };
	if (POWER_ON && t.power === "span") return { layer: "power", min: MAX, max: MAX, props: powerProps(t, "span"), nameFrom: 99, whole: true };
	if (t.highway && ROAD[t.highway]) { const [kind, min] = ROAD[t.highway], p = { kind, kind_detail: t.highway }; if (t.name) p.name = t.name; if (t.ref) p.ref = t.ref; if (t.tunnel && t.tunnel !== "no") p.is_tunnel = true; if (t.bridge && t.bridge !== "no") p.is_bridge = true; osmLayer(t, p); return { layer: "roads", min, props: p, nameFrom: 9 }; }
	if (t.railway && RAIL[t.railway] !== undefined) { const p = { kind: "rail", kind_detail: t.railway }; /* 側線・車庫の線（service＝yard／siding／spur…）は Norder 10 から */ if (t.name) p.name = t.name; if (t.tunnel && t.tunnel !== "no") p.is_tunnel = true; if (t.bridge && t.bridge !== "no") p.is_bridge = true; osmLayer(t, p); return { layer: "roads", min: t.service ? Math.max(RAIL[t.railway], 10) : RAIL[t.railway], props: p, nameFrom: 10 }; }
	if (t.waterway && WATERWAY[t.waterway] !== undefined) { const p = { kind: t.waterway === "river" ? "river" : t.waterway === "canal" ? "canal" : "stream" }; if (t.name) p.name = t.name; return { layer: "water", min: WATERWAY[t.waterway], props: p, nameFrom: 9 }; }
	return null;
}
// 緑（2026-11-30・本人「公園・森の緑」）：Protomaps の landuse の kind に寄せる。農地・住宅地などは入れない（全球で重い・地図の掟＝静かな色域）
const GREEN = [
	[t => t.leisure === "park" || t.leisure === "garden" || t.landuse === "recreation_ground" || t.landuse === "village_green" || t.leisure === "playground", "park", 8],
	[t => t.landuse === "forest" || t.natural === "wood", "forest", 6],
	[t => t.landuse === "grass" || t.landuse === "meadow" || t.natural === "grassland" || t.natural === "scrub" || t.natural === "heath", "grass", 8],
	[t => t.landuse === "cemetery", "cemetery", 10],
	[t => t.leisure === "golf_course", "golf_course", 9],
];
function classifyLanduse(t) {
	for (const [f, kind, min] of GREEN) if (f(t)) return { layer: "landuse", min, max: LANDUSE_MAX, props: { kind }, nameFrom: 99 };
	return null;
}
// 点の名前（2026-11-30・本人「粗い段の名前」）：place と駅。min＝出し始める段（Norder 5≒z8・9≒z12）。国・州は入れない（低倍率はエンジンの世界帯が出す）
const PLACE = { city: 5, town: 7, village: 9, suburb: 9, quarter: 10, neighbourhood: 10, hamlet: 11 };
// 地名ごとの出す z（--place-z・2026-12-10・本人「z ごとに変えて動きを」＋地名は別の束）：種類ごとの z から、人口が多いほど 0.5 刻みで早く（半桁ごとに 0.5・最大 1.5）。
//   出す段＝その z で読まれる段（levels＝step・zoom-offset）まで下ろす＝タイルの段では裁かず、描く側が属性 minzoom で z ごとに出し入れ（style の metadata "ortho:minzoomKey"）
const PLACE_Z = { city: [7.5, 1e5], town: [9, 1e4], village: [10.5, 1e3], suburb: [10.5, 1e4], quarter: [13, 0], neighbourhood: [13.5, 0], hamlet: [13.5, 0], station: [13, 0] };
const PLACE_ZMODE = process.argv.includes("--place-z");
function placeZ(kind, pop) {
	const [z0, ref] = PLACE_Z[kind]; let z = z0;
	if (ref && pop > ref) z -= 0.5 * Math.min(3, Math.floor(2 * Math.log10(pop / ref)));
	return z;
}
const zOrder = z => { const k = Math.floor(z + 1e-9) - ZOOM_OFFSET; return k < MIN ? MIN : MIN + Math.floor((k - MIN) / STEP) * STEP; };   // その z で読まれる段（hpxLevelOrder と同じ）
function classifyPoint(t) {
	if (POWER_ON && t.power === "tower") return { layer: "power", min: POWER_TOWER_MIN, props: powerProps(t, "tower"), nameFrom: 99 };
	if (!t.name) return null;
	const p = { name: t.name }; if (t["name:en"]) p["name:en"] = t["name:en"]; if (t.wikidata && /^Q\d+$/.test(t.wikidata)) p.wikidata = t.wikidata;   // 言語ごとの訳の表の鍵（2026-12-11・既定＝英語＋local・他の言語は番号→名前の薄い表）
	if (t.place && PLACE[t.place] !== undefined) {
		p.kind = t.place; const n = parseInt(String(t.population || "").replace(/[^0-9]/g, ""), 10); if (n > 0) p.population = n;
		if (PLACE_ZMODE) { p.minzoom = placeZ(t.place, n > 0 ? n : 0); return { layer: "places", min: zOrder(p.minzoom), props: p, nameFrom: 0 }; }
		return { layer: "places", min: PLACE[t.place] - (n >= 1e6 ? 1 : 0), props: p, nameFrom: 0 };   // 百万都市は 1 段早く
	}
	if (t.railway === "station" || (t.public_transport === "station" && t.railway)) { p.kind = "station"; if (t.station) p.kind_detail = t.station; if (PLACE_ZMODE) { p.minzoom = placeZ("station", 0); return { layer: "places", min: zOrder(p.minzoom), props: p, nameFrom: 0 }; } return { layer: "places", min: 9, props: p, nameFrom: 0 }; }
	return null;
}
function classifyPoly(t) {
	const g = classifyLanduse(t); if (g && !(t.building && t.building !== "no")) return g;
	if (t.natural === "water" || t.waterway === "riverbank" || t.landuse === "reservoir" || t.landuse === "basin") { const p = { kind: "water" }; if (t.water) p.kind_detail = t.water; if (t.name) p.name = t.name; return { layer: "water", min: 5, props: p, nameFrom: 9 }; }
	// 建物：高さ（height／building:levels × 3 m）と浮いている部分の下端（min_height）を、分かる物だけ持つ（m・0.5 m 刻み）。building:part は採らない（外形と二重になる）
	if (t.building && t.building !== "no") return { layer: "buildings", min: MAX, props: osmBuildingHeight(t), nameFrom: 99 };
	return null;
}

// ═══ 働き手：行（GeoJSONSeq）を受けて切る → 自分の仮のファイルへ。束を受けてタイルへ詰める ═══
// 仮の束：タイルの行（"order/npix \t 層 \t 種別 \t 属性 \t 座標"）を、祖先の束ごとのファイルへ（粗い段＝top・Norder 6〜7＝Norder 6 の祖先・それより細かい段＝Norder 8 の祖先）。開いたままの口は持たない。
function worker() {
	const ID = workerData.id, buf = new Map(), CODE = { point: "n", line: "l", polygon: "a" }, TYPE = { n: "point", l: "line", a: "polygon" }; let buffered = 0, pieces = 0;
	const held = [];   // 親へ返すトンネルの way（坑口を決めてから切る）
	const flush = () => { for (const [k, a] of buf) fs.appendFileSync(path.join(TMP, `${k}.w${ID}.tsv`), a.join("")); buf.clear(); buffered = 0; };
	const anc = (t, lv) => { const c = cellOf(t.order, t.npix); return nestOf(lv, c.face, c.ix >> (t.order - lv), c.iy >> (t.order - lv)); };
	function put(t, layer, props) {
		if (CELL && (t.order < CELL[0] || Math.floor(t.npix / 4 ** (t.order - CELL[0])) !== CELL[1])) return;   // --cell の外
		const key = t.order < 6 ? "top" : t.order < 8 ? `a${anc(t, 6)}` : `b${anc(t, 8)}`;
		const line = `${t.order}/${t.npix}\t${layer}\t${CODE[t.type]}\t${JSON.stringify(props)}\t${t.parts.map(p => p.map(q => q[0] + " " + q[1]).join(" ")).join(";")}\n`;
		(buf.get(key) ?? buf.set(key, []).get(key)).push(line); buffered += line.length;
		if (buffered > 24e6) flush();
	}
	function emit(geom, cls) {
		if (ONLY && !ONLY.has(cls.layer)) return;
		let faces = null;
		for (let k = startOf(cls), top = cls.max ?? MAX; k <= top; k++) {
			if (!onGrid(k)) continue;
			let props = cls.props;
			if (k < cls.nameFrom && (props.name || props.ref)) { props = { ...props }; delete props.name; delete props.ref; }   // 粗い段は名前を持たない（大きさの節約）
			if (k < MAX && props.air) { props = { ...props }; delete props.air; }   // 2D の線の印（air）は最も細かい段だけ（粗い段は印の切れ目でつなぎ直す）
			if (k === MAX && cls.whole && geom.type === "line") {   // 径間：切らずに中点のタイルへ丸ごと
				const t = hpxWholeLine(geom, k, EXT);
				if (t) { if (FACE < 0 || Math.floor(t.npix / 4 ** k) === FACE) { put(t, cls.layer, props); pieces++; } continue; }
			}
			if (k === MAX && (WHOLE?.has(cls.layer) || cls.whole) && geom.type === "polygon") {
				const t = hpxWholeTile(geom, k, EXT);
				if (t) { if (FACE < 0 || Math.floor(t.npix / 4 ** k) === FACE) { put(t, cls.layer, props); pieces++; } continue; }
			}
			faces ??= hpxSplitFaces(geom, 1 / (2 ** MAX * EXT * 4));
			for (const f of faces) if (FACE < 0 || f.face === FACE) for (const t0 of hpxSliceFace(f, k, EXT)) {
				const t = k < MAX && !(TOPO && geom.type === "polygon" && TOPO_LAYERS.has(cls.layer)) ? hpxSimplify(t0, 1.5, 8, EXT) : t0;
				if (t) { put(t, cls.layer, props); pieces++; }
			}
		}
	}
	const signed = r => { let a = 0; for (let i = 0; i < r.length - 1; i++) a += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]; return a; };
	const orient = (r, outer) => (signed(r) > 0) === outer ? r : [...r].reverse();
	const tags = hs => { const t = {}; for (const m of (hs || "").matchAll(/"((?:[^"\\]|\\.)*)"=>"((?:[^"\\]|\\.)*)"/g)) t[m[1]] = m[2]; return t; };
	// CSV（GDAL の -f CSV -lco GEOMETRY=AS_WKT）の 1 行 → 列の値。引用符の中の "" は " 1 つ
	const csvRow = line => { const out = []; let i = 0; while (i <= line.length) { if (line[i] === '"') { let j = i + 1, v = ""; for (;;) { const k = line.indexOf('"', j); if (k < 0) { v += line.slice(j); i = line.length + 1; break; } if (line[k + 1] === '"') { v += line.slice(j, k + 1); j = k + 2; } else { v += line.slice(j, k); i = k + 2; break; } } out.push(v); } else { const k = line.indexOf(",", i); if (k < 0) { out.push(line.slice(i)); break; } out.push(line.slice(i, k)); i = k + 1; } } return out; };
	const ringOf = t => t.split(",").map(q => { q = q.trim(); const k = q.indexOf(" "), k2 = q.indexOf(" ", k + 1); return [+q.slice(0, k), +(k2 < 0 ? q.slice(k + 1) : q.slice(k + 1, k2))]; });
	function wkt(w) {   // → GeoJSON と同じ形の { type, coordinates }。読めない形は null
		const i = w.indexOf("("); if (i < 0) return null;
		const ty = w.slice(0, i).trim().split(" ")[0], j = w.lastIndexOf(")");
		if (ty === "LINESTRING") return { type: "LineString", coordinates: ringOf(w.slice(i + 1, j)) };
		if (ty === "MULTILINESTRING") return { type: "MultiLineString", coordinates: w.slice(i + 2, j - 1).split(/\)\s*,\s*\(/).map(ringOf) };
		if (ty === "POLYGON") return { type: "Polygon", coordinates: w.slice(i + 2, j - 1).split(/\)\s*,\s*\(/).map(ringOf) };
		if (ty === "MULTIPOLYGON") return { type: "MultiPolygon", coordinates: w.slice(i + 3, j - 2).split(/\)\)\s*,\s*\(\(/).map(q => q.split(/\)\s*,\s*\(/).map(ringOf)) };
		return null;
	}
	function cut(kind, rows, cols) {   // kind＝"lines"｜"multipolygons"｜"land"・cols＝CSV の列名（無ければ GeoJSONSeq）。返り＝採った件数
		let used = 0;
		for (const s of rows) {
			let t, g;
			if (cols) {
				const v = csvRow(s); t = {};
				for (let c = 0; c < cols.length; c++) { const k = cols[c], x = v[c]; if (x === undefined || x === "") continue; if (k === "WKT") g = wkt(x); else if (k === "other_tags") Object.assign(t, tags(x)); else if (k !== "osm_id") t[k] = x; }
			} else {
				const i = s.indexOf("{"); if (i < 0) continue;
				const f = JSON.parse(s.slice(i)), p = f.properties || {}; t = { ...tags(p.other_tags) }; g = f.geometry;
				for (const [k, v] of Object.entries(p)) if (v !== null && k !== "other_tags" && k !== "osm_id") t[k] = String(v);
			}
			if (!g) continue;
			if (g.type === "Point" || g.type === "MultiPoint") {   // 点（osmium export の --geometry-types に point を入れた時・ogr2ogr の points 層）
				const cls = classifyPoint(t); if (!cls) continue;
				used++; emit({ type: "point", coords: [g.type === "Point" ? [g.coordinates] : g.coordinates] }, cls); continue;
			}
			if (kind === "mixed" ? g.type === "LineString" || g.type === "MultiLineString" : kind === "lines") {
				const cls = classifyLine(t); if (!cls) continue;
				const coords = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : null; if (!coords) continue;
				used++;
				if (TUNNELS && cls.layer === "roads" && cls.props.is_tunnel && (!ONLY || ONLY.has("roads"))) { held.push({ parts: coords, cls }); continue; }   // 坑口は親が全部を見てから
				emit({ type: "line", coords }, cls);
			} else {
				const cls = kind === "land" ? { layer: "earth", min: MIN, max: LAND_MAX, props: { kind: "earth" }, nameFrom: 99 } : classifyPoly(t); if (!cls) continue;
				const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : null; if (!polys) continue;
				used++; emit({ type: "polygon", coords: polys.flatMap(rings => rings.map((r, j) => orient(r, j === 0))) }, cls);   // 外周＝反時計回り（正の面積）・穴＝時計回りにそろえる（y が上向きの約束）
			}
		}
		return used;
	}
	// 地理院の 1 タイル（メルカトル z/x/y）→ Norder k の切れ。タイルの枠で切る＝隣のタイルの縁取り分と二重にならない。建物は切らずに代表点のタイルだけで採る
	let hix, pix, nix;   // OSM の高さの引き・PLATEAU の屋根の点の引き。OSM の高さの引き（仮の束の osm-heights/＝z12 の升ごと・要る升だけ読む）
	const withHeight = (props, rings) => { if (hix === undefined) { const d = path.join(TMP, "osm-heights"); hix = GSI_HEIGHTS && fs.existsSync(d) ? osmHeightDir(d) : null; } if (pix === undefined) pix = GSI_PLATEAU ? plateauDir(GSI_PLATEAU) : null; const h = gsiBuildingHeight(hix, rings, props.kind_detail, pix); return h ? { ...props, ...h } : props; };
	function cutGsi({ k, z, x, y, view, data }) {
		let seen = 0, used = 0; const bpieces = [];
		const tile = decodeMVT(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
		for (const [L, lay] of Object.entries(tile)) for (const f of lay.features) {
			seen++;
			if (!gsiFlagOk(f.props, view, L)) continue;
			const c = classifyGsi(L, f.props, f.type); if (!c) continue;
			if (c.layer === "buildings" ? k !== MAX : k < snapMin(c.min)) continue;
			if (ONLY && !ONLY.has(c.layer)) continue;
			if (c.layer === "buildings") {   // 割らない：枠の中の建物はそのまま・枠をまたぐ建物は欠片にして親へ（全部読んだ後に gsiStitch でつなぐ）
				const b = gsiBuildingPart(f, z, x, y, lay.extent); if (!b) continue;
				used++;
				if (b.piece) bpieces.push({ rings: b.piece.rings, props: c.props, ext: lay.extent }); else if (b.whole) emit(b.whole, { layer: c.layer, min: k, max: k, props: withHeight(c.props, b.whole.coords), nameFrom: 0, whole: true });
				continue;
			}
			// 川の線：細かい段（RIVER_COARSE_ORDER より細かく RIVER_FINE_ORDER より粗い）は地理院の細かい川の線を使わず、RIVER_COARSE_ORDER の線をそこまで使い回す（用水路は RIVER_FINE_ORDER から）
			const river = L === "RvrCL"; if (river && k > RIVER_COARSE_ORDER && k < RIVER_FINE_ORDER) continue;
			const g = gsiGeomToLonLat(f, z, x, y, lay.extent); if (!g) continue;
			let props = c.props;
			if (c.layer === "places" && GSI_NAMES) {   // 英語名＝同じ名前で一番近い OSM の地名・駅から
				if (nix === undefined) nix = osmNameFile(path.join(TMP, "osm-names.json"));
				const q = g.coords[0][0], en = nix ? nix(props.name, props.kind, q[0], q[1]) : null; if (en) props = { ...props, "name:en": en };
			}
			used++; emit(g, { layer: c.layer, min: k, max: river && k === RIVER_COARSE_ORDER ? RIVER_FINE_ORDER - 1 : k, props, nameFrom: 0 });
		}
		return { seen, used, bpieces };
	}
	const postStats = newPostStats(); let postLogged = 0;   // --roads-thin の数（働き手ごと・20 万タイルごとに 1 行）
	async function pack(files) {   // 1 つの束（働き手ごとのファイルの組）→ タイル。返り＝[相対パス, 大きさ] の列
		// 記憶を抑える：まず行を文字列のままタイルごとに分け（＝ファイルの大きさ程度）、座標の配列に開くのは 1 タイルずつ（開いた配列は文字列の 20 倍ほど重い＝束ごと開くと全国で 100 GB 級になった・2026-11-27）
		const by = new Map(), made = [];
		for (const file of files) for (const l of linesSync(path.join(TMP, file))) {   // 同期で読む（全球の焼きで、この段の読みもスレッドプールごと止まった・lib/read-chunks.mjs）
			if (!l) continue;
			const i = l.indexOf("\t"), key = l.slice(0, i);
			if (FACE >= 0) { const j = key.indexOf("/"); if (Math.floor(+key.slice(j + 1) / 4 ** +key.slice(0, j)) !== FACE) continue; }   // 面を選んで詰める（top の束は全部の面が混ざっている）
			(by.get(key) ?? by.set(key, []).get(key)).push(l.slice(i + 1));
		}
		const ord = (a, b) => { const n = Math.min(a.length, b.length); for (let i = 0; i < n; i++) { const d = a[i][0] - b[i][0] || a[i][1] - b[i][1]; if (d) return d; } return a.length - b.length; };   // 部品の並びを決める（働き手の数・届く順によらず同じタイルになるように）＝座標の辞書順（近い物が隣に来る＝差分が小さい）
		for (const [key, rows] of by) {
			by.set(key, null);
			const tl = new Map();
			for (const l of rows) {
				const [layer, ty, props, co] = l.split("\t");
				const parts = co.split(";").map(s => { const v = s.split(" ").map(Number), p = []; for (let i = 0; i < v.length; i += 2) p.push([v[i], v[i + 1]]); return p; });
				const fs_ = tl.get(layer) ?? tl.set(layer, { list: [], lines: new Map() }).get(layer);
				if (ty === "l" && !props.startsWith('{"kind":"span"')) { const g = fs_.lines.get(props); if (g) g.push(...parts); else fs_.lines.set(props, parts); }   // 線は属性ごとに束ねる（径間は 1 本ずつ＝つながない）
				else fs_.list.push({ type: TYPE[ty], parts, props: JSON.parse(props), key: props });
			}
			const [k, n] = key.split("/").map(Number), rel = hpxPath(k, n, "mvt"), out = path.join(OUT, rel);
			for (const fs_ of tl.values()) for (const [props, raw] of fs_.lines) {
				let parts = hpxMergeLines(raw.sort(ord), EXT, k < MAX ? 4 : 0);
				if (k < MAX) parts = hpxSimplify({ order: k, npix: n, type: "line", parts }, 1.5, 0, EXT)?.parts ?? [];
				if (parts.length) fs_.list.push({ type: "line", parts: parts.sort(ord), props: JSON.parse(props), key: props });
			}
			if (GROUND_DEM && tl.get("buildings")) {   // 建物の足元の地面の高さ
				const dem = groundDem(), ll = [0, 0];
				for (const f of tl.get("buildings").list) {
					if (f.type !== "polygon" || !f.parts.length) continue;
					const r = f.parts[0]; let sx = 0, sy = 0; for (const q of r) { sx += q[0]; sy += q[1]; }
					hpxTilePointLonLat(k, n, sx / r.length, sy / r.length, EXT, ll);
					const h = await dem.height(ll[0], ll[1], GROUND_ORDER);
					if (Number.isFinite(h)) f.props = { ...f.props, ground: Math.round(h / GROUND_STEP) * GROUND_STEP };
				}
			}
			if (TOPO && k < MAX) {   // 境目を共有したまま間引く（面だけ・線と点はそのまま）
				const polys = {}, rest = {};
				for (const L of TOPO_LAYERS) { const fs_ = tl.get(L); if (!fs_) continue; polys[L] = fs_.list.filter(f => f.type === "polygon"); rest[L] = fs_.list.filter(f => f.type !== "polygon"); }
				const fine = k >= LANDUSE_MAX, r = topoSimplify(polys, { tol: fine ? 2 : EXT / 512, minArea: fine ? 16 : 4 * (EXT / 512) ** 2, extent: EXT });
				for (const L of Object.keys(polys)) tl.get(L).list = [...r[L], ...rest[L]];
			}
			if (ROADS_THIN) {   // 道を軽く・湖の中の川の線を切る（lib/base-post.mjs）
				const lay = new Map([...tl].map(([L, v]) => [L, v.list])), r = postBaseTile(k, lay, { ext: EXT, fine: MAX, tol: ROAD_TOL, minLen: ROAD_MIN_LEN, stats: postStats });
				for (const [L, v] of tl) v.list = r[L] ?? [];
			}
			for (const fs_ of tl.values()) fs_.list.sort((a, b) => a.type < b.type ? -1 : a.type > b.type ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : ord(a.parts[0], b.parts[0]) || a.parts.length - b.parts.length);
			const b = encodeHpxVt(LAYERS.filter(L => tl.get(L)?.list.length).map(L => ({ name: L, extent: EXT, features: tl.get(L).list })));
			if (!b.length) continue;
			fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, b); made.push([rel, b.length]);
		}
		return made;
	}
	parentPort.on("message", m => {
		if (m.raw) m.rows = Buffer.from(m.raw.buffer, m.raw.byteOffset, m.raw.byteLength).toString("utf8").split("\n");   // 生の塊（行の切れ目で終わる）＝行に割るのは働き手
		if (m.rows) { const p0 = pieces, used = cut(m.kind, m.rows, m.cols); parentPort.postMessage({ cut: 1, seen: m.rows.length, used, pieces: pieces - p0, tunnels: held.splice(0) }); }
		else if (m.tlines) { const p0 = pieces; for (const t of m.tlines) emit({ type: "line", coords: t.parts }, t.cls); parentPort.postMessage({ cut: 1, seen: 0, used: 0, pieces: pieces - p0 }); }   // 坑口を付けたトンネル
		else if (m.gsi) { const p0 = pieces, r = cutGsi(m.gsi); parentPort.postMessage({ cut: 1, seen: r.seen, used: r.used, pieces: pieces - p0, bpieces: r.bpieces }); }
		else if (m.bgroups) { const p0 = pieces; for (const g of m.bgroups) emit({ type: "polygon", coords: g.coords }, { layer: "buildings", min: MAX, max: MAX, props: withHeight(g.props, g.coords), nameFrom: 0, whole: true }); parentPort.postMessage({ cut: 1, seen: 0, used: 0, pieces: pieces - p0 }); }
		else if (m.flush) { flush(); parentPort.postMessage({ flushed: 1 }); }
		else if (m.files) pack(m.files).then(packed => { if (ROADS_THIN && postStats.tiles - postLogged >= 200000) { postLogged = postStats.tiles; console.log(`  [roads-thin w${ID}] ${JSON.stringify(postStats)}`); } parentPort.postMessage({ packed }); });
	});
}

// ═══ 親：読む口を回して行を配る → 束を配って詰めさせる → 目次 ═══
// Promise.all は 2^21（約 210 万）件を超えると件数の二乗で遅くなる（V8・全国の地理院 N13 は約 210 万タイル＝18:49〜19:20 に空回り・2026-12-05）＝10 万件ずつ待つ
async function allOf(a) { for (let i = 0; i < a.length; i += 100000) await Promise.all(a.slice(i, i + 100000)); }
async function main() {
	const t0 = Date.now(); let pbf = opt("pbf"), source = "OpenStreetMap";
	const PACK_ONLY = process.argv.includes("--pack-only");   // 読む・切るを飛ばして、残っている仮の束（<out>-tmp）から詰め直す（詰める段で落ちた時のやり直し）
	if (GSI) source = `国土地理院最適化ベクトルタイル（${new Date().toISOString().slice(0, 10)} 取得）を加工して作成`;
	if (GSI && GSI_PLATEAU && (!ONLY || ONLY.has("buildings"))) source += "・建物の高さの一部は 3D都市モデル（Project PLATEAU）国土交通省（CC BY 4.0）を加工して作成";
	if (GSI && GSI_HEIGHTS && (!ONLY || ONLY.has("buildings"))) source += "・建物の高さの一部は © OpenStreetMap contributors（ODbL）";
	if (GSI && GSI_NAMES && (!ONLY || ONLY.has("places"))) source += "・地名の英語名は © OpenStreetMap contributors（ODbL）";
	if (GSI && MIXED && ONLY?.has("power")) source += "・送電線と鉄塔は © OpenStreetMap contributors（ODbL）";
	if (!LINES && !POLYS && !MIXED && !PACK_ONLY && !GSI) {
		if (!pbf) {
			pbf = path.join(OSM, "japan-latest.osm.pbf");
			if (!fs.existsSync(pbf)) { fs.mkdirSync(OSM, { recursive: true }); console.log(`PBF を取る：${GEOFABRIK}`); execFileSync("curl", ["-fL", "--retry", "5", "-o", pbf + ".part", GEOFABRIK], { stdio: "inherit" }); fs.renameSync(pbf + ".part", pbf); }
		}
		try { execFileSync("ogr2ogr", ["--version"], { stdio: "ignore" }); } catch { console.error("ogr2ogr が無い＝brew install gdal"); process.exit(1); }
		source = `OpenStreetMap（${path.basename(pbf)}）`;
	}
	if (PACK_ONLY && !fs.existsSync(TMP)) { console.error(`--pack-only：仮の束が無い（${path.relative(ROOT, TMP)}）`); process.exit(1); }
	if (!PACK_ONLY) { fs.rmSync(TMP, { recursive: true, force: true }); fs.mkdirSync(TMP, { recursive: true }); }
	console.log(`[hpx-osm] Norder ${MIN}..${MAX}・刻み ${EXT}${BOX ? `・範囲 ${BOX.join(",")}` : ""}・働き手 ${JOBS} → ${path.relative(ROOT, OUT)}`);

	if (GSI && GSI_NAMES && !PACK_ONLY && (!ONLY || ONLY.has("places"))) {   // 働き手より先に、英語名を持つ OSM の地名・駅だけを小さくしておく
		fs.mkdirSync(TMP, { recursive: true });
		const n = await prepareOsmNames(path.resolve(GSI_NAMES), path.join(TMP, "osm-names.json"), BOX ?? JAPAN_BOX);
		console.log(`  OSM の英語名：${n} 点（${path.basename(GSI_NAMES)}）`);
	}
	if (GSI && GSI_HEIGHTS && !PACK_ONLY && (!ONLY || ONLY.has("buildings"))) {   // 働き手より先に、高さの分かる OSM の建物だけを小さくしておく
		const n = await prepareOsmHeights(path.resolve(GSI_HEIGHTS), path.join(TMP, "osm-heights"), BOX ?? JAPAN_BOX, osmBuildingHeight);
		console.log(`  OSM の高さ：${n} 棟（${path.basename(GSI_HEIGHTS)}）`);
	}
	// 鉄塔と径間の 3D（--power-opl）：--mixed の送電線と鉄塔を、3D の属性を付けた鉄塔・径間・印を付けた線に置き換えた仮の GeoJSONSeq を先に作る
	let mixedIn = MIXED;
	if (POWER_OPL && MIXED && POWER_ON && !PACK_ONLY) {
		const t1 = Date.now(), keep = [], lines = [], inBox = c => !BOX || c.some(q => q[0] >= BOX[0] && q[0] <= BOX[2] && q[1] >= BOX[1] && q[1] <= BOX[3]);
		for (const l of fs.readFileSync(MIXED, "utf8").split("\n")) {
			const i = l.indexOf("{"); if (i < 0) continue;
			const f = JSON.parse(l.slice(i)), pw = f.properties?.power;
			if (pw === "tower") continue;   // 鉄塔は OPL から立て直す
			if ((pw === "line" || pw === "minor_line") && f.geometry) { const cs = f.geometry.type === "LineString" ? f.geometry.coordinates : f.geometry.coordinates.flat(); if (inBox(cs)) lines.push(f); continue; }
			keep.push(l.slice(i));
		}
		if (/^https?:/.test(GROUND_DEM ?? "")) {   // 標高の束を URL から（鉄塔の地面だけ・親の中で読む＝建物の ground の焼きは手元の束のみ）
			const dp = new Map(); gdem = createHpxDem({ index: checkHpxDemIndex(await readHpxIndex(GROUND_DEM, null, fetch, "dem")), lowMem: true,
				fetchRaw: async (o, n) => { const c = cellOf(o, n); if (!dp.has(c.face)) dp.set(c.face, openPMTiles(`${GROUND_DEM}face${c.face}.pmtiles`)); const t = await (await dp.get(c.face)).get(o, c.ix, c.iy); return t ? new Uint8Array(t.data) : null; } });
		}
		const r = await power3d({ opl: path.resolve(POWER_OPL), gsiLines: lines, gsiOnly: process.argv.includes("--power-gsi-only"), height: GROUND_DEM ? (lon, lat) => groundDem().height(lon, lat, GROUND_ORDER) : null, groundStep: 1, box: BOX });   // 鉄塔の足元は 1 m 刻み（2026-12-25 Kenji「刻みを粗く」・線の高さの --ground-step とは別）
		mixedIn = path.join(TMP, "power3d.geojsonseq");
		fs.writeFileSync(mixedIn, keep.concat(r.features.map(f => JSON.stringify(f))).join("\n") + "\n");
		fs.writeFileSync(`${path.resolve(OUT)}-added.geojsonseq`, r.added.map(f => JSON.stringify(f) + "\n").join(""));   // 足した鉄塔（束の外・確かめ用）
		console.log(`  鉄塔と径間の 3D：${JSON.stringify(r.stats)}・${((Date.now() - t1) / 1000).toFixed(0)} 秒`);
		if (!GROUND_DEM) console.log("  ⚠ --ground-dem が無い＝鉄塔の地面（gnd）を焼かない（描く側が標高の束から引く）");
	}
	// 働き手の群れ：仕事（msg）を空いた働き手へ。返事 1 つで 1 仕事が終わる
	const ws = [], idle = [], queue = []; let waiters = [];
	const pump = () => { while (idle.length && queue.length) { const w = idle.pop(), j = queue.shift(); w.job = j; w.postMessage(j.msg); } if (queue.length < JOBS * 2) { const a = waiters; waiters = []; for (const r of a) r(); } };
	for (let id = 0; id < JOBS; id++) {
		const w = new Worker(SELF, { workerData: { id }, argv: process.argv.slice(2) });
		w.on("message", r => { const j = w.job; w.job = null; idle.push(w); j.done(r); pump(); });
		w.on("error", e => { console.error(`\n働き手 ${id} が落ちた：`, e); process.exit(1); });
		ws.push(w); idle.push(w);
	}
	const run = msg => new Promise(done => { queue.push({ msg, done }); pump(); });
	const room = () => queue.length < JOBS * 2 ? null : new Promise(r => waiters.push(r));   // 配りすぎない（読む口を待たせる）

	// ── 読む：ogr2ogr の CSV（形は WKT）か、検定用のファイル（GeoJSONSeq か同じ CSV）を 2,000 行ずつ配る。線と面は同時 ──
	const st = { lines: { seen: 0, used: 0 }, multipolygons: { seen: 0, used: 0 }, land: { seen: 0, used: 0 }, mixed: { seen: 0, used: 0 }, points: { seen: 0, used: 0 } }; let pieces = 0, lastTick = 0;
	const stopWatch = stallWatch(() => st.lines.seen + st.multipolygons.seen + st.land.seen + st.mixed.seen + st.points.seen + pieces, +opt("stall-warn", 600), "読む・切る");   // --stall-warn=<秒>（既定 600・0 で無し）
	const tick = force => { const now = Date.now(); if (!force && now - lastTick < 2000) return; lastTick = now; process.stdout.write(`\r線 ${st.lines.seen} 件（採った ${st.lines.used}）・面 ${st.multipolygons.seen} 件（採った ${st.multipolygons.used}）・混ざり ${st.mixed.seen} 件（採った ${st.mixed.used}）・陸 ${st.land.seen} 件・タイルの切れ ${pieces}・${((now - t0) / 1000).toFixed(0)} 秒   `); };
	const tunnelWays = [];
	const keepTunnels = r => { if (r.tunnels?.length) for (const t of r.tunnels) tunnelWays.push(t); };
	// トンネル：つないで坑口を決め、坑口の地面の高さを引いて属性 tun を付け、働き手に切らせる
	async function feedTunnels() {
		if (!tunnelWays.length) return;
		const t1 = Date.now(), ps = tunnelPortals(tunnelWays.map(w => ({ parts: w.parts, group: w.cls.props.kind === "rail" ? "r" : "h" })));
		const hs = new Map(); let withTun = 0;
		if (!GROUND_DEM) console.warn(`\n  トンネル ${tunnelWays.length} 本：--ground-dem が無い＝坑口を付けない（描く側は地面に沿わせる）`);
		// 坑口の高さは先にまとめて引く（2026-12-18）：点を標高タイル（Norder GROUND_ORDER）の順に並べ、同じタイルの点を続けて引く＝各タイルを 1 度だけ読む。
		// 前は way の順に 1 点ずつ待った＝点の順がバラバラで標高の控えを読み捨て続け、約 60 点/秒（坑口 51 万点で 2.4 時間・面 0 のアルプスで何時間も止まった）
		if (GROUND_DEM) {
			const pts = new Map();
			for (const p of ps) if (p) for (const q of p) { const k = q[0] + "," + q[1]; if (!pts.has(k)) pts.set(k, [q[0], q[1], lonLatToNest(q[0], q[1], GROUND_ORDER)]); }
			const order = [...pts].sort((a, b) => a[1][2] - b[1][2]), dem = groundDem(), LANES = 8;
			let next = 0;
			await Promise.all(Array.from({ length: LANES }, async () => { while (next < order.length) { const [k, [lon, lat]] = order[next++]; hs.set(k, await dem.height(lon, lat, GROUND_ORDER)); } }));
		}
		const jobs = []; let batch = [];
		for (let i = 0; i < tunnelWays.length; i++) {
			const w = tunnelWays[i], p = ps[i];
			if (GROUND_DEM && p) {
				const h = [];
				for (const q of p) { const k = q[0] + "," + q[1]; let v = hs.get(k); if (v === undefined) { v = await groundDem().height(q[0], q[1], GROUND_ORDER); hs.set(k, v); } h.push(v); }
				if (h.every(Number.isFinite)) { w.cls = { ...w.cls, props: { ...w.cls.props, tun: tunnelAttr(p, h) } }; withTun++; }
			}
			batch.push(w);
			if (batch.length >= 2000) { jobs.push(run({ tlines: batch }).then(r => { pieces += r.pieces; tick(); })); batch = []; const r = room(); if (r) await r; }
		}
		if (batch.length) jobs.push(run({ tlines: batch }).then(r => { pieces += r.pieces; tick(); }));
		await allOf(jobs);
		console.log(`\n  トンネル：way ${tunnelWays.length} 本・坑口を付けた ${withTun} 本・坑口 ${hs.size} 点・${((Date.now() - t1) / 1000).toFixed(0)} 秒`);
		tunnelWays.length = 0;
	}
	async function feed(layer, file, want) {
		let input, ogr = null;
		if (file) input = Readable.from(readChunks(file));   // FIFO は同期読み（lib/read-chunks.mjs）
		else if (layer === "land") {   // 陸の多角形（shp）→ CSV（形は WKT）
			const args = ["-f", "CSV", "/vsistdout/", LAND, "-lco", "GEOMETRY=AS_WKT"]; if (BOX) args.push("-spat", ...BOX.map(String));
			ogr = spawn("ogr2ogr", args, { stdio: ["ignore", "pipe", "inherit"] }); input = ogr.stdout;
		} else {
			// GDAL の版で列が違う（railway が列か other_tags か）＝先に列を見て、在る列だけで条件と選択を組む
			const info = execFileSync("ogrinfo", ["-so", pbf, layer], { encoding: "utf8" }), cols = new Set([...info.matchAll(/^(\w+): \w+/gm)].map(m => m[1]));
			const has = want.filter(c => cols.has(c)), where = [...has.map(c => `${c} IS NOT NULL`), ...want.filter(c => !cols.has(c)).map(c => `other_tags LIKE '%"${c}"=>%'`)].join(" OR ");
			// 出力は CSV（形は WKT）：GeoJSONSeq の書き手は 1 件出すごとに記憶を抱え込み、日本全体の面で 204 GB になった（GDAL 3.13.3・Mac で切り分け・2026-11-27）。CSV は 0.3 GB のまま
			const args = ["-f", "CSV", "/vsistdout/", pbf, layer, "-where", where, "-select", ["osm_id", ...(cols.has("name") ? ["name"] : []), ...has, "other_tags"].join(","), "-lco", "GEOMETRY=AS_WKT"];
			if (BOX) args.push("-spat", ...BOX.map(String));
			ogr = spawn("ogr2ogr", args, { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, OGR_INTERLEAVED_READING: "YES", OSM_MAX_TMPFILE_SIZE: "4096" } });
			input = ogr.stdout;
		}
		const jobs = []; let rows = [], cols, first = true, pend = null;
		if (layer === "mixed") {   // 行に割らずに塊のまま配る（親の readline が詰まりになった＝ヨーロッパの試し焼き・2026-11-29）。塊は改行で終わる所で切る
			let parts = [], size = 0, tail = null;
			const sendRaw = () => { const raw = Buffer.concat(parts, size); parts = []; size = 0; jobs.push(run({ kind: layer, raw }).then(r => { st[layer].seen += r.seen; st[layer].used += r.used; pieces += r.pieces; keepTunnels(r); tick(); })); };
			for await (const chunk of file ? readChunks(file) : input) {
				const i = chunk.lastIndexOf(10);
				if (i < 0) { tail = tail ? Buffer.concat([tail, chunk]) : chunk; continue; }
				if (tail) { parts.push(tail); size += tail.length; tail = null; }
				parts.push(chunk.subarray(0, i + 1)); size += i + 1;
				if (i + 1 < chunk.length) tail = chunk.subarray(i + 1);
				if (size >= 4 << 20) { sendRaw(); const r = room(); if (r) await r; }
			}
			if (tail) { parts.push(tail); size += tail.length; }
			if (size) sendRaw();
			await allOf(jobs); return;
		}
		const send = () => { const n = rows; rows = []; jobs.push(run({ kind: layer, rows: n, cols }).then(r => { st[layer].seen += r.seen; st[layer].used += r.used; pieces += r.pieces; keepTunnels(r); tick(); })); };
		for await (let s of readline.createInterface({ input, crlfDelay: Infinity })) {
			if (first) { first = false; if (/^"?WKT"?,/.test(s)) { cols = s.split(",").map(c => c.replace(/^"|"$/g, "")); continue; } }   // 1 行目が列名なら CSV（そうでなければ GeoJSONSeq）
			if (cols) {   // 引用符の中の改行で行が割れていたら、次の行とつなぐ（引用符の数が奇数＝まだ中）
				if (pend !== null) { s = pend + "\n" + s; pend = null; }
				let q = 0; for (let i = s.indexOf('"'); i >= 0; i = s.indexOf('"', i + 1)) q++;
				if (q & 1) { pend = s; continue; }
			}
			rows.push(s);
			if (rows.length >= 2000) { send(); const r = room(); if (r) await r; }
		}
		if (rows.length) send();
		await allOf(jobs);
		if (ogr) { const code = await new Promise(r => ogr.exitCode !== null ? r(ogr.exitCode) : ogr.on("close", r)); if (code) { console.error(`\nogr2ogr（${layer}）が ${code} で止まった`); process.exit(1); } }
	}
	// 線と面を同時に読むのは --readers=2 の時だけ：面を読む ogr2ogr は日本全体で 100 GB 超の記憶を使った（Mac で実測・2026-11-27）＝既定は 1 本ずつ
	const fl = () => LINES || pbf ? feed("lines", LINES, ["highway", "railway", "waterway"]) : null, fp = () => POLYS || pbf ? feed("multipolygons", POLYS, ["building", "natural", "landuse", "waterway", "leisure"]) : null;
	const fpt = () => pbf && (!ONLY || ONLY.has("places")) ? feed("points", null, ["place", "railway"]) : null;   // 点（地名・駅）＝ogr2ogr の points 層
	// 地理院：段ごとに使う z のタイルを箱の中で引いて配る（無いタイル＝海は索引だけで飛ばす）。読みは同時に 24 本まで
	async function feedGsi() {
		const pm = await openPMTiles(GSI), box = BOX ?? JAPAN_BOX, st_ = st.mixed, bpieces = []; let bz = 16, bext = 4096;
		const ks = []; for (let k = MIN; k <= MAX; k++) if (!(ONLY && ONLY.size === 1 && ONLY.has("buildings") && k !== MAX)) ks.push(k);
		for (const k of ks) {
			// 建物だけの束は段によらず地理院 z16 の z17 の見え方から（2026-12-10・段飛ばしの試し＝建物は Norder 12 の束）
			const { z, view } = ONLY && ONLY.size === 1 && ONLY.has("buildings") ? { z: 16, view: "hi" } : gsiZoomFor(k), r = gsiTileRange(box, z), jobs = [], inflight = new Set(); let n = 0;
			for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
				const p = (async () => { const t = await pm.get(z, x, y); if (!t) return; n++; jobs.push(run({ gsi: { k, z, x, y, view, data: t.data } }).then(q => { st_.seen += q.seen; st_.used += q.used; pieces += q.pieces; if (q.bpieces?.length) { bz = z; bext = q.bpieces[0].ext; for (const b of q.bpieces) bpieces.push(b); } tick(); })); })();
				inflight.add(p); p.finally(() => inflight.delete(p));
				if (inflight.size >= 24) await Promise.race(inflight);
				const w = room(); if (w) await w;
			}
			await Promise.all(inflight); await allOf(jobs);
			console.log(`\n  Norder ${k} ← 地理院 z${z}（${view === "hi" ? "z17 の見え方" : "z16 以下の見え方"}）：${n} 枚`);
		}
		if (bpieces.length) {   // 枠をまたいだ建物の欠片をつないで 1 棟ずつ配る（地理院の extent は 4096＝欠片の座標もその刻み）
			const groups = gsiStitch(bpieces, bz, bext), joined = groups.filter(g => g.parts > 1).length, jobs = [];
			console.log(`  枠をまたぐ建物：欠片 ${bpieces.length} → ${groups.length} 棟（つないだ ${joined} 棟）`);
			bpieces.length = 0;
			for (let i = 0; i < groups.length; i += 2000) { jobs.push(run({ bgroups: groups.slice(i, i + 2000) }).then(q => { pieces += q.pieces; tick(); })); const w = room(); if (w) await w; }
			await allOf(jobs);
		}
		const s_ = pm.stats(); if (s_.requests) console.log(`  地理院から ${s_.requests} 回・${(s_.fetched / 1e6).toFixed(0)} MB 読んだ`);
		pm.close();
	}
	if (GSI && !PACK_ONLY) await feedGsi();
	else if (PACK_ONLY) console.log("読む・切るは飛ばす（--pack-only）"); else if (+opt("readers", 1) >= 2) await Promise.all([fl(), fp()]); else { await fl(); await fp(); }
	if (!PACK_ONLY && !GSI) await fpt();
	if (MIXED && !PACK_ONLY) await feed("mixed", mixedIn, []);
	if (LAND && !PACK_ONLY && (!ONLY || ONLY.has("earth"))) await feed("land", null, []);
	if (!PACK_ONLY) await feedTunnels();
	if (!PACK_ONLY) { idle.length = 0; await Promise.all(ws.map(w => new Promise(done => { w.job = { done }; w.postMessage({ flush: 1 }); })));   // 全員の残りを書き出す（1 人ずつ名指しで＝返事で空きに戻る）
	}
	stopWatch(); tick(true);
	const seen = st.lines.seen + st.multipolygons.seen + st.land.seen + st.mixed.seen + st.points.seen, used = st.lines.used + st.multipolygons.used + st.land.used + st.mixed.used + st.points.used, tRead = (Date.now() - t0) / 1000;
	console.log(`\n読み終わり：${seen} 件を見た・採った ${used} 件・タイルの切れ ${pieces}・${tRead.toFixed(0)} 秒`);

	// ── 束ごとにタイルへ詰める（束＝働き手ごとのファイルの組・大きい束から配る）──
	fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
	const groups = new Map(); for (const f of fs.readdirSync(TMP)) { if (!/\.w\d+\.tsv$/.test(f)) continue;   /* 仮の束だけ（osm-heights/ などは拾わない） */ const k = f.slice(0, f.indexOf(".w")); if (FACE >= 0 && k !== "top" && Math.floor(+k.slice(1) / 4 ** (k[0] === "a" ? 6 : 8)) !== FACE) continue; const g = groups.get(k) ?? groups.set(k, { files: [], size: 0 }).get(k); g.files.push(f); g.size += fs.statSync(path.join(TMP, f)).size; }
	const written = [], perBytes = {}, perMax = {}, perOrder = {}; let bytes = 0, big = 0;
	await Promise.all([...groups.values()].sort((a, b) => b.size - a.size).map(g => run({ files: g.files }).then(r => {
		for (const [rel, n] of r.packed) { const k = +/^Norder(\d+)/.exec(rel)[1]; written.push(rel); bytes += n; if (n > 500e3) big++; perOrder[k] = (perOrder[k] || 0) + 1; perBytes[k] = (perBytes[k] || 0) + n; perMax[k] = Math.max(perMax[k] || 0, n); }
		process.stdout.write(`\rタイル：${written.length} 枚・${(bytes / 1e6).toFixed(0)} MB   `);
	})));
	for (const w of ws) await w.terminate();
	if (!process.argv.includes("--keep-tmp")) fs.rmSync(TMP, { recursive: true, force: true });
	{   // 並べる：段 → npix（＝パスの数字順と同じ並び）。localeCompare は 1,815 万枚で分単位＝数の鍵で（13 秒）
		const key = rel => { const m = /^Norder(\d+)\/Dir\d+\/Npix(\d+)/.exec(rel); return +m[1] * 2 ** 40 + +m[2]; };
		const ks = Float64Array.from(written, key), ix = Uint32Array.from(written, (_, i) => i).sort((a, b) => ks[a] - ks[b]), w = Array.from(ix, i => written[i]);
		for (let i = 0; i < w.length; i++) written[i] = w[i];
	}
	// 地理院の束：中身を持つ範囲（Norder 7 のセル）＝描く側は、この中では本体の置き換える層を捨て、本体より細かい段（Norder 13）まで読む
	const COVER = 7, cover = new Set();
	if (GSI) for (const rel of written) { const k = +/^Norder(\d+)/.exec(rel)[1], n = +/Npix(\d+)/.exec(rel)[1]; if (k >= COVER) cover.add(Math.floor(n / 4 ** (k - COVER))); }
	fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({ made: new Date().toISOString(), lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), source: GSI ? source : `${source}・© OpenStreetMap contributors・ODbL`, ...(GSI ? { replaces: ONLY && ONLY.size === 1 && ONLY.has("buildings") ? ["buildings"] : GSI_REPLACES.filter(L => !ONLY || ONLY.has(L)) } : {})   /* 建物の束も replaces＝buildings＝日本の中（cover）は OSM の建物を出さない（無いと OSM と地理院の建物が重なる・2026-12-05） */, layers: (ONLY ? LAYERS.filter(L => ONLY.has(L)) : LAYERS).filter(L => GSI ? L !== "earth" && L !== "landuse" : L !== "boundaries"), minOrder: MIN, maxOrder: MAX, ...(STEP > 1 ? { levels: { step: STEP, zoomOffset: ZOOM_OFFSET } } : {}), ...(cover.size ? { cover: { order: COVER, cells: [...cover].sort((a, b) => a - b) } } : {}), extent: EXT, ...writeTileList(OUT, written, opt("tile-list-inline") ? +opt("tile-list-inline") : undefined), bytes }) + "\n");   // 一覧が大きい（100 万枚超）時は tiles.txt へ（lib/tile-list.mjs）
	const orders = Object.keys(perOrder).map(Number).sort((a, b) => a - b), tAll = (Date.now() - t0) / 1000;
	console.log(`\n[hpx-osm] ${written.length} 枚・${(bytes / 1e6).toFixed(1)} MB・500 KB を超えるタイル ${big} 枚・段ごと ${orders.map(k => `N${k}:${perOrder[k]}`).join(" ")}・${tAll.toFixed(0)} 秒（読む・切る ${tRead.toFixed(0)}・詰める ${(tAll - tRead).toFixed(0)}）`);
	console.log(`  段ごとの大きさ（枚・合計・1 枚の最大）：${orders.map(k => `N${k} ${perOrder[k]} 枚 ${(perBytes[k] / 1e6).toFixed(1)} MB 最大 ${(perMax[k] / 1e3).toFixed(0)} KB`).join("／")}`);
}
if (isMainThread) await main(); else worker();
