// 日本の国勢調査（v2 の /japan/census2020）：全国 → 都道府県 → 市区町村 → 町丁目と、地図と盤のどちらからでも降りて数字を読む。
// 盤の中身は drill.ts（v2 と同じ）で、ここは地図との橋渡し：塗り分け・選んだ所の強調・災害の想定区域・避難場所・農地の区画。URL：?area=<コード>
import { dataLayers } from "../../data/index.ts";
import type { DataLayer } from "../../data/index.ts";
import { focusOn } from "../../data/focus.ts";
import type { FocusShape } from "../../data/focus.ts";
import { fit } from "../../drop/zone.ts";
import { CITY, FARM, cities, load, paint, townOf } from "../../japan/data.ts";
import type { Measure, Row, Topology } from "../../japan/data.ts";
import { make } from "../../part/index.ts";
import type { Mercator } from "../../src/mercator.ts";
import type { Local } from "../../src/overlay.ts";
import { area } from "../areas.ts";
import type { Area } from "../areas.ts";
import { beside, buildPanel, share, startPage } from "../page.ts";
import type { Page } from "../page.ts";
import { openSheet, openShapes } from "../sheet.ts";
import { buildReader, summaryOf } from "../wiki.ts";
import { PREFS, belongsTo, wardParent } from "./codes.ts";
import type { DrillEvent } from "./drill.ts";
import { shapesOf } from "./shapes.ts";
import type { Box } from "./shapes.ts";
import "../rich.css";
import "./census.css";

const BUCKET = "https://api.ortho-earth.com/bucket/",
	HAZARD = "https://disaportaldata.gsi.go.jp/raster/",
	HOME = { lon: 136.9, lat: 38, zoom: 5.5 };
/** 災害の想定区域（ハザードマップポータルサイトの、色の付いたタイル）と、色の意味（同サイトの凡例の通り） */
const DEPTHS: [string, string][] = [
		["#ffffb3", "0.3m 未満"],
		["#f7f5a9", "0.5m 未満"],
		["#f8e1a6", "0.5〜1m"],
		["#ffd8c0", "0.5〜3m"],
		["#ffb7b7", "3〜5m"],
		["#ff9191", "5〜10m"],
		["#f285c9", "10〜20m"],
		["#dc7adc", "20m 以上"],
	],
	HAZARDS: { name: string; folders: string[]; key: [string, string][] }[] = [
		{ name: "洪水（想定最大）", folders: ["01_flood_l2_shinsuishin_data"], key: DEPTHS },
		{ name: "洪水（計画規模）", folders: ["01_flood_l1_shinsuishin_newlegend_data"], key: DEPTHS },
		{ name: "高潮", folders: ["03_hightide_l2_shinsuishin_data"], key: DEPTHS },
		{ name: "津波", folders: ["04_tsunami_newlegend_data"], key: DEPTHS },
		{
			name: "土砂災害",
			folders: ["05_dosekiryukeikaikuiki", "05_kyukeishakeikaikuiki", "05_jisuberikeikaikuiki"],
			key: [
				["#e6c832", "土石流"],
				["#a50021", "土石流（特別警戒）"],
				["#fae600", "急傾斜地の崩壊"],
				["#fa2800", "同（特別警戒）"],
				["#ff9900", "地すべり"],
				["#b30068", "同（特別警戒）"],
			],
		},
	];
const hazard = (i: number): Mercator => {
	const [first, ...upon] = HAZARDS[i].folders.map((f): Mercator => ({
		name: HAZARDS[i].name,
		type: "image",
		url: `${HAZARD}${f}/{z}/{x}/{y}.png`,
		minZoom: 2,
		maxZoom: 17,
		bounds: [122, 20, 154, 46],
		credit: "ハザードマップポータルサイト（国土交通省）",
		alpha: 0.7,
		sparse: true,
	}));
	return { ...first, upon };
};
/** 避難場所：[経度, 緯度, 名前, 住所, 対応する災害（下の順のビット）] */
type Site = [number, number, string, string, number];
const AGAINST = ["洪水", "土砂災害", "高潮", "地震", "津波", "大規模火災", "内水氾濫", "火山現象"];
const UNITS: Record<string, string> = { mun: "市区町村", pref: "都道府県", shicho: "振興局" };
const BORDER = { color: "#2966b3", width: 2.6 };

async function census({ globe, t, lang }: Page): Promise<void> {
	globe.setLight(false);
	globe.setShown({ road: false });
	const focus = focusOn(globe),
		data = dataLayers(globe),
		reader = buildReader({ tab: "新しいタブで開く", close: "閉じる" }),
		button = (textContent: string, onclick: () => void): HTMLButtonElement =>
			make("button", { type: "button", textContent, onclick, ariaPressed: "false" });
	const measures = make("div", { className: "tabs" }),
		units = make("div", { className: "tabs" }),
		key = make("div", { className: "key" }),
		layers = make("div", { className: "layers", hidden: true }),
		body = make("div"),
		tip = make("div", { id: "tip", hidden: true }),
		panel = buildPanel(
			"日本の国勢調査",
			t,
			measures,
			units,
			key,
			body,
			make(
				"p",
				{ className: "dim" },
				make("small", { textContent: "国勢調査（総務省統計局・e-Stat）、国土数値情報（国土交通省）を加工" }),
			),
		);
	panel.classList.add("rich", "census");
	document.body.append(tip);
	body.textContent = "読んでいます…";

	const [found, tables, drill, areas] = await Promise.all([
		cities(),
		import("./tables.ts"),
		import("./drill.ts"),
		import("./areas.ts"),
	]).catch((e: Error) => {
		body.replaceChildren(make("p", { role: "alert", textContent: `読めませんでした: ${e.message}` }));
		throw e;
	});
	const shapes = shapesOf(JSON.parse(await found.file.text()) as Topology),
		names = new Map(tables.CENSUS_MANIFEST.map((e) => [e.code, e.name])),
		open = async (features: object[], by: string): Promise<{ local: Local; areas: Area[] }> => {
			const url = URL.createObjectURL(new Blob([JSON.stringify({ type: "FeatureCollection", features })]));
			try {
				const { local, shapes } = await openShapes(url + "#.geojson", by);
				return { local, areas: shapes.map(area) };
			} finally {
				URL.revokeObjectURL(url);
			}
		},
		map = await open(shapes.features, "code");
	const townhalls = map.areas,
		cityAt = (at: readonly number[]): Area | undefined => townhalls.find((a) => a.has(at[0], at[1])),
		codeOf = (a: Area): string => String(a.props.code);

	// ── 塗り分け。まとまり（県・振興局）の数字は、入っている市区町村を足して作る
	let measure: Measure | null = null,
		unit = "mun",
		national = "mun",
		/** 出している想定区域（HAZARDS の番号・-1＝無し） */ risk = -1,
		farm = false;
	const groupOf = (code: string): string =>
			unit === "pref" ? code.slice(0, 2) : unit === "shicho" ? (tables.CENSUS_SHICHO[code] ?? "") : code,
		members = new Map<string, string[]>();
	const figures = (codes: string[]): Record<string, unknown> => {
		let pop = 0,
			before = 0,
			after = 0,
			size = 0,
			hh = 0,
			old = 0,
			all = 0,
			now = 0,
			then = 0;
		for (const c of codes) {
			const p = tables.CENSUS_2020_POP[c]?.[0] ?? 0,
				was = tables.CENSUS_2015_STATS[c]?.pop?.[0],
				m = tables.CENSUS_MANIFEST.find((e) => e.code === c),
				ages = tables.CENSUS_2020_AGES[c],
				latest = tables.CENSUS_2025_POP[c];
			pop += p;
			if (p && was) {
				after += p;
				before += was;
			}
			if (p && m?.density) size += p / m.density;
			hh += m?.hh ?? 0;
			if (ages?.length === 32) {
				all += ages.reduce((s, v) => s + v, 0);
				old += [13, 14, 15, 29, 30, 31].reduce((s, i) => s + ages[i], 0);
			}
			if (latest?.pop?.[0] && latest.pop2020) {
				now += latest.pop[0];
				then += latest.pop2020;
			}
		}
		const share = (a: number, b: number): number | null => (b ? +((100 * a) / b).toFixed(1) : null);
		return {
			pop: pop || null,
			hh: hh || null,
			density: size ? Math.round(pop / size) : null,
			change: share(after - before, before),
			change2025: share(now - then, then),
			aging: share(old, all),
		};
	};
	const rowsOf = new Map<string, Row[]>();
	const rows = (): Row[] => {
		let l = rowsOf.get(unit);
		if (!l) {
			members.clear();
			for (const { properties: p } of shapes.features) {
				const g = groupOf(p.code);
				if (g) members.set(g, [...(members.get(g) ?? []), p.code]);
			}
			rowsOf.set(unit, (l = [...members].map(([code, codes]) => ({ code, ...figures(codes) }))));
		}
		return l;
	};
	/** 区域の色と混ざらないよう、想定区域か農地を出している間は塗らない（v2 と同じ） */ const shownMeasure = (): Measure | null =>
		risk < 0 && !farm ? measure : null;
	const colour = (): void => {
		const { style, key: steps } = shownMeasure()
				? paint(rows(), measure!)
				: { style: { by: "code", colors: {} as Record<string, string> }, key: [] },
			colors = Object.fromEntries(
				shapes.features.flatMap(({ properties: { code } }) => {
					const c = style.colors![groupOf(code)];
					return c ? [[code, c]] : [];
				}),
			),
			coarse = unit !== "mun";
		globe.setSheet("cities", {
			...map.local,
			style: { by: "code", colors, color: null, fill: 0.62, width: coarse && measure ? 0 : 0.6 },
			mute: true,
		} as Local);
		const n = (v: number): string => v.toLocaleString(lang),
			u = measure?.unit?.[0] ?? "";
		key.replaceChildren(
			...steps.map(([c, lo, hi]) => {
				const i = make("i");
				i.style.background = c;
				return make("span", {}, i, `${lo === null ? "" : n(lo)}〜${hi === null ? "" : n(hi)} ${u}`);
			}),
		);
		for (const b of measures.querySelectorAll("button")) b.ariaPressed = String(b.dataset.id === measure?.id);
		for (const b of units.querySelectorAll("button")) b.ariaPressed = String(b.dataset.id === unit);
	};
	for (const m of CITY) {
		const b = button(
			m.ja.replace("人口の増減", "増減").replace("（2015→2020年）", " 2015→20").replace("（2020→2025年）", " 2020→25"),
			() => {
				measure = measure === m ? null : m;
				colour();
			},
		);
		b.dataset.id = m.id;
		measures.append(b);
	}
	const offer = (l: string[]): void =>
		units.replaceChildren(
			...l.map((id) => {
				const b = button(UNITS[id], () => {
					unit = id;
					if (l.includes("pref")) national = id;
					colour();
				});
				b.dataset.id = id;
				return b;
			}),
		);

	// ── 選んだ所
	let place: string | null = null,
		/** 町丁目を出している市区町村 */ city: string | null = null,
		towns: Area[] = [],
		townsReady: Promise<boolean> = Promise.resolve(false),
		turn = 0;
	const has =
			(code: string) =>
			(k: string): boolean =>
				belongsTo(k, code),
		go = (b: Box | null, most?: number): void => {
			if (!b) return;
			const wide = innerWidth > 640;
			void globe.flyTo({
				...beside(fit(b, wide ? innerWidth - 420 : innerWidth, wide ? innerHeight : innerHeight / 2, most)),
				pitch: 0,
				bearing: 0,
			});
		},
		mark = (s: FocusShape | null): void => void focus.spotlight(s, { opacity: 0.4 });
	async function openTowns(code: string): Promise<boolean> {
		const own = tables.ESTAT_MANIFEST.filter((e) => belongsTo(e.code, code)).map((e) => e.code);
		const mine = turn;
		const texts = await Promise.all(own.map((c) => load(`${BUCKET}estat/2020/${c}.geojsonl`).catch(() => null)));
		if (mine !== turn) return false;
		const features = texts.flatMap((b) =>
			!b
				? []
				: new TextDecoder()
						.decode(b)
						.split("\n")
						.flatMap((l) => {
							if (!l.trim()) return [];
							const f = JSON.parse(l) as { properties: Record<string, unknown>; geometry: unknown },
								p = townOf(f.properties);
							return p && f.geometry
								? [{ type: "Feature", geometry: f.geometry, properties: { code: p.code, name: p.name, pop: p.pop ?? "" } }]
								: [];
						}),
		);
		if (!features.length) return false;
		const got = await open(features, "code");
		if (mine !== turn) return false;
		towns = got.areas;
		globe.setSheet("towns", {
			...got.local,
			style: { by: "code", colors: {}, color: "#4f82cf", fill: 0, width: 0.7 },
			mute: true,
		} as Local);
		return true;
	}
	const leave = (): void => {
		turn++;
		city = null;
		towns = [];
		townsReady = Promise.resolve(false);
		globe.setSheet("towns", null);
		clearLayers();
		layers.hidden = true;
	};
	const enter = (code: string): void => {
		if (city === code) return;
		leave();
		city = code;
		layers.hidden = false;
		say("");
		townsReady = openTowns(code).catch((e: Error) => {
			console.warn(e);
			return false;
		});
	};
	const showTown = async (code: string, stay: boolean): Promise<void> => {
		const mine = turn;
		if (!(await townsReady) || mine !== turn || place !== code) return;
		const l = towns.filter((a) => String(a.props.code).startsWith(code));
		if (!l.length) return;
		mark({ type: "FeatureCollection", features: l.map((a) => a.shape) });
		if (stay) return;
		const b = [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...l.map((a) => a.box[i]))) as Box;
		go(b, 15.6);
	};

	// ── 市区町村の上に重ねる物：災害の想定区域（どれか 1 つ）・避難場所・農地の区画
	const said = make("small", { role: "status" }),
		say = (s: string): void => void (said.textContent = s),
		layerKey = make("div", { className: "key" }),
		legend = (l: [string, string][]): void =>
			layerKey.replaceChildren(
				...l.map(([c, s]) => {
					const i = make("i");
					i.style.background = c;
					return make("span", {}, i, s);
				}),
			);
	let sites: { layer: DataLayer; list: Site[] } | null = null;
	const toggles = make("div", { className: "tabs" });
	const risks = HAZARDS.map((h, i) =>
		button(h.name, () => {
			risk = risk === i ? -1 : i;
			globe.setMercator(risk < 0 ? null : hazard(risk));
			say(risk < 0 ? "" : "色の無い所も、安全とは限りません。避難の判断は、市区町村の最新のハザードマップで");
			sync();
		}),
	);
	const siteButton = button("避難場所", () => void toggleSites()),
		farmButton = button("農地の区画", () => void toggleFarm());
	toggles.append(...risks, siteButton, farmButton);
	layers.append(make("h2", { textContent: "この街に重ねる" }), toggles, layerKey, said);
	const sync = (): void => {
		risks.forEach((b, i) => (b.ariaPressed = String(i === risk)));
		siteButton.ariaPressed = String(!!sites);
		farmButton.ariaPressed = String(farm);
		colour();
		legend([
			...(risk < 0 ? [] : HAZARDS[risk].key),
			...(sites ? ([["#2ecc71", "指定緊急避難場所"]] as [string, string][]) : []),
			...(farm
				? ([
						[FARM[100], "田"],
						[FARM[200], "畑"],
					] as [string, string][])
				: []),
		]);
	};
	const clearLayers = (): void => {
		if (risk >= 0) globe.setMercator(null);
		risk = -1;
		sites?.layer.remove();
		sites = null;
		if (farm) globe.setSheet("farm", null);
		farm = false;
		say("");
		sync();
	};
	async function toggleSites(): Promise<void> {
		if (sites) {
			sites.layer.remove();
			sites = null;
			return sync();
		}
		const code = city,
			mine = turn;
		if (!code) return;
		say("避難場所を読んでいます…");
		try {
			const all = JSON.parse(new TextDecoder().decode(await load(`${BUCKET}bousai/hinan/${code.slice(0, 2)}.json`))) as Site[];
			if (mine !== turn || sites) return;
			const inTown = townhalls.filter((a) => belongsTo(codeOf(a), code)),
				list = all.filter((s) => inTown.some((a) => a.has(s[0], s[1])));
			sites = {
				list,
				layer: data.addData(list, {
					id: "sites",
					kind: "points",
					getPosition: (s: Site) => [s[0], s[1]],
					color: [46, 204, 113, 255],
					radius: 6,
				}),
			};
			say(
				list.length
					? `避難場所 ${list.length.toLocaleString(lang)} か所。押すと、標高と対応する災害が出ます`
					: "避難場所のデータがありません",
			);
		} catch (e) {
			if (mine === turn) say(`読めませんでした: ${(e as Error).message}`);
		}
		sync();
	}
	let farmTurn = 0;
	async function toggleFarm(): Promise<void> {
		const me = ++farmTurn,
			mine = turn,
			code = city;
		if (farm || !code) {
			farm = false;
			globe.setSheet("farm", null);
			return sync();
		}
		farm = true;
		sync();
		say("農地の区画を読んでいます…");
		try {
			const file = tables.FARMS.find((c) => c.startsWith(code));
			if (!file) throw new Error("この市区町村に、農地の区画はありません");
			const local = await openSheet(`${BUCKET}GIS/pbf/maff_${file}.geopbf`, "land_type");
			if (me !== farmTurn || mine !== turn) return;
			globe.setSheet("farm", {
				...local,
				style: { by: "land_type", colors: FARM, color: "#7a7f87", fill: 0.18, width: 1 },
				mute: true,
			} as Local);
			say("");
		} catch (e) {
			if (me !== farmTurn || mine !== turn) return;
			farm = false;
			say((e as Error).message);
			sync();
		}
	}

	// ── 盤 → 地図
	const asked = new URLSearchParams(location.search).get("area");
	/** 視点の付いた URL で開いた時は、その視点のまま */ let stay = !!location.hash;
	const wiki = async (code: string): Promise<void> => {
		const title = tables.WIKI[code],
			head = body.querySelector(".cs-drill-head");
		if (!title || !head) return;
		const text = await summaryOf({ lang: "ja", title });
		if (!text || !head.isConnected) return;
		head.after(
			make(
				"div",
				{ className: "wiki" },
				make("b", {}, reader.link(`Wikipedia：${title}`, { lang: "ja", title })),
				make("p", { textContent: text }),
				make("small", { textContent: "CC BY-SA 4.0" }),
			),
		);
	};
	const arrange = (e: DrillEvent): void => {
		const code = e.code ?? null,
			still = stay;
		stay = false;
		reader.close();
		if (e.level.startsWith("sa-")) {
			if (e.city) enter(e.city);
			if (code) {
				place = code;
				share({ area: code });
				void showTown(code, still);
			}
		} else {
			place = code;
			share({ area: code });
			if (!code) {
				leave();
				mark(null);
				unit = national;
				offer(["pref", "mun"]);
				if (!still) void globe.flyTo({ ...beside(HOME), pitch: 0, bearing: 0 });
			} else {
				unit = "mun";
				offer(code === "01" ? ["shicho", "mun"] : []);
				mark(shapes.around(has(code)));
				const { all, main } = shapes.box(has(code)),
					first = code.length === 2 ? (main ?? all) : all;
				if (!still) go(first);
				if (code.length === 2) {
					leave();
					if (main) {
						let whole = false;
						const b = button("離島も入れて見る", () => {
							whole = !whole;
							b.ariaPressed = String(whole);
							go(whole ? all : main);
						});
						units.append(b);
					}
				} else enter(code);
				void wiki(code);
			}
			colour();
		}
		// 重ねる物の釦は、街の題のすぐ下に置く（盤の中身は、降りるたびに作り直される）
		body.querySelector(".cs-drill-head")?.after(layers);
		panel.querySelector(":scope > div")?.scrollTo?.(0, 0);
		panel.scrollTop = 0;
	};
	drill.ctx.setDetailHtml = (html) => {
		body.innerHTML = html;
	};
	drill.onDrill(arrange);

	// ── 地図 → 盤
	const townAt = (at: readonly number[]): Area | undefined => towns.find((a) => a.has(at[0], at[1])),
		inCity = (a: Area | undefined): boolean => !!a && !!city && belongsTo(codeOf(a), city),
		line = (textContent: string): HTMLElement => make("div", { textContent });
	const siteAt = async (x: number, y: number): Promise<Site | null> => ((await sites?.layer.pick(x, y, 8))?.[0]?.object as Site) ?? null;
	const siteText = (s: Site): (Node | string)[] => {
		const against = AGAINST.filter((_, i) => s[4] & (1 << i)).join("・");
		return [make("b", { textContent: s[2] }), line(s[3] ?? ""), line(against ? `対応：${against}` : "対応する災害の情報なし")];
	};
	const show = (x: number, y: number, l: (Node | string)[]): void => {
		tip.replaceChildren(...l);
		tip.hidden = false;
		tip.style.left = `${Math.min(x + 14, innerWidth - 260)}px`;
		tip.style.top = `${Math.min(y + 14, innerHeight - 110)}px`;
	};
	let frame = 0,
		over: Area | null = null,
		held = false;
	const hide = (): void => {
		held = false;
		tip.hidden = true;
		if (over) focus.outline((over = null));
	};
	globe.element.addEventListener("pointermove", (e) => {
		if (held) return;
		if (e.pointerType === "touch" || e.buttons) return hide();
		frame ||= requestAnimationFrame(async () => {
			const { clientX: x, clientY: y } = e,
				site = await siteAt(x, y);
			frame = 0;
			if (held) return;
			if (site) return show(x, y, siteText(site));
			const at = globe.unproject(x, y),
				c = at ? cityAt(at) : undefined,
				a = (inCity(c) && townAt(at!)) || c || null;
			if (a !== over) focus.outline((over = a)?.shape ?? null, BORDER);
			if (!a || !c) return void (tip.hidden = true);
			if (a !== c) {
				const pop = a.props.pop;
				return show(x, y, [
					make("b", { textContent: String(a.props.name) }),
					line(pop === "" ? "人口 秘匿か数字なし" : `人口 ${Number(pop).toLocaleString(lang)} 人`),
				]);
			}
			const code = codeOf(c),
				group = groupOf(code),
				v = measure && !measure.plain ? (rows().find((r) => r.code === group)?.[measure.id] as number | null) : null;
			show(x, y, [
				make("b", { textContent: unit === "pref" ? PREFS[group] : unit === "shicho" ? group : (names.get(code) ?? code) }),
				...(unit === "mun" ? [line(PREFS[code.slice(0, 2)])] : []),
				...(measure && v !== null && v !== undefined
					? [line(`${measure.ja} ${v.toLocaleString(lang)} ${measure.unit?.[0] ?? ""}`)]
					: []),
			]);
		});
	});
	globe.element.addEventListener("pointerleave", () => held || hide());
	globe.on("move", () => held && hide());
	globe.claim((x, y) => {
		void (async () => {
			const site = await siteAt(x, y);
			if (site) {
				held = true;
				const h = globe.heightAt([site[0], site[1]]);
				return show(x, y, [...siteText(site), ...(Number.isFinite(h) ? [line(`標高 約 ${Math.round(h!)} m`)] : [])]);
			}
			hide();
			const at = globe.unproject(x, y),
				c = at && cityAt(at);
			if (!at || !c) return;
			if (inCity(c)) {
				const town = townAt(at);
				if (town) {
					// 町丁目の数字は全国で 1 つのファイル（約 9 MB）。初めの 1 度だけ読み、端末に置く
					const code = String(town.props.code),
						mine = turn;
					if (!(await areas.isSmallAreaReady())) say("町丁目の数字を読んでいます（約 9 MB・初めの 1 度だけ）…");
					try {
						await areas.prefetchSmallAreaIdb();
						say("");
						if (mine === turn) await drill.drillToArea(code);
					} catch (e) {
						say(`読めませんでした: ${(e as Error).message}`);
					}
					return;
				}
				if (city === codeOf(c)) return;
			}
			const code = codeOf(c);
			// 全国を県で見ている時は県へ。政令指定都市と特別区部は、まず市（区部）へ
			if (!place && unit === "pref") return drill.drillTo(code.slice(0, 2));
			const parent = +code >= 13101 && +code <= 13123 ? "13100" : wardParent(code);
			drill.drillTo(parent && city !== parent && !(city && belongsTo(city, parent)) ? parent : code);
		})();
	});
	addEventListener("keydown", (e) => {
		if (e.key === "Escape" && !reader.close()) hide();
	});

	offer(["pref", "mun"]);
	colour();
	if (asked && /^\d{2,11}$/.test(asked)) {
		if (asked.length <= 5) drill.drillTo(asked);
		else
			await areas
				.prefetchSmallAreaIdb()
				.then(() => drill.drillToArea(asked))
				.catch(() => drill.drillTo(asked.slice(0, 5)));
	} else drill.drillHome();
	Object.assign(window, { censusReady: true, drill, ready: () => townsReady });
}
void startPage(null, { card: false, planets: false, photo: false, lang: "ja", view: { ...beside(HOME), pitch: 0 } }, census);
