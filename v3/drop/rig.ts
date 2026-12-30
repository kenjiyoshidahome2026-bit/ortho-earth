// glTF の動き（節の移動・回転・伸び縮みと、骨組み）を、その時刻の頂点に直す、画面を使わない関数。補間の決まりは V2 の gltf-anim.ts と同じ。形そのものの混ぜ合わせ（morph）は扱わない（V2 も）。
import { MODEL_STRIDE, ONE, local, mul } from "../src/glb.ts";
import type { Gltf, GltfRead, GltfSpan, M4, Node } from "../src/glb.ts";
import { unit } from "../src/math.ts";
import type { V3 } from "../src/math.ts";

type Path = "translation" | "rotation" | "scale";
interface Channel {
	node: number;
	path: Path;
	how: "LINEAR" | "STEP" | "CUBICSPLINE";
	times: Float64Array;
	values: Float64Array;
}
export interface Clip {
	name: string;
	/** 秒 */ duration: number;
	channels: Channel[];
}
export interface Rig {
	nodes: (Node & { parent: number })[];
	clips: Clip[];
	skins: { joints: number[]; bind: M4[] }[];
	/** 動き得る頂点の区間 */ spans: (GltfSpan & { /** 頂点（節で動かした後）→ 節の中の座標 */ back: M4 })[];
	/** 節を全部たどった座標 → 頂点の座標 */ frame: M4;
	/** 動かす前の頂点（1 頂点 9 つの数・src/glb.ts の並び） */ rest: Float32Array;
}
const FLOATS = MODEL_STRIDE / 4;

/** 逆行列（一番下の段が 0 0 0 1 の物だけ）。つぶれていれば null */
export function inverse(m: M4): M4 | null {
	const [a, d, g, , b, e, h, , c, f, i, , x, y, z] = m,
		A = e * i - f * h,
		B = f * g - d * i,
		C = d * h - e * g,
		det = a * A + b * B + c * C;
	if (!(Math.abs(det) > 1e-30)) return null;
	const l = [A, B, C, c * h - b * i, a * i - c * g, b * g - a * h, b * f - c * e, c * d - a * f, a * e - b * d].map((v) => v / det);
	return [
		l[0],
		l[1],
		l[2],
		0,
		l[3],
		l[4],
		l[5],
		0,
		l[6],
		l[7],
		l[8],
		0,
		-(l[0] * x + l[3] * y + l[6] * z),
		-(l[1] * x + l[4] * y + l[7] * z),
		-(l[2] * x + l[5] * y + l[8] * z),
		1,
	];
}
/** 時刻 t の値。範囲の外は端の値 */
export function sample({ path, how, times, values }: Pick<Channel, "path" | "how" | "times" | "values">, t: number): number[] {
	const k = path === "rotation" ? 4 : 3,
		cubic = how === "CUBICSPLINE",
		per = cubic ? 3 * k : k,
		n = times.length,
		at = (i: number, part = cubic ? 1 : 0): number[] => Array.from(values.subarray(i * per + part * k, i * per + part * k + k)),
		norm = (q: number[]): number[] => {
			const l = Math.hypot(...q) || 1;
			return k === 4 ? q.map((v) => v / l) : q;
		};
	if (t <= times[0]) return norm(at(0));
	if (t >= times[n - 1]) return norm(at(n - 1));
	let lo = 0,
		hi = n - 1;
	while (hi - lo > 1) {
		const m = (lo + hi) >> 1;
		if (times[m] <= t) lo = m;
		else hi = m;
	}
	const d = times[hi] - times[lo] || 1,
		u = (t - times[lo]) / d,
		a = at(lo),
		b = at(hi);
	if (how === "STEP") return norm(a);
	if (cubic) {
		const u2 = u * u,
			u3 = u2 * u,
			out = at(lo, 2),
			into = at(hi, 0);
		return norm(
			a.map(
				(p, i) => (2 * u3 - 3 * u2 + 1) * p + (u3 - 2 * u2 + u) * d * out[i] + (3 * u2 - 2 * u3) * b[i] + (u3 - u2) * d * into[i],
			),
		);
	}
	if (k === 3) return a.map((p, i) => p + (b[i] - p) * u);
	const c = a.reduce((s, v, i) => s + v * b[i], 0),
		s = c < 0 ? -1 : 1,
		w = Math.acos(Math.min(1, Math.abs(c))),
		q = Math.sin(w),
		f = q > 1e-3 ? Math.sin((1 - u) * w) / q : 1 - u,
		g = (q > 1e-3 ? Math.sin(u * w) / q : u) * s;
	return norm(a.map((v, i) => v * f + b[i] * g));
}
/** 節ごとの行列（根からの積）。clip が無ければ、動かす前 */
export function worlds(nodes: Rig["nodes"], clip?: Clip, t = 0): M4[] {
	const moved = nodes.map((n) => ({ ...n }));
	for (const c of clip?.channels ?? []) {
		const n = moved[c.node];
		if (n.matrix) {
			n.translation = [n.matrix[12], n.matrix[13], n.matrix[14]];
			delete n.matrix;
		}
		(n as Record<Path, unknown>)[c.path] = sample(c, t);
	}
	const out: M4[] = [],
		at = (i: number, deep = 0): M4 =>
			(out[i] ??= moved[i].parent < 0 || deep > 64 ? local(moved[i]) : mul(at(moved[i].parent, deep + 1), local(moved[i])));
	moved.forEach((_, i) => at(i));
	return out;
}
/** 動きか骨組みの在る glTF から。無ければ null */
export function rigOf({ json: J }: Gltf, read: GltfRead, spans: GltfSpan[], vertices: ArrayBuffer, origin: V3): Rig | null {
	const nodes: Rig["nodes"] = (J.nodes ?? []).map((n: Node) => ({
		matrix: n.matrix,
		translation: n.translation,
		rotation: n.rotation,
		scale: n.scale,
		parent: -1,
	}));
	(J.nodes ?? []).forEach((n: Node, i: number) => {
		for (const c of n.children ?? []) {
			// 番号でない物（"__proto__" など）は読まない
			const child = Number.isInteger(c) && c >= 0 ? nodes.at(c) : undefined;
			if (child) child.parent = i;
		}
	});
	const clips = (J.animations ?? [])
		.map((a: any, i: number): Clip => {
			const channels = (a.channels ?? []).flatMap((c: any): Channel[] => {
				const s = a.samplers?.[c.sampler],
					{ node, path } = c.target ?? {};
				if (!s || !Number.isInteger(node) || !nodes[node] || !["translation", "rotation", "scale"].includes(path)) return [];
				const times = read(s.input).a,
					values = read(s.output).a,
					how = s.interpolation ?? "LINEAR";
				return times.length && values.length >= times.length * (path === "rotation" ? 4 : 3) * (how === "CUBICSPLINE" ? 3 : 1)
					? [{ node, path, how, times, values }]
					: [];
			});
			return {
				name: typeof a.name === "string" && a.name ? a.name : String(i + 1),
				duration: Math.max(0, ...channels.map((c: Channel) => c.times[c.times.length - 1])),
				channels,
			};
		})
		.filter((c: Clip) => c.channels.length && c.duration > 0);
	const skins = (J.skins ?? []).map((s: any) => {
		const b = s.inverseBindMatrices === undefined ? null : read(s.inverseBindMatrices).a;
		return {
			joints: s.joints as number[],
			bind: s.joints.map((_: number, i: number) => (b ? Array.from(b.subarray(16 * i, 16 * i + 16)) : ONE)),
		};
	});
	const driven = new Set<number>(clips.flatMap((c: Clip) => c.channels.map((q) => q.node))),
		moves = (i: number): boolean => {
			for (let k = 0; i >= 0 && k < 64; k++, i = nodes[i].parent) if (driven.has(i)) return true;
			return false;
		};
	const W = worlds(nodes),
		[x, y, z] = origin,
		frame: M4 = [1, 0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, -x, -y, -z, 1],
		used = spans.flatMap((s) => {
			if (!(skins[s.skin] ? s.joints : moves(s.node))) return [];
			const back = inverse(mul(frame, W[s.node]));
			return back ? [{ ...s, back }] : [];
		});
	return used.length ? { nodes, clips, skins, spans: used, frame, rest: new Float32Array(vertices.slice(0)) } : null;
}
/** 全体を s 倍 */
export const resize = (r: Rig, s: number): Rig => {
	const k: M4 = [s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1],
		u: M4 = k.map((v, i) => (i % 5 || i > 10 ? v : 1 / s)),
		rest = r.rest.slice();
	for (let i = 0; i < rest.length; i += FLOATS) for (let j = 0; j < 3; j++) rest[i + j] *= s;
	return { ...r, rest, frame: mul(k, r.frame), spans: r.spans.map((p) => ({ ...p, back: mul(p.back, u) })) };
};
/** 動く頂点の位置と向きを、時刻 t の物にして out に書く。clip が無ければ、動かす前（骨組みだけを当てる） */
export function bend(r: Rig, clip: Clip | undefined, t: number, out: Float32Array): void {
	const W = worlds(r.nodes, clip, t).map((m) => mul(r.frame, m)),
		{ rest } = r,
		put = (m: ArrayLike<number>, i: number): void => {
			const o = i * FLOATS,
				x = rest[o],
				y = rest[o + 1],
				z = rest[o + 2],
				u = rest[o + 3],
				v = rest[o + 4],
				w = rest[o + 5],
				[a, b, c, , d, e, f, , g, h, k] = m as number[];
			out[o] = a * x + d * y + g * z + m[12];
			out[o + 1] = b * x + e * y + h * z + m[13];
			out[o + 2] = c * x + f * y + k * z + m[14];
			if (!u && !v && !w) return;
			const side = a * (e * k - f * h) + b * (f * g - d * k) + c * (d * h - e * g) < 0 ? -1 : 1,
				n = unit([
					((e * k - f * h) * u + (h * c - k * b) * v + (b * f - c * e) * w) * side,
					((f * g - d * k) * u + (k * a - g * c) * v + (c * d - a * f) * w) * side,
					((d * h - e * g) * u + (g * b - h * a) * v + (a * e - b * d) * w) * side,
				]);
			if (Number.isFinite(n[0])) out.set(n, o + 3);
		};
	for (const s of r.spans) {
		const skin = r.skins[s.skin];
		if (!skin || !s.joints) {
			const m = mul(W[s.node], s.back);
			for (let i = 0; i < s.count; i++) put(m, s.first + i);
			continue;
		}
		const M = skin.joints.map((j, k) => mul(mul(W[j], skin.bind[k]), s.back)),
			m = new Float64Array(16),
			still = mul(W[s.node], s.back);
		for (let i = 0; i < s.count; i++) {
			m.fill(0);
			let sum = 0;
			for (let k = 0; k < 4; k++) {
				const w = s.weights![4 * i + k],
					q = M[s.joints[4 * i + k]];
				if (!(w > 0) || !q) continue;
				sum += w;
				for (let j = 0; j < 16; j++) m[j] += q[j] * w;
			}
			if (sum > 0) {
				for (let j = 0; j < 16; j++) m[j] /= sum;
				put(m, s.first + i);
			} else put(still, s.first + i);
		}
	}
}
