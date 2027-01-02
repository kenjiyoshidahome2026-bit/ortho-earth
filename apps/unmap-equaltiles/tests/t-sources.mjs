// 置き場の決め方（?tiles=・?gel=）と目録の確かめ
import { V3, V3_PARTS, wholeFaces, INFRA_ATTRIBUTION, sourcesFrom, DEFAULT_INFRA, INFRA_ON, KAWAZU_BRIDGE, V3_BUILDINGS_LOD2_ATTRIBUTIONS, v3BuildingsLod2, probeTiles, lod2Attribution, equalTilesTerrain, DEFAULT_TILES, DEFAULT_PLUS, DEFAULT_BUILDINGS, BUILDINGS_ON, DEFAULT_GSI, DEFAULT_GSI_BUILDINGS, DEFAULT_GSI_BUILDINGS_FULL, GSI_ON, DEFAULT_PLATEAU, PLATEAU_ON, DEFAULT_DEM, DEM_ATTRIBUTION } from "../sources.ts";
let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };
const P = "https://www.ortho-earth.com/unmap-equaltiles/";
ok("索道と送電線の束：既定（INFRA_ON）・?infra=1 で既定の置き場・?infra=0 で読まない・?infra= で差し替え", sourcesFrom(P).infra === (INFRA_ON ? DEFAULT_INFRA : null) && sourcesFrom(P + "?infra=1").infra === DEFAULT_INFRA && sourcesFrom(P + "?infra=0").infra === null && sourcesFrom(P + "?infra=https://example.org/i").infra === "https://example.org/i/" && DEFAULT_INFRA.endsWith("/japan-infra/"));
ok("既定＝アプリのバケット（建物なしの基図）", sourcesFrom(P).tiles === DEFAULT_TILES && DEFAULT_TILES.endsWith("/osm-world-base-mlt/"));
ok("?tiles=＝https の置き場（末尾の / を補う）", sourcesFrom(P + "?tiles=https://example.org/a/b").tiles === "https://example.org/a/b/");
ok("?tiles=＝http は既定へ戻す", sourcesFrom(P + "?tiles=http://example.org/a/").tiles === DEFAULT_TILES);
ok("追加の束：既定はアプリのバケット・?plus=0 で読まない・?plus= で差し替え", sourcesFrom(P).plus === DEFAULT_PLUS && sourcesFrom(P + "?plus=0").plus === null && sourcesFrom(P + "?plus=https://example.org/p").plus === "https://example.org/p/");
ok("建物の束：既定（BUILDINGS_ON）・?bldtiles=1 で既定の置き場・?bldtiles=0 で読まない・?bldtiles= で差し替え", sourcesFrom(P).bld === (BUILDINGS_ON ? DEFAULT_BUILDINGS : null) && sourcesFrom(P + "?bldtiles=1").bld === DEFAULT_BUILDINGS && DEFAULT_BUILDINGS.endsWith("/osm-world-buildings/") && sourcesFrom(P + "?bldtiles=0").bld === null && sourcesFrom(P + "?bldtiles=https://example.org/b").bld === "https://example.org/b/");
ok("建物の差し替えの束：?bldpatch= で読む・建物の束を読まない時と ?bldpatch=0 は読まない・既定（旧版）は無し", sourcesFrom(P + "?bldpatch=https://example.org/p").bldPatch === "https://example.org/p/" && sourcesFrom(P + "?bldtiles=0&bldpatch=https://example.org/p").bldPatch === null && sourcesFrom(P + "?bldpatch=0").bldPatch === null && sourcesFrom(P).bldPatch === null);
ok("LoD3 の置き場：?lod3= で読む・?lod3=0 と建物の束を読まない時とローエンド機は読まない・既定（旧版）は無し", sourcesFrom(P + "?lod3=https://example.org/l").lod3 === "https://example.org/l/" && sourcesFrom(P + "?lod3=0").lod3 === null && sourcesFrom(P + "?bldtiles=0&lod3=https://example.org/l").lod3 === null && sourcesFrom(P + "?lod3=https://example.org/l", { low: true }).lod3 === null && sourcesFrom(P).lod3 === null);
ok("地理院の束：既定（GSI_ON）・?gsitiles=1 で既定の置き場・?gsitiles=0 で読まない・?gsitiles= で差し替え", sourcesFrom(P).gsi === (GSI_ON ? DEFAULT_GSI : null) && sourcesFrom(P + "?gsitiles=1").gsi === DEFAULT_GSI && DEFAULT_GSI.endsWith("/gsi-japan/") && sourcesFrom(P + "?gsitiles=0").gsi === null && sourcesFrom(P + "?gsitiles=https://example.org/g").gsi === "https://example.org/g/");
ok("日本の建物の束：地理院の束を読む時だけ・?gsibld=0 で読まない・?gsibld= で差し替え", sourcesFrom(P + "?gsitiles=1").gsiBld === DEFAULT_GSI_BUILDINGS && sourcesFrom(P + "?gsitiles=0").gsiBld === null && sourcesFrom(P + "?gsitiles=1&gsibld=0").gsiBld === null && sourcesFrom(P + "?gsitiles=1&gsibld=https://example.org/j").gsiBld === "https://example.org/j/");
ok("PLATEAU の束：既定で読む・?plateau=0 で読まない・?plateau=<URL> で差し替え", PLATEAU_ON && sourcesFrom(P).plateau === DEFAULT_PLATEAU && sourcesFrom(P + "?plateau=1").plateau === DEFAULT_PLATEAU && sourcesFrom(P + "?plateau=0").plateau === null && sourcesFrom(P + "?plateau=https://example.org/p").plateau === "https://example.org/p/");
ok("ローエンド機：PLATEAU なし・地理院の建物は足形を外す前の束・?plateau= を付ければ読む", sourcesFrom(P, { low: true }).plateau === null && sourcesFrom(P, { low: true }).gsiBld === DEFAULT_GSI_BUILDINGS_FULL && sourcesFrom(P).gsiBld === DEFAULT_GSI_BUILDINGS && sourcesFrom(P + "?plateau=1", { low: true }).plateau === DEFAULT_PLATEAU && sourcesFrom(P + "?plateau=0").gsiBld === DEFAULT_GSI_BUILDINGS_FULL);
ok("localhost の http は可", sourcesFrom("http://localhost:5231/unmap-equaltiles/?tiles=http://localhost:8080/t/").tiles === "http://localhost:8080/t/");
const idx = { minOrder: 4, maxOrder: 12, extent: 4096, layers: ["earth", "water", "roads", "buildings"], made: "2026-11-29", faces: [{ face: 0, file: "face0.pmtiles", tiles: 1, bytes: 1e9 }, { face: 1, file: "face1.pmtiles", tiles: 1, bytes: 2e9 }] };
const r1 = await probeTiles("https://x1/", async u => new Response(JSON.stringify(idx)));
ok("目録を読む", r1.ok && r1.faces === 2 && r1.minOrder === 4 && r1.maxOrder === 12 && r1.bytes === 3e9);
const gz = new Uint8Array(await new Response(new Blob([JSON.stringify(idx)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
const r2 = await probeTiles("https://x2/", async () => new Response(gz));
ok("gzip のまま届いた目録も読む", r2.ok && r2.faces === 2);
ok("404＝NG と理由", !(await probeTiles("https://x3/", async () => new Response("", { status: 404 }))).ok);
ok("目録でない JSON＝NG", !(await probeTiles("https://x4/", async () => new Response("{}"))).ok);
// 目録の読みは同じ 5 分の窓の URL を 1 本だけ取って分け合う（地図の読み口と同じ・2026-12-17）＝試しは置き場を別にする
ok("回線の失敗＝NG", !(await probeTiles("https://x5/", async () => { throw new TypeError("x"); })).ok);
// 標高：既定＝EqualTiles の束。?gel=1（または ?gel=<url>）で GEL へ戻す。?demtiles= で差し替え
ok("標高：既定は EqualTiles の束", sourcesFrom(P).dem === DEFAULT_DEM && DEFAULT_DEM.endsWith("/dem-world/"));
ok("標高：?gel=1 で GEL へ戻す", sourcesFrom(P + "?gel=1").dem === null && sourcesFrom(P + "?gel=https://example.org/g.pmtiles").dem === null);
ok("標高：?demtiles= で差し替え（末尾の / を補う）", sourcesFrom(P + "?demtiles=https://example.org/d").dem === "https://example.org/d/");
const tr = equalTilesTerrain("https://x/d/"), tr2 = equalTilesTerrain("https://x/d/", "abc");
ok("地形の指定＝equaltiles-dem・既定の出典", tr.source.type === "equaltiles-dem" && tr.source.url === "https://x/d/" && tr.source.attribution === DEM_ATTRIBUTION);
ok("目録の出典が在ればそれを出す", tr2.source.attribution === "abc");
const didx = { format: "hpxd", minOrder: 2, maxOrder: 10, width: 512, attribution: "src", faces: [{ face: 0, file: "face0.pmtiles", bytes: 5 }] };
const r3 = await probeTiles("https://x6/", async () => new Response(JSON.stringify(didx)));
ok("標高の目録を読む（段と出典）", r3.ok && r3.minOrder === 2 && r3.maxOrder === 10 && r3.attribution === "src");
// LoD2 の束（3D BAG など・2026-12-09）：?lod2= で読む・?lod2=0 で読まない・出典は置き場の名前で
{
	const a = sourcesFrom("https://unmap.ortho-earth.com/?lod2=https://x.example/GIS/hpx/3dbag-nl/,https://x.example/swiss"), z = sourcesFrom("https://unmap.ortho-earth.com/?lod2=0");
	ok("?lod2= の置き場は / で終える・並べて読める", a.lod2.join() === "https://x.example/GIS/hpx/3dbag-nl/,https://x.example/swiss/" && z.lod2.length === 0);
	ok("既定でオランダ・スイス・ルクセンブルク・エストニアを読む・ローエンド機は読まない", sourcesFrom("https://unmap.ortho-earth.com/").lod2.length === 4 && sourcesFrom("https://unmap.ortho-earth.com/", { low: true }).lod2.length === 0 && lod2Attribution(sourcesFrom("https://unmap.ortho-earth.com/").lod2).length === 4);
	ok("エストニアの出典はライセンスへのリンク付き", lod2Attribution(["https://r2.equaltiles.org/GIS/hpx/lod2-ee-maaruum/"])[0].includes("opendata-licence"));
	ok("LoD2 の出典", lod2Attribution(a.lod2).length === 2 && /3DBAG/.test(lod2Attribution(a.lod2)[0]));
	globalThis.__HPX_AUTHALIC__ = true;
	ok("道の直しの束：新版の既定で読む・?roadpatch=0 と ?tiles= で別の基図を読む時は読まない・旧版は無し", sourcesFrom(P).roadPatch?.endsWith("/jtrial/world/roads-patch/") && sourcesFrom(P + "?roadpatch=0").roadPatch === null && sourcesFrom(P + "?tiles=https://example.org/a").roadPatch === null && sourcesFrom(P + "?tiles=https://example.org/a&roadpatch=https://example.org/r").roadPatch === "https://example.org/r/");
	const v = sourcesFrom("https://unmap.ortho-earth.com/"), v0 = sourcesFrom("https://unmap.ortho-earth.com/?lod2=0"), vl = sourcesFrom("https://unmap.ortho-earth.com/", { low: true });
	ok("索道と送電線の束：新版の既定で読む・?infra=0 で読まない（2026-12-25）", sourcesFrom(P).infra === DEFAULT_INFRA && sourcesFrom(P + "?infra=0").infra === null);
	{	const s = sourcesFrom(P);
		ok("新版の既定：大きな 4 束は parts の置き場・小さな束は元の置き場", s.tiles === V3_PARTS + "base/" && s.dem === V3_PARTS + "dem/" && s.bld === V3_PARTS + "buildings/" && s.bldPatch === V3_PARTS + "buildings-patch/" && s.plus === V3 + "places/");
		ok("保存は面ごとの束から切り出す", wholeFaces(s.tiles) === V3 + "base/" && wholeFaces(s.dem) === V3 + "dem/" && wholeFaces(s.bld) === V3 + "buildings/" && wholeFaces("https://example.org/a/") === "https://example.org/a/"); }
	delete globalThis.__HPX_AUTHALIC__;
	ok("新版の既定は河津のループ橋の束だけ（ローエンド機も）・?lod2=0 で読まない", v.lod2.join() === KAWAZU_BRIDGE && vl.lod2.join() === KAWAZU_BRIDGE && v0.lod2.length === 0);
	ok("河津の橋の出典は橋の束の方で 1 度だけ出る", /VIRTUAL SHIZUOKA/.test(lod2Attribution(v.lod2)[0]) && !V3_BUILDINGS_LOD2_ATTRIBUTIONS.some(a => /VIRTUAL SHIZUOKA/.test(a)));
	ok("各国の LoD2 の出典：建物の目録が言えば頁は足さない・言わなければ足す", v3BuildingsLod2(["a · Netherlands: 3DBAG", null]).length === 0 && v3BuildingsLod2([null]) === V3_BUILDINGS_LOD2_ATTRIBUTIONS)
}
{	// 札の目録の読みは、同じ置き場を何度呼んでも 1 本（地図の読み口と分け合う）
	let n = 0; const f = async () => { n++; return new Response(JSON.stringify(idx)); };
	const [a, b] = await Promise.all([probeTiles("https://share/", f), probeTiles("https://share/", f)]);
	ok("同じ置き場の目録は 1 本だけ取る", a.ok && b.ok && n === 1, `n=${n}`);
}
ok("索道と送電線の出典：形は地理院・属性と鉄塔は OSM（2026-12-25）", INFRA_ATTRIBUTION.includes("索道と送電線の形") && INFRA_ATTRIBUTION.includes("国土地理院") && INFRA_ATTRIBUTION.includes("OpenStreetMap"));
process.exit(fail ? 1 : 0);

