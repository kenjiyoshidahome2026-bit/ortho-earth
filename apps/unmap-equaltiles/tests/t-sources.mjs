// 置き場の決め方（?tiles=・?gel=）と目録の確かめ
import { sourcesFrom, probeTiles, DEFAULT_TILES } from "../sources.ts";
let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };
const P = "https://www.ortho-earth.com/unmap-equaltiles/";
ok("既定＝アプリのバケット", sourcesFrom(P).tiles === DEFAULT_TILES && DEFAULT_TILES.endsWith("/"));
ok("?tiles=＝https の置き場（末尾の / を補う）", sourcesFrom(P + "?tiles=https://example.org/a/b").tiles === "https://example.org/a/b/");
ok("?tiles=＝http は既定へ戻す", sourcesFrom(P + "?tiles=http://example.org/a/").tiles === DEFAULT_TILES);
ok("localhost の http は可", sourcesFrom("http://localhost:5231/unmap-equaltiles/?tiles=http://localhost:8080/t/").tiles === "http://localhost:8080/t/");
const idx = { minOrder: 4, maxOrder: 12, extent: 4096, layers: ["earth", "water", "roads", "buildings"], made: "2026-11-29", faces: [{ face: 0, file: "face0.pmtiles", tiles: 1, bytes: 1e9 }, { face: 1, file: "face1.pmtiles", tiles: 1, bytes: 2e9 }] };
const r1 = await probeTiles("https://x/", async u => new Response(JSON.stringify(idx)));
ok("目録を読む", r1.ok && r1.faces === 2 && r1.minOrder === 4 && r1.maxOrder === 12 && r1.bytes === 3e9);
const gz = new Uint8Array(await new Response(new Blob([JSON.stringify(idx)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
const r2 = await probeTiles("https://x/", async () => new Response(gz));
ok("gzip のまま届いた目録も読む", r2.ok && r2.faces === 2);
ok("404＝NG と理由", !(await probeTiles("https://x/", async () => new Response("", { status: 404 }))).ok);
ok("目録でない JSON＝NG", !(await probeTiles("https://x/", async () => new Response("{}"))).ok);
ok("回線の失敗＝NG", !(await probeTiles("https://x/", async () => { throw new TypeError("x"); })).ok);
process.exit(fail ? 1 : 0);
