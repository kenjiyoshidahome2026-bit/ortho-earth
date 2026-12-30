// 隅田川の花火（v2 の /fireworks/）：実寸の花火が、手前のビルとスカイツリーの後ろに隠れる。号数・種類・色を選び、打ち上げか連発。
import { make } from "../../part/index.ts";
import { buildPanel, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { COLORS, KINDS, SHELLS, Show } from "./shells.ts";
import { Sparks } from "./sparks.ts";
import "../rich.css";
import "./fireworks.css";

/** 桜橋のすぐ下流 */
const SITE = [139.8065, 35.7195] as const,
	/** 南南東から。スカイツリーが花火の手前に立つ */ VIEW = { lon: 139.8092, lat: 35.7138, zoom: 15.4, pitch: 63, bearing: 340 };

function fireworks({ globe, t }: Page): void {
	globe.setLight(false);
	globe.setTheme("dark");
	const show = new Show(),
		veil = new Sparks(globe.brush, SITE[0], SITE[1], show),
		clock = (): number => performance.now() / 1000;
	globe.addExtra({ veil });
	let frame = 0;
	const run = (): void => {
		show.step(clock());
		globe.redraw();
		frame = show.busy ? requestAnimationFrame(run) : 0;
	};

	let go = 10,
		kind = "kiku",
		color = -1,
		count = 0,
		timer = 0;
	const total = make("span"),
		launch = (g = go, k = kind): void => {
			show.launch(clock(), g, k, color < 0 ? undefined : color);
			total.textContent = t("Launched: $1", ++count);
			frame ||= requestAnimationFrame(run);
		},
		any = <T>(l: T[]): T => l[Math.floor(Math.random() * l.length)],
		volley = (): void => {
			launch(any(SHELLS).go, any(KINDS).key);
			timer = window.setTimeout(volley, 900 + Math.random() * 1600);
		},
		setAuto = (on: boolean): void => {
			clearTimeout(timer);
			timer = 0;
			auto.ariaPressed = String(on);
			auto.textContent = t(on ? "Stop" : "Auto");
			if (on) volley();
		},
		auto = make("button", { type: "button", textContent: t("Auto"), ariaPressed: "false", onclick: () => setAuto(!timer) });
	/** 1 つを選ぶ並び */
	const choice = <T>(name: string, now: T, items: [T, (b: HTMLButtonElement) => void][], set: (v: T) => void): HTMLElement[] => {
		const all = items.map(([v, dress]) => {
			const b = make("button", {
				type: "button",
				ariaPressed: String(v === now),
				onclick: () => {
					for (const o of all) o.ariaPressed = String(o === b);
					set(v);
				},
			});
			dress(b);
			return b;
		});
		return [make("h2", { textContent: t(name) }), make("div", { className: "row pick" }, ...all)];
	};
	total.textContent = t("Launched: $1", 0);
	buildPanel(
		t("Fireworks over Sumida"),
		t,
		make("p", { textContent: t("Real size. A 10-inch shell opens about 320 m wide at 330 m up.") }),
		make(
			"div",
			{ className: "row" },
			make("button", { type: "button", className: "fire", textContent: t("Launch"), onclick: () => launch() }),
			auto,
			make("button", {
				type: "button",
				textContent: t("Clear"),
				onclick: () => {
					setAuto(false);
					show.clear();
					globe.redraw();
				},
			}),
		),
		...choice(
			"Shell",
			go,
			SHELLS.map((s) => [s.go, (b) => b.append(t("$1-go", s.go), make("small", { textContent: `⌀${s.diam} m` }))]),
			(v) => (go = v),
		),
		...choice(
			"Type",
			kind,
			KINDS.map((k) => [k.key, (b) => (b.textContent = t(k.name))]),
			(v) => (kind = v),
		),
		...choice(
			"Colour",
			color,
			[-1, ...COLORS.keys()].map((i) => [
				i,
				(b) => {
					b.className = "sw";
					b.ariaLabel = i < 0 ? t("Random") : `${t("Colour")} ${i + 1}`;
					b.style.background =
						i < 0 ? "conic-gradient(#f55, #fd5, #5e6, #5af, #f5f, #f55)" : `rgb(${COLORS[i].map((c) => c * 255).join()})`;
				},
			]),
			(v) => (color = v),
		),
		make(
			"div",
			{ className: "row" },
			make("button", { type: "button", textContent: t("Back to the river"), onclick: () => void globe.flyTo(VIEW) }),
		),
		make("p", {}, total),
	).classList.add("rich", "fireworks");
	addEventListener("keydown", (e) => {
		if (e.key !== " " || (e.target as Element).closest?.("input,textarea,button")) return;
		e.preventDefault();
		launch();
	});
	Object.assign(window, { fireworksReady: true, show, launch });
	// 最初の 1 発は、地図が出てから
	const off = globe.on("idle", () => {
		off();
		if (!count) launch(10);
	});
}
void startPage("fireworks.json", { card: false, planets: false, photo: false, view: VIEW }, fireworks);
