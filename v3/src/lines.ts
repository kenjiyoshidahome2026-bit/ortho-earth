// 道と国境・川の 1 枚（worker の中）：線を地面の網の三角形ごとに切り、網の上にぴったり載る線分の列にする。
// 太さは描く時に画素の zoom で決まる＝寄っても鋭く、タイルの段の境で太さが変わらない（色と太さは style.ts・描くのは shaders.ts の ROAD）。
import type { Feature, Found, Layer } from "./data.ts";
import { GRID, GROUND_STRIDE, tileCenter, tileZoom, windowOf } from "./ground.ts";
import { cross, dot, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import type { Window } from "./ground.ts";
import { ROADS } from "./style.ts";

/** 線分 1 本＝両端の位置（f32×3 が 2 つ・タイルの中心から）＋線の頭からの長さ（m）＋トンネルなら 1＋両端の継ぎ方（折れる角の半分の tan・ROUND＝丸い端） */
export const LINE_STRIDE = 40, ROUND = 9;
/** ranges＝道の種類（ROADS の番号）ごとの [始まり, 本数] */
export interface Lines { segments: ArrayBuffer; ranges: [number, number][] }

const kindOf = (f: Feature): number => ROADS.findIndex(r => r.kinds.includes(f.props.kind) && (!r.detail || r.detail.includes(f.props.kind_detail)));

export function buildLines(layers: (Found<Layer> | undefined)[], order: number, npix: number, dpr: number, vertices: ArrayBuffer): Lines | null {
	if (!layers.some(l => l)) return null;
	const z = tileZoom(order, dpr), n = GRID + 1, mesh = new Float32Array(vertices), S = GROUND_STRIDE / 4;
	const list: { f: Feature; w: Window }[][] = ROADS.map(() => []);
	const all = layers.flatMap(l => { if (!l) return []; const w = windowOf(order, npix, l.order, GRID); return l.data.features.map(f => ({ f, w })); });
	for (const { f, w } of all) {
		if (f.type !== 1 || f.box[0] > w.box[2] || f.box[2] < w.box[0] || f.box[1] > w.box[3] || f.box[3] < w.box[1]) continue;
		const i = kindOf(f); if (i >= 0 && z >= Math.max(ROADS[i].from, +f.props.minzoom || 0) - 1.2 && z < (ROADS[i].to ?? 99) + 2.5) list[i].push({ f, w });   // 手前の画素は、タイルの目安より少し寄って見える
	}
	/** 網の上の点（x, y は 0〜GRID）。中の点 (mx, my) が入る三角形の面の上で読む */
	const on = (x: number, y: number, mx: number, my: number): [number, number, number] => {
		const c = Math.min(GRID - 1, Math.max(0, Math.floor(mx))), r = Math.min(GRID - 1, Math.max(0, Math.floor(my))), u = x - c, v = y - r, a = (r * n + c) * S, low = mx - c + my - r <= 1;
		const p = (i: number): number => low ? mesh[a + i] * (1 - u - v) + mesh[a + S + i] * u + mesh[a + n * S + i] * v : mesh[a + (n + 1) * S + i] * (u + v - 1) + mesh[a + n * S + i] * (1 - u) + mesh[a + S + i] * (1 - v);
		return [p(0), p(1), p(2)];
	};
	const out: number[] = [], ranges: [number, number][] = [], cut: number[] = [], up = unit(tileCenter(order, npix)), edge = (v: number) => v < 1e-3 || v > GRID - 1e-3;
	/** 線分 a の終わりと b の始まりを、重ねずに斜めに突き合わせる（重ねると、薄い縁が二重に塗られて点々に見える）。鋭い角は丸い端のまま */
	const join = (a: number, b: number): void => {
		const d = (i: number): V3 => unit([out[i + 3] - out[i], out[i + 4] - out[i + 1], out[i + 5] - out[i + 2]]), p = d(a), q = d(b), c = dot(p, q);
		if (c > 0.3) out[a + 9] = out[b + 8] = dot(up, cross(p, q)) / (1 + c);
	};
	for (const fs of list) {
		const first = out.length / 10;
		for (const { f, w } of fs) for (const p of f.parts) {
			let run = 0, last = -1;   // last＝すぐ前から続く線分
			for (let i = 2; i < p.length; i += 2) {
				const x0 = p[i - 2] * w.s + w.x, y0 = p[i - 1] * w.s + w.y, dx = p[i] * w.s + w.x - x0, dy = p[i + 1] * w.s + w.y - y0;
				let t0 = 0, t1 = 1;
				for (const [q, r] of [[-dx, x0], [dx, GRID - x0], [-dy, y0], [dy, GRID - y0]]) { if (q === 0) { if (r < 0) t1 = -1; } else if (q < 0) t0 = Math.max(t0, r / q); else t1 = Math.min(t1, r / q); }
				if (t0 >= t1) { last = -1; continue; }
				if (t0 > 0) last = -1;
				// 網の目（縦・横・斜め）を越える所
				cut.length = 0; cut.push(t0, t1);
				for (const [s, d] of [[x0, dx], [y0, dy], [x0 + y0, dx + dy]]) if (d) { const a = s + d * t0, b = s + d * t1; for (let k = Math.ceil(Math.min(a, b)); k <= Math.max(a, b); k++) { const t = (k - s) / d; if (t > t0 && t < t1) cut.push(t); } }
				cut.sort((a, b) => a - b);
				for (let k = 1; k < cut.length; k++) {
					const a = cut[k - 1], b = cut[k]; if (b - a < 1e-7) continue;
					const m = (a + b) / 2, mx = x0 + dx * m, my = y0 + dy * m, A = on(x0 + dx * a, y0 + dy * a, mx, my), B = on(x0 + dx * b, y0 + dy * b, mx, my);
					const at = out.length, butt = (t: number) => edge(x0 + dx * t) || edge(y0 + dy * t) ? 0 : ROUND;   // タイルの縁＝隣のタイルが続きを描く
					out.push(...A, ...B, run, f.props.is_tunnel ? 1 : 0, butt(a), butt(b)); if (last >= 0) join(last, at); last = at; run += Math.hypot(B[0] - A[0], B[1] - A[1], B[2] - A[2]);
				}
				if (t1 < 1) last = -1;
			}
		}
		ranges.push([first, out.length / 10 - first]);
	}
	return out.length ? { segments: new Float32Array(out).buffer as ArrayBuffer, ranges } : null;
}
