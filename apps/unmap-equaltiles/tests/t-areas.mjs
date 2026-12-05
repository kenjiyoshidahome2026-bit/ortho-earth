// 範囲の保存（セル・仕事の列・端末の道・読み口の印）の決まり（2026-12-04）。node apps/unmap-equaltiles/tests/t-areas.mjs
import { AREA_ORDER, cellsAround, cellsByFace, cellsCenter, cellsKm2, jobsFor, localFaces, parseFaceFile, faceFile, faceUrl, fitOrder, checkCatalog, savedCells, bundleDir } from "../area-cells.ts";
import { lonLatToNest, cellOf } from "@ortho-earth/core/healpix";
import { splitHpxLocal, withHpxLocal, hpxFaceUrl } from "@ortho-earth/core/hpx-local";
let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };

const tokyo = [139.76, 35.68], c0 = lonLatToNest(tokyo[0], tokyo[1], AREA_ORDER);
const a3 = cellsAround(...tokyo, 3), a5 = cellsAround(...tokyo, 5);
ok("周り 3×3＝9 セル（中心を含む）", a3.length === 9 && a3.includes(c0), a3.length);
ok("周り 5×5＝25 セル・3×3 を含む", a5.length === 25 && a3.every(n => a5.includes(n)), a5.length);
const [lon, lat] = cellsCenter(a3);
ok("中心＝東京の近く", Math.abs(lon - tokyo[0]) < 1.5 && Math.abs(lat - tokyo[1]) < 1.5, `${lon.toFixed(2)},${lat.toFixed(2)}`);
const dl = cellsCenter([lonLatToNest(179.9, 0, AREA_ORDER), lonLatToNest(-179.9, 0, AREA_ORDER)]);
ok("日付変更線を跨ぐ中心＝±180 の近く（0 へ平均しない）", Math.abs(Math.abs(dl[0]) - 180) < 1.5, dl[0].toFixed(2));
ok("面積＝1 セル約 1 万 km²", Math.abs(cellsKm2(1) - 10377) < 50, cellsKm2(1).toFixed(0));
const pole = cellsAround(0, 89.9, 3);
ok("極の周り＝重ならずに集まる", new Set(pole).size === pole.length && pole.length >= 7, pole.length);
const byF = cellsByFace(a3);
ok("面ごとに分ける（ix, iy）", [...byF.values()].flat().length === 9 && [...byF].every(([f, xy]) => xy.every(([x, y]) => x >= 0 && y >= 0 && x < 64 && y < 64 && cellOf(AREA_ORDER, a3.find(n => cellOf(AREA_ORDER, n).face === f && cellOf(AREA_ORDER, n).ix === x && cellOf(AREA_ORDER, n).iy === y)).face === f)));

ok("面のファイル名", faceFile(3, "abc") === "face3-abc.pmtiles" && JSON.stringify(parseFaceFile("face11-world.pmtiles")) === '[11,"world"]' && parseFaceFile("face12-a.pmtiles") === null && parseFaceFile("face1-a.pmtiles.part") === null);
const lf = localFaces(["face1-world.pmtiles", "face1-b.pmtiles", "face1-z.pmtiles", "face2-b.pmtiles", "index.json"], "unmap-eqt/osm");
ok("端末の道：新しい範囲が先・世界の土台が最後", JSON.stringify(lf) === JSON.stringify({ 1: ["unmap-eqt/osm/face1-z.pmtiles", "unmap-eqt/osm/face1-b.pmtiles", "unmap-eqt/osm/face1-world.pmtiles"], 2: ["unmap-eqt/osm/face2-b.pmtiles"] }), JSON.stringify(lf));

const idx = (min, max) => ({ minOrder: min, maxOrder: max, made: "m", faces: Array.from({ length: 12 }, (_, f) => ({ face: f, file: `face${f}.pmtiles`, bytes: 100 + f })) });
ok("面の URL＝読み口と同じ版の印", faceUrl("https://b/osm/", idx(4, 12), 5) === "https://b/osm/face5.pmtiles?v=m-105");
const src = { osm: { base: "https://b/osm/", index: idx(4, 12) }, dem: { base: "https://b/dem/", index: idx(0, 9) } };
const jobs = jobsFor({ cells: a3, maxOrder: { osm: 11, dem: 9 }, world: true }, src, "abc");
const nf = byF.size;
ok("仕事の列：目録の写し 2 本・世界の土台 24 本・範囲（束 × 面）", jobs.filter(j => j.kind === "index").length === 2 && jobs.filter(j => j.name.includes("-world")).length === 24 && jobs.filter(j => j.tag.area === "abc").length === 2 * nf, jobs.length);
const wj = jobs.find(j => j.dir === bundleDir("dem") && j.name.includes("-world"));
ok("世界の土台：標高は Norder 0〜3・OSM は 4〜5", wj.minZoom === 0 && wj.maxZoom === 3 && jobs.find(j => j.dir === bundleDir("osm") && j.name.includes("-world")).maxZoom === 5);
ok("範囲：地図は選んだ細かさまで・束の最初の段から", jobs.filter(j => j.tag.area && j.dir === bundleDir("osm")).every(j => j.minZoom === 4 && j.maxZoom === 11 && j.cells.length));
ok("世界の土台が端末にあれば足さない", jobsFor({ cells: a3, maxOrder: { osm: 12 }, world: false }, src, "x").every(j => !j.name.includes("-world")));
ok("細かさを上限に収める", JSON.stringify(fitOrder(o => 10 ** (o - 8), 12, 500, 8)) === "[10,100]" && fitOrder(() => 1e12, 12, 1, 8)[0] === 8);
ok("目録の確かめ＝壊れた行を捨てる", checkCatalog([{ id: "a1", cells: [1, 2] }, { id: "../x", cells: [] }, { id: "b", cells: ["x"] }, null]).length === 1 && checkCatalog({}).length === 0);
ok("保存済みのセル（全部の範囲の和）", savedCells([{ id: "a", order: 6, cells: [1, 2] }, { id: "b", order: 6, cells: [2, 3] }, { id: "c", order: 5, cells: [9] }]).size === 3);

// 読み口の印（core hpx-local）
const u = withHpxLocal("https://b/osm/", { index: "unmap-eqt/osm/index.json", faces: lf, online: true });
const back = splitHpxLocal(u), back2 = splitHpxLocal(u.replace(/\/?$/, "/") + "/");
ok("印を付けて戻す（末尾に / を足されても同じ）", back.base === "https://b/osm/" && JSON.stringify(back.local.faces) === JSON.stringify(lf) && back.local.index === "unmap-eqt/osm/index.json" && back.local.online && JSON.stringify(back2) === JSON.stringify(back));
ok("new URL を通しても読める", JSON.stringify(splitHpxLocal(new URL(u).href)) === JSON.stringify(back));
ok("端末に何も無ければ置き場のまま", withHpxLocal("https://b/osm", { faces: {} }) === "https://b/osm/" && splitHpxLocal("https://b/osm/").local === null);
const off = splitHpxLocal(withHpxLocal("https://b/osm/", { faces: { 1: ["p/a.pmtiles"] }, online: false })).local;
ok("回線を読まない印", off.online === false);
ok("面の URL：端末を先に束ねる・端末だけなら複合にしない・無ければ null", hpxFaceUrl("pmtiles://https://b/osm/face1.pmtiles", 1, back.local).startsWith("pmtiles://composite:")
	&& hpxFaceUrl("pmtiles://https://b/osm/face1.pmtiles", 1, off) === "pmtiles://opfs:p/a.pmtiles" && hpxFaceUrl("pmtiles://x", 3, off) === null && hpxFaceUrl("pmtiles://x", 3, back.local) === "pmtiles://x");

// 版の確かめ（versions.ts）：保存した時の made とオンラインの made が違う範囲だけ
{
	const { staleAreas, recutJobs } = await import("../versions.ts");
	const A = (id, made, maxOrder = { osm: 12, dem: 9 }) => ({ id, order: AREA_ORDER, cells: a3, savedAt: "2026-12-04T00:00:00Z", maxOrder, bytes: 1, made });
	const areas = [A("a", { osm: "v1", dem: "d1" }), A("b", { osm: "v2", dem: "d1" }), A("c", { osm: "v1" }, { osm: 12 }), A("d", undefined)];
	ok("版の違う範囲＝OSM が古い a と c", staleAreas(areas, { osm: "v2", dem: "d1" }).map(a => a.id).join() === "a,c");
	ok("標高だけ新しい＝標高を持つ範囲だけ（c は標高なし）", staleAreas(areas, { osm: "v1", dem: "d2" }).map(a => a.id).join() === "a,b");
	ok("オンラインが読めない束は比べない", staleAreas(areas, { osm: null, dem: undefined }).length === 0);
	const idx = { minOrder: 5, maxOrder: 12, made: "v2", faces: [{ face: 0, file: "face0.pmtiles", bytes: 1 }, { face: 1, file: "face1.pmtiles", bytes: 1 }, { face: 2, file: "face2.pmtiles", bytes: 1 }, { face: 3, file: "face3.pmtiles", bytes: 1 }, { face: 4, file: "face4.pmtiles", bytes: 1 }, { face: 5, file: "face5.pmtiles", bytes: 1 }] };
	const rj = recutJobs(areas[0], { osm: { base: "https://x/osm/", index: idx } });
	// 建物を基図から分ける前に保存した範囲（maxOrder に bld が無い）＝切り直しで建物の束も切る（2026-12-05）
	const bidx = { ...idx, minOrder: 12, maxOrder: 12, made: "b1" };
	const rjb = recutJobs(areas[0], { osm: { base: "https://x/osm/", index: idx }, bld: { base: "https://x/bld/", index: bidx } });
	ok("切り直し：古い範囲にも建物の束を足す（Norder 12 だけ）", rjb.some(j => j.dir.endsWith("/bld") && j.kind === "face" && j.minZoom === 12 && j.maxZoom === 12));
	const rjn = recutJobs(A("e", { osm: "v1" }, { osm: 10 }), { osm: { base: "https://x/osm/", index: idx }, bld: { base: "https://x/bld/", index: bidx } });
	ok("切り直し：地図の細かさが建物の段に届かなければ足さない", !rjn.some(j => j.dir.endsWith("/bld")));
	ok("切り直しの細かさ：建物を断った範囲（bld: null）はそのまま", recutJobs(A("f", { osm: "v1" }, { osm: 12, bld: null }), { osm: { base: "https://x/osm/", index: idx }, bld: { base: "https://x/bld/", index: bidx } }).every(j => !j.dir.endsWith("/bld")));
	ok("切り直し＝同じ id・世界の土台なし", rj.length > 1 && rj.every(j => j.kind === "index" || j.name.endsWith("-a.pmtiles")) && !rj.some(j => j.tag.world), rj.map(j => j.name).join());
}
if (fail) { console.error(`\n✗ ${fail} 件失敗`); process.exit(1); }
console.log("\n✓ t-areas 全 PASS");
