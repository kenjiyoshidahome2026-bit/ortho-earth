// 道と国境・川の 1 枚（worker の中）：線を地面の網の三角形ごとに切り、網の上にぴったり載る線分の列にする。
// 太さは描く時に画素の zoom で決まる＝寄っても鋭く、タイルの段の境で太さが変わらない（色と太さは style.ts・描くのは shaders.ts の ROAD）。
import type { Feature, Found, Layer } from "./data.ts";
import { GRID, GROUND_STRIDE, TEX, tileCenter, tileZoom, windowOf } from "./ground.ts";
import { cross, dot, tilePoint, tileSide, unit } from "./math.ts";
import type { V3 } from "./math.ts";
import type { Window } from "./ground.ts";
import { ROADS } from "./style.ts";
import { cover, portals } from "./tunnel.ts";

/** 線分 1 本＝両端の位置（f32×3 が 2 つ・タイルの中心から）＋線の頭からの長さ（m）＋トンネルなら 1（地面の上）か 2＋地面からの深さ m（地中の直線）＋両端の継ぎ方（折れる角の半分の tan・ROUND＝丸い端） */
export const LINE_STRIDE = 40,
	ROUND = 9;
/** ranges＝道の種類（ROADS の番号）ごとの [始まり, 本数]・bores＝同じく、地中のトンネル */
export interface Lines {
	segments: ArrayBuffer;
	ranges: [number, number][];
	bores: [number, number][];
}

export const kindOf = (f: Feature): number =>
	ROADS.findIndex((r) => r.kinds.includes(f.props.kind) && (!r.detail || r.detail.includes(f.props.kind_detail)));

/** 線の点を間引いてよいずれ（絵の画素）。平らな所の網の目や細かすぎる折れを線分にしない＝頂点の仕事が大きく減る（東京の傾けた眺めで、GPU の 7 割がここだった） */
const SLACK = 0.1;

/** 残す点の番号（Douglas–Peucker・立体のまま測る＝地面からもずれない）。pts＝1 点 5 個 */
export function thin(pts: number[], slack: number): number[] {
	const n = pts.length / 5;
	if (n < 2) return [];
	const keep = new Uint8Array(n),
		todo = [0, n - 1];
	keep[0] = keep[n - 1] = 1;
	while (todo.length) {
		const b = todo.pop()!,
			a = todo.pop()!,
			A = a * 5,
			B = b * 5,
			x = pts[B] - pts[A],
			y = pts[B + 1] - pts[A + 1],
			z = pts[B + 2] - pts[A + 2],
			l = x * x + y * y + z * z;
		let far = slack * slack,
			at = -1;
		for (let i = a + 1; i < b; i++) {
			const p = pts[i * 5] - pts[A],
				q = pts[i * 5 + 1] - pts[A + 1],
				r = pts[i * 5 + 2] - pts[A + 2],
				t = l ? Math.min(1, Math.max(0, (p * x + q * y + r * z) / l)) : 0,
				d = (p - x * t) ** 2 + (q - y * t) ** 2 + (r - z * t) ** 2;
			if (d > far) {
				far = d;
				at = i;
			}
		}
		if (at > 0) {
			keep[at] = 1;
			todo.push(a, at, at, b);
		}
	}
	const out: number[] = [];
	for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
	return out;
}

export function buildLines(
	layers: (Found<Layer> | undefined)[],
	order: number,
	npix: number,
	dpr: number,
	vertices: ArrayBuffer,
	/** 線にする物だけを選ぶ（他は地面の絵に描き込んだ） */ keep?: (f: Feature, w: Window) => boolean,
): Lines | null {
	if (!layers.some((l) => l)) return null;
	const z = tileZoom(order, dpr),
		n = GRID + 1,
		mesh = new Float32Array(vertices),
		S = GROUND_STRIDE / 4;
	const list: { f: Feature; w: Window }[][] = ROADS.map(() => []);
	const all = layers.flatMap((l) => {
		if (!l) return [];
		const w = windowOf(order, npix, l.order, GRID);
		return l.data.features.map((f) => ({ f, w }));
	});
	for (const { f, w } of all) {
		if (f.type !== 1 || f.box[0] > w.box[2] || f.box[2] < w.box[0] || f.box[1] > w.box[3] || f.box[3] < w.box[1]) continue;
		const i = kindOf(f);
		if (i >= 0 && z >= Math.max(ROADS[i].from, +f.props.minzoom || 0) - 1.2 && z < (ROADS[i].to ?? 99) + 2.5 && (!keep || keep(f, w)))
			list[i].push({ f, w }); // 手前の画素は、タイルの目安より少し寄って見える
	}
	/** 網の上の点（x, y は 0〜GRID）。中の点 (mx, my) が入る三角形の面の上で読む */
	const on = (x: number, y: number, mx: number, my: number): [number, number, number, number] => {
		const c = Math.min(GRID - 1, Math.max(0, Math.floor(mx))),
			r = Math.min(GRID - 1, Math.max(0, Math.floor(my))),
			u = x - c,
			v = y - r,
			a = (r * n + c) * S,
			low = mx - c + my - r <= 1;
		const p = (i: number): number =>
			low
				? mesh[a + i] * (1 - u - v) + mesh[a + S + i] * u + mesh[a + n * S + i] * v
				: mesh[a + (n + 1) * S + i] * (u + v - 1) + mesh[a + n * S + i] * (1 - u) + mesh[a + S + i] * (1 - v);
		return [p(0), p(1), p(2), p(4)]; // 4 つ目＝標高
	};
	const out: number[] = [],
		ranges: [number, number][] = [],
		bores: [number, number][] = [],
		place = tilePoint(order, npix),
		cut: number[] = [],
		up = unit(tileCenter(order, npix)),
		edge = (v: number) => v < 1e-3 || v > GRID - 1e-3;
	/** 線分 a の終わりと b の始まりを、重ねずに斜めに突き合わせる（重ねると、薄い縁が二重に塗られて点々に見える）。鋭い角は丸い端のまま */
	const join = (a: number, b: number): void => {
		const d = (i: number): V3 => unit([out[i + 3] - out[i], out[i + 4] - out[i + 1], out[i + 5] - out[i + 2]]),
			p = d(a),
			q = d(b),
			c = dot(p, q);
		if (c > 0.3) out[a + 9] = out[b + 8] = dot(up, cross(p, q)) / (1 + c);
	};
	const slack = (tileSide(order) / TEX) * SLACK;
	for (const under of [false, true])
		for (const fs of list) {
			// 地面の上の線を全部、その後に地中のトンネル
			const first = out.length / 10;
			for (const { f, w } of fs) {
				const q = f.props.is_tunnel ? portals(f.props.tun) : null;
				if (under && !q) continue;
				for (const p of f.parts) {
					// pts＝続いている線の点（位置・線の頭からの長さ・タイルの縁なら 1）
					let run = 0,
						pts: number[] = [],
						deep: number[] = []; // deep＝点ごとの地面からの深さ
					const flush = (): void => {
						let last = -1;
						const keep = thin(pts, slack),
							butt = (i: number) => (pts[i * 5 + 4] ? 0 : ROUND); // タイルの縁＝隣のタイルが続きを描く
						for (let k = 1; k < keep.length; k++) {
							const i = keep[k - 1],
								j = keep[k],
								at = out.length;
							out.push(
								pts[i * 5],
								pts[i * 5 + 1],
								pts[i * 5 + 2],
								pts[j * 5],
								pts[j * 5 + 1],
								pts[j * 5 + 2],
								pts[i * 5 + 3],
								under ? 2 + Math.max(deep[i], deep[j]) : f.props.is_tunnel ? 1 : 0,
								butt(i),
								butt(j),
							);
							if (last >= 0) join(last, at);
							last = at;
						}
						pts = [];
						deep = [];
					};
					const add = (q: readonly number[], rim: boolean, d: number): void => {
						const n = pts.length;
						if (n) {
							const d = Math.hypot(q[0] - pts[n - 5], q[1] - pts[n - 4], q[2] - pts[n - 3]);
							if (d < 1e-4) return;
							run += d;
						}
						pts.push(q[0], q[1], q[2], run, +rim);
						deep.push(d);
					};
					for (let i = 2; i < p.length; i += 2) {
						const x0 = p[i - 2] * w.s + w.x,
							y0 = p[i - 1] * w.s + w.y,
							dx = p[i] * w.s + w.x - x0,
							dy = p[i + 1] * w.s + w.y - y0;
						let t0 = 0,
							t1 = 1;
						for (const [q, r] of [
							[-dx, x0],
							[dx, GRID - x0],
							[-dy, y0],
							[dy, GRID - y0],
						]) {
							if (q === 0) {
								if (r < 0) t1 = -1;
							} else if (q < 0) t0 = Math.max(t0, r / q);
							else t1 = Math.min(t1, r / q);
						}
						if (t0 >= t1) {
							flush();
							continue;
						}
						if (t0 > 0) flush();
						// 網の目（縦・横・斜め）を越える所
						cut.length = 0;
						cut.push(t0, t1);
						for (const [s, d] of [
							[x0, dx],
							[y0, dy],
							[x0 + y0, dx + dy],
						])
							if (d) {
								const a = s + d * t0,
									b = s + d * t1;
								for (let k = Math.ceil(Math.min(a, b)); k <= Math.max(a, b); k++) {
									const t = (k - s) / d;
									if (t > t0 && t < t1) cut.push(t);
								}
							}
						cut.sort((a, b) => a - b);
						for (let k = 0; k < cut.length; k++) {
							const t = cut[k],
								m = (t + cut[k ? k - 1 : 1]) / 2,
								x = x0 + dx * t,
								y = y0 + dy * t;
							if (!k && pts.length) continue;
							const at = on(x, y, x0 + dx * m, y0 + dy * m),
								rim = edge(x) || edge(y),
								d = q && cover(q, ...place(x / GRID, y / GRID), at[3]);
							if (!q || (d === null) !== under) {
								add(under ? at.slice(0, 3).map((v, i) => v - up[i] * d!) : at, rim, d ?? 0);
								continue;
							}
							flush();
						}
						if (t1 < 1) flush();
					}
					flush();
				}
			}
			(under ? bores : ranges).push([first, out.length / 10 - first]);
		}
	return out.length ? { segments: new Float32Array(out).buffer as ArrayBuffer, ranges, bores } : null;
}
