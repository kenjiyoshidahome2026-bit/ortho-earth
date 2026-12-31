// 日影：建物と地形の影を、地面から決まった高さの面で測って地図に貼る。日影図＝冬至の 8〜16 時（真太陽時）に影になる時間の段・その時刻の影。段と色と測る高さは v2 と同じ。
import "./panel.css";
import { make } from "./make.ts";
import { metersPerPixel } from "../src/camera.ts";
import type { Globe } from "../src/globe.ts";
import type { LonLat } from "../src/math.ts";
import { Drape } from "./drape.ts";
import { SHADES, addShade, paintShade, solstice, sunNow } from "./field.ts";
import type { Sun } from "./field.ts";
import { fieldOf } from "./surface.ts";
import type { Words } from "./words.ts";

/** 測れる zoom・測る範囲の半分の限り（m）・外の建物の影も入るように広げる分・升の限り */
const FROM = 15,
	HALF = [150, 1500],
	MORE = 300,
	CELLS = matchMedia("(pointer: coarse)").matches ? 1024 : 2048,
	STEP = 0.25;
const local = (t: Date): string => new Date(+t - t.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export function shade(globe: Globe, el: HTMLElement, t: Words, say: (s: string) => void, close: () => void): { destroy(): void } {
	const pick = (name: string, l: [string, string][], v = l[0][0]) => {
		const s = make("select", { ariaLabel: t(name) }, ...l.map(([value, textContent]) => make("option", { value, textContent })));
		s.value = v;
		return s;
	};
	const text = make("output"),
		mode = pick("Sun & shadow", [
			["hours", t("Shadow hours")],
			["now", t("Shadow now")],
		]),
		when = make("input", { type: "datetime-local", ariaLabel: t("Time"), value: local(new Date(globe.time)) }),
		plane = pick(
			"Plane height",
			["1.5", "4", "6.5"].map((v) => [v, `${t("Plane height")} ${v} m`]),
			"4",
		);
	const run = make("button", { type: "button", textContent: t("Compute") }),
		clear = make("button", { type: "button", textContent: t("Clear") }),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("Close") }),
		key = make(
			"div",
			{ className: "shades" },
			...SHADES.map(([r, g, b], i) => {
				const c = make("i", { ariaHidden: "true" });
				c.style.background = `rgb(${r} ${g} ${b})`;
				return make("span", {}, c, t("$1 h+", i + 1));
			}),
		);
	const box = make("div", { className: "kit-bar shade" }, mode, when, plane, run, clear, shut, text, key);
	let drape: Drape | null = null,
		busy = false,
		dead = false;
	const wipe = (): void => {
			drape?.destroy();
			drape = null;
			clear.hidden = key.hidden = true;
			text.textContent = "";
		},
		show = (): void => {
			when.hidden = mode.value !== "now";
			wipe();
		};
	async function compute(): Promise<void> {
		const { lon, lat, zoom } = globe.view,
			at: LonLat = [lon, lat];
		if (busy) return;
		if (zoom < FROM) {
			text.textContent = t("Zoom in closer (z15+) to compute shadows");
			return;
		}
		const now = mode.value === "now",
			h = +plane.value,
			date = new Date(when.value);
		if (now && isNaN(+date)) {
			when.focus();
			return;
		}
		wipe();
		const suns: Sun[] = now ? [sunNow(at, date)].flatMap((s) => (s ? [s] : [])) : solstice(lat, STEP);
		if (!suns.length) {
			text.textContent = t("The sun is below the horizon");
			return;
		}
		busy = run.disabled = true;
		text.textContent = t("Computing…");
		try {
			const half = Math.min(HALF[1], Math.max(HALF[0], (Math.max(el.clientWidth, el.clientHeight) / 2) * metersPerPixel(zoom))),
				all = half + MORE,
				size = Math.min(CELLS, Math.ceil(4 * all)),
				f = await fieldOf(globe, at, all, size),
				count = new Uint16Array(size * size);
			if (dead) return;
			let last = performance.now();
			for (const s of suns) {
				addShade(f, h, s, count);
				if (performance.now() - last > 30) {
					await new Promise((r) => setTimeout(r));
					last = performance.now();
					if (dead) return;
				}
			}
			const p = paintShade(f, count, now ? 0 : STEP, h, half);
			drape = new Drape(globe, at, all, size, p);
			await drape.ready;
			if (dead) return;
			text.textContent = now ? "" : t("Max $1 h · winter solstice 8–16 (solar time)", +p.most.toFixed(2));
			if (!f.built) text.textContent = t("No buildings here");
			clear.hidden = false;
			key.hidden = now;
		} catch (e) {
			text.textContent = "";
			say((e as Error).message);
		} finally {
			busy = run.disabled = false;
		}
	}
	mode.onchange = show;
	when.oninput = plane.onchange = wipe;
	run.onclick = () => void compute();
	clear.onclick = wipe;
	shut.onclick = close;
	const esc = (e: KeyboardEvent): void => {
			if (e.key !== "Escape" || e.defaultPrevented || e.repeat || document.querySelector("dialog[open], .kit-menu")) return;
			e.preventDefault();
			if (drape) wipe();
			else close();
		},
		off = globe.on("body", close);
	addEventListener("keydown", esc, { capture: true });
	document.body.append(box);
	show();
	return {
		destroy() {
			dead = true;
			removeEventListener("keydown", esc, { capture: true });
			off();
			drape?.destroy();
			box.remove();
		},
	};
}
