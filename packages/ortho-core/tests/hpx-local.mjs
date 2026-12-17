// 端末に保存したセルを重ねて読む（src/hpx-local.ts・2026-12-04・unmap-equaltiles の範囲の保存）の検定。
// 面 1 の束（東京・那覇の道 Norder 6〜9）→ 東京の Norder 6 のセルだけを切り出す（hpxCellRanges＋planExtract＋writeExtract）→ 偽の OPFS に置く →
// 置き場の URL に印を付けた読み口で：回線ありは端末の物を先に・回線なし（機内モード）は目録の写しと端末の切り出しだけで東京が描け、那覇は読めない。
import { encodeHpxVt, hpxTileGeoms, hpxFaceWindow } from "../src/healpixvt.ts";
import { cellOf, lonLatToNest, hpxParent } from "../src/healpix.ts";
import { createHpxVtSource } from "../src/healpix-vt-src.ts";
import { withHpxLocal, readHpxIndex, forgetHpxIndexReads } from "../src/hpx-local.ts";
import { awaitHpxIndex, seedHpxIndex } from "../src/hpx-index-seed.ts";
import { openExtractSource, planExtract, writeExtract, hpxCellRanges, tileZxy } from "../src/pmtiles-extract.ts";
import { writePMTiles } from "../../geopbf/src/convert/pmtiles.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
globalThis.self ??= globalThis;

const roads = { tokyo: [[139.70, 35.66], [139.78, 35.70]], naha: [[127.66, 26.20], [127.72, 26.24]] };
const tiles = [];
for (let order = 4; order <= 9; order++) for (const [name, coords] of Object.entries(roads))
	for (const t of hpxTileGeoms({ type: "line", coords: [coords] }, order)) { const c = cellOf(t.order, t.npix); tiles.push({ z: t.order, x: c.ix, y: c.iy, data: encodeHpxVt([{ name: "roads", features: [{ type: "line", parts: t.parts, props: { name } }] }]) }); }
const bounds = hpxFaceWindow(1);
const pm = await writePMTiles(tiles, { name: "t", vector_layers: [{ id: "roads" }] }, { tileCompression: "gzip", internalCompression: "gzip", tileType: 1, minZoom: 4, maxZoom: 9, bounds, center: [0, 0, 4] });
const index = { made: "m1", layers: ["roads"], minOrder: 4, maxOrder: 9, extent: 4096, faces: [{ face: 1, file: "face1.pmtiles", tiles: tiles.length, bytes: pm.length }] };

// ── 切り出し：東京の Norder 6 のセル ──
const T6 = cellOf(6, lonLatToNest(139.74, 35.68, 6)), N6 = cellOf(6, lonLatToNest(127.69, 26.22, 6));
ok(T6.face === 1 && N6.face === 1 && (T6.ix !== N6.ix || T6.iy !== N6.iy), "東京と那覇は面 1 の別のセル");
const src = await openExtractSource(async (o, l) => pm.subarray(o, o + l));
const plan = await planExtract(src, hpxCellRanges(6, [[T6.ix, T6.iy]], 4, 9), { minZoom: 4, maxZoom: 9, bbox: [-180, -90, 180, 90] });
ok(plan.entries.every(e => { const [z, x, y] = tileZxy(e.tileId); const k = z - 6; return k >= 0 ? (x >> k) === T6.ix && (y >> k) === T6.iy : (T6.ix >> -k) === x && (T6.iy >> -k) === y; }), `計画はセルの祖先と子孫だけ（${plan.tiles} 枚）`);
let buf = new Uint8Array(1 << 20), size = 0;
const sink = { write: (b, at) => { if (at + b.length > buf.length) { const n = new Uint8Array(Math.max(buf.length * 2, at + b.length)); n.set(buf); buf = n; } buf.set(b, at); size = Math.max(size, at + b.length); }, read: (at, n) => buf.slice(at, at + n), truncate: n => { size = n; } };
await writeExtract(src, plan, sink);
const cut = buf.slice(0, size);

// ── 偽の OPFS（unmap-eqt/osm/）と偽の鯖 ──
const files = new Map([["unmap-eqt/osm/face1-a.pmtiles", cut], ["unmap-eqt/osm/index.json", new TextEncoder().encode(JSON.stringify(index))]]);
const dirH = prefix => ({
	getDirectoryHandle: async name => dirH(prefix + name + "/"),
	getFileHandle: async name => { const b = files.get(prefix + name); if (!b) throw new DOMException("not found", "NotFoundError"); return { getFile: async () => new Blob([b]) }; },
});
Object.defineProperty(globalThis.navigator, "storage", { value: { getDirectory: async () => dirH("") }, configurable: true });
const BASE = "https://b.test/osm/";
let online = true, netTiles = 0;
const rangeOf = init => /bytes=(\d+)-(\d+)/.exec(init?.headers instanceof Headers ? init.headers.get("range") : (init?.headers?.Range ?? init?.headers?.range ?? ""));
globalThis.fetch = async (u, init) => {
	if (!online) throw new TypeError("Failed to fetch");
	const url = String(u?.url ?? u);
	if (url.split("?")[0] === BASE + "index.json") return Response.json(index);
	if (url.split("?")[0] === BASE + "face1.pmtiles") {
		const r = rangeOf(init ?? u); if (r && r[1] !== "0") netTiles++;
		const body = r ? pm.subarray(+r[1], Math.min(pm.length, +r[2] + 1)) : pm;
		return new Response(body, { status: r ? 206 : 200, headers: { "Content-Length": String(body.byteLength), ETag: '"e1"', ...(r ? { "Content-Range": `bytes ${r[1]}-${+r[1] + body.byteLength - 1}/${pm.length}` } : {}) } });
	}
	return new Response("", { status: 404 });
};
const local = { index: "unmap-eqt/osm/index.json", faces: { 1: ["unmap-eqt/osm/face1-a.pmtiles"] } };
const nameOf = d => d?.roads?.length ? (d.roads.getProperties?.(0)?.name ?? d.roads[0]?.properties?.name ?? "?") : null;
const has = d => !!d && !d.__empty;
const tokyo9 = lonLatToNest(139.74, 35.68, 9), naha9 = lonLatToNest(127.69, 26.22, 9);

{
	online = true;
	const s = createHpxVtSource({ baseUrl: withHpxLocal(BASE, { ...local, online: true }) });
	const n0 = netTiles;
	ok(has(await s.tile(9, tokyo9)), "回線あり：東京（端末の切り出し）");
	ok(has(await s.tile(9, naha9)) && netTiles > n0, "回線あり：那覇（端末に無い＝ネット）");
}
{
	online = false; forgetHpxIndexReads();   // 回線の無い新しい頁（読んだ目録の控えは無い）
	const s = createHpxVtSource({ baseUrl: withHpxLocal(BASE, { ...local, online: true }) });
	ok((await s.index()).maxOrder === 9, "回線なし：目録は端末の写し");
	ok(has(await s.tile(9, tokyo9)) && has(await s.tile(6, hpxParent(hpxParent(hpxParent(tokyo9))))), "回線なし：東京の Norder 9 と祖先の Norder 6 が描ける");
	ok(await s.tile(9, naha9).then(() => false, () => true), "回線なし：那覇は読めない（無いと決めない＝取り直しは読み口の呼び手）");
	const plain = createHpxVtSource({ baseUrl: BASE });
	ok(await plain.index().then(() => false, () => true), "回線なし：印の無い読み口は目録も取れない（今まで通り）");
}
{
	online = false; forgetHpxIndexReads();   // 回線の無い新しい頁（読んだ目録の控えは無い）
	const s = createHpxVtSource({ baseUrl: withHpxLocal(BASE, { ...local, online: false }) });
	ok(has(await s.tile(9, tokyo9)) && (await s.tile(9, naha9)).__empty, "?online=0：端末の物だけ（那覇は空）");
}
{	// 目録は 1 つのスレッドで置き場ごとに 1 回（2026-12-17・公開の頁で束ごとに 6 回取っていた）
	const J = { minOrder: 4, maxOrder: 12, faces: [] };
	let n = 0; const f = async () => { n++; return new Response(JSON.stringify(J)); };
	const [a, b] = await Promise.all([readHpxIndex("https://one.example/b/", null, f), readHpxIndex("https://one.example/b", null, f)]);
	ok(n === 1 && a.maxOrder === 12 && b.maxOrder === 12, `同じ置き場（末尾の / の有無も）の読みは 1 本（n=${n}）`);
	let m = 0; const g = async () => { m++; return new Response("", { status: 503 }); };
	await readHpxIndex("https://two.example/", null, g).catch(() => {}); await readHpxIndex("https://two.example/", null, g).catch(() => {});
	ok(m === 2, "読めなかった目録は覚えない（次の読みで取り直す）");
	// worker：main が「渡す」と告げた置き場は取りに出ずに待ち、渡された物を使う
	let w = 0; const h = async () => { w++; return new Response(JSON.stringify(J)); };
	awaitHpxIndex("https://three.example/x/");
	const p = readHpxIndex("https://three.example/x/", null, h);
	await new Promise(r => setTimeout(r, 20));
	seedHpxIndex("https://three.example/x/", { ...J, maxOrder: 9 });
	ok((await p).maxOrder === 9 && w === 0, "告げられた置き場は取りに出ず、渡された目録を使う");
	awaitHpxIndex("https://four.example/");
	const q = readHpxIndex("https://four.example/", null, h);
	seedHpxIndex("https://four.example/", null);
	ok((await q).maxOrder === 12 && w === 1, "渡せなかった（null）時は自分で取る");
}
if (fails) { console.error(`\n✗ ${fails} 件失敗`); process.exit(1); }
console.log("\n✓ hpx-local 全 PASS");
