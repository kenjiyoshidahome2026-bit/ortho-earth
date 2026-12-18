// メッシュの建物（LoD2）も、束に焼いた地面（ground の列）を押し出しの建物と同じように base に書く（2026-12-13 裁定 A）
import { register } from "node:module";
register("../../tile-formats/src/node-hook.mjs", import.meta.url);
const { encodeMltMeshLayer } = await import("../../tile-formats/src/mlt-mesh.ts");
const { decodeMLT } = await import("../../tile-formats/src/mlt.ts");
const { buildBuildings } = await import("../src/buildings.ts");
let fails = 0;
const ok = (c, m) => { console.log(`${c ? "✓" : "✗"} ${m}`); if (!c) fails++; };
const mesh = x => ({ xy: [x, 100, x + 50, 100, x, 150], z: [0, 0, 10], tris: [0, 1, 2] });
const build = (ground, groundKey) => { const L = decodeMLT(encodeMltMeshLayer("buildings3d", 4096, [mesh(100), mesh(500)], ground)).buildings3d;
	return buildBuildings({ layers: { buildings: L }, z: 14, x: 14552, y: 6451 }, [139.76, 35.68], { buildings: { layer: "buildings", defaultHeight: 10, heightKey: "height", groundKey } }); };
const a = build([0, 35.5], "ground"), p = build([12, 35.5], "ground"), none = build(null, "ground"), off = build([12, 35.5], null);
ok(p.base?.length === 6 && new Set(p.base.slice(0, 3)).size === 1 && new Set(p.base.slice(3)).size === 1, "棟の頂点は同じ地面を持つ");
ok(p.base[3] - p.base[0] === 23.5, "棟ごとの ground の差がそのまま base に出る");
ok(a.base[0] !== 0 && a.base[3] - a.base[0] === 35.5, "ground 0 m は「地面なし」の 0 と区別される");
ok(!none.base && !off.base, "ground の列が無い・groundKey が無い時は base を作らない（標高から立つ）");
if (fails) process.exit(1);
