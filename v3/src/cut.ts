// 地図を切り抜く：多角形（と高さの幅）の内側だけを残すか、内側を消す。使う間だけ、画素を捨てる別の組の描き方に替える（discard は、書いてあるだけで GPU の隠面消去を止める）。
import { dot, ecef, frameAt, sub } from "./math.ts";
import type { LonLat, V3 } from "./math.ts";

export interface Cut {
	/** 輪（始めと終わりは同じでなくてよい・64 点まで）。planes を渡す時は要らない */ polygon?: LonLat[];
	/** 多角形の代わりに、面の列（16 まで）：[x, y, z, d]＝地球の中心からの座標で、x・X + y・Y + z・Z + d ≥ 0 の側だけを、どの面でも残す */
	planes?: [number, number, number, number][];
	/** 面の切り口に沿う線（width＝画面の px・color＝0〜1） */ edge?: { width: number; color: V3 };
	/** inside＝内側だけを残す（既定）・outside＝内側を消す（多角形だけ） */ keep?: "inside" | "outside";
	/** 切り抜く高さの幅（海抜 m・多角形だけ）。無ければ限りなし */ low?: number;
	high?: number;
	/** 模型は切らない（地図を抜いた所へ模型を置く時） */ models?: boolean;
	/** false＝地図は切らず、模型だけを切る */ ground?: boolean;
}
export const CUT_POINTS = 64,
	/** 一度に掛けられる数と、面の数 */ CUT_PARTS = 8,
	CUT_PLANES = 16;
const FAR = 1e9,
	R = 6371000,
	/** 点（2 つで 1 つ）と面（1 つで 1 つ）を置く所の数 */ ROOM = 128,
	PART = 20;
export const CUT_FLOATS = 4 + PART * CUT_PARTS + 4 * ROOM;

/** 多角形の真ん中を原点にした、東と北への長さ（m）で持つ */
class Part {
	readonly models: boolean;
	readonly ground: boolean;
	readonly xy: [number, number][] = [];
	/** GPU の置き場をいくつ使うか */ readonly room: number;
	private planes: [number, number, number, number][] = [];
	private edge: Cut["edge"];
	private center: V3 = [0, 0, 0];
	private axes = frameAt(0, 0);
	private low: number;
	private high: number;
	private hole: boolean;
	constructor({ polygon, planes, edge, keep = "inside", low = -FAR, high = FAR, models = true, ground = true }: Cut) {
		this.models = models;
		this.ground = ground;
		this.low = low;
		this.high = high;
		this.hole = keep === "outside";
		if (planes) {
			if (!planes.length || planes.length > CUT_PLANES)
				throw new Error(`a cut needs 1 to ${CUT_PLANES} planes, got ${planes.length}`);
			this.planes = planes.map(([x, y, z, d]) => {
				const l = Math.hypot(x, y, z) || 1;
				return [x / l, y / l, z / l, d / l];
			});
			this.edge = edge;
			this.room = planes.length;
			return;
		}
		const l = (polygon ?? []).slice(),
			a = l[0],
			z = l[l.length - 1];
		if (l.length > 1 && a[0] === z[0] && a[1] === z[1]) l.pop();
		if (l.length < 3 || l.length > CUT_POINTS) throw new Error(`a cut needs 3 to ${CUT_POINTS} points, got ${l.length}`);
		const lons = l.map((p) => p[0]),
			lats = l.map((p) => p[1]),
			at: LonLat = [(Math.min(...lons) + Math.max(...lons)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
		this.center = ecef(at[0], at[1]);
		this.axes = frameAt(at[0], at[1]);
		this.xy = l.map((p) => this.flat(ecef(p[0], p[1])).slice(0, 2) as [number, number]);
		this.room = Math.ceil(l.length / 2);
	}
	/** 地球の中心からの位置 → 東・北・海抜（m） */
	private flat(p: V3): V3 {
		const d = sub(p, this.center),
			x = dot(d, this.axes.e),
			y = dot(d, this.axes.n);
		return [x, y, dot(d, this.axes.u) + (x * x + y * y) / (2 * R)];
	}
	gone(p: V3): boolean {
		if (this.planes.length) return this.planes.some(([x, y, z, d]) => x * p[0] + y * p[1] + z * p[2] + d < 0);
		const [x, y, h] = this.flat(p),
			{ xy } = this;
		let on = false;
		for (let i = 0, j = xy.length - 1; i < xy.length; j = i++) {
			const [a, b] = xy[i],
				[c, d] = xy[j];
			if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) on = !on;
		}
		on &&= h >= this.low && h <= this.high;
		return on === this.hole;
	}
	/** out の o から部品を、first 番の置き場から点か面を書く。pixel＝1 m 先の 1 CSS px の長さ（m） */
	write(out: Float32Array, o: number, first: number, eye: V3, pixel: number): void {
		const at = 4 + PART * CUT_PARTS + 4 * first,
			{ e, n, u } = this.axes,
			who = [first, +this.ground, +this.models, +!!this.planes.length];
		if (this.planes.length) {
			const { width, color } = this.edge ?? { width: 0, color: [0, 0, 0] };
			out.set([0, 0, 0, this.planes.length, ...color, width * pixel], o);
			this.planes.forEach(([x, y, z, d], i) => out.set([x, y, z, x * eye[0] + y * eye[1] + z * eye[2] + d], at + 4 * i));
		} else {
			out.set([...sub(this.center, eye), this.xy.length, ...e, +this.hole, ...n, this.low, ...u, this.high], o);
			this.xy.forEach((p, i) => out.set(p, at + 2 * i));
		}
		out.set(who, o + 16);
	}
}
/** 切り抜き。いくつか渡せば、どれかに切り取られた所が消える */
export class CutShape {
	private parts: Part[];
	constructor(cuts: Cut | Cut[]) {
		this.parts = [cuts].flat().map((c) => new Part(c));
		if (!this.parts.length || this.parts.length > CUT_PARTS)
			throw new Error(`1 to ${CUT_PARTS} cuts at once, got ${this.parts.length}`);
		if (this.parts.reduce((n, p) => n + p.room, 0) > ROOM) throw new Error(`the cuts have too many points (${2 * ROOM} at once)`);
	}
	get models(): boolean {
		return this.parts.some((p) => p.models);
	}
	get ground(): boolean {
		return this.parts.some((p) => p.ground);
	}
	/** 始めの多角形の点（東・北 m） */
	get xy(): [number, number][] {
		return this.parts[0].xy;
	}
	/** 地図が切り取られて、見えない所か */
	gone(p: V3): boolean {
		return this.parts.some((q) => q.ground && q.gone(p));
	}
	/** GPU に渡す形。eye＝目の位置・pixel＝1 m 先の 1 CSS px の長さ（m） */
	pack(eye: V3, pixel: number): Float32Array<ArrayBuffer> {
		const out = new Float32Array(CUT_FLOATS);
		out[0] = this.parts.length;
		let first = 0;
		this.parts.forEach((p, i) => {
			p.write(out, 4 + PART * i, first, eye, pixel);
			first += p.room;
		});
		return out;
	}
}
// Part：多角形なら c＝目から見た真ん中・w＝点の数／e＝東・w＝1 なら内側を消す／n＝北・w＝下の高さ／u＝上・w＝上の高さ。面なら c.w＝面の数／e＝切り口の線の色・w＝太さ
// who＝点か面の始まり・地図を切るか・模型を切るか・面か。面の w は、目からの差で書いた d
const CUT_WGSL = /* wgsl */ `
struct Part { c: vec4f, e: vec4f, n: vec4f, u: vec4f, who: vec4f };
struct Cut { many: vec4f, part: array<Part, ${CUT_PARTS}>, at: array<vec4f, ${ROOM}> };
@group(0) @binding(6) var<uniform> CUT: Cut;
fn cut_at(i: u32) -> vec2f { let q = CUT.at[i >> 1u]; return select(q.xy, q.zw, (i & 1u) == 1u); }
fn cut(p: vec3f) -> bool {
	for (var k = 0u; k < u32(CUT.many.x); k++) {
		let t = CUT.part[k]; if (t.who[WHO] < 0.5) { continue; }
		let n = u32(t.c.w); let first = u32(t.who.x);
		if (t.who.w > 0.5) { for (var i = first; i < first + n; i++) { if (dot(CUT.at[i].xyz, p) + CUT.at[i].w < 0.0) { return true; } } continue; }
		let d = p - t.c.xyz; let x = dot(d, t.e.xyz); let y = dot(d, t.n.xyz); let h = dot(d, t.u.xyz) + (x * x + y * y) / ${2 * R}.0;
		var on = false; let o = first * 2u; var b = cut_at(o + n - 1u);
		for (var i = 0u; i < n; i++) { let a = cut_at(o + i); if ((a.y > y) != (b.y > y)) { if (x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) { on = !on; } } b = a; }
		if ((on && h >= t.n.w && h <= t.u.w) == (t.e.w > 0.5)) { return true; }
	}
	return false;
}
fn cut_edge(p: vec3f) -> vec4f {
	for (var k = 0u; k < u32(CUT.many.x); k++) {
		let t = CUT.part[k]; if (t.who[WHO] < 0.5 || t.who.w < 0.5 || t.e.w <= 0.0) { continue; }
		let first = u32(t.who.x);
		for (var i = first; i < first + u32(t.c.w); i++) { if (dot(CUT.at[i].xyz, p) + CUT.at[i].w < t.e.w * length(p)) { return vec4f(t.e.xyz, 1.0); } }
	}
	return vec4f(0.0);
}
`;
const HEAD = "@fragment fn fs(v: V) -> @location(0) vec4f {";
/** 描き方 → 切り抜く描き方（v.p＝目からの差、を持つ物だけ）。models＝模型の描き方 */
export function cutting(code: string, models = false): string {
	if (!code.includes(HEAD) || !/struct V \{[^}]*\bp: vec3f/.test(code)) throw new Error("this shader cannot be cut");
	return (
		CUT_WGSL.replaceAll("WHO", models ? "2" : "1") +
		code.replace(HEAD, "fn painted(v: V) -> vec4f {") +
		`\n${HEAD}\n\tif (cut(v.p)) { discard; }\n\tlet c = painted(v); let seam = cut_edge(v.p); return select(c, seam, seam.a > 0.0);\n}\n`
	); // 色を先に求める：絵を読む所は、画素ごとの分かれ道の後に置けない
}
