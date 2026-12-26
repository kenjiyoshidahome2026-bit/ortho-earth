// 検定で使う小さな束（本体＋差し替え・面 1 つ）を手元に作る
import fs from "node:fs"; import path from "node:path";
import { createFaceWriter } from "../../ortho-core/scripts/lib/pm-face-writer.mjs";
import { encodeMltMeshLayer } from "../../tile-formats/src/mlt-mesh.ts";
import { cellOf } from "../../ortho-core/src/healpix.ts";
import { zxyToTileId } from "../../geopbf/src/convert/pmtiles.ts";
import { tileFrame, toTileMesh } from "../src/index.ts";

export const LAYERS = ["buildings", "buildings3d", "bridges3d"], MADE = "2026-12-01T00:00:00.000Z";
export const sq = (x, y, s) => [[[[x, y], [x + s, y], [x + s, y + s], [x, y + s]]]];
/** 形の列 → 立体の層と橋の層（1 つ）を持つタイル */
export function meshTile(order, n, meshes) { const f = tileFrame(order, n), ms = meshes.map(m => [toTileMesh(m, f), m.ground]); return Buffer.concat([encodeMltMeshLayer("buildings3d", 16384, ms.map(m => m[0]), ms.map(m => m[1])), encodeMltMeshLayer("bridges3d", 16384, [ms[0][0]], [0])]); }
export async function writeBundle(dir, order, face, tiles, extra = {}) {
	const idx = { made: MADE, lat: "authalic", ellipsoid: "WGS84", layers: LAYERS, format: "mlt", minOrder: order, maxOrder: order, extent: 4096 }, id = n => { const c = cellOf(order, n); return zxyToTileId(order, c.ix, c.iy); };
	fs.mkdirSync(dir, { recursive: true }); const w = createFaceWriter(path.join(dir, `face${face}.pmtiles`), { face, idx, name: "t", attribution: "" });
	for (const [n, b] of [...tiles].sort((p, q) => id(p[0]) - id(q[0]))) { const c = cellOf(order, n); await w.add(order, c.ix, c.iy, b); }
	const r = await w.finish(); fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ ...idx, ...extra, attribution: "元の出典", faces: [{ face, file: `face${face}.pmtiles`, tiles: r.tiles, bytes: r.bytes }], tiles: r.tiles, bytes: r.bytes }));
}
