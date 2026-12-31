// 建物のタイル 1 枚を、形を変えずに小さく書き直す（書き方は tile-formats の mlt-tidy）。doubles＝同じ場所に二重に入っている立体の棟も外す（決めは bldgedit の doubles）。2026-12-31
import { register } from "node:module";
register("../../../tile-formats/src/node-hook.mjs", import.meta.url);
const { decodeMLT } = await import("../../../tile-formats/src/mlt.ts"), { tidyTile } = await import("../../../tile-formats/src/mlt-tidy.ts");
const MESH = "buildings3d";
let kit = null;   // bldgedit は、二重を外す時だけ読む
const kitOf = async () => kit ??= { ...await import("../../../bldgedit/src/tile.ts"), ...await import("../../../bldgedit/src/doubles.ts") };
await kitOf();

/** 二重の立体 → 残す棟（"buildings3d|番号" → 番号）。足形の棟とは比べない＝足形の高さは仮の物が多く、本物の屋根を隠してしまう */
export function doublesOf(bytes, order, npix) {
	const L = decodeMLT(bytes, new Set([MESH]))[MESH], out = new Map(); if (!L || L.features.length < 2) return out;
	const { frame, buildings } = kit.readBuildings({ [MESH]: L }, order, npix), s = buildings.map(b => kit.solidOf(b.mesh, frame)), id = i => buildings[i].id;
	const hidden = kit.hiddenMeshes(s), same = kit.pickDoubles(kit.findDoubles(s, s.map(() => false), hidden));
	for (const [i, by] of [...hidden, ...same]) if (by >= 0) out.set(id(i), { by: id(by), why: hidden.has(i) ? "hidden" : "same" });   // 面の無い棟（by < 0）は残す＝ここでは二重だけ
	return out;
}
/** → { bytes, stats, gone＝外した棟 [[番号, 残した棟, わけ], …] } */
export function tidyOne(bytes, { order, npix, doubles = false } = {}) {
	const stats = { layers: 0, dropped: 0, same: 0, points: 0 }, u8 = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), d = doubles ? doublesOf(u8, order, npix) : null;
	return { bytes: tidyTile(u8, { drop: d?.size ? new Set(d.keys()) : null, stats }), stats, gone: d ? [...d].map(([id, { by, why }]) => [id, by, why]) : [] };
}
