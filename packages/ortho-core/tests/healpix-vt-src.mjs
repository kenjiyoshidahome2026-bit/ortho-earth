// t-healpix-vt-src: HEALPix のベクタタイルの読み口（src/healpix-vt-src.ts）の検定。
// 焼き（encodeHpxVt）→ 束ね（writePMTiles・z=Norder, x=ix, y=iy）→ Range で応える偽の鯖 → 読み口、を通す。
// 守るもの：(Norder, npix) で引いた中身が焼いた物と同じ／メルカトルの範囲の門に落とされない／無い所は空／鯖が落ちても次に取り直す
import { encodeHpxVt, hpxTileGeoms, hpxFaceWindow } from "../src/healpixvt.ts";
import { cellOf, lonLatToNest, hpxParent } from "../src/healpix.ts";
import { createHpxVtSource, checkHpxVtIndex, HpxKindError, HPX_PARTIAL, combineHpxVtSources, hpxInDeep } from "../src/healpix-vt-src.ts";
import { writePMTiles } from "../../geopbf/src/convert/pmtiles.ts";
import { forgetHpxIndexReads } from "../src/hpx-local.ts";

let fails = 0;
const ok = (cond, msg) => { if (!cond) { console.error("✗", msg); fails++; } else console.log("✓", msg); };
// 層の名の並び（本体の層の写し「<層>@base」は数えない＝combineHpxVtSources が線の名前の注記のために置く・2026-12-12）
const lk = t => Object.keys(t).filter(k => !k.endsWith("@base")).sort().join();
globalThis.self ??= globalThis;

// 東京と那覇と札幌の道 1 本ずつを Norder 6〜9 に焼く（どれも面 1）
const roads = { tokyo: [[139.70, 35.66], [139.78, 35.70]], naha: [[127.66, 26.20], [127.72, 26.24]], sapporo: [[141.30, 43.04], [141.38, 43.08]] };
const baked = new Map();   // "order/npix" → [{name, parts}]
for (let order = 6; order <= 9; order++) for (const [name, coords] of Object.entries(roads))
	for (const t of hpxTileGeoms({ type: "line", coords: [coords] }, order)) { const k = `${t.order}/${t.npix}`; (baked.get(k) ?? baked.set(k, []).get(k)).push({ name, parts: t.parts }); }
const tiles = [], faces = new Set();
for (const [k, fs] of baked) {
	const [order, npix] = k.split("/").map(Number), c = cellOf(order, npix); faces.add(c.face);
	tiles.push({ z: order, x: c.ix, y: c.iy, data: encodeHpxVt([{ name: "roads", features: fs.map(f => ({ type: "line", parts: f.parts, props: { name: f.name, kind: "primary" } })) }]) });
}
ok(faces.size === 1 && faces.has(1), "試料は面 1 だけ（日本）");
const bounds = hpxFaceWindow(1);
const pm = await writePMTiles(tiles, { name: "t", vector_layers: [{ id: "roads" }], healpix: { scheme: "healpix-face", face: 1 } }, { tileCompression: "gzip", internalCompression: "gzip", tileType: 1, minZoom: 6, maxZoom: 9, bounds, center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2, 6] });
const index = { made: "2026-11-27T00:00:00Z", source: "test", layers: ["roads"], minOrder: 6, maxOrder: 9, extent: 4096, faces: [{ face: 1, file: "face1.pmtiles", tiles: tiles.length, bytes: pm.length }], tiles: tiles.length, bytes: pm.length };

// 偽の鯖：index.json と Range つきの face1.pmtiles
const API = "https://api.test";
const plain = [];
let down = false, indexHits = 0, whole = 0, ranges = 0, cached = 0, probes = 0;
const rangeOf = init => { const h = init?.headers instanceof Headers ? init.headers.get("range") : (init?.headers?.Range ?? init?.headers?.range ?? ""); return /bytes=(\d+)-(\d+)/.exec(h || ""); };
globalThis.fetch = async (u, init) => {
	const url = String(u?.url ?? u);
	if (url.split("?")[0] === `${API}/bucket/GIS/hpx/osm/index.json`) { indexHits++; return down ? new Response("x", { status: 503 }) : Response.json(index); }
	if (url === `${API}/bucket/GIS/hpx/osm/face1.pmtiles?v=${encodeURIComponent(`${index.made}-${pm.length}`)}`) {   // 版の印つき（Worker が Range をエッジへ載せる条件）
		const r = rangeOf(init ?? u); if (!r) whole++;
		if (r) { ranges++; if (init?.cache !== "no-store") cached++; if (r[1] === "0" && r[2] === "0") probes++; }
		const body = r ? pm.subarray(+r[1], Math.min(pm.length, +r[2] + 1)) : pm;
		return new Response(body, { status: r ? 206 : 200, headers: { "Content-Length": String(body.byteLength), ETag: '"e1"', ...(r ? { "Content-Range": `bytes ${r[1]}-${+r[1] + body.byteLength - 1}/${pm.length}` } : {}) } });
	}
	if (url === `${API}/plain.pmtiles`) {   // 印の無いアーカイブ（基図の PMTiles と同じ道）
		const r = rangeOf(init ?? u), body = r ? pm.subarray(+r[1], Math.min(pm.length, +r[2] + 1)) : pm;
		if (r) plain.push({ probe: r[1] === "0" && r[2] === "0", cache: init?.cache });
		return new Response(body, { status: r ? 206 : 200, headers: { "Content-Length": String(body.byteLength), ETag: '"e1"', ...(r ? { "Content-Range": `bytes ${r[1]}-${+r[1] + body.byteLength - 1}/${pm.length}` } : {}) } });
	}
	return new Response("no", { status: 404 });
};

const src = createHpxVtSource({ apiUrl: API + "/" });
down = true;
ok(await src.index().then(() => false, e => /HTTP 503/.test(e.message)), "目録が取れない＝投げる");
down = false;
const idx = await src.index();
ok(idx.minOrder === 6 && idx.maxOrder === 9 && idx.faces.length === 1 && indexHits === 2, "失敗は覚えない＝次に取り直す");
await src.index(); ok(indexHits === 2, "目録は 1 回だけ取る");
{	// 本番の置き場＝index.json は gzip のまま届く（2026-11-27 の実機：res.json() で落ちた）
	const gz = new Uint8Array(await new Response(new Blob([JSON.stringify(index)]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
	forgetHpxIndexReads();   // 新しい頁（同じ置き場の目録は 1 つのスレッドで 1 回だけ取る＝控えを忘れてから試す）
	const s2 = createHpxVtSource({ apiUrl: API, fetchFn: async u => new Response(gz, { headers: { "Content-Type": "application/gzip" } }) });
	const i2 = await s2.index(); ok(gz[0] === 0x1f && i2.maxOrder === 9 && i2.faces[0].file === "face1.pmtiles", "gzip のまま届く目録も読む");
}
{	// 目録は 5 分ごとに変わる印（?t=）付きで取る＝束を上げ直した後、エッジに残った古い目録を読まない（2026-12-02 新宿の菱形の穴・高さが出ない）
	forgetHpxIndexReads();
	const urls = []; const s3 = createHpxVtSource({ apiUrl: API, fetchFn: async u => (urls.push(u), Response.json(index)) });
	await s3.index(); const m = /\/index\.json\?t=(\d+)$/.exec(urls[0] ?? "");
	ok(m && Math.abs(+m[1] - Math.floor(Date.now() / 300000)) <= 1, `目録の URL に 5 分の窓の印（${urls[0]}）`);
}

// 焼いた全タイルが (Norder, npix) で引けて、中身が同じ
{
	let bad = 0, n = 0;
	for (const [k, fs] of baked) {
		const [order, npix] = k.split("/").map(Number), t = await src.tile(order, npix);
		const got = t.roads?.features ?? []; n++;
		if (t.__empty || got.length !== fs.length || got.map(f => f.props.name).sort().join() !== fs.map(f => f.name).sort().join()) bad++;
	}
	ok(bad === 0 && n === baked.size && n >= 12, `焼いた ${n} 枚が番地で引けて、地物が同じ（メルカトルの門に落とされない）`);
}
// 東京の点を含む Norder 9 のタイル＝東京の道だけ・頂点はタイルの中（0..4096）
{
	const npix = lonLatToNest(139.74, 35.68, 9), t = await src.tile(9, npix), f = t.roads?.features ?? [];
	ok(f.length === 1 && f[0].props.name === "tokyo" && f[0].props.kind === "primary", "東京のタイルには東京の道だけ");
	const raw = await src.raw(9, npix);
	ok(raw instanceof Uint8Array && raw.length > 10 && raw[0] !== 0x1f, "raw＝伸ばした後の MVT（gzip のままではない）");
	ok(Object.keys(await src.tile(9, npix, null, new Set(["nothing"]))).length === 0, "need＝要る層だけ");
}
// 無い所
{
	const sea = lonLatToNest(150, 30, 9), other = lonLatToNest(0, 0, 9);
	ok((await src.tile(9, sea)).__empty === true && await src.raw(9, sea) === null, "面の中で何も無い所＝空");
	ok(cellOf(9, other).face !== 1 && (await src.tile(9, other)).__empty === true, "面のファイルが無い所＝空（取りに行かない）");
	ok(await src.raw(5, lonLatToNest(139.74, 35.68, 5)) === null && await src.raw(10, lonLatToNest(139.74, 35.68, 10)) === null, "段が範囲の外＝null");
}
// nearest：最大の段より細かい頼み＝最大の段の祖先
{
	const n12 = lonLatToNest(139.74, 35.68, 12), n9 = hpxParent(hpxParent(hpxParent(n12)));
	const t = await src.nearest(12, n12);
	ok(t && t.order === 9 && t.npix === n9 && t.up === 3 && t.data.roads.features[0].props.name === "tokyo", "nearest：N12 の頼み → N9 の祖先（3 段上）");
	const same = await src.nearest(8, lonLatToNest(127.69, 26.22, 8));
	ok(same && same.up === 0 && same.order === 8 && same.data.roads.features[0].props.name === "naha", "nearest：範囲の中はそのまま");
	ok(await src.nearest(12, lonLatToNest(150, 30, 12)) === null && await src.nearest(5, lonLatToNest(139.74, 35.68, 5)) === null, "nearest：無い所・粗すぎる段＝null");
}
ok(whole === 0, "アーカイブを丸ごと取りに行かない（全部 Range）");
// 目録の検査
{
	const bad = j => { try { checkHpxVtIndex(j); return false; } catch { return true; } };
	ok(bad(null) && bad({ minOrder: 9, maxOrder: 6, faces: [] }) && bad({ minOrder: 4, maxOrder: 12, faces: [{ face: 12, file: "face12.pmtiles" }] }) && bad({ minOrder: 4, maxOrder: 12, faces: [{ face: 1, file: "../x.pmtiles" }] }), "壊れた目録は投げる（面の番号・ファイル名）");
	ok(checkHpxVtIndex({ minOrder: 4, maxOrder: 12, faces: [] }).extent === 4096, "extent の既定＝4096");
	const kindOf = kind => { try { checkHpxVtIndex({ minOrder: 5, maxOrder: 15, faces: [], format: "mlt", lat: "authalic", ...(kind === undefined ? {} : { kind }) }); return "read"; } catch (e) { return e instanceof HpxKindError ? e.kind : "other"; } };
	ok(["surfels", "raster-dem", "raster", "someday"].every(k => kindOf(k) === k), "kind のある束（surfels・標高・画像・知らない物）は、緯度の版より先に HpxKindError で断る");
}
ok(ranges > 2 && cached === 0 && probes === 0, `Range は全部 cache: "no-store" で引く（${ranges} 本）・探りの 0-0 は送らない（Chrome が同じ URL の Range を 1 本ずつにする件）`);
{	// 印の無い HTTP のアーカイブ＝探りの 0-0 は送らない（先頭の読みが探りを兼ねる）・Range は全部 no-store
	const { fetchPMTilesAt } = await import("../src/pmtiles-src.ts");
	const t0 = tiles[0], got = await fetchPMTilesAt(`pmtiles://${API}/plain.pmtiles`, t0.z, t0.x, t0.y);
	const reads = plain.filter(p => !p.probe);
	ok(got?.byteLength > 0 && plain.filter(p => p.probe).length === 0 && reads.length >= 2 && reads.every(p => p.cache === "no-store"), `印の無いアーカイブ（基図の PMTiles の道）：探りなし・Range ${reads.length} 本は全部 no-store`);
}
// ── 2 つの束を重ねる（combineHpxVtSources）：主の束に追加の束の層を足す。追加の束の範囲外・落ちた時は主だけ ──
{
	const fake = (min, max, faces, layers, fail = false) => { const log = []; return { log,
		index: async () => { if (fail) throw new Error("down"); return { minOrder: min, maxOrder: max, extent: 4096, layers, faces: faces.map(face => ({ face, file: `face${face}.pmtiles`, tiles: 1, bytes: 1 })) }; },
		raw: async () => null, nearest: async () => null,
		tile: async (order, npix) => { log.push(`${order}/${npix}`); if (fail) throw new Error("down"); return Object.fromEntries(layers.map(l => [l, { name: l, order }])); } }; };
	const tokyo10 = lonLatToNest(139.767, 35.681, 10), tokyo12 = lonLatToNest(139.767, 35.681, 12);
	const main = fake(4, 12, [1], ["roads", "water"]), plus = fake(5, 10, [1], ["landuse", "places"]);
	const errs = [], c = combineHpxVtSources(main, plus, e => errs.push(e));
	const t10 = await c.tile(10, tokyo10), t12 = await c.tile(12, tokyo12);
	ok(lk(t10) === "landuse,places,roads,water" && lk(t12) === "roads,water" && !plus.log.includes(`12/${tokyo12}`), "段 10 は両方の層・追加の束の段の外（12）は主だけで、追加の束には取りに行かない");
	ok((await c.index()).maxOrder === 12, "目録は主の束のもの");
	const bad = combineHpxVtSources(fake(4, 12, [1], ["roads"]), fake(5, 10, [1], ["landuse"], true), e => errs.push(e));
	ok(lk(await bad.tile(10, tokyo10)) === "roads" && errs.length === 1, "追加の束が落ちていても主の束だけで描く（失敗は 1 度だけ知らせる）");
	// 足しが読めなかったタイルには印が付く（層の並びには出ない）・読めたタイルには付かない
	const badT = await bad.tile(10, tokyo10);
	ok(badT.__partial === true && !Object.keys(badT).includes("__partial") && t10.__partial === undefined && t12.__partial === undefined, "追加の束が読めなかったタイルは __partial（数えない鍵）・読めた／範囲の外のタイルには付かない");
	// 足しの目録は、読めなかった結果を持ち続けない（1.5 秒あけて読み直す）
	let up = false, idx = 0; const now = Date.now;
	const flaky = fake(5, 10, [1], ["landuse"]); const fi = flaky.index, ft = flaky.tile;
	flaky.index = async () => { idx++; if (!up) throw new Error("down"); return fi(); }; flaky.tile = async (o, n) => { if (!up) throw new Error("down"); return ft(o, n); };
	// ベクタでない足しの束（SPEC 7 節の kind）＝無い物とする：知らせは 1 度・取り直しの印なし・目録も 1 度だけ・層で絞れる
	let kn = 0, kt = 0; const kerr = [], surf = { ...fake(4, 12, [1], []), index: async () => { kn++; throw new HpxKindError("surfels"); }, tile: async () => { kt++; return {}; } };
	const kc = combineHpxVtSources(fake(4, 12, [1], ["roads"]), surf, e => kerr.push(e)), kid = lonLatToNest(139.75, 35.68, 9), k1 = await kc.tile(9, kid); await kc.tile(9, kid);
	ok(lk(k1) === "roads" && !k1[HPX_PARTIAL] && kerr.length === 1 && kn === 1 && kt === 0, "ベクタでない足しの束は読み飛ばす（本体は出る・取り直さない）");
	ok((await kc.layerNames())?.join() === "roads", "読み飛ばした束があっても層で絞れる");
	const heal = combineHpxVtSources(fake(4, 12, [1], ["roads"]), flaky, () => {});
	const h0 = await heal.tile(10, tokyo10); up = true; const h1 = await heal.tile(10, tokyo10);
	Date.now = () => now() + 2000; const h2 = await heal.tile(10, tokyo10); Date.now = now;
	ok(h0.__partial && h1.__partial && idx === 2 && !h2.__partial && lk(h2) === "landuse,roads", "目録の失敗：すぐには読み直さない・1.5 秒あけて読み直すと足しの層が戻る");
}
// ── 建物だけの取り足し（2026-12-02）：頼んだ層が足しの束に無ければ足しの束は取りに行かない・組み役は建物の層だけを頼む ──
{
	const mk = (layers) => { const log = []; return { log,
		index: async () => ({ minOrder: 4, maxOrder: 12, extent: 4096, layers, faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }] }),
		raw: async () => null, nearest: async () => null,
		tile: async (order, npix, signal, need) => { log.push({ at: `${order}/${npix}`, need: need ? [...need].join() : null }); return Object.fromEntries(layers.filter(l => !need || need.has(l)).map(l => [l, { name: l, extent: 4096, features: [] }])); } }; };
	const t10 = lonLatToNest(139.767, 35.681, 10);
	const main = mk(["roads", "water", "buildings"]), plus = mk(["landuse", "places"]), c = combineHpxVtSources(main, plus);
	await c.tile(10, t10, null, new Set(["buildings"]));
	ok(plus.log.length === 0 && main.log.at(-1).need === "buildings", "建物の層だけ頼む時は、建物の無い足しの束を取りに行かない");
	await c.tile(10, t10);
	ok(plus.log.length === 1, "層を絞らない普通の読みは、足しの束も取る");
	const { hpxTileBuilder } = await import("../src/hpxbuild.ts");
	const src = mk(["roads", "water", "buildings"]), b = hpxTileBuilder(src, { layers: [], schema: { buildings: { layer: "buildings", defaultHeight: 10 } } }, 0, []);
	await b(10, t10, "b", 0, null); await b(10, t10, "e", 0, null);
	ok(src.log[0].need === "buildings,buildings3d,bridges3d" && src.log[1].need === null, "組み役：建物だけの取り足しは建物の層（足形とメッシュ）だけ・普通のタイルは全部の層を頼む");
}
// 目録を外から渡す（seed）：まだ読んでいなければ index.json を取りに行かない・読み始めた後や形の違う物は無視する
{
	const idx = { minOrder: 4, maxOrder: 12, extent: 4096, layers: ["roads"], faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }] };
	let hits = 0; const fetchFn = async () => { hits++; return new Response(JSON.stringify({ ...idx, maxOrder: 11 })); };
	const a = createHpxVtSource({ baseUrl: "https://example.test/a/", fetchFn });
	a.seed(idx); const ia = await a.index();
	ok(hits === 0 && ia.maxOrder === 12, "seed した目録を使い、index.json は取りに行かない");
	const b = createHpxVtSource({ baseUrl: "https://example.test/b/", fetchFn });
	b.seed({ nope: 1 }); const pb = b.index(); b.seed(idx); const ib = await pb;
	ok(hits === 1 && ib.maxOrder === 11 && (await b.index()).maxOrder === 11, "形の違う目録・読み始めた後の seed は無視して自分で読む");
	const seen = []; const mk = n => ({ index: async () => idx, raw: async () => null, tile: async () => ({}), nearest: async () => null, seed: i => seen.push(n + i.maxOrder) });
	const c = combineHpxVtSources(mk("m"), mk("x")); c.seed(idx); c.seed({ ...idx, maxOrder: 10 }, "extra");
	ok(seen.join() === "m12,x10", "重ねた読み口：本体と足しへ振り分ける");
}
// ── 建物を基図から分けた（2026-12-05）：足しの束をいくつでも重ねる・建物の段だけの束・基図に無い層は基図へ取りに行かない ──
{
	const mk = (layers, min = 4, max = 12) => { const log = []; return { log,
		index: async () => ({ minOrder: min, maxOrder: max, extent: 4096, layers, faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }] }),
		raw: async () => null, nearest: async () => null, seed: i => log.push({ seed: i.maxOrder }),
		tile: async (order, npix, signal, need) => { log.push({ at: `${order}/${npix}`, need: need ? [...need].join() : null }); return Object.fromEntries(layers.filter(l => !need || need.has(l)).map(l => [l, { name: l, extent: 4096, features: [] }])); } }; };
	const t10 = lonLatToNest(139.767, 35.681, 10), t12 = lonLatToNest(139.767, 35.681, 12);
	const base = mk(["earth", "roads", "water"]), plus = mk(["landuse", "places"], 5, 10), bld = mk(["buildings"], 12, 12), c = combineHpxVtSources(base, [plus, bld]);
	const a12 = await c.tile(12, t12), a10 = await c.tile(10, t10);
	ok(lk(a12) === "buildings,earth,roads,water" && lk(a10) === "earth,landuse,places,roads,water", "3 つの束：段 12 は基図＋建物・段 10 は基図＋緑と地名");
	ok(!bld.log.some(l => l.at === `10/${t10}`) && !plus.log.some(l => l.at === `12/${t12}`), "建物の束は段 12 の外へ取りに行かない（引いた所では読まない）");
	await c.tile(12, t12, null, new Set(["buildings"]));
	ok(bld.log.at(-1).need === "buildings" && plus.log.length === 1, "建物だけの取り足し：建物の束だけ取る");
	const down = combineHpxVtSources(mk(["roads"]), [mk(["landuse"], 5, 10), { ...mk(["buildings"], 12, 12), index: async () => { throw new Error("404"); } }], () => {});
	const d12 = await down.tile(12, t12);
	ok(d12.__partial && lk(d12) === "roads", "建物の束が読めなくても基図は出す（取り直しの印）");
	c.seed({ maxOrder: 9 }, 1); c.seed({ maxOrder: 8 }, "extra"); c.seed({ maxOrder: 7 });
	ok(bld.log.at(-1).seed === 9 && plus.log.at(-1).seed === 8 && base.log.at(-1).seed === 7, "目録の配り分け：数＝何本目の足し・\"extra\"＝1 本目・無し＝本体");
	// 基図の束に建物の層が無い（目録の layers）＝建物だけの取り足しで基図を取りに行かない
	const idx = { minOrder: 4, maxOrder: 12, extent: 4096, layers: ["earth", "roads"], faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }] };
	let hits = 0; const s = createHpxVtSource({ baseUrl: "https://example.test/base/", fetchFn: async () => { hits++; return new Response("", { status: 404 }); } });
	s.seed(idx);
	const e = await s.tile(12, t12, null, new Set(["buildings"]));
	ok(hits === 0 && Object.keys(e).length === 0, "基図に無い層だけ頼まれたら取りに行かない（層なしを返す）");
}
// ── 置き換える足し（replaces・地理院の束＝日本の中だけ roads・water・places・boundaries を置き換える・2026-12-05）──
{
	const mk = (layers, tag, { faces = [1], replaces, has = () => true } = {}) => ({
		index: async () => ({ minOrder: 4, maxOrder: 12, extent: 4096, layers, faces: faces.map(face => ({ face, file: `face${face}.pmtiles`, tiles: 1, bytes: 1 })), ...(replaces ? { replaces } : {}) }),
		raw: async () => null, nearest: async () => null, seed() {},
		tile: async (order, npix, signal, need) => has(order, npix) ? Object.fromEntries(layers.filter(l => !need || need.has(l)).map(l => [l, { name: l, extent: 4096, features: [], tag }])) : { __empty: true } });
	const tokyo = lonLatToNest(139.767, 35.681, 12), seoul = lonLatToNest(126.98, 37.57, 12);
	ok(checkHpxVtIndex({ minOrder: 4, maxOrder: 13, faces: [], replaces: ["roads", 1] }).replaces.join() === "roads" && !("replaces" in checkHpxVtIndex({ minOrder: 4, maxOrder: 13, faces: [] })), "目録の replaces は文字列だけ残す・無ければ持たない");
	const osm = mk(["earth", "landuse", "water", "roads", "places"], "osm"), plus = mk(["landuse", "places"], "plus");
	const gsi = mk(["water", "roads", "places", "boundaries"], "gsi", { replaces: ["roads", "water", "places", "boundaries"], has: (o, n) => n === tokyo });
	const c = combineHpxVtSources(osm, [plus, gsi]);
	const jp = await c.tile(12, tokyo), kr = await c.tile(12, seoul);
	ok(jp.roads.tag === "gsi" && jp.water.tag === "gsi" && jp.places.tag === "gsi" && jp.boundaries.tag === "gsi" && jp.earth.tag === "osm" && jp.landuse.tag === "osm", "日本の中：道・水・地名・行政界は地理院、陸と緑は OSM");
	ok(kr.roads.tag === "osm" && kr.places.tag === "osm" && !kr.boundaries, "地理院の束が持たない所：OSM のまま");
	const only = combineHpxVtSources(mk(["earth"], "osm", { has: () => false }), [gsi]);
	ok((await only.tile(12, tokyo)).roads.tag === "gsi", "本体が空のタイルでも地理院の層は出る");
}
// ── 中身の範囲（cover）と、本体より細かい段（deep・日本だけ Norder 13）──
{
	const mk = (layers, { min = 4, max = 12, replaces, cover, has = () => true, tag } = {}) => ({
		index: async () => ({ minOrder: min, maxOrder: max, extent: 4096, layers, faces: [{ face: 1, file: "face1.pmtiles", tiles: 1, bytes: 1 }], ...(replaces ? { replaces } : {}), ...(cover ? { cover } : {}) }),
		raw: async () => null, nearest: async () => null, seed() {},
		tile: async (order, npix, signal, need) => order <= max && order >= min && has(order, npix) ? Object.fromEntries(layers.filter(l => !need || need.has(l)).map(l => [l, { name: l, extent: 4096, features: [], tag }])) : { __empty: true } });
	const c7 = lonLatToNest(139.767, 35.681, 7), t12 = lonLatToNest(139.767, 35.681, 12), t13 = lonLatToNest(139.767, 35.681, 13), sea12 = lonLatToNest(139.80, 35.55, 12), seoul12 = lonLatToNest(126.98, 37.57, 12);
	const cover = { order: 7, cells: [c7, lonLatToNest(139.80, 35.55, 7)] };
	const osm = mk(["earth", "roads", "places", "buildings"], { tag: "osm" });
	const gsi = mk(["roads", "places"], { max: 13, replaces: ["roads", "places"], cover, has: (o, n) => o >= 7 && cover.cells.includes(Math.floor(n / 4 ** (o - 7))) && (o < 12 || Math.floor(n / 4 ** (o - 12)) !== sea12), tag: "gsi" });
	const jb = mk(["buildings"], { min: 13, max: 13, replaces: ["buildings"], cover, has: (o, n) => cover.cells.includes(Math.floor(n / 4 ** (o - 7))), tag: "jb" });
	const c = combineHpxVtSources(osm, [gsi, jb]);
	const a12 = await c.tile(12, t12), s12 = await c.tile(12, sea12), k12 = await c.tile(12, seoul12), a13 = await c.tile(13, t13);
	ok(a12.roads.tag === "gsi" && !a12.buildings && a12.earth.tag === "osm", "範囲の中・段 12：道は地理院・OSM の建物は出さない（建物の束は段 13 だけ）");
	ok(!s12.roads && s12.earth?.tag === "osm", "範囲の中で地理院の束にタイルが無い（海）：OSM の道も出さない");
	ok(k12.roads.tag === "osm" && k12.buildings.tag === "osm", "範囲の外：OSM のまま（建物も）");
	ok(a13.roads.tag === "gsi" && a13.buildings.tag === "jb" && !a13.earth, "段 13（本体には無い）：地理院の道と建物（陸は下敷きが出す）");
	const ix = await c.index();
	ok(ix.maxOrder === 12 && ix.deep?.maxOrder === 13 && ix.deep.coverOrder === 7 && ix.deep.cells.has(c7) && ix.deep.cells.size === 2, "目録の deep：範囲の中は段 13 まで");
	ok(!(await combineHpxVtSources(osm, [gsi]).index()).deep, "建物を細かい段に持つ束が無ければ deep にしない（日本で建物が消えるのを防ぐ）");
	ok((await combineHpxVtSources(mk(["earth", "roads"]), [gsi]).index()).deep?.maxOrder === 13, "建物の無い構成なら地理院の束だけで deep");
	ok(hpxInDeep(ix.deep, 13, t13) && !hpxInDeep(ix.deep, 12, seoul12) && hpxInDeep(ix.deep, 5, 0), "hpxInDeep：範囲の中・外・粗い段（子孫が入りうる）");
}
// ── 棟単位の置き換え（covers・国ごとの全国 LoD2＝オランダ 3D BAG・2026-12-09）：国境のタイルで隣の国の建物が消えない ──
{
	const sq = (x0, y0, x1, y1) => ({ type: "Polygon", props: {}, id: undefined, geom: { coords: Int32Array.from([x0, y0, x1, y0, x1, y1, x0, y1]), ends: [8] } });
	// 足形の束（extent 4096）：左半分の 2 棟（オランダ）と右半分の 1 棟（ベルギー）
	const base = { index: async () => ({ minOrder: 12, maxOrder: 12, extent: 4096, layers: ["buildings"], faces: [{ face: 0, file: "face0.pmtiles", tiles: 1, bytes: 1 }] }), raw: async () => null, nearest: async () => null, seed() {},
		tile: async () => ({ buildings: { extent: 4096, features: [sq(100, 100, 300, 300), sq(1000, 1000, 1400, 1300), sq(3000, 3000, 3300, 3300)] } }) };
	// 3D の束（extent 16384）：1 棟目に重なるメッシュ 1 棟（2 枚の三角形の床）だけ。2 棟目は 3D の元に無い（新しい家）
	const mesh = { type: "Polygon", props: {}, id: undefined, geom: { coords: Int32Array.from([360, 360, 1240, 360, 1240, 1240, 360, 1240]), ends: [8], mesh: { z: new Int32Array(4), tris: Uint32Array.from([0, 1, 2, 0, 2, 3]), unit: 0.01 } } };
	let asked = null;
	const nl = { index: async () => ({ minOrder: 12, maxOrder: 12, extent: 16384, format: "mlt", layers: ["buildings3d"], covers: ["buildings"], faces: [{ face: 0, file: "face0.pmtiles", tiles: 1, bytes: 1 }] }), raw: async () => null, nearest: async () => null, seed() {},
		tile: async (o, n, s, need) => { asked = need; return { buildings3d: { extent: 16384, features: [mesh] } }; } };
	ok(checkHpxVtIndex({ minOrder: 12, maxOrder: 12, faces: [], covers: ["buildings", 3] }).covers.join() === "buildings", "目録の covers は文字列だけ残す");
	const c = combineHpxVtSources(base, [nl]), t = await c.tile(12, 0);
	ok(t.buildings.features.length === 2 && t.buildings.features[0].geom.coords[0] === 1000 && t.buildings3d.features.length === 1, "メッシュの足元に入る足形だけ外す・元に無い棟と隣の国の棟は残る・メッシュは足す");
	const t2 = await c.tile(12, 0, null, new Set(["buildings"]));
	ok(asked?.has("buildings3d") && t2.buildings.features.length === 2, "足形だけ頼まれても 3D の束を自分の層ごと読んで外す");
}
console.log(fails ? `${fails} failed` : "all passed"); process.exit(fails ? 1 : 0);
