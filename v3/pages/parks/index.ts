// 国立公園（v2 の /japan/parks と /globe/parks を 1 つに）：日本 35・アメリカ合衆国 63。写真の一覧から選ぶと、飛んで行き、公園の外を暗くして指す。
// 台帳（名前 26 言語・写真・面積・指定日）と区域は、v2 と同じ GitHub Pages の ortho-data。写真と Wikipedia の冒頭は、開いた時に元から読む。
// URL：?in=jp|us・?p=<公園の id>。← → で隣の公園、Esc で一覧へ
import { focusOn } from "../../data/focus.ts";
import type { FocusShape } from "../../data/focus.ts";
import { dataLayers } from "../../data/index.ts";
import type { ShapeLayer } from "../../data/index.ts";
import { fit } from "../../drop/zone.ts";
import { metersPerPixel } from "../../src/camera.ts";
import { make } from "../../part/index.ts";
import type { Local, OverlayStyle } from "../../src/overlay.ts";
import { areasOf } from "../areas.ts";
import type { Area } from "../areas.ts";
import { buildPanel, startPage } from "../page.ts";
import type { Page, Words } from "../page.ts";
import { articleOf, buildReader, summaryOf } from "../wiki.ts";
import type { Titles } from "../wiki.ts";
import "./parks.css";

const DATA = "https://kenjiyoshidahome2026-bit.github.io/ortho-data/",
	ZONES = "https://api.ortho-earth.com/bucket/GIS/pbf/nps_all";
interface Park {
	id: string;
	key?: string;
	name: Titles;
	wiki?: Titles;
	region: string;
	bbox: [number, number, number, number];
	photo?: { src?: string; thumb?: string; artist?: string; license?: string; licenseUrl?: string; page?: string };
	site?: string;
	siteEn?: string;
	desc?: string;
	/* 日本 */ designated?: string;
	areaHa?: number;
	prefs?: string[];
	/* アメリカ */ established?: string;
	areaKm2?: number;
	visitors?: number | null;
	states?: string[];
}
type Where = "jp" | "us";
/** 国ごとに違う所 */
interface Land {
	list: string;
	shapes: string;
	title: string;
	sub: string;
	note: string;
	order: string;
	places: string;
	since: string;
	/** 地方（一覧の並びと同じ順） */ regions: Record<string, string>;
	/** 押した時だけ読む層：地種区分・他の NPS ユニット。値 → [名前, 色] */ more: {
		label: string;
		by: string;
		kinds: Record<string, [string, string]>;
	};
}
const landsOf = (t: Words): Record<Where, Land> => ({
	jp: {
		list: "japan/parks.json",
		shapes: "japan/parks.geopbf",
		title: t("National Parks of Japan"),
		sub: "$1 parks. Click one to fly there — the boundaries are the Ministry of the Environment's official park areas.",
		note: t(
			"Boundaries: Ministry of the Environment, Japan (national park areas). Names and links: Wikidata. Photos: Wikimedia Commons, each with its own licence.",
		),
		order: t("North to south"),
		places: t("Prefectures"),
		since: t("Designated"),
		regions: {
			hokkaido: t("Hokkaidō"),
			tohoku: t("Tōhoku"),
			kanto: t("Kantō"),
			chubu: t("Chūbu"),
			kinki: t("Kinki"),
			"chugoku-shikoku": t("Chūgoku & Shikoku"),
			"kyushu-okinawa": t("Kyūshū & Okinawa"),
		},
		more: {
			label: t("Zone types"),
			by: "地域区",
			kinds: {
				特別保護地区: [t("Special Protection Zone"), "#1b5e20"],
				第1種特別地域: [t("Class 1 Special Zone"), "#2e7d32"],
				第2種特別地域: [t("Class 2 Special Zone"), "#7cb342"],
				第3種特別地域: [t("Class 3 Special Zone"), "#c0ca33"],
				普通地域: [t("Ordinary Zone"), "#fff176"],
				海域公園地区: [t("Marine Park Zone"), "#29b6f6"],
				区分未定: [t("Undetermined"), "#9e9e9e"],
			},
		},
	},
	us: {
		list: "us/parks-us.json",
		shapes: "us/parks-us.geopbf",
		title: t("National Parks of the United States"),
		sub: "$1 parks. Click one to fly there — the boundaries are the National Park Service's official park areas.",
		note: t(
			"Boundaries: National Park Service (public domain). Facts: NPS, via Wikipedia's list of national parks. Names and links: Wikidata. Photos: Wikimedia Commons, each with its own licence.",
		),
		order: t("West to east"),
		places: t("States"),
		since: t("Established"),
		regions: {
			alaska: t("Alaska"),
			"pacific-west": t("Pacific West"),
			intermountain: t("Intermountain"),
			midwest: t("Midwest"),
			southeast: t("Southeast"),
			northeast: t("Northeast"),
		},
		more: {
			label: t("Other NPS units"),
			by: "group",
			kinds: {
				monument: [t("National monuments"), "#c98a2b"],
				historic: [t("Historic sites, memorials & battlefields"), "#b05a7a"],
				shore: [t("Seashores, lakeshores & rivers"), "#3a8fd0"],
				recreation: [t("Recreation areas"), "#7a9a3a"],
				preserve: [t("Preserves & reserves"), "#6a8a5a"],
				trail: [t("Trails & parkways"), "#8a6ad0"],
				other: [t("Other designations"), "#9e9e9e"],
			},
		},
	},
});
/** 盤（広い画面＝右の 420px・狭い画面＝下半分）を避けて、その場所が残りの真ん中に来る視点 */
function beside(v: { lon: number; lat: number; zoom: number }): { lon: number; lat: number; zoom: number } {
	const deg = metersPerPixel(v.zoom) / 111320;
	return innerWidth > 640
		? { ...v, lon: v.lon + (210 * deg) / Math.cos((v.lat * Math.PI) / 180) }
		: { ...v, lat: Math.max(-80, v.lat - innerHeight * 0.24 * deg) };
}
const HOME = { jp: { lon: 137.2, lat: 36.8, zoom: 4.6 }, us: { lon: -108, lat: 44, zoom: 3.4 } };
const rgb = (hex: string, alpha: number): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).concat(alpha);
const share = (set: Record<string, string | null>): void => {
	const u = new URL(location.href);
	for (const [k, v] of Object.entries(set)) v === null ? u.searchParams.delete(k) : u.searchParams.set(k, v);
	history.replaceState(null, "", u);
};

async function parks({ globe, t, lang }: Page): Promise<void> {
	const lands = landsOf(t),
		focus = focusOn(globe),
		reader = buildReader({ tab: t("Open in a new tab"), close: t("Close") }),
		number = (n: number, digits = 0): string => n.toLocaleString(lang, { maximumFractionDigits: digits }),
		name = (v: Titles | undefined): string => v?.[lang] ?? v?.en ?? v?.ja ?? "",
		button = (text: string, run: () => void, set: Partial<HTMLButtonElement> = {}): HTMLButtonElement =>
			make("button", { type: "button", textContent: text, onclick: run, ...set });
	const asked = new URLSearchParams(location.search);
	let where: Where = asked.get("in") === "us" ? "us" : "jp";

	// 昼の面だけを見せる（夜の側では公園の色が見えない）
	globe.setLight(false);

	// 盤
	const sub = make("small"),
		tabs = make("div", { className: "tabs", role: "group" }),
		find = make("input", { type: "search", placeholder: t("Search parks…"), ariaLabel: t("Search parks…") }),
		sort = make("select", { ariaLabel: t("Sort") }),
		regions = make("div", { className: "chips" }),
		more = make("div", { className: "more" }),
		tools = make("div", {}, make("div", { className: "row" }, find, sort), regions, more),
		body = make("div"),
		note = make("small");
	const panel = buildPanel(t("National Parks of Japan"), t, tabs, sub, tools, body, note);
	panel.classList.add("parks");

	let list: Park[] = [],
		shapes = new Map<string, Area[]>(),
		all: Area[] = [],
		placeNames: Record<string, Titles> = {},
		region = "",
		current: Park | null = null,
		layer: ShapeLayer | null = null,
		turn = 0;
	const land = (): Land => lands[where],
		since = (p: Park): string => p.designated ?? p.established ?? "",
		size = (p: Park): number => p.areaKm2 ?? (p.areaHa ?? 0) / 100,
		placesOf = (p: Park): string[] => (p.prefs ?? p.states ?? []).map((c) => name(placeNames[c]) || c),
		shapeOf = (id: string): FocusShape | null => {
			const a = shapes.get(id);
			return a ? { type: "GeometryCollection", geometries: a.map((x) => x.shape) } : null;
		};
	const visible = (): Park[] => {
		const q = find.value.trim().toLowerCase(),
			out = list.filter(
				(p) =>
					(!region || p.region === region) &&
					(!q || [p.name.ja, p.name.en, name(p.name), p.key, ...placesOf(p)].some((s) => s?.toLowerCase().includes(q))),
			);
		if (sort.value === "name") out.sort((a, b) => name(a.name).localeCompare(name(b.name), lang));
		if (sort.value === "year") out.sort((a, b) => since(a).localeCompare(since(b)));
		if (sort.value === "area") out.sort((a, b) => size(b) - size(a));
		return out;
	};
	const picture = (src: string | undefined): Node[] => {
		if (!src) return [];
		const i = make("img", { src, alt: "", loading: "lazy", decoding: "async", referrerPolicy: "no-referrer" });
		i.onerror = () => i.remove();
		return [i];
	};
	let lit: string | null = null;
	const light = (id: string | null): void => {
		if (id === lit) return;
		lit = id;
		focus.outline(id ? shapeOf(id) : null, { width: 2 });
		for (const c of body.querySelectorAll<HTMLElement>(".card")) c.classList.toggle("lit", c.dataset.id === id);
	};
	const showList = (): void => {
		const some = visible();
		tools.hidden = false;
		body.replaceChildren(
			some.length
				? make(
						"div",
						{ className: "grid" },
						...some.map((p) => {
							const c = make(
								"button",
								{ type: "button", className: "card", onclick: () => show(p) },
								...picture(p.photo?.thumb ?? p.photo?.src),
								make("i", { textContent: since(p).slice(0, 4) }),
								make(
									"span",
									{},
									make("b", { textContent: name(p.name) }),
									make("small", { textContent: placesOf(p).join(" · ") }),
								),
							);
							c.dataset.id = p.id;
							c.onpointerenter = () => light(p.id);
							c.onpointerleave = () => light(null);
							return c;
						}),
					)
				: make("p", { textContent: t("No park matches.") }),
		);
	};
	const fact = (label: string, value: string): HTMLElement =>
		make("div", {}, make("small", { textContent: label }), make("b", { textContent: value }));
	const showDetail = (p: Park): void => {
		const text = make("p", { textContent: t("Loading…") }),
			article = articleOf(p.wiki, lang),
			site = lang === "ja" ? p.site : (p.siteEn ?? p.site),
			away = (href: string, textContent: string): HTMLAnchorElement =>
				make("a", { href, textContent, target: "_blank", rel: "noopener" }),
			ph = p.photo;
		tools.hidden = true;
		body.replaceChildren(
			make(
				"div",
				{ className: "nav" },
				button(`← ${t("Back to list")}`, back),
				button("‹", () => step(-1), { ariaLabel: t("Previous park") }),
				button("›", () => step(1), { ariaLabel: t("Next park") }),
			),
			make("figure", {}, ...picture(ph?.src), make("figcaption", { textContent: name(p.name) })),
			make(
				"div",
				{ className: "facts" },
				fact(land().since, new Date(`${since(p)}T00:00:00Z`).toLocaleDateString(lang, { dateStyle: "long", timeZone: "UTC" })),
				fact(t("Area"), t("$1 km²", number(size(p), size(p) < 100 ? 1 : 0))),
				...(p.visitors ? [fact(t("Visitors"), number(p.visitors))] : []),
				fact(t("Region"), land().regions[p.region] ?? p.region),
				fact(land().places, placesOf(p).join(" · ")),
			),
			text,
			make(
				"div",
				{ className: "links" },
				...(article ? [reader.link(t("Read on Wikipedia"), article)] : []),
				...(site ? [away(site, `${t("Official site")} ↗`)] : []),
			),
		);
		if (ph?.src) {
			const [a, b, c] = t("Photo: $1 ($2)", "\u0001", "\u0001").split("\u0001");
			body.append(
				make(
					"small",
					{},
					a,
					ph.page ? away(ph.page, ph.artist || "Wikimedia Commons") : ph.artist || "Wikimedia Commons",
					b,
					ph.licenseUrl ? away(ph.licenseUrl, ph.license ?? "") : (ph.license ?? ""),
					c,
				),
			);
		}
		panel.scrollTop = 0;
		void (article ? summaryOf(article) : Promise.resolve("")).then((s) => {
			text.textContent = s || p.desc || "";
		});
	};
	const point = (p: Park): void => void focus.spotlight(shapeOf(p.id), { opacity: 0.32 });
	function show(p: Park, fly = true): void {
		current = p;
		light(null);
		reader.close();
		showDetail(p);
		point(p);
		share({ in: where, p: p.id });
		if (!fly) return;
		// 盤に隠れない所に収め、少し傾けて眺める
		const wide = innerWidth > 640,
			v = fit(p.bbox, wide ? innerWidth - 420 : innerWidth, wide ? innerHeight : innerHeight * 0.5, 11);
		void globe.flyTo({ ...beside({ ...v, zoom: v.zoom - 0.2 }), pitch: 42, bearing: 0 });
	}
	function back(): void {
		current = null;
		reader.close();
		focus.spotlight(null);
		showList();
		share({ p: null });
	}
	function step(d: number): void {
		const some = visible(),
			i = some.findIndex((p) => p.id === current?.id);
		if (some.length) show(some[(Math.max(0, i) + d + some.length) % some.length]);
	}
	addEventListener(
		"keydown",
		(e) => {
			if (!current || (e.target as Element).closest?.("input,select")) return;
			if (e.key === "ArrowRight") step(1);
			else if (e.key === "ArrowLeft") step(-1);
			else if (e.key === "Escape") reader.close() || back();
			else return;
			e.preventDefault();
			e.stopImmediatePropagation();
		},
		true,
	);
	find.oninput = sort.onchange = showList;

	// 押した時だけ読む層（地種区分・他の NPS ユニット）
	let extra: { show(on: boolean): void; remove(): void } | null = null;
	const openMore = async (say: (s: string) => void): Promise<typeof extra> => {
		const { kinds, by } = land().more;
		if (where === "us") {
			const rows = await areasOf(`${DATA}us/nps-units.geopbf`),
				l = dataLayers(globe).addData(rows, {
					kind: "polygons",
					getPolygon: (a: Area) => a.shape,
					getFillColor: (a: Area) => rgb((kinds[String(a.props[by])] ?? kinds.other)[1], 105),
					getLineColor: (a: Area) => rgb((kinds[String(a.props[by])] ?? kinds.other)[1], 230),
					lineWidth: 0.8,
				});
			await l.ready;
			return { show: (on) => l.setVisible(on), remove: () => l.remove() };
		}
		say(t("Loading zone types… (10 MB, first time only)"));
		const w = new Worker(new URL("./zones.worker.ts", import.meta.url), { type: "module" }),
			local = await new Promise<Local>((ok, no) => {
				w.onmessage = ({ data }: MessageEvent<{ local?: Local; error?: string }>) =>
					data.local ? ok(data.local) : no(new Error(data.error));
				w.onerror = (e) => no(new Error(e.message));
				w.postMessage({ url: ZONES, by });
			}).finally(() => w.terminate()),
			style: OverlayStyle = {
				by,
				color: null,
				colors: Object.fromEntries(Object.entries(kinds).map(([k, [, c]]) => [k, c])),
				fill: 0.5,
				width: 0.4,
			};
		return {
			show: (on) => globe.setSheet("zones", on ? { ...local, style, mute: true } : null),
			remove: () => globe.setSheet("zones", null),
		};
	};
	const paint = (faded: boolean): void =>
		void layer?.setColors({ getFillColor: [90, 200, 130, faded ? 0 : 60], getLineColor: [40, 120, 75, 255] });
	const buildMore = (): void => {
		extra?.remove();
		extra = null;
		const { label, kinds } = land().more,
			state = make("small"),
			key = make(
				"div",
				{ className: "key", hidden: true },
				...Object.values(kinds).map(([n, c]) => {
					const i = make("i");
					i.style.background = c;
					return make("span", {}, i, n);
				}),
			),
			b = button(label, () => void turnOn(), { ariaPressed: "false" });
		let on = false;
		const turnOn = async (): Promise<void> => {
			const mine = turn;
			on = !on;
			b.ariaPressed = String(on);
			key.hidden = !on;
			if (on && !extra) {
				b.disabled = true;
				state.textContent = t("Loading…");
				try {
					const got = await openMore((s) => (state.textContent = s));
					if (mine !== turn) return got?.remove();
					extra = got;
					state.textContent = "";
				} catch (e) {
					state.textContent = `${t("Failed to load")}: ${(e as Error).message}`;
				}
				b.disabled = false;
			}
			extra?.show(on);
			paint(on && !!extra && where === "jp");
		};
		more.replaceChildren(b, " ", state, key);
	};

	// 地図の上で：乗せる＝縁・押す＝選ぶ
	const at = (x: number, y: number): string | null => {
		const p = globe.unproject(x, y);
		return p && ((all.find((a) => a.has(p[0], p[1]))?.props.id as string | undefined) ?? null);
	};
	let frame = 0;
	globe.element.addEventListener("pointermove", (e) => {
		if (e.pointerType === "touch" || e.buttons) return;
		frame ||= requestAnimationFrame(() => {
			frame = 0;
			const id = at(e.clientX, e.clientY);
			light(id === current?.id ? null : id);
			globe.element.style.cursor = id ? "pointer" : "";
		});
	});
	globe.claim((x, y) => {
		const p = list.find((q) => q.id === at(x, y));
		if (p) show(p);
	});

	/** 国を開く */
	async function open(to: Where, first: string | null): Promise<void> {
		const mine = ++turn;
		where = to;
		current = null;
		region = "";
		find.value = "";
		focus.spotlight(null);
		light(null);
		layer?.remove();
		layer = null;
		globe.setNames(null);
		const l = land();
		document.title = l.title;
		panel.querySelector("h1")!.textContent = l.title;
		panel.ariaLabel = l.title;
		tabs.replaceChildren(
			...(["jp", "us"] as const).map((w) =>
				button(
					w === "jp" ? t("Japan") : t("United States"),
					() => {
						if (w === where) return;
						share({ in: w, p: null });
						void globe.flyTo({ ...beside(HOME[w]), pitch: 0, bearing: 0 });
						void open(w, null);
					},
					{ ariaPressed: String(w === where) },
				),
			),
		);
		sort.replaceChildren(
			...[
				["", l.order],
				["name", t("Name")],
				["year", to === "jp" ? t("Year designated") : t("Year established")],
				["area", t("Area")],
			].map(([value, textContent]) => make("option", { value, textContent })),
		);
		regions.replaceChildren(
			...[["", t("All")], ...Object.entries(l.regions)].map(([id, text]) =>
				button(
					text,
					() => {
						region = id;
						for (const b of regions.children) (b as HTMLElement).ariaPressed = String((b as HTMLElement).dataset.id === id);
						showList();
					},
					{ ariaPressed: String(!id) },
				),
			),
		);
		["", ...Object.keys(l.regions)].forEach((id, i) => ((regions.children[i] as HTMLElement).dataset.id = id));
		buildMore();
		note.textContent = l.note;
		sub.textContent = t("Loading…");
		body.replaceChildren();
		try {
			const [doc, areas] = await Promise.all([
				fetch(DATA + l.list, { credentials: "omit" }).then((r) => {
					if (!r.ok) throw new Error(`HTTP ${r.status}`);
					return r.json() as Promise<{ parks: Park[]; prefNames?: typeof placeNames; stateNames?: typeof placeNames }>;
				}),
				areasOf(DATA + l.shapes),
			]);
			if (mine !== turn) return;
			list = doc.parks;
			placeNames = doc.prefNames ?? doc.stateNames ?? {};
			all = areas;
			shapes = new Map();
			for (const a of areas) shapes.set(String(a.props.id), [...(shapes.get(String(a.props.id)) ?? []), a]);
			sub.textContent = t(l.sub, number(list.length));
			const chosen = list.find((p) => p.id === first);
			if (chosen) show(chosen, !location.hash);
			else showList();
			layer = dataLayers(globe).addData(areas, {
				kind: "polygons",
				id: "parks",
				getPolygon: (a: Area) => a.shape,
				getFillColor: [90, 200, 130, 60],
				getLineColor: [40, 120, 75, 255],
				lineWidth: 1.1,
			});
			globe.setNames({
				sets: [
					list.map((p) => ({
						lon: (p.bbox[0] + p.bbox[2]) / 2,
						lat: (p.bbox[1] + p.bbox[3]) / 2,
						h: 0,
						props: { kind: "park", name: name(p.name) },
						look: {
							rank: 40,
							from: 5.2,
							to: 14,
							size: [
								[5, 12],
								[10, 14],
							],
							color: "#1f6b3f",
							bold: true,
							drape: true,
						},
					})),
				],
			});
			await layer.ready;
			if (mine === turn) Object.assign(window, { parksReady: true });
		} catch (e) {
			if (mine === turn) sub.textContent = `${t("Failed to load")}: ${(e as Error).message}`;
		}
	}
	await open(where, asked.get("p"));
}
const first = new URLSearchParams(location.search).get("in") === "us" ? "us" : "jp";
void startPage("parks.json", { card: false, planets: false, photo: false, view: { ...beside(HOME[first]), pitch: 0 } }, parks);
