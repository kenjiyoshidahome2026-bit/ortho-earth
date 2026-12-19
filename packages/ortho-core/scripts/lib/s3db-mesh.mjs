// OSM の Simple 3D Buildings（building:part）の 1 部位 → 壁と屋根の三角形（2026-12-11 に apps/japan-map/scripts/s3db-equaltiles.mjs で書いた物を 2026-12-13 に切り出した・全球の焼きと共用）
// 座標は棟の原点からの m（東・北・上）。p＝{ height, min_height, roof_shape, roof_height, roof_direction, roof_orientation }（m・OSM のまま小文字）
import earcut from "earcut";
import pc from "polygon-clipping";

export const area = r => { let a = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return a / 2; };
/** 面の重心（面積の重み・m）。頂点の平均は、頂点が片側に多い足形（ギザのピラミッド＝角に点が寄る OSM の way）で頂点が 20〜40 m ずれた（Kenji 2026-12-19「中心がずれている」） */
export function centroid(r) {
	let a = 0, sx = 0, sy = 0;
	for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const k = r[j][0] * r[i][1] - r[i][0] * r[j][1]; a += k; sx += (r[j][0] + r[i][0]) * k; sy += (r[j][1] + r[i][1]) * k; }
	if (Math.abs(a) < 1e-9) return [r.reduce((s, q) => s + q[0], 0) / r.length, r.reduce((s, q) => s + q[1], 0) / r.length];
	return [sx / (3 * a), sy / (3 * a)];
}
export const open = r => (r.length > 1 && r[0][0] === r.at(-1)[0] && r[0][1] === r.at(-1)[1] ? r.slice(0, -1) : r);
/** 平面 z = a·x + b·y + c の列の下側の包みで屋根を張る。poly＝[[外周], [穴]…]（m・閉じない） */
export function roofPlanes(poly, planes, push) {
	const B = 1e5, zAt = (p, x, y) => p[0] * x + p[1] * y + p[2];
	for (let i = 0; i < planes.length; i++) {
		let reg = [poly.map(r => [...r, r[0]])];
		for (let j = 0; j < planes.length && reg.length; j++) {
			if (j === i) continue;
			// plane_i ≤ plane_j ⇔ (ai−aj)x + (bi−bj)y + (ci−cj) ≤ 0 の半平面
			const a = planes[i][0] - planes[j][0], b = planes[i][1] - planes[j][1], c = planes[i][2] - planes[j][2], L = Math.hypot(a, b);
			if (L < 1e-12) { if (c > 0 || (c === 0 && j < i)) reg = []; continue; }
			const nx = a / L, ny = b / L, d = -c / L, px = nx * d, py = ny * d, tx = -ny, ty = nx;   // 境の線上の点と向き。半平面＝n·p ≤ d
			const hp = [[px + tx * B, py + ty * B], [px + tx * B - nx * B, py + ty * B - ny * B], [px - tx * B - nx * B, py - ty * B - ny * B], [px - tx * B, py - ty * B]];
			reg = pc.intersection(reg, [[...hp, hp[0]]]);
		}
		for (const pg of reg) { const flat = [], holes = []; for (const r of pg) { const o = open(r); if (flat.length) holes.push(flat.length / 2); for (const q of o) flat.push(q[0], q[1]); } const t = earcut(flat, holes); for (let k = 0; k < t.length; k += 3) push(...[t[k], t[k + 1], t[k + 2]].map(v => [flat[2 * v], flat[2 * v + 1], zAt(planes[i], flat[2 * v], flat[2 * v + 1])])); }
	}
}
/** 1 部位の三角形を tri(p,q,r) に出す。g＝MultiPolygon の 1 つ（m）・p＝属性 */
export function partMesh(rings, p, tri) {
	const top = +p.height, base = Math.max(0, +p.min_height || 0); if (!(top > base)) return;
	const outer = rings[0], shape = String(p.roof_shape || "flat").toLowerCase();
	// 向き：長い辺の向き＝u（棟の向き）。roof_orientation=across で直交
	let best = 0, ang = 0; for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length], l = Math.hypot(b[0] - a[0], b[1] - a[1]); if (l > best) { best = l; ang = Math.atan2(b[1] - a[1], b[0] - a[0]); } }
	let ux = Math.cos(ang), uy = Math.sin(ang); const pu = q => q[0] * ux + q[1] * uy, pv = q => -q[0] * uy + q[1] * ux;
	let us = outer.map(pu), vs = outer.map(pv);
	if ((Math.max(...vs) - Math.min(...vs)) > (Math.max(...us) - Math.min(...us))) { [ux, uy] = [-uy, ux]; us = outer.map(pu); vs = outer.map(pv); }   // u を長い向きに
	if (String(p.roof_orientation).toLowerCase() === "across") { [ux, uy] = [-uy, ux]; us = outer.map(pu); vs = outer.map(pv); }
	const umin = Math.min(...us), umax = Math.max(...us), vmin = Math.min(...vs), vmax = Math.max(...vs), uc = (umin + umax) / 2, vc = (vmin + vmax) / 2, L = (umax - umin) / 2, W = Math.max(0.1, (vmax - vmin) / 2);
	const kind = shape === "flat" ? "flat" : /^(skillion|lean_to)$/.test(shape) ? "skillion" : /^(gabled|round|saltbox|gambrel|crosspitched|double_saltbox)$/.test(shape) ? "gabled"
		: /hip|mansard/.test(shape) ? "hipped" : /^(pyramidal|cone)$/.test(shape) ? "pyramidal" : /^(dome|onion)$/.test(shape) ? "dome" : "flat";
	let rh = p.roof_height == null ? (kind === "flat" ? 0 : kind === "dome" ? W : kind === "pyramidal" ? W * 0.8 : Math.min(W * 0.6, 4)) : +p.roof_height || 0;
	rh = Math.max(0, Math.min(rh, top - base - 0.1)); const eave = top - rh;
	const sk = kind === "flat" || rh <= 0.05 ? "flat" : (kind === "pyramidal" || kind === "dome") && rings.length > 1 ? "flat" : kind;
	// 平面（x, y の m）。u・v で書いた式を x・y に戻す：u = ux·x + uy·y、v = −uy·x + ux·y
	const P = (au, av, c) => [au * ux - av * uy, au * uy + av * ux, c];
	let planes = null;
	if (sk === "flat") planes = [[0, 0, top]];
	else if (sk === "gabled") planes = [P(0, -rh / W, top + rh / W * vc), P(0, rh / W, top - rh / W * vc)];
	else if (sk === "hipped") { const e = Math.max(0, L - W); planes = [P(0, -rh / W, top + rh / W * vc), P(0, rh / W, top - rh / W * vc), P(-rh / W, 0, top + rh / W * (uc + e)), P(rh / W, 0, top - rh / W * (uc - e))]; }
	else if (sk === "skillion") {
		const dd = parseFloat(p.roof_direction); let dx, dy;
		if (Number.isFinite(dd)) { dx = Math.sin(dd * Math.PI / 180); dy = Math.cos(dd * Math.PI / 180); } else { dx = -uy; dy = ux; }   // 屋根が向く（下がる）向き。無ければ v の向き
		const ds = outer.map(q => q[0] * dx + q[1] * dy), dmin = Math.min(...ds), dmax = Math.max(...ds), k = rh / Math.max(0.1, dmax - dmin);
		planes = [[-k * dx, -k * dy, top + k * dmin]];
	}
	const zRoof = (x, y) => planes ? Math.max(eave, Math.min(...planes.map(q => q[0] * x + q[1] * y + q[2]))) : eave;
	// 壁：各輪の辺を平面の切り替わりで分けて、下端 base から屋根の高さまで
	for (const r of rings) for (let i = 0; i < r.length; i++) {
		const a = r[i], b = r[(i + 1) % r.length], ts = [0, 1];
		if (planes && planes.length > 1) for (let m = 0; m < planes.length; m++) for (let n = m + 1; n < planes.length; n++) {
			const f = q => (planes[m][0] - planes[n][0]) * q[0] + (planes[m][1] - planes[n][1]) * q[1] + planes[m][2] - planes[n][2], fa = f(a), fb = f(b);
			if (fa * fb < 0) ts.push(fa / (fa - fb));
		}
		ts.sort((x, y) => x - y);
		for (let k = 0; k + 1 < ts.length; k++) {
			const p0 = [a[0] + (b[0] - a[0]) * ts[k], a[1] + (b[1] - a[1]) * ts[k]], p1 = [a[0] + (b[0] - a[0]) * ts[k + 1], a[1] + (b[1] - a[1]) * ts[k + 1]];
			const z0 = planes ? zRoof(...p0) : eave, z1 = planes ? zRoof(...p1) : eave;
			tri([...p0, base], [...p1, base], [...p1, z1]); tri([...p0, base], [...p1, z1], [...p0, z0]);
		}
	}
	// 屋根
	if (planes) roofPlanes(rings, planes, tri);
	else if (sk === "pyramidal") { const [cx, cy] = centroid(outer); for (let i = 0; i < outer.length; i++) { const a = outer[i], b = outer[(i + 1) % outer.length]; tri([...a, eave], [...b, eave], [cx, cy, top]); } }
	else if (sk === "dome") {   // 外周を中心へ縮めた輪を重ねる（onion は一度ふくらむ）
		const [cx, cy] = centroid(outer), S = 6, onion = shape === "onion";
		const ring = s => { const t = s / S, sc = onion ? (t < 0.4 ? 1 + 0.25 * Math.sin(t / 0.4 * Math.PI / 2) : 1.25 * Math.cos((t - 0.4) / 0.6 * Math.PI / 2)) : Math.cos(t * Math.PI / 2), z = eave + rh * (onion ? t : Math.sin(t * Math.PI / 2)); return outer.map(q => [cx + (q[0] - cx) * sc, cy + (q[1] - cy) * sc, z]); };
		let prev = ring(0); for (let s = 1; s <= S; s++) { const cur = ring(s); for (let i = 0; i < outer.length; i++) { const j = (i + 1) % outer.length; tri(prev[i], prev[j], cur[j]); tri(prev[i], cur[j], cur[i]); } prev = cur; }
	}
	// 浮いた部位は底も
	if (base > 0.05) { const flat = [], holes = []; for (const r of rings) { if (flat.length) holes.push(flat.length / 2); for (const q of r) flat.push(q[0], q[1]); } const t = earcut(flat, holes); for (let k = 0; k < t.length; k += 3) tri(...[t[k], t[k + 2], t[k + 1]].map(v => [flat[2 * v], flat[2 * v + 1], base])); }
}

