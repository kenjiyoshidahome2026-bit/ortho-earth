// MapLibre の式（expression）と、旧式のフィルタ・stops を読む小さい評価器。知らない演算は、名前を言って止める。
import { Rich } from "./rich.ts";
import type { Part } from "./rich.ts";

export interface Feature {
	type: "Feature";
	id?: string | number;
	properties: Record<string, unknown> | null;
	geometry: Geometry | null;
}
export type Geometry =
	| { type: "Point" | "MultiPoint" | "LineString" | "MultiLineString" | "Polygon" | "MultiPolygon"; coordinates: any }
	| { type: "GeometryCollection"; geometries: Geometry[] };
export interface Context {
	zoom: number;
	feature: Feature;
	state?: Record<string, unknown>;
	/** 地図全体の値（global-state） */ global?: Record<string, unknown>;
	/** 線の始まりからの割合（line-progress） */ progress?: number;
	/** clusterProperties でまとめる途中の値 */ sum?: unknown;
}
type V = any;
type RGBA = [number, number, number, number];

let pad: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
/** 色の字 → [r, g, b, a]（0〜255・a は 0〜1）。色でなければ null */
export function parseColor(s: unknown): RGBA | null {
	if (typeof s !== "string") return null;
	const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s)?.[1];
	if (hex) {
		const l = hex.length < 6 ? [...hex].map((c) => c + c) : hex.match(/../g)!,
			n = l.map((x) => parseInt(x, 16));
		return [n[0], n[1], n[2], n.length > 3 ? n[3] / 255 : 1];
	}
	const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/i.exec(s);
	if (rgb) return [+rgb[1], +rgb[2], +rgb[3], rgb[4] === undefined ? 1 : +rgb[4] / (rgb[5] ? 100 : 1)];
	if (typeof OffscreenCanvas === "undefined" || !/^([a-z]+|hsla?\(.*\))$/i.test(s)) return null;
	pad ??= new OffscreenCanvas(1, 1).getContext("2d")!;
	pad.fillStyle = "#010203";
	pad.fillStyle = s;
	const out = String(pad.fillStyle);
	return out === "#010203" ? null : parseColor(out);
}
const css = (c: RGBA): string =>
	`rgba(${c
		.slice(0, 3)
		.map((v) => Math.round(v))
		.join(",")},${+c[3].toFixed(4)})`;
const mix = (a: V, b: V, t: number): V => {
	if (typeof a === "number") return a + (b - a) * t;
	if (Array.isArray(a)) return a.map((v, i) => mix(v, b[i], t));
	const p = parseColor(a),
		q = parseColor(b);
	if (!p || !q) throw new Error(`cannot interpolate between ${a} and ${b}`);
	return css(p.map((v, i) => v + (q[i] - v) * t) as RGBA);
};
/** 3 次ベジエ（0,0）〜（1,1）の x → y */
function bezier([x1, y1, x2, y2]: number[], x: number): number {
	const f = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3;
	let lo = 0,
		hi = 1;
	for (let i = 0; i < 30; i++) {
		const m = (lo + hi) / 2;
		if (f(x1, x2, m) < x) lo = m;
		else hi = m;
	}
	return f(y1, y2, (lo + hi) / 2);
}
function between(kind: V[], stops: V[], x: number, get: (v: V) => V): V {
	let i = 0;
	while (i + 2 < stops.length && x >= stops[i + 2]) i += 2;
	if (x <= stops[0] || i + 2 >= stops.length) return get(stops[i + 1]);
	const a = stops[i],
		b = stops[i + 2],
		base = kind[0] === "exponential" ? kind[1] : 1,
		r = base === 1 ? (x - a) / (b - a) : (base ** (x - a) - 1) / (base ** (b - a) - 1);
	return mix(get(stops[i + 1]), get(stops[i + 3]), kind[0] === "cubic-bezier" ? bezier(kind.slice(1), r) : r);
}
const kindOf = (v: V): string => (v === null || v === undefined ? "null" : Array.isArray(v) ? "array" : typeof v);
const text = (v: V): string =>
	v === null || v === undefined ? "" : typeof v === "object" && !(v instanceof Rich) ? JSON.stringify(v) : String(v);
const geometryOf = (f: Feature): string => (f.geometry?.type ?? "").replace("Multi", "");
type Op = (a: V[], x: (e: V) => V, c: Context, vars: Record<string, V>) => V;
const compare =
	(test: (a: V, b: V) => boolean): Op =>
	([a, b], x) =>
		test(x(a), x(b));
const number =
	(f: (...n: number[]) => number): Op =>
	(a, x) =>
		f(...a.map(x));
const OPS: Record<string, Op> = {
	literal: ([v]) => v,
	get: ([k, o], x, c) => (o === undefined ? c.feature.properties : x(o))?.[x(k)] ?? null,
	has: ([k, o], x, c) => {
		const p = o === undefined ? c.feature.properties : x(o);
		return !!p && x(k) in p;
	},
	properties: (_, __, c) => c.feature.properties ?? {},
	id: (_, __, c) => c.feature.id ?? null,
	zoom: (_, __, c) => c.zoom,
	"geometry-type": (_, __, c) => c.feature.geometry?.type ?? null,
	"feature-state": ([k], x, c) => c.state?.[x(k)] ?? null,
	"global-state": ([k], _, c) => c.global?.[k] ?? null,
	"line-progress": (_, __, c) => c.progress ?? 0,
	accumulated: (_, __, c) => c.sum ?? null,
	"==": compare((a, b) => a === b),
	"!=": compare((a, b) => a !== b),
	"<": compare((a, b) => a < b),
	"<=": compare((a, b) => a <= b),
	">": compare((a, b) => a > b),
	">=": compare((a, b) => a >= b),
	"!": ([a], x) => !x(a),
	all: (a, x) => a.every((e) => x(e)),
	any: (a, x) => a.some((e) => x(e)),
	case: (a, x) => {
		let i = 0;
		for (; i + 1 < a.length; i += 2) if (x(a[i])) return x(a[i + 1]);
		return x(a[i]);
	},
	match: ([v, ...a], x) => {
		const k = x(v);
		let i = 0;
		for (; i + 1 < a.length; i += 2) if (Array.isArray(a[i]) ? a[i].includes(k) : a[i] === k) return x(a[i + 1]);
		return x(a[i]);
	},
	coalesce: (a, x) => {
		for (const e of a) {
			const v = x(e);
			if (v !== null && v !== undefined) return v;
		}
		return null;
	},
	step: ([v, first, ...a], x) => {
		const k = x(v);
		let out = first;
		for (let i = 0; i < a.length && k >= a[i]; i += 2) out = a[i + 1];
		return x(out);
	},
	interpolate: ([kind, v, ...stops], x) => between(kind, stops, x(v), x),
	"interpolate-hcl": ([kind, v, ...stops], x) => between(kind, stops, x(v), x),
	"interpolate-lab": ([kind, v, ...stops], x) => between(kind, stops, x(v), x),
	"+": number((...n) => n.reduce((a, b) => a + b, 0)),
	"*": number((...n) => n.reduce((a, b) => a * b, 1)),
	"-": number((a, b) => (b === undefined ? -a : a - b)),
	"/": number((a, b) => a / b),
	"%": number((a, b) => a % b),
	"^": number((a, b) => a ** b),
	min: number(Math.min),
	max: number(Math.max),
	abs: number(Math.abs),
	floor: number(Math.floor),
	ceil: number(Math.ceil),
	round: number((v) => Math.sign(v) * Math.round(Math.abs(v))),
	sqrt: number(Math.sqrt),
	ln: number(Math.log),
	log10: number(Math.log10),
	log2: number(Math.log2),
	sin: number(Math.sin),
	cos: number(Math.cos),
	tan: number(Math.tan),
	pi: () => Math.PI,
	e: () => Math.E,
	concat: (a, x) => a.map((e) => text(x(e))).join(""),
	"to-string": ([a], x) => text(x(a)),
	image: ([a], x) => x(a),
	upcase: ([a], x) => text(x(a)).toUpperCase(),
	downcase: ([a], x) => text(x(a)).toLowerCase(),
	"to-number": (a, x) => {
		for (const e of a) {
			const v = x(e),
				n = v === null ? 0 : Number(v);
			if (!Number.isNaN(n)) return n;
		}
		throw new Error("could not convert to a number");
	},
	"to-boolean": ([a], x) => !!x(a),
	"to-color": (a, x) => a.map(x).find((v) => parseColor(v)) ?? "rgba(0,0,0,0)",
	string: (a, x) => a.map(x).find((v) => typeof v === "string") ?? "",
	number: (a, x) => a.map(x).find((v) => typeof v === "number") ?? 0,
	boolean: (a, x) => a.map(x).find((v) => typeof v === "boolean") ?? false,
	array: (a, x) => x(a[a.length - 1]),
	typeof: ([a], x) => kindOf(x(a)),
	rgb: (a, x) => css([...a.map(x), 1] as RGBA),
	rgba: (a, x) => css(a.map(x) as RGBA),
	length: ([a], x) => x(a).length,
	at: ([i, a], x) => x(a)[x(i)] ?? null,
	in: ([k, a], x) => {
		const v = x(k),
			s = x(a);
		return !!s && s.includes(v);
	},
	slice: ([a, i, j], x) => x(a).slice(x(i), j === undefined ? undefined : x(j)),
	"index-of": ([k, a], x) => x(a).indexOf(x(k)),
	let: (a, x, c, vars) => {
		const next = { ...vars };
		for (let i = 0; i + 1 < a.length; i += 2) next[a[i]] = x(a[i + 1]);
		return run(a[a.length - 1], c, next);
	},
	var: ([k], _, __, vars) => vars[k],
	format: (a, x) => {
		const parts: Part[] = [];
		for (let i = 0; i < a.length; i++) {
			const e = a[i],
				o = a[i + 1],
				look = o && typeof o === "object" && !Array.isArray(o) ? o : null,
				v = x(e),
				color = look?.["text-color"] === undefined ? undefined : text(x(look["text-color"])),
				font = look?.["text-font"] === undefined ? undefined : String(x(look["text-font"]));
			parts.push({
				text: Array.isArray(e) && e[0] === "image" ? "" : text(v),
				scale: look?.["font-scale"] === undefined ? 1 : +x(look["font-scale"]),
				...(color !== undefined && { color }),
				...(font !== undefined && { font }),
				...(Array.isArray(e) && e[0] === "image" && { image: text(v) }),
			});
			if (look) i++;
		}
		return new Rich(parts);
	},
	"number-format": ([v, o], x) =>
		new Intl.NumberFormat(o?.locale, {
			minimumFractionDigits: o?.["min-fraction-digits"],
			maximumFractionDigits: o?.["max-fraction-digits"],
			...(o?.currency && { style: "currency", currency: o.currency }),
		}).format(x(v)),
};
function run(e: V, c: Context, vars: Record<string, V>): V {
	if (!Array.isArray(e)) return e;
	const op = OPS[e[0]];
	if (!op) throw new Error(`unknown expression: ${JSON.stringify(e[0])}`);
	return op(e.slice(1), (v) => run(v, c, vars), c, vars);
}
/** 塗りや配置の値：定数・式・旧式の { stops }・"{名前}" の字 */
export function evaluate(v: V, c: Context): V {
	if (Array.isArray(v)) return typeof v[0] === "string" && !/[A-Z ]/.test(v[0]) ? run(v, c, {}) : v; // 数の組と、書体の名（"Noto Sans Regular"）は、そのままの値
	if (v && typeof v === "object" && "stops" in v) {
		const s = v.stops.flat(1),
			x = v.property === undefined ? c.zoom : c.feature.properties?.[v.property];
		return v.type === "categorical"
			? (v.stops.find((q: V[]) => q[0] === x)?.[1] ?? v.default)
			: v.type === "interval" || (typeof s[1] === "string" && !parseColor(s[1]))
				? OPS.step([x, s[1], ...s.slice(2)], (y) => y, c, {})
				: between(["exponential", v.base ?? 1], s, x as number, (y) => y);
	}
	return v;
}
/** フィルタ（式も、旧式の ["==", "key", 値] も） */
export function matches(f: V, c: Context): boolean {
	if (f === null || f === undefined) return true;
	if (!Array.isArray(f)) return !!f;
	const [op, k, ...rest] = f,
		value = (): V => (k === "$type" ? geometryOf(c.feature) : k === "$id" ? c.feature.id : c.feature.properties?.[k]);
	if (op === "all" || op === "any" || op === "none") {
		const l = f.slice(1);
		return op === "all" ? l.every((x) => matches(x, c)) : l.some((x) => matches(x, c)) === (op === "any");
	}
	if (op === "!has") return !(k in (c.feature.properties ?? {}));
	if (op === "!in") return !rest.includes(value());
	if (typeof k === "string" && !Array.isArray(rest[0])) {
		if (op === "in") return rest.includes(value());
		if (["==", "!=", "<", "<=", ">", ">="].includes(op)) return OPS[op]([value(), rest[0]], (y) => y, c, {});
	}
	return !!run(f, c, {});
}
