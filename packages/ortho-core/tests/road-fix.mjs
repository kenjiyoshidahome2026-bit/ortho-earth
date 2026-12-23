// t-road-fix: 道の種類の直し（scripts/lib/road-fix.mjs）。守るもの＝当たった線だけが新しい属性の地物になる・束の他の線と属性は元のまま・当たらない直しは止まる・重ねると本体の道が差し替わり名前は残る
// node tests/road-fix.mjs
import { fixRoads } from "../scripts/lib/road-fix.mjs";
import { encodeHpxVt, hpxTilePointLonLat } from "../src/healpixvt.ts";
import { decodeTile, loadTileFormat } from "../src/decode.ts";
import { lonLatToNest, cellOf } from "../src/healpix.ts";
import { combineHpxVtSources } from "../src/healpix-vt-src.ts";
let fails = 0; const ok = (c, m) => { if (!c) { console.error("✗", m); fails++; } else console.log("✓", m); };
await loadTileFormat("mvt");
const O = 12, npix = lonLatToNest(138.942, 34.79, O), at = hpxTilePointLonLat(O, npix, 1000, 1050).slice();
const T = { kind: "major_road", kind_detail: "tertiary" }, U = { kind: "minor_road", kind_detail: "unclassified" };
const enc = fs => encodeHpxVt([{ name: "roads", extent: 4096, features: fs }]), dec = u => decodeTile(u, null, "mvt").roads;
const L = dec(enc([{ type: "line", parts: [[[1000, 1000], [1000, 1100]], [[3000, 3000], [3500, 3000]]], props: T }, { type: "line", parts: [[[1000, 1100], [2000, 2000]]], props: U }, { type: "line", parts: [[[900, 1050], [1100, 1050]]], props: { kind: "highway" } }]));
const fix = { at, match: { kind_detail: "tertiary" }, set: U }, out = fixRoads(L, O, npix, [fix]);
ok(out.length === 4 && out[0].parts.length === 1 && out[0].parts[0][0][0] === 3000 && out[0].props.kind === "major_road", "同じ束の遠い線は元の種類のまま");
ok(out[1].parts.length === 1 && out[1].parts[0][1][1] === 1100 && out[1].props.kind === "minor_road" && out[1].props.kind_detail === "unclassified", "当たった線だけ新しい種類");
ok(out[2].props.kind === "minor_road" && out[3].props.kind === "highway", "同じ所を通る別の種類の線は触らない");
let e1 = 0; try { fixRoads(L, O, npix, [{ ...fix, match: { kind_detail: "secondary" } }]); } catch { e1 = 1; }
ok(e1 === 1, "合う線が無い直しは止まる");
const face = { face: cellOf(O, npix).face, file: "f.pmtiles", tiles: 1, bytes: 1 };
const src = (layer, extra = {}) => ({ index: async () => ({ minOrder: 4, maxOrder: O, extent: 4096, layers: ["roads"], faces: [face], ...extra }), raw: async () => null, nearest: async () => null, tile: async () => ({ roads: structuredClone(layer) }) });
const s = combineHpxVtSources(src(L), [src(dec(enc(out)), { minOrder: O, replaces: ["roads"], cover: { order: O, cells: [npix] } })]), t = await s.tile(O, npix, null, new Set(["roads", "roads@base"]));
ok(t.roads.features.length === 4 && t["roads@base"].features.length === 3, "重ねる：道は直した物・名前の写しは本体");
if (fails) { console.error(fails + " FAIL"); process.exit(1); }
