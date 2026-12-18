// decodeMLT の多角形（coords＝平らな [x, y, …]・ends＝環の終わり＝coords の添え字（頂点の数でない））を扱う小道具（2026-12-14）
//   ・2026-12-14 の轍：ends を頂点の数と読み、環を混ぜて配列の外まで読み、座標が 0 や別の所になった（グルントの浮いた板・ワルシャワのずれた足形）
import { signedArea2 } from "../../../geopbf/src/convert/mvt.ts";
/** 環の列（各環＝平らな [x, y, …]） */
export function ringsOf(f) {
	const c = f.geom.coords, ends = f.geom.ends?.length ? f.geom.ends : [c.length], out = []; let s = 0;
	for (const e of ends) { out.push(Array.from(c.subarray ? c.subarray(s, e) : c.slice(s, e))); s = e; }
	return out;
}
/** 外環（最初の環）を [[x, y], …] で */
export function outerRing(f) { const r = ringsOf(f)[0] ?? [], out = []; for (let i = 0; i + 1 < r.length; i += 2) out.push([r[i], r[i + 1]]); return out; }
/** encodeTile の形（ポリゴンの列・各ポリゴン＝環の列）：面積が正の環で新しいポリゴンを始める（MVT と同じ向き＝外環は正・穴は負） */
export function mvtPolygons(f) {
	const polys = [];
	for (const r of ringsOf(f)) { if (r.length < 6) continue; const a = signedArea2(r); if (a > 0 || !polys.length) polys.push([r]); else polys[polys.length - 1].push(r); }
	return polys;
}
