// 範囲を書いていない PMTiles（ヘッダの bbox が全部 0）は「範囲なし」として読む（src/pmtiles-src.ts pmtilesInfo・2026-11-30）。
// 大きさ 0 の範囲をそのまま門にすると全部のタイルが「外」になり、1 枚も取りに行かない（GEL の標高アーカイブ＝unmap の陰影が出なかった）。
import assert from "node:assert/strict";
import { pmtilesInfo } from "../src/pmtiles-src.ts";

const mk = bbox => {   // 最小の PMTiles v3（pmtiles-retry.mjs と同じ作り）・bbox＝[w, s, e, n]（度）
	const md = new TextEncoder().encode(JSON.stringify({ name: "t" }));
	const buf = new Uint8Array(128 + md.length), dv = new DataView(buf.buffer);
	buf.set(new TextEncoder().encode("PMTiles"), 0); buf[7] = 3;
	const u64 = (o, v) => dv.setBigUint64(o, BigInt(v), true);
	u64(8, 127); u64(16, 1); u64(24, 128); u64(32, md.length); u64(40, 0); u64(48, 0); u64(56, buf.length); u64(64, 0);
	buf[96] = 1; buf[97] = 1; buf[98] = 1; buf[99] = 0; buf[100] = 2; buf[101] = 12;
	bbox.forEach((v, i) => dv.setInt32(102 + i * 4, Math.round(v * 1e7), true));
	buf.set(md, 128);
	return buf;
};
const files = { "zero.pmtiles": mk([0, 0, 0, 0]), "japan.pmtiles": mk([122, 24, 146, 46]), "world.pmtiles": mk([-180, -85, 180, 85]), "line.pmtiles": mk([10, 5, 10, 40]) };
globalThis.fetch = async u => new Response(files[String(u.url ?? u).split("/").pop()], { status: 200 });
const info = n => pmtilesInfo(`pmtiles://https://example.test/${n}`);

assert.equal((await info("zero.pmtiles")).bbox, null, "bbox が全部 0＝範囲なし");
assert.equal((await info("line.pmtiles")).bbox, null, "幅 0＝範囲なし");
assert.equal((await info("world.pmtiles")).bbox, null, "全球＝範囲なし（従来どおり）");
assert.deepEqual((await info("japan.pmtiles")).bbox.map(v => Math.round(v)), [122, 24, 146, 46], "範囲のあるアーカイブはそのまま");
assert.equal((await info("zero.pmtiles")).maxZoom, 12);
console.log("✅ pmtiles-nobounds 5 件");
