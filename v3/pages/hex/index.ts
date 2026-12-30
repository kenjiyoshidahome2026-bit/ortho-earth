// 世界の人口を六角形の柱で（v2 の /globe/hex）：寄ると六角形が細かくなる。自分の点を落とすと、升ごとに数えて柱にする。
import { getPentagons, cellToLatLng, isPentagon } from "h3-js";
import { dataLayers } from "../../data/index.ts";
import type { CellsLayer } from "../../data/index.ts";
import { KINDS, binPoints, resForZoom } from "../../data/cells.ts";
import type { CellKind, CellRes, PointSrc } from "../../data/cells.ts";
import { h3 } from "../../data/h3.ts";
import { make } from "../../part/index.ts";
import { metersPerPixel } from "../../src/camera.ts";
import { buildPanel, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { EDGE, apart, levelAt } from "./population.ts";
import type { Cell } from "./population.ts";
import type { Answer, Ask } from "./population.worker.ts";
import { numbersIn, pointsIn } from "./points.ts";
import type { Feature, Point } from "./points.ts";
import "../rich.css";
import "./hex.css";

const DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/globe/h3/kontur-20231101/",
	SOURCE = "https://data.humdata.org/dataset/kontur-population-dataset",
	COLORS = ["#2d1160", "#5f187f", "#982d80", "#d3436e", "#f8765c", "#febb81", "#fcfdbf"],
	/** 人/km² */ BREAKS = [1, 10, 50, 200, 1000, 5000],
	FLOORS = [0, 1, 10, 50, 200, 1000, 5000, 20000],
	/** 物差しの密度（人/km²）：この密度の柱が、画面の高さの 5%（真上から）〜35%（傾けて）に立つ */ REFERENCE = 3000,
	GRIDS = { h3: "H3 hexagons", s2: "S2", geohash: "Geohash", quadkey: "Quadkey", grid: "Latitude/longitude grid" };
type Bar = { h: number; color: string; [k: string]: unknown };

async function hex({ globe, t, lang }: Page): Promise<void> {
	globe.setLight(false);
	globe.setTheme("dark");
	(KINDS as Record<string, CellKind>).h3 = h3;
	const data = dataLayers(globe),
		num = (n: number, digits = 0): string => n.toLocaleString(lang, { maximumFractionDigits: digits }),
		state = make("p", { textContent: t("Loading…") }),
		level = make("p", { className: "dim" });
	state.setAttribute("role", "status");

	// ── 柱：升 → { h, color } の表を渡して立てる。升の種類か段が替わる時は、新しい柱が揃ってから古い柱を外す
	class Bars {
		layer: CellsLayer | null = null;
		private key = "";
		private turn = 0;
		private name: string;
		constructor(name: string) {
			this.name = name;
		}
		async set(cells: Map<string, Bar>, kind = "h3", res: CellRes = 0): Promise<void> {
			const turn = ++this.turn,
				key = kind === "h3" ? kind : kind + JSON.stringify(res),
				old = this.layer;
			if (old && key === this.key) return void (await old.setData(cells));
			const made = await data.addCells(cells, {
				id: `${this.name}${turn}`,
				kind,
				...(kind !== "h3" && { res }),
				extrude: { height: ["get", "h"], bottom: 0 },
				paint: { "fill-color": ["get", "color"], "fill-opacity": 1 },
			});
			old?.remove();
			if (turn !== this.turn) return made.remove();
			this.layer = made;
			this.key = key;
		}
		clear(): void {
			this.turn++;
			this.layer?.remove();
			this.layer = null;
		}
	}
	const people = new Bars("people"),
		mine = new Bars("points");

	// ── 人口
	const worker = new Worker(new URL("./population.worker.ts", import.meta.url), { type: "module" }),
		waiting: ((a: Answer) => void)[] = [],
		ask = (q: Ask): Promise<Answer> =>
			new Promise((ok) => {
				waiting.push(ok);
				worker.postMessage(q);
			});
	// 読みは前後するので、答えは番号で受ける
	const answers = new Map<number, (c: Cell[]) => void>();
	worker.onmessage = ({ data: a }: MessageEvent<Answer>) => {
		if ("turn" in a) {
			answers.get(a.turn)?.(a.cells);
			answers.delete(a.turn);
		} else waiting.shift()?.(a);
	};
	worker.onerror = (e) => waiting.shift()?.({ error: e.message });
	let shown: Cell[] = [],
		at = { lat: 0, lon: 0, zoom: -9, pitch: 0, res: 0 },
		top = 4,
		turn = 0,
		scale = 1,
		least = 0,
		on = true;
	/** 視点から見える範囲（ラジアン）：画面の対角の半分に、傾きのゆとりを足す */
	const reach = (): number => {
		const { zoom, pitch } = globe.view;
		return Math.min(
			Math.PI / 2 + 0.2,
			((Math.hypot(innerWidth, innerHeight) / 2) * metersPerPixel(zoom) * 1.1 * (1 + pitch / 90)) / 6371008,
		);
	};
	const stand = async (): Promise<void> => {
			if (!on) return people.clear();
			const { zoom, pitch } = globe.view,
				unit = ((0.05 + 0.3 * Math.min(1, pitch / 60)) * innerHeight * metersPerPixel(zoom) * scale) / REFERENCE,
				bars = new Map<string, Bar>();
			for (const { id, pop, area } of shown) {
				const dens = pop / area;
				if (dens >= least)
					bars.set(id, { pop, dens, area, h: Math.max(1, dens * unit), color: COLORS[BREAKS.filter((b) => dens >= b).length] });
			}
			at.zoom = zoom;
			at.pitch = pitch;
			level.textContent = t(
				"Hexagon level $1 · edge ≈ $2 km · $3 hexagons",
				at.res,
				num(EDGE[at.res] / 1000, at.res > 4 ? 1 : 0),
				num(bars.size),
			);
			await people.set(bars);
		},
		look = async (): Promise<void> => {
			const { zoom, lat, lon, pitch } = globe.view,
				res = levelAt(zoom, top),
				cap = reach();
			if (res !== at.res || (res > 3 && apart(at.lat, at.lon, lat, lon) > cap / 3) || (res > 3 && zoom < at.zoom - 0.6)) {
				const my = ++turn,
					cells = await new Promise<Cell[]>((ok) => {
						answers.set(my, ok);
						worker.postMessage({ turn: my, res, lat, lon, cap } satisfies Ask);
					});
				if (my !== turn) return;
				shown = cells;
				at = { lat, lon, zoom, pitch, res };
			} else if (Math.abs(zoom - at.zoom) <= 0.6 && Math.abs(pitch - at.pitch) <= 8) return;
			await stand();
		};

	// ── 自分の点
	let points: Point[] = [],
		grid = "h3",
		stat: "count" | "sum" | "mean" = "count",
		weight = "",
		last = "";
	const count = async (force = false): Promise<void> => {
		if (!points.length) return mine.clear();
		const { zoom, lat } = globe.view,
			res = grid === "h3" ? h3.zoom(zoom) : resForZoom(grid, zoom, { lat }),
			key = JSON.stringify([res, Math.round(zoom * 2)]);
		if (!force && key === last) return;
		last = key;
		const cells = binPoints(points as unknown as PointSrc, grid, res, { weight: weight || undefined }),
			most = Math.max(...[...cells.values()].map((c) => c[stat] || 0)) || 1,
			// 一番大きい升が、画面で約 40 px（× つまみ）
			high = Math.min(1.5e6, 40 * metersPerPixel(zoom)) * scale,
			bars = new Map<string, Bar>();
		for (const [id, c] of cells) {
			const share = Math.max(0, c[stat] || 0) / most;
			bars.set(id, { ...c, h: Math.max(1, share * high), color: blend(share) });
		}
		await mine.set(bars, grid, res);
	};
	const status = make("p", {}),
		weights = make("select"),
		controls = make("div", { hidden: true }),
		use = async (list: Point[], name: string): Promise<void> => {
			points = list;
			status.textContent = list.length ? t("$1 points from $2", num(list.length), name) : t("No points found in $1", name);
			controls.hidden = !list.length;
			if (!list.length) return mine.clear();
			box.open = true;
			weight = "";
			weights.replaceChildren(
				make("option", { value: "", textContent: "—" }),
				...numbersIn(list).map((k) => make("option", { value: k, textContent: k })),
			);
			// 人口の柱は伏せる（点の柱と重なる。戻せる）
			if (on) show.click();
			await count(true);
		},
		open = async (file: File): Promise<void> => {
			status.textContent = t("Reading $1…", file.name);
			const w = new Worker(new URL("./points.worker.ts", import.meta.url), { type: "module" });
			try {
				const { points: list, error } = await new Promise<{ points?: Point[]; error?: string }>((ok, no) => {
					w.onmessage = (e) => ok(e.data);
					w.onerror = (e) => no(new Error(e.message));
					w.postMessage(file);
				});
				if (!list) throw new Error(error);
				await use(list, file.name);
			} catch (e) {
				console.warn(e);
				status.textContent = t("Could not read $1", file.name);
			} finally {
				w.terminate();
			}
		},
		quakes = async (): Promise<void> => {
			status.textContent = t("Loading…");
			try {
				const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10),
					r = await fetch(
						`https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&minmagnitude=4.5&orderby=time-asc&starttime=${since}`,
					);
				if (!r.ok) throw new Error(`HTTP ${r.status}`);
				await use(pointsIn(((await r.json()) as { features: Feature[] }).features), "USGS");
			} catch (e) {
				console.warn(e);
				status.textContent = t("Could not read $1", "USGS");
			}
		};

	// ── 盤
	const slider = (
			name: string,
			min: number,
			max: number,
			step: number,
			value: number,
			said: (v: number) => string,
			set: (v: number) => void,
		) => {
			const b = make("b", { textContent: said(value) }),
				i = make("input", { type: "range", min: String(min), max: String(max), step: String(step), value: String(value) });
			i.oninput = () => (b.textContent = said(+i.value));
			i.onchange = () => set(+i.value);
			return make("label", { className: "slide" }, make("span", {}, t(name), b), i);
		},
		tick = (name: string, checked: boolean, set: (on: boolean) => void) => {
			const i = make("input", { type: "checkbox", checked });
			i.onchange = () => set(i.checked);
			return [i, make("label", {}, i, t(name))] as const;
		},
		button = (name: string, onclick: () => void, more = {}) =>
			make("button", { type: "button", textContent: t(name), onclick, ...more }),
		chosen = (name: string, el: HTMLSelectElement, set: (v: string) => void) => {
			el.onchange = () => {
				set(el.value);
				void count(true);
			};
			return make("label", { className: "choice" }, t(name), el);
		},
		options = (o: Record<string, string>) =>
			make("select", {}, ...Object.entries(o).map(([value, n]) => make("option", { value, textContent: t(n) }))),
		file = make("input", { type: "file", hidden: true });
	file.onchange = () => {
		if (file.files?.[0]) void open(file.files[0]);
		file.value = "";
	};
	const [show, showing] = tick("Population columns", true, (v) => {
		on = v;
		void stand();
	});
	// 五角形 12 個（段 2 の大きさ＝地球全体で見渡せる）
	const five = getPentagons(2);
	let pentagons: CellsLayer | null = null,
		next = -1;
	const fly = button(
			"Fly to the next pentagon",
			() => {
				const [lat, lon] = cellToLatLng(five[(next = (next + 1) % five.length)]);
				void globe.flyTo({ lon, lat, zoom: 3.6, pitch: 0 });
			},
			{ hidden: true },
		),
		[, marking] = tick("Mark the 12 pentagons", false, async (v) => {
			fly.hidden = !v;
			pentagons?.remove();
			pentagons = null;
			if (!v) return;
			pentagons = await data.addH3(five, {
				id: "pentagons",
				paint: { "fill-color": "#3ff0ff", "fill-opacity": 0.3 },
				outline: { "line-color": "#3ff0ff", "line-width": 2.5 },
			});
		});
	const statistics = options({ count: "Number of points", sum: "Sum", mean: "Average" });
	controls.append(
		chosen("Grid", options(GRIDS), (v) => (grid = v)),
		chosen("Value", statistics, (v) => (stat = v as typeof stat)),
		chosen("Weight", weights, (v) => {
			weight = v;
			if (v && stat === "count") statistics.value = stat = "sum";
		}),
		make(
			"div",
			{ className: "row" },
			button("Remove the points", () => {
				points = [];
				mine.clear();
				controls.hidden = true;
				status.textContent = "";
				if (!on) show.click();
			}),
		),
	);
	const box = make(
			"details",
			{},
			make("summary", { textContent: t("Count your own points") }),
			make("p", { textContent: t("Drop a CSV, GeoJSON, GeoPBF or GeoParquet file onto the globe, or:") }),
			make(
				"div",
				{ className: "row" },
				button("Open a file…", () => file.click()),
				button("Earthquakes of the past year", () => void quakes()),
			),
			file,
			status,
			controls,
		),
		[before, after] = t("Population: $1 (2023-11-01), CC BY 4.0", "\n").split("\n");
	buildPanel(
		t("World population in hexagons"),
		t,
		state,
		level,
		showing,
		slider(
			"Column height",
			-1,
			0.7,
			0.05,
			0,
			(v) => `×${num(10 ** v, v < 0 ? 2 : 1)}`,
			(v) => {
				scale = 10 ** v;
				void stand();
				void count(true);
			},
		),
		slider(
			"Only places denser than",
			0,
			FLOORS.length - 1,
			1,
			0,
			(v) => (v ? t("$1 /km²", num(FLOORS[v])) : t("everywhere")),
			(v) => {
				least = FLOORS[v];
				void stand();
			},
		),
		make(
			"div",
			{ className: "scale" },
			...COLORS.map((c, i) => {
				const s = make("span", {}, i ? make("small", { textContent: num(BREAKS[i - 1]) }) : "");
				s.style.setProperty("--c", c);
				return s;
			}),
		),
		make("small", { textContent: t("People per km²") }),
		marking,
		make("div", { className: "row" }, fly),
		box,
		make("p", {
			className: "dim",
			textContent: t(
				"H3 hexagons are nearly the same size everywhere on Earth — on a flat Mercator map the ones near the poles would look huge. Zoom in and each hexagon splits into seven smaller ones; a coarse hexagon is the sum of its children.",
			),
		}),
		make(
			"small",
			{},
			before,
			make("a", { href: SOURCE, target: "_blank", rel: "noopener", textContent: "Kontur Population" }),
			after ?? "",
		),
	).classList.add("rich", "hex");

	// ── 落としたファイル
	const over = make("div", { id: "dropping", hidden: true, textContent: t("Drop points here to count them") });
	document.body.append(over);
	const carries = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes("Files");
	addEventListener("dragover", (e) => {
		if (!carries(e)) return;
		e.preventDefault();
		over.hidden = false;
	});
	addEventListener("dragleave", (e) => {
		if (!e.relatedTarget) over.hidden = true;
	});
	addEventListener("drop", (e) => {
		if (!carries(e)) return;
		e.preventDefault();
		over.hidden = true;
		const f = e.dataTransfer!.files[0];
		if (f) void open(f);
	});

	// ── 指した柱の数字（指先では、押した時）
	const tip = make("div", { id: "tip", hidden: true });
	document.body.append(tip);
	const told = async (x: number, y: number): Promise<(Node | string)[] | null> => {
		const p = (await mine.layer?.pick(x, y, 0))?.[0]?.properties as Record<string, number> | undefined;
		if (p)
			return [
				make("b", { textContent: t("$1 points", num(p.count)) }),
				...(weight ? [make("div", { textContent: `${t("Sum")} ${num(p.sum, 2)} · ${t("Average")} ${num(p.mean, 2)}` })] : []),
				make("small", { textContent: String(p.id) }),
			];
		const c = (await people.layer?.pick(x, y, 0))?.[0]?.properties as (Record<string, number> & { id: string }) | undefined;
		return c
			? [
					make("b", { textContent: t("$1 people", num(c.pop)) }),
					make("div", {
						textContent: `${t("$1 people/km²", num(c.dens, c.dens < 10 ? 1 : 0))} · ${t("$1 km²", num(c.area))}`,
					}),
					make("small", { textContent: t(isPentagon(c.id) ? "Pentagon $1 (level $2)" : "Hexagon $1 (level $2)", c.id, at.res) }),
				]
			: null;
	};
	let spot: [number, number] | null = null,
		busy = false;
	const point = async (e: PointerEvent): Promise<void> => {
		spot = [e.clientX, e.clientY];
		if (busy) return;
		busy = true;
		await new Promise(requestAnimationFrame);
		const [x, y] = spot,
			rows = await told(x, y);
		busy = false;
		tip.hidden = !rows || !spot;
		if (tip.hidden) return;
		tip.replaceChildren(...rows!);
		tip.style.left = `${x + 16 + tip.offsetWidth > innerWidth ? Math.max(4, x - 12 - tip.offsetWidth) : x + 16}px`;
		tip.style.top = `${Math.min(y + 16, innerHeight - tip.offsetHeight - 8)}px`;
	};
	globe.element.addEventListener("pointermove", (e) => {
		if (e.pointerType === "mouse" && !e.buttons) void point(e);
	});
	globe.element.addEventListener("pointerdown", (e) => {
		if (e.pointerType !== "mouse") void point(e);
	});
	globe.element.addEventListener("pointerleave", () => {
		spot = null;
		tip.hidden = true;
	});

	// ── 始める
	let wait = 0;
	globe.on("move", () => {
		tip.hidden = true;
		clearTimeout(wait);
		wait = window.setTimeout(() => {
			void look();
			void count();
		}, 250);
	});
	const base = new URLSearchParams(location.search).get("data") ?? DATA,
		first = await ask({ open: new URL(base.replace(/\/?$/, "/"), location.href).href });
	if ("total" in first) {
		top = first.top;
		state.textContent = t("$1 people · $2 hexagons", num(first.total), num(first.count));
		await look();
	} else {
		console.warn("error" in first && first.error);
		state.textContent = t("Could not read $1", "Kontur Population");
	}
	Object.assign(window, { hexReady: true, hex: { people, mine, use, open, look } });
}
/** 青 → 水色 → 白 */
function blend(share: number): string {
	const stops = [
			[29, 78, 137],
			[63, 240, 255],
			[255, 255, 255],
		],
		i = share < 0.5 ? 0 : 1,
		f = share * 2 - i;
	return `rgb(${stops[i].map((c, k) => Math.round(c + (stops[i + 1][k] - c) * f)).join()})`;
}
void startPage(
	"hex.json",
	{ card: false, planets: false, photo: false, view: { lon: 86, lat: 20, zoom: 3.8, pitch: 55, bearing: 0 } },
	hex,
);
