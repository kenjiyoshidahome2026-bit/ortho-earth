// EqualTiles の style：焼いた層だけを読む・破線なし・下地の style がエンジンの読み替えで落ちない
import { splitMapLibreStyle, validateMLStyle } from "../../../packages/ortho-core/src/mlstyle.ts";
import { equalTilesStyle, backdropStyle } from "../style.ts";
let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };
const st = equalTilesStyle(), ids = st.layers.map(L => L.id);
ok("層の id は一意", new Set(ids).size === ids.length);
ok("読む層は焼いた 4 つだけ", st.layers.every(L => ["earth", "water", "roads", "buildings"].includes(L["source-layer"])));
for (const v of ["earth", "water", "roads", "buildings"]) ok(`層 ${v} を描く`, st.layers.some(L => L["source-layer"] === v));
ok("陸が最初（下）", st.layers[0]["source-layer"] === "earth" && st.layers[0].type === "fill");
ok("破線を使わない（地図の掟）", !st.layers.some(L => L.paint?.["line-dasharray"]));
ok("建物の押し出しの申告", st.schema.buildings.layer === "buildings");
const bd = backdropStyle(), issues = validateMLStyle(bd);
ok("下地の style：spec の警告なし", issues.length === 0, issues.map(i => i.message).join("; "));
ok("下地の style：落ちる層なし", splitMapLibreStyle(bd).skipped.length === 0);
process.exit(fail ? 1 : 0);
