// シーン台本（.scenes・V2 と同じ書式＝apps/japan-map/demo/scene-format.md）と KML の Tour を読み、「何秒の時に、どこから見るか」に直す。画面には触らない。
import { flight, metersPerPixel, parseHash, FOV } from "../src/camera.ts";
import type { View } from "../src/camera.ts";
import { clamp, smoothstep, wrapLon } from "../src/math.ts";

/** 文字：そのままか、言語ごと */
export type Words = string | Record<string, string>;
export interface Title {
	title?: Words;
	sub?: Words;
	by?: Words;
	hold?: number;
}
export type How = "cut" | "fly" | "glide" | "path" | "fade" | "dissolve";
export interface Step {
	/** 台本の scenes の何番目か */ row?: number;
	/** 着く所。null＝動かない（紙の札だけの行） */ to: View | null;
	how: How;
	/** かける秒（無ければ自動）。path は、着くまでの点とその区間の秒 */ travel?: number;
	path?: { to: View; travel?: number; row?: number }[];
	/** 先にここへ飛び、1 秒見せてから to へ切り替える */ pre?: View;
	hold?: number;
	words: Record<string, string>;
	sub?: Words;
	look: "top" | "lower" | "center" | "pin";
	slide?: string;
	slideHold?: number;
	mobile?: number;
	time?: string;
	/** 止まっている間の動き：向き・傾き（度）・ズームの増分 */ orbit: number;
	rise: number;
	push: number;
}
export interface Script {
	title: string;
	hold: number;
	slideHold: number;
	mobile: number;
	wait: boolean;
	light: boolean | null;
	/** 夜は建物の窓を灯す（V2 と同じく、light の台本では入る。light.cityLights: false で切る） */ windows: boolean;
	date?: string;
	utcOffset?: number;
	opening: Title | null;
	ending: Title | null;
	credit?: Words;
	steps: Step[];
	/** ズームが画面の高さ 1 画素の時の値（KML は距離で書いてある） */ range?: boolean;
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined),
	secs = (v: unknown): number | undefined => {
		const n = num(v);
		return n !== undefined && n >= 0 ? Math.min(n, 3600) : undefined;
	};
const view = (v: unknown): View | null => {
	const h = typeof v === "string" ? parseHash(v) : null;
	return h && Math.abs(h.lat) <= 90 ? { lon: wrapLon(h.lon), lat: h.lat, zoom: h.zoom, pitch: h.pitch, bearing: h.bearing } : null;
};
const words = (v: unknown): Words | undefined =>
	typeof v === "string"
		? v
		: v && typeof v === "object" && !Array.isArray(v)
			? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string"))
			: undefined;
const title = (v: unknown): Title | null => {
	if (typeof v === "string") return v ? { title: v } : null;
	if (!v || typeof v !== "object") return null;
	const o = v as Record<string, unknown>;
	return { title: words(o.title), sub: words(o.sub), by: words(o.by), hold: secs(o.hold) };
};
/** 言語の選び方は V2 と同じ：その言語 → 英語 → 最初の物 */
export const say = (v: Words | undefined, lang: string): string =>
	typeof v === "string" ? v : v ? (v[lang] ?? v.en ?? Object.values(v)[0] ?? "") : "";
/** 行の字幕：caption → その言語 → title（日本語は jp・ja のどちらでも） */
export const captionOf = ({ words: w }: Step, lang: string): string =>
	w.caption ?? w[lang] ?? (lang === "ja" ? w.jp : undefined) ?? w.title ?? "";

/** 字幕の中身。同じなら、次の場面へ移っても出したままにする */
export const captionKey = (q: Step, lang: string): string => {
	const text = captionOf(q, lang);
	return text && JSON.stringify([text, say(q.sub, lang), q.look]);
};

export const isScript = (o: unknown): boolean => (o as { type?: unknown } | null)?.type === "scenes";
/** 台本の JSON を読む。視点の書いていない行と、出発点か着点の無い通過点（via）は捨てる。1 行も無ければ null */
export function readScript(o: Record<string, unknown>): Script | null {
	const steps: Step[] = [];
	let via: NonNullable<Step["path"]> = [];
	for (const [row, r] of ((Array.isArray(o.scenes) ? o.scenes : []) as (Record<string, unknown> | null)[]).entries()) {
		if (!r || typeof r !== "object") continue;
		const key = (["view", "glide", "fade"] as const).find((k) => r[k]),
			to = key ? view(r[key]) : null,
			slide = typeof r.slide === "string" && r.slide ? r.slide : undefined;
		if (!key && r.via !== undefined) {
			const p = view(r.via);
			if (p && steps.some((s) => s.to)) via.push({ to: p, travel: secs(r.travel), row });
			continue;
		}
		if (!to && !slide) continue;
		const travel = secs(r.travel) || undefined,
			first = !steps.some((s) => s.to),
			path = to && via.length ? [...via, { to, travel }] : undefined;
		via = [];
		const how: How =
			!to || first
				? "cut"
				: path
					? "path"
					: key === "fade"
						? r.dissolve === true
							? "dissolve"
							: "fade"
						: key === "glide"
							? "glide"
							: "fly";
		steps.push({
			row,
			to,
			how,
			travel,
			path,
			pre: how === "fly" ? (view(r.pre) ?? undefined) : undefined,
			hold: secs(r.hold),
			words: Object.fromEntries(
				Object.entries(r).filter(
					(e): e is [string, string] =>
						typeof e[1] === "string" &&
						/^(title|caption|[a-z]{2,3})$/.test(e[0]) &&
						e[0] !== "via" &&
						e[0] !== "pre" &&
						e[0] !== "sub",
				),
			),
			sub: words(r.sub),
			look: (["lower", "center", "pin"] as const).find((k) => k === r.look) ?? "top",
			slide,
			slideHold: secs(r.slideHold),
			mobile: num(r.mobile),
			time: typeof r.time === "string" ? r.time : undefined,
			orbit: num(r.orbit) ?? 0,
			rise: num(r.rise) ?? 0,
			push: num(r.push) ?? 0,
		});
	}
	if (!steps.length) return null;
	return {
		title: typeof o.title === "string" ? o.title : "",
		hold: secs(o.hold) ?? 3,
		slideHold: secs(o.slideHold) ?? 4,
		mobile: num(o.mobile) ?? 0,
		wait: o.waitLoading === true,
		light: !!o.light,
		windows: !!o.light && (o.light as { cityLights?: unknown }).cityLights !== false,
		date: typeof o.date === "string" ? o.date : undefined,
		utcOffset: num(o.utcOffset),
		opening: title(o.opening),
		ending: title(o.ending),
		credit: words(o.credit),
		steps,
	};
}

/** "HH:MM" か日付つきの時刻 → ms。土地の時刻（offset 時間）で書いてある */
export function clockOf(v: string | undefined, date: string | undefined, offset: number): number | null {
	if (!v) return null;
	const hm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(v),
		two = (s: string | number): string => String(s).padStart(2, "0");
	const day = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date(Date.now() + offset * 36e5).toISOString().slice(0, 10);
	if (/(Z|[+-]\d{2}:?\d{2})$/.test(v) && v.includes("T")) {
		const t = Date.parse(v);
		return Number.isFinite(t) ? t : null;
	}
	const t = Date.parse(
		hm
			? `${day}T${two(hm[1])}:${hm[2]}:${hm[3] ?? "00"}Z`
			: `${v.replace(" ", "T")}${/^\d{4}-\d{2}-\d{2}$/.test(v) ? "T12:00:00" : ""}Z`,
	);
	return Number.isFinite(t) ? t - offset * 36e5 : null;
}

const ease = (t: number): number => smoothstep(0, 1, t),
	mix = (a: number, b: number, t: number): number => a + (b - a) * t;
type Way = { secs: number; at(t: number): View; /** 途中の点に着く秒 */ knots?: number[] };
/** 滑る：場所とズーム → 向き → 傾き の順に動く。近い所どうしのための道（V2 と同じ） */
function glide(a: View, b: View, width: number): Way {
	const dx = wrapLon(b.lon - a.lon),
		dy = b.lat - a.lat,
		turn = wrapLon(b.bearing - a.bearing),
		span = (360 * width) / (256 * 2 ** Math.max(a.zoom, b.zoom)),
		far = Math.hypot(dx, dy),
		deep = Math.abs(b.zoom - a.zoom),
		tilt = Math.abs(b.pitch - a.pitch);
	const move = far > 1e-7 || deep > 0.001 ? clamp((far / span) * 0.7 + deep * 0.35, 0.8, 4) : 0,
		spin = Math.abs(turn) > 0.6 ? clamp(Math.abs(turn) * 0.014, 0.5, 2.6) : 0,
		lift = tilt > 0.6 ? clamp(tilt * 0.016, 0.5, 1.6) : 0,
		part = (t: number, from: number, len: number): number => (len ? ease((t - from) / len) : t >= from ? 1 : 0);
	return {
		secs: move + spin + lift,
		at: (t) => {
			const m = part(t, 0, move),
				s = part(t, move, spin),
				l = part(t, move + spin, lift);
			return {
				lon: a.lon + dx * m,
				lat: a.lat + dy * m,
				zoom: mix(a.zoom, b.zoom, m),
				bearing: a.bearing + turn * s,
				pitch: mix(a.pitch, b.pitch, l),
			};
		},
	};
}
/** 止まらずに点を通る 1 本の道（centripetal Catmull-Rom。秒の無い区間は長さに応じて） */
export function along(from: View, list: { to: View; travel?: number }[], width: number): Way {
	const p = [from];
	for (const { to } of list) {
		const b = p.at(-1)!;
		p.push({ ...to, lon: b.lon + wrapLon(to.lon - b.lon), bearing: b.bearing + wrapLon(to.bearing - b.bearing) });
	}
	const n = p.length,
		end = (a: View, b: View) => ({ lon: 2 * a.lon - b.lon, lat: 2 * a.lat - b.lat }),
		q = [end(p[0], p[1]), ...p, end(p[n - 1], p[n - 2])],
		span = (360 * width) / (256 * 2 ** Math.max(...p.map((v) => v.zoom)));
	let each = list.map((l, i) => l.travel || Math.max(0.3, (Math.hypot(p[i + 1].lon - p[i].lon, p[i + 1].lat - p[i].lat) / span) * 0.65));
	if (!list.some((l) => l.travel)) {
		const sum = each.reduce((a, b) => a + b, 0),
			k = clamp(sum, 1.5, 16) / sum;
		each = each.map((s) => s * k);
	}
	const all = each.reduce((a, b) => a + b, 0);
	let sum = 0;
	return {
		secs: all,
		// ease（smoothstep）の逆
		knots: each.slice(0, -1).map((s) => all * (0.5 - Math.sin(Math.asin(1 - (2 * (sum += s)) / all) / 3))),
		at: (t) => {
			let u = ease(t / all) * all,
				i = 0;
			while (i < n - 2 && u > each[i]) u -= each[i++];
			const k = clamp(u / each[i], 0, 1),
				c = q.slice(i, i + 4),
				T = [0];
			for (let j = 1; j < 4; j++)
				T.push(T[j - 1] + Math.sqrt(Math.max(Math.hypot(c[j].lon - c[j - 1].lon, c[j].lat - c[j - 1].lat), 1e-9)));
			const x = mix(T[1], T[2], k);
			const one = (key: "lon" | "lat"): number => {
				const g = (a: number, b: number, s: number, e: number): number => ((e - x) * a + (x - s) * b) / (e - s),
					v = c.map((o) => o[key]),
					a = g(v[0], v[1], T[0], T[1]),
					b = g(v[1], v[2], T[1], T[2]),
					d = g(v[2], v[3], T[2], T[3]);
				return g(g(a, b, T[0], T[2]), g(b, d, T[1], T[3]), T[1], T[2]);
			};
			const a = p[i],
				b = p[i + 1];
			return {
				lon: one("lon"),
				lat: one("lat"),
				zoom: mix(a.zoom, b.zoom, k),
				pitch: mix(a.pitch, b.pitch, k),
				bearing: mix(a.bearing, b.bearing, k),
			};
		},
	};
}

export interface Shot {
	view: View;
	/** 何行目か */ step: number;
	/** 黒い幕の濃さ */ cover: number;
	slide: boolean;
	/** 字幕を出す */ words: boolean;
	time: number | null;
}
export interface Reel {
	secs: number;
	/** 行ごとの、始まり・着く時・終わり */ marks: {
		from: number;
		land: number;
		to: number;
		view: View;
		/** 途中の点に着く時 */ knots: number[];
	}[];
	at(s: number): Shot;
}
/** 切り替えの間（秒） */
const BLINK = 0.3;
/** 台本を 1 本の時間の上に並べる */
export function reel(s: Script, width: number, height: number): Reel {
	const deep = s.range ? Math.log2(height) : 0,
		tall = height > width,
		first = s.steps.find((q) => q.to)?.to,
		offset = s.utcOffset ?? Math.round((first?.lon ?? 0) / 15);
	const marks: (Reel["marks"][number] & {
		step: Step;
		way: ((t: number) => Omit<Shot, "step" | "time" | "slide" | "words">) | null;
		clock: [number | null, number | null];
		flat: [number, number] | null;
	})[] = [];
	let now = 0,
		at: View = first ?? { lon: 0, lat: 0, zoom: 2, pitch: 0, bearing: 0 },
		clock: number | null = null;
	at = { ...at, zoom: at.zoom + deep };
	for (const q of s.steps) {
		const set = (v: View): View => ({
				...v,
				lon: wrapLon(v.lon),
				zoom: v.zoom + deep + (tall ? (q.mobile ?? s.mobile) : 0),
				pitch: clamp(v.pitch, 0, 75),
			}),
			from = at,
			to = q.to ? set(q.to) : at;
		let secs = 0,
			knots: number[] = [],
			way: (typeof marks)[number]["way"] = null;
		const show = (w: Way): void => {
			secs = w.secs;
			knots = (q.how === "path" && w.knots) || [];
			way = (t) => ({ view: w.at(t), cover: 0 });
		};
		if (q.how === "path")
			show(
				along(
					from,
					q.path!.map((p) => ({ ...p, to: set(p.to) })),
					width,
				),
			);
		else if (q.how === "glide") show(q.travel ? along(from, [{ to, travel: q.travel }], width) : glide(from, to, width));
		else if (q.how === "fly") {
			const mid = q.pre ? set(q.pre) : to,
				f = flight(from, mid, height),
				ms = f.ms;
			secs = ms / 1000 + (q.pre ? 1 : 0);
			way = (t) => ({ view: f.at(ease((t * 1000) / ms)), cover: 0 });
		} else if (q.how === "fade") {
			const f = q.travel ?? 1.2;
			secs = 2 * f + BLINK;
			way = (t) => ({ view: t < f + BLINK / 2 ? from : to, cover: t < f ? t / f : t < f + BLINK ? 1 : 1 - (t - f - BLINK) / f });
		} else if (q.how === "dissolve") {
			secs = BLINK + (q.travel ?? 1.2);
			way = () => ({ view: to, cover: 0 });
		}
		const hold = q.hold ?? s.hold,
			paper = q.slideHold ?? s.slideHold,
			look = q.to ? Math.min(2, hold) : 0,
			stay = q.slide ? look + paper + (q.to ? Math.min(1.5, hold) : 0) : hold,
			land = now + secs,
			next: number | null = clockOf(q.time, s.date, offset) ?? clock;
		marks.push({
			from: now,
			land,
			to: land + stay,
			view: to,
			knots: knots.map((k) => now + k),
			step: q,
			way,
			clock: [clock ?? next, next],
			flat: q.slide ? [land + look, land + look + paper] : null,
		});
		clock = next;
		now = land + stay;
		at = q.slide ? to : moved(to, q, 1);
	}
	return {
		secs: now,
		marks,
		at(t) {
			t = clamp(t, 0, now);
			let i = marks.length - 1;
			while (i && t < marks[i].from) i--;
			const m = marks[i],
				going = t < m.land && !!m.way,
				k = m.to > m.land ? (t - m.land) / (m.to - m.land) : 1,
				slide = !!m.flat && t >= m.flat[0] && t < m.flat[1],
				[a, b] = m.clock;
			return {
				...(going ? m.way!(t - m.from) : { view: m.step.slide ? m.view : moved(m.view, m.step, k), cover: 0 }),
				step: i,
				slide,
				words: !slide && (!going || m.step.how === "path"),
				time: b === null ? null : going ? mix(a!, b, ease((t - m.from) / (m.land - m.from))) : b,
			};
		},
	};
}
const moved = (v: View, { orbit, rise, push }: Step, t: number): View =>
	orbit || rise || push
		? {
				...v,
				bearing: wrapLon(v.bearing + orbit * ease(t)),
				pitch: clamp(v.pitch + rise * ease(t), 0, 75),
				zoom: v.zoom + push * ease(t),
			}
		: v;

// ── KML の Tour ──
/** 注視点までの距離（m）→ ズーム。画面の高さ 1 画素の時の値（reel が高さの分を足す） */
const zoomOf = (m: number): number => Math.log2(metersPerPixel(0) / 2 / Math.tan(FOV / 2) / Math.max(1, m));
const plain = (s: string): string => {
	let out = "",
		at = 0;
	for (let i = s.indexOf("<!--"); i >= 0; i = s.indexOf("<!--", at)) {
		out += s.slice(at, i);
		const e = s.indexOf("-->", i + 4);
		if (e < 0) return out;
		at = e + 3;
	}
	return out + s.slice(at);
};
const inner = (s: string, tag: string): string | null => {
	const a = new RegExp(`<${tag}(?:\\s[^>]*)?>`).exec(s);
	if (!a) return null;
	const from = a.index + a[0].length,
		to = s.indexOf(`</${tag}>`, from);
	return to < 0 ? null : s.slice(from, to);
};
const text = (s: string, tag: string): string =>
	(inner(s, tag) ?? "")
		.trim()
		.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, "$1")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, "&");
const value = (s: string, tag: string): number | null => {
	const t = (inner(s, tag) ?? "").trim();
	return t && Number.isFinite(+t) ? +t : null;
};
/** LookAt と Camera → 視点。Camera は、視線が平らな地面に当たる所を見ているとする（V2 と同じ）。ズームは、画面の高さ 1 画素の時の値 */
export function viewIn(s: string): View | null {
	const look = inner(s, "LookAt"),
		b = look ?? inner(s, "Camera");
	if (b === null) return null;
	const lon = value(b, "longitude"),
		lat = value(b, "latitude"),
		bearing = value(b, "heading") ?? 0;
	if (lon === null || lat === null || Math.abs(lat) > 90) return null;
	if (look !== null)
		return {
			lon: wrapLon(lon),
			lat,
			zoom: zoomOf(value(b, "range") ?? 1000),
			pitch: clamp(value(b, "tilt") ?? 0, 0, 89),
			bearing: wrapLon(bearing),
		};
	const D = Math.PI / 180,
		h = Math.max(1, value(b, "altitude") ?? 1000),
		pitch = clamp(value(b, "tilt") ?? 0, 0, 80),
		d = (h * Math.tan(pitch * D)) / 6371008.8 / D;
	return {
		lon: wrapLon(lon + (d * Math.sin(bearing * D)) / Math.max(0.01, Math.cos(lat * D))),
		lat: clamp(lat + d * Math.cos(bearing * D), -90, 90),
		zoom: zoomOf(h / Math.cos(pitch * D)),
		pitch,
		bearing: wrapLon(bearing),
	};
}
/** 吹き出しを開け閉めする AnimatedUpdate：最後に開いた地物の id。閉じたら ""、吹き出しの話でなければ null */
const balloon = (s: string): string | null => {
	let id: string | null = null;
	for (const m of s.matchAll(/<(\w+)\s[^<>]*?\btargetId\s*=\s*["']([^"'<>]+)["'][^<>]*>/g)) {
		const from = m.index + m[0].length,
			end = s.indexOf(`</${m[1]}>`, from),
			on = end < 0 ? null : value(s.slice(from, end), "balloonVisibility");
		if (on !== null) id = on ? m[2] : id || "";
	}
	return id;
};
/** 吹き出しの地物の名前と添え書き（Snippet。無ければ、札の混じらない短い説明の 1 行目）→ 字幕 */
function captions(kml: string, ids: Set<string>): Map<string, Pick<Step, "words" | "sub">> {
	const out = new Map<string, Pick<Step, "words" | "sub">>();
	if (!ids.size) return out;
	for (const m of kml.matchAll(/<(\w+)\s[^<>]*?\bid\s*=\s*["']([^"'<>]+)["'][^<>]*>/g)) {
		if (!ids.has(m[2]) || out.has(m[2])) continue;
		const from = m.index + m[0].length,
			end = kml.indexOf(`</${m[1]}>`, from),
			body = end < 0 ? "" : kml.slice(from, end),
			caption = text(body, "name"),
			about = text(body, "description").trim(),
			line = /<[a-z/!]/i.test(about) ? "" : about.split("\n")[0].trim();
		if (caption) out.set(m[2], { words: { caption }, sub: text(body, "Snippet").trim() || (line.length <= 80 && line) || undefined });
	}
	return out;
}
/** 視点に付いた時刻（LookAt・Camera の中の gx:TimeStamp）。時間帯の無い物は UTC。日付だけの物は、光を決められないので読まない */
const whenIn = (s: string): string | undefined => {
	const t = text(inner(s, "LookAt") ?? inner(s, "Camera") ?? "", "when").trim();
	if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) return undefined;
	const at = /(Z|[+-]\d{2}:?\d{2})$/.test(t) ? t : t + "Z";
	return Number.isFinite(Date.parse(at)) ? at : undefined;
};
export const hasTour = (kml: string): boolean => /<(?:\w+:)?Tour[\s>]/.test(kml);
/** 最初の Tour を台本に。smooth の FlyTo が続く所は止まらない 1 本の道、bounce は飛行、Wait は止まる秒、AnimatedUpdate で開いた吹き出しは字幕。視点が 1 つも無ければ null */
export function readTour(kml: string): Script | null {
	const all = plain(kml).replace(/<(\/?)[\w.-]+:/g, "<$1"),
		tour = inner(all, "Tour");
	if (tour === null) return null;
	const list = inner(tour, "Playlist") ?? tour,
		steps: Step[] = [],
		/** 場面 → 吹き出しの地物の id */ said = new Map<Step, string>();
	let via: { to: View; travel?: number; time?: string }[] = [],
		open = "",
		/** 続く smooth の途中で開いた物 */ met = "";
	const add = (to: View, how: How, more: Partial<Step> = {}): void => {
			steps.push({ to, how, hold: 0, words: {}, look: "top", orbit: 0, rise: 0, push: 0, ...more });
			if (met || open) said.set(steps.at(-1)!, met || open);
			met = "";
		},
		land = (): void => {
			if (via.length) {
				const { to, travel, time } = via.at(-1)!;
				add(to, via.length > 1 ? "path" : "glide", { travel, path: via, time });
				via = [];
			}
		};
	for (const m of list.matchAll(/<(FlyTo|Wait|AnimatedUpdate)(?:\s[^>]*)?>/g)) {
		const from = m.index + m[0].length,
			end = list.indexOf(`</${m[1]}>`, from),
			body = end < 0 ? "" : list.slice(from, end),
			secs = clamp(value(body, "duration") ?? 0, 0, 3600);
		if (m[1] === "AnimatedUpdate") {
			const id = balloon(body);
			if (id === null) continue;
			if (via.length) met = id || met || open;
			else if (id && steps.length) said.set(steps.at(-1)!, id);
			open = id;
			continue;
		}
		if (m[1] === "Wait") {
			land();
			if (steps.length) steps.at(-1)!.hold! += secs;
			continue;
		}
		const to = viewIn(body);
		if (!to) continue;
		const time = whenIn(body);
		if (!steps.length) add(to, "cut", { time });
		else if (text(body, "flyToMode") === "smooth") via.push({ to, travel: secs || undefined, time });
		else {
			land();
			add(to, "fly", { time });
		}
	}
	land();
	const names = captions(all, new Set(said.values()));
	for (const [q, id] of said) Object.assign(q, names.get(id));
	const i = tour.indexOf("<Playlist");
	return steps.length
		? {
				title: text(i < 0 ? tour : tour.slice(0, i), "name"),
				hold: 0,
				slideHold: 4,
				mobile: 0,
				wait: false,
				light: null,
				windows: false,
				opening: null,
				ending: null,
				steps,
				range: true,
			}
		: null;
}
