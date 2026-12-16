// トンネルの坑口（入口・出口）から線の高さを決める（2026-12-17・Kenji「3D なので、トンネルは山の上を這うのではなく、入口と出口を標高差を少なく結んでほしい」）。
// 束の roads 層のトンネルの地物（is_tunnel）は、焼きが OSM の way をつないだトンネル 1 本の坑口を属性 tun に持つ（bake-healpix-osm.mjs の tunnelPortals）：
//   tun＝"経度,緯度,標高;経度,緯度,標高[;…]"（坑口 2 つが普通・分かれたトンネルは 8 つまで・標高は m＝地面の高さ）。
// 線の点の高さ＝坑口と坑口を結ぶ直線の上の高さ（点を坑口 A→B の線分へ投影した位置で、A と B の標高の間を直線で）。
//   投影なので、タイルの縁で切れた線・束ねた線・間引いた線でも同じ点は同じ高さ＝隣のタイルと段差が出ない。
//   坑口が 3 つ以上（中で分かれる）＝その点に近い 2 つの坑口を結ぶ直線で。
import { HAB_BIAS } from "./scene.ts";

/** 坑口の列（経度・緯度・標高 m）を平らに：[lon0, lat0, h0, lon1, lat1, h1, …]。読めない値・坑口が 2 つ未満は null */
export function parseTunnelPortals(v: unknown): Float64Array | null {
	if (typeof v !== "string" || !v) return null;
	const ps = v.split(";"), out = new Float64Array(ps.length * 3);
	for (let i = 0; i < ps.length; i++) {
		const q = ps[i].split(",");
		if (q.length !== 3) return null;
		const lon = +q[0], lat = +q[1], h = +q[2];
		if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(h) || Math.abs(lat) > 90) return null;
		out[i * 3] = lon; out[i * 3 + 1] = lat; out[i * 3 + 2] = h;
	}
	return ps.length >= 2 ? out : null;
}

/** 点 (lon, lat) の高さ（m）＝近い 2 つの坑口を結ぶ直線の上の高さ。経度の差は ±180° を跨がない向きで測る */
export function tunnelHeightAt(lon: number, lat: number, portals: Float64Array): number {
	const n = portals.length / 3, k = Math.cos(lat * Math.PI / 180);
	const dx = (a: number): number => { let d = a - lon; if (d > 180) d -= 360; else if (d < -180) d += 360; return d * k; };
	let a = 0, b = 1;
	if (n > 2) {   // 近い 2 つ
		let da = Infinity, db = Infinity;
		for (let i = 0; i < n; i++) {
			const d = Math.hypot(dx(portals[i * 3]), portals[i * 3 + 1] - lat);
			if (d < da) { db = da; b = a; da = d; a = i; } else if (d < db) { db = d; b = i; }
		}
	}
	const ax = dx(portals[a * 3]), ay = portals[a * 3 + 1] - lat, bx = dx(portals[b * 3]), by = portals[b * 3 + 1] - lat;
	const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy, ha = portals[a * 3 + 2], hb = portals[b * 3 + 2];
	if (!(L2 > 0)) return Math.min(ha, hb);
	const t = Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L2));   // 点（原点）を A→B へ投影
	return ha + (hb - ha) * t;
}

/** 線分 s0..s1（端点 2 つ×線分）の焼いた高さ（m＋HAB_BIAS）を書く。P1・P2＝原点相対の経緯度 */
export function writeTunnelHab(hab: Float32Array, P1: Float32Array, P2: Float32Array, origin: readonly number[], s0: number, s1: number, portals: Float64Array): void {
	const ox = origin[0], oy = origin[1];
	for (let i = s0; i < s1; i++) {
		hab[2 * i] = tunnelHeightAt(ox + P1[2 * i], oy + P1[2 * i + 1], portals) + HAB_BIAS;
		hab[2 * i + 1] = tunnelHeightAt(ox + P2[2 * i], oy + P2[2 * i + 1], portals) + HAB_BIAS;
	}
}
