// 鉄塔と重なる木（2026-12-28 Kenji「鉄塔と木（針葉樹）に被りがあります。鉄塔のある位置の木は外してください」）。
// 点群から木を拾う時に、鉄塔を細い針葉樹と読み違えた物が残っている。鉄塔は別の束（japan-infra の層 power）の点＝地図が描くのと同じ形・同じ向きで比べる。
import { towerExtent } from "@ortho-earth/core/towershape";
import type { MltFeature } from "@ortho-earth/tile-formats/decode";
import type { TileFrame } from "./frame.ts";
import { treeSize } from "./trees.ts";
import type { TileTree } from "./trees.ts";

export const POWER_LAYER = "power";
export interface Tower { /** 升の中心から東・北 m */ e: number; n: number; /** 高さ m */ h: number; /** 腕の向き（東から反時計回り・rad） */ az: number; /** 型 0〜3 */ t: number }
/** 層 power の点 → 鉄塔。高さの無い物は地図が立体で描かないので入れない。dx, dy＝隣のタイルのずれ（frame のタイルから数えて） */
export function readTowers(features: readonly MltFeature[], extent: number, frame: TileFrame, dx = 0, dy = 0): Tower[] {
	const out: Tower[] = [], num = (v: unknown): number => typeof v === "number" && Number.isFinite(v) ? v : 0;
	for (const f of features) {
		const p = f.props, h = num(p.h); if (f.type !== "Point" || p.kind !== "tower" || !(h > 0)) continue;
		const c = f.geom.coords; for (let i = 0; i + 1 < c.length; i += 2) { const [e, n] = frame.toLocal(c[i] / extent + dx, c[i + 1] / extent + dy); out.push({ e, n, h, az: num(p.az), t: num(p.t) }); }
	}
	return out;
}
export interface TowerHit { id: string; /** base＝足元の四角に樹冠が掛かる・arm＝腕に届く高さの木が、腕の下にある */ why: "base" | "arm"; /** 鉄塔の番号 */ tower: number; /** 幹と鉄塔の中心の間 m */ dist: number }
/** 鉄塔と重なる木。1 本につき、近い方の鉄塔 1 つ */
export function treesAtTowers(trees: readonly TileTree[], towers: readonly Tower[]): TowerHit[] {
	const out: TowerHit[] = [];
	for (const t of trees) {
		let best: TowerHit | null = null; const s = treeSize(t);
		towers.forEach((w, tower) => {
			const x = t.e - w.e, y = t.n - w.n, dist = Math.hypot(x, y), X = towerExtent(w.t), B = X.base * w.h, A = X.arm * w.h; if (dist > A * 1.5 + s.r || (best && dist >= best.dist)) return;
			const ca = Math.cos(w.az), sa = Math.sin(w.az), a = Math.abs(x * ca + y * sa), b = Math.abs(y * ca - x * sa);   // 腕の向き・線の向き
			const near = (ha: number, hb: number): boolean => Math.hypot(Math.max(0, a - ha), Math.max(0, b - hb)) < s.r;
			if (near(B, B)) best = { id: t.id, why: "base", tower, dist }; else if (s.h > X.low * w.h && near(A, B)) best = { id: t.id, why: "arm", tower, dist };
		});
		if (best) out.push(best);
	}
	return out;
}
