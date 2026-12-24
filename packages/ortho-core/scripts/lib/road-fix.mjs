// 道の種類の直し（road-fix-bundle.mjs の中身・2026-12-24）：直しの一覧の 1 件＝{ at: [経度, 緯度], match: { 属性: 今の値 }, set: { 属性: 直した値 }, note }。
//   at から R m 以内を通り、match に合う線だけを切り出して set の属性にする。同じ属性の線はタイルの中で 1 つの地物に束ねてあるので、束から当たった線だけを抜く（他の線は元のまま）
import { hpxTilePointLonLat } from "../../src/healpixvt.ts";

export const R = 5;   // m
/** 道の層（DecodedLayer）に直しを当てた encodeHpxVt の地物の列。1 件でも当たらない・2 本以上に当たる直しがあれば止める（元のデータが変わった印） */
export function fixRoads(L, order, npix, fixes) {
	const out = [], hits = fixes.map(() => 0), q = [0, 0];
	for (const f of L.features) {
		if (f.type !== "LineString" || !f.geom) throw new Error(`道の層に線でない地物：${f.type}`);
		const rest = [], moved = new Map(); let s = 0;
		for (const e of f.geom.ends) {
			const line = []; for (let i = s; i < e; i += 2) line.push([f.geom.coords[i], f.geom.coords[i + 1]]); s = e;
			const k = fixes.findIndex(x => Object.entries(x.match).every(([a, v]) => f.props?.[a] === v) && near(line, x.at));
			if (k < 0) rest.push(line); else { hits[k]++; moved.set(k, [...(moved.get(k) ?? []), line]); }
		}
		const id = f.id === undefined ? {} : { id: f.id };
		if (rest.length) out.push({ ...id, type: "line", parts: rest, props: f.props ?? {} });
		for (const [k, parts] of moved) out.push({ type: "line", parts, props: { ...f.props, ...fixes[k].set } });
	}
	hits.forEach((n, k) => { if (n !== 1) throw new Error(`直し ${k + 1}（${fixes[k].at}）に合う線が ${n} 本（1 本のはず）`); });
	return out;
	function near(line, [lon, lat]) {
		const kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110950;
		const P = line.map(p => { hpxTilePointLonLat(order, npix, p[0], p[1], L.extent, q); return [(q[0] - lon) * kx, (q[1] - lat) * ky]; });
		for (let i = 1; i < P.length; i++) {
			const [ax, ay] = P[i - 1], dx = P[i][0] - ax, dy = P[i][1] - ay, t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
			if (Math.hypot(ax + t * dx, ay + t * dy) <= R) return true;
		}
		return false;
	}
}
