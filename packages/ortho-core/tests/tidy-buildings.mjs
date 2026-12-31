// 建物の束を形を変えずに小さくする（lib/tidy-buildings.mjs）：束ねる台本・束を整える台本・差分から組む台本のどれでも、棟と属性が同じまま。二重の棟は --doubles の時だけ外れる
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { execFileSync } from "node:child_process"; import { fileURLToPath } from "node:url"; import assert from "node:assert/strict"; import { register } from "node:module";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts"), { encodeMltMeshLayer } = await import("../../tile-formats/src/mlt-mesh.ts"), { encodeFlatLayer } = await import("../../tile-formats/src/mlt-tidy.ts");
import { openPm } from "../scripts/lib/pm-face-writer.mjs"; import { createPart, HEAD_BASE } from "../scripts/lib/face-part.mjs"; import { hpxPath, cellOf, nestOf, hpxLatMode, hpxEllipsoid } from "../src/healpix.ts";
const S = path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts"), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tidy-")), run = (f, ...a) => execFileSync(process.execPath, [path.join(S, f), ...a], { stdio: ["ignore", "ignore", "inherit"] });
try {
	const box = (x, y, w, h) => ({ xy: Int32Array.from([0, 0, 1, 1, 2, 2, 3, 3].flatMap(i => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]][i])), z: Int32Array.from({ length: 8 }, (_, i) => i & 1 ? h : 0), tris: Uint32Array.from([0, 1, 2, 3].flatMap(i => { const a = 2 * i, b = 2 * ((i + 1) % 4); return [a, b, b + 1, a, b + 1, a + 1]; }).concat([1, 3, 5, 1, 5, 7, 0, 4, 2, 0, 6, 4])) });
	const tile = k => { const ms = Array.from({ length: 40 }, (_, i) => box(300 * i, 200 * k, 200, 900 + i)); ms.push(box(340, 200 * k + 40, 90, 300));   // 最後の 1 棟は、2 棟目の中に隠れている
		const flat = Array.from({ length: 50 }, (_, i) => ({ rings: [[(i * 997) % 4000, i * 70, (i * 997) % 4000 + 40, i * 70, (i * 997) % 4000 + 40, i * 70 + 30, (i * 997) % 4000, i * 70 + 30]], props: { ground: i / 2, ...(i % 3 ? {} : { height: i + 0.1 }) } })); return Buffer.concat([encodeFlatLayer("buildings", 4096, flat), encodeMltMeshLayer("buildings3d", 16384, ms, ms.map((_, i) => i === 40 ? 1 : i))]); };
	const look = b => { const T = decodeMLT(new Uint8Array(b)); return { flat: T.buildings.features.map(f => `${Math.min(...f.geom.coords.filter((_, i) => !(i & 1)))} ${JSON.stringify(Object.entries(f.props).sort())}`).sort(), solid: T.buildings3d.features.map(f => `${f.props.ground} ${Math.max(...f.geom.mesh.z)} ${f.geom.mesh.tris.length}`).sort() }; };
	const n0 = nestOf(12, 1, 700, 900), ids = [0, 1, 2, 3, 4].map(i => n0 + i), raw = new Map(ids.map((n, k) => [n, tile(k)])), at = (dir, n) => { const c = cellOf(12, n), p = openPm(path.join(dir, "face1.pmtiles")), b = p.getTile(12, c.ix, c.iy); p.close(); return b; };
	const src = path.join(tmp, "tiles"), tiles = ids.map(n => hpxPath(12, n, "mlt")); for (const [i, n] of ids.entries()) { const f = path.join(src, tiles[i]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, raw.get(n)); }
	fs.writeFileSync(path.join(src, "index.json"), JSON.stringify({ lat: hpxLatMode(), ellipsoid: hpxEllipsoid(), format: "mlt", layers: ["buildings", "buildings3d"], extent: 4096, minOrder: 12, maxOrder: 12, tiles }));
	const d = k => path.join(tmp, k);
	run("pack-healpix-pmtiles.mjs", `--in=${src}`, `--out=${d("plain")}`, "--no-tidy"); for (const n of ids) assert.ok(at(d("plain"), n).equals(raw.get(n)), "--no-tidy はバイト列のまま");
	run("pack-healpix-pmtiles.mjs", `--in=${src}`, `--out=${d("packed")}`); for (const n of ids) assert.deepEqual(look(at(d("packed"), n)), look(raw.get(n)));
	run("tidy-buildings.mjs", `--in=${d("plain")}`, `--out=${d("tidy")}`, "--jobs=2"); for (const n of ids) assert.ok(at(d("tidy"), n).equals(at(d("packed"), n)), "焼いた後に整えても、束ねる時に整えても同じ");
	run("tidy-buildings.mjs", `--in=${d("plain")}`, `--out=${d("double")}`, "--jobs=2", "--doubles"); for (const n of ids) { const a = look(raw.get(n)), b = look(at(d("double"), n)); assert.deepEqual(b.flat, a.flat); assert.equal(b.solid.length, 40); assert.ok(!b.solid.some(s => s.startsWith("1 300 "))); }
	assert.deepEqual(Object.values(JSON.parse(fs.readFileSync(path.join(d("double"), "doubles-face1.json"))))[0], [["buildings3d|40", "buildings3d|1", "hidden"]]);
	const part = createPart(d("part"), { face: 1, order: 12 }); part.put(ids[2], HEAD_BASE); part.finish({ extent: 4096, layers: ["buildings", "buildings3d"] });
	run("assemble-face.mjs", `--base=${path.join(d("plain"), "face1.pmtiles")}`, "--face=1", `--parts=${d("part")}`, `--out=${d("asm")}`); for (const n of ids) assert.ok(at(d("asm"), n).equals(at(d(n === ids[2] ? "tidy" : "plain"), n)), "差分の升だけ整える");
	console.log("✓ tidy-buildings：束ねる・整える・差分から組む、のどれでも棟と属性は同じ");
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
