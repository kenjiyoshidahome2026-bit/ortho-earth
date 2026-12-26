// まばらな点（1 m² に 1〜数点）から屋根を決める：足形の中の点に、箱・片流れ・切妻・寄棟・方形を当てはめ、一番合う 1 つを選ぶ。
//   細かい面を起こすには点が足りない時の道。点が濃い時（航空レーザの元の LAS）は node/lidar.mjs が面ごとに組む。
//   どの形も z＝軒＋棟の高さ × f(x, y) なので、棟の高さを刻んで動かし、軒は残りの真ん中の値で決める（木や屋上の物に引かれない）。
import { roofPlanes, buildRoof, minRect } from "./roof.ts";
import type { RoofKind, RoofSpec } from "./roof.ts";
import type { EditMesh, Rings } from "./mesh.ts";

/** 点の並び（東・北 m・標高）。同じ長さ */
export interface RoofPoints { e: ArrayLike<number>; n: ArrayLike<number>; z: ArrayLike<number>; length: number }
export interface RoofFit { mesh: EditMesh; specs: RoofSpec[]; /** 使った屋根の点 */ points: number; /** 屋根から 0.35 m 以内の点の割合 */ inlier: number }

const CAP = 0.8, NEAR = 0.35, MIN_POINTS = 10, LOW = 2;
const median = (a: number[]): number => a.sort((x, y) => x - y)[a.length >> 1];
function inside(rings: Rings, x: number, y: number): boolean {
	let on = false; for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) on = !on; return on;
}
function edgeDistance(rings: Rings, x: number, y: number): number {
	let d = Infinity; for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [ax, ay] = r[j], bx = r[i][0] - ax, by = r[i][1] - ay, t = Math.max(0, Math.min(1, ((x - ax) * bx + (y - ay) * by) / (bx * bx + by * by || 1))); d = Math.min(d, Math.hypot(x - ax - bx * t, y - ay - by * t)); } return d;
}

/** 屋根を当てはめる。組めない時は訳を返す */
export function fitRoof(parts: readonly Rings[], p: RoofPoints): RoofFit | { why: string } {
	const roof: number[][][] = parts.map(() => []), around: number[] = [];
	for (let i = 0; i < p.length; i++) {
		const x = p.e[i], y = p.n[i], k = parts.findIndex(r => inside(r, x, y));
		if (k >= 0) { if (edgeDistance(parts[k], x, y) > 0.4) roof[k].push([x, y, p.z[i]]); }   // 縁は壁や隣の地面の点が混ざる
		else if (Math.min(...parts.map(r => edgeDistance(r, x, y))) < 8) around.push(p.z[i]);
	}
	if (around.length < 5) return { why: "まわりの地面の点が足りない" };
	const ground = around.sort((a, b) => a - b)[Math.floor(around.length * 0.1)], specs: RoofSpec[] = []; let used = 0, hits = 0, all = 0;
	for (const [k, rings] of parts.entries()) {
		const hi = roof[k].filter(q => q[2] - ground > LOW); if (hi.length < MIN_POINTS) return { why: "屋根の点が足りない" };
		if (hi.length < 0.5 * roof[k].length) return { why: "低い" };   // 壊した跡・足形のずれ
		const { angle, width } = minRect(rings[0]); let best: { spec: RoofSpec; cost: number; hit: number } | null = null;
		const tryOne = (kind: RoofKind, a: number, f: number[], rise: number): void => {
			const eave = median(hi.map((q, i) => q[2] - ground - rise * f[i])); if (eave < 1.5) return; let cost = 0, hit = 0;
			hi.forEach((q, i) => { const r = Math.abs(q[2] - ground - rise * f[i] - eave); cost += Math.min(r, CAP); if (r < NEAR) hit++; }); cost /= hi.length;
			const bar = !best ? Infinity : best.spec.kind === "flat" && kind !== "flat" ? best.cost * 0.88 : best.spec.kind !== kind && kind !== "gable" ? best.cost * 0.95 : best.cost;   // 似た合い方なら簡単な形を採る
			if (cost < bar) best = { spec: { kind, eave: Math.round(eave * 100) / 100, rise, angle: a }, cost, hit };
		};
		tryOne("flat", angle, hi.map(() => 0), 0);
		for (const kind of ["gable", "hip", "shed", "pyramid"] as const) for (const turn of kind === "shed" ? [0, 90, 180, 270] : kind === "gable" ? [0, 90] : [0]) {
			const a = angle + turn, planes = roofPlanes(rings[0], { kind, eave: 0, rise: 1, angle: a }), f = hi.map(q => Math.min(...planes.map(s => s[0] * q[0] + s[1] * q[1] + s[2])));
			for (let rise = 0.6; rise <= Math.min(8, width * (kind === "shed" ? 0.7 : 0.6)); rise += 0.2) tryOne(kind, a, f, Math.round(rise * 10) / 10);
		}
		const b = best as { spec: RoofSpec; cost: number; hit: number } | null; if (!b) return { why: "屋根の形が決まらない" };
		specs.push(b.spec); used += hi.length; hits += b.hit; all += hi.length;
	}
	const inlier = hits / all; if (inlier < 0.5) return { why: "屋根の形が決まらない" };
	const meshes = parts.map((r, i) => buildRoof([r], specs[i], ground)), mesh = meshes[0]; for (const m of meshes.slice(1)) { const o = mesh.p.length / 3; mesh.p.push(...m.p); mesh.t.push(...m.t.map(v => v + o)); }
	return { mesh, specs, points: used, inlier };
}
