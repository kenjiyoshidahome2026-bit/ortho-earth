// EqualTiles の style：焼いた層だけを読む・破線なし・下地の style がエンジンの読み替えで落ちない
import { splitMapLibreStyle, validateMLStyle } from "../../../packages/ortho-core/src/mlstyle.ts";
import { equalTilesStyle, backdropStyle } from "../style.ts";
let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };
const st = equalTilesStyle(), ids = st.layers.map(L => L.id);
ok("層の id は一意", new Set(ids).size === ids.length);
ok("読む層は焼いた 6 つだけ（主の束 4・追加の束 2）", st.layers.every(L => ["earth", "landuse", "water", "roads", "buildings", "places"].includes(L["source-layer"])));
ok("緑は陸のすぐ上・水と道の下", st.layers.findIndex(L => L["source-layer"] === "landuse") === 1 && st.layers.findLastIndex(L => L["source-layer"] === "landuse") < st.layers.findIndex(L => L.id === "water"));
ok("地名は最後（大きい町ほど後＝上）", st.layers.at(-1).id === "place-city" && st.layers.filter(L => L["source-layer"] === "places").every(L => L.type === "symbol" && !L.layout["symbol-placement"]));
for (const v of ["earth", "landuse", "water", "roads", "buildings", "places"]) ok(`層 ${v} を描く`, st.layers.some(L => L["source-layer"] === v));
ok("陸が最初（下）", st.layers[0]["source-layer"] === "earth" && st.layers[0].type === "fill");
ok("線に沿う名前は傾けても画面に立てる（地面に寝かせると奥の字が潰れる）", st.layers.filter(L => L.layout?.["symbol-placement"] === "line").every(L => L.layout["text-pitch-alignment"] === "viewport"));
ok("破線を使わない（地図の掟）", !st.layers.some(L => L.paint?.["line-dasharray"]));
ok("建物の押し出しの申告", st.schema.buildings.layer === "buildings");
const bd = backdropStyle(), issues = validateMLStyle(bd);
ok("下地の style：spec の警告なし", issues.length === 0, issues.map(i => i.message).join("; "));
ok("下地の style：落ちる層なし", splitMapLibreStyle(bd).skipped.length === 0);
process.exit(fail ? 1 : 0);
