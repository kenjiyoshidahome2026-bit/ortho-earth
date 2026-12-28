// convert/overview.ts ── 引いた時の絵のもと：地物の広さを EqualTiles の升ごとに集計した 1 枚の GeoPBF。
//
// タイルごとの GeoPBF は、寄った所で読む物。引いた時に全部を読まずに「どこに多いか」を見せるため、升の面積のうち地物が覆う割合だけを持つ。
// 中身も GeoPBF：割合の段（2^(-j/2)）と、色分けの属性の値ごとに、升の中心の MultiPoint が 1 つ。属性＝share（0〜1）と、その属性。
import { GeoPBFBase } from "../pbf-base.ts";
import { hpxNest, hpxToFace } from "./hpx.ts";
import type { Geometry } from "./types.ts";

const D2R = Math.PI / 180, STEP = 0.25, STEPS = 16, POINT = 1 / 16;
/** 升の数の上限（これを超える分は、升を粗くする）と、色分けの値の数の上限 */
const MAX_CELLS = 300000, MAX_VALUES = 64;
type Ring = [number, number][];

/** 番号 → 面の中の升の位置 */
const xyOf = (n: number): [number, number] => { let x = 0, y = 0; for (let k = 1; n > 0; k *= 2, n = Math.floor(n / 4)) { x += (n & 1) * k; y += (n >> 1 & 1) * k; } return [x, y]; };
const idOf = (x: number, y: number): number => { let v = 0; for (let k = 1; x > 0 || y > 0; k *= 4, x = Math.floor(x / 2), y = Math.floor(y / 2)) v += ((x & 1) + (y & 1) * 2) * k; return v; };
/** 升の中心の経緯度（測地緯度） */
export function hpxCenter(order: number, npix: number): [number, number] {
	const per = 4 ** order, face = Math.floor(npix / per), n = 2 ** order, [ix, iy] = xyOf(npix % per), x = (ix + 0.5) / n, y = (iy + 0.5) / n, eq = face >= 4 && face < 8;
	const jr = (face < 4 ? 2 : eq ? 3 : 4) - x - y, nr = eq ? 1 : jr < 1 ? jr : jr > 3 ? 4 - jr : 1, z = nr === 1 ? (2 - jr) * 2 / 3 : jr < 1 ? 1 - nr * nr / 3 : nr * nr / 3 - 1;
	let lon = 45 * (((face & 3) * 2 + (eq ? 0 : 1)) * nr + x - y) / nr; if (lon > 180) lon -= 360;
	// 等積緯度 → 測地緯度：升を引き直して合わせる（反復 5 回で 1 mm 未満）
	const want = Math.asin(z), of = (la: number): number => { const s = -0.0022392098386785 * Math.sin(2 * la) + 0.0000021308606512693746 * Math.sin(4 * la); return s; };
	let la = want; for (let i = 0; i < 5; i++) la = want - of(la);
	return [lon, la / D2R];
}

export interface OverviewResult { pbf: GeoPBFBase; /** 升の段 */ order: number; cells: number }
export class Overview {
	private order: number; private by: string | undefined;
	/** 値 → 段 → 升 → 覆う割合の和 */
	private values = new Map<string, { value: unknown; at: Map<number, Map<number, number>> }>();
	/** order＝一番細かい升の段・by＝値ごとに分けて集計する属性 */
	constructor(order: number, by?: string) { this.order = order; this.by = by; }
	add(pbf: GeoPBFBase): void { for (let i = 0; i < pbf.length; i++) { const f = pbf.getFeature(i); this.walk(f.geometry, this.of(this.by === undefined ? undefined : f.properties?.[this.by])); } }

	private of(value: unknown): Map<number, Map<number, number>> {
		const k = JSON.stringify(value) ?? ""; let v = this.values.get(k);
		if (!v) { if (this.values.size >= MAX_VALUES) throw new Error(`overview: "${this.by}" has more than ${MAX_VALUES} values`); this.values.set(k, v = { value, at: new Map() }); }
		return v.at;
	}
	private walk(g: Geometry | null, at: Map<number, Map<number, number>>): void {
		if (!g) return; const put = (order: number, cell: number, share: number): void => { let m = at.get(order); if (!m) at.set(order, m = new Map()); m.set(cell, (m.get(cell) ?? 0) + share); };
		const spot = (p: number[]): void => put(this.order, hpxNest(p[0], p[1], this.order), POINT);
		const line = (l: number[][]): void => {   // 升の 1/4 ごとに点を置いたのと同じ
			const d = 58.6 / 2 ** this.order / 4; l.forEach((p, i) => { const a = l[i - 1]; if (!a) { spot(p); return; } const n = Math.min(4096, Math.ceil(Math.hypot((p[0] - a[0]) * Math.cos(p[1] * D2R), p[1] - a[1]) / d)); for (let k = 1; k <= n; k++) spot([a[0] + (p[0] - a[0]) * k / n, a[1] + (p[1] - a[1]) * k / n]); });
		};
		switch (g.type) {
			case "GeometryCollection": g.geometries.forEach(q => this.walk(q, at)); break;
			case "Point": if (g.coordinates.length) spot(g.coordinates as number[]); break;
			case "MultiPoint": (g.coordinates as number[][]).forEach(spot); break;
			case "LineString": line(g.coordinates as number[][]); break;
			case "MultiLineString": (g.coordinates as number[][][]).forEach(line); break;
			case "Polygon": this.area(g.coordinates as Ring[], put); break;
			case "MultiPolygon": (g.coordinates as Ring[][]).forEach(p => this.area(p, put)); break;
		}
	}
	/** 面 1 つ：升より小さければ、面積を重心の升へ。大きければ、升の中を細かく見て覆う割合を数える */
	private area(rings: Ring[], put: (order: number, cell: number, share: number) => void): void {
		if (!rings?.[0]?.length) return;
		const long = rings.map(r => r.flatMap((p, i): Ring => { const q = r[(i + 1) % r.length], n = Math.ceil(Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1])) / STEP); return n < 2 ? [p] : Array.from({ length: n }, (_, k) => [p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n]); }));
		const faces = new Set(long[0].map(p => hpxNest(p[0], p[1], 0)));
		for (const face of faces) {
			let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
			const xy = long.map(r => r.map(p => { const q = hpxToFace(face, p[0], p[1]); x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); return q; }));
			const n = 2 ** this.order, per = 4 ** this.order;
			if (faces.size === 1 && Math.max(x1 - x0, y1 - y0) * n <= 1) {   // 面の座標は等面積＝靴ひも公式がそのまま広さ
				let sum = 0, cx = 0, cy = 0;
				xy.forEach((r, k) => { let s = 0; r.forEach((p, i) => { const q = r[(i + 1) % r.length]; s += (p[0] - x0) * (q[1] - y0) - (q[0] - x0) * (p[1] - y0); }); sum += k ? -Math.abs(s) / 2 : Math.abs(s) / 2; });
				for (const p of xy[0]) { cx += p[0]; cy += p[1]; } const c = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v / xy[0].length * n)));
				if (sum > 0) put(this.order, face * per + idOf(c(cx), c(cy)), sum * n * n); return;
			}
			// 大きすぎる面は、粗い段の升で数える（1 辺 512 升まで）
			const wide = Math.max(x1 - x0, y1 - y0) * n, order = Math.max(0, this.order - Math.max(0, Math.ceil(Math.log2(wide / 512)))), m = 2 ** order, S = wide < 16 ? 4 : 2, M = m * S, found = new Map<number, number>();
			for (let row = Math.max(0, Math.floor(y0 * M)); row < Math.min(M, Math.ceil(y1 * M)); row++) {
				const y = (row + 0.5) / M, cuts: number[] = [];
				for (const r of xy) for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; if (p[1] > y !== q[1] > y) cuts.push(p[0] + (y - p[1]) / (q[1] - p[1]) * (q[0] - p[0])); }
				cuts.sort((a, b) => a - b);
				for (let k = 0; k + 1 < cuts.length; k += 2) for (let col = Math.max(0, Math.ceil(cuts[k] * M - 0.5)); col < M && (col + 0.5) / M < cuts[k + 1]; col++) { const id = Math.floor(row / S) * m + Math.floor(col / S); found.set(id, (found.get(id) ?? 0) + 1 / S / S); }
			}
			for (const [id, share] of found) put(order, face * 4 ** order + idOf(id % m, Math.floor(id / m)), share);
		}
	}
	/** 集計を 1 枚の GeoPBF に。何も無ければ null */
	async build(name = "overview"): Promise<OverviewResult | null> {
		const all = [...this.values.values()], count = (q: number): number => all.reduce((s, v) => { for (const [o, m] of v.at) s += o <= q ? m.size * 4 ** (q - o) : m.size / 4 ** Math.min(1, o - q); return s; }, 0);
		let q = this.order; while (q > 0 && count(q) > MAX_CELLS) q--;
		const features: { type: "Feature"; properties: Record<string, unknown>; geometry: { type: "MultiPoint"; coordinates: number[][] } }[] = []; let cells = 0;
		for (const { value, at } of all) {
			const sum = new Map<number, number>(), add = (c: number, s: number) => sum.set(c, (sum.get(c) ?? 0) + s);
			for (const [o, m] of at) for (const [c, s] of m) if (o >= q) add(Math.floor(c / 4 ** (o - q)), s / 4 ** (o - q)); else for (let i = 0, k = 4 ** (q - o); i < k; i++) add(c * k + i, s);
			const levels = new Map<number, number[]>();
			for (const c of [...sum.keys()].sort((a, b) => a - b)) { const j = Math.min(STEPS, Math.max(0, Math.round(-2 * Math.log2(Math.min(1, sum.get(c)!))))); let l = levels.get(j); if (!l) levels.set(j, l = []); l.push(c); cells++; }
			for (const [j, l] of [...levels].sort((a, b) => a[0] - b[0])) features.push({ type: "Feature", properties: { share: +(2 ** (-j / 2)).toFixed(4), ...this.by !== undefined && value !== undefined ? { [this.by]: value } : {} }, geometry: { type: "MultiPoint", coordinates: l.map(c => hpxCenter(q, c)) } });
		}
		if (!cells) return null;
		// 小数 5 桁（約 1 m）で足りる（升は細かくても 100 m ある）
		return { pbf: await new GeoPBFBase({ name, precision: q > 14 ? 6 : 5, worker: false }).set({ type: "FeatureCollection", features } as never), order: q, cells };
	}
}
