// トンネルの坑口（入口・出口）を OSM の way から決める（2026-12-17・Kenji の決定 2026-12-15「次回の基図の焼きではトンネルの端点を OSM の way から必ず残す」）。
// OSM のトンネルは 1 本が何本もの way に分かれている（車線・橋との境・名前の変わり目など）。端と端が同じ点でつながるトンネルの way を 1 本のトンネルにまとめ、
// そのまとまりの端（他のトンネルの way とつながっていない端）を坑口とする。道と鉄道は別にまとめる（group）。
//   坑口が 2〜8 つ＝まとまり全体の坑口を各 way に持たせる（中で分かれるトンネルも 8 つまで）。
//   それ以外（輪・坑口 1 つ・地下鉄の網のように 9 つ以上）＝way ごとに自分の両端を坑口とする。
// 返り＝way と同じ並びの坑口の列（[[lon, lat], …]・2 つ以上）か null（長さ 0 などで決められない）。

const keyOf = (q, g) => `${g}|${Math.round(q[0] * 1e7)},${Math.round(q[1] * 1e7)}`;
export const TUNNEL_MAX_PORTALS = 8;

/** ways＝[{ parts: [[lon, lat], …][], group: string }] */
export function tunnelPortals(ways) {
	const parent = new Int32Array(ways.length).map((_, i) => i);
	const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
	const ends = ways.map(w => {   // way の両端（いくつかの部分＝最初の部分の始まりと最後の部分の終わり）
		const ps = w.parts.filter(p => p.length >= 2);
		if (!ps.length) return null;
		const a = ps[0][0], b = ps[ps.length - 1][ps[ps.length - 1].length - 1];
		return [a, b];
	});
	const at = new Map();   // 端の鍵 → 最初に見た way
	ends.forEach((e, i) => {
		if (!e) return;
		for (const q of e) {
			const k = keyOf(q, ways[i].group), j = at.get(k);
			if (j === undefined) at.set(k, i); else { const a = find(i), b = find(j); if (a !== b) parent[a] = b; }
		}
	});
	// まとまりごとの端の数（同じ点に来る端の数が 1＝坑口）
	const deg = new Map(), pt = new Map();
	ends.forEach((e, i) => { if (!e) return; for (const q of e) { const k = keyOf(q, ways[i].group); deg.set(k, (deg.get(k) || 0) + 1); pt.set(k, q); } });
	const portals = new Map();   // まとまり → 坑口の列
	for (const [k, d] of deg) {
		if (d !== 1) continue;
		const r = find(at.get(k));
		(portals.get(r) ?? portals.set(r, []).get(r)).push(pt.get(k));
	}
	return ends.map((e, i) => {
		if (!e) return null;
		const ps = portals.get(find(i));
		if (ps && ps.length >= 2 && ps.length <= TUNNEL_MAX_PORTALS) return ps;
		const [a, b] = e;
		return a[0] === b[0] && a[1] === b[1] ? null : [a, b];
	});
}

/** 属性 tun の文字列＝"経度,緯度,標高;…"（経緯度 1e-6 度・標高 0.5 m 刻み）。読む側は packages/ortho-core/src/tunnel.ts */
export function tunnelAttr(portals, heights) {
	return portals.map((q, i) => `${+q[0].toFixed(6)},${+q[1].toFixed(6)},${Math.round(heights[i] * 2) / 2}`).join(";");
}
