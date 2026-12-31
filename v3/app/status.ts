// 計器の盤（HUD・設定か H で出す）：方位の帯、今見ている所と目の高さ、直近 60 秒の描画の様子。出している間だけ測り、地図は起こさない。
import "./status.css";
import type { Globe } from "../src/globe.ts";
import { byId } from "../src/bodies.ts";
import { wholeZoom } from "../src/math.ts";
import { make } from "../kit/make.ts";

/** 字を直す間・測る間・残す長さ（ms） */
const READ_MS = 100,
	SAMPLE_MS = 500,
	SPAN_MS = 60e3,
	/** これより空いたら、続けて描いていたとは数えない */ GAP_MS = 1500;
/** 帯の 1 度（px） */
const PER_DEG = 2;

/** 方位 0〜359 */
export const heading = (bearing: number): number => ((Math.round(bearing) % 360) + 360) % 360;
/** "35.68124° N 139.76713° E"。寄るほど細かく。zoom＝その星 1 周が 256 px の目盛り */
export function place(lon: number, lat: number, zoom: number): string {
	const d = zoom >= 13 ? 5 : zoom >= 7 ? 3 : 2,
		one = (v: number, [a, b]: string): string => {
			const s = Math.abs(v).toFixed(d);
			return `${s}° ${v < 0 && +s ? b : a}`;
		};
	return `${one(lat, "NS")}  ${one(lon, "EW")}`;
}
/** 高さ：10 km までは m、その上は km、0.1 天文単位からは au */
export function height(m: number, lang: string): string {
	const n = (v: number, d: number): string => v.toLocaleString(lang, { minimumFractionDigits: d, maximumFractionDigits: d }),
		k = Math.abs(m);
	return k < 1e4 ? `${n(m, 0)} m` : k < 1.495978707e10 ? `${n(m / 1e3, k < 1e5 ? 1 : 0)} km` : `${n(m / 1.495978707e11, 2)} au`;
}

/** 続けて描いているコマの速さ。止まっている間（地図は、変わる物が無ければ描かない）は数えない */
export class Meter {
	private last = 0;
	private chained = false;
	private sum = 0;
	private n = 0;
	/** 1 コマ描いた時 */
	frame(now: number): void {
		const ms = now - this.last;
		if (this.chained && ms < GAP_MS) {
			this.sum += ms;
			this.n++;
		}
		this.last = now;
		this.chained = false;
	}
	/** そのコマの終わりに、次のコマも頼んであるか */
	next(running: boolean): void {
		this.chained = running;
	}
	/** 前に読んでからの fps。続けて描いていなければ null */
	take(): number | null {
		const v = this.n > 1 ? (1000 * this.n) / this.sum : null;
		this.sum = this.n = 0;
		return v;
	}
}

export interface Sample {
	at: number;
	v: (number | null)[];
}
/** 直近 span ms の記録 */
export class History {
	list: Sample[] = [];
	readonly span: number;
	constructor(span = SPAN_MS) {
		this.span = span;
	}
	add(s: Sample): void {
		this.list.push(s);
		while (this.list[0].at < s.at - this.span) this.list.shift();
	}
	/** i 番の値の一番小さい物と大きい物。1 つも無ければ null */
	range(i: number): [number, number] | null {
		const l = this.list.flatMap((s) => s.v[i] ?? []);
		return l.length ? [Math.min(...l), Math.max(...l)] : null;
	}
	/** その時刻に一番近い記録 */
	near(at: number): Sample | null {
		return this.list.reduce<Sample | null>((a, b) => (a && Math.abs(a.at - at) <= Math.abs(b.at - at) ? a : b), null);
	}
	/** 折れ線（SVG の d）。値の無い所と、測っていなかった間は切る。上の端＝top */
	line(i: number, now: number, w: number, h: number, top: number): string {
		let d = "",
			on = false,
			before = -Infinity;
		for (const { at, v } of this.list) {
			const y = v[i];
			if (y === null) {
				on = false;
				continue;
			}
			const p = `${(w * (1 - (now - at) / this.span)).toFixed(1)} ${(h * (1 - Math.min(y / top, 1))).toFixed(1)}`;
			on &&= at - before < 4 * SAMPLE_MS;
			d += on ? `L${p}` : `M${p}h0`;
			on = true;
			before = at;
		}
		return d;
	}
}

/** 目盛りの上の端は、少なくとも floor。low＝悪いのは低い方（fps） */
interface Plot {
	key: string;
	name: string;
	unit: string;
	digits: number;
	floor: number;
	low?: boolean;
}
const PLOTS: Plot[] = [
	{ key: "fps", name: "FPS", unit: "", digits: 0, floor: 60, low: true },
	{ key: "gpu_ms", name: "GPU", unit: "ms", digits: 1, floor: 16.7 },
	{ key: "map_mb", name: "Memory", unit: "MB", digits: 0, floor: 100 },
	{ key: "js_mb", name: "Memory JS", unit: "MB", digits: 0, floor: 100 },
	{ key: "loading", name: "Loading", unit: "", digits: 0, floor: 10 },
	{ key: "missed", name: "Failures", unit: "", digits: 0, floor: 5 },
];
type Heap = { memory?: { usedJSHeapSize: number } };

/** 盤を組む。changed＝グラフを開いた（true）・畳んだ（false）・盤を閉じた（null） */
export function buildStatus(
	box: HTMLElement,
	globe: Globe,
	words: Record<string, string>,
	lang: string,
	open: boolean,
	changed: (how: boolean | null) => void,
): void {
	const t = (s: string): string => words[s] ?? s,
		out = (): HTMLOutputElement => {
			const o = make("output");
			o.ariaLive = "off";
			return o;
		},
		set = (e: HTMLElement, s: string): void => {
			if (e.textContent !== s) e.textContent = s;
		};
	const shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") });
	// 方位の帯：−240〜360 度を並べ、横へずらす
	const strip = make("i"),
		dial = out();
	for (let a = -240; a <= 360; a += 30) {
		const h = heading(a),
			name = ({ 0: "N", 90: "E", 180: "S", 270: "W" } as Record<number, string>)[h];
		const b = make("b", { textContent: name ?? String(h), className: h === 0 ? "main north" : name ? "main" : "" });
		b.style.left = `${(a + 240) * PER_DEG}px`;
		strip.append(b);
	}
	const where = out(),
		copyAt = make("button", { type: "button", className: "copy", textContent: t("Copy") });
	const cell = (name: string, wide = false): [HTMLElement, HTMLElement] => {
		const v = make("dd");
		return [make("div", { className: wide ? "wide" : "" }, make("dt", { textContent: t(name) }), v), v];
	};
	const [landBox, land] = cell("Elevation"),
		[eyeBox, eye] = cell("Eye altitude"),
		[tiltBox, tilt] = cell("Tilt"),
		[sunBox, sun] = cell("Sun altitude"),
		[timeBox, time] = cell("Date and time", true),
		[mouseBox, mouse] = cell("Pointer", true);
	mouseBox.hidden = true;
	const heap = (performance as Heap).memory,
		plots = PLOTS.map((p, i) => ({ ...p, i }))
			.filter((p) => p.key !== "js_mb" || heap)
			.map((p) => {
				const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"),
					path = document.createElementNS("http://www.w3.org/2000/svg", "path");
				svg.append(path);
				svg.ariaHidden = "true";
				const value = out(),
					peak = make("small"),
					hair = make("u", { hidden: true }),
					chart = make("div", { className: "chart" }, svg, hair);
				return {
					...p,
					path,
					value,
					peak,
					hair,
					chart,
					row: make("div", { className: "plot" }, make("span", {}, p.name.split(" ").map(t).join(" "), peak), value, chart),
				};
			});
	const brief = out(),
		list = make("div", { className: "plots" }, ...plots.map((p) => p.row)),
		ago = make("span"),
		copyLog = make("button", { type: "button", className: "copy", textContent: t("Copy") }),
		more = make(
			"details",
			{ open },
			make("summary", {}, t("Performance"), brief),
			list,
			make("div", { className: "foot" }, ago, copyLog),
		);
	box.replaceChildren(
		make("div", { className: "head" }, make("div", { className: "tape" }, strip), dial, shut),
		make("div", { className: "where" }, where, copyAt),
		make("dl", {}, landBox, eyeBox, tiltBox, sunBox, timeBox, mouseBox),
		more,
	);

	const target = document.getElementById("globe")!,
		stamp = new Intl.DateTimeFormat(lang, {
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			timeZoneName: "short",
		});
	let at: [number, number] | null = null,
		wait: ReturnType<typeof setTimeout> | 0 = 0;
	const turn = (): void => {
		strip.style.transform = `translateX(${-(((((globe.view.bearing + 180) % 360) + 360) % 360) - 180 + 240) * PER_DEG}px)`;
	};
	const read = (): void => {
		wait = 0;
		if (box.hidden) return;
		const v = globe.view,
			own = v.zoom - wholeZoom(byId.get(globe.body)!.a),
			/* zoom は地球の目盛り＝1 度の見え方と網の粗さは、星の大きさの分を引いて決める */ flat = globe.flat,
			h = (m: number | null): string => (m === null ? "–" : height(m, lang)),
			deg = (n: number): string => `${n.toLocaleString(lang, { maximumFractionDigits: 0 }).replace(/^-0$/, "0")}°`;
		turn();
		set(dial, `${String(heading(v.bearing)).padStart(3, "0")}°`);
		set(where, place(v.lon, v.lat, own));
		const rough = own < 5;
		set(land, rough ? "–" : h(globe.heightAt([v.lon, v.lat]))); // 引いた所の網は粗すぎて、その地点の標高にならない
		set(eye, h(globe.altitude));
		set(tilt, deg(v.pitch));
		const s = globe.sunAltitude;
		set(sun, s === null ? "–" : deg(s));
		set(time, stamp.format(globe.time));
		const p = at && !flat ? globe.unproject(...at) : null;
		if (at) {
			mouseBox.hidden = false;
			set(mouse, p ? place(p[0], p[1], own) + (rough ? "" : `  ${h(globe.heightAt([p[0], p[1]]))}`) : "–");
		}
	};
	const soon = (): void => {
		if (!wait && !box.hidden) wait = setTimeout(read, READ_MS);
	};

	const meter = new Meter(),
		log = new History();
	let frames = globe.stats.frames,
		over: number | null = null,
		was = false;
	globe.on("frame", () => {
		if (box.hidden) return;
		meter.frame(performance.now());
		queueMicrotask(() => meter.next(globe.running));
		soon();
	}); // 次のコマは、この知らせの後で頼まれる
	globe.on("move", () => {
		if (!box.hidden) turn();
	});
	globe.on("sky", soon);
	globe.on("body", soon);
	target.addEventListener(
		"pointermove",
		(e) => {
			if (e.pointerType !== "mouse" || box.hidden) return;
			const r = target.getBoundingClientRect();
			at = [e.clientX - r.left, e.clientY - r.top];
			soon();
		},
		{ passive: true },
	);
	const say = (v: number | null, p: Plot): (Node | string)[] =>
		v === null
			? ["–"]
			: [
					v.toLocaleString(lang, { minimumFractionDigits: p.digits, maximumFractionDigits: p.digits }),
					...(p.unit ? [make("small", { textContent: p.unit })] : []),
				];
	const draw = (): void => {
		const now = log.list.at(-1),
			fps = now?.v[0] ?? null;
		set(brief, more.open ? "" : fps === null ? "" : `${Math.round(fps)} fps`);
		if (!now || !more.open) return;
		const w = plots[0].chart.clientWidth,
			tall = plots[0].chart.clientHeight,
			one = over === null ? now : log.near(now.at - log.span * (1 - over))!,
			x = w * (1 - (now.at - one.at) / log.span);
		for (const p of plots) {
			const r = log.range(p.i),
				top = Math.max(p.floor, (r?.[1] ?? 0) * 1.1);
			p.path.setAttribute("d", log.line(p.i, now.at, w, tall, top));
			p.value.replaceChildren(...say(one.v[p.i], p));
			set(p.peak, r ? `${p.low ? "min" : "max"} ${r[p.low ? 0 : 1].toLocaleString(lang, { maximumFractionDigits: p.digits })}` : "");
			p.hair.hidden = over === null;
			p.hair.style.left = `${x.toFixed(1)}px`;
		}
		const back = over === null ? 60 : Math.round((now.at - one.at) / 1000);
		set(ago, `−${t("$1 s").replace("$1", String(back))}`);
	};
	const sample = (): void => {
		if (box.hidden || document.hidden) {
			was = false;
			return;
		}
		if (!was) {
			was = true;
			meter.take();
			frames = globe.stats.frames;
			return;
		} // 出したばかり・頁へ戻ったばかり
		const s = globe.stats,
			m = (performance as Heap).memory,
			fps = meter.take(),
			painted = s.frames !== frames;
		frames = s.frames;
		log.add({
			at: performance.now(),
			v: [fps, fps !== null && painted ? s.gpuMs : null, s.megabytes, m ? m.usedJSHeapSize / 1e6 : null, s.loading, s.missed],
		});
		draw();
	};
	setInterval(sample, SAMPLE_MS);
	new MutationObserver(() => {
		if (!box.hidden) {
			was = false;
			read();
			draw();
		}
	}).observe(box, { attributes: true, attributeFilter: ["hidden"] });

	const point = (e: PointerEvent): void => {
		const r = plots[0].chart.getBoundingClientRect();
		over = e.clientX < r.left - 4 ? null : Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
		draw();
	};
	list.onpointermove = list.onpointerdown = point;
	list.onpointerleave = () => {
		over = null;
		draw();
	};
	more.ontoggle = () => {
		changed(more.open);
		draw();
	};
	const copy = async (b: HTMLButtonElement, text: string): Promise<void> => {
		try {
			await navigator.clipboard.writeText(text);
			b.textContent = t("Copied");
		} catch {
			b.textContent = "×";
		}
		setTimeout(() => {
			b.textContent = t("Copy");
		}, 1500);
	};
	copyAt.onclick = () => {
		const v = globe.view;
		void copy(copyAt, `${v.lat.toFixed(5)}, ${v.lon.toFixed(5)}`);
	};
	let gpu = "?";
	void navigator.gpu.requestAdapter({ powerPreference: "high-performance" }).then(
		(a) => {
			if (a) gpu = [a.info.vendor, a.info.architecture, a.info.description].filter(Boolean).join(" ") || "?";
		},
		() => {},
	);
	copyLog.onclick = () => {
		const s = globe.stats,
			end = log.list.at(-1)?.at ?? 0;
		void copy(
			copyLog,
			[
				`Ortho Earth V3 HUD ${new Date().toISOString()}`,
				location.href,
				navigator.userAgent,
				`GPU ${gpu} / ${innerWidth}x${innerHeight} @${devicePixelRatio} / tiles ${s.tiles}, drawn ${s.drawn}, scale ${s.scale}${s.rich ? ", fine shadows" : ""}`,
				["s", ...PLOTS.map((p) => p.key)].join("\t"),
				...log.list.map((l) =>
					[((l.at - end) / 1000).toFixed(1), ...l.v.map((v, i) => (v === null ? "" : v.toFixed(PLOTS[i].digits)))].join("\t"),
				),
			].join("\n"),
		);
	};
	shut.onclick = () => {
		box.hidden = true;
		changed(null);
		target.focus({ preventScroll: true });
	};
	read();
	sample();
}
