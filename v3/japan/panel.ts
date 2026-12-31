// 日本のデータの札：国勢調査を塗り分け、登記所の地図・農地の区画・鉄道を開く。開いた物は、落としたファイルと同じ 1 つの置き場に入る（押せば札が出て、編集もできる）。数字の切り替えは、形を読み直さず色だけを替える。
import "../kit/panel.css";
import { make } from "../kit/make.ts";
import type { Openers } from "../drop/zone.ts";
import type { Globe, Local } from "../src/globe.ts";
import { CITY, FARM, NONE, RAILS, TOWN, cities, openCities, openFarm, openLots, openRails, openTowns, paint } from "./data.ts";
import type { City, Measure, Opened, Row, Say } from "./data.ts";

/** この札が最後に開いた物。札を閉じて開き直しても、続きから使える */
let held: { local: Local; kind: string; rows?: Row[] } | null = null;
export function japan(globe: Globe, files: Openers, lang: string, close: () => void): { destroy(): void } {
	const t: Say = (ja, en) => (lang === "ja" ? ja : en),
		button = (text: string): HTMLButtonElement => make("button", { type: "button", textContent: text }),
		pick = (label: string, l: [string, string][]): HTMLSelectElement =>
			make("select", { ariaLabel: label }, ...l.map(([value, textContent]) => make("option", { value, textContent })));
	const said = make("output"),
		where = make("b"),
		key = make("div", { className: "steps" }),
		what = pick(t("塗り分ける数字", "Colour by"), []),
		year = pick(t("調査の年", "Census year"), [
			["2020", t("2020年", "2020")],
			["2015", t("2015年", "2015")],
		]);
	const all = button(t("全国の市区町村", "All municipalities")),
		towns = button(t("町丁目", "Towns")),
		lots = button(t("登記所の地図", "Registry map")),
		farm = button(t("農地の区画", "Farm plots")),
		rails = button(t("鉄道の路線と駅", "Railways and stations")),
		clear = button(t("閉じる", "Remove")),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: t("札を閉じる", "Close") });
	const group = (title: string | HTMLElement, ...l: HTMLElement[]): HTMLElement =>
		make(
			"div",
			{ className: "group" },
			typeof title === "string" ? make("small", { textContent: title }) : title,
			make("div", { className: "acts" }, ...l),
		);
	const box = make(
		"section",
		{ className: "kit-side japan", ariaLabel: t("日本のデータ", "Data of Japan") },
		shut,
		make("h3", { textContent: t("日本のデータ", "Data of Japan") }),
		group(t("日本全体", "Whole country"), all, rails),
		group(where, towns, lots, farm),
		said,
		what,
		year,
		key,
		make(
			"footer",
			{},
			make("small", { textContent: t("地図の上で押すと、数字や名前が出ます", "Tap the map for figures and names") }),
			clear,
		),
	);
	let here: City | null = null,
		busy: AbortController | null = null,
		dead = false;
	const chosen: Record<string, string> = { cities: CITY[0].id, towns: TOWN[0].id };
	const mine = (): typeof held => (held && globe.local && globe.local.levels === held.local.levels ? held : null),
		measure = (kind: string): Measure => (kind === "cities" ? CITY : TOWN).find((m) => m.id === chosen[kind])!;
	const legend = (steps: [string, string][]): void =>
		key.replaceChildren(
			...steps.map(([c, s]) => {
				const i = make("i", { ariaHidden: "true" });
				i.style.background = c;
				return make("span", {}, i, s);
			}),
		);
	/** 開いている物に合わせて、選ぶ欄と凡例を出す */
	const show = (): void => {
		const on = mine(),
			kind = on?.kind ?? "",
			counted = kind === "cities" || kind === "towns";
		what.hidden = !counted;
		year.hidden = kind !== "towns";
		clear.hidden = !on;
		for (const [b, k] of [
			[all, "cities"],
			[towns, "towns"],
			[lots, "lots"],
			[farm, "farm"],
			[rails, "rails"],
		] as const)
			b.ariaPressed = String(kind === k);
		if (counted) {
			const m = measure(kind),
				n = (v: number): string => v.toLocaleString(lang),
				unit = m.unit ? " " + t(...m.unit) : "";
			what.replaceChildren(
				...(kind === "cities" ? CITY : TOWN).map((o) => make("option", { value: o.id, textContent: t(o.ja, o.en) })),
			);
			what.value = m.id;
			const steps = paint(on!.rows!, m).key;
			legend(
				steps.length
					? [
							...steps.map(([c, lo, hi]): [string, string] => [
								c,
								`${lo === null ? "" : n(lo)}〜${hi === null ? "" : n(hi)}${unit}`,
							]),
							[NONE, t("数字なし", "No figure")],
						]
					: [],
			);
		} else
			legend(
				kind === "rails"
					? RAILS.map(([, ja, en, c]) => [c, t(ja, en)])
					: kind === "farm"
						? [
								[FARM[100], t("田", "Rice paddy")],
								[FARM[200], t("畑", "Field")],
							]
						: [],
			);
	};
	const spot = (): void =>
		void cities().then(
			(c) => {
				if (dead) return;
				const { lon, lat } = globe.view;
				here = c.at(lon, lat);
				where.textContent = here?.name ?? t("画面の真ん中を、日本の陸に合わせてください", "Move the centre of the map onto Japan");
				towns.disabled = lots.disabled = farm.disabled = !here;
			},
			(e: Error) => {
				if (!dead) said.textContent = `${t("読めませんでした", "Failed to load")}: ${e.message}`;
			},
		);
	async function open(kind: string, get: (signal: AbortSignal) => Promise<Opened>, stay = false): Promise<void> {
		busy?.abort();
		const me = (busy = new AbortController());
		said.textContent = t("読んでいます…", "Loading…");
		try {
			const o = await get(me.signal);
			if (dead || me.signal.aborted) return;
			const was = globe.local;
			await files.file(o.file, stay, o.dress);
			if (globe.local && globe.local !== was && globe.local.name === o.dress.name) held = { local: globe.local, kind, rows: o.rows };
			if (!dead && busy === me) said.textContent = "";
		} catch (e) {
			if (dead || me.signal.aborted) return;
			said.textContent =
				(e as Error).message === "HTTP 404"
					? t("この市区町村の分は、公開されていません", "There is no data for this municipality")
					: `${t("読めませんでした", "Failed to load")}: ${(e as Error).message}`;
		}
		if (!dead) show();
	}
	const town = (c: City, stay = false): void => void open("towns", (s) => openTowns(t, c, year.value, measure("towns"), s), stay);
	let last: City | null = null;
	all.onclick = () => void open("cities", () => openCities(t, measure("cities")));
	rails.onclick = () => void open("rails", () => openRails(t));
	towns.onclick = () => {
		if (here) town((last = here));
	};
	lots.onclick = () => {
		const c = here;
		if (c) void open("lots", (s) => openLots(t, c, s));
	};
	farm.onclick = () => {
		const c = here;
		if (c) void open("farm", (s) => openFarm(t, c, s));
	};
	year.onchange = () => {
		const c = last ?? here;
		if (c) town(c, true);
	};
	what.onchange = () => {
		const on = mine();
		if (!on?.rows) return;
		chosen[on.kind] = what.value;
		on.local = { ...globe.local!, style: paint(on.rows, measure(on.kind)).style };
		globe.setLocal(on.local);
		show();
	};
	clear.onclick = () => files.shut();
	shut.onclick = close;
	const esc = (e: KeyboardEvent): void => {
		if (
			e.key !== "Escape" ||
			e.defaultPrevented ||
			e.repeat ||
			document.querySelector("dialog[open], .kit-menu, .kit-bar:not(.compare), #touched:not([hidden])")
		)
			return;
		e.preventDefault();
		close();
	};
	addEventListener("keydown", esc, { capture: true });
	const offs = [
		globe.on("idle", spot),
		globe.on("sky", show),
		globe.on("body", (b) => {
			if (b !== "earth") close();
		}),
	];
	document.body.append(box);
	towns.disabled = lots.disabled = farm.disabled = true;
	spot();
	show();
	return {
		destroy() {
			dead = true;
			busy?.abort();
			removeEventListener("keydown", esc, { capture: true });
			offs.forEach((f) => f());
			box.remove();
		},
	};
}
