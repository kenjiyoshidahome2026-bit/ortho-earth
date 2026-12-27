#!/usr/bin/env node
// 建物のメッシュの層を、形を変えずにどこまで小さくできるかを、段ごとに測る（2026-12-27）。升は読むだけ＝何も書かない
//   node packages/tile-formats/scripts/bench-mesh-size.mjs <升（.mlt・gzip も可）の置き場> [--limit=<枚数>] [--layer=buildings3d]
import fs from "node:fs"; import path from "node:path"; import zlib from "node:zlib"; import { register } from "node:module";
register("../src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../src/mlt.ts"), { encodeMltMeshLayer } = await import("../src/mlt-mesh.ts"), { tidyMeshes } = await import("../src/mesh-tidy.ts");
const opt = (k, d) => process.argv.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d, DIR = process.argv.slice(2).find(a => !a.startsWith("--")), LAYER = opt("layer", "buildings3d"), files = [];
(function walk(d) { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else if (/\.mlt(\.gz)?$/.test(n)) files.push(f); } })(DIR);
const sum = {}, raw = {}, put = (k, b) => { sum[k] = (sum[k] ?? 0) + zlib.gzipSync(b).length; raw[k] = (raw[k] ?? 0) + b.length; }, st = {}; let n = 0, tidyMs = 0, dec = [0, 0], g9 = 0, br = 0;
for (const f of files.sort().slice(0, +opt("limit", Infinity))) {
	let b = fs.readFileSync(f); if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b); if (!b.length) continue; const L = decodeMLT(new Uint8Array(b))[LAYER]; if (!L) continue;
	const fs_ = L.features.filter(q => q.geom.mesh), ms = fs_.map(q => ({ xy: q.geom.coords, z: q.geom.mesh.z, tris: q.geom.mesh.tris })), g = fs_.map(q => q.props.ground ?? 0), enc = (m, h, o) => encodeMltMeshLayer(LAYER, L.extent, m, h, o); n += ms.length;
	const was = enc(ms, g); put("1 いま（層だけ）", was);
	{ const t = tidyMeshes(ms, g, { merge: false, sort: false }); put("1b 重なりを無くす・棟の順は元のまま", enc(t.meshes, t.ground)); put("1c 1b ＋添字を差で", enc(t.meshes, t.ground, { deltaIndex: true })); }
	{ const t = tidyMeshes(ms, g, { merge: false, group: false }); put("2 重なりを無くして並べ替え・近い順", enc(t.meshes, t.ground)); }
	{ const t = tidyMeshes(ms, g, { merge: false }); put("2b 2 ＋似た形を続ける", enc(t.meshes, t.ground)); }
	{ const t = tidyMeshes(ms, g, { group: false }); put("3 ＋同じ平面をまとめる・近い順", enc(t.meshes, t.ground)); put("4 ＋添字を差で", enc(t.meshes, t.ground, { deltaIndex: true })); }
	const t0 = performance.now(), t = tidyMeshes(ms, g); tidyMs += performance.now() - t0; put("5 3 ＋似た形を続ける", enc(t.meshes, t.ground)); const last = enc(t.meshes, t.ground, { deltaIndex: true }); put("6 5 ＋添字を差で", last);
	put("7 5 ＋地面を 0.5 m 刻みに（端数は z へ）", (() => { const h = t.ground.map(v => Math.floor(v * 2) / 2); return enc(t.meshes.map((m, i) => { const d = Math.round((t.ground[i] - h[i]) * 100); return d ? { ...m, z: m.z.map(z => z + d) } : m; }), h); })());
	put("（参考）5 から地面を抜く", enc(t.meshes, null)); put("（参考）5 の三角形だけ", enc(t.meshes.map(m => ({ xy: new Int32Array(m.xy.length), z: new Int32Array(m.z.length), tris: m.tris })), null));
	const best = enc(t.meshes, t.ground); g9 += zlib.gzipSync(best, { level: 9 }).length; br += zlib.brotliCompressSync(best).length;
	for (const [i, x] of [was, best].entries()) { const s = performance.now(); decodeMLT(x); dec[i] += performance.now() - s; }
	for (const [k, v] of Object.entries(t.stats)) if (Array.isArray(v)) { const o = st[k] ??= [0, 0]; o[0] += v[0]; o[1] += v[1]; } else st[k] = (st[k] ?? 0) + v;
}
const base = sum["1 いま（層だけ）"]; console.log(`${n} 棟`); for (const k in sum) console.log(`${k}\t gzip ${(sum[k] / 1e6).toFixed(3)} MB（${(100 * sum[k] / base).toFixed(1)}%・1 棟 ${(sum[k] / n).toFixed(1)} B）\t解いて ${(raw[k] / 1e6).toFixed(3)} MB`);
console.log(`5 を gzip -9 ${(g9 / 1e6).toFixed(3)} MB・brotli（参考）${(br / 1e6).toFixed(3)} MB\n${JSON.stringify(st)}\n整える ${tidyMs.toFixed(0)} ms・解読 ${dec[0].toFixed(0)} → ${dec[1].toFixed(0)} ms`);
