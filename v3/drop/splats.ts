// Gaussian splat を、描ける並びに直す（worker の中）：中心と共分散を地球の向きで持ち、重い（濃くて大きい）順に並べる＝先頭から何個か描けば、粗い絵になる。
import type { GltfSplats } from "../src/glb.ts";
import { ecef, frameAt } from "../src/math.ts";
import type { V3 } from "../src/math.ts";
import { parseSpz, SH_C0 } from "./splat-files.ts";
import type { Raw } from "./splat-files.ts";
import { moved, mul, turned } from "./volume.ts";
import type { M4 } from "./volume.ts";

/** center＝地球の中心から測った真ん中・r＝ほとんど（98%）が入る半径・ctr＝中心からの差と色（1 個 16 byte）・cov＝共分散 6 つ・rot＝地球の向き → 元の軸（色の、見る向きでの変わり方を読む） */
export interface Splats {
	center: V3;
	r: number;
	count: number;
	ctr: Float32Array<ArrayBuffer>;
	cov: Float32Array<ArrayBuffer>;
	sh: { data: Uint32Array<ArrayBuffer>; degree: number; words: number; scale: number } | null;
	rot: number[];
	/** 地図の物が、これだけ手前に在っても隠れない（m） */ ahead?: number;
}
/** 1 つの束の上限（GPU の束ね方の既定の限り 128 MB に収まる数） */
export const MOST = 5.5e6,
	ROOM = 128 * 2 ** 20;
const YUP: M4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1],
	YDOWN: M4 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
export const transfer = (s: Splats): Transferable[] => [s.ctr.buffer, s.cov.buffer, ...(s.sh ? [s.sh.data.buffer] : [])];

/** 重い順の番号。重さ＝不透明度 × 大きさ */
function heaviest({ n, scales, colors }: Raw): Uint32Array {
	const key = new Float32Array(n),
		B = 65536,
		first = new Uint32Array(B + 1),
		order = new Uint32Array(n);
	let lo = Infinity,
		hi = -Infinity;
	for (let i = 0; i < n; i++) {
		const k = (key[i] = Math.log(
			(colors[4 * i + 3] / 255) * Math.cbrt(Math.abs(scales[3 * i] * scales[3 * i + 1] * scales[3 * i + 2])) + 1e-12,
		));
		if (k < lo) lo = k;
		if (k > hi) hi = k;
	}
	const k = hi > lo ? (B - 1) / (hi - lo) : 0,
		bin = (i: number): number => B - 1 - Math.round((key[i] - lo) * k) || 0;
	for (let i = 0; i < n; i++) first[bin(i) + 1]++;
	for (let b = 0; b < B; b++) first[b + 1] += first[b];
	for (let i = 0; i < n; i++) order[first[bin(i)]++] = i;
	return order;
}
/** m＝元の軸 → 地球の中心から測った座標。small＝力の足りない端末 */
export function build(d: Raw, m: M4, small = false): Splats {
	const order = heaviest(d),
		n = Math.min(d.n, small ? MOST / 4 : MOST),
		P = d.positions,
		mid = [0, 0, 0];
	if (!n) throw new Error("the file has no splats");
	for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) mid[k] += P[3 * order[i] + k] / n;
	if (!mid.every(Number.isFinite)) throw new Error("the file is broken");
	const center = moved(m, mid[0], mid[1], mid[2]),
		ctr = new Float32Array(4 * n),
		paint = new Uint8Array(ctr.buffer),
		cov = new Float32Array(6 * n),
		far = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const j = order[i],
			p = turned(m, P[3 * j] - mid[0], P[3 * j + 1] - mid[1], P[3 * j + 2] - mid[2]),
			[x, y, z, w] = d.rotations.subarray(4 * j, 4 * j + 4),
			s = d.scales;
		ctr.set(p, 4 * i);
		paint.set(d.colors.subarray(4 * j, 4 * j + 4), 16 * i + 12);
		far[i] = Math.hypot(...p);
		// 楕円の 3 本の軸（σ の長さ）を地球の向きに回し、共分散＝軸の外積の和
		const a = turned(m, (1 - 2 * (y * y + z * z)) * s[3 * j], 2 * (x * y + w * z) * s[3 * j], 2 * (x * z - w * y) * s[3 * j]),
			b = turned(m, 2 * (x * y - w * z) * s[3 * j + 1], (1 - 2 * (x * x + z * z)) * s[3 * j + 1], 2 * (y * z + w * x) * s[3 * j + 1]),
			c = turned(m, 2 * (x * z + w * y) * s[3 * j + 2], 2 * (y * z - w * x) * s[3 * j + 2], (1 - 2 * (x * x + y * y)) * s[3 * j + 2]);
		let o = 6 * i;
		for (let r = 0; r < 3; r++) for (let q = r; q < 3; q++) cov[o++] = a[r] * a[q] + b[r] * b[q] + c[r] * c[q];
	}
	const r = far.sort()[Math.floor((n - 1) * 0.98)] || 1,
		rot = [0, 1, 2].flatMap((k) => {
			const v = turned(m, +(k === 0), +(k === 1), +(k === 2)),
				l = Math.hypot(...v) || 1;
			return v.map((q) => q / l);
		});
	return { center, r, count: n, ctr, cov, rot, sh: pack(d, order, n, small) };
}
/** 見る向きで変わる色の係数を 8 bit に。大きすぎる時は、細かい方の次数から落とす */
function pack({ sh, n: all }: Raw, order: Uint32Array, n: number, small: boolean): Splats["sh"] {
	if (!sh) return null;
	const per = sh.length / all;
	let degree = { 9: 1, 24: 2, 45: 3 }[per] ?? 0;
	const words = (): number => Math.ceil([0, 9, 24, 45][degree] / 4);
	if (small) degree = Math.min(degree, 1);
	while (degree && n * words() * 4 > ROOM) degree--;
	if (!degree) return null;
	const w = words(),
		k = [0, 9, 24, 45][degree],
		data = new Uint32Array(n * w),
		b = new Int8Array(data.buffer);
	let top = 1e-6;
	for (let i = 0; i < n; i++) for (let q = 0; q < k; q++) top = Math.max(top, Math.abs(sh[order[i] * per + q]) || 0);
	for (let i = 0; i < n; i++) for (let q = 0; q < k; q++) b[i * w * 4 + q] = Math.round((sh[order[i] * per + q] / top) * 127);
	return { data, degree, words: w, scale: top };
}
/** ファイルの物を、その地点の地面に立てる：濃い物の、横は真ん中、高さは下から 2% の所を地面に（位置も縮尺も書いていない形式なので）。戻りの center は、高さ 0 の地面に置いた時の物 */
export function settle(d: Raw, [lon, lat]: [number, number], heading = 0, scale = 1, small = false): Splats {
	const { e, n, u } = frameAt(lon, lat),
		a = (heading * Math.PI) / 180,
		c = Math.cos(a) * scale,
		s = Math.sin(a) * scale,
		x = e.map((v, k) => v * c - n[k] * s),
		y = e.map((v, k) => v * s + n[k] * c),
		z = u.map((v) => v * scale),
		up = d.axes === "y" ? YUP : YDOWN;
	const step = Math.max(1, Math.floor(d.n / 1e5)),
		at: number[][] = [[], [], []];
	for (let i = 0; i < d.n; i += step)
		if (d.colors[4 * i + 3] > 25)
			moved(up, d.positions[3 * i], d.positions[3 * i + 1], d.positions[3 * i + 2]).forEach((v, k) => at[k].push(v));
	for (const l of at) l.sort((a, b) => a - b);
	const pick = (l: number[], q: number): number => l[Math.floor((l.length - 1) * q)] ?? 0,
		o = [pick(at[0], 0.5), pick(at[1], 0.5), pick(at[2], 0.02)],
		g = ecef(lon, lat, 0),
		put: M4 = [...x, 0, ...y, 0, ...z, 0, ...[0, 1, 2].map((k) => g[k] - x[k] * o[0] - y[k] * o[1] - z[k] * o[2]), 1];
	return build(d, mul(put, up), small);
}

const srgb = (v: number): number => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055),
	byte = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
/** glTF の KHR_gaussian_splatting（3D Tiles の中身）。古い草案の名前（_SCALE は log）と、SPZ で縮めた物も読む。決まりは V2 と同じ */
export async function fromGltf({ prim: P, read, bytes }: GltfSplats): Promise<Raw> {
	const X = "KHR_gaussian_splatting",
		ext = P.extensions[X] ?? {},
		spz = [ext.extensions, P.extensions]
			.flatMap((e) => Object.entries(e ?? {}))
			.find(([k]) => k.startsWith(X + "_compression_spz"))?.[1] as { bufferView?: number } | undefined;
	if (spz?.bufferView !== undefined) return parseSpz(bytes(spz.bufferView));
	const has = (name: string): number | undefined => P.attributes[`${X}:${name}`] ?? P.attributes["_" + name],
		get = (name: string): { n: number; k: number; a: Float64Array } | null => {
			const i = has(name);
			return i === undefined ? null : read(i);
		};
	const p = read(P.attributes.POSITION),
		s = get("SCALE"),
		r = get("ROTATION"),
		n = p.n;
	if (!s || !r || s.n < n || r.n < n) throw new Error("the splats have no size or direction");
	const scales = new Float32Array(s.a),
		rotations = new Float32Array(4 * n),
		colors = new Uint8Array(4 * n);
	if (P.attributes[X + ":SCALE"] === undefined || scales.some((v) => v < 0))
		scales.forEach((v, i) => {
			scales[i] = Math.exp(v);
		});
	const dc = get("SH_DEGREE_0_COEF_0"),
		alpha = get("OPACITY"),
		plain = P.attributes.COLOR_0 === undefined ? null : read(P.attributes.COLOR_0),
		tone = ext.colorSpace === "lin_rec709_display" ? srgb : (v: number): number => v;
	for (let i = 0; i < n; i++) {
		const q = r.a.subarray(4 * i, 4 * i + 4),
			l = Math.hypot(...q) || 1;
		for (let k = 0; k < 4; k++) rotations[4 * i + k] = q[k] / l;
		for (let k = 0; k < 3; k++)
			colors[4 * i + k] = dc ? byte(tone(SH_C0 * dc.a[3 * i + k] + 0.5)) : plain ? byte(srgb(plain.a[plain.k * i + k])) : 255;
		colors[4 * i + 3] = byte(alpha ? alpha.a[i] : plain?.k === 4 ? plain.a[4 * i + 3] : 1);
	}
	const list: Float64Array[] = [];
	for (let l = 1; l <= 3; l++) {
		const row = Array.from({ length: 2 * l + 1 }, (_, k) => get(`SH_DEGREE_${l}_COEF_${k}`));
		if (row.some((c) => !c || c.n < n)) break;
		list.push(...row.map((c) => c!.a));
	}
	const K = list.length,
		sh = K ? new Float32Array(n * K * 3) : undefined;
	if (sh)
		for (let i = 0; i < n; i++) for (let k = 0; k < K; k++) for (let c = 0; c < 3; c++) sh[(i * K + k) * 3 + c] = list[k][3 * i + c];
	return { n, axes: "y", positions: new Float32Array(p.a), scales, rotations, colors, ...(sh && { sh }) };
}
/** glTF の節の行列 → 3D Tiles の置き方（Z が上）へ */
export const upright = (m: M4): number[] => mul(YUP, m);
