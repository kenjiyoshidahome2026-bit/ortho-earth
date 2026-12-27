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
export interface TowerHit { id: string; /** base＝足元の四角に樹冠が掛かる・arm＝腕に届く高さの木が、腕の下にある・tall＝鉄塔のすぐ近くの、周りに無い高さの木 */ why: "base" | "arm" | "tall"; /** 鉄塔の番号 */ tower: number; /** 幹と鉄塔の中心の間 m */ dist: number }
/** 鉄塔の点は実物から数 m ずれる＝重ならなくても、この距離（m）以内でこの高さ（m）以上なら読み違えと見る（2026-12-28 に 23 区で数えた：鉄塔のそばだけ 30〜40 m の「木」が周りの何倍もある） */
export const TALL_NEAR: readonly (readonly [number, number])[] = [[10, 20], [15, 30]];
/** 鉄塔と重なる木。1 本につき、近い方の鉄塔 1 つ */
export function treesAtTowers(trees: readonly TileTree[], towers: readonly Tower[]): TowerHit[] {
	const out: TowerHit[] = [];
	for (const t of trees) {
		let best: TowerHit | null = null; const s = treeSize(t);
		towers.forEach((w, tower) => {
			const x = t.e - w.e, y = t.n - w.n, dist = Math.hypot(x, y), X = towerExtent(w.t), B = X.base * w.h, A = X.arm * w.h; if (dist > Math.max(A * 1.5 + s.r, 15) || (best && dist >= best.dist)) return;
			const ca = Math.cos(w.az), sa = Math.sin(w.az), a = Math.abs(x * ca + y * sa), b = Math.abs(y * ca - x * sa);   // 腕の向き・線の向き
			const near = (ha: number, hb: number): boolean => Math.hypot(Math.max(0, a - ha), Math.max(0, b - hb)) < s.r;
			if (near(B, B)) best = { id: t.id, why: "base", tower, dist }; else if (s.h > X.low * w.h && near(A, B)) best = { id: t.id, why: "arm", tower, dist }; else if (TALL_NEAR.some(([d, h]) => dist <= d && t.h >= h)) best = { id: t.id, why: "tall", tower, dist };
		});
		if (best) out.push(best);
	}
	return out;
}

export interface Span { a: [number, number]; b: [number, number] }
/** 層 power の径間（電線）→ 線分。地図が立体で描く kind＝span だけ */
export function readSpans(features: readonly MltFeature[], extent: number, frame: TileFrame, dx = 0, dy = 0): Span[] {
	const out: Span[] = []; for (const f of features) {
		if (f.type !== "LineString" || f.props.kind !== "span") continue; const c = f.geom.coords; let s = 0;
		for (const e of f.geom.ends) { let was: [number, number] | null = null; for (let i = s; i + 1 < e; i += 2) { const q = frame.toLocal(c[i] / extent + dx, c[i + 1] / extent + dy); if (was) out.push({ a: was, b: q }); was = q; } s = e; }
	}
	return out;
}
/** 電線の下に並ぶ、電線を読み違えた木（高さ 25 m 以上・電線から 9 m 以内）。針葉樹より広葉樹の形の方が多い（2026-12-28 に 23 区で数えた：広葉樹 約 1,770 本・周りと同じ密度なら 45 本ほど）＝種類は問わない。戻り＝木の番号 → 電線までの m */
export function treesAtWires(trees: readonly TileTree[], spans: readonly Span[], within = 9, tall = 25): Map<string, number> {
	const out = new Map<string, number>(); for (const t of trees) {
		if (t.h < tall) continue; let d = Infinity;
		for (const { a, b } of spans) { const x = b[0] - a[0], y = b[1] - a[1], k = Math.min(1, Math.max(0, ((t.e - a[0]) * x + (t.n - a[1]) * y) / (x * x + y * y || 1))); d = Math.min(d, Math.hypot(t.e - a[0] - k * x, t.n - a[1] - k * y)); }
		if (d <= within) out.set(t.id, d);
	}
	return out;
}
