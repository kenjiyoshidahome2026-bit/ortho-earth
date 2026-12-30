// 日本の温泉（v2 の /japan/onsen）：温泉 約 5,200 件と温泉郷 100 件を、泉質の色で。有名な温泉ほど遠くから出る。
// 塗りの丸＝測った位置・白抜きの輪＝住所や地名から推定した位置。地図・一覧・温泉番付のどこで選んでも、同じ札が出てそこへ飛ぶ。
// 台帳は、v2 と同じ GitHub Pages の ortho-data（scripts/onsen-ledger が組む）。URL：?o=<温泉の id>
import { boundsOf, focusOn } from "../../data/focus.ts";
import type { FocusShape } from "../../data/focus.ts";
import { dataLayers } from "../../data/index.ts";
import { fit } from "../../drop/zone.ts";
import { make } from "../../part/index.ts";
import { metersPerPixel } from "../../src/camera.ts";
import { asset } from "../../src/home.ts";
import type { Place } from "../../src/worker.ts";
import { beside, buildPanel, share, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { articleOf, buildReader } from "../wiki.ts";
import type { Titles } from "../wiki.ts";
import { onsenName } from "./names.ts";
import "../rich.css";
import "./onsen.css";

const DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/japan/onsen.json";
type LonLat = [number, number];
type RGBA = [number, number, number, number];
/** 温泉一覧の測定値：深さ m（-1＝自然湧出）・湯量 L/分・温度・pH・成分 */
interface Measured {
	n: string;
	dp?: number;
	fl?: number;
	t?: number;
	ph?: number;
	f?: string;
}
interface Item {
	id: string;
	/** o＝温泉・g＝温泉郷 */ k: "o" | "g";
	n: string;
	en?: string;
	/** よみ */ r?: string;
	/** 都道府県の番号 */ p?: number;
	m?: string;
	w?: Titles;
	c: LonLat;
	/** 推定の誤差 m（0＝測った位置） */ a: number;
	/** 推定の方法 */ e?: string;
	/** 秘湯の宿（inns の番号） */ h?: number[];
	/** 温泉地から離れた源泉 */ s?: { c?: LonLat | null; f?: string; k?: string; d?: number; fn?: string; x?: string };
	/** 属する温泉郷 */ par?: string[];
	poly?: LonLat[];
	/** 泉質の分類 */ qc?: number[];
	q?: string;
	t?: number;
	ph?: number;
	l?: string;
	site?: string;
	/** 位置は温泉一覧から */ cs?: number;
	x?: Measured[];
	/** 江戸の番付の位 */ bz?: string[];
	/** 有名さの段（0 がいちばん有名） */ f?: number;
}
interface Inn {
	n: string;
	c?: LonLat;
	/** どの温泉の宿か */ o?: string;
	u: string;
	q?: string;
}
interface Ledger {
	items: Item[];
	inns?: Inn[];
	prefNames?: Record<string, Titles>;
}

const COLORS = ["#7a8699", "#2f78c4", "#2aa198", "#8e6bbf", "#5bc0eb", "#b5542b", "#d6336c", "#6b4226", "#e0b100", "#3c9a3c"],
	UNKNOWN = "#9aa3ad",
	RED = "#d7263d",
	SOURCE = "#c0392b",
	DISTRICT = "#7a4a8c",
	INN = "#a8402a",
	/** 有名さの段ごとの、丸の出始めの zoom。名前はその 1.2 上から */ FROM = [0, 6, 7.5, 9],
	NAMES = 1.2;
const rgb = (hex: string, alpha = 255): RGBA => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(alpha) as RGBA;
/** ひらがなとカタカナを同じに見る */
const kana = (s = ""): string => s.toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const km = (a: LonLat, b: LonLat): number =>
	Math.hypot((b[0] - a[0]) * 111.32 * Math.cos(((a[1] + b[1]) * Math.PI) / 360), (b[1] - a[1]) * 110.57);
const circle = ([lon, lat]: LonLat, m: number): FocusShape => ({
	type: "Polygon",
	coordinates: [
		Array.from({ length: 49 }, (_, i) => {
			const a = (-2 * Math.PI * i) / 48;
			return [lon + (Math.cos(a) * m) / (111320 * Math.cos((lat * Math.PI) / 180)), lat + (Math.sin(a) * m) / 110570];
		}),
	],
});
const boxOf = (p: LonLat[]): [number, number, number, number] => boundsOf({ type: "LineString", coordinates: p } as FocusShape)!;
const HOME = { lon: 137.5, lat: 36.8, zoom: 5.4 };

async function onsen({ globe, t, lang }: Page): Promise<void> {
	const className = [
			t("Simple spring"),
			t("Chloride spring"),
			t("Bicarbonate spring"),
			t("Sulfate spring"),
			t("Carbon dioxide spring"),
			t("Iron spring"),
			t("Acidic spring"),
			t("Iodine spring"),
			t("Sulfur spring"),
			t("Radioactive spring"),
		],
		guessed: Record<string, string> = {
			osm: t("Estimated from place names on OpenStreetMap"),
			addr: t("Estimated from the address (GSI geocoder)"),
			muni: t("Placed at the municipal office"),
			region: t("Placed in the region only"),
			kyo: t("Placed at its onsen district"),
		},
		piped: Record<string, string> = {
			遠隔: t("Piped from a distant source"),
			運搬: t("Hot water is carried in by truck"),
			引湯元あり: t("Piped from another hot spring"),
		};
	const focus = focusOn(globe),
		data = dataLayers(globe),
		reader = buildReader({ tab: t("Open in a new tab"), close: t("Close") }),
		number = (v: number): string => v.toLocaleString(lang, { maximumFractionDigits: v < 10 ? 1 : 0 });
	globe.setLight(false);
	globe.setShown({ road: false, rail: false });

	const card = make("div", { className: "detail", hidden: true }),
		ranks = make("div", { className: "tabs" }),
		tabs = make("div", { className: "tabs" }),
		body = make("div"),
		tip = make("div", { id: "tip", hidden: true }),
		panel = buildPanel(t("Hot springs of Japan"), t, card, ranks, tabs, body);
	panel.classList.add("rich", "onsen");
	document.body.append(tip);
	body.textContent = t("Loading…");

	let db: Ledger;
	try {
		const r = await fetch(DATA, { credentials: "omit" });
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		db = (await r.json()) as Ledger;
	} catch (e) {
		body.replaceChildren(make("p", { role: "alert", textContent: `${t("Failed to load")}: ${(e as Error).message}` }));
		throw e;
	}
	const { items, inns = [], prefNames = {} } = db,
		byId = new Map(items.map((d) => [d.id, d])),
		springs = items.filter((d) => d.k === "o"),
		districts = items.filter((d) => d.k === "g"),
		members = new Map<string, Item[]>();
	for (const d of springs) for (const g of d.par ?? []) members.set(g, [...(members.get(g) ?? []), d]);
	/** 名前だけがかなの物は、それをよみにする */
	const reading = (d: Item): string | undefined =>
		d.r ?? (/^[ぁ-んァ-ヶー]+(温泉|鉱泉)?$/.test(d.n) ? d.n.replace(/温泉$/, "おんせん").replace(/鉱泉$/, "こうせん") : undefined);
	const names = new Map(
			items.map((d) => [d.id, lang === "ja" || lang === "zh" ? d.n : onsenName(lang, reading(d)) || d.en || d.n] as const),
		),
		nameOf = (d: Item): string => names.get(d.id)!,
		prefOf = (d: Item): string => {
			const v = d.p && prefNames[String(d.p).padStart(2, "0")];
			return v ? (v[lang] ?? v.en ?? v.ja ?? "") : "";
		},
		sourceOf = (d: Item): LonLat | null => d.s?.c ?? (d.s?.f ? (byId.get(d.s.f)?.c ?? null) : null),
		colorOf = (d: Item): string => (d.k === "g" ? DISTRICT : d.qc?.length ? COLORS[d.qc[0]] : UNKNOWN),
		fromOf = (d: Item): number => FROM[d.f ?? 3],
		flowOf = (d: Item): number | null => d.x?.reduce((s, r) => s + (r.fl ?? 0), 0) || null,
		depthOf = (d: Item): number | null => d.x?.find((r) => r.dp !== undefined)?.dp ?? null,
		deep = (v: number): string => (v < 0 ? t("Natural flow") : `${number(v)} m`);

	// 出す物：泉質（-1＝記載なし）と、重ねる物
	const kinds = new Set([...COLORS.keys(), -1]),
		over = { districts: false, sources: false, guessed: false, inns: false, only: false };
	let chosen: Item | null = null;
	const wanted = (d: Item): boolean =>
			d === chosen ||
			((over.guessed || !(d.a > 0)) && (!over.only || !!d.h) && (d.qc?.length ? d.qc.some((i) => kinds.has(i)) : kinds.has(-1))),
		/** 丸の半径 px */ radius = (zoom: number): number =>
			zoom < 8 ? 2.6 + (1.9 * Math.max(0, zoom - 4)) / 4 : 4.5 + (2.5 * Math.min(4, zoom - 8)) / 4;

	// 丸：下から、選んだ印・源泉の印・縁・色。大きさと出す数が変わる zoom の段ごとに組み直す
	interface Dot {
		at: LonLat;
		color: RGBA;
		r: number;
	}
	const WHITE: RGBA = [255, 255, 255, 255],
		dots = data.addData([] as Dot[], {
			kind: "points",
			getPosition: (d: Dot) => d.at,
			getColor: (d: Dot) => d.color,
			getRadius: (d: Dot) => d.r,
		});
	const step = (zoom: number): number => FROM.filter((z) => zoom >= z).length * 100 + Math.round(Math.min(12, zoom) * 2);
	let drawn = -1,
		shown: Item[] = [];
	const drawDots = (): void => {
		const { zoom } = globe.view,
			r = radius(zoom),
			list: Dot[] = [];
		drawn = step(zoom);
		shown = springs.filter((d) => (d === chosen || zoom >= fromOf(d)) && wanted(d)).sort((a, b) => (b.f ?? 3) - (a.f ?? 3));
		if (over.sources)
			for (const d of items) {
				const p = sourceOf(d);
				if (d.s && p && km(d.c, p) > 0.05) list.push({ at: p, color: rgb(SOURCE), r: r + 1 }, { at: p, color: WHITE, r: r - 1 });
			}
		for (const d of shown) {
			const c = rgb(colorOf(d));
			if (d === chosen) list.push({ at: d.c, color: rgb(RED), r: r + 6 }, { at: d.c, color: WHITE, r: r + 3.4 });
			else if (over.sources && d.s) list.push({ at: d.c, color: rgb(SOURCE), r: r + 3.6 }, { at: d.c, color: WHITE, r: r + 2.2 });
			if (d.a > 0) list.push({ at: d.c, color: c, r: r + 0.6 }, { at: d.c, color: WHITE, r: r - 1 });
			else list.push({ at: d.c, color: WHITE, r: r + 1.1 }, { at: d.c, color: c, r });
		}
		if (over.inns)
			for (const x of inns) if (x.c) list.push({ at: x.c, color: WHITE, r: r + 1.6 }, { at: x.c, color: rgb(INN), r: r + 0.4 });
		void dots.setData(list);
	};

	// 名前：見えている辺りの物だけを渡す（5,000 件を毎コマ調べない）
	const places = new Map<Item | Inn, Place>();
	const place = (key: Item | Inn, name: string, at: LonLat, from: number, color: string, more: object = {}): Place => {
		let p = places.get(key);
		if (!p)
			places.set(
				key,
				(p = {
					lon: at[0],
					lat: at[1],
					h: 0,
					props: { kind: "onsen", name },
					look: {
						rank: 60,
						from,
						to: 30,
						size: [
							[5, 11.5],
							[12, 13],
						],
						color,
						halo: "rgba(255,255,255,0.9)",
						drape: true,
						shift: [0.5, 0, 0.75, 0],
						...more,
					},
				}),
			);
		return p;
	};
	const middleOf = (d: Item): LonLat => {
		if (!d.poly) return d.c;
		const b = boxOf(d.poly);
		return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
	};
	const drawNames = (): void => {
		const { lon, lat, zoom } = globe.view,
			reach = (1.2 * Math.hypot(innerWidth, innerHeight) * metersPerPixel(zoom)) / 1000,
			near = (c: LonLat): boolean => km([lon, lat], c) < reach,
			list: Place[] = [];
		for (const d of shown)
			if ((d === chosen || zoom >= fromOf(d) + NAMES) && near(d.c)) {
				const p = place(d, nameOf(d), d.c, 0, d.a > 0 ? "#6a7380" : "#33404f");
				p.look!.rank = d === chosen ? 0 : 60 + 2 * (d.f ?? 3) + (d.a > 0 ? 1 : 0);
				list.push(p);
			}
		if (over.districts && zoom > 6.2)
			for (const d of districts)
				if (near(d.c)) list.push(place(d, nameOf(d), middleOf(d), 0, DISTRICT, { shift: undefined, bold: true, rank: 50 }));
		if (over.inns && zoom > 9.5) for (const x of inns) if (x.c && near(x.c)) list.push(place(x, x.n, x.c, 0, INN));
		globe.setNames({ sets: [list] });
	};
	let timer = 0;
	const later = (): void => {
		timer ||= window.setTimeout(() => {
			timer = 0;
			if (step(globe.view.zoom) !== drawn) drawDots();
			drawNames();
		}, 120);
	};
	globe.on("move", later);

	const faces = data.addData(
			districts.filter((d) => d.poly),
			{
				kind: "polygons",
				visible: false,
				getPolygon: (d: Item) => ({ type: "Polygon", coordinates: [d.poly] }),
				getFillColor: () => rgb(DISTRICT, 26),
				getLineColor: () => rgb(DISTRICT, 140),
				lineWidth: 1,
			},
		),
		pipes = data.addData(
			items.filter((d) => d.s && sourceOf(d) && km(d.c, sourceOf(d)!) > 0.05),
			{
				kind: "paths",
				visible: false,
				getPath: (d: Item) => ({ type: "LineString", coordinates: [d.c, sourceOf(d)!] }),
				getLineColor: () => rgb(SOURCE, 230),
				getLineWidth: () => 1.8,
			},
		);
	const redraw = (): void => {
		faces.setVisible(over.districts);
		pipes.setVisible(over.sources);
		drawDots();
		drawNames();
	};

	/** 選ぶ（地図・一覧・番付の共通の口） */
	function choose(d: Item | null, fly = true): void {
		chosen = d;
		reader.close();
		share({ o: d?.id ?? null });
		focus.outline(d?.poly ? { type: "Polygon", coordinates: [d.poly] } : d && d.a > 0 ? circle(d.c, d.a) : null, {
			color: RED,
			width: 2,
		});
		redraw();
		showCard();
		mark();
		if (!d || !fly) return;
		const from = sourceOf(d),
			box = boxOf(d.k === "g" ? [...(d.poly ?? [d.c]), ...(members.get(d.id) ?? []).map((m) => m.c)] : from ? [d.c, from] : [d.c]);
		goTo(box, d.a > 20000 ? 9 : d.a > 3000 ? 11 : 12.5);
	}
	/** その範囲が、盤に隠れない所に収まるように飛ぶ */
	function goTo(box: [number, number, number, number], most: number): void {
		const wide = innerWidth > 640,
			small = Math.max(box[2] - box[0], box[3] - box[1]) < 0.02,
			v = small
				? { lon: (box[0] + box[2]) / 2, lat: (box[1] + box[3]) / 2, zoom: most }
				: fit(box, wide ? innerWidth - 420 : innerWidth, wide ? innerHeight : innerHeight * 0.5, most);
		const to = beside({ ...v, zoom: Math.max(5, v.zoom - (small ? 0 : 0.4)) });
		// 番付を開いている時は、番付と盤の間へ
		if (wide && era) to.lon -= (sheet.offsetWidth * metersPerPixel(to.zoom)) / 2 / 111320 / Math.cos((to.lat * Math.PI) / 180);
		void globe.flyTo({ ...to, pitch: 0, bearing: 0 });
	}

	// 札
	const swatch = (color: string): HTMLElement => {
			const i = make("i", { className: "sw" });
			i.style.background = color;
			return i;
		},
		row = (label: string, ...value: (Node | string | null | undefined)[]): HTMLElement[] => {
			const some = value.filter((v) => v != null && v !== "") as (Node | string)[];
			return some.length ? [make("div", { className: "m" }, make("span", { textContent: label }), make("b", {}, ...some))] : [];
		},
		go = (d: Item): HTMLElement =>
			make("button", { type: "button", className: "go", textContent: nameOf(d), onclick: () => choose(d) }),
		away = (href: string, textContent: string): HTMLElement =>
			/^https?:/.test(href) ? make("a", { href, textContent, target: "_blank", rel: "noopener" }) : make("span", { textContent }),
		between = (list: HTMLElement[]): (Node | string)[] => list.flatMap((e, i) => (i ? [" · ", e] : [e])),
		/** 成分の記号（日本語の書き物は、日本語の時だけ） */ readable = (s?: string): string | null =>
			s && (lang === "ja" || !/[一-龥ぁ-ん]/.test(s)) ? s : null;
	function showCard(): void {
		card.hidden = !chosen;
		if (!chosen) return;
		const d = chosen,
			ja = lang === "ja",
			also = [ja ? null : d.n, d.r].filter((s) => s && s !== nameOf(d)),
			article = articleOf(d.w, ja ? "ja" : lang),
			measured = d.x ?? [],
			one = measured.length === 1 ? measured[0] : null,
			{ s } = d,
			from = sourceOf(d),
			origin = s?.f ? byId.get(s.f) : undefined,
			far = s?.d ? s.d / 1000 : from ? km(d.c, from) : null,
			list = (title: string, ...rows: HTMLElement[]): HTMLElement[] =>
				rows.length ? [make("small", { textContent: title }), make("ul", {}, ...rows)] : [];
		card.replaceChildren(
			make(
				"header",
				{},
				swatch(colorOf(d)),
				make("b", { textContent: nameOf(d) }),
				make("button", { type: "button", textContent: "×", ariaLabel: t("Close"), onclick: () => choose(null) }),
			),
			make("small", {
				textContent: [d.k === "g" ? t("Onsen district") : "", prefOf(d), ja ? d.m : "", ...also].filter(Boolean).join(" · "),
			}),
			make(
				"div",
				{ className: "chips" },
				...(d.qc ?? []).map((i) => {
					const c = make("span", { textContent: className[i] });
					c.style.background = COLORS[i];
					return c;
				}),
			),
			...row(t("Spring quality"), ja ? d.q : null),
			...row(t("Temperature"), d.t === undefined ? null : `${number(d.t)} °C`),
			...row("pH", d.ph === undefined ? null : number(d.ph)),
			...row(t("Liquid"), ja ? d.l : null),
			...(one
				? [
						...row(t("Well depth"), one.dp === undefined ? null : deep(one.dp)),
						...row(t("Flow rate"), one.fl === undefined ? null : `${number(one.fl)} L/min`),
						...row(t("Composition"), readable(one.f)),
					]
				: list(
						t("Records in the hot spring list"),
						...measured.map((r) =>
							make(
								"li",
								{},
								make("b", { textContent: r.n }),
								" ",
								[
									r.t === undefined ? "" : `${number(r.t)} °C`,
									r.ph === undefined ? "" : `pH ${number(r.ph)}`,
									r.fl === undefined ? "" : `${number(r.fl)} L/min`,
									r.dp === undefined ? "" : deep(r.dp),
									readable(r.f),
								]
									.filter(Boolean)
									.join(" · "),
							),
						),
					)),
			...row("江戸の番付", ja ? d.bz?.join("・") : null),
			...row(
				t("Position"),
				d.a > 0
					? `${guessed[d.e ?? ""] ?? t("Estimated position")} (±${d.a >= 1000 ? `${number(d.a / 1000)} km` : `${number(d.a)} m`})`
					: d.cs
						? t("From the hot spring list")
						: t("From Wikipedia or Wikidata"),
			),
			...row(t("Part of"), ...between((d.par ?? []).flatMap((id) => byId.get(id) ?? []).map(go))),
			...(members.has(d.id) && d.k === "g"
				? [
						make("small", { textContent: t("Hot springs in this district") }),
						make(
							"div",
							{},
							...between([...members.get(d.id)!].sort((a, b) => nameOf(a).localeCompare(nameOf(b), lang)).map(go)),
						),
					]
				: []),
			...(s
				? [
						make(
							"div",
							{ className: "source" },
							make("b", { textContent: piped[s.k ?? ""] ?? t("The source lies away from the town") }),
							far ? ` (${t("about $1 km", number(far))})` : "",
							...(origin ? [make("div", {}, `${t("Source")}: `, go(origin))] : []),
							...(ja && !origin && s.fn ? [make("div", { textContent: `${t("Source")}: ${s.fn}` })] : []),
							...(ja && s.x ? [make("q", { textContent: s.x })] : []),
							...(from && !origin
								? [
										make("button", {
											type: "button",
											className: "go",
											textContent: t("Show the source"),
											onclick: () => goTo(boxOf([d.c, from]), 13),
										}),
									]
								: []),
						),
					]
				: []),
			...list(
				t("Secluded hot spring inns"),
				...(d.h ?? []).flatMap((i) => inns[i] ?? []).map((x) => make("li", {}, away(x.u, x.n), ja && x.q ? ` ${x.q}` : "")),
			),
			make(
				"footer",
				{},
				...(article ? [reader.link("Wikipedia", article)] : []),
				...(d.site ? [away(d.site, `${t("Official site")} ↗`)] : []),
			),
		);
		panel.scrollTop = 0;
	}

	// 表示・一覧
	const check = (sw: HTMLElement, text: string, count: number | null, on: boolean, run: (on: boolean) => void): HTMLElement => {
		const box = make("input", { type: "checkbox", checked: on });
		box.onchange = () => {
			run(box.checked);
			redraw();
		};
		return make("label", {}, box, sw, text, make("small", { textContent: count === null ? "" : number(count) }));
	};
	let view = "layers";
	function showView(): void {
		tabs.replaceChildren(
			...[
				["layers", t("Layers")],
				["list", t("List")],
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
		if (view === "list") return showList();
		const every = (on: boolean): void => {
				for (const i of [...COLORS.keys(), -1]) on ? kinds.add(i) : kinds.delete(i);
				redraw();
				showView();
			},
			ring = swatch("#fff");
		ring.classList.add("ring");
		body.replaceChildren(
			make("h2", { textContent: t("Spring type") }),
			...[...COLORS.keys(), -1].map((i) =>
				check(
					swatch(i < 0 ? UNKNOWN : COLORS[i]),
					i < 0 ? t("Not recorded") : className[i],
					springs.filter((d) => (i < 0 ? !d.qc?.length : d.qc?.includes(i))).length,
					kinds.has(i),
					(on) => (on ? kinds.add(i) : kinds.delete(i)),
				),
			),
			make(
				"div",
				{ className: "row" },
				make("button", { type: "button", textContent: t("All"), onclick: () => every(true) }),
				make("button", { type: "button", textContent: t("None"), onclick: () => every(false) }),
			),
			make("h2", { textContent: t("Overlays") }),
			check(swatch(DISTRICT), t("Onsen districts"), districts.length, over.districts, (on) => (over.districts = on)),
			check(
				swatch(SOURCE),
				t("Sources away from the town"),
				items.filter((d) => d.s).length,
				over.sources,
				(on) => (over.sources = on),
			),
			check(ring, t("Estimated positions"), springs.filter((d) => d.a > 0).length, over.guessed, (on) => (over.guessed = on)),
			check(swatch(INN), t("Secluded hot spring inns"), inns.length, over.inns, (on) => (over.inns = on)),
			check(swatch("none"), t("Only hot springs with such an inn"), null, over.only, (on) => (over.only = on)),
			make("p", {
				textContent: t(
					"Filled dots have measured coordinates (hot spring list, Wikipedia, Wikidata); hollow rings were placed by searching place names and addresses. A red outer ring means the source is far from the town.",
				),
			}),
			make("small", {
				textContent: t(
					"Data: hot spring list (compiled from Wikipedia and years of visits on site), Japanese Wikipedia (CC BY-SA 4.0), Wikidata (CC0), © OpenStreetMap contributors (ODbL), GSI, Japan Secluded Hot Spring Association",
				),
			}),
		);
	}
	const asked = { pref: "", kind: "", sort: "", find: "" };
	function showList(): void {
		const pick = (key: "pref" | "kind" | "sort", label: string, list: [string, string][]): HTMLSelectElement => {
				const s = make(
					"select",
					{ ariaLabel: label },
					...list.map(([value, textContent]) => make("option", { value, textContent })),
				);
				s.value = asked[key];
				s.onchange = () => {
					asked[key] = s.value;
					fill();
				};
				return s;
			},
			pref = pick("pref", t("Prefecture"), [
				["", t("All prefectures")],
				...Object.entries(prefNames)
					.sort()
					.map(([c, v]): [string, string] => [c, v[lang] ?? v.en ?? v.ja ?? c]),
			]),
			find = make("input", { type: "search", value: asked.find, placeholder: t("Search by name"), ariaLabel: t("Search by name") }),
			count = make("small"),
			list = make("ol"),
			more = make("div");
		const by: Record<string, (d: Item) => number | null> = {
				t: (d) => d.t ?? null,
				ph: (d) => d.ph ?? null,
				fl: flowOf,
				dp: depthOf,
			},
			said: Record<string, (v: number) => string> = {
				t: (v) => `${number(v)} °C`,
				ph: (v) => `pH ${number(v)}`,
				fl: (v) => `${number(v)} L/min`,
				dp: deep,
			},
			only: Record<string, (d: Item) => boolean> = {
				g: (d) => d.k === "g",
				s: (d) => !!d.s,
				h: (d) => !!d.h,
				e: (d) => d.a > 0,
			};
		let rows: Item[] = [],
			put = 0;
		/** 続きの 100 行を足す */
		const next = (): void => {
			list.append(
				...rows.slice(put, (put += 100)).map((d) => {
					const v = by[asked.sort]?.(d) ?? null,
						li = make(
							"li",
							{ onclick: () => choose(d) },
							swatch(colorOf(d)),
							make("span", { textContent: nameOf(d) }),
							make("small", { textContent: v === null ? prefOf(d) : said[asked.sort](v) }),
						);
					li.dataset.id = d.id;
					return li;
				}),
			);
			mark();
		};
		const fill = (): void => {
			const q = kana(find.value.trim());
			asked.find = find.value;
			rows = items.filter(
				(d) =>
					(!asked.pref || d.p === +asked.pref) &&
					(!asked.kind || only[asked.kind](d)) &&
					(!q || [d.n, d.r, d.en, nameOf(d), d.m].some((s) => s && kana(s).includes(q))),
			);
			const v = by[asked.sort],
				word = (d: Item): string => (lang === "ja" ? kana(d.r ?? d.n) : nameOf(d)),
				order = new Intl.Collator(lang).compare;
			rows.sort(
				(a, b) =>
					(v ? (v(b) ?? -Infinity) - (v(a) ?? -Infinity) || 0 : asked.sort ? 0 : (a.f ?? 3) - (b.f ?? 3)) ||
					order(word(a), word(b)),
			);
			count.textContent = t("$1 places", number(rows.length));
			list.replaceChildren();
			put = 0;
			next();
		};
		new IntersectionObserver((e) => e.at(-1)!.isIntersecting && put < rows.length && next()).observe(more);
		find.oninput = fill;
		pref.addEventListener("change", () => {
			if (pref.value) goTo(boxOf(rows.length ? rows.map((d) => d.c) : [[HOME.lon, HOME.lat]]), 10);
		});
		body.replaceChildren(
			make(
				"div",
				{ className: "row" },
				pref,
				pick("kind", t("All"), [
					["", t("All")],
					["g", t("Onsen districts")],
					["s", t("Sources away from the town")],
					["h", t("Secluded hot spring inns")],
					["e", t("Estimated positions")],
				]),
			),
			make(
				"div",
				{ className: "row" },
				find,
				pick("sort", t("Sort"), [
					["", t("Sort")],
					["n", t("Name")],
					["t", t("Temperature")],
					["ph", "pH"],
					["fl", t("Flow rate")],
					["dp", t("Well depth")],
				]),
			),
			count,
			list,
			more,
		);
		fill();
	}

	// 温泉番付（現代・江戸）：1 枚の絵。名を押すと選ぶ
	const sheet = make("section", { id: "banzuke", hidden: true }),
		prefCode = new Map(Object.entries(prefNames).map(([c, v]) => [(v.ja ?? "").replace(/[都府県]$/, ""), +c])),
		byName = new Map(items.map((d) => [`${d.p}:${d.n}`, d])),
		byRank = new Map(items.flatMap((d) => (d.bz ?? []).map((r) => [r, d] as const)));
	let era = "";
	document.body.append(sheet);
	const closeSheet = (): boolean => {
		if (!era) return false;
		era = "";
		sheet.hidden = true;
		mark();
		return true;
	};
	async function openSheet(to: string, title: string): Promise<void> {
		if (era === to) return void closeSheet();
		era = to;
		mark();
		const r = await fetch(asset(`pages/onsen-${to}.svg`));
		if (!r.ok) throw new Error(`HTTP ${r.status}`);
		const svg = document.adoptNode(new DOMParser().parseFromString(await r.text(), "image/svg+xml").documentElement);
		if (era !== to) return;
		for (const g of svg.querySelectorAll<SVGElement>(".spa")) {
			const [pref, name] = (g.dataset.r ?? ":").split(":"),
				d = (to === "edo" && byRank.get(g.dataset.n!)) || byName.get(`${prefCode.get(pref)}:${name}`);
			if (d) g.dataset.id = d.id;
			else g.querySelector("title")?.append(` (${t("not found on the map")})`);
		}
		svg.onclick = (e) => {
			const id = (e.target as Element).closest<SVGElement>("[data-id]")?.dataset.id;
			if (!id) return;
			if (innerWidth <= 640) closeSheet();
			choose(byId.get(id)!);
		};
		sheet.replaceChildren(
			make(
				"header",
				{},
				make("b", { textContent: title }),
				make("button", { type: "button", textContent: "×", ariaLabel: t("Close"), onclick: closeSheet }),
			),
			svg,
		);
		sheet.hidden = false;
		mark();
	}
	const eras = [
		["modern", t("Modern"), t("Hot spring rankings (modern)")],
		["edo", t("Edo period"), t("Hot spring rankings (Edo period)")],
	].map(([id, textContent, title]) => {
		const b = make("button", { type: "button", textContent, title });
		b.dataset.era = id;
		b.onclick = () => void openSheet(id, title).catch((e: Error) => body.prepend(make("p", { role: "alert", textContent: e.message })));
		return b;
	});
	ranks.append(make("small", { textContent: t("Hot spring rankings") }), ...eras);
	/** 一覧と番付の、選んだ物の印 */
	function mark(): void {
		for (const b of eras) b.ariaPressed = String(b.dataset.era === era);
		for (const e of document.querySelectorAll<HTMLElement | SVGElement>(".onsen li, #banzuke [data-id]"))
			e.classList.toggle("on", e.dataset.id === chosen?.id);
	}

	// 地図の上で：乗せる＝名前と泉質、押す＝選ぶ
	const hit = (x: number, y: number): Item | Inn | null => {
		const at = globe.unproject(x, y);
		if (!at) return null;
		const { zoom } = globe.view,
			px = metersPerPixel(zoom) / 1000,
			here: LonLat = [at[0], at[1]],
			r = radius(zoom) + 5;
		let best: [number, Item | Inn] | null = null;
		const near = (c: LonLat, d: Item | Inn, wide = 0): void => {
			const gap = km(here, c) / px;
			if (gap > r + wide) return;
			let far = gap;
			if (gap > r) {
				// 丸の右の名前の上
				const s = globe.project(c);
				if (!s || Math.abs(s[1] - y) > 9 || x < s[0] || x > s[0] + 10 + wide) return;
				far = r + Math.abs(s[1] - y);
			}
			if (!best || far < best[0]) best = [far, d];
		};
		for (const d of shown)
			near(d.c, d, zoom >= fromOf(d) + NAMES ? 12 * [...nameOf(d)].reduce((n, c) => n + (c > "\u2e80" ? 1 : 0.55), 0) : 0);
		if (over.inns) for (const i of inns) if (i.c) near(i.c, i);
		if (over.sources)
			for (const d of items) {
				const p = d.s && sourceOf(d);
				if (p) near(p, d);
			}
		return best?.[1] ?? null;
	};
	let frame = 0;
	globe.element.addEventListener("pointermove", (e) => {
		if (e.pointerType === "touch" || e.buttons) return void (tip.hidden = true);
		frame ||= requestAnimationFrame(() => {
			frame = 0;
			const d = hit(e.clientX, e.clientY);
			tip.hidden = !d;
			globe.element.style.cursor = d ? "pointer" : "";
			if (!d) return;
			if ("u" in d)
				tip.replaceChildren(
					make("b", { textContent: d.n }),
					make("div", { textContent: t("Member inn of the Japan Secluded Hot Spring Association") }),
				);
			else
				tip.replaceChildren(
					make("b", { textContent: nameOf(d) }),
					` ${prefOf(d)}`,
					...(d.qc ? [make("div", { textContent: d.qc.map((i) => className[i]).join(" · ") })] : []),
					...(d.t === undefined ? [] : [make("div", { textContent: `${t("Temperature")}: ${number(d.t)} °C` })]),
					...(d.a > 0 ? [make("div", { textContent: t("Estimated position") })] : []),
				);
			tip.style.left = `${Math.min(e.clientX + 14, innerWidth - 230)}px`;
			tip.style.top = `${Math.min(e.clientY + 14, innerHeight - 90)}px`;
		});
	});
	globe.element.addEventListener("pointerleave", () => (tip.hidden = true));
	globe.claim((x, y) => {
		const d = hit(x, y);
		if (!d) return;
		if (!("u" in d)) choose(d, false);
		else if (d.o && byId.has(d.o)) choose(byId.get(d.o)!, false);
	});
	addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !(e.target as Element).closest?.("input,select"))
			reader.close() || closeSheet() || (chosen && choose(null));
	});

	showView();
	const first = byId.get(new URLSearchParams(location.search).get("o") ?? "");
	if (first) choose(first, !location.hash);
	else redraw();
	await Promise.all([dots.ready, faces.ready, pipes.ready]);
	Object.assign(window, { onsenReady: true });
}
void startPage("onsen.json", { card: false, planets: false, photo: false, view: { ...beside(HOME), pitch: 0 } }, onsen);
