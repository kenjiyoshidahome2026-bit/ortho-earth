// 地図を切り抜く：多角形（と高さの幅）の内側だけを残すか、内側を消す。使う間だけ、画素を捨てる別の組の描き方に替える（discard は、書いてあるだけで GPU の隠面消去を止める）。
import { dot, ecef, frameAt, sub } from "./math.ts";
import type { LonLat, V3 } from "./math.ts";

export interface Cut {
	/** 輪（始めと終わりは同じでなくてよい・64 点まで） */ polygon: LonLat[];
	/** inside＝内側だけを残す（既定）・outside＝内側を消す */ keep?: "inside" | "outside";
	/** 切り抜く高さの幅（海抜 m）。無ければ限りなし */ low?: number;
	high?: number;
	/** 模型は切らない（地図を抜いた所へ模型を置く時） */ models?: boolean;
}
export const CUT_POINTS = 64;
const FAR = 1e9,
	R = 6371000;

/** 多角形の真ん中を原点にした、東と北への長さ（m）で持つ */
export class CutShape {
	readonly center: V3;
	readonly keep: "inside" | "outside";
	readonly models: boolean;
	readonly xy: [number, number][];
	private axes: ReturnType<typeof frameAt>;
	private low: number;
	private high: number;
	constructor({ polygon, keep = "inside", low = -FAR, high = FAR, models = true }: Cut) {
		const l = polygon.slice(),
			a = l[0],
			z = l[l.length - 1];
		if (l.length > 1 && a[0] === z[0] && a[1] === z[1]) l.pop();
		if (l.length < 3 || l.length > CUT_POINTS) throw new Error(`a cut needs 3 to ${CUT_POINTS} points, got ${l.length}`);
		const lons = l.map((p) => p[0]),
			lats = l.map((p) => p[1]),
			at: LonLat = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
		this.center = ecef(at[0], at[1]);
		this.axes = frameAt(at[0], at[1]);
		this.keep = keep;
		this.models = models;
		this.low = low;
		this.high = high;
		this.xy = l.map((p) => this.flat(ecef(p[0], p[1])).slice(0, 2) as [number, number]);
	}
	/** 地球の中心からの位置 → 東・北・海抜（m） */
	private flat(p: V3): V3 {
		const d = sub(p, this.center),
			x = dot(d, this.axes.e),
			y = dot(d, this.axes.n);
		return [x, y, dot(d, this.axes.u) + (x * x + y * y) / (2 * R)];
	}
	/** 切り取られて、見えない所か */
	gone(p: V3): boolean {
		const [x, y, h] = this.flat(p),
			{ xy } = this;
		let on = false;
		for (let i = 0, j = xy.length - 1; i < xy.length; j = i++) {
			const [a, b] = xy[i],
				[c, d] = xy[j];
			if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) on = !on;
		}
		on &&= h >= this.low && h <= this.high;
		return on === (this.keep === "outside");
	}
	/** GPU に渡す形。eye＝目の位置 */
	pack(eye: V3): Float32Array<ArrayBuffer> {
		const { e, n, u } = this.axes,
			out = new Float32Array(CUT_FLOATS);
		out.set([...sub(this.center, eye), this.xy.length, ...e, +(this.keep === "outside"), ...n, this.low, ...u, this.high]);
		this.xy.forEach((p, i) => out.set(p, 16 + 2 * i));
		return out;
	}
}
export const CUT_FLOATS = 16 + 2 * CUT_POINTS;
const CUT_WGSL = /* wgsl */ `
struct Cut { c: vec4f, e: vec4f, n: vec4f, u: vec4f, at: array<vec4f, ${CUT_POINTS / 2}> };   // c＝目から見た真ん中・w＝点の数／e＝東・w＝1 なら内側を消す／n＝北・w＝下の高さ／u＝上・w＝上の高さ
@group(0) @binding(6) var<uniform> CUT: Cut;
fn cut_at(i: u32) -> vec2f { let q = CUT.at[i >> 1u]; return select(q.xy, q.zw, (i & 1u) == 1u); }
fn cut(p: vec3f) -> bool {
	let d = p - CUT.c.xyz; let x = dot(d, CUT.e.xyz); let y = dot(d, CUT.n.xyz); let h = dot(d, CUT.u.xyz) + (x * x + y * y) / ${2 * R}.0;
	var on = false; let n = u32(CUT.c.w); var b = cut_at(n - 1u);
	for (var i = 0u; i < n; i++) { let a = cut_at(i); if ((a.y > y) != (b.y > y)) { if (x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) { on = !on; } } b = a; }
	return (on && h >= CUT.n.w && h <= CUT.u.w) == (CUT.e.w > 0.5);
}
`;
const HEAD = "@fragment fn fs(v: V) -> @location(0) vec4f {";
/** 描き方 → 切り抜く描き方（v.p＝目からの差、を持つ物だけ） */
export function cutting(code: string): string {
	if (!code.includes(HEAD) || !/struct V \{[^}]*\bp: vec3f/.test(code)) throw new Error("this shader cannot be cut");
	return CUT_WGSL + code.replace(HEAD, `${HEAD}\n\tif (cut(v.p)) { discard; }`);
}
