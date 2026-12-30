// 3D Tiles の色分け（worker の中）。Cesium の 3D Tiles Styling（色と出し消しの式・conditions・defines）を読み、地物の属性から色を決める。もう 1 つは、属性を 1 つ選ぶだけの色分け。
// 読める式は V2（packages/globe の tiles3d-cesium-style.ts）と同じ：正規表現・vec・知らない関数は断る。
import { Color } from "@maplibre/maplibre-gl-style-spec";
import type { Props } from "./traits.ts";

/** [赤, 緑, 青]（0..255）・null＝元の色・false＝出さない */
export type Paint = [number, number, number] | null | false;
export type Tint = (p: Props) => Paint;
/** 属性の値の広がり（読んだ分だけ） */
export interface Range {
	lo: number;
	hi: number;
	/** 数でない値も在る */ words: boolean;
}
type Get = (p: Props) => any;
type Rgba = [number, number, number, number];

type Token = { t: "num"; v: number } | { t: "str" | "var" | "id" | "op"; v: string };
const OPS = ["===", "!==", "==", "!=", "<=", ">=", "&&", "||", "<", ">", "+", "-", "*", "/", "%", "!", "?", ":", "(", ")", ",", "."],
	LEVEL: Record<string, number> = {
		"||": 1,
		"&&": 2,
		"==": 3,
		"!=": 3,
		"===": 3,
		"!==": 3,
		"<": 4,
		"<=": 4,
		">": 4,
		">=": 4,
		"+": 5,
		"-": 5,
		"*": 6,
		"/": 6,
		"%": 6,
	};
function words(src: string): Token[] {
	const out: Token[] = [];
	let i = 0;
	while (i < src.length) {
		const rest = src.slice(i);
		let m: RegExpExecArray | null;
		if ((m = /^\s+/.exec(rest))) i += m[0].length;
		else if ((m = /^\$\{\s*([^}]*?)\s*\}/.exec(rest))) {
			const f = /^feature(?:\.(.+)|\[\s*(['"])(.*)\2\s*\])$/.exec(m[1]);
			out.push({ t: "var", v: f ? (f[1] ?? f[3]) : m[1] });
			i += m[0].length;
		} else if ((m = /^'((?:\\[^]|[^'\\])*)'|^"((?:\\[^]|[^"\\])*)"/.exec(rest))) {
			out.push({ t: "str", v: (m[1] ?? m[2]).replace(/\\([^])/g, "$1") });
			i += m[0].length;
		} else if ((m = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/i.exec(rest))) {
			out.push({ t: "num", v: Number(m[0]) });
			i += m[0].length;
		} else if ((m = /^[a-z_]\w*/i.exec(rest))) {
			out.push({ t: "id", v: m[0] });
			i += m[0].length;
		} else {
			const o = OPS.find((o) => rest.startsWith(o));
			if (!o) throw new Error(`style: ${rest[0]} is not supported`);
			out.push({ t: "op", v: o });
			i += o.length;
		}
	}
	return out;
}
const css = (v: unknown): Rgba | null => {
	if (Array.isArray(v)) return v as Rgba;
	const c = typeof v === "string" ? Color.parse(v) : undefined;
	if (!c) return null;
	const { r, g, b, a } = c;
	return a ? [r / a, g / a, b / a, a] : [0, 0, 0, 0];
};
const hue = (h: number, s: number, l: number, a: number): Rgba => {
	const f = (n: number): number => {
		const k = (n + h * 12) % 12;
		return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
	};
	return [f(0), f(8), f(4), a];
};
const MATH = new Set([
	"abs",
	"sqrt",
	"cos",
	"sin",
	"tan",
	"acos",
	"asin",
	"atan",
	"sign",
	"ceil",
	"floor",
	"round",
	"exp",
	"log",
	"log2",
	"pow",
	"atan2",
	"min",
	"max",
]);
const CALLS: Record<string, (p: Props, ...a: any[]) => unknown> = {
	color: (_, c = "#fff", a?: number) => {
		const v = css(c);
		return v && [v[0], v[1], v[2], a ?? v[3]];
	},
	rgb: (_, r, g, b) => [r / 255, g / 255, b / 255, 1],
	rgba: (_, r, g, b, a) => [r / 255, g / 255, b / 255, a],
	hsl: (_, h, s, l) => hue(h, s, l, 1),
	hsla: (_, h, s, l, a) => hue(h, s, l, a),
	Boolean: (_, v) => !!v,
	Number: (_, v) => Number(v),
	String: (_, v) => String(v),
	isNaN: (_, v) => Number.isNaN(Number(v)),
	isFinite: (_, v) => Number.isFinite(Number(v)),
	clamp: (_, v, a, b) => Math.max(a, Math.min(b, v)),
	mix: (_, a, b, t) => a + (b - a) * t,
	fract: (_, v) => v - Math.floor(v),
	radians: (_, v) => (v * Math.PI) / 180,
	degrees: (_, v) => (v * 180) / Math.PI,
	exp2: (_, v) => 2 ** v,
	getExactClassName: (p) => p.__class,
	isExactClass: (p, c) => p.__class === c,
	isClass: (p, c) => Array.isArray(p.__classes) && p.__classes.includes(c),
};
const TWO: Record<string, (a: any, b: any) => unknown> = {
	"===": (a, b) => a === b,
	"!==": (a, b) => a !== b,
	"==": (a, b) => a == b,
	"!=": (a, b) => a != b,
	"<": (a, b) => a < b,
	"<=": (a, b) => a <= b,
	">": (a, b) => a > b,
	">=": (a, b) => a >= b,
	"+": (a, b) => a + b,
	"-": (a, b) => a - b,
	"*": (a, b) => a * b,
	"/": (a, b) => a / b,
	"%": (a, b) => a % b,
};
/** 式を、属性から値を出す関数に。of＝名前の引き方（defines） */
export function formula(src: string, of: (name: string) => Get = (n) => (p) => (Object.hasOwn(p, n) ? p[n] : undefined)): Get {
	const l = words(src);
	let i = 0;
	const is = (v: string): boolean => l[i]?.t === "op" && l[i].v === v,
		must = (v: string): void => {
			if (!is(v)) throw new Error(`style: ${v} is missing in ${src}`);
			i++;
		};
	const pick = (): Get => {
		const c = two(0);
		if (!is("?")) return c;
		i++;
		const a = pick();
		must(":");
		const b = pick();
		return (p) => (c(p) ? a(p) : b(p));
	};
	const two = (least: number): Get => {
		let a = one();
		for (;;) {
			const t = l[i];
			if (t?.t !== "op" || !(LEVEL[t.v] > least)) return a;
			i++;
			const x = a,
				b = two(LEVEL[t.v]),
				f = TWO[t.v];
			a = t.v === "||" ? (p) => x(p) || b(p) : t.v === "&&" ? (p) => x(p) && b(p) : (p) => f(x(p), b(p));
		}
	};
	const one = (): Get => {
		for (const [o, f] of [
			["!", (v: any) => !v],
			["-", (v: any) => -v],
			["+", (v: any) => Number(v)],
		] as const)
			if (is(o)) {
				i++;
				const a = one();
				return (p) => f(a(p));
			}
		return atom();
	};
	const list = (): Get[] => {
		const a: Get[] = [];
		must("(");
		if (!is(")")) {
			a.push(pick());
			while (is(",")) {
				i++;
				a.push(pick());
			}
		}
		must(")");
		return a;
	};
	const call = (name: string): Get => {
		const a = list(),
			f = Object.hasOwn(CALLS, name) ? CALLS[name] : MATH.has(name) ? (_: Props, ...v: number[]) => (Math as any)[name](...v) : null;
		if (!f) throw new Error(`style: ${name}() is not supported`);
		return (p) => f(p, ...a.map((g) => g(p)));
	};
	const atom = (): Get => {
		const t = l[i++];
		if (!t) throw new Error(`style: ${src} ends too soon`);
		if (t.t === "num" || t.t === "str") return () => t.v;
		if (t.t === "var") return of(t.v);
		if (t.t === "op" && t.v === "(") {
			const a = pick();
			must(")");
			return a;
		}
		if (t.t === "id") {
			const fixed: Record<string, unknown> = { true: true, false: false, null: null, undefined, NaN, Infinity };
			if (Object.hasOwn(fixed, t.v)) return () => fixed[t.v];
			if (t.v === "Math") {
				must(".");
				const k = l[i++]?.v;
				if (k === "PI" || k === "E") return () => Math[k];
				if (typeof k === "string" && MATH.has(k)) return call(k);
			} else if (is("(")) return call(t.v);
		}
		throw new Error(`style: ${t.v} is not supported`);
	};
	const f = pick();
	if (i < l.length) throw new Error(`style: ${src} has something left over`);
	return f;
}
/** Cesium のスタイル（JSON）。読めない式は、開く時に断る */
export function fromCesium(s: any): Tint {
	const made = new Map<string, Get>(),
		busy = new Set<string>(),
		of = (n: string): Get => {
			if (!s.defines || !Object.hasOwn(s.defines, n)) return (p) => (Object.hasOwn(p, n) ? p[n] : undefined);
			if (!made.has(n)) {
				if (busy.has(n)) throw new Error(`style: ${n} refers to itself`);
				busy.add(n);
				made.set(n, formula(String(s.defines[n]), of));
			}
			return made.get(n)!;
		};
	const rule = (v: any): Get | null => {
			if (v === undefined || v === null) return null;
			if (Array.isArray(v.conditions)) {
				const l = v.conditions.map(([a, b]: [unknown, unknown]) => [formula(String(a), of), formula(String(b), of)]);
				return (p) => l.find(([a]: Get[]) => a(p))?.[1](p);
			}
			return typeof v === "string" ? formula(v, of) : () => v;
		},
		color = rule(s?.color),
		show = rule(s?.show);
	if (!color && !show) throw new Error("style: it has no color and no show");
	const safe = (f: Get, p: Props): any => {
		try {
			return f(p);
		} catch {
			return undefined;
		}
	}; // 属性の足りない地物は、元のまま
	return (p) => {
		if (show) {
			const v = safe(show, p);
			if (v !== undefined && v !== null && !v) return false;
		}
		const c = color && css(safe(color, p));
		if (!c) return null;
		return c[3] < 0.02 ? false : ([0, 1, 2].map((k) => Math.round(255 * Math.min(1, Math.max(0, c[k])))) as [number, number, number]);
	};
}

/** 数の色（小さい順）と、字の色 */
export const RAMP = ["#440154", "#3b528b", "#21918c", "#5ec962", "#fde725"],
	GROUPS = ["#4e79a7", "#f28e2b", "#59a14f", "#e15759", "#76b7b2", "#edc948", "#b07aa1", "#ff9da7", "#9c755f", "#bab0ac"];
const rgb = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number],
	ramp = RAMP.map(rgb),
	groups = GROUPS.map(rgb);
const pickOf = (s: string): number => {
	let h = 2166136261;
	for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
	return (h ^ (h >>> 15)) >>> 0;
};
/** 属性 1 つで塗る。値の無い地物は灰色 */
export const byName =
	(name: string, r: Range): Tint =>
	(p) => {
		const v = p[name];
		if (v === undefined || v === null || v === "") return [150, 150, 150];
		if (typeof v !== "number" || r.words) return groups[pickOf(typeof v === "object" ? JSON.stringify(v) : String(v)) % groups.length];
		const t = r.hi > r.lo ? Math.min(1, Math.max(0, (v - r.lo) / (r.hi - r.lo))) * (ramp.length - 1) : 0,
			i = Math.min(ramp.length - 2, Math.floor(t));
		return ramp[i].map((c, k) => Math.round(c + (ramp[i + 1][k] - c) * (t - i))) as [number, number, number];
	};
