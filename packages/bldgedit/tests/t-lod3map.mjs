// 地図で LoD3 の GLB を選んで置く（src/lod3map.ts）
import { lod3Items, mountLod3, pickLod3, readLod3 } from "../src/lod3map.ts";
let fail = 0; const ok = (n, c, x = "") => { if (!c) fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${x ? "  " + x : ""}`); };
const item = (k, lon, lat = 35.7, bytes = 1e6) => ({ file: `20797720/${String(k).padStart(16, "0")}.glb`, bytes, order: 12, npix: 20797720, lon, lat, ground: 5, height: 20, triangles: 1000, bbox: [lon - 1e-4, lat - 1e-4, lon + 1e-4, lat + 1e-4], footprint: [[[[lon - 1e-4, lat - 1e-4], [lon + 1e-4, lat - 1e-4], [lon + 1e-4, lat + 1e-4], [lon - 1e-4, lat + 1e-4]]]] });
const A = item(1, 139.76), B = item(2, 139.763), C = item(3, 139.80), all = [C, B, A], at = (lon, zoom = 18) => ({ lon, lat: 35.7, zoom });
ok("近い順に選び、遠い棟は選ばない", pickLod3(all, at(139.76)).map(i => i.file).join() === [A, B].map(i => i.file).join());
ok("引いている時は選ばない", pickLod3(all, at(139.76, 16.9)).length === 0);
ok("棟の数とバイトの上限", pickLod3(all, at(139.76), { max: 1 }).length === 1 && pickLod3([A, item(9, 139.7605, 35.7, 60e6), B], at(139.76)).length === 2);
ok("目録：形の合わない行と、置き場の外を指す行は捨てる", lod3Items({ version: 1, items: [A, { ...A, file: "../x.glb" }, { ...A, file: "https://e.org/a.glb" }, { ...A, ground: null }] }).length === 1);
ok("置き場がまだ無い（404）＝[]", (await readLod3("https://x/", async () => new Response("", { status: 404 }))).length === 0);
{
	const log = [], fns = new Set(), cam = { center: [139.76, 35.7], zoom: 18 }; let bad = "", gate = null;
	const map = { cam, on: (_e, f) => fns.add(f), off: (_e, f) => fns.delete(f), gadget: {
		model: async (src, o) => { if (gate) await gate; if (bad && src.includes(bad)) throw new Error("HTTP 500"); log.push("+" + src.slice(-5, -4) + "@" + o.altitude); return { clear: () => log.push("-" + src.slice(-5, -4)) }; },
		hideBuildings: async p => { log.push("hide" + (p?.length ?? 0)); } } };
	const h = mountLod3(map, "https://x/", all); await h.update();
	ok("GLB が載ってから伏せる・足元は目録の海抜", h.shown.length === 2 && log[0].endsWith("@5") && log.indexOf("hide1") > log.findIndex(x => x[0] === "+") && log.at(-1) === "hide2", log.join(" "));
	log.length = 0; cam.center = [139.80, 35.7]; await h.update();
	ok("離れたら、伏せるのをやめてから外す", h.shown.join() === C.file && log[0] === "hide0" && log.includes("-1") && log.includes("-2"), log.join(" "));
	log.length = 0; bad = A.file; cam.center = [139.7575, 35.7]; await h.update();
	ok("読めない棟はタイルの形のまま", h.shown.join() === B.file && log.at(-1) === "hide1", log.join(" "));
	bad = ""; log.length = 0; let open; gate = new Promise(r => { open = r; }); cam.center = [139.80, 35.7]; const p = h.update(); cam.center = [139.763, 35.7]; const q = h.update(); open(); gate = null; await Promise.all([p, q]);
	ok("読んでいる間に離れた棟は残さない", !h.shown.includes(C.file) && log.includes("-3") && h.shown.includes(B.file), log.join(" "));
	h.destroy(); ok("外す", h.shown.length === 0 && fns.size === 0 && log.at(-1) === "-2", log.join(" "));
}
process.exit(fail ? 1 : 0);
