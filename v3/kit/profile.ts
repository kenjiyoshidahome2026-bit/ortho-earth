// 断面図：押した点を結ぶ道のりに沿って標高を読み、グラフにする。標高は画面に出ている地面からではなく、束の細かい段から読む（globe.elevations）。見た目と目盛は v2 と同じ。
import "./panel.css";
import { make } from "./make.ts";
import type { Globe } from "../src/globe.ts";
import type { LonLat } from "../src/math.ts";
import { arc, comma, distText, distance } from "./geodesic.ts";
import { save } from "./shot.ts";
import { Trace } from "./trace.ts";
import type { Words } from "./words.ts";

const LINE = "#c9691e",
	FILL = "rgba(235,153,85,.5)",
	INK = "#2b3b57",
	FAINT = "rgba(43,59,87,.14)",
	HIGH = 194,
	PAD = { l: 48, r: 14, t: 24, b: 22 };
/** 1 度に頼む点の数 */
const LOT = 100;
export interface Sample {
	/** 道のり（m） */ s: number;
	at: LonLat;
	h: number;
}
/** 目盛の刻み：1・2・5 の並びへ切り上げる */
export const nice = (raw: number): number => {
	const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9))),
		m = raw / p;
	return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
};
/** 道のりを同じ間隔で刻む。10 m に 1 つ、120 から 1000 まで。折れる点は間に入れる */
export function walk(verts: LonLat[]): { at: LonLat[]; s: number[]; total: number } {
	const legs = verts.slice(1).map((p, i) => distance(verts[i], p)),
		total = legs.reduce((a, b) => a + b, 0),
		n = Math.min(1000, Math.max(120, Math.ceil(total / 10))),
		at: LonLat[] = [verts[0]],
		s = [0];
	let from = 0;
	legs.forEach((l, i) => {
		if (!l) return;
		const k = Math.max(1, Math.round((n * l) / total));
		arc(verts[i], verts[i + 1], k)
			.slice(1)
			.forEach((p, j) => {
				at.push(p);
				s.push(from + (l * (j + 1)) / k);
			});
		from += l;
	});
	return { at, s, total };
}
/** 縦の目盛：下の端・上の端・刻み。高低差 10 m までは 10 m に広げる */
export function scale(lo: number, hi: number, zero: boolean): { lo: number; hi: number; step: number } {
	const a = zero ? Math.min(0, lo) : lo,
		b = Math.max(hi, a + 10),
		step = nice((b - a) / 5),
		low = Math.floor(a / step) * step;
	return { lo: low, hi: Math.ceil(Math.max(b, low + step) / step) * step, step };
}
const num = (v: number): string => comma(Math.round(v * 100) / 100);

export function profile(globe: Globe, el: HTMLElement, t: Words, say: (s: string) => void, close: () => void): { destroy(): void } {
	const text = make("output"),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
		chart = make("canvas", { tabIndex: 0, ariaLabel: t("Elevation profile") }),
		base = make(
			"select",
			{ ariaLabel: t("Lowest") },
			make("option", { value: "low", textContent: t("Lowest") }),
			make("option", { value: "zero", textContent: "0 m" }),
		);
	const picture = make("button", { type: "button", textContent: t("Save graph") }),
		route = make("button", { type: "button", textContent: t("Save route") }),
		clear = make("button", { type: "button", textContent: t("Clear") });
	const graph = make("div", { className: "graph" }, chart, make("div", { className: "acts" }, base, picture, route, clear)),
		box = make("div", { className: "kit-bar profile" }, text, shut, graph);
	chart.setAttribute("role", "img");
	let samples: Sample[] = [],
		total = 0,
		want = 0,
		hover = -1,
		run = 0,
		dead = false;
	const reset = (): void => {
		run++;
		samples = [];
		total = want = 0;
		hover = -1;
	};
	const trace = new Trace(globe, el, {
		look: { line: LINE, dot: "#fff" },
		close,
		changed() {
			const { verts, done, shown } = trace;
			graph.hidden = !done;
			box.classList.toggle("open", done);
			if (done) {
				if (!want) void read();
				return;
			}
			if (want) reset();
			const l = shown.reduce((n, p, i) => (i ? n + distance(shown[i - 1], p) : 0), 0);
			text.replaceChildren(
				...(shown.length > 1 ? [make("b", { textContent: distText(l) })] : []),
				make("span", { textContent: t(verts.length ? "Click to add a vertex, double-click to finish" : "Click to start a route") }),
			);
		},
		over(pen) {
			const s = samples[hover];
			if (s) pen.dot(s.at, 6, LINE);
		},
	});
	/** 道のりに沿って読む。頼みは並べて出し、届いた分から描く */
	async function read(): Promise<void> {
		const me = ++run,
			w = walk(trace.verts),
			got: (number | undefined)[] = new Array(w.at.length);
		total = w.total;
		want = w.at.length;
		samples = [];
		hover = -1;
		plot();
		let from = 0,
			wrong = "";
		const next = async (): Promise<void> => {
			while (from < want && me === run && !dead) {
				const a = from;
				from += LOT;
				const h = await globe.elevations(w.at.slice(a, a + LOT), total / want).catch((e: Error) => {
					wrong = e.message;
					return null;
				});
				if (me !== run || dead) return;
				h?.forEach((v, i) => {
					got[a + i] = v;
				});
				samples = w.at.flatMap((at, i) => (got[i] === undefined ? [] : [{ s: w.s[i], at, h: got[i]! }]));
				plot();
			}
		};
		await Promise.all([next(), next(), next()]);
		if (wrong && me === run && !dead) say(wrong);
	}
	const sizes = (): { w: number; pw: number; ph: number } => {
		const w = Math.max(200, chart.clientWidth);
		return { w, pw: w - PAD.l - PAD.r, ph: HIGH - PAD.t - PAD.b };
	};
	function plot(): void {
		if (graph.hidden) return;
		const { w, pw, ph } = sizes(),
			k = Math.min(devicePixelRatio || 1, 2),
			g = chart.getContext("2d")!;
		chart.width = Math.round(w * k);
		chart.height = Math.round(HIGH * k);
		g.setTransform(k, 0, 0, k, 0, 0);
		g.fillStyle = "#fff";
		g.fillRect(0, 0, w, HIGH); // 保存した絵が透けないよう、地を塗る
		picture.disabled = route.disabled = samples.length < want;
		const wait = samples.length < want ? t("Sampling elevation… $1/$2", samples.length, want) : "";
		if (samples.length < 2) {
			text.textContent = wait;
			return;
		}
		let min = Infinity,
			max = -Infinity;
		for (const { h } of samples) {
			min = Math.min(min, h);
			max = Math.max(max, h);
		}
		const y = scale(min, max, base.value === "zero"),
			km = total / 1000,
			xs = nice(km / Math.max(2, Math.min(6, pw / 70))),
			X = (s: number): number => PAD.l + (s / total) * pw,
			Y = (h: number): number => PAD.t + (1 - (h - y.lo) / (y.hi - y.lo)) * ph;
		g.font = "11px system-ui, sans-serif";
		g.fillStyle = INK;
		g.strokeStyle = FAINT;
		g.lineWidth = 1;
		g.textAlign = "right";
		g.textBaseline = "middle";
		for (let v = y.lo; v <= y.hi + y.step / 2; v += y.step) {
			g.beginPath();
			g.moveTo(PAD.l, Y(v));
			g.lineTo(PAD.l + pw, Y(v));
			g.stroke();
			g.fillText(num(v), PAD.l - 5, Y(v));
		}
		g.textAlign = "center";
		g.textBaseline = "top";
		for (let v = 0; v <= km + 1e-9; v += xs) if (X(v * 1000) < w - 44) g.fillText(num(v), X(v * 1000), PAD.t + ph + 5);
		g.textAlign = "left";
		g.fillText("(m)", 4, 3);
		g.textAlign = "right";
		g.fillText("(km)", w - 3, PAD.t + ph + 5);
		g.beginPath();
		samples.forEach((p) => g.lineTo(X(p.s), Y(p.h)));
		g.strokeStyle = LINE;
		g.lineWidth = 1.5;
		g.lineJoin = "round";
		g.stroke();
		g.lineTo(X(samples.at(-1)!.s), Y(y.lo));
		g.lineTo(X(samples[0].s), Y(y.lo));
		g.closePath();
		g.fillStyle = FILL;
		g.fill();
		g.strokeStyle = INK;
		g.lineWidth = 1;
		g.strokeRect(PAD.l, PAD.t, pw, ph);
		const s = samples[hover];
		if (s) {
			const x = X(s.s),
				left = x < PAD.l + pw / 2;
			g.setLineDash([3, 3]);
			g.beginPath();
			g.moveTo(x, PAD.t);
			g.lineTo(x, PAD.t + ph);
			g.stroke();
			g.setLineDash([]);
			g.beginPath();
			g.arc(x, Y(s.h), 3.5, 0, 7);
			g.fillStyle = LINE;
			g.fill();
			g.fillStyle = INK;
			g.textAlign = left ? "left" : "right";
			g.textBaseline = "bottom";
			g.fillText(`${(s.s / 1000).toFixed(2)} km  ${comma(Math.round(s.h))} m`, x + (left ? 6 : -6), PAD.t - 4);
		}
		text.textContent = [
			t("Length $1", distText(total)),
			t("Min $1m / Max $2m", comma(Math.round(min)), comma(Math.round(max))),
			t("V-exag. ≈$1:1", comma(Math.max(1, Math.round(total / pw / ((y.hi - y.lo) / ph))))),
			wait,
		]
			.filter(Boolean)
			.join("　");
	}
	const point = (i: number): void => {
		const v = samples.length ? Math.min(samples.length - 1, i) : -1;
		if (v !== hover) {
			hover = v;
			plot();
			trace.draw();
		}
	};
	const seek = (e: PointerEvent): void => {
		const s = ((e.clientX - chart.getBoundingClientRect().left - PAD.l) / sizes().pw) * total;
		let best = 0;
		samples.forEach((p, i) => {
			if (Math.abs(p.s - s) < Math.abs(samples[best].s - s)) best = i;
		});
		point(best);
	};
	chart.onpointermove = chart.onpointerdown = seek;
	chart.onpointerleave = (e) => {
		if (e.pointerType !== "touch") point(-1);
	};
	chart.onkeydown = (e) => {
		const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
		if (d) {
			e.preventDefault();
			point(Math.max(0, hover + d * (e.shiftKey ? 10 : 1)));
		}
	};
	base.onchange = plot;
	shut.onclick = close;
	clear.onclick = () => {
		reset();
		trace.clear();
		trace.changed();
	};
	picture.onclick = () => {
		hover = -1;
		plot();
		chart.toBlob((b) => {
			if (b) save(b, "profile.png");
		});
	};
	route.onclick = () =>
		save(
			new Blob(
				[
					JSON.stringify({
						type: "FeatureCollection",
						features: [
							{
								type: "Feature",
								properties: { length_m: Math.round(total) },
								geometry: {
									type: "LineString",
									coordinates: samples.map((p) => [+p.at[0].toFixed(7), +p.at[1].toFixed(7), +p.h.toFixed(1)]),
								},
							},
						],
					}),
				],
				{ type: "application/geo+json" },
			),
			"route.geojson",
		);
	const watch = new ResizeObserver(() => plot());
	watch.observe(box);
	document.body.append(box);
	trace.changed();
	return {
		destroy() {
			dead = true;
			watch.disconnect();
			trace.destroy();
			box.remove();
		},
	};
}
