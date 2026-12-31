// 国の塗り分けの札：題を選ぶと、平らな世界地図の国を台帳の数字で塗る。CSV を開けば、国の記号か名前で結び付けて塗る。題・年・濃さは URL に残る（v2 と同じ ?choro= ?year= ?choroA= ?csv=）。
import "../kit/panel.css";
import { remote, nameOf } from "../drop/remote.ts";
import { make } from "../kit/make.ts";
import type { Words } from "../kit/words.ts";
import { wordsIn } from "../pages/words.ts";
import type { Globe } from "../src/globe.ts";
import { classify, patches } from "./classes.ts";
import type { Classes, Value } from "./classes.ts";
import { howFor, indexOf, join, textOf } from "./csv.ts";
import type { Table } from "./csv.ts";
import { REGIONS, THEMES, neighbours, openWorld, valueIn, yearsOf } from "./lands.ts";
import type { World } from "./lands.ts";
import { dye, lay } from "./sheet.ts";

export interface Choro {
	/** 手元の CSV を開いて塗る */ open(file: File): Promise<void>;
	destroy(): void;
}
/** t＝道具の言葉。題や凡例の言葉は、自分の表（public/pages/nations/）から読む */
export function choropleth(globe: Globe, tool: Words, lang: string, close: () => void): Choro {
	const id = tool("Color countries by data"),
		q = new URLSearchParams(location.search),
		wanted = q.get("choro") ?? "",
		year0 = Number(q.get("year")),
		dense0 = q.get("choroA");
	let w: Words = tool,
		world: World | null = null,
		index: Map<string, number> | null = null,
		number: number[] | null = null,
		table: Table | null = null,
		theme = Object.hasOwn(THEMES, wanted) ? wanted : "population",
		year: number | null = q.get("year") && Number.isInteger(year0) ? year0 : null,
		dense = dense0 !== null && +dense0 >= 0 && +dense0 <= 1 ? +dense0 : 0.85,
		dead = false,
		/** 塗った値：押した国の札に出す */ told: { label: string; text(i: number): string } = { label: "", text: () => "" };
	// 正積の図法で、世界が見える所まで引いて比べる（URL で開いた時は、その視点のまま）。昼夜の影と写真は色を濁すので、白地図にして光を切り、札を閉じたら戻す
	const again = q.has("choro"), // この札が開いたままの URL
		lit = globe.light || again,
		plain = globe.theme === null || (again && globe.theme === "mono");
	void globe.setFlat(true);
	if (globe.light) globe.setLight(false);
	if (globe.theme === null) globe.setTheme("mono");
	if (!q.has("choro") && !q.has("csv") && globe.view.zoom > 3) void globe.flyTo({ zoom: 1.6, pitch: 0, bearing: 0 });
	const themes = make("select"),
		columns = make("select"),
		columnRow = make("label", { hidden: true }),
		yearName = make("span"),
		years = make("input", { type: "range", step: "1" }),
		yearRow = make("label", { hidden: true }, yearName, years),
		denseName = make("span"),
		denseIn = make("input", { type: "range", min: "0.2", max: "1", step: "0.05", value: String(dense) }),
		denseRow = make("label", {}, denseName, denseIn),
		key = make("div", { className: "steps" }),
		said = make("output", { textContent: tool("Loading…") }),
		from = make("small"),
		file = make("input", { type: "file", accept: ".csv,.tsv,.txt,text/csv", hidden: true }),
		open = make("button", { type: "button" }),
		shut = make("button", { type: "button", className: "close", textContent: "×", ariaLabel: tool("Close") }),
		body = make("div", { className: "group", hidden: true }, themes, columnRow, yearRow, denseRow, key),
		box = make(
			"section",
			{ className: "kit-side nations", ariaLabel: id },
			shut,
			make(
				"details",
				{ open: true },
				make("summary", {}, make("h3", { textContent: id })),
				body,
				make("footer", {}, from, open, file),
			),
			said,
		);
	open.hidden = true;
	document.body.append(box);
	const compact = new Intl.NumberFormat(lang, { notation: "compact", maximumSignificantDigits: 3 }),
		full = new Intl.NumberFormat(lang, { maximumFractionDigits: 3 }),
		unitOf = (id: string): string => (id === "homicide" && lang !== "en" ? "" : (THEMES[id].unit ?? "")), // 殺人率は、英語でない名前に単位が入っている
		titleOf = (id: string): string => w(THEMES[id].label) + (unitOf(id) ? ` (${unitOf(id)})` : "");
	const keep = (): void => {
		const u = new URL(location.href),
			put = (k: string, v: string | null): void => (v === null ? u.searchParams.delete(k) : u.searchParams.set(k, v));
		put("choro", dead ? null : theme);
		put("year", dead || year === null || yearRow.hidden ? null : String(year));
		put("choroA", dead || dense === 0.85 ? null : String(dense));
		if (dead || theme !== "csv") put("csv", null);
		history.replaceState(null, "", u);
	};
	/** 今の題で塗る */
	const paint = (): void => {
		if (!world || dead) return;
		const { lands } = world;
		let c: Classes, values: Value[];
		columnRow.hidden = theme !== "csv";
		yearRow.hidden = true;
		if (theme === "csv" && table) {
			const col = table.columns.find((x) => String(x.at) === columns.value) ?? table.first,
				got = table.read(col);
			values = lands.map((_, i) => got.get(i) ?? null);
			c = classify(values, howFor(values), "purple", (v) => compact.format(v));
			told = { label: col.name, text: (i) => (typeof values[i] === "number" ? full.format(values[i]) : (values[i] ?? "–")) };
			const { missed } = table;
			from.textContent = [
				table.name,
				w("$1/$2 rows matched by “$3”", table.matched, table.total, table.by),
				...(missed.length ? [w("unmatched: $1", missed.slice(0, 3).join(", ") + (missed.length > 3 ? "…" : ""))] : []),
			].join(" · ");
			from.title = missed.join(", ");
		} else {
			const th = THEMES[theme],
				span = th.stat ? yearsOf(lands, th.stat) : null,
				at = lands.map(() => null as number | null);
			if (span) {
				if (year !== null) year = Math.min(span[1], Math.max(span[0], year));
				years.min = String(span[0]);
				years.max = String(span[1] + 1); // 右端＝国ごとの最新の年
				years.value = String(year ?? span[1] + 1);
				yearName.textContent = `${w("Year")}: ${(years.ariaValueText = year === null ? w("latest year") : String(year))}`;
				yearRow.hidden = false;
			}
			values = lands.map(({ row }, i) => {
				if (th.how === "patches") return (number ??= patches(lands.length, neighbours(lands)))[i];
				if (th.how === "kinds") return REGIONS[row.region ?? 0] ? w(REGIONS[row.region!]) : null;
				if (!th.stat) return row.area || null;
				const v = valueIn(row[th.stat], year);
				if (!v || (th.dense && !row.area)) return null;
				at[i] = v.year;
				return (v.value * (th.times ?? 1)) / (th.dense ? row.area! : 1);
			});
			c = classify(values, th.how, th.tone, (v) => compact.format(v));
			const unit = unitOf(theme);
			told = {
				label: th.how === "patches" ? "" : w(th.label),
				text: (i) =>
					typeof values[i] === "number"
						? `${full.format(values[i])}${unit ? ` ${unit}` : ""}${at[i] ? ` (${at[i]})` : ""}`
						: (values[i] ?? "–"),
			};
			from.textContent = [th.from, `World DB ${world.updated}`].filter(Boolean).join(" · ");
			from.title = "";
		}
		denseName.textContent = w("Opacity");
		key.replaceChildren(
			...(theme === "political" ? [make("span", { textContent: w("Neighbors never share a color") })] : []),
			...[
				...c.key.map(({ color, label }) => ({ back: `rgb(${color})`, label })),
				...(c.blank ? [{ back: "none", label: w("No data ($1)", c.blank) }] : []),
			].map(({ back, label }) => {
				const i = make("i", { ariaHidden: "true" });
				i.style.background = back;
				return make("span", {}, i, label);
			}),
		);
		globe.paintSheet(id, dye(c.colors, dense));
		keep();
	};
	const useCSV = (name: string, bytes: ArrayBuffer): void => {
		try {
			table = join(name, textOf(bytes), (index ??= indexOf(world!.clues)));
			columns.replaceChildren(...table.columns.map((c) => make("option", { value: String(c.at), textContent: c.name })));
			columns.value = String(table.first.at);
			themes.querySelector("[value=csv]")?.remove();
			themes.append(make("option", { value: "csv", textContent: name }));
			themes.value = theme = "csv";
			said.textContent = "";
		} catch (e) {
			said.textContent = `${name}: ${w((e as Error).message)}`;
		}
		paint();
	};
	const ready = (async () => {
		const [words, got] = await Promise.all([wordsIn("nations/{lang}.json", lang), openWorld(lang)]);
		if (dead) return;
		w = words;
		world = got;
		themes.ariaLabel = id;
		themes.replaceChildren(...Object.keys(THEMES).map((id) => make("option", { value: id, textContent: titleOf(id) })));
		themes.value = theme;
		columnRow.append(make("span", { textContent: w("Column") }), columns);
		open.textContent = w("Open CSV…");
		await lay(globe, id, got.lands, (i) => ({ name: got.lands[i].name, ...(told.label && { [told.label]: told.text(i) }) }));
		if (dead) return globe.setSheet(id, null);
		body.hidden = open.hidden = false;
		said.textContent = "";
		const url = q.get("csv");
		if (!url) return paint();
		const u = remote(url, location.href),
			r = await fetch(u, { credentials: "omit", referrerPolicy: "no-referrer" });
		if (!r.ok) throw new Error(`${nameOf(u.href)}: HTTP ${r.status}`);
		const b = await r.arrayBuffer();
		if (!dead) useCSV(nameOf(u.href), b);
	})().catch((e: Error) => {
		if (dead) return;
		said.textContent = `${tool("Failed to load")}: ${e.message}`;
		paint();
	});
	const read = async (f: File): Promise<void> => {
		const b = await f.arrayBuffer();
		await ready;
		if (!dead && world) useCSV(f.name, b);
	};
	themes.onchange = () => {
		theme = themes.value;
		said.textContent = "";
		paint();
	};
	columns.onchange = paint;
	years.oninput = () => {
		year = years.value === years.max ? null : +years.value;
		paint();
	};
	denseIn.oninput = () => {
		dense = +denseIn.value;
		paint();
	};
	open.onclick = () => file.click();
	file.onchange = () => {
		if (file.files![0]) void read(file.files![0]);
		file.value = "";
	};
	shut.onclick = close;
	const off = globe.on("body", (b) => {
		if (b !== "earth") close();
	});
	return {
		open: read,
		destroy() {
			dead = true;
			off();
			globe.setSheet(id, null);
			box.remove();
			if (lit && !globe.light) globe.setLight(true);
			if (plain && globe.theme === "mono") globe.setTheme(null);
			keep();
		},
	};
}
