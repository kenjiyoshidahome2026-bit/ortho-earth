// 直し・統合の区画（Norder 3＝12 面 × 64＝768 区画・2026-12-14 裁定「修正・統合は 12×64 単位」）の指定。
//   --areas=200,201,210-215   区画の番号（NESTED・0〜767・範囲も可）
//   --at=139.70,35.69;…       その経緯度を含む区画（番号を調べなくてよい）
//   両方あれば合わせる。どちらも無ければ null＝面の全部。配る束は面ごとのまま＝書くのは区画の中の升だけ・隣（8 近傍）は読むだけ
import { lonLatToNest, cellOf, nestOf } from "../../src/healpix.ts";

export const AREA_ORDER = 3, AREAS_PER_FACE = 4 ** AREA_ORDER;
/** 升（段 order の番号 n）の区画 */
export const areaOf = (order, n) => Math.floor(n / 4 ** (order - AREA_ORDER));

/** 番号の集まりから、道具が使う口を作る */
export function areaSet(list, face) {
	const set = new Set(list);
	for (const a of set) if (!Number.isInteger(a) || a < 0 || a >= 12 * AREAS_PER_FACE) throw new Error(`区画の番号は 0〜767：${a}`);
	const off = [...set].filter(a => Math.floor(a / AREAS_PER_FACE) !== face);
	if (off.length) throw new Error(`面 ${face} に無い区画：${off.map(a => `${a}（面 ${Math.floor(a / AREAS_PER_FACE)}）`).join("・")}`);
	if (!set.size) throw new Error("区画が 1 つも無い");
	const has = (order, n) => set.has(areaOf(order, n));
	/** その升か 8 つの隣（同じ面の中）のどれかが区画の中＝区画の中の答えに効く升 */
	const near = (order, n) => {
		if (has(order, n)) return true;
		const c = cellOf(order, n), s = 2 ** order;
		for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const x = c.ix + dx, y = c.iy + dy; if (x >= 0 && y >= 0 && x < s && y < s && has(order, nestOf(order, c.face, x, y))) return true; }
		return false;
	};
	return { list: [...set].sort((a, b) => a - b), has, near };
}

/** コマンドの引数（--areas=・--at=）から。どちらも無ければ null */
export function parseAreas(areas, at, face) {
	if (areas === undefined && at === undefined) return null;
	const out = [];
	for (const s of (areas ?? "").split(",").filter(Boolean)) {
		const m = /^(\d+)(?:-(\d+))?$/.exec(s.trim()); if (!m) throw new Error(`--areas= が読めない：${s}`);
		const lo = +m[1], hi = +(m[2] ?? m[1]); if (hi < lo || hi >= 12 * AREAS_PER_FACE) throw new Error(`--areas= の範囲がおかしい：${s}`);
		for (let a = lo; a <= hi; a++) out.push(a);
	}
	for (const s of (at ?? "").split(";").filter(Boolean)) {
		const p = s.split(",").map(v => v.trim() === "" ? NaN : +v); if (p.length !== 2 || !p.every(Number.isFinite) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) throw new Error(`--at= は 経度,緯度：${s}`);
		out.push(lonLatToNest(p[0], p[1], AREA_ORDER));
	}
	return areaSet(out, face);
}
