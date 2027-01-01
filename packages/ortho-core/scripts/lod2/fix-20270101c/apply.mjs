// apply.mjs <ortho-earth の packages/> <20270101b の publish/> <書き先（空）>：欧州 5 か所の束 20270101b に 50 升の直し（消えた足形を戻す）を当てて 20270101c を作る
//   升ごとに sha256 を前後で照らす。元の publish/ は読むだけ
import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto"; import zlib from "node:zlib"; import { register } from "node:module"; import { pathToFileURL } from "node:url";
const [R0, B, O] = process.argv.slice(2).map(p => path.resolve(p) + "/"), R = pathToFileURL(R0).href, HERE = path.dirname(new URL(import.meta.url).pathname) + "/"; register(R + "tile-formats/src/node-hook.mjs", import.meta.url);
const { openPMTiles } = await import(R + "ortho-core/scripts/lib/pm-read.mjs"), { createFaceWriter, openPm } = await import(R + "ortho-core/scripts/lib/pm-face-writer.mjs"), { tileIdToZxy } = await import(R + "geopbf/src/convert/pmtiles.ts");
const h = x => crypto.createHash("sha256").update(x).digest("hex"), rd = f => JSON.parse(fs.readFileSync(f, "utf8")), fix = new Map(JSON.parse(zlib.brotliDecompressSync(fs.readFileSync(HERE + "patch.br"))).map(i => [i.id, i]));
if (fs.existsSync(O) && fs.readdirSync(O).length) throw new Error("書き先が空でない"); fs.mkdirSync(O + "parts", { recursive: true }); fs.mkdirSync(O + "world");
const W = rd(B + "world/index.json"), P = rd(B + "parts/index.json"), made = new Date().toISOString();
async function conv(src, dst) {
	const r = await openPMTiles(src), m = openPm(src).metadata, w = createFaceWriter(dst, { face: 0, idx: { format: "mlt", layers: m.vector_layers.map(l => l.id), extent: m.healpix.extent }, name: m.name, attribution: m.attribution }); let n = 0;
	for (const id of (await r.list()).sort((a, b) => a - b)) {
		const z = tileIdToZxy(id); let d = (await r.get(...z)).data; const f = fix.get(id);
		if (f) { if (h(d) !== f.from) throw new Error("直す前の升が違う " + id); d = Buffer.concat([d.subarray(0, f.p), Buffer.from(f.mid, "base64"), d.subarray(d.length - f.s)]); if (h(d) !== f.to) throw new Error("直した升が違う " + id); n++; }
		await w.add(...z, d);
	}
	return { ...await w.finish(), n };
}
const nm = s => s.replace("20270101b", "20270101c"), sum = (A, k) => A.reduce((s, f) => s + f[k], 0); let np = 0;
const files = []; for (const f of P.parts.files) { if (!f.file.includes("20270101b")) { files.push(f); continue; } const r = await conv(B + "parts/" + f.file, O + "parts/" + nm(f.file)); if (r.tiles !== f.tiles) throw new Error("升の数"); np += r.n; files.push({ ...f, file: nm(f.file), bytes: r.bytes }); }
const f0 = W.faces.find(f => f.face === 0), r0 = await conv(B + "world/" + f0.file, O + "world/" + nm(f0.file)); if (r0.tiles !== f0.tiles || r0.n !== fix.size || np !== fix.size) throw new Error(`直した升の数 ${r0.n} ${np}（${fix.size} のはず）`);
const faces = W.faces.map(f => f.face ? f : { ...f, file: nm(f.file), bytes: r0.bytes }), A = [...P.faces, ...files];
fs.writeFileSync(O + "world/index.json", JSON.stringify({ ...W, made, faces, bytes: sum(faces, "bytes") })); fs.writeFileSync(O + "parts/index.json", JSON.stringify({ ...P, made, parts: { ...P.parts, files }, bytes: sum(A, "bytes") }));
console.log({ made, 直した升: fix.size, 小分け: files.filter(f => f.file.includes("20270101c")).length, 面0: r0.bytes, 前: W.bytes, 後: sum(faces, "bytes") });
