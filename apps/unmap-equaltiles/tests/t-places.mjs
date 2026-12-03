// 保存したセルの地名の索引（places.ts・2026-12-04）の決まり。合成の EqualTiles の面（places 層の点）から索引を作り、経緯度と検索を確かめる。
// node apps/unmap-equaltiles/tests/t-places.mjs
import { gzipSync } from "node:zlib";
import { serializeHeader, serializeDir, tileId, openExtractSource } from "@ortho-earth/core/pmtiles-extract";
import { encodeHpxVt } from "../../../packages/ortho-core/src/healpixvt.ts";
import { lonLatToXYF } from "@ortho-earth/core/healpix";
import { indexHpxPlaces, searchPlaces, zoomForKind } from "../places.ts";
let fail = 0;
const ok = (name, cond, note = "") => { if (!cond) fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${note ? "  " + note : ""}`); };

const PLACES = [
	{ name: "東京", "name:en": "Tokyo", kind: "city", population: 14000000, lon: 139.767, lat: 35.681 },
	{ name: "新宿", "name:en": "Shinjuku", kind: "suburb", lon: 139.700, lat: 35.690 },
	{ name: "東京駅", "name:en": "Tokyo Station", kind: "station", lon: 139.766, lat: 35.6812 },
	{ name: "横浜", "name:en": "Yokohama", kind: "city", population: 3700000, lon: 139.638, lat: 35.444 },
];
// 面ごと・段ごとのタイルに点を置く（Norder 4 と 8＝細かい段だけ読む・粗い段の点は無視される）
const EXT = 4096, face = lonLatToXYF(PLACES[0].lon, PLACES[0].lat).face;
function tilesAt(order, extra = {}) {
	const n = 2 ** order, by = new Map();
	for (const p of PLACES) {
		const q = lonLatToXYF(p.lon, p.lat); if (q.face !== face) continue;
		const tx = Math.floor(q.x * n), ty = Math.floor(q.y * n), k = `${tx}/${ty}`;
		const { lon, lat, ...props } = p;
		if (!by.has(k)) by.set(k, { tx, ty, feats: [] });
		by.get(k).feats.push({ type: "point", parts: [[[Math.round((q.x * n - tx) * EXT), Math.round((q.y * n - ty) * EXT)]]], props: { ...props, ...extra } });
	}
	return [...by.values()].map(t => ({ id: tileId(order, t.tx, t.ty), data: gzipSync(encodeHpxVt([{ name: "places", extent: EXT, features: t.feats }, { name: "landuse", extent: EXT, features: [] }])) }));
}
const tiles = [...tilesAt(4, { name: "粗い段" }), ...tilesAt(8)].sort((a, b) => a.id - b.id);
let off = 0; const ents = [], parts = [];
for (const t of tiles) { ents.push({ tileId: t.id, offset: off, length: t.data.length, runLength: 1 }); parts.push(t.data); off += t.data.length; }
const data = Buffer.concat(parts), root = gzipSync(serializeDir(ents)), md = gzipSync(JSON.stringify({ name: "synthetic" }));
const h = { rootOffset: 127, rootLength: root.length, metadataOffset: 127 + root.length, metadataLength: md.length, leafOffset: 127 + root.length + md.length, leafLength: 0, dataOffset: 127 + root.length + md.length, dataLength: data.length,
	addressedTiles: tiles.length, tileEntries: tiles.length, tileContents: tiles.length, clustered: true, internalCompression: 2, tileCompression: 2, tileType: 1, minZoom: 4, maxZoom: 8, minLon: -180, minLat: -90, maxLon: 180, maxLat: 90, centerZoom: 0, centerLon: 0, centerLat: 0 };
const bytes = Buffer.concat([Buffer.from(serializeHeader(h)), root, md, data]);
const src = await openExtractSource(async (o, l) => new Uint8Array(bytes.subarray(o, o + l)));

const list = await indexHpxPlaces(src, face);
ok("細かい段だけ＝4 件（粗い段の名は出ない）", list.length === 4 && !list.some(p => p.name === "粗い段"), list.map(p => p.name).join(","));
const err = Math.max(...PLACES.map(p => { const q = list.find(x => x.name === p.name); return q ? Math.hypot(q.lon - p.lon, q.lat - p.lat) : 99; }));
ok("経緯度＝元の位置（Norder 8・4096 の升の誤差内）", err < 1e-3, err.toExponential(2));
const tk = list.find(p => p.name === "東京");
ok("人口の rank＝log10・別の言語の名", Math.abs(tk.rank - 7.1) < 0.05 && tk.names?.en === "Tokyo", JSON.stringify(tk));
const hits = searchPlaces(list, "tokyo", { lang: "en" });
ok("検索：英名で東京（都市）が先・駅が次", hits[0]?.name === "東京" && hits[1]?.name === "東京駅" && hits[0].label === "Tokyo", hits.map(p => p.label).join(","));
ok("検索：日本語の前方一致", searchPlaces(list, "東京")[0]?.name === "東京");
ok("寄るズーム", zoomForKind("city") === 10 && zoomForKind("station") === 15);
const four = await indexHpxPlaces(src, face, { maxOrder: 4 });
ok("maxOrder＝4 なら粗い段を読む", four.length > 0 && four.every(p => p.name === "粗い段"));
if (fail) { console.log(`${fail} FAIL`); process.exit(1); } else console.log("all PASS");
