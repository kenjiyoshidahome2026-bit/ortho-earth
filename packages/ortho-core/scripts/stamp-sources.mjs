#!/usr/bin/env node
// 建物のタイルの立体（buildings3d・bridges3d など）に、棟ごとの出どころ source を書く（2026-12-27 Kenji「建物ごとにライセンスが違うことを明記すればいい」）。
//   形・棟の順・ground・ほかの層は変えない（書いた後に開き直して、全部の棟で確かめる）。足形の層 buildings は焼きの時から source を持つので触らない。
//
//   node packages/ortho-core/scripts/stamp-sources.mjs --in=<{ix}-{iy}.mlt の置き場> --table=<表の置き場> --out=<置き場>
//     表＝升ごとの {ix}-{iy}.json：{ "<層>": ["plateau", "tokyo-lidar+plateau", …] }＝層の中の棟の順。立体の層が表に無い・数が違う時は止まる
//     符号は "+" でつなげる（"tokyo-lidar+plateau"＝PLATEAU の建物を都の点群で作り直した形）。名前とライセンスは目録 index.json の sources に書く
import fs from "node:fs";
import path from "node:path";
import { register } from "node:module";
import { fileURLToPath } from "node:url";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");

const varint = (b, p) => { let v = 0, m = 1, x; do { x = b[p.i++]; v += (x & 0x7f) * m; m *= 128; } while (x & 0x80); return v; };
/** タイル → 層ごとの [名前, バイト列]（そのまま連結し直せる） */
function blocks(buf) { const out = [], p = { i: 0 }; while (p.i < buf.length) { const st = p.i, len = varint(buf, p), en = p.i + len, q = { i: p.i }; varint(buf, q); const l = varint(buf, q); out.push([new TextDecoder().decode(buf.subarray(q.i, q.i + l)), buf.subarray(st, en)]); p.i = en; } return out; }
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** 1 枚分。table＝{ 層: 棟ごとの符号 } */
export function stampTile(buf, table, name = "") {
	const tile = decodeMLT(buf), parts = blocks(buf).map(([layer, bytes]) => {
		const L = tile[layer]; if (!L?.features.length || !L.features[0].geom.mesh) return bytes; const s = table[layer];
		if (!s || s.length !== L.features.length || !s.every(v => typeof v === "string" && v)) throw new Error(`タイル ${name} の層 ${layer}：出どころの表が ${s?.length ?? 0} 棟・タイルは ${L.features.length} 棟`);
		if (L.features.some(f => !f.geom.mesh || !Number.isFinite(f.props.ground) || Object.keys(f.props).some(k => k !== "ground" && k !== "source"))) throw new Error(`タイル ${name} の層 ${layer} には、書き直すと失われる属性がある`);
		return encodeMltMeshLayer(layer, L.extent, L.features.map(f => ({ xy: f.geom.coords, z: f.geom.mesh.z, tris: f.geom.mesh.tris })), L.features.map(f => f.props.ground), { deltaIndex: true, source: s });
	});
	const out = new Uint8Array(Buffer.concat(parts)), was = decodeMLT(buf), now = decodeMLT(out);
	for (const layer in was) was[layer].features.forEach((f, i) => { const g = now[layer].features[i]; if (!f.geom.mesh) return; if (g.props.source !== table[layer][i] || g.props.ground !== f.props.ground || !same(f.geom.coords, g.geom.coords) || !same(f.geom.mesh.z, g.geom.mesh.z) || !same(f.geom.mesh.tris, g.geom.mesh.tris)) throw new Error(`タイル ${name} の ${layer}|${i} が変わった`); });
	return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const opt = k => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3), IN = opt("in"), TABLE = opt("table"), OUT = opt("out");
	if (!IN || !TABLE || !OUT || path.resolve(IN) === path.resolve(OUT)) { console.error("--in= --table= --out= が要ります（--out は別の置き場）"); process.exit(2); }
	fs.mkdirSync(OUT, { recursive: true }); const total = {}; let n = 0, a = 0, b = 0;
	for (const f of fs.readdirSync(IN).filter(f => /^\d+-\d+\.mlt$/.test(f)).sort()) {
		const buf = new Uint8Array(fs.readFileSync(path.join(IN, f))), table = buf.length ? JSON.parse(fs.readFileSync(path.join(TABLE, f.replace(".mlt", ".json")), "utf8")) : {}, out = buf.length ? stampTile(buf, table, f) : buf;
		fs.writeFileSync(path.join(OUT, f), out); n++; a += buf.length; b += out.length; for (const [l, s] of Object.entries(table)) for (const v of s) { const k = `${l} ${v}`; total[k] = (total[k] ?? 0) + 1; }
	}
	console.log(JSON.stringify({ tiles: n, before: a, after: b, counts: total }, null, 1));
}
