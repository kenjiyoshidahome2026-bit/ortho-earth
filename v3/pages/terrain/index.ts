// 地形（v2 の /globe/physical と /japan/terrain を 1 つに）：世界 約 1,000 件・日本 約 1,500 件の山・川・湖・海・島…。
// 名前と記号は大きな物ほど遠くから出る。一覧（順位）・比べる図・地図のどこで選んでも、同じ札が出てそこへ飛ぶ。
// 台帳（物理量・名前 26 言語）と形は、v2 と同じ GitHub Pages の ortho-data。気候区分とプレートは、点けた時だけ読む。
// URL：?in=world|jp・?q=<Wikidata の番号>
import { boundsOf, focusOn } from "../../data/focus.ts";
import type { FocusShape } from "../../data/focus.ts";
import { dataLayers } from "../../data/index.ts";
import type { Layer } from "../../data/index.ts";
import { fit } from "../../drop/zone.ts";
import { make } from "../../part/index.ts";
import { metersPerPixel } from "../../src/camera.ts";
import { readGeoPBF } from "../../src/geopbf.ts";
import type { Shape } from "../../src/geopbf.ts";
import { asset } from "../../src/home.ts";
import { gunzip } from "../../src/mercator.ts";
import { dot, ecef } from "../../src/math.ts";
import type { Place } from "../../src/worker.ts";
import { area } from "../areas.ts";
import type { Area } from "../areas.ts";
import { beside, buildPanel, share, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { openSheet } from "../sheet.ts";
import { articleOf, buildReader } from "../wiki.ts";
import type { Titles } from "../wiki.ts";
import { drawChart } from "./chart.ts";
import { arrows, away, band, lengthOf, middle, simplify, unwrap } from "./forms.ts";
import type { Line } from "./forms.ts";
import {
	CLIMATES,
	KINDS,
	MAIN,
	METRICS,
	PLATE_KINDS,
	UNITS,
	WORLD,
	landsOf,
	metricNames,
	plateColor,
	presetsOf,
	spotOf,
	valueOf,
} from "./kinds.ts";
import type { Group, Item, Land, Metric, Where } from "./kinds.ts";
import "./terrain.css";

type RGBA = [number, number, number, number];
const RED = "#d7263d",
	/** 塗る面 */ FILLS: Record<string, RGBA> = {
		lake: [47, 120, 196, 72],
		desert: [224, 160, 32, 42],
		saltflat: [224, 160, 32, 66],
		ice: [255, 255, 255, 178],
		wetland: [47, 120, 196, 31],
		delta: [47, 120, 196, 26],
	},
	/** 帯：縁と中ほど */ BANDS: Record<string, [RGBA, RGBA]> = {
		range: [
			[143, 74, 20, 56],
			[143, 74, 20, 66],
		],
		trench: [
			[126, 48, 110, 58],
			[126, 48, 110, 90],
		],
		ridge: [
			[214, 150, 30, 51],
			[214, 150, 30, 82],
		],
	};
const linesIn = (s: Shape): Line[] => s.parts.map((p) => Array.from({ length: p.length / 2 }, (_, i) => [p[2 * i], p[2 * i + 1]]));
const read = async (url: string): Promise<Shape[]> => {
	const r = await fetch(url, { credentials: "omit" });
	if (!r.ok) throw new Error(`HTTP ${r.status}`);
	return readGeoPBF(await gunzip(new Uint8Array(await r.arrayBuffer())));
};
/** 1 つの地形の形 */
interface Form {
	shape: FocusShape | null;
	areas: Area[];
	lines: Line[];
	bands: Line[][];
	axis: Line | null;
}

async function terrain({ globe, t, lang }: Page): Promise<void> {
	const lands = landsOf(t),
		metric = metricNames(t),
		focus = focusOn(globe),
		data = dataLayers(globe),
		reader = buildReader({ tab: t("Open in a new tab"), close: t("Close") }),
		number = (v: number): string => v.toLocaleString(lang, { maximumFractionDigits: v < 10 ? 2 : v < 100 ? 1 : 0 }),
		value = (d: Item, k: Metric): string => `${number(valueOf(d, k)!)} ${UNITS[k]}`,
		kind = (c: string): string => t(KINDS[c] ?? c),
		option = (value: string, textContent: string): HTMLOptionElement => make("option", { value, textContent });
	globe.setLight(false);
	// 国や街の名前と道は消す（地形が主役）
	globe.setShown({ place: false, road: false, rail: false });

	const asked = new URLSearchParams(location.search);
	let where: Where = asked.get("in") === "jp" ? "jp" : "world",
		items: Item[] = [],
		byId = new Map<string, Item>(),
		forms = new Map<string, Form>(),
		names: Record<string, { name?: string; wiki?: string }> = {},
		chosen: Item | null = null,
		layers = new Map<string, Layer[]>(),
		sets = new Map<string, Place[]>(),
		turn = 0;
	const land = (): Land => lands[where],
		groups = (): Group[] => [...land().groups, ...land().overlays],
		groupOf = (d: Item): Group => groups().find((g) => g.cats.includes(d.category)) ?? land().groups.at(-1)!,
		nameOf = (d: Item): string => names[d.qid]?.name || (lang === "ja" ? d.name.ja : "") || d.name.en || d.name.ja || "",
		wikiOf = (d: Item): Titles => ({ ...d.wiki, ...(names[d.qid]?.wiki && { [lang]: names[d.qid].wiki }) }),
		shown = new Set<string>();

	// 盤
	const tabs = make("div", { className: "tabs" }),
		card = make("div", { className: "detail", hidden: true }),
		views = make("div", { className: "tabs views" }),
		body = make("div"),
		chart = make("section", { id: "chart", hidden: true }),
		tip = make("div", { id: "tip", hidden: true });
	const panel = buildPanel(land().title, t, tabs, card, views, body);
	panel.classList.add("terrain");
	document.body.append(chart, tip);

	/** 選ぶ（地図・一覧・図の共通の口） */
	function choose(d: Item | null, fly = true): void {
		chosen = d;
		reader.close();
		share({ q: d?.qid ?? null });
		focus.outline(d ? (forms.get(d.qid)?.shape ?? null) : null, { color: RED, width: 2.4 });
		mark?.remove();
		mark =
			d && !forms.get(d.qid)?.shape
				? data.addData([d], {
						kind: "points",
						getPosition: (x: Item) => x.coord,
						getColor: () => [215, 38, 61, 130],
						getRadius: () => 11,
					})
				: null;
		showCard();
		for (const li of body.querySelectorAll<HTMLElement>("li")) li.classList.toggle("on", li.dataset.id === d?.qid);
		if (!chart.hidden) showChart();
		if (!d || !fly) return;
		const box = forms.get(d.qid)?.shape && boundsOf(forms.get(d.qid)!.shape!),
			[least, most] = land().zooms,
			wide = innerWidth > 640,
			big = box && box[2] - box[0] < 180 && Math.max(box[2] - box[0], box[3] - box[1]) > least / 30;
		let v = { lon: d.coord[0], lat: d.coord[1], zoom: land().near(d) };
		if (big) {
			v = fit(box, wide ? innerWidth - 420 : innerWidth, wide ? innerHeight : innerHeight * 0.5, most);
			v = { ...v, zoom: Math.max(least, v.zoom - 0.3) };
		}
		void globe.flyTo({ ...beside(v), pitch: 0, bearing: 0 });
	}
	const presets = (): ReturnType<typeof presetsOf> => presetsOf(t, where);
	let mark: Layer | null = null;
	function showCard(): void {
		card.hidden = !chosen;
		if (!chosen) return;
		const d = chosen,
			article = articleOf(wikiOf(d), lang) ?? null,
			also = [d.name.ja, d.name.en].filter((s) =>
				s && s !== nameOf(d) && where === "jp" ? true : s === d.name.en && s !== nameOf(d),
			),
			have = METRICS.filter((k) => valueOf(d, k) !== null),
			sw = make("i", { className: "sw" });
		sw.style.background = groupOf(d).color;
		card.replaceChildren(
			make(
				"header",
				{},
				sw,
				make("b", { textContent: nameOf(d) }),
				make("button", { type: "button", textContent: "×", ariaLabel: t("Close"), onclick: () => choose(null) }),
			),
			make("small", { textContent: [kind(d.category), ...also].join(" · ") }),
			...have.map((k) => {
				const peers = items.filter((x) => x.category === d.category && valueOf(x, k) !== null),
					rank = 1 + peers.filter((x) => valueOf(x, k)! > valueOf(d, k)!).length;
				return make(
					"div",
					{ className: "m" },
					make("span", { textContent: metric[k] }),
					make("b", { textContent: value(d, k) }),
					make("small", { textContent: peers.length > 2 ? t("#$1 of $2", rank, peers.length) : "" }),
				);
			}),
			...(have.length ? [] : [make("p", { textContent: t("No measurements recorded for this feature.") })]),
			...(article ? [reader.link("Wikipedia", article)] : []),
		);
	}

	// 表示・順位・比べる
	const check = (color: string, text: string, count: number | null, on: boolean, run: (on: boolean) => void): HTMLElement => {
		const box = make("input", { type: "checkbox", checked: on }),
			sw = make("i", { className: "sw" });
		sw.style.background = color;
		box.onchange = () => run(box.checked);
		return make("label", {}, box, sw, text, make("small", { textContent: count === null ? "" : number(count) }));
	};
	const key = (list: [string, string, string][]): HTMLElement =>
		make(
			"div",
			{ className: "key" },
			...list.map(([, c, n]) => {
				const i = make("i");
				i.style.background = c;
				return make("span", {}, i, t(n));
			}),
		);
	const show = (id: string, on: boolean): void => {
		on ? shown.add(id) : shown.delete(id);
		for (const l of layers.get(id) ?? []) l.setVisible(on);
		label();
	};
	let climate: {
		on: boolean;
		fine: boolean;
		sheet: Awaited<ReturnType<typeof openSheet>> | null;
		kinds: Record<string, { group: string; color: string; name: Titles }>;
	} = {
		on: false,
		fine: false,
		sheet: null,
		kinds: {},
	};
	const paintClimate = (): void => {
		const { on, fine, sheet, kinds } = climate,
			big = Object.fromEntries(CLIMATES);
		globe.setSheet(
			"climate",
			on && sheet
				? {
						...sheet,
						mute: true,
						style: {
							by: "code",
							color: null,
							colors: Object.fromEntries(Object.entries(kinds).map(([c, k]) => [c, fine ? k.color : big[k.group]])),
							fill: 0.45,
							width: 0,
						},
					}
				: null,
		);
	};
	async function turnClimate(on: boolean): Promise<void> {
		climate.on = on;
		if (on && !climate.sheet) {
			const [sheet, kinds] = await Promise.all([
				openSheet(`${WORLD}climate-koppen.geopbf`, "code"),
				fetch(asset("pages/climate.json")).then((r) => r.json()),
			]);
			climate = { ...climate, sheet, kinds };
		}
		paintClimate();
	}
	let plates: Layer | null = null;
	async function turnPlates(on: boolean): Promise<void> {
		show("plate", on);
		if (on && !plates) {
			const list = (await read(`${WORLD}plates.geopbf`)).filter((s) => s.props.kind === "boundary");
			plates ??= data.addData(list, {
				kind: "paths",
				getPath: (s: Shape) => ({ type: "MultiLineString", coordinates: linesIn(s) }),
				getLineColor: (s: Shape) => rgb(plateColor(s.props.class), 220),
				getLineWidth: () => 2.2,
			});
		}
		plates?.setVisible(shown.has("plate"));
	}
	const guard = (p: Promise<void>, to: HTMLElement): void =>
		void p.catch((e: Error) => to.append(make("p", { role: "alert", textContent: `${t("Failed to load")}: ${e.message}` })));
	let view = "layers";
	function showView(): void {
		views.replaceChildren(
			...[
				["layers", t("Layers")],
				["rank", t("Ranking")],
				["compare", t("Compare")],
			].map(([id, textContent]) =>
				make("button", {
					type: "button",
					textContent,
					ariaPressed: String(id === view),
					onclick: () => {
						view = id;
						showView();
					},
				}),
			),
		);
		chart.hidden = view !== "compare";
		if (view === "rank") return showRank();
		if (view === "compare") return showCompare();
		const l = land(),
			count = (g: Group): number => items.filter((d) => g.cats.includes(d.category)).length,
			plateKey = key(PLATE_KINDS),
			fine = make("div", { className: "key" }),
			climateKey = make("div", {}, key(CLIMATES)),
			more = make("button", { type: "button", textContent: t("Details (30 types)"), ariaPressed: String(climate.fine) });
		plateKey.hidden = !shown.has("plate");
		climateKey.hidden = !climate.on;
		const list = (): void => {
			fine.replaceChildren(
				...(climate.fine
					? Object.entries(climate.kinds).map(([c, k]) => {
							const i = make("i");
							i.style.background = k.color;
							return make("span", {}, i, `${c} ${k.name[lang] ?? k.name.en}`);
						})
					: []),
			);
		};
		list();
		more.onclick = () => {
			climate.fine = !climate.fine;
			more.ariaPressed = String(climate.fine);
			list();
			paintClimate();
		};
		climateKey.append(more, fine, make("small", { textContent: t("Beck et al. 2023 (CC BY 4.0), 1991–2020") }));
		body.replaceChildren(
			...l.groups.map((g) => check(g.color, l.groupNames[g.id], count(g), shown.has(g.id), (on) => show(g.id, on))),
			make("h2", { textContent: t("Overlays") }),
			check("linear-gradient(90deg,#d4553a 50%,#2f78c4 50%)", t("Ocean currents"), count(l.overlays[1]), shown.has("current"), (on) =>
				show("current", on),
			),
			check(
				"linear-gradient(90deg,#e0a020 33%,#b04a9c 33% 66%,#5a6472 66%)",
				where === "jp" ? t("Plate boundaries & faults") : t("Plate boundaries"),
				null,
				shown.has("plate"),
				(on) => {
					plateKey.hidden = !on;
					guard(turnPlates(on), body);
				},
			),
			plateKey,
			check(
				`linear-gradient(90deg,${CLIMATES.map(([, c], i) => `${c} ${i * 20}% ${i * 20 + 20}%`).join()})`,
				t("Climate (Köppen)"),
				null,
				climate.on,
				(on) => {
					climateKey.hidden = !on;
					guard(turnClimate(on).then(list), body);
				},
			),
			climateKey,
			make("p", {
				textContent: t("Symbol size and line width follow height and length. Names appear as you zoom in, larger features first."),
			}),
			make("small", { textContent: l.source }),
		);
	}
	let rankOf = { cat: "peak", by: "elevation" as Metric | "" };
	function showRank(): void {
		const cats = groups()
			.flatMap((g) => g.cats)
			.filter((c) => items.some((d) => d.category === c));
		if (!cats.includes(rankOf.cat)) rankOf.cat = cats[0];
		const cat = make("select", {}, ...cats.map((c) => option(c, `${kind(c)} (${items.filter((d) => d.category === c).length})`))),
			by = make("select"),
			find = make("input", { type: "search", placeholder: t("Search by name"), ariaLabel: t("Search by name") }),
			list = make("ol");
		cat.value = rankOf.cat;
		const metrics = (): void => {
			const have = METRICS.filter((k) => items.some((d) => d.category === cat.value && valueOf(d, k) !== null));
			by.replaceChildren(...have.map((k) => option(k, metric[k])), option("", t("Name")));
			by.value = have.includes(MAIN[cat.value]) ? MAIN[cat.value] : (have[0] ?? "");
		};
		const fill = (): void => {
			const q = find.value.trim().toLowerCase(),
				k = q ? "" : (by.value as Metric | "");
			rankOf = { cat: cat.value, by: k };
			const some = items.filter((d) =>
					q ? [nameOf(d), d.name.ja, d.name.en, d.kana].some((s) => s?.toLowerCase().includes(q)) : d.category === cat.value,
				),
				rows = some
					.sort(
						(a, b) =>
							(k ? (valueOf(b, k) ?? -Infinity) - (valueOf(a, k) ?? -Infinity) : 0) ||
							nameOf(a).localeCompare(nameOf(b), lang),
					)
					.slice(0, 400),
				top = k ? (valueOf(rows[0], k) ?? 1) : 1;
			list.replaceChildren(
				...rows.map((d, i) => {
					const v = k ? valueOf(d, k) : null,
						li = make(
							"li",
							{ className: d === chosen ? "on" : "", onclick: () => choose(d) },
							make("small", { textContent: v === null ? "" : String(i + 1) }),
							make("span", { textContent: nameOf(d) }),
							make("small", { textContent: v === null ? (q ? kind(d.category) : "") : value(d, k as Metric) }),
						);
					li.dataset.id = d.qid;
					if (v !== null) li.style.setProperty("--bar", `${(100 * v) / top}%`);
					return li;
				}),
			);
		};
		cat.onchange = () => {
			metrics();
			fill();
		};
		by.onchange = find.oninput = fill;
		metrics();
		fill();
		body.replaceChildren(make("div", { className: "row" }, cat, by), find, list);
	}
	let compared = "peaks";
	function showCompare(): void {
		if (!land().presets.includes(compared)) compared = "peaks";
		const pick = make("select", {}, ...land().presets.map((p) => option(p, presets()[p].name)));
		pick.value = compared;
		pick.onchange = () => {
			compared = pick.value;
			showChart();
		};
		body.replaceChildren(pick, make("p", { textContent: t("Hover a bar for its value; click to go there.") }));
		showChart();
	}
	const showChart = (): void =>
		chart.replaceChildren(
			make("header", {}, make("b", { textContent: presets()[compared].name })),
			drawChart(items, presets()[compared], { name: nameOf, metric, value }, chosen?.qid ?? null, (q) => choose(byId.get(q)!)),
		);

	// 名前と記号
	const label = (): void => globe.setNames({ sets: [...sets].filter(([id]) => shown.has(id)).map(([, s]) => s) });
	const fromOf = (d: Item): number => land().from(d);
	const placeOf = (d: Item): Place => {
		const f = forms.get(d.qid),
			line = f?.axis ?? f?.lines.reduce<Line | null>((a, l) => (a && lengthOf(a) > lengthOf(l) ? a : l), null),
			spot = f?.axis ? undefined : spotOf(d),
			[lon, lat] = line ? middle(line) : d.coord,
			big = d.category === "waterfall" ? "height" : d.category === "trench" ? "depth" : "elevation",
			v = spotOf(d) ? valueOf(d, big) : null,
			from = fromOf(d),
			size = land().size(d) + (f?.axis ? 1 : 0);
		return {
			lon,
			lat,
			h: 0,
			props: {
				kind: d.category,
				name: nameOf(d) + (v !== null && v > 0 ? `\n${d.category === "trench" ? "−" : ""}${value(d, big)}` : ""),
			},
			look: {
				rank: from * 100 - (f?.axis ? 5000 : (d.elevation ?? d.length ?? Math.sqrt(d.area ?? 0))) / 100,
				from,
				to: 30,
				size: [
					[0, size],
					[10, size + 1],
				],
				color: d.category === "trench" ? "#8e3a7e" : groupOf(d).ink,
				bold: !!f?.axis || (d.rank ?? 9) <= 1,
				italic: ["sea", "ocean", "bay", "strait", "river", "lake", "current"].includes(d.category),
				halo: "rgba(255,255,255,0.88)",
				drape: true,
				world: true,
				...(spot && { dot: { ...spot, ring: "#fff" } }),
			},
		};
	};
	const rgb = (hex: string, alpha: number): RGBA => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(alpha) as RGBA;
	/** 台帳の形 → 描く物 */
	function build(shapes: Shape[]): void {
		const l = land(),
			at = (qid: string): Form => {
				let f = forms.get(qid);
				if (!f) forms.set(qid, (f = { shape: null, areas: [], lines: [], bands: [], axis: null }));
				return f;
			};
		const faces = new Map<string, { at: Line[][]; color: RGBA }[]>(),
			strokes = new Map<string, { at: Line[]; color: RGBA; width: number }[]>(),
			add = <T>(m: Map<string, T[]>, id: string, v: T): void => void (m.get(id) ?? m.set(id, []).get(id)!).push(v);
		for (const s of shapes) {
			const q = String(s.props.qid),
				d = byId.get(q);
			if (!d || !s.type) continue;
			const f = at(q),
				g = groupOf(d).id,
				c = d.category;
			if (s.type === 2) {
				const a = area(s);
				if (c === "range") {
					if (!f.axis) f.shape = a.shape;
					continue;
				}
				f.areas.push(a);
				if (FILLS[c])
					add(faces, g, {
						at: a.shape.coordinates
							.map((p) => p.map((r) => simplify(r, 0.002)).filter((r) => r.length > 3))
							.filter((p) => p.length),
						color: FILLS[c],
					});
			} else if (s.props.shape === "axis" && BANDS[c]) {
				f.axis = unwrap(linesIn(s));
				const width = Number(s.props.width) || l.band,
					[out, core] = BANDS[c];
				f.bands = band(f.axis, width);
				add(faces, g, { at: f.bands, color: out });
				add(faces, g, { at: band(f.axis, width * 0.55), color: core });
			} else {
				const lines = linesIn(s).map((x) => simplify(x, where === "world" ? 0.004 : 0.0006));
				if (c === "current") {
					const line = unwrap(lines);
					f.lines.push(line);
					for (const a of arrows(line, l.step))
						add(faces, g, { at: [a], color: s.props.flow === "warm" ? [214, 85, 58, 150] : [47, 120, 196, 150] });
				} else {
					f.lines.push(...lines);
					const n = d.length ?? 0;
					add(strokes, g, {
						at: lines,
						color: c === "fault" ? [176, 74, 156, 217] : [47, 120, 196, 255],
						width:
							c === "fault"
								? 2
								: where === "world"
									? n > 5000
										? 2.6
										: n > 3000
											? 2
											: n > 1000
												? 1.5
												: 1
									: n > 300
										? 2.6
										: n > 200
											? 2
											: n > 100
												? 1.5
												: 1,
					});
				}
			}
			f.shape = f.axis
				? { type: "MultiPolygon", coordinates: f.bands }
				: f.areas.length
					? { type: "MultiPolygon", coordinates: f.areas.flatMap((a) => a.shape.coordinates) }
					: { type: "MultiLineString", coordinates: f.lines };
		}
		for (const [id, list] of faces)
			add(
				layers,
				id,
				data.addData(list, {
					kind: "polygons",
					visible: shown.has(id),
					getPolygon: (x: (typeof list)[number]) => ({ type: "MultiPolygon", coordinates: x.at }),
					getFillColor: (x: (typeof list)[number]) => x.color,
					getLineColor: () => [0, 0, 0, 0],
					lineWidth: 0,
				}) as Layer,
			);
		for (const [id, list] of strokes)
			add(
				layers,
				id,
				data.addData(list, {
					kind: "paths",
					visible: shown.has(id),
					getPath: (x: (typeof list)[number]) => ({ type: "MultiLineString", coordinates: x.at }),
					getLineColor: (x: (typeof list)[number]) => x.color,
					getLineWidth: (x: (typeof list)[number]) => x.width,
				}) as Layer,
			);
	}

	// 地図の上で：乗せる＝名前と主な量、押す＝選ぶ
	const hit = (x: number, y: number): Item | null => {
		const { zoom } = globe.view,
			at = globe.unproject(x, y);
		if (!at) return null;
		const here = ecef(at[0], at[1]),
			far = 0.5 * dot(here, here);
		let best: [number, Item] | null = null;
		for (const id of shown)
			for (const p of sets.get(id) ?? []) {
				if (p.look!.from > zoom) continue;
				const s = globe.project([p.lon, p.lat]),
					d = found.get(p)!,
					spot = p.look!.dot,
					wide =
						Math.max(
							...String(p.props.name)
								.split("\n")
								.map((r) => [...r].reduce((n, c) => n + (c > "\u2e80" ? 1 : 0.55), 0)),
						) * land().size(d);
				if (!s || Math.abs(s[1] - y) > 11 || /* 地球の裏側 */ dot(ecef(p.lon, p.lat), here) < far) continue;
				const dx = x - s[0];
				if (spot ? dx < -9 || dx > wide + 10 : Math.abs(dx) > wide / 2 + 3) continue;
				if (!best || p.look!.rank < best[0]) best = [p.look!.rank, d];
			}
		if (best) return best[1];
		const near = (7 * metersPerPixel(zoom)) / 111320;
		let line: [number, Item] | null = null,
			face: [number, Item] | null = null;
		for (const [q, f] of forms) {
			const d = byId.get(q)!;
			if (!shown.has(groupOf(d).id)) continue;
			for (const l of f.lines) {
				const gap = away(l, at[0], at[1]);
				if (gap < near * (d.category === "current" ? 3 : 1) && (!line || gap < line[0])) line = [gap, d];
			}
			const small = f.areas.reduce((n, a) => n + (a.box[2] - a.box[0]) * (a.box[3] - a.box[1]), 0);
			if (
				(FILLS[d.category] && f.areas.some((a) => a.has(at[0], at[1]))) ||
				(f.axis && away(f.axis, at[0], at[1]) * 111 < land().band)
			)
				if (!face || small < face[0]) face = [small, d];
		}
		return (line ?? face)?.[1] ?? null;
	};
	const found = new Map<Place, Item>();
	let frame = 0;
	globe.element.addEventListener("pointermove", (e) => {
		if (e.pointerType === "touch" || e.buttons) return void (tip.hidden = true);
		frame ||= requestAnimationFrame(() => {
			frame = 0;
			const d = hit(e.clientX, e.clientY);
			tip.hidden = !d;
			globe.element.style.cursor = d ? "pointer" : "";
			if (!d) return;
			tip.replaceChildren(
				make("b", { textContent: nameOf(d) }),
				` ${kind(d.category)}`,
				...METRICS.filter((k) => valueOf(d, k) !== null)
					.slice(0, 2)
					.map((k) => make("div", { textContent: `${metric[k]}: ${value(d, k)}` })),
			);
			tip.style.left = `${Math.min(e.clientX + 14, innerWidth - 230)}px`;
			tip.style.top = `${Math.min(e.clientY + 14, innerHeight - 90)}px`;
		});
	});
	globe.element.addEventListener("pointerleave", () => (tip.hidden = true));
	globe.claim((x, y) => {
		const d = hit(x, y);
		if (d) choose(d, false);
	});
	addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !(e.target as Element).closest?.("input,select")) reader.close() || (chosen && choose(null));
	});

	/** 国を開く */
	async function open(to: Where, first: string | null): Promise<void> {
		const mine = ++turn;
		choose(null);
		for (const l of [...layers.values()].flat()) l.remove();
		layers = new Map();
		sets = new Map();
		forms = new Map();
		found.clear();
		where = to;
		const l = land();
		share({ in: to, q: first });
		shown.clear();
		for (const g of l.groups) shown.add(g.id);
		plates?.setVisible(false);
		globe.setNames(null);
		document.title = l.title;
		panel.ariaLabel = panel.querySelector("h1")!.textContent = l.title;
		tabs.replaceChildren(
			...(["world", "jp"] as const).map((w) =>
				make("button", {
					type: "button",
					textContent: t(w === "world" ? "World" : "Japan"),
					ariaPressed: String(w === where),
					onclick: () => {
						if (w === where) return;
						void globe.flyTo({ ...homeOf(lands[w]), pitch: 0, bearing: 0 });
						void open(w, null);
					},
				}),
			),
		);
		views.replaceChildren();
		chart.hidden = true;
		body.replaceChildren(make("p", { textContent: t("Loading…") }));
		try {
			const file = l.names(lang),
				json = (f: string) =>
					fetch(l.data + f, { credentials: "omit" }).then((r) => {
						if (!r.ok) throw new Error(`HTTP ${r.status}`);
						return r.json();
					});
			const [db, said, shapes] = await Promise.all([
				json(l.list) as Promise<{ items: Item[] }>,
				file ? json(file).catch(() => ({})) : {},
				read(l.data + l.shapes),
			]);
			if (mine !== turn) return;
			items = db.items.filter((d) => d.coord);
			byId = new Map(items.map((d) => [d.qid, d]));
			names =
				to === "world"
					? ((said as { terrains?: typeof names }).terrains ?? {})
					: Object.fromEntries(Object.entries(said as Record<string, string[]>).map(([q, [name, wiki]]) => [q, { name, wiki }]));
			build(shapes);
			for (const g of groups()) sets.set(g.id, []);
			for (const d of items) {
				const p = placeOf(d);
				found.set(p, d);
				sets.get(groupOf(d).id)!.push(p);
			}
			label();
			showView();
			const d = first && byId.get(first);
			if (d) choose(d, !location.hash);
			await Promise.all([...layers.values()].flat().map((x) => x.ready));
			if (mine === turn) Object.assign(window, { terrainReady: true });
		} catch (e) {
			if (mine === turn)
				body.replaceChildren(make("p", { role: "alert", textContent: `${t("Failed to load")}: ${(e as Error).message}` }));
			throw e;
		}
	}
	await open(where, asked.get("q"));
}
/** 地球ごと見える時は、盤を避けずに真ん中へ */
const homeOf = ({ home }: Land): Land["home"] => (home.zoom < 4 ? home : beside(home));
const first = new URLSearchParams(location.search).get("in") === "jp" ? "jp" : "world";
void startPage(
	"terrain.json",
	{ card: false, planets: false, photo: false, view: { ...homeOf(landsOf((s) => s)[first]), pitch: 0 } },
	terrain,
);
