// 世界の地震（v2 の /globe/quakes/）：1967 年からの M2 以上 約 150 万件を、半透明の地球の中の震源に、深さの色とエネルギーの大きさで置く。
// 期間とマグニチュードで絞り、年か月ごとに順に見せる。押すと詳細。データは /quakes/archive.geopbf（過去分）と、その後の分を USGS から直に。
// URL：?data=<過去分の GeoPBF>（置き場を替えると、USGS からは取らない）
import { seeThrough } from "../../data/clear.ts";
import { make } from "../../part/index.ts";
import { buildPanel, lang, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { BIG, Balls, STOPS, depthAt, depthColor } from "./balls.ts";
import "../rich.css";
import "./quakes.css";

interface Layer {
	n: number;
	big: number;
	at: Float32Array<ArrayBuffer>;
	lon: Float32Array;
	lat: Float32Array;
	time: Float64Array;
	place: Map<number, string>;
}
interface Msg {
	key: string;
	args?: (string | number | Msg)[];
	keep?: boolean;
}
type Answer =
	| ({ type: "part"; q: number } & Omit<Layer, "big">)
	| { type: "progress"; q: number; msg: Msg }
	| { type: "done"; skipped: string[] }
	| { type: "error"; message: string };
const FIRST = 1967,
	HOME = "https://www.ortho-earth.com/quakes/",
	NOW = new Date().getUTCFullYear();

function quakes({ globe, t }: Page): void {
	globe.setLight(false);
	globe.setTheme("dark");
	globe.setBuildings(false);
	const clear = seeThrough(globe, 0.48),
		balls = new Balls(globe.brush),
		{ look } = balls,
		layers: Layer[] = [],
		num = (n: number): string => n.toLocaleString(lang),
		date = (ms: number, ahead = 0): string => new Date(ms + ahead * 3600000).toISOString().slice(0, 19).replace("T", " "),
		place = (l: Layer, i: number): string => {
			const lat = l.lat[i],
				lon = l.lon[i];
			return `${Math.abs(lat).toFixed(2)}°${lat < 0 ? "S" : "N"} ${Math.abs(lon).toFixed(2)}°${lon < 0 ? "W" : "E"}`;
		};
	globe.addExtra({ veil: balls });

	// ───────── 盤 ─────────
	const range = (min: number, max: number, step: number, value: number, label: string): HTMLInputElement => {
			const e = make("input", { type: "range", min: String(min), max: String(max), step: String(step), ariaLabel: label });
			e.value = String(value);
			return e;
		},
		head = (text: string, ...kids: Node[]): HTMLElement => make("h2", {}, t(text), " ", ...kids),
		mark = (): HTMLElement => make("b", {}),
		y0 = range(FIRST, NOW, 1, FIRST, t("Period")),
		y1 = range(FIRST, NOW, 1, NOW, t("Period")),
		m0 = range(2, 9.5, 0.1, 2, t("Magnitude")),
		m1 = range(2, 9.5, 0.1, 9.5, t("Magnitude")),
		size = range(-1.5, 1.5, 0.05, 0, t("Sphere size")),
		faint = range(0.02, 1, 0.01, look.faint, t("Opacity of small earthquakes")),
		glass = range(0, 1, 0.01, look.clear, t("Earth transparency")),
		speed = range(0.5, 24, 0.5, 2, t("Speed")),
		[years, mags, sizes, faints, glasses, speeds, count] = Array.from({ length: 7 }, mark),
		unit = make(
			"select",
			{ ariaLabel: t("Speed") },
			make("option", { value: "1", textContent: t("1 year per step") }),
			make("option", { value: "12", textContent: t("1 month per step") }),
		),
		pile = make("input", { type: "checkbox" }),
		play = make("button", { type: "button", className: "play", textContent: t("▶ Play"), ariaPressed: "false" }),
		news = make("p", { className: "news", role: "status", textContent: t("Loading…") }),
		scale = make(
			"div",
			{ className: "ticks" },
			...[0, 30, 70, 150, 300, 700].map((km) => {
				const e = make("span", { textContent: km === 700 ? "700 km" : String(km) });
				e.style.insetInlineStart = `${depthAt(km) * 100}%`;
				return e;
			}),
		),
		bar = make("div", { className: "bar" }),
		clock = make("div", { id: "clock", hidden: true }),
		info = make("div", { id: "info", hidden: true }),
		dir = document.dir === "rtl" || ["ar", "fa", "he", "ur"].includes(lang) ? "left" : "right";
	bar.style.background = `linear-gradient(to ${dir}, ${STOPS.map(([k, c]) => `rgb(${c}) ${k * 100}%`).join()})`;
	const panel = buildPanel(
		t("World earthquakes"),
		t,
		make("p", {}, count, news),
		head("Period", years),
		make("div", { className: "two" }, y0, y1),
		make("div", { className: "row" }, play, unit),
		make("label", {}, pile, t("Cumulative")),
		make("label", {}, t("Speed"), speed, speeds),
		head("Magnitude", mags),
		make("div", { className: "two" }, m0, m1),
		head("Depth (color)"),
		bar,
		scale,
		make(
			"details",
			{},
			make("summary", { textContent: t("Display") }),
			head("Sphere size", sizes),
			size,
			head("Opacity of small earthquakes", faints),
			faint,
			head("Earth transparency", glasses),
			glass,
			make("p", { textContent: t("E ∝ 10$1, so radius ∝ 10$2. Two magnitudes up = 10× radius (1000× energy).", "^1.5M", "^0.5M") }),
		),
		make("p", {
			textContent: `${t("Click an earthquake for details. Play steps through the period range by year or month (Esc to stop). Tilt (right-drag / two fingers) to see hypocenter depth in 3D.")} ${t("Source: $1", "U.S. Geological Survey, ANSS ComCat")}`,
		}),
	);
	panel.classList.add("rich", "quakes");
	document.body.append(clock, info);

	// ───────── 順に見せる ─────────
	const run = { on: false, at: FIRST, last: 0, frame: 0 };
	let tags: { q: number; i: number; el: HTMLElement }[] = [];
	const span = (): [number, number] => {
			const a = Math.min(+y0.value, +y1.value),
				b = Math.max(+y0.value, +y1.value);
			return [a, b + 1];
		},
		step = (): number => 1 / +unit.value,
		counted = (): void => {
			let n = 0,
				big = 0,
				all = 0;
			layers.forEach((l, q) => {
				all += l.n;
				for (let i = 0; i < l.n; i++)
					if (balls.shown(q, i)) {
						n++;
						if (i >= l.n - l.big) big++;
					}
			});
			count.textContent = all
				? `${t("Showing $1 ##count", num(n))} ${t("(of which $1 spheres above M6) / $2 total", num(big), num(all))}`
				: "";
		},
		/** 順に見せる間、M7.5 以上の大きい 3 つに札を立てる */
		retag = (): void => {
			for (const { el } of tags) el.remove();
			tags = [];
			if (!run.on) return;
			const found: [number, number, number][] = [];
			layers.forEach((l, q) => {
				for (let i = l.n - l.big; i < l.n; i++)
					if (l.at[i * 6 + 3] >= 7.5 && balls.shown(q, i)) found.push([l.at[i * 6 + 3], q, i]);
			});
			for (const [m, q, i] of found.sort((a, b) => b[0] - a[0]).slice(0, 3)) {
				const l = layers[q],
					el = make(
						"div",
						{ className: "quake" },
						make("b", { textContent: `M${m.toFixed(1)}` }),
						` ${date(l.time[i]).slice(0, 10)}`,
						make("small", {
							textContent: `${l.place.get(i) ?? place(l, i)} ${t("Depth $1 km", Math.round(l.at[i * 6 + 4]))}`,
						}),
					);
				document.body.append(el);
				tags.push({ q, i, el });
			}
		},
		/** 札を、地図の今のコマの場所へ。重なる札は、上へ積む */
		follow = (): void => {
			const placed: DOMRect[] = [];
			for (const { q, i, el } of tags) {
				const s = balls.where(q, i);
				el.hidden = !s;
				if (!s) continue;
				el.style.left = `${s.x}px`;
				el.style.top = `${s.y - 14}px`;
				let r = el.getBoundingClientRect();
				for (const p of placed)
					if (r.left < p.right + 4 && r.right > p.left - 4 && r.top < p.bottom + 4 && r.bottom > p.top - 4) {
						el.style.top = `${parseFloat(el.style.top) - (r.bottom - p.top + 6)}px`;
						r = el.getBoundingClientRect();
					}
				placed.push(r);
			}
		};
	let later = 0;
	const show = (): void => {
		const [a, b] = span(),
			low = Math.min(+m0.value, +m1.value),
			high = Math.max(+m0.value, +m1.value);
		run.at = Math.min(Math.max(run.at, a), b - step());
		look.years = run.on ? [pile.checked ? a : run.at - 1e-6, run.at + step() - 1e-6] : [a, b];
		look.mag = [low - 1e-4, high >= 9.5 ? 99 : high + 1e-4];
		look.size = 10 ** +size.value;
		look.faint = +faint.value;
		if (look.clear !== +glass.value) clear.set(0.8 * (look.clear = +glass.value));
		years.textContent = b - a === 1 ? t("$1 ##year", a) : t("$1–$2 ##years", a, b - 1);
		mags.textContent = t("M$1–$2", low.toFixed(1), high >= 9.5 ? "" : high.toFixed(1));
		sizes.textContent = t("×$1 (M6 radius $2 km)", look.size.toFixed(look.size < 1 ? 2 : 1), Math.round(15 * look.size));
		faints.textContent = `${Math.round(look.faint * 100)}%`;
		glasses.textContent = `${Math.round(look.clear * 100)}%`;
		speeds.textContent = t(step() === 1 ? "$1 years/s" : "$1 months/s", speed.value);
		clock.hidden = !run.on;
		if (run.on) {
			const y = Math.floor(run.at + 1e-6),
				month = Math.round((run.at - y) * 12);
			clock.replaceChildren(
				step() === 1
					? t("$1 ##year", y)
					: new Date(Date.UTC(y, month)).toLocaleDateString(lang, { year: "numeric", month: "long", timeZone: "UTC" }),
				make("small", {
					textContent: pile.checked
						? t("Cumulative since $1", a)
						: t(step() === 1 ? "Earthquakes this year" : "Earthquakes this month"),
				}),
			);
		}
		info.hidden = true;
		retag();
		// 数えるのは 150 万件＝続けて動かす間は、間を空ける
		later ||= window.setTimeout(() => {
			later = 0;
			counted();
		}, 250);
		globe.redraw();
	};
	const tick = (now: number): void => {
			run.frame = requestAnimationFrame(tick);
			if (now - run.last < 1000 / +speed.value) return;
			run.last = now;
			const [a, b] = span();
			run.at += step();
			if (run.at >= b - 1e-6) run.at = a;
			show();
		},
		setPlay = (on: boolean): void => {
			cancelAnimationFrame(run.frame);
			run.on = on;
			play.ariaPressed = String(on);
			play.textContent = t(on ? "■ Stop" : "▶ Play");
			if (on) {
				run.at = span()[0];
				run.last = performance.now();
				run.frame = requestAnimationFrame(tick);
			}
			show();
		};
	play.onclick = () => setPlay(!run.on);
	panel.addEventListener("input", show);
	addEventListener("keydown", (e) => {
		if (e.key !== "Escape") return;
		info.hidden = true;
		if (run.on) setPlay(false);
	});
	globe.on("frame", follow);
	globe.on("move", () => void (info.hidden = true));

	// ───────── 押した地震 ─────────
	globe.claim((x, y) => {
		const hit = balls.pick(x, y);
		info.hidden = !hit;
		if (!hit) return;
		const [q, i] = hit,
			l = layers[q],
			[, , , m, deep] = l.at.subarray(i * 6, i * 6 + 6),
			dot = make("i", {});
		dot.style.background = `rgb(${depthColor(deep)})`;
		info.replaceChildren(
			make("b", { textContent: `M${m.toFixed(1)}` }),
			" ",
			dot,
			t("Depth $1 km", deep.toFixed(1)),
			...[l.place.get(i), `${date(l.time[i])} UTC`, `${date(l.time[i], 9)} JST`, place(l, i)]
				.filter((s) => s)
				.map((textContent) => make("div", { textContent: textContent! })),
		);
		info.style.left = `${Math.min(x + 12, innerWidth - 230)}px`;
		info.style.top = `${Math.min(y - 20, innerHeight - 130)}px`;
	});

	// ───────── データ ─────────
	const worker = new Worker(new URL("./quakes.worker.ts", import.meta.url), { type: "module" }),
		own = new URLSearchParams(location.search).get("data"),
		say = (m: Msg): string =>
			t(m.key, ...(m.args ?? []).map((a) => (typeof a === "object" ? say(a) : typeof a === "number" ? num(a) : a))),
		notes: (Msg | null)[] = [],
		tell = (...more: string[]): void =>
			news.replaceChildren(...[...notes.flatMap((m) => (m ? [say(m)] : [])), ...more].map((s) => make("span", { textContent: s })));
	worker.onmessage = ({ data: a }: MessageEvent<Answer>) => {
		if (a.type === "progress") {
			notes[a.q] = a.msg;
			tell();
		} else if (a.type === "part") {
			let big = 0;
			while (big < a.n && a.at[(a.n - 1 - big) * 6 + 3] > BIG) big++;
			layers[a.q] = { ...a, big };
			balls.put(a.q, layers[a.q]);
			show();
		} else {
			worker.terminate();
			notes.forEach((m, q) => void (m?.keep || (notes[q] = null)));
			if (a.type === "error") tell(a.message);
			else tell(...(a.skipped.length ? [t("Could not read: $1 (reload to retry)", a.skipped.join(t(", ##list separator")))] : []));
			Object.assign(window, { quakesReady: true });
		}
	};
	worker.onerror = (e) => tell(e.message);
	worker.postMessage({ srcs: own ? [new URL(own, location.href).href] : [`${HOME}archive.geopbf`, { usgs: `${HOME}archive.json` }] });
	show();
	Object.assign(window, { balls });
}
void startPage("quakes.json", { card: false, planets: false, photo: false, view: { lon: 165, lat: 18, zoom: 2.8 } }, quakes);
