// 内製コードが MapLibre 形の口を呼んでいる所の許可表（MapLibre 互換の台帳 R8・2026-09-26）。
// MapLibre 形の口（addLayer・addSource・setPaintProperty…・ML 形 gadget）は、互換の段で意味（既定値・type とジオメトリ・式・zoom の dz）が
// MapLibre へ寄る。内製の呼び手がそれを知らずに増える／減ると、意図しない見た目の変化が門をすり抜ける＝数を固定して、変わったら人が見る。
// 変わった時：その呼び手が「MapLibre の意味で良い」のか「ネイティブの口（addGint・symCtl 等）へ移すべき」かを決めてから、下の表を直す。
// 使い方：node packages/globe/tests/internal-callers.mjs（--update で表を今の数に書き換えて表示＝貼り直す用）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DIRS = ["packages/globe/src", "packages/ortho-core/src", "packages/geoedit/src", "packages/common/src", "packages/jp/src", "packages/world/src", "packages/citytwin/src", "packages/moon/src", "apps"];
const SKIP = /(^|\/)(node_modules|dist|lib|build|\.wrangler|tests|test|public|assets)(\/|$)|^apps\/docs\//;   // apps/docs＝文書の見本（実行されない）
const RE = [
	/\b(?:map|this|m|host)\.(?:addLayer|addSource|setPaintProperty|setLayoutProperty|setFilter|setLayerZoomRange|setStyle|queryRenderedFeatures)\(/g,
	/\.gadget\.(?:symbols|heatmap|cluster|extrude)\(/g,
];

// 2026-09-26 の数（段 0）。ファイル→呼び出しの数
const ALLOW = {
	"packages/world/src/worldlayers.ts": 4,   // 都市・空港の記号の層（gadget.symbols・エンジン z）＝段 1 で ML の意味を受けるか決める
	"apps/physical/physical.ts": 15,   // 世界の地形（2026-10-01）＝MapLibre の意味で良い（意図して互換の口だけで描く＝ドッグフード。線・記号・線に沿う名前・当たり判定の面・重ねの出し入れ・気候区分の塗りと色の切替。山脈の帯などの絵は anno）
	"apps/hex/hex.ts": 5,   // 世界の人口の六角形（issue #310・2026-10-14）＝setFilter 2（密度のつまみ＝DataFilterExtension 相当）・setLayoutProperty 1（柱の出し入れ）・setPaintProperty 2（自分の点の柱の高さと色）＝addH3／addCells の層に MapLibre の意味で（deck.gl 相当を互換の口で見せる頁）
	"apps/terrain/terrain.ts": 11,   // 日本の地形（2026-10-06）＝/globe/physical の日本版＝同じく MapLibre の意味で良い（互換の口だけで描くドッグフード）
	"apps/onsen/onsen.ts": 14,   // 日本の温泉（2026-10-12・一覧の行の hover で点を光らせる setFilter 2 は common/bigtable の表に替えて無くなった 2026-10-24）＝terrain と同じく MapLibre の意味で良い（互換の口だけで描くドッグフード）
	"apps/pointcloud/pointcloud.ts": 11,   // ＋図郭の番号の札（2026-11-21・splat の上に出る symbol）＝addSource 1・addLayer 1。静岡県の点群（2026-10-18）＝図郭の区画を addSource 2・addLayer 4・setLayoutProperty 1（visibility）＋GS の間は基図の押し出し building-extrusion を伏せる（getLayoutProperty 1・setLayoutProperty 1・2026-11-18＝citytwin と同じ）＝onsen と同じく MapLibre の意味で良い
	"apps/choju/choju.ts": 12,   // 鳥獣の捕獲記録（2026-10-14）＝onsen と同じ骨格＝MapLibre の意味で良い（addSource 1・addLayer 1・setFilter 3・setPaintProperty 2＝互換の口だけで描くドッグフード）＋鳥獣保護区の面（2026-11-03・addSource 1・addLayer 2・setFilter 2＝保護区分の切り替え）
	"packages/citytwin/src/twin.ts": 67,   // 2026-11-21 ＋8＝後から足す層（extras.json・施設の点と同じ MapLibre 形の geojson の source と circle／line／fill）。市のデジタルツインの芯（横浜市 apps/yokohama/twin.ts を 2026-11-14 に共有モジュールへ・京都市と共用）＝横浜市デジタルツイン（2026-10-21）＝防災の地点の想定水面（addSource 1・addLayer 1・2026-10-26）＝公共施設の遠景の層（市全体から見える少ない種別＝addLayer 1・setFilter 1・2026-10-26）＝区の覆いと線・公共施設・鉄道と地下鉄・バス停・避難場所・地点と徒歩圏の線と輪・平面の区域（用途地域・校区・管轄）・徒歩の道順（OSM の歩道の経路＝addSource 1・addLayer 2・2026-10-26）・英語の地名（OSM の places＝addSource 1・addLayer 1・2026-10-26）・区の統計（町丁目の人口密度の塗りと線＝addSource 1・addLayer 2・出し入れ setLayoutProperty 2・2026-10-26）・海からの眺めの間は施設の点を伏せる（setLayoutProperty 1）（addSource 12・addLayer 17・setLayoutProperty 14＝出し入れ（基図の押し出し building-extrusion を建物のしきいで伏せる 1・市外の覆いを外枠が見えたら消す 1・地下鉄を z で消す 1 を含む）・setFilter 3＝区の塗り・施設の区分・対応災害・queryRenderedFeatures 1＝区域の吹き出しで点を優先）＝onsen と同じく MapLibre の意味で良い（互換の口だけで描くドッグフード）
	"apps/unmap-equaltiles/main.ts": 5,   // 標高の陰影（unmap と同じ）と段彩（2026-12-02）＝標高の源を addSource 1・color-relief 層と hillshade 層を addLayer 2・保存したセルの縁（2026-12-04）＝geojson の addSource 1・line の addLayer 1＝MapLibre の意味で良い
	"packages/moon/src/index.ts": 8,   // 月の部品（2026-12-21・Kenji「モジュールを作って、それを moon から呼ぶように」＝apps/moon/main.ts から移した）＝陰影の源と地名の geojson の addSource 2・hillshade と地名の symbol（ティコ・海・着陸地点・他＝moonNameLayers の 4 層を 1 か所の addLayer で回す）の addLayer 2・陰影の向き（実の太陽へ向け直す 2・照明を切った時の固定の向きへ戻す 2）の setPaintProperty 4＝MapLibre の意味で良い（互換の口だけで描く）
	"apps/studio/map.ts": 9,   // OrthoEarth Studio の升を選ぶ地図（2026-12-27・maplibre-gl からこのエンジンへ）＝升・指した升・基本の 12 面の geojson の addSource 3・面と線の addLayer 5・枠を出し入れする setLayoutProperty 1＝MapLibre の意味で良い
	"apps/unmap/main.ts": 5,   // ＋Show on map の矩形（2026-11-16）＝geojson の addSource 1・line 層の addLayer 1＝MapLibre の意味で良い。＋標高の陰影（2026-11-15）＝GEL の raster-dem を addSource 1・hillshade 層を addLayer 1＝MapLibre の意味で良い（hillshade は MapLibre の層そのもの）。UNMAP オフライン版（2026-11-14）＝地名の言語の切替＝style の symbol 層の text-field を setLayoutProperty 1＝MapLibre の意味で良い（外来 style の基図の層を MapLibre と同じ口で直す）
	"apps/www/v2/index.html": 2,             // Get started の見本（start.md と同文＝MapLibre の書き方の見本そのもの）
	"packages/globe/src/api/query.ts": 1,   // 層イベントの問い合わせ（hitsFor）＝globe.js から切り出した（globe.js の分割 ②・2026-10-15）
	"packages/globe/src/globe.ts": 1,     // コメント 1（層イベントの hitsFor は api/query.ts へ）。段 1 で描き出し・worldcontent・"los" は内部の入口（*Native・addLayerAt）へ移した
	"packages/globe/src/api/tools.ts": 2,   // 検査表示の下地（#174）＝利用者の層を伏せる／戻す setLayoutProperty の visibility 2（利用者の口と同じ意味で伏せる＝戻すと同じ姿）。globe.js から切り出した（分割 ⑪）
	"packages/globe/src/api/data.ts": 4,   // map.addData の面・線・柱（deck.gl 差分 PR-4・2026-10-12）＝addSource・addLayer・setLayoutProperty（visibility）・queryRenderedFeatures（h.pick）
	                                      //   ＝利用者の層と同じ MapLibre の意味で良い（H3 と同じく既存の層経路に乗せる＝利用者が addLayer で描いたのと同じ姿・当たり）。globe.js から切り出した（分割 ⑤）
	"packages/globe/src/cells/layer.ts": 7,   // セル・等高線の層（deck.gl 差分 PR-5・2026-10-12）＝addSource 2・addLayer 4・setPaintProperty 1＝H3（packages/h3）と同じく意図して MapLibre の意味の層経路（利用者が addLayer で描いたのと同じ姿・当たり）
	"packages/globe/src/gadgets/czml-scene.ts": 4,   // CZML の polygon・polyline（P0 #5・2026-10-25）＝addSource 1・addLayer 3（fill・fill-extrusion・line）＝map.addData と同じく MapLibre の意味の層経路で良い（利用者が addLayer で描いたのと同じ姿）
	"packages/globe/src/gadgets/inspect.ts": 2,   // 検査表示（#174・maplibre-gl-inspect 相当）＝検査の層は MapLibre の層の文書（addLayer）・札は queryRenderedFeatures＝MapLibre の意味そのもの
};

const found = {};
const walk = d => {
	for (const e of fs.readdirSync(d, { withFileTypes: true })) {
		const p = path.join(d, e.name), rel = path.relative(ROOT, p);
		if (SKIP.test(rel)) continue;
		if (e.isDirectory()) walk(p);
		else if (/\.(m?js|ts|html)$/.test(e.name)) {   // .ts＝TS 化した package（world 等）も数える
			const s = fs.readFileSync(p, "utf8");
			let n = 0; for (const re of RE) n += (s.match(re) || []).length;
			if (n) found[rel] = n;
		}
	}
};
for (const d of DIRS) if (fs.existsSync(path.join(ROOT, d))) walk(path.join(ROOT, d));

if (process.argv.includes("--update")) { console.log(JSON.stringify(found, null, "\t")); process.exit(0); }
let bad = 0;
for (const [f, n] of Object.entries(found)) if (ALLOW[f] !== n) { bad++; console.log(`✗ ${f}: ${n} call(s) to MapLibre-shaped entry points (allowed ${ALLOW[f] ?? 0})`); }
for (const [f, n] of Object.entries(ALLOW)) if (!(f in found)) { bad++; console.log(`✗ ${f}: allowed ${n} but none found (lower the table)`); }
console.log(bad ? `internal-callers: ${bad} drift(s) — decide MapLibre semantics vs native entry, then update the table` : `✓ internal-callers PASS（${Object.keys(found).length} files）`);
process.exit(bad ? 1 : 0);
