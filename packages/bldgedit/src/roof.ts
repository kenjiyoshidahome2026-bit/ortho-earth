// 足形から立体を組む：箱（LoD1）と、向きのある屋根（切妻・寄棟・片流れ・方形）。
// 屋根＝何枚かの平面の一番低い所。足形を三角形に割り、平面が入れ替わる線で切る＝足形がどんな形（L 字・穴あり）でも作れる。
import earcut from "earcut";
import { ringArea, orientMesh, weldMesh } from "./mesh.ts";
import type { EditMesh, Rings } from "./mesh.ts";

export type RoofKind = "flat" | "gable" | "hip" | "shed" | "pyramid";
export interface RoofSpec {
	kind: RoofKind;
	/** 軒の高さ（足元から m） */
	eave: number;
	/** 軒から棟（一番高い所）まで（m） */
	rise: number;
	/** 棟の向き（東から左回りの度）。省けば足形の長い方 */
	angle?: number;
}
/** z = a·e + b·n + c */
type Plane = [number, number, number];

/** 足形を囲む一番小さい長方形：angle＝長い辺の向き（度・−90〜90）・中心・長さ・幅 */
export function minRect(ring: readonly [number, number][]): { angle: number; cx: number; cy: number; length: number; width: number } {
	let best: { angle: number; cx: number; cy: number; length: number; width: number } | null = null;
	for (let i = 0; i < ring.length; i++) {
		const a = ring[i], b = ring[(i + 1) % ring.length]; if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.3) continue;
		const r = rectAt(ring, Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI);
		if (!best || r.length * r.width < best.length * best.width - 1e-6) best = r;
	}
	best ??= rectAt(ring, 0);
	if (best.width > best.length) best = { ...best, angle: best.angle + 90, length: best.width, width: best.length };
	return { ...best, angle: ((best.angle + 90) % 180 + 180) % 180 - 90 };
}
function rectAt(ring: readonly [number, number][], angle: number): { angle: number; cx: number; cy: number; length: number; width: number } {
	const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180); let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
	for (const [x, y] of ring) { const u = x * c + y * s, v = -x * s + y * c; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
	const u = (u0 + u1) / 2, v = (v0 + v1) / 2; return { angle, cx: u * c - v * s, cy: u * s + v * c, length: u1 - u0, width: v1 - v0 };
}

export function roofPlanes(outer: readonly [number, number][], s: RoofSpec): Plane[] {
	if (s.kind === "flat" || s.rise <= 0) return [[0, 0, s.eave]];
	const r = s.angle === undefined ? minRect(outer) : rectAt(outer, s.angle), a = r.angle * Math.PI / 180, ux = Math.cos(a), uy = Math.sin(a), vx = -uy, vy = ux;
	// 向き (dx, dy) へ半分の幅 h で軒まで下がる面：中心から h 離れた所が軒、そこから内へ k の勾配
	const slope = (dx: number, dy: number, h: number, k: number): Plane => [-k * dx, -k * dy, s.eave + k * (h + r.cx * dx + r.cy * dy)];
	const W = r.width / 2, L = r.length / 2, k = s.rise / W;
	if (s.kind === "shed") return [slope(vx, vy, W, s.rise / r.width)];
	const sides = [slope(vx, vy, W, k), slope(-vx, -vy, W, k)];
	if (s.kind === "gable") return sides;
	const e = s.kind === "pyramid" ? s.rise / L : k;   // 寄棟＝四方とも同じ勾配・方形＝四方が 1 点に集まる
	return [...sides, slope(ux, uy, L, e), slope(-ux, -uy, L, e)];
}

/** 凸の多角形を a·e + b·n + c ≤ 0 の側だけ残す */
function clip(poly: [number, number][], a: number, b: number, c: number): [number, number][] {
	const out: [number, number][] = [];
	for (let i = 0; i < poly.length; i++) {
		const p = poly[i], q = poly[(i + 1) % poly.length], dp = a * p[0] + b * p[1] + c, dq = a * q[0] + b * q[1] + c;
		if (dp <= 1e-9) out.push(p);
		if ((dp < -1e-9 && dq > 1e-9) || (dp > 1e-9 && dq < -1e-9)) { const t = dp / (dp - dq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
	}
	return out;
}

/** 足形（離れた塊は複数）＋屋根 → 立体（床なし・足元 z＝base） */
export function buildRoof(parts: readonly Rings[], spec: RoofSpec, ground: number, base = 0): EditMesh {
	const p: number[] = [], t: number[] = [], vert = (x: number, y: number, z: number): number => { p.push(x, y, z); return p.length / 3 - 1; };
	for (const rings of parts) {
		const planes = roofPlanes(rings[0], spec), zAt = (x: number, y: number): number => Math.min(...planes.map(q => q[0] * x + q[1] * y + q[2]));
		const flat: number[] = [], holes: number[] = [];
		rings.forEach((r, i) => { if (i) holes.push(flat.length / 2); for (const q of r) flat.push(q[0], q[1]); });
		const tri = earcut(flat, holes.length ? holes : undefined, 2);
		for (let i = 0; i < tri.length; i += 3) planes.forEach((pl, k) => {
			let poly = [0, 1, 2].map(j => [flat[2 * tri[i + j]], flat[2 * tri[i + j] + 1]] as [number, number]);
			planes.forEach((o, j) => { if (j !== k && poly.length > 2) poly = clip(poly, pl[0] - o[0], pl[1] - o[1], pl[2] - o[2]); });
			if (poly.length < 3 || Math.abs(ringArea(poly)) < 1e-4) return;
			const v = poly.map(q => vert(q[0], q[1], pl[0] * q[0] + pl[1] * q[1] + pl[2]));
			for (let j = 1; j + 1 < v.length; j++) t.push(v[0], v[j], v[j + 1]);
		});
		for (const r of rings) for (let i = 0; i < r.length; i++) {   // 壁：屋根の線が折れる所で切る
			const a = r[i], b = r[(i + 1) % r.length], cut = [0, 1];
			for (let j = 0; j < planes.length; j++) for (let k = j + 1; k < planes.length; k++) {
				const d = (q: readonly [number, number]): number => (planes[j][0] - planes[k][0]) * q[0] + (planes[j][1] - planes[k][1]) * q[1] + planes[j][2] - planes[k][2], da = d(a), db = d(b);
				if (da * db < 0) cut.push(da / (da - db));
			}
			cut.sort((x, y) => x - y);
			for (let j = 0; j + 1 < cut.length; j++) {
				if (cut[j + 1] - cut[j] < 1e-6) continue;
				const at = (s: number): [number, number] => [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s], u = at(cut[j]), w = at(cut[j + 1]);
				const v0 = vert(u[0], u[1], base), v1 = vert(w[0], w[1], base), v2 = vert(w[0], w[1], zAt(w[0], w[1])), v3 = vert(u[0], u[1], zAt(u[0], u[1]));
				t.push(v0, v1, v2, v0, v2, v3);
			}
		}
	}
	return orientMesh(weldMesh({ p, t, ground }));
}

/** 足形を高さ h まで立てた箱（LoD1）。z0＝底（min_height） */
export const buildBox = (parts: readonly Rings[], h: number, ground: number, z0 = 0): EditMesh => buildRoof(parts, { kind: "flat", eave: h, rise: 0 }, ground, z0);
