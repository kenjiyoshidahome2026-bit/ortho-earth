import { layerPaintZoom, evalPaintZoom } from "../../../packages/ortho-core/src/paintzoom.ts";
// EqualTiles の style：焼いた層だけを読む・破線なし・下地の style がエンジンの読み替えで落ちない
import { splitMapLibreStyle, validateMLStyle } from "../../../packages/ortho-core/src/mlstyle.ts";
import { equalTilesStyle, backdropStyle, HYPSO, HYPSO_COLOR, HYPSO_NEAR_COLOR, HYPSO_MAXZOOM, MINOR_VIEW_ZOOM, BUILDINGS_MINZOOM, FINE_ROAD_VIEW_ZOOM, ROAD_MESH_MINZOOM, tiltCapAt } from "../style.ts";
import { buildTileDrawList } from "../../../packages/ortho-core/src/build.ts";
import { reliefRamp, reliefAt } from "../../../packages/globe/src/colorrelief.ts";
let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };
const st = equalTilesStyle(), ids = st.layers.map(L => L.id);
ok("層の id は一意", new Set(ids).size === ids.length);
ok("読む層は焼いた 6 つだけ（主の束 4・追加の束 2）・線の名前は本体の写し roads@base／water@base も可（2026-12-12）・日本だけの索道と送電線の束 aerialways／power（2026-12-25）", st.layers.every(L => ["earth", "landuse", "water", "roads", "buildings", "places", "roads@base", "water@base", "roads2d", "aerialways", "power"].includes(L["source-layer"])));
ok("立体の道の下の線（roads2d）：地上の道の線の層ごとに、すぐ後ろに同じ絵の写し・視点の z16 から描かない・トンネルと名前には無い", st.layers.every((L, i) => {
	const want = L.type === "line" && L["source-layer"] === "roads" && !L.id.endsWith("-tunnel"), N = st.layers[i + 1], has = N?.id === L.id + "-covered";
	return want === has && (!has || (N["source-layer"] === "roads2d" && N.metadata["ortho:viewMaxzoom"] === ROAD_MESH_MINZOOM && N.paint === L.paint && N.filter === L.filter));
}));
ok("緑は陸のすぐ上・水と道の下", st.layers.findIndex(L => L["source-layer"] === "landuse") === 1 && st.layers.findLastIndex(L => L["source-layer"] === "landuse") < st.layers.findIndex(L => L.id === "water"));
ok("地名は最後（大きい町ほど後＝上）", st.layers.at(-1).id === "place-city" && st.layers.filter(L => L["source-layer"] === "places").every(L => L.type === "symbol" && !L.layout["symbol-placement"]));
ok("市町村の名前は同じ名前を間引く（地理院の注記は 1 つの市町村に 2〜3 点）・町丁目と駅は間引かない", ["place-city", "place-town", "place-village"].every(id => st.layers.find(L => L.id === id).layout["symbol-spacing"] >= 1000) && ["place-neighbourhood", "station-name"].every(id => st.layers.find(L => L.id === id).layout["symbol-spacing"] == null));
for (const v of ["earth", "landuse", "water", "roads", "places"]) ok(`層 ${v} を描く`, st.layers.some(L => L["source-layer"] === v));
ok("建物の足形の塗りは置かない（地面の絵に焼くと寄った時にギザギザ）＝押し出しだけ", !st.layers.some(L => L["source-layer"] === "buildings"));
ok("陸が最初（下）", st.layers[0]["source-layer"] === "earth" && st.layers[0].type === "fill");
ok("線に沿う名前は傾けても画面に立てる（地面に寝かせると奥の字が潰れる）", st.layers.filter(L => L.layout?.["symbol-placement"] === "line").every(L => L.layout["text-pitch-alignment"] === "viewport"));
// 破線を使わない（地図の掟）。例外＝トンネルの点線（2026-12-18・Kenji「トンネル内は道を点線で描くつもり」）
ok("破線を使わない（地図の掟）・トンネルだけ点線", !st.layers.some(L => L.paint?.["line-dasharray"] && !L.metadata?.["ortho:tunnel"]) && ["road-tunnel", "rail-tunnel"].every(id => st.layers.find(L => L.id === id)?.paint?.["line-dasharray"]));
ok("建物の押し出しの申告", st.schema.buildings.layer === "buildings");
ok("細い道は z14 のタイル（Norder 11）から・太い道は段を問わない", st.layers.find(L => L.id === "road-minor").minzoom === 14 && st.layers.find(L => L.id === "road-major").minzoom == null);
// 細い道の出し始め（2026-12-17・Kenji のカード：住宅街 z14・service z15・小道 z16）：視点の z で描く一覧から外す・奥の Norder 10 のタイル（z13）には載せない
const vmz = id => st.layers.find(L => L.id === id)?.metadata?.["ortho:viewMinzoom"];
ok("細い道の出し始めの視点の z＝住宅街 14・service 15・小道 16", FINE_ROAD_VIEW_ZOOM.minor === 14 && FINE_ROAD_VIEW_ZOOM.service === 15 && FINE_ROAD_VIEW_ZOOM.path === 16 && vmz("road-minor") === 14 && vmz("road-service") === 15 && vmz("road-path") === 16);
ok("住宅街・service・小道は Norder 10 のタイル（z13）に載せない", ["road-minor", "road-service", "road-path"].every(id => st.layers.find(L => L.id === id).minzoom === 14));
{
	const line = (kind, kd) => ({ type: "LineString", props: { kind, kind_detail: kd }, geom: { coords: new Int32Array([0, 0, 2000, 0, 4000, 100]), ends: [6] } });
	const layers = { roads: { extent: 4096, features: [line("minor_road", "residential"), line("minor_road", "service"), line("path", "footway"), line("major_road", "primary")] } };
	const ids = z => { const dl = buildTileDrawList({ layers, z, x: 0, y: 0 }, st, [0, 0]); return (dl.ops ?? dl).filter(o => o.kind === "line").map(o => [o.id, o.pz?.vz]); };
	const z15 = new Map(ids(15)), z13 = new Map(ids(13));
	ok("組み立て：細い道の線に視点の z（pz.vz）が付く", z15.get("road-minor") === 14 && z15.get("road-service") === 15 && z15.get("road-path") === 16 && z15.has("road-major-primary") && z15.get("road-major-primary") == null, JSON.stringify([...z15]));
	ok("組み立て：z13 のタイルには細い道が無い（太い道は残る）", !z13.has("road-minor") && !z13.has("road-service") && !z13.has("road-path") && z13.has("road-major-primary"), JSON.stringify([...z13]));
}
const bd = backdropStyle(), issues = validateMLStyle(bd);
ok("下地の style：spec の警告なし", issues.length === 0, issues.map(i => i.message).join("; "));
ok("下地の style：落ちる層なし", splitMapLibreStyle(bd).skipped.length === 0);
const R = reliefRamp(HYPSO_COLOR);
ok("段彩：海（標高 0 以下）は透明", reliefAt(R, 0)[3] === 0 && reliefAt(R, -500)[3] === 0);
ok("段彩：陸は不透明な色", reliefAt(R, 1)[3] === 1 && reliefAt(R, 3000)[3] === 1 && reliefAt(R, 9000)[3] === 1);
ok("段彩：段の標高は昇順", R.n === (HYPSO_COLOR.length - 3) / 2 && R.elev.every((h, i) => i === 0 || h > R.elev[i - 1]));
{
	const N = reliefRamp(HYPSO_NEAR_COLOR), land = [0xf2, 0xef, 0xe8].map(v => v / 255), near = (a, b) => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]) < 2 / 255);
	ok("寄った段彩：海は透明・陸は不透明", reliefAt(N, 0)[3] === 0 && reliefAt(N, 1)[3] === 1 && reliefAt(N, 3000)[3] === 1);
	ok("寄った段彩：平野（〜80 m）は陸の地色＝z12 で外しても色が跳ばない", [1, 30, 80].every(h => near(reliefAt(N, h), land)));
	ok("寄った段彩：山には色が付く", !near(reliefAt(N, 600), land));
}
ok("段彩は細い道と建物より前に退く（画像の層は地図の中身の上に重なる）", HYPSO_MAXZOOM <= MINOR_VIEW_ZOOM && HYPSO_MAXZOOM < BUILDINGS_MINZOOM);
ok("段彩の不透明度は 0〜1", HYPSO > 0 && HYPSO <= 1);
// 地名の言語（Local／English）：英語＝name:en が無ければ name。名前の層は全部そろって替わる
{
	const txt = st => st.layers.filter(L => L.type === "symbol").map(L => JSON.stringify(L.layout["text-field"]));
	const loc = txt(equalTilesStyle()), en = txt(equalTilesStyle("en"));
	ok("地名：既定は現地語（name）", loc.length > 0 && loc.every(t => t === '["get","name"]'));
	ok("地名：英語は name:en → name", en.length === loc.length && en.every(t => t === '["coalesce",["get","name:en"],["get","name"]]'));
	ok("地名：英語の後に作っても現地語へ戻る", txt(equalTilesStyle("local")).every(t => t === '["get","name"]'));
}
ok("傾きの上限（試し ?tiltcap=1）：z10 45°・z12 60°・z14 75°・間は線形・外は端の値", tiltCapAt(8) === 45 && tiltCapAt(11) === 52.5 && tiltCapAt(12) === 60 && tiltCapAt(13) === 67.5 && tiltCapAt(18) === 75);
ok("既定（旗なし）は細い道を傾きで早めない", !equalTilesStyle().layers.some(l => l.metadata?.["ortho:viewMinzoomTilt"]));
{   // 索道と送電線（日本だけの別の束・2026-12-25）：道の上・地名の下・送電線は z11・配電線は z13・鉄塔は z15 から
	const at = id => ids.indexOf(id), L = id => st.layers.find(l => l.id === id);
	const air = L("power-line-air"), pzAir = layerPaintZoom("line", air.paint, "ml"), aAt = z => evalPaintZoom(pzAir, z - 1).c[3];
	ok("3D の径間に沿う線（air 1）は z16.5 まで濃いまま・z17 で消える（3D の電線と入れ替わり・視点の z で効く）", air.maxzoom === undefined && air.metadata["ortho:viewMaxzoom"] === 17 && Math.abs(aAt(15) - 0.85) < 1e-6 && Math.abs(aAt(16.5) - 0.85) < 1e-6 && aAt(16.75) > 0.3 && aAt(16.75) < 0.6 && aAt(17) === 0);
	ok("鉄塔の無い線はどの z でも描く・3D の鉄塔（h）の点は描かない", L("power-line").maxzoom === undefined && L("power-line").metadata["ortho:viewMaxzoom"] === undefined && JSON.stringify(L("power-line").filter).includes('"!="') && JSON.stringify(L("power-tower").filter).includes('"has","h"'));
	ok("索道と送電線は道の上・文字の下", ["power-minor", "power-line", "power-line-air", "power-tower", "aerialway"].every(id => at(id) > at("road-highway") && at(id) < at("waterway-name")));
	ok("送電線 z11・配電線 z13・鉄塔 z15（点）・索道 z11", L("power-line").minzoom === 11 && L("power-minor").minzoom === 13 && L("power-tower").minzoom === 15 && L("power-tower").type === "circle" && L("aerialway").minzoom === 11);
}
process.exit(fail ? 1 : 0);
